import { randomUUID } from 'node:crypto';
import type {
  ContaFinanceira,
  ContasDaEmpresa,
  DocumentoDetalhe,
  DocumentosDaEmpresa,
  ErroResposta,
  Me,
  Obra,
  PainelFinanceiro,
  Parceiro,
  ParceirosDaEmpresa,
  PedidoDetalhe,
} from '@gestao-obras/contracts';
import { dividirEmParcelas } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { adicionarMembro, cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';
import { ateCotacaoSelecionada } from './apoio-compras';

let app: FastifyInstance;
let ana: Sessao; // ADMIN da empresa Alfa
let marcos: Sessao; // MEMBRO da empresa Alfa
let bruno: Sessao; // ADMIN de outra empresa
let empresaAna: string;
let empresaBruno: string;
let idAna: string;
let idMarcos: string;
let idBruno: string;
let appDb: pg.Client;

const base = (empresa = empresaAna) => `/api/empresas/${empresa}`;
const idDe = async (s: Sessao) => ((await pedir(app, 'GET', '/api/me', { cookie: s.cookie })).json() as Me).usuario.id;
const erroDe = (resposta: { json: () => unknown }) => (resposta.json() as ErroResposta).codigo;
const novaChave = () => `teste-${randomUUID()}`;

// Datas fixas: as baixas ficam no passado; os vencimentos, um no passado e outro distante.
const ABERTURA = '2026-01-01';
const DIA_BAIXA = '2026-06-10';
const VENCIDO = '2026-03-10';
const FUTURO = '2099-01-10';

async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [usuarioId, empresaId]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
  }
}

async function criar<T>(url: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna): Promise<T> {
  const r = await pedir(app, 'POST', `${base(empresa)}${url}`, { cookie, payload });
  if (r.statusCode !== 201) throw new Error(`${url}: ${r.statusCode} ${r.body}`);
  return r.json() as T;
}

const novaConta = (nome: string, saldoInicialCentavos = '0', cookie = ana.cookie, empresa = empresaAna) =>
  criar<ContaFinanceira>('/contas', { nome, tipo: 'BANCO', saldoInicialCentavos, dataAbertura: ABERTURA }, cookie, empresa);
const novoParceiro = (nome: string, papeis: { ehFornecedor: boolean; ehCliente: boolean }, cookie = ana.cookie, empresa = empresaAna) =>
  criar<Parceiro>('/parceiros', { nome, ...papeis }, cookie, empresa);
const novaObra = async (nome: string) => (await criar<Obra>('/obras', { nome, tipo: 'EXECUCAO_CLIENTE' })).id;

const lerContas = async (cookie = ana.cookie) =>
  ((await pedir(app, 'GET', `${base()}/contas`, { cookie })).json() as ContasDaEmpresa).contas;
const saldoDa = async (contaId: string) => (await lerContas()).find((c) => c.id === contaId)?.saldoAtualCentavos;

/** Corpo de documento: valor principal e parcelas [vencimento, centavos]. */
function corpoDocumento(valor: string, parcelas: [string, string][], extras: Record<string, unknown> = {}) {
  return {
    chaveIdempotencia: novaChave(),
    descricao: 'Documento de teste',
    dataEmissao: '2026-02-01',
    competencia: '2026-02',
    valorPrincipalCentavos: valor,
    parcelas: parcelas.map(([vencimento, valorCentavos]) => ({ vencimento, valorCentavos })),
    ...extras,
  };
}

const lancar = (payload: unknown, cookie = ana.cookie, empresa = empresaAna) =>
  pedir(app, 'POST', `${base(empresa)}/documentos`, { cookie, payload });
const cobrar = (pedidoId: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna) =>
  pedir(app, 'POST', `${base(empresa)}/pedidos/${pedidoId}/documentos`, { cookie, payload });
const lerDoc = async (id: string, cookie = ana.cookie) =>
  (await pedir(app, 'GET', `${base()}/documentos/${id}`, { cookie })).json() as DocumentoDetalhe;
const lerPedido = async (id: string) => (await pedir(app, 'GET', `${base()}/pedidos/${id}`, { cookie: ana.cookie })).json() as PedidoDetalhe;

const baixar = (parcelaId: string, contaId: string, valorCentavos: string, extras: Record<string, unknown> = {}, cookie = ana.cookie, empresa = empresaAna) =>
  pedir(app, 'POST', `${base(empresa)}/parcelas/${parcelaId}/baixas`, {
    cookie,
    payload: { chaveIdempotencia: novaChave(), contaId, dataBaixa: DIA_BAIXA, valorCentavos, ...extras },
  });
const estornar = (baixaId: string, versao: number, motivo = 'Pagamento lançado na parcela errada.', cookie = ana.cookie, empresa = empresaAna) =>
  pedir(app, 'POST', `${base(empresa)}/baixas/${baixaId}/estornar`, { cookie, payload: { versao, motivo } });
const cancelarDoc = (doc: { id: string; versao: number }, motivo = 'Lançado em duplicidade.', cookie = ana.cookie, empresa = empresaAna) =>
  pedir(app, 'POST', `${base(empresa)}/documentos/${doc.id}/cancelar`, { cookie, payload: { versao: doc.versao, motivo } });
const painel = async (consulta = '', cookie = ana.cookie) =>
  (await pedir(app, 'GET', `${base()}/financeiro/painel${consulta}`, { cookie })).json() as PainelFinanceiro;

/** Pedido emitido com total final de R$ 2.080,00 (materiais 1.980,67 + frete 150,00 − desconto 50,67). */
async function novoPedido(nome: string, opcoes: Parameters<typeof ateCotacaoSelecionada>[4] = {}) {
  const cenario = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, nome, opcoes);
  const pedido = await criar<PedidoDetalhe>(`/cotacoes/${cenario.selecionada.id}/pedido`, {});
  return { cenario, pedido };
}

/** Documento a pagar manual, sem obra, com o fornecedor informado. */
async function documentoAPagar(fornecedorId: string, valor: string, parcelas: [string, string][], extras: Record<string, unknown> = {}) {
  const r = await lancar(corpoDocumento(valor, parcelas, { natureza: 'PAGAR', parceiroId: fornecedorId, ...extras }));
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as DocumentoDetalhe;
}

let fornecedor: Parceiro;
let cliente: Parceiro;

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
  ana = await cadastrar(app, 'Ana');
  marcos = await cadastrar(app, 'Marcos');
  bruno = await cadastrar(app, 'Bruno');
  empresaAna = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Alfa');
  empresaBruno = await criarEmpresa(app, bruno.cookie, 'Construtora Exemplo Ômega');
  [idAna, idMarcos, idBruno] = await Promise.all([idDe(ana), idDe(marcos), idDe(bruno)]);
  await adicionarMembro(empresaAna, idMarcos, 'MEMBRO');
  appDb = new pg.Client({ connectionString: config.urlApp });
  await appDb.connect();

  fornecedor = await novoParceiro('Fornecedor Financeiro Exemplo', { ehFornecedor: true, ehCliente: false });
  cliente = await novoParceiro('Cliente Financeiro Exemplo', { ehFornecedor: false, ehCliente: true });
});

afterAll(async () => {
  await appDb.end();
  await app.close();
  await pool.end();
});

describe('parceiros: cliente e fornecedor', () => {
  it('um parceiro pode ser cliente, fornecedor ou os dois; cadastros antigos são preservados', async () => {
    // Cadastro pela rota antiga de fornecedores: continua fornecedor, sem virar cliente.
    const antigo = await criar<Parceiro>('/fornecedores', { nome: 'Fornecedor cadastrado pela rota antiga' });
    expect(antigo).toMatchObject({ ehFornecedor: true, ehCliente: false });

    const ambos = await novoParceiro('Parceiro cliente e fornecedor', { ehFornecedor: true, ehCliente: true });
    expect(ambos).toMatchObject({ ehFornecedor: true, ehCliente: true, ativo: true });

    // O fornecedor antigo passa a ser também cliente, sem perder o papel de fornecedor.
    const editado = await pedir(app, 'PUT', `${base()}/parceiros/${antigo.id}`, {
      cookie: ana.cookie,
      payload: { ...antigo, ehCliente: true },
    });
    expect(editado.statusCode, editado.body).toBe(200);
    expect(editado.json()).toMatchObject({ ehFornecedor: true, ehCliente: true, versao: 2 });

    const semPapel = await pedir(app, 'POST', `${base()}/parceiros`, { cookie: ana.cookie, payload: { nome: 'Sem papel', ehFornecedor: false, ehCliente: false } });
    expect(semPapel.statusCode).toBe(400);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update parceiro set eh_fornecedor = false, eh_cliente = false where id = $1`, [ambos.id])).rejects.toThrow(/parceiro_tem_papel/);
    });

    const listar = async (consulta: string) =>
      ((await pedir(app, 'GET', `${base()}/parceiros${consulta}`, { cookie: ana.cookie })).json() as ParceirosDaEmpresa).parceiros.map((p) => p.id);
    expect(await listar('?papel=CLIENTE')).toEqual(expect.arrayContaining([cliente.id, ambos.id, antigo.id]));
    expect(await listar('?papel=CLIENTE')).not.toContain(fornecedor.id);
    expect(await listar('?papel=FORNECEDOR')).toEqual(expect.arrayContaining([fornecedor.id, ambos.id, antigo.id]));
    expect(await listar('?papel=FORNECEDOR')).not.toContain(cliente.id);
    // A lista de fornecedores das cotações continua trazendo só fornecedores.
    const fornecedores = (await pedir(app, 'GET', `${base()}/fornecedores`, { cookie: ana.cookie })).json() as { fornecedores: Parceiro[] };
    expect(fornecedores.fornecedores.map((f) => f.id)).not.toContain(cliente.id);
  });
});

describe('contas financeiras', () => {
  it('cadastra banco e caixa com saldo inicial, abertura e responsável', async () => {
    const banco = await novaConta('Banco Exemplo — conta corrente', '1500000');
    const caixa = await criar<ContaFinanceira>('/contas', { nome: 'Caixa da obra', tipo: 'CAIXA', saldoInicialCentavos: '-2500', dataAbertura: '2026-02-15' });
    expect(banco).toMatchObject({
      tipo: 'BANCO',
      saldoInicialCentavos: '1500000',
      saldoAtualCentavos: '1500000',
      dataAbertura: ABERTURA,
      responsavelNome: 'Ana',
      movimentada: false,
      ativo: true,
      versao: 1,
    });
    expect(caixa).toMatchObject({ tipo: 'CAIXA', saldoInicialCentavos: '-2500', saldoAtualCentavos: '-2500' });
    expect(typeof banco.saldoAtualCentavos).toBe('string');

    for (const invalido of [{ saldoInicialCentavos: '10.50' }, { saldoInicialCentavos: 1000 }, { dataAbertura: '2026-02-30' }, { tipo: 'POUPANCA' }, { nome: ' ' }]) {
      const r = await pedir(app, 'POST', `${base()}/contas`, {
        cookie: ana.cookie,
        payload: { nome: 'Conta', tipo: 'BANCO', saldoInicialCentavos: '0', dataAbertura: ABERTURA, ...invalido },
      });
      expect(r.statusCode, JSON.stringify(invalido)).toBe(400);
    }
  });

  it('depois de movimentada, saldo inicial e abertura não mudam; o saldo atual sai dos movimentos válidos', async () => {
    const conta = await novaConta('Conta movimentada', '100000');
    const editar = (campos: Record<string, unknown>, versao: number) =>
      pedir(app, 'PUT', `${base()}/contas/${conta.id}`, {
        cookie: ana.cookie,
        payload: { nome: conta.nome, tipo: conta.tipo, saldoInicialCentavos: conta.saldoInicialCentavos, dataAbertura: conta.dataAbertura, ativo: true, versao, ...campos },
      });

    // Antes de movimentar, o saldo inicial pode ser corrigido.
    const corrigida = await editar({ saldoInicialCentavos: '120000' }, 1);
    expect(corrigida.statusCode, corrigida.body).toBe(200);
    expect(corrigida.json()).toMatchObject({ saldoInicialCentavos: '120000', saldoAtualCentavos: '120000', versao: 2 });
    expect((await editar({ nome: 'Outro nome' }, 1)).statusCode).toBe(409); // versão antiga

    // Pagamento de 30.000 e recebimento de 5.000 na mesma conta.
    const pagar = await documentoAPagar(fornecedor.id, '50000', [[FUTURO, '50000']]);
    const receber = (await lancar(corpoDocumento('5000', [[FUTURO, '5000']], { natureza: 'RECEBER', parceiroId: cliente.id }))).json() as DocumentoDetalhe;
    expect((await baixar(pagar.parcelas[0]?.id ?? '', conta.id, '30000')).statusCode).toBe(201);
    expect((await baixar(receber.parcelas[0]?.id ?? '', conta.id, '5000')).statusCode).toBe(201);

    const depois = (await lerContas()).find((c) => c.id === conta.id);
    // 120000 − 30000 + 5000
    expect(depois).toMatchObject({ saldoInicialCentavos: '120000', saldoAtualCentavos: '95000', movimentada: true });

    // Agora o saldo inicial e a abertura estão travados, na API e no banco.
    for (const campos of [{ saldoInicialCentavos: '999999' }, { dataAbertura: '2025-12-01' }]) {
      const r = await editar(campos, 2);
      expect([r.statusCode, erroDe(r)]).toEqual([409, 'CONTA_MOVIMENTADA']);
    }
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update conta_financeira set saldo_inicial_centavos = 1 where id = $1`, [conta.id])).rejects.toThrow(/ja movimentada/);
    });
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`delete from conta_financeira where id = $1`, [conta.id])).rejects.toThrow(/permission denied/);
    });
    // Nome e situação continuam editáveis.
    const renomeada = await editar({ nome: 'Conta renomeada', ativo: false, saldoInicialCentavos: '120000' }, 2);
    expect(renomeada.statusCode, renomeada.body).toBe(200);
    expect(renomeada.json()).toMatchObject({ nome: 'Conta renomeada', ativo: false, saldoAtualCentavos: '95000' });
  });
});

describe('documentos a pagar e a receber', () => {
  it('registra documento da empresa (sem obra) e documento de obra, com parcelas em centavos exatos', async () => {
    const semObra = await documentoAPagar(fornecedor.id, '100000', [[VENCIDO, '33333'], [FUTURO, '33333'], [FUTURO, '33334']], {
      descricao: 'Aluguel do escritório',
      competencia: '2026-03',
    });
    expect(semObra).toMatchObject({
      natureza: 'PAGAR',
      status: 'ABERTO',
      atrasado: true, // a primeira parcela venceu e tem saldo
      parceiroId: fornecedor.id,
      parceiroNome: fornecedor.nome,
      obraId: null,
      obraNome: null,
      pedidoId: null,
      descricao: 'Aluguel do escritório',
      dataEmissao: '2026-02-01',
      competencia: '2026-03',
      valorPrincipalCentavos: '100000',
      baixadoCentavos: '0',
      saldoCentavos: '100000',
      proximoVencimento: VENCIDO,
      criadoPorNome: 'Ana',
      versao: 1,
      podeCancelar: true,
    });
    expect(semObra.parcelas.map((p) => [p.numero, p.vencimento, p.valorCentavos, p.saldoCentavos, p.status])).toEqual([
      [1, VENCIDO, '33333', '33333', 'VENCIDA'],
      [2, FUTURO, '33333', '33333', 'ABERTA'],
      [3, FUTURO, '33334', '33334', 'ABERTA'],
    ]);
    expect(typeof semObra.valorPrincipalCentavos).toBe('string');
    expect(semObra.eventos.map((e) => [e.tipo, e.usuarioNome])).toEqual([['DOCUMENTO_REGISTRADO', 'Ana']]);

    const obraId = await novaObra('Obra com documento a receber');
    const r = await lancar(corpoDocumento('250000', [[FUTURO, '250000']], { natureza: 'RECEBER', parceiroId: cliente.id, obraId, descricao: 'Medição 1' }));
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ natureza: 'RECEBER', obraId, obraNome: 'Obra com documento a receber', atrasado: false, status: 'ABERTO' });

    const lista = async (consulta: string) =>
      ((await pedir(app, 'GET', `${base()}/documentos${consulta}`, { cookie: ana.cookie })).json() as DocumentosDaEmpresa).documentos.map((d) => d.id);
    expect(await lista('?semObra=true')).toContain(semObra.id);
    expect(await lista(`?obraId=${obraId}`)).toEqual([(r.json() as DocumentoDetalhe).id]);
    expect(await lista('?natureza=RECEBER')).not.toContain(semObra.id);
    expect(await lista('?situacao=ATRASADO')).toContain(semObra.id);
  });

  it('a soma das parcelas tem de ser exatamente o principal, na API e no banco', async () => {
    const corpo = (valor: string, parcelas: [string, string][]) =>
      corpoDocumento(valor, parcelas, { natureza: 'PAGAR', parceiroId: fornecedor.id });
    for (const [valor, parcelas] of [
      ['100000', [[FUTURO, '50000'], [FUTURO, '49999']]],
      ['100000', [[FUTURO, '50000'], [FUTURO, '50001']]],
      ['100000', []],
    ] as [string, [string, string][]][]) {
      const r = await lancar(corpo(valor, parcelas));
      expect(r.statusCode, JSON.stringify(parcelas)).toBe(400);
    }
    for (const invalido of [
      { valorPrincipalCentavos: '0', parcelas: [{ vencimento: FUTURO, valorCentavos: '0' }] },
      { valorPrincipalCentavos: '-100', parcelas: [{ vencimento: FUTURO, valorCentavos: '-100' }] },
      { valorPrincipalCentavos: '100.50', parcelas: [{ vencimento: FUTURO, valorCentavos: '100.50' }] },
      { valorPrincipalCentavos: 1000, parcelas: [{ vencimento: FUTURO, valorCentavos: 1000 }] },
      { parcelas: [{ vencimento: '2026-02-30', valorCentavos: '100000' }] },
      { competencia: '2026-13' },
      { dataEmissao: '2026-04-31' },
      { descricao: '  ' },
      { natureza: 'OUTRA' },
    ]) {
      const r = await lancar({ ...corpo('100000', [[FUTURO, '100000']]), ...invalido });
      expect(r.statusCode, JSON.stringify(invalido)).toBe(400);
    }

    // No banco: a soma é conferida ao confirmar a transação.
    await appDb.query('BEGIN');
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [idAna, empresaAna]);
    const novo = await appDb.query<{ id: string }>(
      `insert into documento_financeiro (empresa_id, natureza, parceiro_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
       values ($1, 'PAGAR', $2, 99001, 'Soma errada', '2026-02-01', '2026-02-01', 100000, 'soma-errada-direto', 'x', $3) returning id`,
      [empresaAna, fornecedor.id, idAna],
    );
    await appDb.query(`insert into parcela (empresa_id, documento_id, numero, vencimento, valor_centavos) values ($1, $2, 1, $3, 99999)`, [
      empresaAna,
      novo.rows[0]?.id,
      FUTURO,
    ]);
    await expect(appDb.query('COMMIT')).rejects.toThrow(/soma das parcelas difere/);
    await appDb.query('ROLLBACK');

    // Dividir em parcelas iguais deixa o resto na última, sem perder centavos.
    expect(dividirEmParcelas(100000n, 3)).toEqual([33333n, 33333n, 33334n]);
    expect(dividirEmParcelas(208000n, 7).reduce((a, b) => a + b, 0n)).toBe(208000n);
  });

  it('a natureza exige o papel certo do parceiro', async () => {
    const pagarComCliente = await lancar(corpoDocumento('1000', [[FUTURO, '1000']], { natureza: 'PAGAR', parceiroId: cliente.id }));
    const receberComFornecedor = await lancar(corpoDocumento('1000', [[FUTURO, '1000']], { natureza: 'RECEBER', parceiroId: fornecedor.id }));
    expect([pagarComCliente.statusCode, receberComFornecedor.statusCode]).toEqual([400, 400]);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into documento_financeiro (empresa_id, natureza, parceiro_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
           values ($1, 'RECEBER', $2, 99002, 'Papel errado', '2026-02-01', '2026-02-01', 1000, 'papel-errado-direto', 'x', $3)`,
          [empresaAna, fornecedor.id, idAna],
        ),
      ).rejects.toThrow(/a receber exige parceiro cliente/);
    });
  });

  it('valores confirmados não mudam: correção é cancelamento e novo lançamento', async () => {
    const doc = await documentoAPagar(fornecedor.id, '100000', [[FUTURO, '60000'], [FUTURO, '40000']]);
    const tentativas: [string, unknown[], RegExp][] = [
      [`update documento_financeiro set valor_principal_centavos = 1 where id = $1`, [doc.id], /confirmado e imutavel/],
      [`update documento_financeiro set descricao = 'Alterada' where id = $1`, [doc.id], /confirmado e imutavel/],
      [`update documento_financeiro set parceiro_id = $2 where id = $1`, [doc.id, cliente.id], /confirmado e imutavel/],
      [`update parcela set valor_centavos = 1 where documento_id = $1`, [doc.id], /permission denied/],
      [`delete from parcela where documento_id = $1`, [doc.id], /permission denied/],
      [`delete from documento_financeiro where id = $1`, [doc.id], /permission denied/],
      // Parcela extra em documento já confirmado.
      [`insert into parcela (empresa_id, documento_id, numero, vencimento, valor_centavos) values ($2, $1, 9, '2099-01-01', 1)`, [doc.id, empresaAna], /parcelas so entram na criacao/],
    ];
    for (const [comando, parametros, erro] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }
    expect(await lerDoc(doc.id)).toEqual(doc);

    // Cancelamento com motivo; depois, novo lançamento com o valor certo.
    for (const motivo of ['', '  ', 'abc']) expect((await cancelarDoc(doc, motivo)).statusCode).toBe(400);
    expect((await cancelarDoc({ id: doc.id, versao: 99 })).statusCode).toBe(409);
    const cancelado = await cancelarDoc(doc, 'Valor lançado errado.');
    expect(cancelado.statusCode, cancelado.body).toBe(200);
    expect(cancelado.json()).toMatchObject({
      status: 'CANCELADO',
      atrasado: false,
      saldoCentavos: '0',
      canceladoPorNome: 'Ana',
      motivoCancelamento: 'Valor lançado errado.',
      podeCancelar: false,
      valorPrincipalCentavos: '100000',
    });
    expect((cancelado.json() as DocumentoDetalhe).parcelas.map((p) => p.status)).toEqual(['CANCELADA', 'CANCELADA']);
    const depois = cancelado.json() as DocumentoDetalhe;
    expect([(await cancelarDoc(depois)).statusCode, erroDe(await cancelarDoc(depois))]).toEqual([409, 'DOCUMENTO_CANCELADO']);
  });
});

describe('contas a pagar a partir do pedido', () => {
  it('gera cobrança explícita copiando fornecedor, obra e referências; limita ao saldo a faturar', async () => {
    const { cenario, pedido } = await novoPedido('Obra cobrança de pedido');
    // Emitir o pedido não gera cobrança.
    expect(pedido.financeiro).toEqual({ totalContratadoCentavos: '208000', documentadoCentavos: '0', saldoAFaturarCentavos: '208000', documentos: [] });

    // Recebimento físico também não gera cobrança.
    const comRecebimento = await pedir(app, 'POST', `${base()}/pedidos/${pedido.id}/recebimentos`, {
      cookie: ana.cookie,
      payload: { chaveIdempotencia: novaChave(), dataRecebimento: '2027-03-20', itens: [{ pedidoItemId: pedido.itens[0]?.id, quantidade: '4' }] },
    });
    expect(comRecebimento.statusCode).toBe(201);
    expect((comRecebimento.json() as PedidoDetalhe).financeiro.documentos).toEqual([]);

    // 1ª cobrança parcial: R$ 1.000,00 em duas parcelas.
    const r1 = await cobrar(pedido.id, corpoDocumento('100000', [[FUTURO, '50000'], [FUTURO, '50000']], { descricao: undefined }));
    expect(r1.statusCode, r1.body).toBe(201);
    const doc1 = r1.json() as DocumentoDetalhe;
    expect(doc1).toMatchObject({
      natureza: 'PAGAR',
      parceiroId: cenario.selecionada.fornecedorId,
      parceiroNome: cenario.selecionada.fornecedorNome,
      obraId: cenario.obraId,
      pedidoId: pedido.id,
      pedidoNumero: pedido.numero,
      descricao: `Pedido de compra nº ${pedido.numero}`,
      valorPrincipalCentavos: '100000',
    });
    expect((await lerPedido(pedido.id)).financeiro).toMatchObject({ totalContratadoCentavos: '208000', documentadoCentavos: '100000', saldoAFaturarCentavos: '108000' });

    // Acima do saldo a faturar é recusado; o limite já inclui frete e desconto uma única vez.
    const acima = await cobrar(pedido.id, corpoDocumento('108001', [[FUTURO, '108001']]));
    expect([acima.statusCode, erroDe(acima)]).toEqual([409, 'VALOR_ACIMA_DO_SALDO_A_FATURAR']);

    // 2ª cobrança fecha exatamente o total do pedido.
    const doc2 = (await cobrar(pedido.id, corpoDocumento('108000', [[FUTURO, '108000']]))).json() as DocumentoDetalhe;
    const cheio = (await lerPedido(pedido.id)).financeiro;
    expect(cheio).toMatchObject({ documentadoCentavos: '208000', saldoAFaturarCentavos: '0' });
    expect(cheio.documentos.map((d) => [d.id, d.status, d.valorPrincipalCentavos]).sort()).toEqual(
      [[doc1.id, 'ABERTO', '100000'], [doc2.id, 'ABERTO', '108000']].sort(),
    );
    const semSaldo = await cobrar(pedido.id, corpoDocumento('1', [[FUTURO, '1']]));
    expect(semSaldo.statusCode).toBe(409);

    // Cancelar um documento devolve o valor ao saldo a faturar.
    expect((await cancelarDoc(doc2)).statusCode).toBe(200);
    expect((await lerPedido(pedido.id)).financeiro).toMatchObject({ documentadoCentavos: '100000', saldoAFaturarCentavos: '108000' });
    expect((await cobrar(pedido.id, corpoDocumento('108000', [[FUTURO, '108000']]))).statusCode).toBe(201);

    // Os valores do pedido não mudam com as cobranças.
    const final = await lerPedido(pedido.id);
    expect(final).toMatchObject({ totalFinalCentavos: '208000', freteCentavos: '15000', descontoCentavos: '5067', totalMateriaisCentavos: '198067' });
    expect(final.eventos.filter((e) => e.tipo === 'DOCUMENTO_GERADO')).toHaveLength(3);
  });

  it('o banco também limita ao total do pedido e amarra fornecedor e obra', async () => {
    const { cenario, pedido } = await novoPedido('Obra limite no banco');
    const inserir = (valor: number, parceiroId: string, obraId: string | null, numero: number) =>
      appDb.query(
        `insert into documento_financeiro (empresa_id, natureza, parceiro_id, obra_id, pedido_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
         values ($1, 'PAGAR', $2, $3, $4, $5, 'Direto', '2026-02-01', '2026-02-01', $6, $7, 'x', $8)`,
        [empresaAna, parceiroId, obraId, pedido.id, numero, valor, `direto-${numero}`, idAna],
      );
    const outraObra = await novaObra('Obra alheia ao pedido');
    const casos: [() => Promise<unknown>, RegExp][] = [
      [() => inserir(208001, cenario.selecionada.fornecedorId, cenario.obraId, 99101), /acima do saldo a faturar/],
      [() => inserir(1000, fornecedor.id, cenario.obraId, 99102), /documento_pedido_fk/],
      [() => inserir(1000, cenario.selecionada.fornecedorId, outraObra, 99103), /documento_pedido_fk/],
      [() => inserir(1000, cenario.selecionada.fornecedorId, null, 99104), /documento_origem_coerente/],
    ];
    for (const [executar, erro] of casos) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(executar()).rejects.toThrow(erro);
      });
    }
  });

  it('reenvio da mesma operação não duplica; mesma chave com outro conteúdo é conflito', async () => {
    const { pedido } = await novoPedido('Obra idempotência de cobrança');
    const corpo = corpoDocumento('100000', [[FUTURO, '100000']]);
    const primeiro = await cobrar(pedido.id, corpo);
    expect(primeiro.statusCode).toBe(201);
    const doc = primeiro.json() as DocumentoDetalhe;

    for (let i = 0; i < 2; i++) {
      const reenvio = await cobrar(pedido.id, corpo);
      expect(reenvio.statusCode).toBe(200);
      expect(reenvio.json()).toEqual(doc);
    }
    expect((await lerPedido(pedido.id)).financeiro).toMatchObject({ documentadoCentavos: '100000', saldoAFaturarCentavos: '108000' });

    const diferentes = [
      { ...corpo, valorPrincipalCentavos: '50000', parcelas: [{ vencimento: FUTURO, valorCentavos: '50000' }] },
      { ...corpo, parcelas: [{ vencimento: '2099-02-10', valorCentavos: '100000' }] },
      { ...corpo, competencia: '2026-05' },
    ];
    for (const diferente of diferentes) {
      const r = await cobrar(pedido.id, diferente);
      expect([r.statusCode, erroDe(r)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    }
    // A mesma chave usada em um lançamento manual também é conflito.
    const manual = await lancar({ ...corpo, natureza: 'PAGAR', parceiroId: fornecedor.id });
    expect([manual.statusCode, erroDe(manual)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    expect((await lerPedido(pedido.id)).financeiro.documentos).toHaveLength(1);
  });

  it('cobranças simultâneas não ultrapassam o total do pedido', async () => {
    const { pedido } = await novoPedido('Obra cobrança concorrente');
    // Três cobranças de R$ 1.500,00 contra R$ 2.080,00: só uma cabe.
    const respostas = await Promise.all([1, 2, 3].map(() => cobrar(pedido.id, corpoDocumento('150000', [[FUTURO, '150000']]))));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect((await lerPedido(pedido.id)).financeiro).toMatchObject({ documentadoCentavos: '150000', saldoAFaturarCentavos: '58000' });

    // Três envios simultâneos da mesma operação gravam um documento só.
    const corpo = corpoDocumento('58000', [[FUTURO, '58000']]);
    const iguais = await Promise.all([1, 2, 3].map(() => cobrar(pedido.id, corpo)));
    expect(iguais.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    const final = (await lerPedido(pedido.id)).financeiro;
    expect(final).toMatchObject({ documentadoCentavos: '208000', saldoAFaturarCentavos: '0' });
    expect(final.documentos).toHaveLength(2);
  });

  it('pedido com documento ativo não é cancelado; sem documento ativo, as regras anteriores valem', async () => {
    const { pedido } = await novoPedido('Obra cancelamento com cobrança');
    const doc = (await cobrar(pedido.id, corpoDocumento('100000', [[FUTURO, '100000']]))).json() as DocumentoDetalhe;
    const comDoc = await lerPedido(pedido.id);
    expect(comDoc.podeCancelar).toBe(false);

    const cancelar = (p: PedidoDetalhe) =>
      pedir(app, 'POST', `${base()}/pedidos/${p.id}/cancelar`, { cookie: ana.cookie, payload: { versao: p.versao, motivo: 'Fornecedor desistiu.' } });
    const bloqueado = await cancelar(comDoc);
    expect([bloqueado.statusCode, erroDe(bloqueado)]).toEqual([409, 'PEDIDO_COM_DOCUMENTO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update pedido_compra set cancelado_em = now(), cancelado_por = $2, motivo_cancelamento = 'direto no banco' where id = $1`, [pedido.id, idAna]),
      ).rejects.toThrow(/possui documento financeiro ativo/);
    });

    // Cancelado o documento, o pedido volta a poder ser cancelado.
    expect((await cancelarDoc(doc)).statusCode).toBe(200);
    const semDoc = await lerPedido(pedido.id);
    expect(semDoc.podeCancelar).toBe(true);
    const cancelado = await cancelar(semDoc);
    expect(cancelado.statusCode, cancelado.body).toBe(200);
    expect((cancelado.json() as PedidoDetalhe).status).toBe('CANCELADO');

    // Pedido cancelado não recebe nova cobrança, na API e no banco.
    const tardia = await cobrar(pedido.id, corpoDocumento('1000', [[FUTURO, '1000']]));
    expect([tardia.statusCode, erroDe(tardia)]).toEqual([409, 'PEDIDO_CANCELADO']);
  });
});

describe('baixas e estornos', () => {
  it('aceita baixas parciais, quita a parcela e movimenta a conta uma vez por baixa', async () => {
    const conta = await novaConta('Conta das baixas', '500000');
    const doc = await documentoAPagar(fornecedor.id, '100000', [[VENCIDO, '60000'], [FUTURO, '40000']]);
    const [p1, p2] = doc.parcelas;

    const r1 = await baixar(p1?.id ?? '', conta.id, '25000', { observacao: 'Transferência parcial.' });
    expect(r1.statusCode, r1.body).toBe(201);
    const d1 = r1.json() as DocumentoDetalhe;
    expect(d1).toMatchObject({ status: 'PARCIAL', atrasado: true, baixadoCentavos: '25000', saldoCentavos: '75000', versao: 2, podeCancelar: false });
    expect(d1.parcelas[0]).toMatchObject({ baixadoCentavos: '25000', saldoCentavos: '35000', status: 'VENCIDA' });
    expect(d1.parcelas[0]?.baixas).toHaveLength(1);
    expect(d1.parcelas[0]?.baixas[0]).toMatchObject({
      contaId: conta.id,
      contaNome: 'Conta das baixas',
      dataBaixa: DIA_BAIXA,
      valorCentavos: '25000',
      observacao: 'Transferência parcial.',
      registradoPorNome: 'Ana',
      estornada: false,
    });
    expect(await saldoDa(conta.id)).toBe('475000');

    // Quita a parcela 1: deixa de estar atrasado.
    const d2 = (await baixar(p1?.id ?? '', conta.id, '35000')).json() as DocumentoDetalhe;
    expect(d2.parcelas[0]).toMatchObject({ saldoCentavos: '0', status: 'QUITADA' });
    expect(d2).toMatchObject({ status: 'PARCIAL', atrasado: false, saldoCentavos: '40000', proximoVencimento: FUTURO });
    // Quita o documento.
    const d3 = (await baixar(p2?.id ?? '', conta.id, '40000')).json() as DocumentoDetalhe;
    expect(d3).toMatchObject({ status: 'QUITADO', baixadoCentavos: '100000', saldoCentavos: '0', proximoVencimento: null });
    expect(d3.parcelas.map((p) => p.status)).toEqual(['QUITADA', 'QUITADA']);
    // Três baixas, três movimentos: 500000 − 25000 − 35000 − 40000.
    expect(await saldoDa(conta.id)).toBe('400000');
    expect(d3.eventos.filter((e) => e.tipo === 'BAIXA_REGISTRADA')).toHaveLength(3);

    // Quitada, não aceita mais nada.
    const extra = await baixar(p2?.id ?? '', conta.id, '1');
    expect([extra.statusCode, erroDe(extra)]).toEqual([409, 'VALOR_ACIMA_DO_SALDO']);
  });

  it('recusa zero, negativo, acima do saldo, data futura, data anterior à abertura e conta inativa', async () => {
    const conta = await novaConta('Conta das recusas', '0');
    const doc = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']]);
    const parcelaId = doc.parcelas[0]?.id ?? '';

    for (const valor of ['0', '-100', '10.50', 100]) {
      const r = await baixar(parcelaId, conta.id, valor as string);
      expect(r.statusCode, String(valor)).toBe(400);
    }
    const acima = await baixar(parcelaId, conta.id, '10001');
    expect([acima.statusCode, erroDe(acima)]).toEqual([409, 'VALOR_ACIMA_DO_SALDO']);
    expect((await baixar(parcelaId, conta.id, '100', { dataBaixa: '2099-01-01' })).statusCode).toBe(400);
    expect((await baixar(parcelaId, conta.id, '100', { dataBaixa: '2025-12-31' })).statusCode).toBe(400);
    expect((await baixar(parcelaId, conta.id, '100', { dataBaixa: '2026-02-30' })).statusCode).toBe(400);
    expect((await baixar(parcelaId, randomUUID(), '100')).statusCode).toBe(404);

    const inativa = await novaConta('Conta inativa');
    await pedir(app, 'PUT', `${base()}/contas/${inativa.id}`, {
      cookie: ana.cookie,
      payload: { nome: inativa.nome, tipo: inativa.tipo, saldoInicialCentavos: '0', dataAbertura: ABERTURA, ativo: false, versao: 1 },
    });
    const comInativa = await baixar(parcelaId, inativa.id, '100');
    expect([comInativa.statusCode, erroDe(comInativa)]).toEqual([409, 'CONTA_INATIVA']);

    // O banco repete as mesmas regras para quem inserir direto.
    const inserir = (valor: number, data: string, contaId: string, chave: string) =>
      appDb.query(
        `insert into baixa (empresa_id, documento_id, parcela_id, conta_id, data_baixa, valor_centavos, chave_idempotencia, conteudo_hash, registrado_por)
         values ($1, $2, $3, $4, $5, $6, $7, 'x', $8)`,
        [empresaAna, doc.id, parcelaId, contaId, data, valor, chave, idAna],
      );
    const casos: [() => Promise<unknown>, RegExp][] = [
      [() => inserir(10001, DIA_BAIXA, conta.id, 'direto-acima-saldo'), /acima do saldo da parcela/],
      [() => inserir(100, '2099-01-01', conta.id, 'direto-data-futura'), /data futura/],
      [() => inserir(100, '2025-12-31', conta.id, 'direto-antes-abertura'), /anterior a abertura/],
      [() => inserir(100, DIA_BAIXA, inativa.id, 'direto-conta-inativa'), /conta inativa/],
      [() => inserir(0, DIA_BAIXA, conta.id, 'direto-valor-zero'), /baixa_valores/],
    ];
    for (const [executar, erro] of casos) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(executar()).rejects.toThrow(erro);
      });
    }
    expect(await lerDoc(doc.id)).toEqual(doc);
    expect(await saldoDa(conta.id)).toBe('0');
  });

  it('idempotência: o reenvio não movimenta a conta de novo; outro conteúdo é conflito', async () => {
    const conta = await novaConta('Conta idempotente', '100000');
    const doc = await documentoAPagar(fornecedor.id, '50000', [[FUTURO, '50000']]);
    const url = `${base()}/parcelas/${doc.parcelas[0]?.id}/baixas`;
    const corpo = { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '20000', observacao: 'Pix' };

    const primeiro = await pedir(app, 'POST', url, { cookie: ana.cookie, payload: corpo });
    expect(primeiro.statusCode).toBe(201);
    const depois = primeiro.json() as DocumentoDetalhe;
    for (let i = 0; i < 2; i++) {
      const reenvio = await pedir(app, 'POST', url, { cookie: ana.cookie, payload: corpo });
      expect(reenvio.statusCode).toBe(200);
      expect(reenvio.json()).toEqual(depois);
    }
    expect(await saldoDa(conta.id)).toBe('80000');

    for (const diferente of [{ ...corpo, valorCentavos: '30000' }, { ...corpo, dataBaixa: '2026-06-11' }, { ...corpo, observacao: 'Outra' }]) {
      const r = await pedir(app, 'POST', url, { cookie: ana.cookie, payload: diferente });
      expect([r.statusCode, erroDe(r)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    }

    // Três envios simultâneos da mesma operação: um movimento só.
    const outro = { ...corpo, chaveIdempotencia: novaChave(), valorCentavos: '10000' };
    const simultaneos = await Promise.all([1, 2, 3].map(() => pedir(app, 'POST', url, { cookie: ana.cookie, payload: outro })));
    expect(simultaneos.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    expect(await saldoDa(conta.id)).toBe('70000');
    expect((await lerDoc(doc.id)).parcelas[0]?.baixas).toHaveLength(2);
  });

  it('baixas simultâneas não ultrapassam o saldo da parcela', async () => {
    const conta = await novaConta('Conta concorrente', '0');
    const doc = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']]);
    const parcelaId = doc.parcelas[0]?.id ?? '';
    const respostas = await Promise.all([1, 2, 3].map(() => baixar(parcelaId, conta.id, '6000')));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    const depois = await lerDoc(doc.id);
    expect(depois.parcelas[0]).toMatchObject({ baixadoCentavos: '6000', saldoCentavos: '4000' });
    expect(await saldoDa(conta.id)).toBe('-6000');
    // Duas que cabem juntas passam as duas.
    const juntas = await Promise.all([baixar(parcelaId, conta.id, '2000'), baixar(parcelaId, conta.id, '2000')]);
    expect(juntas.map((r) => r.statusCode)).toEqual([201, 201]);
    expect((await lerDoc(doc.id)).status).toBe('QUITADO');
    expect(await saldoDa(conta.id)).toBe('-10000');
  });

  it('estorno integral preserva o original e recalcula parcela e conta; não se repete', async () => {
    const conta = await novaConta('Conta do estorno', '100000');
    const doc = await documentoAPagar(fornecedor.id, '50000', [[FUTURO, '50000']]);
    const parcelaId = doc.parcelas[0]?.id ?? '';
    const d1 = (await baixar(parcelaId, conta.id, '20000')).json() as DocumentoDetalhe;
    const d2 = (await baixar(parcelaId, conta.id, '30000')).json() as DocumentoDetalhe;
    expect(d2.status).toBe('QUITADO');
    expect(await saldoDa(conta.id)).toBe('50000');
    const segunda = d2.parcelas[0]?.baixas[1];

    for (const motivo of ['', '  ', 'abc']) expect((await estornar(segunda?.id ?? '', d2.versao, motivo)).statusCode).toBe(400);
    const versaoAntiga = await estornar(segunda?.id ?? '', d1.versao);
    expect([versaoAntiga.statusCode, erroDe(versaoAntiga)]).toEqual([409, 'VERSAO_DESATUALIZADA']);

    const antes = Date.now();
    const r = await estornar(segunda?.id ?? '', d2.versao, 'Pagamento devolvido pelo banco.');
    expect(r.statusCode, r.body).toBe(200);
    const d3 = r.json() as DocumentoDetalhe;
    expect(d3).toMatchObject({ status: 'PARCIAL', baixadoCentavos: '20000', saldoCentavos: '30000', versao: d2.versao + 1 });
    expect(d3.parcelas[0]).toMatchObject({ baixadoCentavos: '20000', saldoCentavos: '30000', status: 'PARCIAL' });
    // O original permanece, com os mesmos dados, marcado como estornado.
    expect(d3.parcelas[0]?.baixas).toHaveLength(2);
    expect(d3.parcelas[0]?.baixas[0]).toEqual(d2.parcelas[0]?.baixas[0]);
    expect(d3.parcelas[0]?.baixas[1]).toMatchObject({
      ...segunda,
      estornada: true,
      estornadoPorNome: 'Ana',
      motivoEstorno: 'Pagamento devolvido pelo banco.',
      estornadoEm: expect.any(String) as string,
    });
    expect(Date.parse(d3.parcelas[0]?.baixas[1]?.estornadoEm ?? '')).toBeGreaterThanOrEqual(antes - 5000);
    expect(await saldoDa(conta.id)).toBe('80000');

    const duplicado = await estornar(segunda?.id ?? '', d3.versao);
    expect([duplicado.statusCode, erroDe(duplicado)]).toEqual([409, 'BAIXA_JA_ESTORNADA']);
    const simultaneos = await Promise.all([1, 2, 3].map(() => estornar(d3.parcelas[0]?.baixas[0]?.id ?? '', d3.versao)));
    expect(simultaneos.map((x) => x.statusCode).sort()).toEqual([200, 409, 409]);
    expect(await saldoDa(conta.id)).toBe('100000');
    const final = await lerDoc(doc.id);
    expect(final).toMatchObject({ status: 'ABERTO', saldoCentavos: '50000', podeCancelar: true });
    expect(final.eventos.filter((e) => e.tipo === 'BAIXA_ESTORNADA')).toHaveLength(2);

    // O saldo liberado pode ser baixado de novo.
    expect((await baixar(parcelaId, conta.id, '50000')).statusCode).toBe(201);
  });

  it('baixa confirmada não é editada nem apagada no banco; só o estorno, uma vez', async () => {
    const conta = await novaConta('Conta imutável', '0');
    const doc = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']]);
    const d1 = (await baixar(doc.parcelas[0]?.id ?? '', conta.id, '4000')).json() as DocumentoDetalhe;
    const id = d1.parcelas[0]?.baixas[0]?.id;
    const tentativas: [string, RegExp][] = [
      [`update baixa set valor_centavos = 1 where id = $1`, /confirmada e imutavel/],
      [`update baixa set data_baixa = '2026-01-02' where id = $1`, /confirmada e imutavel/],
      [`update baixa set conta_id = conta_id, observacao = 'x' where id = $1`, /confirmada e imutavel/],
      [`update baixa set valor_centavos = 1, estornado_por = registrado_por, estornado_em = now(), motivo_estorno = 'motivo qualquer' where id = $1`, /confirmada e imutavel/],
      [`delete from baixa where id = $1`, /permission denied/],
    ];
    for (const [comando, erro] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [id]), comando).rejects.toThrow(erro);
      });
    }
    const estornado = (await estornar(id ?? '', d1.versao)).json() as DocumentoDetalhe;
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update baixa set estornado_em = null, estornado_por = null, motivo_estorno = null where id = $1`, [id])).rejects.toThrow(/ja estornada e imutavel/);
    });
    expect(await lerDoc(doc.id)).toEqual(estornado);
  });

  it('documento com baixa válida não é cancelado; depois do estorno, pode', async () => {
    const conta = await novaConta('Conta do cancelamento', '0');
    const doc = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']]);
    const d1 = (await baixar(doc.parcelas[0]?.id ?? '', conta.id, '4000')).json() as DocumentoDetalhe;

    const comBaixa = await cancelarDoc(d1);
    expect([comBaixa.statusCode, erroDe(comBaixa)]).toEqual([409, 'DOCUMENTO_COM_BAIXA']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update documento_financeiro set cancelado_em = now(), cancelado_por = $2, motivo_cancelamento = 'direto no banco' where id = $1`, [doc.id, idAna]),
      ).rejects.toThrow(/possui baixa valida/);
    });

    const estornado = (await estornar(d1.parcelas[0]?.baixas[0]?.id ?? '', d1.versao)).json() as DocumentoDetalhe;
    const cancelado = await cancelarDoc(estornado);
    expect(cancelado.statusCode).toBe(200);
    // A baixa estornada permanece no histórico do documento cancelado.
    expect((cancelado.json() as DocumentoDetalhe).parcelas[0]?.baixas).toHaveLength(1);
    const tardia = await baixar(doc.parcelas[0]?.id ?? '', conta.id, '100');
    expect([tardia.statusCode, erroDe(tardia)]).toEqual([409, 'DOCUMENTO_CANCELADO']);
    expect(await saldoDa(conta.id)).toBe('0');
  });

  it('documento a receber: a baixa é um recebimento e aumenta o saldo da conta', async () => {
    const conta = await novaConta('Conta dos recebimentos', '10000');
    const obraId = await novaObra('Obra do recebimento');
    const doc = (
      await lancar(corpoDocumento('300000', [[VENCIDO, '100000'], [FUTURO, '200000']], { natureza: 'RECEBER', parceiroId: cliente.id, obraId, descricao: 'Medição de março' }))
    ).json() as DocumentoDetalhe;
    expect(doc).toMatchObject({ natureza: 'RECEBER', atrasado: true, saldoCentavos: '300000' });

    const d1 = (await baixar(doc.parcelas[0]?.id ?? '', conta.id, '100000')).json() as DocumentoDetalhe;
    expect(d1).toMatchObject({ status: 'PARCIAL', atrasado: false, baixadoCentavos: '100000', saldoCentavos: '200000' });
    expect(d1.eventos.at(-1)?.descricao).toContain('Recebimento de R$ 1.000,00');
    expect(await saldoDa(conta.id)).toBe('110000');

    const d2 = (await baixar(doc.parcelas[1]?.id ?? '', conta.id, '50000')).json() as DocumentoDetalhe;
    expect(d2.parcelas[1]).toMatchObject({ baixadoCentavos: '50000', saldoCentavos: '150000', status: 'PARCIAL' });
    expect(await saldoDa(conta.id)).toBe('160000');

    // Estornar o recebimento reduz o saldo de volta.
    await estornar(d2.parcelas[1]?.baixas[0]?.id ?? '', d2.versao);
    expect(await saldoDa(conta.id)).toBe('110000');
  });
});

describe('painel financeiro', () => {
  it('exemplo obrigatório: orçamento 100000, pedido 80000, documento 80000, pagamento 30000', async () => {
    const { cenario, pedido } = await novoPedido('Obra exemplo das medidas', {
      etapas: [{ nome: 'Etapa', itens: [{ descricao: 'Item', unidade: 'un', quantidade: '10', precoUnitarioCentavos: '10000' }] }],
      precos: ['8000'],
      extras: {},
    });
    expect(pedido.totalFinalCentavos).toBe('80000');
    const conta = await novaConta('Conta do exemplo', '1000000');
    const doc = (await cobrar(pedido.id, corpoDocumento('80000', [[FUTURO, '80000']]))).json() as DocumentoDetalhe;
    expect((await baixar(doc.parcelas[0]?.id ?? '', conta.id, '30000')).statusCode).toBe(201);

    const p = await painel(`?obraId=${cenario.obraId}`);
    // Quatro medidas da mesma despesa, em estágios diferentes: não são somadas.
    expect(p.medidas).toEqual({
      orcamentoCentavos: '100000',
      comprasContratadasCentavos: '80000',
      despesasDocumentadasCentavos: '80000',
      pagamentosCentavos: '30000',
      saldoAPagarCentavos: '50000',
    });
    expect(p.pagar).toEqual({ abertoCentavos: '50000', vencidoCentavos: '0', realizadoCentavos: '30000' });
    expect(p.receber).toEqual({ abertoCentavos: '0', vencidoCentavos: '0', realizadoCentavos: '0' });
    expect(p.fluxoPrevisto).toEqual([{ mes: '2099-01', pagarCentavos: '50000', receberCentavos: '0' }]);
    expect(p.fluxoRealizado).toEqual([{ mes: '2026-06', pagarCentavos: '30000', receberCentavos: '0' }]);
    expect(p.filtros).toMatchObject({ obraId: cenario.obraId, obraNome: 'Obra exemplo das medidas' });
    expect((await lerDoc(doc.id)).saldoCentavos).toBe('50000');

    // Estornar o pagamento não muda a despesa documentada; cancelar o documento, sim.
    const d = await lerDoc(doc.id);
    await estornar(d.parcelas[0]?.baixas[0]?.id ?? '', d.versao);
    expect((await painel(`?obraId=${cenario.obraId}`)).medidas).toMatchObject({ despesasDocumentadasCentavos: '80000', pagamentosCentavos: '0', saldoAPagarCentavos: '80000' });
    await cancelarDoc(await lerDoc(doc.id));
    expect((await painel(`?obraId=${cenario.obraId}`)).medidas).toMatchObject({
      orcamentoCentavos: '100000',
      comprasContratadasCentavos: '80000',
      despesasDocumentadasCentavos: '0',
      saldoAPagarCentavos: '0',
    });
  });

  it('abertos, vencidos, realizados e fluxos por obra e por período; saldo inicial não é receita', async () => {
    const obraId = await novaObra('Obra do painel');
    const conta = await novaConta('Conta do painel', '900000');
    const pagar = await documentoAPagar(fornecedor.id, '90000', [[VENCIDO, '30000'], ['2026-04-10', '30000'], [FUTURO, '30000']], { obraId });
    const receber = (
      await lancar(corpoDocumento('200000', [[VENCIDO, '50000'], [FUTURO, '150000']], { natureza: 'RECEBER', parceiroId: cliente.id, obraId }))
    ).json() as DocumentoDetalhe;
    // Paga 10.000 da 1ª parcela em junho; recebe 50.000 em maio.
    await baixar(pagar.parcelas[0]?.id ?? '', conta.id, '10000');
    await baixar(receber.parcelas[0]?.id ?? '', conta.id, '50000', { dataBaixa: '2026-05-20' });

    const p = await painel(`?obraId=${obraId}`);
    // A pagar: 20.000 (março, vencido) + 30.000 (abril, vencido) + 30.000 (2099).
    expect(p.pagar).toEqual({ abertoCentavos: '80000', vencidoCentavos: '50000', realizadoCentavos: '10000' });
    expect(p.receber).toEqual({ abertoCentavos: '150000', vencidoCentavos: '0', realizadoCentavos: '50000' });
    expect(p.fluxoPrevisto).toEqual([
      { mes: '2026-03', pagarCentavos: '20000', receberCentavos: '0' },
      { mes: '2026-04', pagarCentavos: '30000', receberCentavos: '0' },
      { mes: '2099-01', pagarCentavos: '30000', receberCentavos: '150000' },
    ]);
    // O realizado só tem baixas: o saldo inicial de 900.000 da conta não aparece como receita.
    expect(p.fluxoRealizado).toEqual([
      { mes: '2026-05', pagarCentavos: '0', receberCentavos: '50000' },
      { mes: '2026-06', pagarCentavos: '10000', receberCentavos: '0' },
    ]);
    expect(p.contas.find((c) => c.id === conta.id)).toMatchObject({ saldoInicialCentavos: '900000', saldoAtualCentavos: '940000' });
    expect(BigInt(p.saldoTotalContasCentavos)).toBe(p.contas.reduce((soma, c) => soma + BigInt(c.saldoAtualCentavos), 0n));
    expect(p.medidas).toMatchObject({ despesasDocumentadasCentavos: '90000', pagamentosCentavos: '10000', saldoAPagarCentavos: '80000' });

    // Período: só vencimentos e baixas dentro do intervalo.
    const marcoAMaio = await painel(`?obraId=${obraId}&inicio=2026-03-01&fim=2026-05-31`);
    expect(marcoAMaio.pagar).toEqual({ abertoCentavos: '50000', vencidoCentavos: '50000', realizadoCentavos: '0' });
    expect(marcoAMaio.receber).toEqual({ abertoCentavos: '0', vencidoCentavos: '0', realizadoCentavos: '50000' });
    expect(marcoAMaio.fluxoPrevisto.map((f) => f.mes)).toEqual(['2026-03', '2026-04']);
    expect(marcoAMaio.fluxoRealizado).toEqual([{ mes: '2026-05', pagarCentavos: '0', receberCentavos: '50000' }]);
    // As medidas acumuladas não dependem do período.
    expect(marcoAMaio.medidas).toEqual(p.medidas);

    // Sem filtro de obra, o painel da empresa inclui estes valores e os documentos sem obra.
    const daEmpresa = await painel();
    expect(BigInt(daEmpresa.pagar.abertoCentavos)).toBeGreaterThanOrEqual(80000n);
    expect(BigInt(daEmpresa.medidas.despesasDocumentadasCentavos)).toBeGreaterThan(90000n);

    for (const invalida of ['?obraId=abc', '?inicio=ontem', `?obraId=${randomUUID()}`]) {
      const r = await pedir(app, 'GET', `${base()}/financeiro/painel${invalida}`, { cookie: ana.cookie });
      expect(r.statusCode, invalida).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('permissões e isolamento no financeiro', () => {
  it('MEMBRO consulta tudo e não altera nada', async () => {
    const conta = await novaConta('Conta das permissões', '0');
    const doc = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']]);
    const d1 = (await baixar(doc.parcelas[0]?.id ?? '', conta.id, '4000')).json() as DocumentoDetalhe;
    const { pedido } = await novoPedido('Obra permissões do financeiro');

    for (const url of ['/contas', '/documentos', '/parceiros', '/financeiro/painel']) {
      const r = await pedir(app, 'GET', `${base()}${url}`, { cookie: marcos.cookie });
      expect(r.statusCode, url).toBe(200);
      expect((r.json() as { papel: string }).papel, url).toBe('MEMBRO');
    }
    expect(await lerDoc(doc.id, marcos.cookie)).toEqual({ ...d1, papel: 'MEMBRO' });

    const corpo = corpoDocumento('1000', [[FUTURO, '1000']]);
    const tentativas = [
      await pedir(app, 'POST', `${base()}/contas`, { cookie: marcos.cookie, payload: { nome: 'Do membro', tipo: 'CAIXA', saldoInicialCentavos: '0', dataAbertura: ABERTURA } }),
      await pedir(app, 'PUT', `${base()}/contas/${conta.id}`, { cookie: marcos.cookie, payload: { nome: 'x x', tipo: 'BANCO', saldoInicialCentavos: '0', dataAbertura: ABERTURA, ativo: true, versao: 1 } }),
      await pedir(app, 'POST', `${base()}/parceiros`, { cookie: marcos.cookie, payload: { nome: 'Do membro', ehFornecedor: true, ehCliente: false } }),
      await lancar({ ...corpo, natureza: 'PAGAR', parceiroId: fornecedor.id }, marcos.cookie),
      await cobrar(pedido.id, corpo, marcos.cookie),
      await baixar(doc.parcelas[0]?.id ?? '', conta.id, '100', {}, marcos.cookie),
      await estornar(d1.parcelas[0]?.baixas[0]?.id ?? '', d1.versao, 'Tentativa do membro.', marcos.cookie),
      await cancelarDoc(d1, 'Tentativa do membro.', marcos.cookie),
    ];
    for (const t of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([403, 'SEM_PERMISSAO']);
    expect(await lerDoc(doc.id)).toEqual(d1);

    // O banco repete a regra: MEMBRO lê, mas não escreve.
    await comoApp(idMarcos, empresaAna, async () => {
      expect((await appDb.query('select 1 from documento_financeiro where id = $1', [doc.id])).rowCount).toBe(1);
      expect((await appDb.query('select 1 from baixa where documento_id = $1', [doc.id])).rowCount).toBe(1);
      expect((await appDb.query(`update conta_financeira set nome = 'xx' where id = $1`, [conta.id])).rowCount).toBe(0);
      expect((await appDb.query(`update documento_financeiro set versao = versao + 1 where id = $1`, [doc.id])).rowCount).toBe(0);
    });
    await comoApp(idMarcos, empresaAna, async () => {
      await expect(
        appDb.query(`insert into conta_financeira (empresa_id, nome, tipo, saldo_inicial_centavos, data_abertura, criado_por, atualizado_por) values ($1, 'Do membro', 'CAIXA', 0, '2026-01-01', $2, $2)`, [empresaAna, idMarcos]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('outra empresa não lê nem altera o financeiro, por nenhuma rota', async () => {
    const conta = await novaConta('Conta sigilosa', '123456');
    const doc = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']], { descricao: 'Documento sigiloso' });
    const d1 = (await baixar(doc.parcelas[0]?.id ?? '', conta.id, '4000')).json() as DocumentoDetalhe;
    const { pedido } = await novoPedido('Obra sigilosa do financeiro');
    const contaBruno = await novaConta('Conta do Bruno', '0', bruno.cookie, empresaBruno);
    const fornecedorBruno = await novoParceiro('Fornecedor do Bruno', { ehFornecedor: true, ehCliente: false }, bruno.cookie, empresaBruno);
    const corpo = corpoDocumento('1000', [[FUTURO, '1000']]);

    const tentativas = [];
    for (const empresa of [empresaAna, empresaBruno]) {
      tentativas.push(
        await pedir(app, 'GET', `${base(empresa)}/documentos/${doc.id}`, { cookie: bruno.cookie }),
        await pedir(app, 'PUT', `${base(empresa)}/contas/${conta.id}`, { cookie: bruno.cookie, payload: { nome: 'x x', tipo: 'BANCO', saldoInicialCentavos: '0', dataAbertura: ABERTURA, ativo: true, versao: 1 } }),
        await cobrar(pedido.id, corpo, bruno.cookie, empresa),
        await baixar(doc.parcelas[0]?.id ?? '', contaBruno.id, '100', {}, bruno.cookie, empresa),
        await estornar(d1.parcelas[0]?.baixas[0]?.id ?? '', d1.versao, 'Tentativa de outra empresa.', bruno.cookie, empresa),
        await cancelarDoc(d1, 'Tentativa de outra empresa.', bruno.cookie, empresa),
      );
    }
    tentativas.push(
      await pedir(app, 'GET', `${base(empresaAna)}/contas`, { cookie: bruno.cookie }),
      await pedir(app, 'GET', `${base(empresaAna)}/documentos`, { cookie: bruno.cookie }),
      await pedir(app, 'GET', `${base(empresaAna)}/financeiro/painel`, { cookie: bruno.cookie }),
      // Lançamento do Bruno com parceiro da Ana, e baixa do Bruno em conta da Ana.
      await lancar({ ...corpo, natureza: 'PAGAR', parceiroId: fornecedor.id }, bruno.cookie, empresaBruno),
    );
    for (const [i, t] of tentativas.entries()) {
      expect(t.statusCode, `tentativa ${i}: ${t.body}`).toBe(404);
      expect(t.body).not.toContain('sigilos');
    }
    const docBruno = (await lancar({ ...corpo, natureza: 'PAGAR', parceiroId: fornecedorBruno.id }, bruno.cookie, empresaBruno)).json() as DocumentoDetalhe;
    const contaAlheia = await baixar(docBruno.parcelas[0]?.id ?? '', conta.id, '100', {}, bruno.cookie, empresaBruno);
    expect(contaAlheia.statusCode).toBe(404);

    const doBruno = (await pedir(app, 'GET', `${base(empresaBruno)}/contas`, { cookie: bruno.cookie })).json() as ContasDaEmpresa;
    expect(doBruno.contas.map((c) => c.id)).toEqual([contaBruno.id]);
    const painelBruno = (await pedir(app, 'GET', `${base(empresaBruno)}/financeiro/painel`, { cookie: bruno.cookie })).json() as PainelFinanceiro;
    expect(painelBruno.medidas.pagamentosCentavos).toBe('0');
    expect(await lerDoc(doc.id)).toEqual(d1);
    expect(await saldoDa(conta.id)).toBe('119456');
  });

  it('o banco isola as tabelas do financeiro e recusa vínculos cruzados', async () => {
    const conta = await novaConta('Conta dos vínculos', '0');
    const docA = await documentoAPagar(fornecedor.id, '10000', [[FUTURO, '10000']]);
    const docB = await documentoAPagar(fornecedor.id, '20000', [[FUTURO, '20000']]);
    const contaBruno = await novaConta('Conta do Bruno 2', '0', bruno.cookie, empresaBruno);
    const fornecedorBruno = await novoParceiro('Fornecedor do Bruno 2', { ehFornecedor: true, ehCliente: false }, bruno.cookie, empresaBruno);

    await comoApp(idBruno, empresaAna, async () => {
      for (const tabela of ['conta_financeira', 'documento_financeiro', 'parcela', 'baixa', 'financeiro_evento']) {
        expect((await appDb.query(`select 1 from ${tabela}`)).rowCount, tabela).toBe(0);
      }
    });

    const inserirBaixa = (documentoId: string, parcelaId: string | undefined, contaId: string, chave: string) =>
      appDb.query(
        `insert into baixa (empresa_id, documento_id, parcela_id, conta_id, data_baixa, valor_centavos, chave_idempotencia, conteudo_hash, registrado_por)
         values ($1, $2, $3, $4, $5, 100, $6, 'x', $7)`,
        [empresaAna, documentoId, parcelaId, contaId, DIA_BAIXA, chave, idAna],
      );
    const cruzados: [() => Promise<unknown>, RegExp][] = [
      // Baixa do documento A apontando para parcela do documento B.
      [() => inserirBaixa(docA.id, docB.parcelas[0]?.id, conta.id, 'cruzado-parcela'), /baixa_parcela_fk/],
      // Baixa em conta de outra empresa.
      [() => inserirBaixa(docA.id, docA.parcelas[0]?.id, contaBruno.id, 'cruzado-conta'), /baixa_conta_fk|conta inativa/],
      // Documento com parceiro de outra empresa.
      [
        () =>
          appDb.query(
            `insert into documento_financeiro (empresa_id, natureza, parceiro_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
             values ($1, 'PAGAR', $2, 99201, 'Cruzado', '2026-02-01', '2026-02-01', 1000, 'cruzado-parceiro', 'x', $3)`,
            [empresaAna, fornecedorBruno.id, idAna],
          ),
        /documento_parceiro_fk|exige parceiro fornecedor/,
      ],
    ];
    for (const [executar, erro] of cruzados) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(executar()).rejects.toThrow(erro);
      });
    }
    // Linha gravada com a empresa da Ana a partir do contexto do Bruno.
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        appDb.query(`insert into conta_financeira (empresa_id, nome, tipo, saldo_inicial_centavos, data_abertura, criado_por, atualizado_por) values ($1, 'Intrusa', 'CAIXA', 0, '2026-01-01', $2, $2)`, [empresaAna, idBruno]),
      ).rejects.toThrow(/row-level security/);
    });
    // Histórico só aceita inclusão.
    for (const comando of [`delete from financeiro_evento where documento_id = $1`, `update financeiro_evento set descricao = 'x' where documento_id = $1`]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [docA.id])).rejects.toThrow(/permission denied/);
      });
    }
  });
});
