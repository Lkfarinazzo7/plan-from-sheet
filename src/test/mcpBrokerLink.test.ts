/** Contrato MCP com transporte real em memória; nenhum dado/credencial de produção. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../../supabase/functions/odisseia-mcp/server';
import { TOOL } from '../../supabase/functions/odisseia-mcp/tools';
import { FakeDb } from './fakeSupabase';

type Row = Record<string, any>;
const uuid = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = uuid(9000), CAT = uuid(8000), ACTIVE = uuid(7000), INACTIVE = uuid(7001), OTHER = uuid(7002), HIDDEN = uuid(7003);
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function expense(n: number, extra: Row = {}): Row {
  return { id: uuid(n), user_id: USER, data: '2026-07-15', descricao: `Despesa histórica de teste ${n}`,
    responsavel: 'Responsável preservado', categoria_id: CAT, subcategoria_id: null, setor_id: null,
    unidade_negocio: 'Unidade sintética', valor: 125.73, status: 'Pago', tipo: 'Variável',
    competencia: null, vencimento: null, data_pagamento: null, observacoes: 'Não inferir nem preencher datas',
    recorrente: false, serie_id: null, ocorrencia: null, vendedor_id: null, cancelado: false,
    cancelado_em: null, motivo_cancelamento: null, versao: 1,
    created_at: '2026-07-15T12:00:00.000Z', updated_at: '2026-07-15T12:00:00.000Z', ...extra };
}
let db: FakeDb, client: Client;
let connections: Client[] = [];
async function connect(database: FakeDb) {
  const server = buildServer({ supabase: database.client(), userId: USER, email: null });
  const c = new Client({ name: 'broker-link-contract', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), c.connect(ct)]);
  connections.push(c);
  return c;
}
beforeEach(async () => {
  db = new FakeDb({
    despesas: [expense(1), expense(2), expense(3, { vendedor_id: ACTIVE }), expense(4, { vendedor_id: OTHER })],
    receitas: [], contratos: [], operadoras: [], setores_despesa: [], subcategorias_despesa: [],
    categorias_despesa: [{ id: CAT, nome: 'Categoria teste', ativo: true, grupo_dre: 'custos_variaveis' }],
    // Cadastro compartilhado do projeto: não possui user_id/account_id.
    vendedores: [
      { id: ACTIVE, nome: 'Corretor ativo de teste', ativo: true },
      { id: INACTIVE, nome: 'Corretor inativo histórico', ativo: false },
      { id: OTHER, nome: 'Outro corretor já vinculado', ativo: true },
      { id: HIDDEN, nome: 'Corretor não acessível', ativo: true },
    ],
    mcp_operacoes: [], mcp_auditoria_registros: [], user_roles: [], series_recorrencia: [],
  }, USER);
  db.hideIds('vendedores', [HIDDEN]);
  client = await connect(db);
});
afterEach(async () => { await Promise.all(connections.splice(0).map(c => c.close())); });
const call = (name: string, args: Row) => client.callTool({ name, arguments: args }) as Promise<any>;
async function success(name: string, args: Row) {
  const result = await call(name, args);
  expect(result.isError, result.content?.[0]?.text).not.toBe(true);
  return JSON.parse(result.content[0].text);
}
const link = (id: string, vendedor_id: string): Row => ({ tipo_lancamento: 'despesa', id, vendedor_id });
const financialSnapshot = () => JSON.stringify({ despesas: db.rows('despesas'), vendedores: db.rows('vendedores') });
const businessFields = (row: Row) => Object.fromEntries(Object.entries(row).filter(([key]) => !['vendedor_id', 'versao', 'updated_at'].includes(key)));
async function rejectWithoutOperation(args: Row, batch = false) {
  const before = financialSnapshot();
  const result = await call(batch ? TOOL.PREPARAR_ALTERACAO_LOTE : TOOL.PREPARAR_ALTERACAO_LANCAMENTO, args);
  expect(result.isError, result.content?.[0]?.text).toBe(true);
  expect(db.rows('mcp_operacoes')).toHaveLength(0);
  expect(financialSnapshot()).toBe(before);
  return result;
}

describe('vínculo de corretor em despesas pelo MCP', () => {
  it('publica vendedor_id UUID opcional no schema individual e de cada item do lote', async () => {
    const { tools } = await client.listTools();
    const single = tools.find(t => t.name === TOOL.PREPARAR_ALTERACAO_LANCAMENTO)!.inputSchema;
    expect(single.properties!.vendedor_id).toMatchObject({ type: 'string', format: 'uuid' });
    expect(single.required).not.toContain('vendedor_id');
    const batch: any = tools.find(t => t.name === TOOL.PREPARAR_ALTERACAO_LOTE)!.inputSchema.properties!.itens;
    expect(batch.items.properties.vendedor_id).toMatchObject({ type: 'string', format: 'uuid' });
    const list = tools.find(t => t.name === TOOL.LISTAR_DESPESAS)!.inputSchema;
    expect(list.properties!.sem_corretor).toMatchObject({ type: 'boolean' });
  });

  it('prepara com somente discriminador, ID e corretor inativo, sem alterar nenhum registro', async () => {
    const before = financialSnapshot();
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, link(uuid(1), INACTIVE));
    expect(prepared.status).toBe('pending');
    expect(prepared.confirmation_id).toBeTruthy();
    expect(JSON.stringify(prepared)).toContain('Corretor inativo histórico');
    const preview = prepared.previa?.[0] ?? prepared;
    expect(preview.corretor_atual).toBeNull();
    expect(preview.corretor_proposto).toEqual({ id: INACTIVE, nome: 'Corretor inativo histórico', ativo: false });
    expect(preview.situacao_corretor).toBe('alterar');
    expect(financialSnapshot()).toBe(before);
    const op = db.rows('mcp_operacoes')[0];
    expect(op.plano.updates).toHaveLength(1);
    expect(op.plano.updates[0].patch).toEqual({ vendedor_id: INACTIVE });
    expect(op.plano.inserts).toEqual([]);
  });

  it('confirma só o campo Corretor, mantém UUID, dados financeiros e datas ausentes e não reativa vendedor', async () => {
    const before = copy(db.rows('despesas'));
    const sellers = copy(db.rows('vendedores'));
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, link(uuid(1), INACTIVE));
    await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    const after = db.rows('despesas');
    expect(after).toHaveLength(before.length);
    expect(after[0].vendedor_id).toBe(INACTIVE);
    expect(businessFields(after[0])).toEqual(businessFields(before[0]));
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(db.rows('vendedores')).toEqual(sellers);
    expect(db.rows('mcp_auditoria_registros')).toHaveLength(1);
    const audit = db.rows('mcp_auditoria_registros')[0];
    expect(businessFields(audit.antes)).toEqual(businessFields(audit.depois));
    expect(audit.antes.vendedor_id).toBeNull();
    expect(audit.depois.vendedor_id).toBe(INACTIVE);
  });

  it('aceita literalmente apenas os dois IDs, inferindo despesa somente com vendedor_id', async () => {
    const before = copy(db.rows('despesas')[0]);
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, { id: uuid(1), vendedor_id: ACTIVE });
    expect(db.rows('mcp_operacoes')[0].plano.updates[0]).toMatchObject({ tabela: 'despesas', id: uuid(1), patch: { vendedor_id: ACTIVE } });
    await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(businessFields(db.rows('despesas')[0])).toEqual(businessFields(before));
    expect(db.rows('despesas')[0].vendedor_id).toBe(ACTIVE);
  });

  it('aceita lote de itens com somente ID da despesa e ID do corretor', async () => {
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LOTE, { itens: [{ id: uuid(1), vendedor_id: ACTIVE }, { id: uuid(2), vendedor_id: INACTIVE }] });
    expect(db.rows('mcp_operacoes')[0].plano.updates.map((r: Row) => r.tabela)).toEqual(['despesas', 'despesas']);
    await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(db.rows('despesas').slice(0, 2).map(r => r.vendedor_id)).toEqual([ACTIVE, INACTIVE]);
  });

  it('não infere tipo_lancamento em uma chamada antiga que não tenha vendedor_id', async () => {
    await rejectWithoutOperation({ id: uuid(1), observacoes: 'Não pode inferir origem silenciosamente' });
  });

  it('rejeita UUID inexistente no catálogo antes de criar operação', async () => {
    await rejectWithoutOperation(link(uuid(1), uuid(9999)));
  });

  it('rejeita corretor não visível pelo cliente autenticado sem inferir uma coluna de tenant', async () => {
    await rejectWithoutOperation(link(uuid(1), HIDDEN));
  });

  it('acesso ao corretor revogado entre prévia e confirmação bloqueia execução sem gravação financeira', async () => {
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, link(uuid(1), ACTIVE));
    db.hideIds('vendedores', [HIDDEN, ACTIVE]);
    const before = financialSnapshot();
    const result = await call(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(result.isError).toBe(true);
    expect(financialSnapshot()).toBe(before);
    expect(db.rows('mcp_auditoria_registros')).toHaveLength(0);
  });

  it('rejeita UUID malformado e null, sem permitir limpeza de vínculo por acidente', async () => {
    await rejectWithoutOperation(link(uuid(1), 'nao-e-uuid'));
    await rejectWithoutOperation({ ...link(uuid(1), ACTIVE), vendedor_id: null });
  });

  it('recusa alteração de outro corretor e apresenta atual/proposto na prévia de conflito', async () => {
    const result = await rejectWithoutOperation(link(uuid(4), ACTIVE));
    const content = JSON.stringify(result);
    expect(content).toContain('Outro corretor já vinculado');
    expect(content).toContain('Corretor ativo de teste');
    expect(content).toContain(uuid(4));
  });

  it('vínculo individual já correto não cria operação nem regrava metadados', async () => {
    const before = financialSnapshot();
    const result = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, link(uuid(3), ACTIVE));
    expect(result.confirmation_id).toBeFalsy();
    expect(db.rows('mcp_operacoes')).toHaveLength(0);
    expect(financialSnapshot()).toBe(before);
  });

  it('lote misto prepara uma confirmação e ignora vínculo que já está correto', async () => {
    const before = copy(db.rows('despesas'));
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LOTE, { itens: [link(uuid(1), INACTIVE), link(uuid(2), ACTIVE), link(uuid(3), ACTIVE)] });
    expect(db.rows('despesas')).toEqual(before);
    expect(db.rows('mcp_operacoes')).toHaveLength(1);
    const updates = db.rows('mcp_operacoes')[0].plano.updates;
    expect(updates).toHaveLength(2);
    expect(updates.map((x: any) => x.patch)).toEqual([{ vendedor_id: INACTIVE }, { vendedor_id: ACTIVE }]);
    const confirmed = await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(confirmed.status).toBe('executed');
    expect(db.rows('despesas')[0].vendedor_id).toBe(INACTIVE);
    expect(db.rows('despesas')[1].vendedor_id).toBe(ACTIVE);
    expect(db.rows('despesas')[2]).toEqual(before[2]);
    expect(db.rows('despesas').map(businessFields)).toEqual(before.map(businessFields));
    expect(db.rows('mcp_auditoria_registros')).toHaveLength(2);
  });

  it('lote inteiro já correto não cria operação vazia nem altera versões', async () => {
    const before = financialSnapshot();
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LOTE, { itens: [link(uuid(3), ACTIVE), link(uuid(4), OTHER)] });
    expect(prepared.confirmation_id).toBeFalsy();
    expect(db.rows('mcp_operacoes')).toHaveLength(0);
    expect(financialSnapshot()).toBe(before);
  });

  it('corretor já correto com outra edição explícita preserva a edição e omite vínculo redundante do patch', async () => {
    const before = copy(db.rows('despesas')[2]);
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, { ...link(uuid(3), ACTIVE), observacoes: 'Nova nota explicitamente solicitada' });
    expect(db.rows('mcp_operacoes')[0].plano.updates[0].patch).toEqual({ observacoes: 'Nova nota explicitamente solicitada' });
    await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(db.rows('despesas')[2]).toEqual({ ...before, observacoes: 'Nova nota explicitamente solicitada', versao: 2 });
  });

  it('item de lote com corretor inexistente impede preparar os demais', async () => {
    await rejectWithoutOperation({ itens: [link(uuid(1), ACTIVE), link(uuid(2), uuid(9999))] }, true);
  });

  it('um conflito na prévia bloqueia o lote inteiro, inclusive o item inicialmente válido', async () => {
    const result = await rejectWithoutOperation({ itens: [link(uuid(1), ACTIVE), link(uuid(4), INACTIVE)] }, true);
    expect(JSON.stringify(result)).toContain('Outro corretor já vinculado');
    expect(JSON.stringify(result)).toContain('Corretor inativo histórico');
  });

  it('conflito surgido após preparo aborta toda a confirmação e não sobrescreve vínculo', async () => {
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LOTE, { itens: [link(uuid(1), ACTIVE), link(uuid(2), INACTIVE)] });
    db.rows('despesas')[1].vendedor_id = OTHER;
    db.rows('despesas')[1].versao += 1;
    const before = financialSnapshot();
    const result = await call(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(result.isError).toBe(true);
    expect(financialSnapshot()).toBe(before);
    expect(db.rows('mcp_auditoria_registros')).toHaveLength(0);
  });

  it('vínculo que convergiu entre prévia e confirmação é ignorado sem nova gravação', async () => {
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, link(uuid(1), ACTIVE));
    db.rows('despesas')[0].vendedor_id = ACTIVE;
    db.rows('despesas')[0].versao += 1;
    const before = financialSnapshot();
    await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(financialSnapshot()).toBe(before);
    expect(db.rows('mcp_auditoria_registros')).toHaveLength(0);
    const result = db.rows('mcp_operacoes')[0].resultado;
    expect(result).toMatchObject({ itens: 0, total_solicitado: 1, total_ignorados: 1 });
    expect(result.ignorados).toEqual([expect.objectContaining({ id: uuid(1), vendedor_id: ACTIVE })]);
  });

  it('replay não produz segunda atualização nem segunda auditoria', async () => {
    const prepared = await success(TOOL.PREPARAR_ALTERACAO_LANCAMENTO, link(uuid(1), ACTIVE));
    await success(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    const before = financialSnapshot();
    const result = await call(TOOL.CONFIRMAR_OPERACAO, { confirmation_id: prepared.confirmation_id });
    expect(result.isError).toBe(true);
    expect(financialSnapshot()).toBe(before);
    expect(db.rows('mcp_auditoria_registros')).toHaveLength(1);
  });

  it('listar_despesas publica ID e nome de Corretor e não confunde responsável', async () => {
    const listed = await success(TOOL.LISTAR_DESPESAS, { limit: 20 });
    const row = listed.itens.find((x: Row) => x.id === uuid(3));
    expect(row.vendedor_id).toBe(ACTIVE);
    expect(row.vendedor_nome).toBe('Corretor ativo de teste');
    expect(row.responsavel).toBe('Responsável preservado');
  });

  it('filtra sem corretor antes de paginar e permite histórico inteiro sem período', async () => {
    db.rows('despesas')[0].data = '2019-01-01';
    db.rows('despesas')[1].data = '2030-01-01';
    const first = await success(TOOL.LISTAR_DESPESAS, { sem_corretor: true, limit: 1, offset: 0 });
    const second = await success(TOOL.LISTAR_DESPESAS, { sem_corretor: true, limit: 1, offset: 1 });
    expect(first.total_encontrado).toBe(2);
    expect(second.total_encontrado).toBe(2);
    expect([...first.itens, ...second.itens].map((r: Row) => r.id).sort()).toEqual([uuid(1), uuid(2)]);
    expect([...first.itens, ...second.itens].every((r: Row) => r.vendedor_id == null)).toBe(true);
  });
});
