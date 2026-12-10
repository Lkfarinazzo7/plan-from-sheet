-- MCP broker links for existing expenses only. No data backfill and no real links.
-- Preserve the existing account model: sellers are shared within this project's
-- authenticated catalog; financial entries remain owned by auth.uid().
-- Existing historical payment fields are not inferred by a broker-only UPDATE.

CREATE OR REPLACE FUNCTION public.mcp_campos_permitidos(_tabela text,_insert boolean)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
SELECT CASE _tabela
 WHEN 'categorias_despesa' THEN ARRAY['nome','grupo_dre','ativo']
 WHEN 'subcategorias_despesa' THEN ARRAY['nome','categoria_id','grupo_dre','ativo']
 WHEN 'series_recorrencia' THEN CASE WHEN _insert THEN ARRAY['nome','tipo','ativa','unidade_negocio','categoria_id','subcategoria_id','setor_id','user_id'] ELSE ARRAY['nome','ativa','encerrada_em','motivo_encerramento','unidade_negocio','categoria_id','subcategoria_id','setor_id'] END
 WHEN 'despesas' THEN ARRAY['data','descricao','categoria_id','subcategoria_id','setor_id','responsavel','recorrente','tipo','valor','status','unidade_negocio','observacoes','competencia','vencimento','data_pagamento','ocorrencia','serie_id']||CASE WHEN _insert THEN ARRAY['user_id'] ELSE ARRAY['cancelado','cancelado_em','motivo_cancelamento','vendedor_id'] END
 WHEN 'receitas' THEN ARRAY['data','descricao','categoria','categoria_id','subcategoria_id','setor_id','responsavel','recorrente','operadora_id','vendedor_id','contrato_id','valor','status','unidade_negocio','observacoes','competencia','vencimento','data_recebimento','ocorrencia','serie_id']||CASE WHEN _insert THEN ARRAY['user_id','comissao'] ELSE ARRAY['cancelado','cancelado_em','motivo_cancelamento'] END
END;
$$;
REVOKE ALL ON FUNCTION public.mcp_campos_permitidos(text,boolean) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.tg_lancamento_datas()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE liq boolean;
BEGIN
  -- A broker-only historical correction is not a financial/date update.
  -- These automatic metadata columns are the only permitted side effects.
  IF TG_OP='UPDATE' AND TG_TABLE_NAME='despesas' THEN
    IF NEW.vendedor_id IS DISTINCT FROM OLD.vendedor_id
       AND (to_jsonb(NEW)-ARRAY['vendedor_id','updated_at','versao']) =
           (to_jsonb(OLD)-ARRAY['vendedor_id','updated_at','versao']) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.cancelado THEN RETURN NEW; END IF;
  -- Quando só a Data muda, competência e vencimento que acompanhavam a data antiga passam a acompanhar a nova.
  IF TG_OP='UPDATE' AND NEW.data IS DISTINCT FROM OLD.data THEN
    IF NEW.competencia IS NOT DISTINCT FROM OLD.competencia AND OLD.competencia IS NOT DISTINCT FROM OLD.data THEN
      NEW.competencia := NEW.data;
    END IF;
    IF NEW.vencimento IS NOT DISTINCT FROM OLD.vencimento AND OLD.vencimento IS NOT DISTINCT FROM OLD.data THEN
      NEW.vencimento := NEW.data;
    END IF;
  END IF;
  NEW.competencia:=COALESCE(NEW.competencia,NEW.data);
  IF TG_TABLE_NAME='despesas' THEN
    liq:=NEW.status='Pago';
    IF liq THEN NEW.data_pagamento:=COALESCE(NEW.data_pagamento,NEW.data); ELSE NEW.vencimento:=COALESCE(NEW.vencimento,NEW.data); END IF;
  ELSE
    liq:=NEW.status='Recebido';
    IF liq THEN NEW.data_recebimento:=COALESCE(NEW.data_recebimento,NEW.data); ELSE NEW.vencimento:=COALESCE(NEW.vencimento,NEW.data); END IF;
  END IF;
  IF NEW.competencia IS NULL THEN RAISE EXCEPTION 'Lançamento exige data de competência.'; END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.mcp_executar_operacao(_op_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE op public.mcp_operacoes; plano jsonb; item jsonb; tab text; idv uuid; atual jsonb; patch jsonb;
  novo jsonb; ins boolean; permitidos text[]; cols text; sels text; keyv text; refv text;
  refs jsonb:='{}'; vistos text[]:=ARRAY[]::text[]; antes jsonb:='[]'; depois jsonb:='[]'; resultv jsonb;
  usuario uuid:=auth.uid(); n integer; affected integer; privileged boolean;
  vendedor_proposto uuid; somente_corretor boolean; aplicados integer:=0; ignorados jsonb:='[]';
BEGIN
  IF usuario IS NULL THEN RAISE EXCEPTION 'Sessão inválida.'; END IF;
  SELECT * INTO op FROM public.mcp_operacoes WHERE id=_op_id AND user_id=usuario FOR UPDATE;
  IF op.id IS NULL THEN RAISE EXCEPTION 'Operação não encontrada.'; END IF;
  IF op.status<>'pending' THEN RAISE EXCEPTION 'Operação já processada (status: %).',op.status; END IF;
  IF op.expires_at<=now() THEN RAISE EXCEPTION 'Operação expirada; refaça o preparo.'; END IF;
  plano:=public.mcp_plano_esperado(op.tool_name,op.after_data,usuario);
  IF op.plano IS NULL OR op.plano IS DISTINCT FROM plano THEN RAISE EXCEPTION 'Plano não corresponde à ferramenta e à prévia persistida; refaça o preparo.'; END IF;
  n:=jsonb_array_length(plano->'inserts')+jsonb_array_length(plano->'updates');
  IF n<1 OR n>200 THEN RAISE EXCEPTION 'Operação deve conter entre 1 e 200 itens.'; END IF;
  privileged:=public.has_role(usuario,'admin') OR public.has_role(usuario,'gestor');
  FOR item,ins IN
    SELECT value,is_insert FROM (
      SELECT value,true AS is_insert,0 AS phase,ordinality FROM jsonb_array_elements(plano->'inserts') WITH ORDINALITY
      UNION ALL
      SELECT value,false AS is_insert,1 AS phase,ordinality FROM jsonb_array_elements(plano->'updates') WITH ORDINALITY
    ) entries ORDER BY phase,ordinality
  LOOP
    tab:=item->>'tabela';permitidos:=public.mcp_campos_permitidos(tab,ins);
    IF permitidos IS NULL THEN RAISE EXCEPTION 'Tabela não permitida: %',tab; END IF;
    IF tab IN ('categorias_despesa','subcategorias_despesa') AND NOT privileged THEN RAISE EXCEPTION 'A alteração de cadastros exige admin ou gestor.'; END IF;
    patch:=CASE WHEN ins THEN item->'row' ELSE item->'patch' END;
    IF patch IS NULL OR jsonb_typeof(patch)<>'object' THEN RAISE EXCEPTION 'Payload inválido em %.',tab; END IF;
    FOR keyv IN SELECT jsonb_object_keys(patch) LOOP
      IF NOT keyv=ANY(permitidos) THEN RAISE EXCEPTION 'Campo não permitido em %: %',tab,keyv; END IF;
    END LOOP;
    IF ins AND tab IN ('receitas','despesas','series_recorrencia') THEN
      IF patch?'user_id' AND patch->>'user_id' IS DISTINCT FROM usuario::text THEN RAISE EXCEPTION 'Proprietário incompatível.'; END IF;
      patch:=patch||jsonb_build_object('user_id',usuario);
    END IF;
    IF item?'refs' THEN
      FOR keyv,refv IN SELECT key,value FROM jsonb_each_text(item->'refs') LOOP
        IF keyv<>'serie_id' OR NOT keyv=ANY(permitidos) OR NOT refs?refv THEN RAISE EXCEPTION 'Referência simbólica inválida ou não resolvida.'; END IF;
        patch:=patch||jsonb_build_object(keyv,refs->>refv);
      END LOOP;
    END IF;
    IF patch='{}'::jsonb THEN RAISE EXCEPTION 'Operação sem campos.'; END IF;
    IF patch?'valor' AND (patch->>'valor')::numeric<0 THEN RAISE EXCEPTION 'Valor não pode ser negativo.'; END IF;
    IF patch?'nome' AND btrim(COALESCE(patch->>'nome',''))='' THEN RAISE EXCEPTION 'Nome não pode ser vazio.'; END IF;
    IF patch?'descricao' AND btrim(COALESCE(patch->>'descricao',''))='' THEN RAISE EXCEPTION 'Descrição não pode ser vazia.'; END IF;
    -- Only keys actually provided appear in INSERT/UPDATE. Omitted columns retain defaults/current values.
    SELECT string_agg(format('%I',k),',' ORDER BY k),string_agg(format('x.%I',k),',' ORDER BY k)
      INTO cols,sels FROM jsonb_object_keys(patch) k;
    IF ins THEN
      EXECUTE format('INSERT INTO public.%I(%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I,$1) x RETURNING to_jsonb(%I.*)',tab,cols,sels,tab,tab)
        INTO novo USING patch;
      idv:=(novo->>'id')::uuid;atual:=NULL;
      IF item?'ref' THEN
        IF refs?(item->>'ref') OR item->>'ref' IS NULL THEN RAISE EXCEPTION 'Referência simbólica duplicada.'; END IF;
        refs:=refs||jsonb_build_object(item->>'ref',idv);
      END IF;
    ELSE
      idv:=(item->>'id')::uuid;
      IF idv IS NULL OR tab||':'||idv=ANY(vistos) THEN RAISE EXCEPTION 'Registro ausente ou repetido no plano.'; END IF;
      vistos:=array_append(vistos,tab||':'||idv);
      IF tab IN ('receitas','despesas','series_recorrencia') THEN
        EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 AND user_id=$2 FOR UPDATE',tab) INTO atual USING idv,usuario;
      ELSE
        EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 FOR UPDATE',tab) INTO atual USING idv;
      END IF;
      IF atual IS NULL THEN RAISE EXCEPTION 'Registro % não encontrado ou sem acesso.',idv; END IF;
      IF item->>'versao' IS NULL THEN RAISE EXCEPTION 'Alteração sem versão de referência; refaça o preparo.'; END IF;
      somente_corretor:=false;
      IF tab='despesas' AND patch?'vendedor_id' THEN
        vendedor_proposto:=(patch->>'vendedor_id')::uuid;
        IF vendedor_proposto IS NULL THEN RAISE EXCEPTION 'Informe um vendedor_id UUID válido; esta operação não remove vínculos.'; END IF;
        -- Vendedores is the shared catalog of this project, not a per-user tenant table.
        -- Authenticated read visibility is also checked by the MCP handler under RLS.
        IF NOT has_table_privilege('authenticated','public.vendedores','SELECT') THEN RAISE EXCEPTION 'Sem acesso ao cadastro de corretores desta conta.'; END IF;
        PERFORM 1 FROM public.vendedores WHERE id=vendedor_proposto FOR KEY SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Corretor não encontrado no cadastro desta conta.'; END IF;
        -- Inactive sellers are intentionally accepted; never reactivate the catalog.
        IF atual->>'vendedor_id' IS NOT NULL AND (atual->>'vendedor_id')::uuid<>vendedor_proposto THEN
          RAISE EXCEPTION 'Conflito no lançamento %: já vinculado ao corretor %, proposto %. Nenhum vínculo será sobrescrito.',idv,atual->>'vendedor_id',vendedor_proposto;
        END IF;
        somente_corretor:=(patch-'vendedor_id')='{}'::jsonb;
        IF atual->>'vendedor_id'=vendedor_proposto::text THEN
          IF somente_corretor THEN
            ignorados:=ignorados||jsonb_build_array(jsonb_build_object('tabela',tab,'id',idv,'vendedor_id',vendedor_proposto,'motivo','Vínculo do corretor já estava correto; nenhuma gravação.'));
            CONTINUE;
          END IF;
          -- The link is already correct, but explicit changes to other fields still
          -- require the original version and retain all ordinary update safeguards.
          patch:=patch-'vendedor_id';
          SELECT string_agg(format('%I',k),',' ORDER BY k),string_agg(format('x.%I',k),',' ORDER BY k)
            INTO cols,sels FROM jsonb_object_keys(patch) k;
        END IF;
      END IF;
      IF (item->>'versao')::integer<>(atual->>'versao')::integer THEN RAISE EXCEPTION 'Registro foi alterado depois do preparo; refaça o preparo.'; END IF;
      IF op.tool_name='preparar_criacao_serie' AND atual->>'serie_id' IS NOT NULL THEN RAISE EXCEPTION 'Lançamento já está vinculado a uma série.'; END IF;
      EXECUTE format('UPDATE public.%I t SET (%s)=(SELECT %s FROM jsonb_populate_record(NULL::public.%I,$1) x) WHERE id=$2 RETURNING to_jsonb(t.*)',tab,cols,sels,tab)
        INTO novo USING patch,idv;
      GET DIAGNOSTICS affected=ROW_COUNT;
      IF affected<>1 THEN RAISE EXCEPTION 'Alteração não atingiu exatamente um registro.'; END IF;
      IF somente_corretor AND (novo-ARRAY['vendedor_id','updated_at','versao']) IS DISTINCT FROM (atual-ARRAY['vendedor_id','updated_at','versao']) THEN
        RAISE EXCEPTION 'A atualização do corretor tentou modificar outros campos; operação revertida.';
      END IF;
      antes:=antes||jsonb_build_array(atual);
    END IF;
    aplicados:=aplicados+1;
    depois:=depois||jsonb_build_array(novo);
    INSERT INTO public.mcp_auditoria_registros(operacao_id,user_id,tabela,registro_id,acao,antes,depois)
      VALUES(_op_id,usuario,tab,idv,CASE WHEN ins THEN 'insert' ELSE 'update' END,atual,novo);
  END LOOP;
  resultv:=jsonb_build_object('ok',true,'itens',aplicados,'total_solicitado',n,'total_ignorados',jsonb_array_length(ignorados),'ignorados',ignorados,'antes',antes,'depois',depois);
  UPDATE public.mcp_operacoes SET status='executed',executed_at=now(),item_count=aplicados,resultado=resultv WHERE id=_op_id;
  RETURN resultv;
END $$;
REVOKE ALL ON FUNCTION public.mcp_executar_operacao(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.mcp_executar_operacao(uuid) TO authenticated;
