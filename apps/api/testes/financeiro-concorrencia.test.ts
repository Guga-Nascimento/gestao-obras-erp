// Reenvio simultâneo com a mesma chave de idempotência, reproduzido com sincronização:
// uma transação auxiliar segura uma trava que as chamadas só alcançam DEPOIS de consultar a
// chave. Assim as duas consultam antes de qualquer gravação, que é exatamente a disputa.
import { randomUUID } from 'node:crypto';
import type { ContaFinanceira, DocumentoDetalhe, DocumentosDaEmpresa, ErroResposta, Me, Parceiro, PedidoDetalhe } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';
import { ateCotacaoSelecionada } from './apoio-compras';

let app: FastifyInstance;
let ana: Sessao;
let empresa: string;
let idAna: string;
let fornecedor: Parceiro;
let conta: ContaFinanceira;
let monitor: pg.Client;
let appDb: pg.Client;

const base = () => `/api/empresas/${empresa}`;
const erroDe = (resposta: { json: () => unknown }) => (resposta.json() as ErroResposta).codigo;
const novaChave = () => `teste-${randomUUID()}`;
const FUTURO = '2099-01-10';
const DIA_BAIXA = '2026-06-10';

async function criar<T>(url: string, payload: unknown): Promise<T> {
  const r = await pedir(app, 'POST', `${base()}${url}`, { cookie: ana.cookie, payload });
  if (r.statusCode !== 201) throw new Error(`${url}: ${r.statusCode} ${r.body}`);
  return r.json() as T;
}

function corpoDocumento(chave: string, valor: string, extras: Record<string, unknown> = {}) {
  return {
    chaveIdempotencia: chave,
    natureza: 'PAGAR',
    parceiroId: fornecedor.id,
    descricao: 'Documento de teste',
    dataEmissao: '2026-02-01',
    competencia: '2026-02',
    valorPrincipalCentavos: valor,
    parcelas: [
      { vencimento: FUTURO, valorCentavos: String(BigInt(valor) / 2n) },
      { vencimento: FUTURO, valorCentavos: String(BigInt(valor) - BigInt(valor) / 2n) },
    ],
    ...extras,
  };
}

const lancar = (payload: unknown) => pedir(app, 'POST', `${base()}/documentos`, { cookie: ana.cookie, payload });
const cobrar = (pedidoId: string, payload: unknown) => pedir(app, 'POST', `${base()}/pedidos/${pedidoId}/documentos`, { cookie: ana.cookie, payload });
const baixar = (parcelaId: string, payload: unknown) => pedir(app, 'POST', `${base()}/parcelas/${parcelaId}/baixas`, { cookie: ana.cookie, payload });

async function emEspera(): Promise<number> {
  const { rows } = await monitor.query<{ total: number }>('select count(*)::int as total from pg_locks where not granted');
  return rows[0]?.total ?? 0;
}
async function aguardarEmEspera(quantidade: number): Promise<void> {
  const limite = Date.now() + 10_000;
  while ((await emEspera()) < quantidade) {
    if (Date.now() > limite) throw new Error(`esperava ${quantidade} sessão(ões) aguardando trava; havia ${await emEspera()}`);
    await new Promise((resolver) => setTimeout(resolver, 25));
  }
}

/**
 * Segura, em uma transação auxiliar, a trava indicada enquanto `fn` dispara as chamadas e
 * espera que todas estejam paradas. Só então a trava é liberada.
 */
async function segurando(comando: string, parametros: unknown[], fn: () => Promise<void>): Promise<void> {
  expect(await emEspera()).toBe(0);
  const auxiliar = new pg.Client({ connectionString: config.urlMigrador() });
  await auxiliar.connect();
  try {
    await auxiliar.query('BEGIN');
    await auxiliar.query(comando, parametros);
    await fn();
    await auxiliar.query('COMMIT');
  } finally {
    await auxiliar.query('ROLLBACK').catch(() => undefined);
    await auxiliar.end();
  }
}

/** Trava de numeração dos documentos da empresa: toda criação de documento passa por ela. */
const travaDeNumeracao = (fn: () => Promise<void>) =>
  segurando(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`documento:${empresa}`], fn);

/** Trava a linha da conta: a baixa só a alcança no momento de gravar. */
const travaDaConta = (fn: () => Promise<void>) => segurando(`select 1 from conta_financeira where id = $1 for update`, [conta.id], fn);

async function gravados(chave: string) {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [idAna, empresa]);
    const docs = await appDb.query<{ id: string; numero: number; principal: string }>(
      `select id, numero, valor_principal_centavos::text as principal from documento_financeiro where chave_idempotencia = $1`,
      [chave],
    );
    const ids = docs.rows.map((d) => d.id);
    const parcelas = await appDb.query(`select 1 from parcela where documento_id = any($1)`, [ids]);
    const eventos = await appDb.query(`select 1 from financeiro_evento where documento_id = any($1) and tipo = 'DOCUMENTO_REGISTRADO'`, [ids]);
    return { documentos: docs.rows, parcelas: parcelas.rowCount, eventosDeCriacao: eventos.rowCount };
  } finally {
    await appDb.query('ROLLBACK');
  }
}

const numeros = async () =>
  ((await pedir(app, 'GET', `${base()}/documentos`, { cookie: ana.cookie })).json() as DocumentosDaEmpresa).documentos.map((d) => d.numero).sort((a, b) => a - b);

async function novoPedido(nome: string): Promise<PedidoDetalhe> {
  const cenario = await ateCotacaoSelecionada(app, ana.cookie, empresa, nome);
  return criar<PedidoDetalhe>(`/cotacoes/${cenario.selecionada.id}/pedido`, {});
}

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
  ana = await cadastrar(app, 'Ana');
  empresa = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Reenvio');
  idAna = ((await pedir(app, 'GET', '/api/me', { cookie: ana.cookie })).json() as Me).usuario.id;
  fornecedor = await criar<Parceiro>('/parceiros', { nome: 'Fornecedor do reenvio', ehFornecedor: true, ehCliente: false });
  conta = await criar<ContaFinanceira>('/contas', { nome: 'Conta do reenvio', tipo: 'BANCO', saldoInicialCentavos: '0', dataAbertura: '2026-01-01' });
  monitor = new pg.Client({ connectionString: config.urlMigrador() });
  appDb = new pg.Client({ connectionString: config.urlApp });
  await Promise.all([monitor.connect(), appDb.connect()]);
});

afterAll(async () => {
  await Promise.all([monitor.end(), appDb.end()]);
  await app.close();
  await pool.end();
});

describe('documento manual: reenvio simultâneo com a mesma chave', () => {
  it('mesmo conteúdo: uma chamada cria (201) e as demais recuperam o mesmo documento (200)', async () => {
    const chave = novaChave();
    const corpo = corpoDocumento(chave, '100000');
    const antes = await numeros();
    const pendentes: ReturnType<typeof lancar>[] = [];

    await travaDeNumeracao(async () => {
      // As três chamadas partem juntas e ficam todas paradas antes de qualquer gravação.
      for (let i = 0; i < 3; i++) pendentes.push(lancar(corpo));
      await aguardarEmEspera(3);
    });
    const respostas = await Promise.all(pendentes);

    expect(respostas.map((r) => r.statusCode).sort(), respostas.map((r) => r.body.slice(0, 120)).join(' | ')).toEqual([200, 200, 201]);
    const corpos = respostas.map((r) => r.json() as DocumentoDetalhe);
    expect(new Set(corpos.map((d) => d.id)).size).toBe(1);
    // Criação e reenvios devolvem o mesmo documento, por inteiro.
    expect(corpos[1]).toEqual(corpos[0]);
    expect(corpos[2]).toEqual(corpos[0]);

    // Um único documento, com suas duas parcelas e um único evento de criação.
    const banco = await gravados(chave);
    expect(banco.documentos).toHaveLength(1);
    expect(banco.parcelas).toBe(2);
    expect(banco.eventosDeCriacao).toBe(1);
    expect(corpos[0]?.eventos.filter((e) => e.tipo === 'DOCUMENTO_REGISTRADO')).toHaveLength(1);

    // A numeração avançou uma única vez, sem buraco.
    const depois = await numeros();
    expect(depois).toHaveLength(antes.length + 1);
    expect(depois.at(-1)).toBe((antes.at(-1) ?? 0) + 1);

    // Um reenvio posterior, já sem disputa, continua devolvendo o mesmo documento.
    const tardio = await lancar(corpo);
    expect(tardio.statusCode).toBe(200);
    expect(tardio.json()).toEqual(corpos[0]);
  });

  it('conteúdo diferente com a mesma chave: uma cria e a outra recebe 409 de chave reutilizada', async () => {
    const chave = novaChave();
    const pendentes: ReturnType<typeof lancar>[] = [];
    await travaDeNumeracao(async () => {
      pendentes.push(lancar(corpoDocumento(chave, '100000')));
      await aguardarEmEspera(1);
      pendentes.push(lancar(corpoDocumento(chave, '250000', { descricao: 'Outro conteúdo' })));
      await aguardarEmEspera(2);
    });
    const [primeira, segunda] = await Promise.all(pendentes);

    expect(primeira?.statusCode, primeira?.body).toBe(201);
    expect([segunda?.statusCode, segunda ? erroDe(segunda) : null], segunda?.body).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);

    // O documento original foi preservado.
    const original = primeira?.json() as DocumentoDetalhe;
    const banco = await gravados(chave);
    expect(banco.documentos).toEqual([{ id: original.id, numero: original.numero, principal: '100000' }]);
    expect(banco.parcelas).toBe(2);
    expect(banco.eventosDeCriacao).toBe(1);
    const lido = (await pedir(app, 'GET', `${base()}/documentos/${original.id}`, { cookie: ana.cookie })).json() as DocumentoDetalhe;
    expect(lido).toEqual(original);
    expect(lido.descricao).toBe('Documento de teste');
  });
});

describe('documento de pedido: mesma chave em disputa', () => {
  it('mesmo conteúdo no mesmo pedido: 201 e 200, um documento e o limite do pedido preservado', async () => {
    const pedido = await novoPedido('Obra reenvio de cobrança');
    const chave = novaChave();
    const { natureza: _n, parceiroId: _p, ...corpo } = corpoDocumento(chave, '100000');
    void _n;
    void _p;
    const pendentes: ReturnType<typeof cobrar>[] = [];
    await travaDeNumeracao(async () => {
      for (let i = 0; i < 3; i++) pendentes.push(cobrar(pedido.id, corpo));
      await aguardarEmEspera(3);
    });
    const respostas = await Promise.all(pendentes);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    expect(new Set(respostas.map((r) => (r.json() as DocumentoDetalhe).id)).size).toBe(1);

    const banco = await gravados(chave);
    expect([banco.documentos.length, banco.parcelas, banco.eventosDeCriacao]).toEqual([1, 2, 1]);
    const depois = (await pedir(app, 'GET', `${base()}/pedidos/${pedido.id}`, { cookie: ana.cookie })).json() as PedidoDetalhe;
    // Cobrado uma única vez: 2.080,00 − 1.000,00.
    expect(depois.financeiro).toMatchObject({ documentadoCentavos: '100000', saldoAFaturarCentavos: '108000' });
    expect(depois.financeiro.documentos).toHaveLength(1);
    expect(depois.eventos.filter((e) => e.tipo === 'DOCUMENTO_GERADO')).toHaveLength(1);
  });

  it('mesma chave em pedidos diferentes: um cria e o outro recebe 409 de chave reutilizada', async () => {
    const pedidoA = await novoPedido('Obra chave repetida A');
    const pedidoB = await novoPedido('Obra chave repetida B');
    const chave = novaChave();
    const { natureza: _n, parceiroId: _p, ...corpo } = corpoDocumento(chave, '100000');
    void _n;
    void _p;
    const pendentes: ReturnType<typeof cobrar>[] = [];
    await travaDeNumeracao(async () => {
      pendentes.push(cobrar(pedidoA.id, corpo));
      await aguardarEmEspera(1);
      pendentes.push(cobrar(pedidoB.id, corpo));
      await aguardarEmEspera(2);
    });
    const [primeira, segunda] = await Promise.all(pendentes);
    expect(primeira?.statusCode, primeira?.body).toBe(201);
    expect([segunda?.statusCode, segunda ? erroDe(segunda) : null], segunda?.body).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);

    const banco = await gravados(chave);
    expect(banco.documentos).toHaveLength(1);
    const lerPedido = async (id: string) => (await pedir(app, 'GET', `${base()}/pedidos/${id}`, { cookie: ana.cookie })).json() as PedidoDetalhe;
    expect((await lerPedido(pedidoA.id)).financeiro.documentadoCentavos).toBe('100000');
    // O pedido B não foi cobrado.
    expect((await lerPedido(pedidoB.id)).financeiro).toMatchObject({ documentadoCentavos: '0', saldoAFaturarCentavos: '208000', documentos: [] });
  });
});

describe('baixa: mesma chave em disputa', () => {
  const saldoDaConta = async () =>
    ((await pedir(app, 'GET', `${base()}/contas`, { cookie: ana.cookie })).json() as { contas: ContaFinanceira[] }).contas.find((c) => c.id === conta.id)
      ?.saldoAtualCentavos;

  async function novoDocumento(valor: string): Promise<DocumentoDetalhe> {
    const r = await lancar(corpoDocumento(novaChave(), valor));
    expect(r.statusCode, r.body).toBe(201);
    return r.json() as DocumentoDetalhe;
  }

  it('mesmo conteúdo: 201 e 200, uma baixa só e a conta movimentada uma única vez', async () => {
    const doc = await novoDocumento('100000');
    const parcelaId = doc.parcelas[0]?.id ?? '';
    const saldoAntes = BigInt((await saldoDaConta()) ?? '0');
    const corpo = { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '20000' };
    const pendentes: ReturnType<typeof baixar>[] = [];

    await travaDaConta(async () => {
      for (let i = 0; i < 3; i++) pendentes.push(baixar(parcelaId, corpo));
      await aguardarEmEspera(3);
    });
    const respostas = await Promise.all(pendentes);
    expect(respostas.map((r) => r.statusCode).sort(), respostas.map((r) => r.body.slice(0, 120)).join(' | ')).toEqual([200, 200, 201]);

    const depois = (await pedir(app, 'GET', `${base()}/documentos/${doc.id}`, { cookie: ana.cookie })).json() as DocumentoDetalhe;
    expect(depois.parcelas[0]?.baixas).toHaveLength(1);
    expect(depois.parcelas[0]).toMatchObject({ baixadoCentavos: '20000', saldoCentavos: '30000' });
    expect(depois.eventos.filter((e) => e.tipo === 'BAIXA_REGISTRADA')).toHaveLength(1);
    // Um movimento só: o saldo da conta caiu exatamente 200,00.
    expect(BigInt((await saldoDaConta()) ?? '0')).toBe(saldoAntes - 20000n);
  });

  it('mesma chave em documentos diferentes: uma baixa entra e a outra recebe 409 de chave reutilizada', async () => {
    const docA = await novoDocumento('100000');
    const docB = await novoDocumento('100000');
    const saldoAntes = BigInt((await saldoDaConta()) ?? '0');
    const chave = novaChave();
    const corpo = (valor: string) => ({ chaveIdempotencia: chave, contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: valor });
    const pendentes: ReturnType<typeof baixar>[] = [];

    await travaDaConta(async () => {
      pendentes.push(baixar(docA.parcelas[0]?.id ?? '', corpo('20000')));
      await aguardarEmEspera(1);
      pendentes.push(baixar(docB.parcelas[0]?.id ?? '', corpo('30000')));
      await aguardarEmEspera(2);
    });
    const [primeira, segunda] = await Promise.all(pendentes);
    expect(primeira?.statusCode, primeira?.body).toBe(201);
    expect([segunda?.statusCode, segunda ? erroDe(segunda) : null], segunda?.body).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);

    const ler = async (id: string) => (await pedir(app, 'GET', `${base()}/documentos/${id}`, { cookie: ana.cookie })).json() as DocumentoDetalhe;
    expect((await ler(docA.id)).parcelas[0]).toMatchObject({ baixadoCentavos: '20000', saldoCentavos: '30000' });
    // O documento B não recebeu baixa e continua como estava.
    expect(await ler(docB.id)).toEqual(docB);
    expect(BigInt((await saldoDaConta()) ?? '0')).toBe(saldoAntes - 20000n);
  });

  it('baixas diferentes com chaves diferentes continuam limitadas ao saldo da parcela', async () => {
    const doc = await novoDocumento('20000'); // parcelas de 100,00
    const parcelaId = doc.parcelas[0]?.id ?? '';
    const corpo = () => ({ chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '6000' });
    const pendentes: ReturnType<typeof baixar>[] = [];
    await travaDaConta(async () => {
      pendentes.push(baixar(parcelaId, corpo()));
      await aguardarEmEspera(1);
      pendentes.push(baixar(parcelaId, corpo()));
      await aguardarEmEspera(2);
    });
    const respostas = await Promise.all(pendentes);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(erroDe(respostas.find((r) => r.statusCode === 409) ?? respostas[0]!)).toBe('VALOR_ACIMA_DO_SALDO');
  });
});
