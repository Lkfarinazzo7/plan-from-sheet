# MCP 1.4 — Corretor de despesas existentes

Implementação de 10/12/2026. A coluna é `public.despesas.vendedor_id`, a mesma usada pelo campo **Corretor** da tela Despesas. Nenhuma associação por texto de responsável ou descrição foi adicionada.

## Parâmetros e exemplos

`preparar_alteracao_lancamento` aceita `vendedor_id?: UUID` exclusivamente para despesas. `tipo_lancamento` pode ser omitido quando há `vendedor_id` e então assume `despesa`. Nas demais alterações, continua obrigatório. Os parâmetros anteriores permanecem compatíveis.

Exemplo com IDs fictícios — somente preparar, sem modificar a despesa:

```json
{"name":"preparar_alteracao_lancamento","arguments":{"id":"00000000-0000-4000-8000-000000000001","vendedor_id":"00000000-0000-4000-8000-000000000101"}}
```

`preparar_alteracao_lote` aceita `itens` com 1–200 objetos do mesmo schema e `motivo?: string`. Cada despesa pode receber um corretor diferente:

```json
{"name":"preparar_alteracao_lote","arguments":{"itens":[{"id":"00000000-0000-4000-8000-000000000001","vendedor_id":"00000000-0000-4000-8000-000000000101"},{"id":"00000000-0000-4000-8000-000000000002","vendedor_id":"00000000-0000-4000-8000-000000000102"}]}}
```

Cada item da prévia contém `corretor_atual` (objeto ou null), `corretor_proposto` (id, nome, ativo) e `situacao_corretor`: `alterar`, `ja_vinculado` ou `conflito`.

- Corretor inexistente ou não visível à sessão é recusado. Inativo é aceito, sem reativação.
- Vínculo atual diferente bloqueia a operação inteira; retorna conflito, prévia e `confirmation_id: null`. Não há sobrescrita nem aplicação parcial.
- Vínculo já correto é ignorado. Se todos estiverem corretos, retorna `status: "sem_alteracoes"`, sem operação pendente.
- Havendo alterações válidas, retorna `status: "pending"` e um único `confirmation_id`; a preparação não modifica despesas.
- `obter_operacao({confirmation_id})` consulta o estado. Somente após o usuário aceitar a prévia, `confirmar_operacao({confirmation_id})` executa o plano em uma transação. O mesmo ID não executa duas vezes.
- Se outro processo tiver associado o mesmo corretor depois da prévia, a confirmação ignora esse item sem UPDATE. Um corretor diferente causa rollback de todo o lote. Alterações concorrentes em outros campos exigem nova prévia.
- Não remove vínculos: `vendedor_id: null` é inválido.

`listar_despesas` acrescenta `vendedor_id?: UUID` e `sem_corretor?: boolean`, além dos filtros existentes. `true` lista somente desvinculadas, `false` somente vinculadas, omitido lista ambas. Não exige período; filtros são aplicados antes da paginação. `sem_corretor: true` e `vendedor_id` juntos são rejeitados.

```json
{"name":"listar_despesas","arguments":{"sem_corretor":true,"limit":50,"offset":0}}
```

Cada despesa expõe `vendedor_id`, `vendedor_nome`, `vendedor` (alias do nome) e `corretor: {id,nome} | null`. A paginação usa `limit` de 1–200 (padrão 50), `offset` a partir de zero e retorna `total_encontrado`. Cancelados permanecem excluídos por padrão, com consulta histórica por `incluir_cancelados: true`.

## Preservação e segurança

Enviar somente `id` e `vendedor_id` produz exclusivamente `patch: {vendedor_id}`. Não cria, duplica ou exclui lançamentos. UUID, valor, status, descrição, responsável, categoria, competência, vencimento, pagamento e demais campos de negócio permanecem iguais. Os metadados `updated_at` e `versao` avançam e a operação ganha auditoria. Um vínculo já correto não altera nem esses metadados.

A migração `drizzle/migrations/0005_mcp_despesas_corretor.sql` não contém backfill nem associações de dados. Atualiza somente três funções: allowlist, trigger de datas e confirmação transacional. O trigger anterior preenchia datas nulas em qualquer UPDATE; agora a alteração exclusiva de corretor preserva datas históricas ausentes. A RPC verifica a pós-condição e reverte tudo se outro trigger tentar modificar campos de negócio.

O cadastro `vendedores` atual é compartilhado no projeto e não possui coluna de tenant/conta/usuário. O servidor valida a visibilidade pelo cliente autenticado/RLS na preparação e novamente na confirmação. A RPC exige existência no catálogo do projeto e a propriedade da despesa por `auth.uid()`. Não foi inventado um isolamento por pessoa inexistente no modelo; uma futura arquitetura multi-tenant exigirá validação adicional no banco.

## Validação local

- Suíte: 222/222 testes aprovados em 16 arquivos, incluindo 22 novos testes de corretor pelo protocolo MCP (`tools/list` e `tools/call`).
- PostgreSQL sintético isolado (PGlite): 23/23 cenários aprovados com a migração real, triggers, RPC e papel authenticated. Não utiliza produção.
- Prova SQL: `same_uuid: true`, `changed_business_fields: ["vendedor_id"]`, metadados automáticos: `["updated_at", "versao"]`.
- Cobertura: individual/lote, preparação sem alteração, corretor inativo, pagamento histórico, datas NULL, conflitos, rollback, convergência, replay, propriedade, permissão, no-op, preservação de campos e compatibilidade das edições anteriores.
- Três testes antigos de apresentação do DRE foram atualizados para expandir o componente antes das asserções; nenhum componente ou cálculo financeiro mudou.

Esses resultados não comprovam deploy, esquema remoto ou teste de carga concorrente entre sessões independentes. Registrar separadamente a versão do endpoint e a descoberta remota depois da publicação. Não executar vínculos reais como smoke test.

## Publicação

Aplicar a migração pelo fluxo Drizzle do projeto e publicar a Edge Function `odisseia-mcp` com `SERVER_VERSION = "1.4.0"`. A sincronização GitHub não substitui essas etapas. Confirmar o GET de saúde e a definição autenticada `tools/list`: `vendedor_id` deve aparecer na alteração individual e em `itens.items.properties` do lote; `sem_corretor` e `vendedor_id` na listagem. Não declarar uma atualização do cache do ChatGPT sem verificá-la.
