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
- Build Vite e TypeScript (`tsc --noEmit -p tsconfig.app.json`) aprovados. Build mantém avisos preexistentes sobre tamanho do bundle e base Browserslist antiga.

Esses resultados não comprovam deploy, esquema remoto ou teste de carga concorrente entre sessões independentes. Registrar separadamente a versão do endpoint e a descoberta remota depois da publicação. Não executar vínculos reais como smoke test.

## Publicação

Aplicar a migração pelo fluxo Drizzle do projeto e publicar a Edge Function `odisseia-mcp` com `SERVER_VERSION = "1.4.0"`. A sincronização GitHub não substitui essas etapas. Confirmar o GET de saúde e a definição autenticada `tools/list`: `vendedor_id` deve aparecer na alteração individual e em `itens.items.properties` do lote; `sem_corretor` e `vendedor_id` na listagem. Não declarar uma atualização do cache do ChatGPT sem verificá-la.

### Evidências de publicação — 10/12/2026

- Implementação enviada ao GitHub no commit `ea989e5` e sincronizada no Lovable.
- O Lovable aplicou a migração 0005 pelo fluxo Drizzle e verificou as três funções resultantes. A ferramenta exigiu nova migração para disparar as pendentes: `0006_aplica_pendente_mcp_1_4.sql` contém somente `SELECT 1;`, com journal/snapshot registrados no commit `2f6cf0e`. Nenhuma migração antiga foi repetida.
- A conferência antes/depois feita no deploy registrou hashes idênticos para despesas (996 linhas, 71 com corretor), receitas (80) e vendedores (14). `mcp_operacoes` permaneceu com 464 linhas. Não houve vínculos nem operações pendentes reais.
- O commit da plataforma também registrou ajustes automáticos preexistentes em `package.json`, `bun.lock` e `drizzle.config.ts`; não foram removidos nem usados para alterar regras financeiras.
- Edge Function publicada. GET independente ao endpoint retornou HTTP 200: `{"status":"ok","name":"financeiro-odisseia","version":"1.4.0","transport":"streamable-http"}`.
- No ChatGPT, **Atualizar ferramentas** retornou **Ferramentas atualizadas**. O painel do aplicativo exibiu as novas descrições de alteração individual/lote com `vendedor_id` e da listagem de despesas com Corretor, sem desconectar a conta ou alterar permissões.
- Pelo conector autenticado, sondas de validação com UUID propositalmente inválido foram recusadas pelo servidor MCP com erro `-32602` em `vendedor_id` (individual) e `itens[0].vendedor_id` (lote). Ambas omitiram `tipo_lancamento`, sem erro desse campo. A rejeição ocorreu no schema antes de executar o handler ou gravar operação.
- A listagem remota reconheceu os novos parâmetros: `sem_corretor:true` com `vendedor_id` retornou o conflito de filtros esperado; `sem_corretor:false, limit:1, offset:0`, sem período, retornou uma despesa com `vendedor_id`, `vendedor_nome` e `corretor` preenchidos (total filtrado: 71). Nenhum valor ou dado pessoal foi reproduzido neste relatório.
- `sem_corretor:true, limit:1, offset:1`, sem período, retornou uma despesa com os três campos de Corretor nulos e respeitou a segunda página. Total filtrado: 920, excluindo cancelados por padrão.

A definição JSON integral de `tools/list` remoto não foi exportada. A comprovação remota é a atualização autenticada do catálogo pelo ChatGPT, suas descrições atuais e a validação dos parâmetros no servidor publicado; a inspeção integral do JSON schema está coberta pelos testes de protocolo locais. Testes positivos de confirmação permanecem exclusivamente no banco sintético isolado, conforme a restrição de não aplicar vínculos reais.

Se um chat antigo conservar o schema anterior, usar um novo chat com a conexão já atualizada, conforme o fluxo de [atualização de metadata documentado pela OpenAI](https://developers.openai.com/plugins/deploy/connect-chatgpt#refresh-metadata). Não é necessário desconectar/reconectar para esta publicação.

## Arquivos desta entrega

- Servidor: `supabase/functions/odisseia-mcp/server.ts`, `supabase/functions/odisseia-mcp/tools.ts`.
- Banco: `drizzle/migrations/0005_mcp_despesas_corretor.sql`, `drizzle/migrations/meta/0005_snapshot.json`, `drizzle/migrations/meta/_journal.json`.
- Testes: `src/test/mcpBrokerLink.test.ts`, `src/test/fakeSupabase.ts`, `src/test/financialReporting.test.tsx`.
- Documentação: `docs/MCP_CORRETOR_DESPESAS_1_4.md`.
- Registrados pelo Lovable durante a aplicação: `drizzle/migrations/0006_aplica_pendente_mcp_1_4.sql`, `drizzle/migrations/meta/0006_snapshot.json`, journal, `package.json`, `bun.lock`, `drizzle.config.ts`.
