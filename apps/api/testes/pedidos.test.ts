import { randomUUID } from 'node:crypto';
import type { ErroResposta, Me, PedidoDetalhe, PedidosDaEmpresa, SolicitacaoDetalhe } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { adicionarMembro, cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';
import { ateCotacaoSelecionada, type CenarioCompra } from './apoio-compras';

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
let monitor: pg.Client;

const base = (empresa = empresaAna) => `/api/empresas/${empresa}`;
const idDe = async (s: Sessao) => ((await pedir(app, 'GET', '/api/me', { cookie: s.cookie })).json() as Me).usuario.id;
const erroDe = (resposta: { json: () => unknown }) => (resposta.json() as ErroResposta).codigo;
const novaChave = () => `teste-${randomUUID()}`;

async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [usuarioId, empresaId]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
  }
}

const emitir = (cotacaoId: string, cookie = ana.cookie, empresa = empresaAna) =>
  pedir(app, 'POST', `${base(empresa)}/cotacoes/${cotacaoId}/pedido`, { cookie, payload: {} });

/** Obra até o pedido emitido: Concreto 10 m³ e Aço 120,75 kg; total final R$ 2.080,00. */
async function novoPedido(nome: string): Promise<{ cenario: CenarioCompra; pedido: PedidoDetalhe }> {
  const cenario = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, nome);
  const r = await emitir(cenario.selecionada.id);
  expect(r.statusCode, r.body).toBe(201);
  return { cenario, pedido: r.json() as PedidoDetalhe };
}

const ler = async (id: string, cookie = ana.cookie) =>
  (await pedir(app, 'GET', `${base()}/pedidos/${id}`, { cookie })).json() as PedidoDetalhe;

/** Quantidades por item, na ordem do pedido (null = item fora do recebimento). */
function corpoRecebimento(pedido: PedidoDetalhe, quantidades: (string | null)[], extras: Record<string, unknown> = {}) {
  return {
    chaveIdempotencia: novaChave(),
    dataRecebimento: '2027-03-20',
    ...extras,
    itens: pedido.itens.flatMap((item, i) => (quantidades[i] ? [{ pedidoItemId: item.id, quantidade: quantidades[i] }] : [])),
  };
}

const receber = (pedido: PedidoDetalhe, quantidades: (string | null)[], extras: Record<string, unknown> = {}, cookie = ana.cookie) =>
  pedir(app, 'POST', `${base()}/pedidos/${pedido.id}/recebimentos`, { cookie, payload: corpoRecebimento(pedido, quantidades, extras) });

const estornar = (recebimentoId: string, versao: number, motivo = 'Material entregue com defeito.', cookie = ana.cookie) =>
  pedir(app, 'POST', `${base()}/recebimentos/${recebimentoId}/estornar`, { cookie, payload: { versao, motivo } });

const cancelar = (pedido: { id: string; versao: number }, motivo = 'Fornecedor não vai entregar.', cookie = ana.cookie) =>
  pedir(app, 'POST', `${base()}/pedidos/${pedido.id}/cancelar`, { cookie, payload: { versao: pedido.versao, motivo } });

const saldos = (p: PedidoDetalhe) => p.itens.map((i) => [i.quantidade, i.quantidadeRecebida, i.saldo]);

async function emEspera(): Promise<number> {
  const { rows } = await monitor.query<{ total: number }>('select count(*)::int as total from pg_locks where not granted');
  return rows[0]?.total ?? 0;
}
async function aguardarEmEspera(quantidade: number): Promise<void> {
  const limite = Date.now() + 10_000;
  while ((await emEspera()) < quantidade) {
    if (Date.now() > limite) throw new Error(`esperava ${quantidade} sessão(ões) aguardando trava`);
    await new Promise((resolver) => setTimeout(resolver, 25));
  }
}

/** Segura a trava do pedido em uma transação auxiliar enquanto `fn` enfileira as chamadas. */
async function comPedidoTravado(pedidoId: string, fn: () => Promise<void>): Promise<void> {
  expect(await emEspera()).toBe(0);
  const auxiliar = new pg.Client({ connectionString: config.urlMigrador() });
  await auxiliar.connect();
  try {
    await auxiliar.query('BEGIN');
    await auxiliar.query('select 1 from pedido_compra where id = $1 for update', [pedidoId]);
    await fn();
    await auxiliar.query('COMMIT');
  } finally {
    await auxiliar.query('ROLLBACK').catch(() => undefined);
    await auxiliar.end();
  }
}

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
  monitor = new pg.Client({ connectionString: config.urlMigrador() });
  await Promise.all([appDb.connect(), monitor.connect()]);
});

afterAll(async () => {
  await Promise.all([appDb.end(), monitor.end()]);
  await app.close();
  await pool.end();
});

describe('emissão do pedido', () => {
  it('nasce da cotação selecionada preservando origem, itens, valores e condições', async () => {
    const { cenario, pedido } = await novoPedido('Obra emissão');
    const { solicitacao, selecionada } = cenario;

    expect(pedido).toMatchObject({
      status: 'EMITIDO',
      versao: 1,
      obraId: cenario.obraId,
      solicitacaoId: solicitacao.id,
      solicitacaoNumero: solicitacao.numero,
      cotacaoId: selecionada.id,
      fornecedorId: selecionada.fornecedorId,
      fornecedorNome: selecionada.fornecedorNome,
      orcamento: { id: solicitacao.orcamento.id, revisao: 1 },
      prazoEntregaDias: 12,
      condicoesPagamento: '30/60 dias',
      observacoesCotacao: 'Validade de 10 dias.',
      freteCentavos: '15000',
      descontoCentavos: '5067',
      totalMateriaisCentavos: '198067',
      totalFinalCentavos: '208000',
      emitidoPorNome: 'Ana',
      canceladoEm: null,
      podeCancelar: true,
      recebimentos: [],
    });
    expect(pedido.numero).toBeGreaterThanOrEqual(1);
    // Itens, quantidades e preços são os da proposta escolhida.
    expect(pedido.itens.map((i) => [i.ordem, i.descricao, i.unidade, i.quantidade, i.precoUnitarioCentavos, i.totalCentavos])).toEqual([
      [1, 'Concreto usinado', 'm³', '10', '9555', '95550'],
      [2, 'Aço CA-50', 'kg', '120.75', '849', '102517'],
    ]);
    expect(pedido.itens.map((i) => [i.quantidadeRecebida, i.saldo])).toEqual([['0', '10'], ['0', '120.75']]);
    expect(pedido.eventos.map((e) => [e.tipo, e.usuarioNome])).toEqual([['PEDIDO_EMITIDO', 'Ana']]);
    expect(typeof pedido.totalFinalCentavos).toBe('string');

    // A solicitação passa a apontar para o pedido e registra a emissão; a cotação não muda.
    const sol = (await pedir(app, 'GET', `${base()}/solicitacoes/${solicitacao.id}`, { cookie: ana.cookie })).json() as SolicitacaoDetalhe;
    expect(sol.pedido).toEqual({ id: pedido.id, numero: pedido.numero, cancelado: false });
    expect(sol.eventos.at(-1)?.tipo).toBe('PEDIDO_EMITIDO');
    expect(sol.cotacoes).toEqual(solicitacao.cotacoes);
  });

  it('numera em sequência dentro da empresa', async () => {
    const a = (await novoPedido('Obra numeração de pedido A')).pedido;
    const b = (await novoPedido('Obra numeração de pedido B')).pedido;
    expect(b.numero).toBe(a.numero + 1);
  });

  it('só emite de cotação selecionada', async () => {
    const aberto = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, 'Obra sem seleção', { selecionar: false });
    const semSelecao = await emitir(aberto.selecionada.id);
    expect([semSelecao.statusCode, erroDe(semSelecao)]).toEqual([409, 'COTACAO_NAO_SELECIONADA']);

    const cenario = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, 'Obra cotação perdedora');
    const perdedora = await emitir(cenario.naoSelecionada.id);
    expect([perdedora.statusCode, erroDe(perdedora)]).toEqual([409, 'COTACAO_NAO_SELECIONADA']);

    // O banco repete a regra para quem inserir direto.
    const s = cenario.solicitacao;
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into pedido_compra (empresa_id, obra_id, solicitacao_id, orcamento_id, cotacao_id, fornecedor_id, numero, frete_centavos, desconto_centavos, total_materiais_centavos, total_final_centavos, emitido_por)
           values ($1, $2, $3, $4, $5, $6, 9001, 0, 0, 100, 100, $7)`,
          [empresaAna, cenario.obraId, s.id, s.orcamento.id, cenario.naoSelecionada.id, cenario.naoSelecionada.fornecedorId, idAna],
        ),
      ).rejects.toThrow(/exige cotacao selecionada/);
    });
  });

  it('reenvio e clique duplicado não criam outro pedido', async () => {
    const { cenario, pedido } = await novoPedido('Obra reenvio de emissão');

    const reenvio = await emitir(cenario.selecionada.id);
    expect(reenvio.statusCode).toBe(200);
    expect(reenvio.json()).toEqual(pedido);

    const lista = (await pedir(app, 'GET', `${base()}/pedidos?obraId=${cenario.obraId}`, { cookie: ana.cookie })).json() as PedidosDaEmpresa;
    expect(lista.pedidos.map((p) => p.id)).toEqual([pedido.id]);
    expect((await ler(pedido.id)).eventos).toHaveLength(1);
  });

  it('emissões simultâneas da mesma cotação: uma cria, as outras devolvem o mesmo pedido', async () => {
    const cenario = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, 'Obra emissão concorrente');
    const respostas = await Promise.all([emitir(cenario.selecionada.id), emitir(cenario.selecionada.id), emitir(cenario.selecionada.id)]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    expect(new Set(respostas.map((r) => (r.json() as PedidoDetalhe).id)).size).toBe(1);

    const { rows } = await comoApp(idAna, empresaAna, () =>
      appDb.query<{ total: number }>('select count(*)::int as total from pedido_compra where cotacao_id = $1', [cenario.selecionada.id]),
    );
    expect(rows[0]?.total).toBe(1);
  });

  it('valores comerciais e vínculos ficam imutáveis no banco', async () => {
    const { pedido } = await novoPedido('Obra pedido imutável');
    const tentativas = [
      `update pedido_compra set frete_centavos = 0, total_final_centavos = total_materiais_centavos - desconto_centavos where id = $1`,
      `update pedido_compra set condicoes_pagamento = 'à vista' where id = $1`,
      `update pedido_compra set prazo_entrega_dias = 1 where id = $1`,
      `update pedido_compra set numero = 9999 where id = $1`,
      `update pedido_compra set emitido_em = now() where id = $1`,
    ];
    for (const comando of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [pedido.id]), comando).rejects.toThrow(/imutaveis apos a emissao/);
      });
    }
    const semPrivilegio = [
      `update pedido_item set preco_unitario_centavos = 1, total_centavos = 10 where pedido_id = $1`,
      `delete from pedido_item where pedido_id = $1`,
      `delete from pedido_compra where id = $1`,
      `delete from pedido_evento where pedido_id = $1`,
      `update pedido_evento set descricao = 'x' where pedido_id = $1`,
    ];
    for (const comando of semPrivilegio) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [pedido.id]), comando).rejects.toThrow(/permission denied/);
      });
    }
    // Item novo em pedido já emitido é recusado.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into pedido_item (empresa_id, pedido_id, solicitacao_id, solicitacao_item_id, ordem, descricao, unidade, quantidade, preco_unitario_centavos, total_centavos)
           select empresa_id, pedido_id, solicitacao_id, solicitacao_item_id, 9, 'Extra', 'un', 1, 100, 100 from pedido_item where pedido_id = $1 limit 1`,
          [pedido.id],
        ),
      ).rejects.toThrow(/itens sao imutaveis apos a emissao|pedido_item_sem_repeticao/);
    });
    expect(await ler(pedido.id)).toEqual(pedido);
  });
});

describe('recebimentos', () => {
  it('recebe parcialmente, depois completa, e a situação é calculada dos registros', async () => {
    const { pedido } = await novoPedido('Obra recebimentos');

    // 1ª entrega: 4 m³ de concreto.
    const r1 = await receber(pedido, ['4', null], { documentoReferencia: 'NF 1001', observacoes: 'Entrega da manhã.' });
    expect(r1.statusCode, r1.body).toBe(201);
    const parcial = r1.json() as PedidoDetalhe;
    expect(parcial).toMatchObject({ status: 'PARCIALMENTE_RECEBIDO', versao: 2, podeCancelar: false });
    expect(saldos(parcial)).toEqual([['10', '4', '6'], ['120.75', '0', '120.75']]);
    expect(parcial.recebimentos).toHaveLength(1);
    expect(parcial.recebimentos[0]).toMatchObject({
      numero: 1,
      dataRecebimento: '2027-03-20',
      documentoReferencia: 'NF 1001',
      observacoes: 'Entrega da manhã.',
      registradoPorNome: 'Ana',
      estornado: false,
      itens: [{ descricao: 'Concreto usinado', unidade: 'm³', quantidade: '4' }],
    });

    // 2ª entrega: o resto do concreto e parte do aço. "6.0000" equivale a 6.
    const parcial2 = (await receber(parcial, ['6.0000', '100.5'])).json() as PedidoDetalhe;
    expect(parcial2.status).toBe('PARCIALMENTE_RECEBIDO');
    expect(saldos(parcial2)).toEqual([['10', '10', '0'], ['120.75', '100.5', '20.25']]);

    // 3ª entrega: completa o aço.
    const completo = (await receber(parcial2, [null, '20.25'])).json() as PedidoDetalhe;
    expect(completo).toMatchObject({ status: 'RECEBIDO', versao: 4 });
    expect(saldos(completo)).toEqual([['10', '10', '0'], ['120.75', '120.75', '0']]);
    expect(completo.recebimentos.map((r) => r.numero)).toEqual([1, 2, 3]);
    expect(completo.eventos.filter((e) => e.tipo === 'RECEBIMENTO_REGISTRADO')).toHaveLength(3);

    // Valores monetários intactos e exatos depois dos recebimentos.
    expect(completo).toMatchObject({ totalMateriaisCentavos: '198067', totalFinalCentavos: '208000' });
    expect(completo.itens.map((i) => i.totalCentavos)).toEqual(['95550', '102517']);

    // A listagem mostra a mesma situação calculada.
    const lista = (await pedir(app, 'GET', `${base()}/pedidos?situacao=RECEBIDO`, { cookie: ana.cookie })).json() as PedidosDaEmpresa;
    expect(lista.pedidos.map((p) => p.id)).toContain(pedido.id);
  });

  it('recusa quantidade acima do saldo, sem gravar nada', async () => {
    const { pedido } = await novoPedido('Obra acima do saldo');
    const acima = await receber(pedido, ['10.0001', null]);
    expect([acima.statusCode, erroDe(acima)]).toEqual([409, 'QUANTIDADE_ACIMA_DO_SALDO']);
    expect((acima.json() as ErroResposta).mensagem).toContain('Concreto usinado');

    const parcial = (await receber(pedido, ['7', null])).json() as PedidoDetalhe;
    // O saldo agora é 3: pedir 3,0001 passa do saldo; um item dentro e outro fora recusa tudo.
    const acimaDoSaldoRestante = await receber(parcial, ['3.0001', '1']);
    expect(acimaDoSaldoRestante.statusCode).toBe(409);
    const depois = await ler(pedido.id);
    expect(depois).toEqual(parcial);
    expect(depois.recebimentos).toHaveLength(1);

    expect((await receber(parcial, ['3', null])).statusCode).toBe(201);
  });

  it('recusa quantidade negativa ou zero, recebimento vazio, item repetido, item de outro pedido e data inválida', async () => {
    const { pedido } = await novoPedido('Obra recebimento inválido');
    const outro = (await novoPedido('Obra recebimento inválido 2')).pedido;
    const item = pedido.itens[0]?.id;
    const enviar = (corpo: Record<string, unknown>) =>
      pedir(app, 'POST', `${base()}/pedidos/${pedido.id}/recebimentos`, {
        cookie: ana.cookie,
        payload: { chaveIdempotencia: novaChave(), dataRecebimento: '2027-03-20', ...corpo },
      });
    const casos: Record<string, unknown>[] = [
      { itens: [{ pedidoItemId: item, quantidade: '-1' }] },
      { itens: [{ pedidoItemId: item, quantidade: '0' }] },
      { itens: [{ pedidoItemId: item, quantidade: '1.00001' }] },
      { itens: [{ pedidoItemId: item, quantidade: 1 }] },
      { itens: [] },
      { itens: [{ pedidoItemId: item, quantidade: '1' }, { pedidoItemId: item, quantidade: '1' }] },
      { itens: [{ pedidoItemId: outro.itens[0]?.id, quantidade: '1' }] },
      { itens: [{ pedidoItemId: item, quantidade: '1' }], dataRecebimento: '2027-02-30' },
      { itens: [{ pedidoItemId: item, quantidade: '1' }], chaveIdempotencia: 'curta' },
      { itens: [{ pedidoItemId: item, quantidade: '1' }], chaveIdempotencia: undefined },
    ];
    for (const caso of casos) {
      const r = await enviar(caso);
      expect(r.statusCode, JSON.stringify(caso)).toBe(400);
    }
    expect(await ler(pedido.id)).toEqual(pedido);
  });

  it('reenvio com a mesma chave não duplica; mesma chave com outro conteúdo é conflito', async () => {
    const { pedido } = await novoPedido('Obra idempotência');
    const corpo = corpoRecebimento(pedido, ['4', '20'], { documentoReferencia: 'NF 2002' });
    const url = `${base()}/pedidos/${pedido.id}/recebimentos`;

    const primeiro = await pedir(app, 'POST', url, { cookie: ana.cookie, payload: corpo });
    expect(primeiro.statusCode).toBe(201);
    const depois = primeiro.json() as PedidoDetalhe;

    // Mesmo conteúdo, inclusive com os itens em outra ordem e quantidade em outra escrita.
    const reenvios = [corpo, { ...corpo, itens: [...corpo.itens].reverse().map((i) => ({ ...i, quantidade: `${i.quantidade}.00` })) }];
    for (const reenvio of reenvios) {
      const r = await pedir(app, 'POST', url, { cookie: ana.cookie, payload: reenvio });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual(depois);
    }
    expect((await ler(pedido.id)).recebimentos).toHaveLength(1);
    expect(saldos(await ler(pedido.id))).toEqual([['10', '4', '6'], ['120.75', '20', '100.75']]);

    // Mesma chave, conteúdo diferente.
    const diferentes = [
      { ...corpo, itens: [{ pedidoItemId: pedido.itens[0]?.id, quantidade: '5' }] },
      { ...corpo, documentoReferencia: 'NF 9999' },
      { ...corpo, dataRecebimento: '2027-03-21' },
    ];
    for (const diferente of diferentes) {
      const r = await pedir(app, 'POST', url, { cookie: ana.cookie, payload: diferente });
      expect([r.statusCode, erroDe(r)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    }
    expect(await ler(pedido.id)).toEqual(depois);
  });

  it('dois envios simultâneos com a mesma chave gravam um só recebimento', async () => {
    const { pedido } = await novoPedido('Obra idempotência concorrente');
    const corpo = corpoRecebimento(pedido, ['4', null]);
    const url = `${base()}/pedidos/${pedido.id}/recebimentos`;
    const respostas = await Promise.all([1, 2, 3].map(() => pedir(app, 'POST', url, { cookie: ana.cookie, payload: corpo })));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    const final = await ler(pedido.id);
    expect(final.recebimentos).toHaveLength(1);
    expect(saldos(final)[0]).toEqual(['10', '4', '6']);
  });
});

describe('estorno', () => {
  it('estorna o registro inteiro, preserva o original e recalcula o saldo e a situação', async () => {
    const { pedido } = await novoPedido('Obra estorno');
    const p1 = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;
    const p2 = (await receber(p1, ['6', '120.75'])).json() as PedidoDetalhe;
    expect(p2.status).toBe('RECEBIDO');
    const segundo = p2.recebimentos[1];

    const antes = Date.now();
    const r = await estornar(segundo?.id ?? '', p2.versao, 'Aço entregue fora da especificação.');
    expect(r.statusCode, r.body).toBe(200);
    const depois = r.json() as PedidoDetalhe;

    expect(depois).toMatchObject({ status: 'PARCIALMENTE_RECEBIDO', versao: p2.versao + 1 });
    expect(saldos(depois)).toEqual([['10', '4', '6'], ['120.75', '0', '120.75']]);
    // O registro original continua lá, com os mesmos dados, marcado como estornado.
    expect(depois.recebimentos).toHaveLength(2);
    expect(depois.recebimentos[0]).toEqual(p2.recebimentos[0]);
    expect(depois.recebimentos[1]).toMatchObject({
      ...segundo,
      estornado: true,
      estornadoPorNome: 'Ana',
      motivoEstorno: 'Aço entregue fora da especificação.',
      estornadoEm: expect.any(String) as string,
    });
    expect(Date.parse(depois.recebimentos[1]?.estornadoEm ?? '')).toBeGreaterThanOrEqual(antes - 5000);
    expect(depois.eventos.at(-1)).toMatchObject({ tipo: 'RECEBIMENTO_ESTORNADO', usuarioNome: 'Ana' });

    // O saldo liberado pode ser recebido de novo.
    const novo = (await receber(depois, ['6', '120.75'])).json() as PedidoDetalhe;
    expect(novo.status).toBe('RECEBIDO');
    expect(novo.recebimentos.map((x) => [x.numero, x.estornado])).toEqual([[1, false], [2, true], [3, false]]);
  });

  it('exige motivo, impede estorno duplicado e usa a versão do pedido', async () => {
    const { pedido } = await novoPedido('Obra estorno duplicado');
    const p1 = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;
    const id = p1.recebimentos[0]?.id ?? '';

    for (const motivo of ['', '   ', 'abc']) expect((await estornar(id, p1.versao, motivo)).statusCode, motivo).toBe(400);
    const versaoAntiga = await estornar(id, pedido.versao);
    expect([versaoAntiga.statusCode, erroDe(versaoAntiga)]).toEqual([409, 'VERSAO_DESATUALIZADA']);
    expect(await ler(pedido.id)).toEqual(p1);

    const ok = await estornar(id, p1.versao);
    expect(ok.statusCode).toBe(200);
    const estornado = ok.json() as PedidoDetalhe;

    const duplicado = await estornar(id, estornado.versao);
    expect([duplicado.statusCode, erroDe(duplicado)]).toEqual([409, 'RECEBIMENTO_JA_ESTORNADO']);
    expect(await ler(pedido.id)).toEqual(estornado);
    expect(estornado.eventos.filter((e) => e.tipo === 'RECEBIMENTO_ESTORNADO')).toHaveLength(1);
  });

  it('recebimento confirmado não é editado nem apagado no banco; só o estorno, uma vez', async () => {
    const { pedido } = await novoPedido('Obra recebimento imutável');
    const p1 = (await receber(pedido, ['4', '10'])).json() as PedidoDetalhe;
    const id = p1.recebimentos[0]?.id;

    const tentativas: [string, RegExp][] = [
      [`update recebimento set data_recebimento = '2020-01-01' where id = $1`, /confirmado e imutavel/],
      [`update recebimento set observacoes = 'alterado' where id = $1`, /confirmado e imutavel/],
      [`update recebimento set documento_referencia = 'NF falsa', estornado_por = registrado_por, estornado_em = now(), motivo_estorno = 'motivo qualquer' where id = $1`, /confirmado e imutavel/],
      [`delete from recebimento where id = $1`, /permission denied/],
      [`update recebimento_item set quantidade = 1 where recebimento_id = $1`, /permission denied/],
      [`delete from recebimento_item where recebimento_id = $1`, /permission denied/],
    ];
    for (const [comando, erro] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [id]), comando).rejects.toThrow(erro);
      });
    }
    // Item acima do saldo inserido direto no banco também é barrado.
    await comoApp(idAna, empresaAna, async () => {
      await appDb.query(
        `insert into recebimento (id, empresa_id, pedido_id, numero, data_recebimento, chave_idempotencia, conteudo_hash, registrado_por)
         values ('00000000-0000-4000-8000-000000000001', $1, $2, 50, '2027-03-20', 'direto-no-banco', 'x', $3)`,
        [empresaAna, pedido.id, idAna],
      );
      await expect(
        appDb.query(
          `insert into recebimento_item (empresa_id, pedido_id, recebimento_id, pedido_item_id, quantidade)
           values ($1, $2, '00000000-0000-4000-8000-000000000001', $3, 6.0001)`,
          [empresaAna, pedido.id, pedido.itens[0]?.id],
        ),
      ).rejects.toThrow(/acima do saldo/);
    });

    // Depois do estorno, o registro fica travado de vez.
    const estornado = (await estornar(id ?? '', p1.versao)).json() as PedidoDetalhe;
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update recebimento set estornado_em = null, estornado_por = null, motivo_estorno = null where id = $1`, [id]),
      ).rejects.toThrow(/ja estornado e imutavel/);
    });
    expect(await ler(pedido.id)).toEqual(estornado);
  });
});

describe('regressão: recebimento confirmado não aceita novos itens', () => {
  /** Estado gravado do recebimento e do pedido, lido direto do banco. */
  async function estadoNoBanco(pedidoId: string, recebimentoId: string) {
    return comoApp(idAna, empresaAna, async () => {
      const rec = await appDb.query(
        `select numero, data_recebimento::text, documento_referencia, observacoes, chave_idempotencia, conteudo_hash, registrado_em::text, estornado_em
         from recebimento where id = $1`,
        [recebimentoId],
      );
      const itens = await appDb.query(
        `select pedido_item_id, quantidade::text from recebimento_item where recebimento_id = $1 order by pedido_item_id`,
        [recebimentoId],
      );
      const ped = await appDb.query(`select versao, atualizado_em::text from pedido_compra where id = $1`, [pedidoId]);
      const eventos = await appDb.query(`select tipo, descricao from pedido_evento where pedido_id = $1 order by criado_em, id`, [pedidoId]);
      return { recebimento: rec.rows[0], itens: itens.rows, pedido: ped.rows[0], eventos: eventos.rows };
    });
  }

  /**
   * Tenta acrescentar um item ao recebimento em uma transação própria, como gestao_app e com
   * contexto de ADMIN, e CONFIRMA a transação se o banco aceitar: se a proteção falhar, a
   * alteração fica gravada e as conferências seguintes acusam.
   */
  async function acrescentarItem(pedidoId: string, recebimentoId: string, pedidoItemId: string, quantidade: string): Promise<string> {
    await appDb.query('BEGIN');
    try {
      await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [idAna, empresaAna]);
      await appDb.query(
        `insert into recebimento_item (empresa_id, pedido_id, recebimento_id, pedido_item_id, quantidade) values ($1, $2, $3, $4, $5)`,
        [empresaAna, pedidoId, recebimentoId, pedidoItemId, quantidade],
      );
      await appDb.query('COMMIT');
      return 'gravou';
    } catch (erro) {
      await appDb.query('ROLLBACK');
      return (erro as Error).message;
    }
  }

  it('recusa acrescentar item válido, com saldo, a um recebimento já confirmado', async () => {
    const { pedido } = await novoPedido('Obra recebimento fechado');
    // Recebimento com apenas um dos itens (concreto), confirmado pela API.
    const r = await receber(pedido, ['4', null], { documentoReferencia: 'NF 3003' });
    expect(r.statusCode, r.body).toBe(201);
    const antes = r.json() as PedidoDetalhe;
    const recebimentoId = antes.recebimentos[0]?.id ?? '';
    const [concreto, aco] = pedido.itens;
    const gravadoAntes = await estadoNoBanco(pedido.id, recebimentoId);
    expect(gravadoAntes.itens).toHaveLength(1);

    // Outro item do mesmo pedido, ainda com todo o saldo (120,75 kg): não é duplicidade nem excesso.
    expect(antes.itens[1]).toMatchObject({ id: aco?.id, quantidadeRecebida: '0', saldo: '120.75' });
    const resultado = await acrescentarItem(pedido.id, recebimentoId, aco?.id ?? '', '1');
    expect(resultado).toMatch(/recebimento: confirmado e imutavel/);
    expect(resultado).not.toMatch(/saldo|sem_repeticao|duplicate/);

    // Mesmo quando a quantidade é mínima e em qualquer item, a recusa é pela imutabilidade.
    expect(await acrescentarItem(pedido.id, recebimentoId, aco?.id ?? '', '0.0001')).toMatch(/recebimento: confirmado e imutavel/);
    expect(concreto?.id).toBeTruthy();

    // Conteúdo, saldo, versão, histórico e hash permaneceram iguais.
    expect(await estadoNoBanco(pedido.id, recebimentoId)).toEqual(gravadoAntes);
    const depois = await ler(pedido.id);
    expect(depois).toEqual(antes);
    expect(saldos(depois)).toEqual([['10', '4', '6'], ['120.75', '0', '120.75']]);
    expect(depois.recebimentos[0]?.itens).toEqual([{ pedidoItemId: concreto?.id, descricao: 'Concreto usinado', unidade: 'm³', quantidade: '4' }]);

    // O reenvio idempotente do recebimento original continua reconhecendo o mesmo conteúdo.
    const reenvio = await pedir(app, 'POST', `${base()}/pedidos/${pedido.id}/recebimentos`, {
      cookie: ana.cookie,
      payload: {
        chaveIdempotencia: gravadoAntes.recebimento?.chave_idempotencia,
        dataRecebimento: '2027-03-20',
        documentoReferencia: 'NF 3003',
        itens: [{ pedidoItemId: concreto?.id, quantidade: '4' }],
      },
    });
    expect(reenvio.statusCode, reenvio.body).toBe(200);
    expect(reenvio.json()).toEqual(antes);
  });

  it('um novo recebimento com vários itens continua funcionando, inclusive direto no banco na mesma transação', async () => {
    const { pedido } = await novoPedido('Obra recebimento novo com vários itens');
    const p1 = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;

    // Pela API: dois itens no mesmo recebimento.
    const r2 = await receber(p1, ['6', '20.5']);
    expect(r2.statusCode, r2.body).toBe(201);
    const p2 = r2.json() as PedidoDetalhe;
    expect(p2.recebimentos[1]?.itens.map((i) => [i.descricao, i.quantidade])).toEqual([
      ['Concreto usinado', '6'],
      ['Aço CA-50', '20.5'],
    ]);
    expect(saldos(p2)).toEqual([['10', '10', '0'], ['120.75', '20.5', '100.25']]);

    // Direto no banco: recebimento e itens na mesma transação são aceitos; o saldo continua valendo.
    await comoApp(idAna, empresaAna, async () => {
      const novo = await appDb.query<{ id: string }>(
        `insert into recebimento (empresa_id, pedido_id, numero, data_recebimento, chave_idempotencia, conteudo_hash, registrado_por)
         values ($1, $2, 80, '2027-03-22', 'mesma-transacao', 'x', $3) returning id`,
        [empresaAna, pedido.id, idAna],
      );
      const inserir = (quantidade: string) =>
        appDb.query(
          `insert into recebimento_item (empresa_id, pedido_id, recebimento_id, pedido_item_id, quantidade) values ($1, $2, $3, $4, $5)`,
          [empresaAna, pedido.id, novo.rows[0]?.id, pedido.itens[1]?.id, quantidade],
        );
      expect((await inserir('100.25')).rowCount).toBe(1);
    });
    await comoApp(idAna, empresaAna, async () => {
      const novo = await appDb.query<{ id: string }>(
        `insert into recebimento (empresa_id, pedido_id, numero, data_recebimento, chave_idempotencia, conteudo_hash, registrado_por)
         values ($1, $2, 81, '2027-03-22', 'mesma-transacao-2', 'x', $3) returning id`,
        [empresaAna, pedido.id, idAna],
      );
      await expect(
        appDb.query(
          `insert into recebimento_item (empresa_id, pedido_id, recebimento_id, pedido_item_id, quantidade) values ($1, $2, $3, $4, 100.2501)`,
          [empresaAna, pedido.id, novo.rows[0]?.id, pedido.itens[1]?.id],
        ),
      ).rejects.toThrow(/acima do saldo/);
    });

    // Estorno e novo recebimento seguem funcionando depois da correção.
    const estornado = (await estornar(p2.recebimentos[1]?.id ?? '', p2.versao)).json() as PedidoDetalhe;
    expect(saldos(estornado)).toEqual([['10', '4', '6'], ['120.75', '0', '120.75']]);
    expect((await receber(estornado, ['6', '120.75'])).statusCode).toBe(201);
  });
});

describe('cancelamento do pedido', () => {
  it('cancela com motivo quando não há recebimento, sem alterar a cotação escolhida', async () => {
    const { cenario, pedido } = await novoPedido('Obra cancelamento de pedido');

    for (const motivo of ['', '  ', 'abc']) expect((await cancelar(pedido, motivo)).statusCode, motivo).toBe(400);
    expect((await cancelar({ id: pedido.id, versao: 99 })).statusCode).toBe(409);

    const r = await cancelar(pedido, 'Fornecedor informou que não tem o material.');
    expect(r.statusCode, r.body).toBe(200);
    const cancelado = r.json() as PedidoDetalhe;
    expect(cancelado).toMatchObject({
      status: 'CANCELADO',
      canceladoPorNome: 'Ana',
      motivoCancelamento: 'Fornecedor informou que não tem o material.',
      podeCancelar: false,
    });
    expect(cancelado.canceladoEm).not.toBeNull();
    // Valores e itens continuam no registro.
    expect(cancelado.itens).toEqual(pedido.itens);
    expect(cancelado.totalFinalCentavos).toBe(pedido.totalFinalCentavos);
    expect(cancelado.eventos.map((e) => e.tipo)).toEqual(['PEDIDO_EMITIDO', 'PEDIDO_CANCELADO']);

    // Depois de cancelado, nada mais acontece no pedido.
    const tentativas = [await receber(cancelado, ['1', null]), await cancelar(cancelado)];
    for (const t of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([409, 'PEDIDO_CANCELADO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update pedido_compra set cancelado_em = null, cancelado_por = null, motivo_cancelamento = null where id = $1`, [pedido.id]),
      ).rejects.toThrow(/cancelado e imutavel/);
    });
    expect(await ler(pedido.id)).toEqual(cancelado);

    // A cotação escolhida e a solicitação ficam como estavam; a emissão não se repete.
    const sol = (await pedir(app, 'GET', `${base()}/solicitacoes/${cenario.solicitacao.id}`, { cookie: ana.cookie })).json() as SolicitacaoDetalhe;
    expect(sol.status).toBe('COTACAO_SELECIONADA');
    expect(sol.cotacoes).toEqual(cenario.solicitacao.cotacoes);
    expect(sol.pedido).toEqual({ id: pedido.id, numero: pedido.numero, cancelado: true });
    const reemissao = await emitir(cenario.selecionada.id);
    expect(reemissao.statusCode).toBe(200);
    expect((reemissao.json() as PedidoDetalhe).status).toBe('CANCELADO');
  });

  it('não cancela com recebimento válido; depois do estorno, pode', async () => {
    const { pedido } = await novoPedido('Obra cancelamento com recebimento');
    const p1 = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;

    const comRecebimento = await cancelar(p1);
    expect([comRecebimento.statusCode, erroDe(comRecebimento)]).toEqual([409, 'PEDIDO_COM_RECEBIMENTO']);
    // O banco repete a regra.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update pedido_compra set cancelado_em = now(), cancelado_por = $2, motivo_cancelamento = 'direto no banco' where id = $1`, [pedido.id, idAna]),
      ).rejects.toThrow(/possui recebimento valido/);
    });
    expect(await ler(pedido.id)).toEqual(p1);

    const estornado = (await estornar(p1.recebimentos[0]?.id ?? '', p1.versao)).json() as PedidoDetalhe;
    expect(estornado).toMatchObject({ status: 'EMITIDO', podeCancelar: true });
    const cancelado = await cancelar(estornado);
    expect(cancelado.statusCode).toBe(200);
    // O recebimento estornado permanece no histórico do pedido cancelado.
    expect((cancelado.json() as PedidoDetalhe).recebimentos).toHaveLength(1);
  });
});

describe('concorrência em pedidos', () => {
  it('dois recebimentos simultâneos não ultrapassam o saldo', async () => {
    const { pedido } = await novoPedido('Obra recebimento concorrente');
    // Cada um pede 6 de um saldo de 10: só um cabe.
    const respostas = await Promise.all([receber(pedido, ['6', null]), receber(pedido, ['6', null]), receber(pedido, ['6', null])]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    const final = await ler(pedido.id);
    expect(saldos(final)[0]).toEqual(['10', '6', '4']);
    expect(final.recebimentos).toHaveLength(1);

    // Dois que cabem juntos (2 + 2 de um saldo de 4) passam os dois.
    const juntos = await Promise.all([receber(final, ['2', null]), receber(final, ['2', null])]);
    expect(juntos.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(saldos(await ler(pedido.id))[0]).toEqual(['10', '10', '0']);
  });

  it('recebimento na fila antes do cancelamento: o recebimento entra e o cancelamento é recusado', async () => {
    const { pedido } = await novoPedido('Obra receber e cancelar');
    let recebimentoPendente!: ReturnType<typeof receber>;
    let cancelamentoPendente!: ReturnType<typeof cancelar>;
    await comPedidoTravado(pedido.id, async () => {
      recebimentoPendente = receber(pedido, ['4', null]);
      await aguardarEmEspera(1);
      cancelamentoPendente = cancelar(pedido);
      await aguardarEmEspera(2);
    });
    const [rec, canc] = await Promise.all([recebimentoPendente, cancelamentoPendente]);
    expect(rec.statusCode, rec.body).toBe(201);
    expect(canc.statusCode, canc.body).toBe(409);
    const final = await ler(pedido.id);
    expect(final).toMatchObject({ status: 'PARCIALMENTE_RECEBIDO', canceladoEm: null });
    expect(final.recebimentos).toHaveLength(1);
  });

  it('cancelamento na fila antes do recebimento: o pedido é cancelado e o recebimento é recusado', async () => {
    const { pedido } = await novoPedido('Obra cancelar e receber');
    let recebimentoPendente!: ReturnType<typeof receber>;
    let cancelamentoPendente!: ReturnType<typeof cancelar>;
    await comPedidoTravado(pedido.id, async () => {
      cancelamentoPendente = cancelar(pedido);
      await aguardarEmEspera(1);
      recebimentoPendente = receber(pedido, ['4', null]);
      await aguardarEmEspera(2);
    });
    const [canc, rec] = await Promise.all([cancelamentoPendente, recebimentoPendente]);
    expect(canc.statusCode, canc.body).toBe(200);
    expect([rec.statusCode, erroDe(rec)]).toEqual([409, 'PEDIDO_CANCELADO']);
    const final = await ler(pedido.id);
    expect(final.status).toBe('CANCELADO');
    expect(final.recebimentos).toHaveLength(0);
  });

  it('dois estornos simultâneos do mesmo recebimento: só um vale', async () => {
    const { pedido } = await novoPedido('Obra estorno concorrente');
    const p1 = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;
    const id = p1.recebimentos[0]?.id ?? '';
    const respostas = await Promise.all([estornar(id, p1.versao), estornar(id, p1.versao), estornar(id, p1.versao)]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    const final = await ler(pedido.id);
    expect(saldos(final)[0]).toEqual(['10', '0', '10']);
    expect(final.eventos.filter((e) => e.tipo === 'RECEBIMENTO_ESTORNADO')).toHaveLength(1);
  });

  it('estorno na fila antes de um recebimento que só cabe depois dele: os dois passam, na ordem', async () => {
    const { pedido } = await novoPedido('Obra estornar e receber');
    const cheio = (await receber(pedido, ['10', null])).json() as PedidoDetalhe;
    let estornoPendente!: ReturnType<typeof estornar>;
    let recebimentoPendente!: ReturnType<typeof receber>;
    await comPedidoTravado(pedido.id, async () => {
      estornoPendente = estornar(cheio.recebimentos[0]?.id ?? '', cheio.versao);
      await aguardarEmEspera(1);
      recebimentoPendente = receber(cheio, ['10', null]);
      await aguardarEmEspera(2);
    });
    const [est, rec] = await Promise.all([estornoPendente, recebimentoPendente]);
    expect([est.statusCode, rec.statusCode]).toEqual([200, 201]);
    const final = await ler(pedido.id);
    expect(saldos(final)[0]).toEqual(['10', '10', '0']);
    expect(final.recebimentos.map((r) => r.estornado)).toEqual([true, false]);
  });

  it('recebimento na fila antes do estorno, sem saldo: o recebimento é recusado e o estorno passa', async () => {
    const { pedido } = await novoPedido('Obra receber e estornar');
    const cheio = (await receber(pedido, ['10', null])).json() as PedidoDetalhe;
    let estornoPendente!: ReturnType<typeof estornar>;
    let recebimentoPendente!: ReturnType<typeof receber>;
    await comPedidoTravado(pedido.id, async () => {
      recebimentoPendente = receber(cheio, ['10', null]);
      await aguardarEmEspera(1);
      estornoPendente = estornar(cheio.recebimentos[0]?.id ?? '', cheio.versao);
      await aguardarEmEspera(2);
    });
    const [rec, est] = await Promise.all([recebimentoPendente, estornoPendente]);
    expect([rec.statusCode, erroDe(rec)]).toEqual([409, 'QUANTIDADE_ACIMA_DO_SALDO']);
    expect(est.statusCode).toBe(200);
    expect(saldos(await ler(pedido.id))[0]).toEqual(['10', '0', '10']);
  });
});

describe('listagem, permissões e isolamento', () => {
  it('lista com filtros por obra e por situação', async () => {
    const emitido = await novoPedido('Obra filtro emitido');
    const parcial = await novoPedido('Obra filtro parcial');
    await receber(parcial.pedido, ['1', null]);
    const cancelado = await novoPedido('Obra filtro cancelado');
    await cancelar(cancelado.pedido);

    const listar = async (consulta: string) =>
      (await pedir(app, 'GET', `${base()}/pedidos${consulta}`, { cookie: ana.cookie })).json() as PedidosDaEmpresa;

    const porObra = await listar(`?obraId=${parcial.cenario.obraId}`);
    expect(porObra.pedidos.map((p) => [p.id, p.status, p.totalFinalCentavos])).toEqual([[parcial.pedido.id, 'PARCIALMENTE_RECEBIDO', '208000']]);
    expect(porObra.pedidos[0]).toMatchObject({ obraNome: 'Obra filtro parcial', solicitacaoId: parcial.cenario.solicitacao.id });

    for (const [situacao, id] of [
      ['EMITIDO', emitido.pedido.id],
      ['PARCIALMENTE_RECEBIDO', parcial.pedido.id],
      ['CANCELADO', cancelado.pedido.id],
    ] as const) {
      const lista = await listar(`?situacao=${situacao}`);
      expect(lista.pedidos.map((p) => p.id), situacao).toContain(id);
      expect(new Set(lista.pedidos.map((p) => p.status)), situacao).toEqual(new Set([situacao]));
    }
    const combinado = await listar(`?obraId=${emitido.cenario.obraId}&situacao=RECEBIDO`);
    expect(combinado.pedidos).toEqual([]);

    expect((await pedir(app, 'GET', `${base()}/pedidos?situacao=OUTRA`, { cookie: ana.cookie })).statusCode).toBe(400);
    expect((await pedir(app, 'GET', `${base()}/pedidos?obraId=abc`, { cookie: ana.cookie })).statusCode).toBe(400);
  });

  it('MEMBRO consulta e não emite, recebe, estorna nem cancela', async () => {
    const selecionado = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, 'Obra membro sem pedido');
    const { pedido } = await novoPedido('Obra permissões de pedido');
    const comRecebimento = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;

    const lista = await pedir(app, 'GET', `${base()}/pedidos`, { cookie: marcos.cookie });
    expect(lista.statusCode).toBe(200);
    expect((lista.json() as PedidosDaEmpresa).papel).toBe('MEMBRO');
    expect(await ler(pedido.id, marcos.cookie)).toEqual({ ...comRecebimento, papel: 'MEMBRO' });

    const tentativas = [
      await emitir(selecionado.selecionada.id, marcos.cookie),
      await receber(comRecebimento, ['1', null], {}, marcos.cookie),
      await estornar(comRecebimento.recebimentos[0]?.id ?? '', comRecebimento.versao, 'Tentativa do membro.', marcos.cookie),
      await cancelar(comRecebimento, 'Tentativa do membro.', marcos.cookie),
    ];
    for (const t of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([403, 'SEM_PERMISSAO']);
    expect(await ler(pedido.id)).toEqual(comRecebimento);

    // O banco repete a regra: MEMBRO lê, mas não escreve.
    await comoApp(idMarcos, empresaAna, async () => {
      expect((await appDb.query('select 1 from pedido_compra where id = $1', [pedido.id])).rowCount).toBe(1);
      expect((await appDb.query('select 1 from recebimento where pedido_id = $1', [pedido.id])).rowCount).toBe(1);
      expect((await appDb.query(`update pedido_compra set versao = versao + 1 where id = $1`, [pedido.id])).rowCount).toBe(0);
      expect(
        (await appDb.query(`update recebimento set estornado_em = now(), estornado_por = $2, motivo_estorno = 'membro tentando' where pedido_id = $1`, [pedido.id, idMarcos])).rowCount,
      ).toBe(0);
    });
    await comoApp(idMarcos, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into recebimento (empresa_id, pedido_id, numero, data_recebimento, chave_idempotencia, conteudo_hash, registrado_por) values ($1, $2, 60, '2027-03-20', 'membro-direto', 'x', $3)`,
          [empresaAna, pedido.id, idMarcos],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('outra empresa não lê nem altera pedidos e recebimentos, por nenhuma rota', async () => {
    const semPedido = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, 'Obra sigilosa sem pedido');
    const { pedido } = await novoPedido('Obra sigilosa com pedido');
    const p1 = (await receber(pedido, ['4', null])).json() as PedidoDetalhe;
    const corpo = corpoRecebimento(p1, ['1', null]);

    const tentativas = [];
    for (const empresa of [empresaAna, empresaBruno]) {
      tentativas.push(
        await pedir(app, 'GET', `${base(empresa)}/pedidos/${pedido.id}`, { cookie: bruno.cookie }),
        await emitir(semPedido.selecionada.id, bruno.cookie, empresa),
        await emitir(pedido.cotacaoId, bruno.cookie, empresa),
        await pedir(app, 'POST', `${base(empresa)}/pedidos/${pedido.id}/recebimentos`, { cookie: bruno.cookie, payload: corpo }),
        await pedir(app, 'POST', `${base(empresa)}/recebimentos/${p1.recebimentos[0]?.id}/estornar`, { cookie: bruno.cookie, payload: { versao: p1.versao, motivo: 'Tentativa de outra empresa.' } }),
        await pedir(app, 'POST', `${base(empresa)}/pedidos/${pedido.id}/cancelar`, { cookie: bruno.cookie, payload: { versao: p1.versao, motivo: 'Tentativa de outra empresa.' } }),
      );
    }
    tentativas.push(await pedir(app, 'GET', `${base(empresaAna)}/pedidos`, { cookie: bruno.cookie }));
    for (const [i, t] of tentativas.entries()) {
      expect(t.statusCode, `tentativa ${i}: ${t.body}`).toBe(404);
      expect(t.body).not.toContain('Concreto');
    }
    const doBruno = (await pedir(app, 'GET', `${base(empresaBruno)}/pedidos`, { cookie: bruno.cookie })).json() as PedidosDaEmpresa;
    expect(doBruno.pedidos).toEqual([]);
    expect(await ler(pedido.id)).toEqual(p1);
    expect((await pedir(app, 'GET', `${base()}/pedidos?obraId=${semPedido.obraId}`, { cookie: ana.cookie })).json()).toMatchObject({ pedidos: [] });
  });

  it('o banco isola as tabelas de pedidos e recusa vínculos cruzados', async () => {
    const a = await novoPedido('Obra vínculos de pedido A');
    const b = await novoPedido('Obra vínculos de pedido B');
    const outro = await ateCotacaoSelecionada(app, ana.cookie, empresaAna, 'Obra vínculos de pedido C');
    const comRecebimento = (await receber(a.pedido, ['1', null])).json() as PedidoDetalhe;
    const recebimentoA = comRecebimento.recebimentos[0]?.id;

    await comoApp(idBruno, empresaAna, async () => {
      for (const tabela of ['pedido_compra', 'pedido_item', 'recebimento', 'recebimento_item', 'pedido_evento']) {
        expect((await appDb.query(`select 1 from ${tabela}`)).rowCount, tabela).toBe(0);
      }
    });

    const s = outro.solicitacao;
    const inserirPedido = `insert into pedido_compra (empresa_id, obra_id, solicitacao_id, orcamento_id, cotacao_id, fornecedor_id, numero, frete_centavos, desconto_centavos, total_materiais_centavos, total_final_centavos, emitido_por)
      values ($1, $2, $3, $4, $5, $6, $7, 0, 0, 100, 100, $8)`;
    const cruzados: [string, unknown[], RegExp][] = [
      // Fornecedor que não é o da cotação.
      [inserirPedido, [empresaAna, outro.obraId, s.id, s.orcamento.id, outro.selecionada.id, outro.naoSelecionada.fornecedorId, 9101, idAna], /pedido_cotacao_fk/],
      // Obra que não é a da solicitação.
      [inserirPedido, [empresaAna, a.cenario.obraId, s.id, s.orcamento.id, outro.selecionada.id, outro.selecionada.fornecedorId, 9102, idAna], /pedido_solicitacao_fk/],
      // Cotação de outra solicitação.
      [inserirPedido, [empresaAna, outro.obraId, s.id, s.orcamento.id, a.cenario.selecionada.id, a.cenario.selecionada.fornecedorId, 9103, idAna], /pedido_cotacao_fk|pedido_um_por_cotacao/],
      // Segundo pedido para a mesma cotação.
      [inserirPedido, [empresaAna, a.cenario.obraId, a.cenario.solicitacao.id, a.cenario.solicitacao.orcamento.id, a.cenario.selecionada.id, a.cenario.selecionada.fornecedorId, 9104, idAna], /pedido_um_por_cotacao/],
    ];
    for (const [comando, parametros, erro] of cruzados) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }

    // Vínculos cruzados de itens de recebimento. O recebimento é criado na mesma transação,
    // porque em recebimento já confirmado a inclusão é barrada antes, pela imutabilidade.
    const itensCruzados: [string, string | undefined, RegExp][] = [
      // Item de recebimento do pedido A apontando para item do pedido B.
      [a.pedido.id, b.pedido.itens[0]?.id, /recebimento_item_pedido_item_fk/],
      // Item gravado como do pedido B, pendurado em recebimento do pedido A.
      [b.pedido.id, b.pedido.itens[0]?.id, /recebimento_item_recebimento_fk/],
    ];
    for (const [pedidoDoItem, pedidoItemId, erro] of itensCruzados) {
      await comoApp(idAna, empresaAna, async () => {
        const novo = await appDb.query<{ id: string }>(
          `insert into recebimento (empresa_id, pedido_id, numero, data_recebimento, chave_idempotencia, conteudo_hash, registrado_por)
           values ($1, $2, 90, '2027-03-20', 'vinculo-cruzado', 'x', $3) returning id`,
          [empresaAna, a.pedido.id, idAna],
        );
        await expect(
          appDb.query(
            `insert into recebimento_item (empresa_id, pedido_id, recebimento_id, pedido_item_id, quantidade) values ($1, $2, $3, $4, 1)`,
            [empresaAna, pedidoDoItem, novo.rows[0]?.id, pedidoItemId],
          ),
        ).rejects.toThrow(erro);
      });
    }
    // E em recebimento já confirmado, a recusa é pela imutabilidade.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into recebimento_item (empresa_id, pedido_id, recebimento_id, pedido_item_id, quantidade) values ($1, $2, $3, $4, 1)`,
          [empresaAna, a.pedido.id, recebimentoA, a.pedido.itens[1]?.id],
        ),
      ).rejects.toThrow(/confirmado e imutavel/);
    });
    // Linha gravada com a empresa da Ana a partir do contexto do Bruno.
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        appDb.query(
          `insert into recebimento (empresa_id, pedido_id, numero, data_recebimento, chave_idempotencia, conteudo_hash, registrado_por) values ($1, $2, 70, '2027-03-20', 'intruso-direto', 'x', $3)`,
          [empresaAna, a.pedido.id, idBruno],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });
});
