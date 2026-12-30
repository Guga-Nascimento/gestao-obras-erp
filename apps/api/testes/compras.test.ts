import type {
  ErroResposta,
  Fornecedor,
  FornecedoresDaEmpresa,
  Me,
  Obra,
  OrcamentoDetalhe,
  SolicitacaoDetalhe,
  SolicitacoesDaEmpresa,
} from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { adicionarMembro, cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';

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

async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [usuarioId, empresaId]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
  }
}

async function novoFornecedor(nome: string, cookie = ana.cookie, empresa = empresaAna): Promise<Fornecedor> {
  const r = await pedir(app, 'POST', `${base(empresa)}/fornecedores`, { cookie, payload: { nome } });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Fornecedor;
}

// Orçamento de referência: 10 m³ a R$ 100,01 (R$ 1.000,10) e 120,75 kg a R$ 8,99 (R$ 1.085,54) = R$ 2.085,64.
const ETAPAS = [
  {
    nome: 'Fundação',
    itens: [
      { descricao: 'Concreto usinado', unidade: 'm³', quantidade: '10', precoUnitarioCentavos: '10001' },
      { descricao: 'Aço CA-50', unidade: 'kg', quantidade: '120.75', precoUnitarioCentavos: '899' },
    ],
  },
];

async function obraComOrcamento(nome: string, cookie = ana.cookie, empresa = empresaAna, etapas: unknown = ETAPAS) {
  const obra = (
    await pedir(app, 'POST', `${base(empresa)}/obras`, { cookie, payload: { nome, tipo: 'EXECUCAO_CLIENTE' } })
  ).json() as Obra;
  const rascunho = (
    await pedir(app, 'POST', `${base(empresa)}/obras/${obra.id}/orcamentos`, { cookie, payload: {} })
  ).json() as OrcamentoDetalhe;
  const salvo = (
    await pedir(app, 'PUT', `${base(empresa)}/orcamentos/${rascunho.id}`, { cookie, payload: { versao: rascunho.versao, etapas } })
  ).json() as OrcamentoDetalhe;
  const aprovado = (
    await pedir(app, 'POST', `${base(empresa)}/orcamentos/${salvo.id}/aprovar`, { cookie, payload: { versao: salvo.versao } })
  ).json() as OrcamentoDetalhe;
  expect(aprovado.status).toBe('APROVADO');
  return { obraId: obra.id, orcamento: aprovado, itens: aprovado.etapas[0]?.itens ?? [] };
}

/** Solicitação pedindo os dois itens do orçamento, nas quantidades cheias. */
async function novaSolicitacao(nome: string, etapas: unknown = ETAPAS) {
  const { obraId, orcamento, itens } = await obraComOrcamento(nome, ana.cookie, empresaAna, etapas);
  const r = await pedir(app, 'POST', `${base()}/obras/${obraId}/solicitacoes`, {
    cookie: ana.cookie,
    payload: {
      orcamentoId: orcamento.id,
      titulo: `Materiais — ${nome}`,
      dataNecessidade: '2027-03-15',
      itens: itens.map((i) => ({ orcamentoItemId: i.id, quantidade: i.quantidade })),
    },
  });
  expect(r.statusCode, r.body).toBe(201);
  return { obraId, orcamento, solicitacao: r.json() as SolicitacaoDetalhe };
}

type ItemCotado = { quantidade?: string; preco: string } | null;

/** Monta o corpo de uma cotação: um preço por item da solicitação (null = item ausente). */
function corpoCotacao(sol: SolicitacaoDetalhe, itens: ItemCotado[], extras: Record<string, unknown> = {}) {
  return {
    prazoEntregaDias: 7,
    condicoesPagamento: '28 dias',
    freteCentavos: '0',
    descontoCentavos: '0',
    ...extras,
    itens: sol.itens.flatMap((item, i) => {
      const cotado = itens[i];
      return cotado
        ? [{ solicitacaoItemId: item.id, quantidade: cotado.quantidade ?? item.quantidade, precoUnitarioCentavos: cotado.preco }]
        : [];
    }),
  };
}

async function cotar(sol: SolicitacaoDetalhe, fornecedorId: string, itens: ItemCotado[], extras: Record<string, unknown> = {}) {
  return pedir(app, 'POST', `${base()}/solicitacoes/${sol.id}/cotacoes`, {
    cookie: ana.cookie,
    payload: { fornecedorId, ...corpoCotacao(sol, itens, extras) },
  });
}

const selecionar = (cotacaoId: string, versao: number, justificativa = 'Menor total final com prazo adequado.', cookie = ana.cookie) =>
  pedir(app, 'POST', `${base()}/cotacoes/${cotacaoId}/selecionar`, { cookie, payload: { versao, justificativa } });

const ler = async (id: string, cookie = ana.cookie) =>
  (await pedir(app, 'GET', `${base()}/solicitacoes/${id}`, { cookie })).json() as SolicitacaoDetalhe;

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

describe('fornecedores', () => {
  it('cadastra com contatos e observações, lista, edita e inativa', async () => {
    const criar = await pedir(app, 'POST', `${base()}/fornecedores`, {
      cookie: ana.cookie,
      payload: {
        nome: 'Concreteira Exemplo Ltda',
        contatoNome: 'Paula Fictícia',
        telefone: '(16) 5550-0100',
        email: 'vendas@concreteira.exemplo.test',
        observacoes: 'Entrega somente em dias úteis.',
      },
    });
    expect(criar.statusCode).toBe(201);
    const fornecedor = criar.json() as Fornecedor;
    expect(fornecedor).toMatchObject({ nome: 'Concreteira Exemplo Ltda', contatoNome: 'Paula Fictícia', ativo: true, versao: 1 });

    const editar = await pedir(app, 'PUT', `${base()}/fornecedores/${fornecedor.id}`, {
      cookie: ana.cookie,
      payload: { ...fornecedor, telefone: '(16) 5550-0199', ativo: false },
    });
    expect(editar.statusCode).toBe(200);
    expect(editar.json()).toMatchObject({ telefone: '(16) 5550-0199', ativo: false, versao: 2 });

    const lista = (await pedir(app, 'GET', `${base()}/fornecedores`, { cookie: ana.cookie })).json() as FornecedoresDaEmpresa;
    expect(lista.papel).toBe('ADMIN');
    expect(lista.fornecedores.find((f) => f.id === fornecedor.id)).toMatchObject({ ativo: false });

    // Edição com versão antiga é recusada.
    const antiga = await pedir(app, 'PUT', `${base()}/fornecedores/${fornecedor.id}`, { cookie: ana.cookie, payload: fornecedor });
    expect(antiga.statusCode).toBe(409);
  });

  it('valida nome e e-mail', async () => {
    const semNome = await pedir(app, 'POST', `${base()}/fornecedores`, { cookie: ana.cookie, payload: { nome: ' ' } });
    expect(semNome.statusCode).toBe(400);
    const email = await pedir(app, 'POST', `${base()}/fornecedores`, {
      cookie: ana.cookie,
      payload: { nome: 'Fornecedor', email: 'nao-e-email' },
    });
    expect(email.statusCode).toBe(400);
  });

  it('MEMBRO consulta e não altera; outra empresa não enxerga', async () => {
    const fornecedor = await novoFornecedor('Aços Exemplo S.A.');

    const lista = await pedir(app, 'GET', `${base()}/fornecedores`, { cookie: marcos.cookie });
    expect(lista.statusCode).toBe(200);
    expect((lista.json() as FornecedoresDaEmpresa).papel).toBe('MEMBRO');

    const criar = await pedir(app, 'POST', `${base()}/fornecedores`, { cookie: marcos.cookie, payload: { nome: 'Do membro' } });
    const editar = await pedir(app, 'PUT', `${base()}/fornecedores/${fornecedor.id}`, { cookie: marcos.cookie, payload: fornecedor });
    expect([criar.statusCode, editar.statusCode]).toEqual([403, 403]);

    expect((await pedir(app, 'GET', `${base()}/fornecedores`, { cookie: bruno.cookie })).statusCode).toBe(404);
    const cruzada = await pedir(app, 'PUT', `${base(empresaBruno)}/fornecedores/${fornecedor.id}`, { cookie: bruno.cookie, payload: fornecedor });
    expect(cruzada.statusCode).toBe(404);
    const doBruno = (await pedir(app, 'GET', `${base(empresaBruno)}/fornecedores`, { cookie: bruno.cookie })).json() as FornecedoresDaEmpresa;
    expect(doBruno.fornecedores.map((f) => f.id)).not.toContain(fornecedor.id);
  });
});

describe('solicitações de compra', () => {
  it('cria a partir da revisão vigente, com itens, referência, responsável e histórico', async () => {
    const { obraId, orcamento, solicitacao } = await novaSolicitacao('Obra solicitação');
    expect(solicitacao).toMatchObject({
      obraId,
      status: 'ABERTA',
      versao: 1,
      criadoPorNome: 'Ana',
      dataNecessidade: '2027-03-15',
      orcamentoRevisao: 1,
      orcamento: { id: orcamento.id, revisao: 1, vigente: true, revisaoVigente: 1 },
      totalReferenciaCentavos: '208564',
      quantidadeCotacoes: 0,
    });
    expect(solicitacao.numero).toBeGreaterThanOrEqual(1);
    expect(solicitacao.itens.map((i) => [i.ordem, i.etapaNome, i.descricao, i.unidade, i.quantidade, i.precoReferenciaCentavos, i.totalReferenciaCentavos])).toEqual([
      [1, 'Fundação', 'Concreto usinado', 'm³', '10', '10001', '100010'],
      [2, 'Fundação', 'Aço CA-50', 'kg', '120.75', '899', '108554'],
    ]);
    expect(solicitacao.eventos.map((e) => [e.tipo, e.usuarioNome])).toEqual([['SOLICITACAO_CRIADA', 'Ana']]);

    const lista = (await pedir(app, 'GET', `${base()}/solicitacoes`, { cookie: ana.cookie })).json() as SolicitacoesDaEmpresa;
    expect(lista.solicitacoes.find((s) => s.id === solicitacao.id)).toMatchObject({
      numero: solicitacao.numero,
      totalReferenciaCentavos: '208564',
      quantidadeCotacoes: 0,
    });
  });

  it('numera em sequência dentro da empresa', async () => {
    const a = (await novaSolicitacao('Obra numeração A')).solicitacao;
    const b = (await novaSolicitacao('Obra numeração B')).solicitacao;
    expect(b.numero).toBe(a.numero + 1);
  });

  it('recusa orçamento em rascunho, de outra obra, item de fora e item repetido', async () => {
    const { obraId, orcamento, itens } = await obraComOrcamento('Obra validações');
    const outra = await obraComOrcamento('Obra validações 2');
    const criar = (payload: unknown, obra = obraId) =>
      pedir(app, 'POST', `${base()}/obras/${obra}/solicitacoes`, { cookie: ana.cookie, payload });
    const umItem = [{ orcamentoItemId: itens[0]?.id, quantidade: '1' }];

    // Rascunho: nova revisão ainda não aprovada.
    const rascunho = (
      await pedir(app, 'POST', `${base()}/obras/${obraId}/orcamentos`, { cookie: ana.cookie, payload: {} })
    ).json() as OrcamentoDetalhe;
    const comRascunho = await criar({ orcamentoId: rascunho.id, titulo: 'T', itens: [{ orcamentoItemId: rascunho.etapas[0]?.itens[0]?.id, quantidade: '1' }] });
    expect([comRascunho.statusCode, erroDe(comRascunho)]).toEqual([409, 'ORCAMENTO_NAO_VIGENTE']);

    // Orçamento de outra obra da mesma empresa.
    expect((await criar({ orcamentoId: outra.orcamento.id, titulo: 'T', itens: umItem })).statusCode).toBe(404);
    // Item de outro orçamento.
    expect((await criar({ orcamentoId: orcamento.id, titulo: 'T', itens: [{ orcamentoItemId: outra.itens[0]?.id, quantidade: '1' }] })).statusCode).toBe(400);
    // Item repetido, sem itens, quantidade inválida.
    expect((await criar({ orcamentoId: orcamento.id, titulo: 'T', itens: [...umItem, ...umItem] })).statusCode).toBe(400);
    expect((await criar({ orcamentoId: orcamento.id, titulo: 'T', itens: [] })).statusCode).toBe(400);
    expect((await criar({ orcamentoId: orcamento.id, titulo: 'T', itens: [{ orcamentoItemId: itens[0]?.id, quantidade: '0' }] })).statusCode).toBe(400);
    expect((await criar({ orcamentoId: orcamento.id, titulo: 'T', dataNecessidade: '2027-02-30', itens: umItem })).statusCode).toBe(400);
  });

  it('edita com controle de versão e registra no histórico', async () => {
    const { solicitacao } = await novaSolicitacao('Obra edição');
    const corpo = {
      versao: solicitacao.versao,
      titulo: 'Materiais da fundação — lote 1',
      dataNecessidade: '2027-04-01',
      observacoes: 'Entregar pela portaria 2.',
      itens: [{ orcamentoItemId: solicitacao.itens[0]?.orcamentoItemId, quantidade: '4.5' }],
    };
    const editar = await pedir(app, 'PUT', `${base()}/solicitacoes/${solicitacao.id}`, { cookie: ana.cookie, payload: corpo });
    expect(editar.statusCode, editar.body).toBe(200);
    const editada = editar.json() as SolicitacaoDetalhe;
    expect(editada).toMatchObject({ versao: 2, titulo: 'Materiais da fundação — lote 1', totalReferenciaCentavos: '45005' });
    expect(editada.itens.map((i) => [i.descricao, i.quantidade])).toEqual([['Concreto usinado', '4.5']]);
    expect(editada.eventos.map((e) => e.tipo)).toEqual(['SOLICITACAO_CRIADA', 'SOLICITACAO_ALTERADA']);

    const antiga = await pedir(app, 'PUT', `${base()}/solicitacoes/${solicitacao.id}`, { cookie: ana.cookie, payload: corpo });
    expect([antiga.statusCode, erroDe(antiga)]).toEqual([409, 'VERSAO_DESATUALIZADA']);
  });

  it('com cotação registrada, os itens não mudam, mas os demais dados sim', async () => {
    const { solicitacao } = await novaSolicitacao('Obra itens travados');
    const fornecedor = await novoFornecedor('Fornecedor trava itens');
    const comCotacao = (await cotar(solicitacao, fornecedor.id, [{ preco: '9000' }, { preco: '800' }])).json() as SolicitacaoDetalhe;

    const itensIguais = comCotacao.itens.map((i) => ({ orcamentoItemId: i.orcamentoItemId, quantidade: i.quantidade }));
    const mudandoItens = await pedir(app, 'PUT', `${base()}/solicitacoes/${solicitacao.id}`, {
      cookie: ana.cookie,
      payload: { versao: comCotacao.versao, titulo: 'T', itens: itensIguais.slice(0, 1) },
    });
    expect([mudandoItens.statusCode, erroDe(mudandoItens)]).toEqual([409, 'ITENS_COM_COTACAO']);

    const soTitulo = await pedir(app, 'PUT', `${base()}/solicitacoes/${solicitacao.id}`, {
      cookie: ana.cookie,
      payload: { versao: comCotacao.versao, titulo: 'Título novo', itens: itensIguais },
    });
    expect(soTitulo.statusCode, soTitulo.body).toBe(200);
    expect((soTitulo.json() as SolicitacaoDetalhe).cotacoes).toHaveLength(1);
  });

  it('cancela com motivo, preserva o registro e passa a recusar alterações', async () => {
    const { solicitacao } = await novaSolicitacao('Obra cancelamento');
    const fornecedor = await novoFornecedor('Fornecedor do cancelamento');
    const comCotacao = (await cotar(solicitacao, fornecedor.id, [{ preco: '9000' }, { preco: '800' }])).json() as SolicitacaoDetalhe;
    const url = `${base()}/solicitacoes/${solicitacao.id}`;

    const semMotivo = await pedir(app, 'POST', `${url}/cancelar`, { cookie: ana.cookie, payload: { versao: comCotacao.versao, motivo: ' ' } });
    expect(semMotivo.statusCode).toBe(400);
    const versaoAntiga = await pedir(app, 'POST', `${url}/cancelar`, { cookie: ana.cookie, payload: { versao: 99, motivo: 'Compra adiada' } });
    expect(versaoAntiga.statusCode).toBe(409);

    const cancelar = await pedir(app, 'POST', `${url}/cancelar`, {
      cookie: ana.cookie,
      payload: { versao: comCotacao.versao, motivo: 'Compra adiada para o próximo mês.' },
    });
    expect(cancelar.statusCode, cancelar.body).toBe(200);
    const cancelada = cancelar.json() as SolicitacaoDetalhe;
    expect(cancelada).toMatchObject({ status: 'CANCELADA', canceladoPorNome: 'Ana', motivoCancelamento: 'Compra adiada para o próximo mês.' });
    expect(cancelada.canceladoEm).not.toBeNull();
    expect(cancelada.itens).toEqual(comCotacao.itens);
    expect(cancelada.cotacoes).toHaveLength(1);
    expect(cancelada.eventos.at(-1)?.tipo).toBe('SOLICITACAO_CANCELADA');

    // Depois de cancelada, nada mais muda.
    const cot = cancelada.cotacoes[0];
    const tentativas = [
      await pedir(app, 'PUT', url, { cookie: ana.cookie, payload: { versao: cancelada.versao, titulo: 'X', itens: [{ orcamentoItemId: cancelada.itens[0]?.orcamentoItemId, quantidade: '1' }] } }),
      await pedir(app, 'POST', `${url}/cancelar`, { cookie: ana.cookie, payload: { versao: cancelada.versao, motivo: 'De novo' } }),
      await cotar(cancelada, (await novoFornecedor('Fornecedor tardio')).id, [{ preco: '1' }, { preco: '1' }]),
      await pedir(app, 'PUT', `${base()}/cotacoes/${cot?.id}`, { cookie: ana.cookie, payload: { versao: cot?.versao, ...corpoCotacao(cancelada, [{ preco: '1' }, { preco: '1' }]) } }),
      await selecionar(cot?.id ?? '', cot?.versao ?? 0),
    ];
    for (const r of tentativas) expect([r.statusCode, erroDe(r)], r.body).toEqual([409, 'SOLICITACAO_ENCERRADA']);
    expect(await ler(solicitacao.id)).toEqual(cancelada);
  });

  it('preserva a referência à revisão original quando outro orçamento passa a vigente', async () => {
    const { obraId, orcamento, solicitacao } = await novaSolicitacao('Obra referência preservada');

    // Aprova a revisão 2 com outro preço.
    const rev2 = (await pedir(app, 'POST', `${base()}/obras/${obraId}/orcamentos`, { cookie: ana.cookie, payload: {} })).json() as OrcamentoDetalhe;
    const novas = [{ nome: 'Fundação', itens: [{ descricao: 'Concreto usinado', unidade: 'm³', quantidade: '10', precoUnitarioCentavos: '50000' }] }];
    const salva = (await pedir(app, 'PUT', `${base()}/orcamentos/${rev2.id}`, { cookie: ana.cookie, payload: { versao: rev2.versao, etapas: novas } })).json() as OrcamentoDetalhe;
    const aprovada = await pedir(app, 'POST', `${base()}/orcamentos/${salva.id}/aprovar`, { cookie: ana.cookie, payload: { versao: salva.versao } });
    expect(aprovada.statusCode).toBe(200);

    const depois = await ler(solicitacao.id);
    expect(depois.orcamento).toEqual({ id: orcamento.id, revisao: 1, vigente: false, revisaoVigente: 2 });
    expect(depois.itens).toEqual(solicitacao.itens);
    expect(depois.totalReferenciaCentavos).toBe('208564');

    // A solicitação continua operável sobre a revisão original.
    const fornecedor = await novoFornecedor('Fornecedor pós-revisão');
    expect((await cotar(depois, fornecedor.id, [{ preco: '9000' }, { preco: '800' }])).statusCode).toBe(201);

    // Uma nova solicitação não pode mais partir da revisão substituída.
    const antiga = await pedir(app, 'POST', `${base()}/obras/${obraId}/solicitacoes`, {
      cookie: ana.cookie,
      payload: { orcamentoId: orcamento.id, titulo: 'T', itens: [{ orcamentoItemId: solicitacao.itens[0]?.orcamentoItemId, quantidade: '1' }] },
    });
    expect([antiga.statusCode, erroDe(antiga)]).toEqual([409, 'ORCAMENTO_NAO_VIGENTE']);
  });
});

describe('cotações: totais, pendências e comparação', () => {
  it('calcula materiais, frete, desconto, total final e diferença para o orçamento', async () => {
    const { solicitacao } = await novaSolicitacao('Obra totais de cotação');
    const fornecedor = await novoFornecedor('Fornecedor dos totais');
    // 10 x R$ 95,55 = 955,50 | 120,75 x R$ 8,49 = 1.025,1675 -> 1.025,17 | materiais 1.980,67
    const r = await cotar(solicitacao, fornecedor.id, [{ preco: '9555' }, { preco: '849' }], {
      freteCentavos: '15000',
      descontoCentavos: '5067',
      prazoEntregaDias: 12,
      condicoesPagamento: '30/60 dias',
      observacoes: 'Validade de 10 dias.',
    });
    expect(r.statusCode, r.body).toBe(201);
    const cot = (r.json() as SolicitacaoDetalhe).cotacoes[0];
    expect(cot).toMatchObject({
      fornecedorNome: 'Fornecedor dos totais',
      status: 'ABERTA',
      versao: 1,
      prazoEntregaDias: 12,
      condicoesPagamento: '30/60 dias',
      freteCentavos: '15000',
      descontoCentavos: '5067',
      totalMateriaisCentavos: '198067',
      totalFinalCentavos: '208000',
      completa: true,
      pendencias: [],
      // Total final 2.080,00 − referência 2.085,64 = −5,64 (frete e desconto incluídos)
      diferencaOrcamentoCentavos: '-564',
    });
    expect(cot?.itens.map((i) => i.totalCentavos)).toEqual(['95550', '102517']);
    expect(r.body).toContain('"totalFinalCentavos":"208000"');

    const { rows } = await comoApp(idAna, empresaAna, () =>
      appDb.query<{ soma: string }>(`select sum(total_centavos)::text as soma from cotacao_item where cotacao_id = $1`, [cot?.id]),
    );
    expect(rows[0]?.soma).toBe('198067');
  });

  it('diferença positiva quando a proposta fica acima do orçamento', async () => {
    const { solicitacao } = await novaSolicitacao('Obra acima do orçamento');
    const fornecedor = await novoFornecedor('Fornecedor caro');
    const cot = ((await cotar(solicitacao, fornecedor.id, [{ preco: '11000' }, { preco: '899' }])).json() as SolicitacaoDetalhe).cotacoes[0];
    // 1.100,00 + 1.085,54 = 2.185,54; diferença +99,90
    expect(cot).toMatchObject({ totalMateriaisCentavos: '218554', diferencaOrcamentoCentavos: '9990' });
  });

  it('recusa desconto maior que materiais mais frete, valores inválidos e item de outra solicitação', async () => {
    const { solicitacao } = await novaSolicitacao('Obra cotação inválida');
    const outra = (await novaSolicitacao('Obra cotação inválida 2')).solicitacao;
    const fornecedor = await novoFornecedor('Fornecedor inválido');
    const casos: [ItemCotado[], Record<string, unknown>][] = [
      [[{ preco: '100' }, { preco: '100' }], { descontoCentavos: '9999999' }],
      [[{ preco: '100' }, { preco: '100' }], { freteCentavos: '-1' }],
      [[{ preco: '100' }, { preco: '100' }], { freteCentavos: '10.50' }],
      [[{ preco: '100' }, { preco: '100' }], { prazoEntregaDias: -3 }],
      [[{ preco: '100.01' }, { preco: '100' }], {}],
      [[{ preco: '100', quantidade: '1.00001' }, { preco: '100' }], {}],
    ];
    for (const [itens, extras] of casos) {
      const r = await cotar(solicitacao, fornecedor.id, itens, extras);
      expect(r.statusCode, JSON.stringify(extras)).toBe(400);
    }
    const itemAlheio = await pedir(app, 'POST', `${base()}/solicitacoes/${solicitacao.id}/cotacoes`, {
      cookie: ana.cookie,
      payload: { fornecedorId: fornecedor.id, itens: [{ solicitacaoItemId: outra.itens[0]?.id, quantidade: '1', precoUnitarioCentavos: '100' }] },
    });
    expect(itemAlheio.statusCode).toBe(400);
    expect((await ler(solicitacao.id)).cotacoes).toHaveLength(0);
  });

  it('aceita proposta incompleta como rascunho e aponta os itens ausentes ou com quantidade menor', async () => {
    const { solicitacao } = await novaSolicitacao('Obra cotação incompleta');
    const [f1, f2, f3] = await Promise.all([novoFornecedor('Incompleto A'), novoFornecedor('Incompleto B'), novoFornecedor('Vazio C')]);

    const ausente = ((await cotar(solicitacao, f1.id, [{ preco: '9000' }, null])).json() as SolicitacaoDetalhe).cotacoes[0];
    expect(ausente).toMatchObject({
      completa: false,
      diferencaOrcamentoCentavos: null,
      totalMateriaisCentavos: '90000',
      pendencias: [{ solicitacaoItemId: solicitacao.itens[1]?.id, descricao: 'Aço CA-50', motivo: 'AUSENTE' }],
    });

    const menor = (await cotar(solicitacao, f2.id, [{ preco: '9000' }, { preco: '800', quantidade: '100' }])).json() as SolicitacaoDetalhe;
    expect(menor.cotacoes[1]?.pendencias).toEqual([
      { solicitacaoItemId: solicitacao.itens[1]?.id, descricao: 'Aço CA-50', motivo: 'QUANTIDADE_MENOR' },
    ]);

    const vazia = (await cotar(solicitacao, f3.id, [null, null])).json() as SolicitacaoDetalhe;
    expect(vazia.cotacoes[2]).toMatchObject({ completa: false, totalMateriaisCentavos: '0', totalFinalCentavos: '0' });
    expect(vazia.cotacoes[2]?.pendencias.map((p) => p.motivo)).toEqual(['AUSENTE', 'AUSENTE']);

    // Nenhuma incompleta pode ser a vencedora, e a tentativa não altera nada.
    for (const cot of vazia.cotacoes) {
      const r = await selecionar(cot.id, cot.versao);
      expect([r.statusCode, erroDe(r)]).toEqual([409, 'COTACAO_INCOMPLETA']);
    }
    expect(await ler(solicitacao.id)).toMatchObject({ status: 'ABERTA' });

    // Completada a proposta, ela passa a poder ser selecionada.
    const completar = await pedir(app, 'PUT', `${base()}/cotacoes/${ausente?.id}`, {
      cookie: ana.cookie,
      payload: { versao: ausente?.versao, ...corpoCotacao(solicitacao, [{ preco: '9000' }, { preco: '850' }]) },
    });
    expect(completar.statusCode, completar.body).toBe(200);
    const completa = (completar.json() as SolicitacaoDetalhe).cotacoes[0];
    expect(completa).toMatchObject({ completa: true, pendencias: [], versao: 2 });
    expect((await selecionar(completa?.id ?? '', 2)).statusCode).toBe(200);
  });

  it('uma cotação por fornecedor; fornecedor inativo ou de outra empresa não cota', async () => {
    const { solicitacao } = await novaSolicitacao('Obra regras de fornecedor');
    const fornecedor = await novoFornecedor('Fornecedor único');
    expect((await cotar(solicitacao, fornecedor.id, [{ preco: '1' }, { preco: '1' }])).statusCode).toBe(201);
    const repetida = await cotar(solicitacao, fornecedor.id, [{ preco: '2' }, { preco: '2' }]);
    expect([repetida.statusCode, erroDe(repetida)]).toEqual([409, 'COTACAO_DUPLICADA']);

    const inativo = await novoFornecedor('Fornecedor inativo');
    await pedir(app, 'PUT', `${base()}/fornecedores/${inativo.id}`, { cookie: ana.cookie, payload: { ...inativo, ativo: false } });
    const comInativo = await cotar(solicitacao, inativo.id, [{ preco: '1' }, { preco: '1' }]);
    expect([comInativo.statusCode, erroDe(comInativo)]).toEqual([409, 'FORNECEDOR_INATIVO']);

    const doBruno = await novoFornecedor('Fornecedor do Bruno', bruno.cookie, empresaBruno);
    const cruzado = await cotar(solicitacao, doBruno.id, [{ preco: '1' }, { preco: '1' }]);
    expect([cruzado.statusCode, erroDe(cruzado)]).toEqual([404, 'FORNECEDOR_NAO_ENCONTRADO']);
  });
});

describe('regressão: quantidades comparáveis e diferença sobre o total final', () => {
  // Referência redonda para as contas da diferença: 10 un x R$ 100,00 = R$ 1.000,00 (100000 centavos).
  const REFERENCIA_REDONDA = [
    { nome: 'Etapa', itens: [{ descricao: 'Item de referência', unidade: 'un', quantidade: '10', precoUnitarioCentavos: '10000' }] },
  ];

  it('quantidade maior é salva como rascunho, vira pendência e a seleção é recusada sem alterar o processo', async () => {
    const { solicitacao } = await novaSolicitacao('Obra quantidade maior');
    const fornecedor = await novoFornecedor('Fornecedor quantidade maior');

    // Concreto solicitado: 10. Ofertado: 10,5.
    const r = await cotar(solicitacao, fornecedor.id, [{ preco: '9000', quantidade: '10.5' }, { preco: '800' }]);
    expect(r.statusCode, r.body).toBe(201);
    const antes = r.json() as SolicitacaoDetalhe;
    const cot = antes.cotacoes[0];
    expect(cot).toMatchObject({
      status: 'ABERTA',
      completa: false,
      diferencaOrcamentoCentavos: null,
      pendencias: [{ solicitacaoItemId: solicitacao.itens[0]?.id, descricao: 'Concreto usinado', motivo: 'QUANTIDADE_MAIOR' }],
    });
    // A quantidade ofertada fica como foi informada: nada é ajustado automaticamente.
    expect(cot?.itens[0]).toMatchObject({ quantidade: '10.5', totalCentavos: '94500' });

    const selecao = await selecionar(cot?.id ?? '', cot?.versao ?? 0);
    expect([selecao.statusCode, erroDe(selecao)]).toEqual([409, 'COTACAO_INCOMPLETA']);
    expect((selecao.json() as ErroResposta).mensagem).toContain('Concreto usinado');

    // O processo ficou exatamente como estava: situação, versões, valores e histórico.
    expect(await ler(solicitacao.id)).toEqual(antes);
  });

  it('quantidades equivalentes com casas decimais diferentes são iguais', async () => {
    const { solicitacao } = await novaSolicitacao('Obra casas decimais');
    const fornecedor = await novoFornecedor('Fornecedor casas decimais');
    // Solicitado "10" e "120.75"; ofertado "10.0000" e "120.7500".
    expect(solicitacao.itens.map((i) => i.quantidade)).toEqual(['10', '120.75']);
    const sol = (
      await cotar(solicitacao, fornecedor.id, [{ preco: '9000', quantidade: '10.0000' }, { preco: '800', quantidade: '120.7500' }])
    ).json() as SolicitacaoDetalhe;
    const cot = sol.cotacoes[0];
    expect(cot).toMatchObject({ completa: true, pendencias: [] });
    expect(cot?.diferencaOrcamentoCentavos).not.toBeNull();
    expect((await selecionar(cot?.id ?? '', cot?.versao ?? 0)).statusCode).toBe(200);
  });

  it('uma casa decimal de diferença, para mais ou para menos, já é pendência', async () => {
    const { solicitacao } = await novaSolicitacao('Obra diferença mínima');
    const [f1, f2] = await Promise.all([novoFornecedor('Mínima a mais'), novoFornecedor('Mínima a menos')]);
    const mais = ((await cotar(solicitacao, f1.id, [{ preco: '9000', quantidade: '10.0001' }, { preco: '800' }])).json() as SolicitacaoDetalhe).cotacoes[0];
    expect(mais?.pendencias.map((p) => p.motivo)).toEqual(['QUANTIDADE_MAIOR']);
    const menos = ((await cotar(solicitacao, f2.id, [{ preco: '9000' }, { preco: '800', quantidade: '120.7499' }])).json() as SolicitacaoDetalhe).cotacoes[1];
    expect(menos?.pendencias.map((p) => p.motivo)).toEqual(['QUANTIDADE_MENOR']);
    for (const cot of [mais, menos]) {
      expect((await selecionar(cot?.id ?? '', cot?.versao ?? 0)).statusCode).toBe(409);
    }
  });

  it('ausência de item e quantidade menor continuam sendo pendências que impedem a seleção', async () => {
    const { solicitacao } = await novaSolicitacao('Obra ausência e menor');
    const fornecedor = await novoFornecedor('Fornecedor ausência e menor');
    const sol = (await cotar(solicitacao, fornecedor.id, [null, { preco: '800', quantidade: '100' }])).json() as SolicitacaoDetalhe;
    const cot = sol.cotacoes[0];
    expect(cot?.pendencias).toEqual([
      { solicitacaoItemId: solicitacao.itens[0]?.id, descricao: 'Concreto usinado', motivo: 'AUSENTE' },
      { solicitacaoItemId: solicitacao.itens[1]?.id, descricao: 'Aço CA-50', motivo: 'QUANTIDADE_MENOR' },
    ]);
    expect(cot).toMatchObject({ completa: false, diferencaOrcamentoCentavos: null });
    const selecao = await selecionar(cot?.id ?? '', cot?.versao ?? 0);
    expect([selecao.statusCode, erroDe(selecao)]).toEqual([409, 'COTACAO_INCOMPLETA']);
    expect(await ler(solicitacao.id)).toEqual(sol);
  });

  it('referência 100000, materiais 90000 e frete 30000: diferença positiva de 20000', async () => {
    const { solicitacao } = await novaSolicitacao('Obra diferença com frete', REFERENCIA_REDONDA);
    expect(solicitacao.totalReferenciaCentavos).toBe('100000');
    const fornecedor = await novoFornecedor('Fornecedor com frete alto');
    const cot = (
      (await cotar(solicitacao, fornecedor.id, [{ preco: '9000' }], { freteCentavos: '30000' })).json() as SolicitacaoDetalhe
    ).cotacoes[0];
    // Os materiais ficam abaixo do orçado, mas o frete leva o total final acima dele.
    expect(cot).toMatchObject({
      completa: true,
      totalMateriaisCentavos: '90000',
      freteCentavos: '30000',
      totalFinalCentavos: '120000',
      diferencaOrcamentoCentavos: '20000',
    });
  });

  it('o desconto entra na diferença', async () => {
    const { solicitacao } = await novaSolicitacao('Obra diferença com desconto', REFERENCIA_REDONDA);
    const [f1, f2] = await Promise.all([novoFornecedor('Fornecedor com desconto'), novoFornecedor('Fornecedor desconto total')]);
    // 90000 + 30000 − 25000 = 95000; 95000 − 100000 = −5000
    const comDesconto = (
      (await cotar(solicitacao, f1.id, [{ preco: '9000' }], { freteCentavos: '30000', descontoCentavos: '25000' })).json() as SolicitacaoDetalhe
    ).cotacoes[0];
    expect(comDesconto).toMatchObject({ totalFinalCentavos: '95000', diferencaOrcamentoCentavos: '-5000' });
    // Desconto que zera exatamente a diferença: 100000 + 5000 − 5000 = 100000
    const empate = (
      (await cotar(solicitacao, f2.id, [{ preco: '10000' }], { freteCentavos: '5000', descontoCentavos: '5000' })).json() as SolicitacaoDetalhe
    ).cotacoes[1];
    expect(empate).toMatchObject({ totalFinalCentavos: '100000', diferencaOrcamentoCentavos: '0' });
  });
});

describe('seleção da cotação', () => {
  async function comDuasCotacoes(nome: string) {
    const { solicitacao } = await novaSolicitacao(nome);
    const [f1, f2] = await Promise.all([novoFornecedor(`${nome} A`), novoFornecedor(`${nome} B`)]);
    await cotar(solicitacao, f1.id, [{ preco: '9555' }, { preco: '849' }], { freteCentavos: '15000', descontoCentavos: '5067' });
    const completo = (await cotar(solicitacao, f2.id, [{ preco: '9800' }, { preco: '820' }], { freteCentavos: '0' })).json() as SolicitacaoDetalhe;
    const [a, b] = completo.cotacoes;
    if (!a || !b) throw new Error('cotações não criadas');
    return { solicitacao: completo, a, b };
  }

  it('exige justificativa', async () => {
    const { a } = await comDuasCotacoes('Obra justificativa');
    for (const justificativa of ['', '   ', 'curta']) {
      expect((await selecionar(a.id, a.versao, justificativa)).statusCode, justificativa).toBe(400);
    }
  });

  it('seleciona preservando versão e valores, e encerra o processo', async () => {
    const { solicitacao, a, b } = await comDuasCotacoes('Obra seleção');
    const antes = Date.now();
    const r = await selecionar(a.id, a.versao, 'Menor total final e melhor prazo de pagamento.');
    expect(r.statusCode, r.body).toBe(200);
    const depois = r.json() as SolicitacaoDetalhe;

    expect(depois.status).toBe('COTACAO_SELECIONADA');
    const [selecionada, outra] = depois.cotacoes;
    // Versão e valores da proposta escolhida são exatamente os de antes da seleção.
    expect(selecionada).toMatchObject({
      ...a,
      status: 'SELECIONADA',
      justificativaSelecao: 'Menor total final e melhor prazo de pagamento.',
      selecionadoPorNome: 'Ana',
      selecionadoEm: expect.any(String) as string,
    });
    expect(selecionada?.versao).toBe(a.versao);
    expect(selecionada?.totalFinalCentavos).toBe('208000');
    expect(Date.parse(selecionada?.selecionadoEm ?? '')).toBeGreaterThanOrEqual(antes - 5000);
    expect(outra).toMatchObject({ ...b, status: 'NAO_SELECIONADA' });
    expect(depois.eventos.at(-1)).toMatchObject({ tipo: 'COTACAO_SELECIONADA', usuarioNome: 'Ana' });
    expect(depois.eventos.at(-1)?.descricao).toContain('R$ 2.080,00');

    // Os totais escolhidos ficam gravados e conferem com os itens.
    const { rows } = await comoApp(idAna, empresaAna, () =>
      appDb.query<{ materiais: string; final: string; itens: string }>(
        `select c.total_materiais_selecionado_centavos::text as materiais, c.total_final_selecionado_centavos::text as final,
                (select sum(i.total_centavos)::text from cotacao_item i where i.cotacao_id = c.id) as itens
         from cotacao c where c.id = $1`,
        [a.id],
      ),
    );
    expect(rows[0]).toEqual({ materiais: '198067', final: '208000', itens: '198067' });

    // Nenhuma alteração depois da seleção, por nenhuma rota.
    const url = `${base()}/solicitacoes/${solicitacao.id}`;
    const itensIguais = depois.itens.map((i) => ({ orcamentoItemId: i.orcamentoItemId, quantidade: i.quantidade }));
    const tentativas = [
      await pedir(app, 'PUT', `${base()}/cotacoes/${a.id}`, { cookie: ana.cookie, payload: { versao: a.versao, ...corpoCotacao(depois, [{ preco: '1' }, { preco: '1' }]) } }),
      await pedir(app, 'PUT', `${base()}/cotacoes/${b.id}`, { cookie: ana.cookie, payload: { versao: b.versao, ...corpoCotacao(depois, [{ preco: '1' }, { preco: '1' }]) } }),
      await selecionar(b.id, b.versao),
      await selecionar(a.id, a.versao),
      await pedir(app, 'PUT', url, { cookie: ana.cookie, payload: { versao: depois.versao, titulo: 'Outro título', itens: itensIguais } }),
      await pedir(app, 'POST', `${url}/cancelar`, { cookie: ana.cookie, payload: { versao: depois.versao, motivo: 'Mudei de ideia' } }),
      await cotar(depois, (await novoFornecedor('Fornecedor atrasado')).id, [{ preco: '1' }, { preco: '1' }]),
    ];
    for (const t of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([409, 'SOLICITACAO_ENCERRADA']);
    expect(await ler(solicitacao.id)).toEqual(depois);
  });

  it('depois da seleção o banco recusa qualquer alteração, mesmo com acesso direto de ADMIN', async () => {
    const { solicitacao, a, b } = await comDuasCotacoes('Obra imutável no banco');
    expect((await selecionar(a.id, a.versao)).statusCode).toBe(200);
    const depois = await ler(solicitacao.id);

    const tentativas: [string, unknown[]][] = [
      [`update cotacao set frete_centavos = 0 where id = $1`, [a.id]],
      [`update cotacao set justificativa_selecao = 'Outra justificativa qualquer' where id = $1`, [a.id]],
      [`update cotacao set status = 'ABERTA' where id = $1`, [b.id]],
      [`update cotacao_item set preco_unitario_centavos = 1, total_centavos = 10 where cotacao_id = $1`, [a.id]],
      [`delete from cotacao_item where cotacao_id = $1`, [a.id]],
      [`update solicitacao_item set quantidade = 1 where solicitacao_id = $1`, [solicitacao.id]],
      [`delete from solicitacao_item where solicitacao_id = $1`, [solicitacao.id]],
      [`update solicitacao_compra set status = 'ABERTA' where id = $1`, [solicitacao.id]],
      [`update solicitacao_compra set titulo = 'Alterado' where id = $1`, [solicitacao.id]],
    ];
    for (const [comando, parametros] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(/encerrada e imutavel/);
      });
    }
    // Registros do processo não são apagados, e o histórico só recebe inclusões.
    const semPrivilegio = [
      `delete from cotacao where id = '${a.id}'`,
      `delete from solicitacao_compra where id = '${solicitacao.id}'`,
      `delete from parceiro where id = '${a.fornecedorId}'`,
      `delete from solicitacao_evento where solicitacao_id = '${solicitacao.id}'`,
      `update solicitacao_evento set descricao = 'x' where solicitacao_id = '${solicitacao.id}'`,
    ];
    for (const comando of semPrivilegio) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando), comando).rejects.toThrow(/permission denied/);
      });
    }
    expect(await ler(solicitacao.id)).toEqual(depois);
  });

  it('a seleção usa a versão informada: com versão antiga é recusada e nada muda', async () => {
    const { solicitacao, a } = await comDuasCotacoes('Obra seleção versão antiga');
    const alterada = await pedir(app, 'PUT', `${base()}/cotacoes/${a.id}`, {
      cookie: ana.cookie,
      payload: { versao: a.versao, ...corpoCotacao(solicitacao, [{ preco: '99999' }, { preco: '999' }]) },
    });
    expect(alterada.statusCode).toBe(200);

    const r = await selecionar(a.id, a.versao);
    expect([r.statusCode, erroDe(r)]).toEqual([409, 'VERSAO_DESATUALIZADA']);
    const depois = await ler(solicitacao.id);
    expect(depois.status).toBe('ABERTA');
    expect(depois.cotacoes.map((c) => c.status)).toEqual(['ABERTA', 'ABERTA']);
  });
});

describe('concorrência em compras', () => {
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

  async function duas(nome: string) {
    const { solicitacao } = await novaSolicitacao(nome);
    const [f1, f2] = await Promise.all([novoFornecedor(`${nome} A`), novoFornecedor(`${nome} B`)]);
    await cotar(solicitacao, f1.id, [{ preco: '9000' }, { preco: '800' }]);
    const sol = (await cotar(solicitacao, f2.id, [{ preco: '9100' }, { preco: '810' }])).json() as SolicitacaoDetalhe;
    const [a, b] = sol.cotacoes;
    if (!a || !b) throw new Error('cotações não criadas');
    return { sol, a, b };
  }

  it('duas seleções simultâneas de propostas diferentes: só uma vence', async () => {
    const { sol, a, b } = await duas('Obra seleção concorrente');
    const respostas = await Promise.all([selecionar(a.id, a.versao), selecionar(b.id, b.versao)]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409]);

    const depois = await ler(sol.id);
    expect(depois.status).toBe('COTACAO_SELECIONADA');
    expect(depois.cotacoes.map((c) => c.status).sort()).toEqual(['NAO_SELECIONADA', 'SELECIONADA']);
    expect(depois.eventos.filter((e) => e.tipo === 'COTACAO_SELECIONADA')).toHaveLength(1);
  });

  it('duas edições simultâneas da mesma cotação com a mesma versão: só uma grava', async () => {
    const { sol, a } = await duas('Obra edição concorrente de cotação');
    const editar = (preco: string) =>
      pedir(app, 'PUT', `${base()}/cotacoes/${a.id}`, {
        cookie: ana.cookie,
        payload: { versao: a.versao, ...corpoCotacao(sol, [{ preco }, { preco: '800' }]) },
      });
    const respostas = await Promise.all([editar('7000'), editar('8000')]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(erroDe(respostas.find((r) => r.statusCode === 409) ?? respostas[0]!)).toBe('VERSAO_DESATUALIZADA');
    expect((await ler(sol.id)).cotacoes[0]?.versao).toBe(a.versao + 1);
  });

  it('edição em andamento e seleção com a mesma versão: a seleção antiga é recusada', async () => {
    const { sol, a } = await duas('Obra editar e selecionar');
    expect(await emEspera()).toBe(0);
    const auxiliar = new pg.Client({ connectionString: config.urlMigrador() });
    await auxiliar.connect();
    try {
      await auxiliar.query('BEGIN');
      await auxiliar.query('select 1 from solicitacao_compra where id = $1 for update', [sol.id]);

      // Ordem conhecida na fila da trava: primeiro a edição, depois a seleção.
      const edicao = pedir(app, 'PUT', `${base()}/cotacoes/${a.id}`, {
        cookie: ana.cookie,
        payload: { versao: a.versao, ...corpoCotacao(sol, [{ preco: '99999' }, { preco: '999' }]) },
      });
      await aguardarEmEspera(1);
      const selecao = selecionar(a.id, a.versao);
      await aguardarEmEspera(2);
      await auxiliar.query('COMMIT');

      const [respostaEdicao, respostaSelecao] = await Promise.all([edicao, selecao]);
      expect(respostaEdicao.statusCode, respostaEdicao.body).toBe(200);
      // A seleção foi pedida para a versão anterior, com outros valores.
      expect([respostaSelecao.statusCode, erroDe(respostaSelecao)]).toEqual([409, 'VERSAO_DESATUALIZADA']);
    } finally {
      await auxiliar.query('ROLLBACK').catch(() => undefined);
      await auxiliar.end();
    }
    const depois = await ler(sol.id);
    expect(depois.status).toBe('ABERTA');
    expect(depois.cotacoes.map((c) => c.status)).toEqual(['ABERTA', 'ABERTA']);
    expect(depois.cotacoes[0]?.versao).toBe(a.versao + 1);
  });

  it('seleção em andamento e edição: a edição é recusada e os valores escolhidos ficam intactos', async () => {
    const { sol, a } = await duas('Obra selecionar e editar');
    expect(await emEspera()).toBe(0);
    const auxiliar = new pg.Client({ connectionString: config.urlMigrador() });
    await auxiliar.connect();
    try {
      await auxiliar.query('BEGIN');
      await auxiliar.query('select 1 from solicitacao_compra where id = $1 for update', [sol.id]);

      const selecao = selecionar(a.id, a.versao);
      await aguardarEmEspera(1);
      const edicao = pedir(app, 'PUT', `${base()}/cotacoes/${a.id}`, {
        cookie: ana.cookie,
        payload: { versao: a.versao, ...corpoCotacao(sol, [{ preco: '99999' }, { preco: '999' }]) },
      });
      await aguardarEmEspera(2);
      await auxiliar.query('COMMIT');

      const [respostaSelecao, respostaEdicao] = await Promise.all([selecao, edicao]);
      expect(respostaSelecao.statusCode, respostaSelecao.body).toBe(200);
      expect([respostaEdicao.statusCode, erroDe(respostaEdicao)]).toEqual([409, 'SOLICITACAO_ENCERRADA']);
    } finally {
      await auxiliar.query('ROLLBACK').catch(() => undefined);
      await auxiliar.end();
    }
    const escolhida = (await ler(sol.id)).cotacoes[0];
    expect(escolhida).toMatchObject({ status: 'SELECIONADA', versao: a.versao, totalFinalCentavos: a.totalFinalCentavos });
    expect(escolhida?.itens).toEqual(a.itens);
  });
});

describe('permissões e isolamento em compras', () => {
  it('MEMBRO consulta tudo e não altera nada', async () => {
    const { obraId, orcamento, solicitacao } = await novaSolicitacao('Obra permissões de compras');
    const fornecedor = await novoFornecedor('Fornecedor das permissões');
    const sol = (await cotar(solicitacao, fornecedor.id, [{ preco: '9000' }, { preco: '800' }])).json() as SolicitacaoDetalhe;
    const cot = sol.cotacoes[0];

    const lista = await pedir(app, 'GET', `${base()}/solicitacoes`, { cookie: marcos.cookie });
    expect(lista.statusCode).toBe(200);
    expect((lista.json() as SolicitacoesDaEmpresa).papel).toBe('MEMBRO');
    const detalhe = await ler(sol.id, marcos.cookie);
    expect(detalhe).toEqual({ ...sol, papel: 'MEMBRO' });

    const itens = sol.itens.map((i) => ({ orcamentoItemId: i.orcamentoItemId, quantidade: i.quantidade }));
    const tentativas = [
      await pedir(app, 'POST', `${base()}/obras/${obraId}/solicitacoes`, { cookie: marcos.cookie, payload: { orcamentoId: orcamento.id, titulo: 'T', itens } }),
      await pedir(app, 'PUT', `${base()}/solicitacoes/${sol.id}`, { cookie: marcos.cookie, payload: { versao: sol.versao, titulo: 'T', itens } }),
      await pedir(app, 'POST', `${base()}/solicitacoes/${sol.id}/cancelar`, { cookie: marcos.cookie, payload: { versao: sol.versao, motivo: 'Sem permissão' } }),
      await pedir(app, 'POST', `${base()}/solicitacoes/${sol.id}/cotacoes`, { cookie: marcos.cookie, payload: { fornecedorId: fornecedor.id, itens: [] } }),
      await pedir(app, 'PUT', `${base()}/cotacoes/${cot?.id}`, { cookie: marcos.cookie, payload: { versao: cot?.versao, ...corpoCotacao(sol, [{ preco: '1' }, { preco: '1' }]) } }),
      await selecionar(cot?.id ?? '', cot?.versao ?? 0, 'Justificativa do membro sem permissão.', marcos.cookie),
    ];
    for (const r of tentativas) expect([r.statusCode, erroDe(r)], r.body).toEqual([403, 'SEM_PERMISSAO']);
    expect(await ler(sol.id)).toEqual(sol);

    // O banco repete a regra: MEMBRO lê, mas não escreve.
    await comoApp(idMarcos, empresaAna, async () => {
      expect((await appDb.query('select 1 from cotacao where id = $1', [cot?.id])).rowCount).toBe(1);
      expect((await appDb.query(`update cotacao set frete_centavos = 1 where id = $1`, [cot?.id])).rowCount).toBe(0);
      expect((await appDb.query(`update solicitacao_compra set titulo = 'x' where id = $1`, [sol.id])).rowCount).toBe(0);
      expect((await appDb.query(`update parceiro set nome = 'xx' where id = $1`, [fornecedor.id])).rowCount).toBe(0);
    });
    await comoApp(idMarcos, empresaAna, async () => {
      await expect(
        appDb.query(`insert into parceiro (empresa_id, nome, criado_por, atualizado_por) values ($1, 'Do membro', $2, $2)`, [empresaAna, idMarcos]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('outra empresa não lê nem altera solicitações e cotações, por nenhuma rota', async () => {
    const { obraId, orcamento, solicitacao } = await novaSolicitacao('Obra sigilosa de compras');
    const fornecedor = await novoFornecedor('Fornecedor sigiloso');
    const sol = (await cotar(solicitacao, fornecedor.id, [{ preco: '9000' }, { preco: '800' }])).json() as SolicitacaoDetalhe;
    const cot = sol.cotacoes[0];
    const fornecedorBruno = await novoFornecedor('Fornecedor do Bruno 2', bruno.cookie, empresaBruno);
    const itens = sol.itens.map((i) => ({ orcamentoItemId: i.orcamentoItemId, quantidade: i.quantidade }));
    const corpo = corpoCotacao(sol, [{ preco: '1' }, { preco: '1' }]);

    const tentativas = [];
    for (const empresa of [empresaAna, empresaBruno]) {
      tentativas.push(
        await pedir(app, 'GET', `${base(empresa)}/solicitacoes/${sol.id}`, { cookie: bruno.cookie }),
        await pedir(app, 'POST', `${base(empresa)}/obras/${obraId}/solicitacoes`, { cookie: bruno.cookie, payload: { orcamentoId: orcamento.id, titulo: 'T', itens } }),
        await pedir(app, 'PUT', `${base(empresa)}/solicitacoes/${sol.id}`, { cookie: bruno.cookie, payload: { versao: sol.versao, titulo: 'T', itens } }),
        await pedir(app, 'POST', `${base(empresa)}/solicitacoes/${sol.id}/cancelar`, { cookie: bruno.cookie, payload: { versao: sol.versao, motivo: 'Invasão' } }),
        await pedir(app, 'POST', `${base(empresa)}/solicitacoes/${sol.id}/cotacoes`, { cookie: bruno.cookie, payload: { fornecedorId: fornecedorBruno.id, ...corpo } }),
        await pedir(app, 'PUT', `${base(empresa)}/cotacoes/${cot?.id}`, { cookie: bruno.cookie, payload: { versao: cot?.versao, ...corpo } }),
        await pedir(app, 'POST', `${base(empresa)}/cotacoes/${cot?.id}/selecionar`, { cookie: bruno.cookie, payload: { versao: cot?.versao, justificativa: 'Tentativa de outra empresa.' } }),
      );
    }
    tentativas.push(await pedir(app, 'GET', `${base(empresaAna)}/solicitacoes`, { cookie: bruno.cookie }));
    for (const [i, r] of tentativas.entries()) {
      expect(r.statusCode, `tentativa ${i}: ${r.body}`).toBe(404);
      expect(r.body).not.toContain('Concreto');
    }
    const doBruno = (await pedir(app, 'GET', `${base(empresaBruno)}/solicitacoes`, { cookie: bruno.cookie })).json() as SolicitacoesDaEmpresa;
    expect(doBruno.solicitacoes).toEqual([]);
    expect(await ler(sol.id)).toEqual(sol);
  });

  it('o banco isola as tabelas de compras e recusa vínculos cruzados', async () => {
    const { solicitacao } = await novaSolicitacao('Obra vínculos de compras');
    const outra = (await novaSolicitacao('Obra vínculos de compras 2')).solicitacao;
    const fornecedor = await novoFornecedor('Fornecedor dos vínculos');
    const sol = (await cotar(solicitacao, fornecedor.id, [{ preco: '9000' }, { preco: '800' }])).json() as SolicitacaoDetalhe;
    const cot = sol.cotacoes[0];
    const fornecedorBruno = await novoFornecedor('Fornecedor do Bruno 3', bruno.cookie, empresaBruno);
    const doBruno = await obraComOrcamento('Obra do Bruno para vínculos', bruno.cookie, empresaBruno);

    // Contexto forjado: nada visível.
    await comoApp(idBruno, empresaAna, async () => {
      for (const tabela of ['parceiro', 'solicitacao_compra', 'solicitacao_item', 'cotacao', 'cotacao_item', 'solicitacao_evento']) {
        expect((await appDb.query(`select 1 from ${tabela}`)).rowCount, tabela).toBe(0);
      }
    });

    const comoAna: [string, unknown[], RegExp][] = [
      // Cotação com fornecedor de outra empresa.
      [`insert into cotacao (empresa_id, solicitacao_id, fornecedor_id, criado_por, atualizado_por) values ($1, $2, $3, $4, $4)`,
        [empresaAna, outra.id, fornecedorBruno.id, idAna], /cotacao_fornecedor_fk/],
      // Item de cotação apontando para item de outra solicitação.
      [`insert into cotacao_item (empresa_id, solicitacao_id, cotacao_id, solicitacao_item_id, quantidade, preco_unitario_centavos, total_centavos) values ($1, $2, $3, $4, 1, 100, 100)`,
        [empresaAna, sol.id, cot?.id, outra.itens[0]?.id], /cotacao_item_solicitacao_item_fk/],
      // Item de cotação pendurado em cotação de outra solicitação.
      [`insert into cotacao_item (empresa_id, solicitacao_id, cotacao_id, solicitacao_item_id, quantidade, preco_unitario_centavos, total_centavos) values ($1, $2, $3, $4, 1, 100, 100)`,
        [empresaAna, outra.id, cot?.id, outra.itens[0]?.id], /cotacao_item_cotacao_fk/],
      // Solicitação com orçamento de outra obra.
      [`insert into solicitacao_compra (empresa_id, obra_id, orcamento_id, numero, titulo, criado_por, atualizado_por) values ($1, $2, $3, 9001, 'Cruzada', $4, $4)`,
        [empresaAna, outra.obraId, sol.orcamento.id, idAna], /solicitacao_orcamento_fk/],
      // Item de solicitação apontando para item de outro orçamento.
      [`insert into solicitacao_item (empresa_id, solicitacao_id, orcamento_id, orcamento_item_id, ordem, etapa_nome, descricao, unidade, quantidade, preco_referencia_centavos) values ($1, $2, $3, $4, 9, 'E', 'D', 'un', 1, 1)`,
        [empresaAna, sol.id, sol.orcamento.id, outra.itens[0]?.orcamentoItemId], /solicitacao_item_orcamento_item_fk/],
      // Total que não confere com quantidade x preço.
      [`update cotacao_item set total_centavos = total_centavos + 1 where cotacao_id = $1`, [cot?.id], /cotacao_item_total_exato/],
    ];
    for (const [comando, parametros, erro] of comoAna) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }

    const comoBruno: [string, unknown[], RegExp][] = [
      // Solicitação da empresa do Bruno apontando para obra e orçamento da Ana.
      [`insert into solicitacao_compra (empresa_id, obra_id, orcamento_id, numero, titulo, criado_por, atualizado_por) values ($1, $2, $3, 9002, 'Cruzada', $4, $4)`,
        [empresaBruno, sol.obraId, sol.orcamento.id, idBruno], /solicitacao_orcamento_fk/],
      // Cotação da empresa do Bruno dentro de solicitação da Ana.
      [`insert into cotacao (empresa_id, solicitacao_id, fornecedor_id, criado_por, atualizado_por) values ($1, $2, $3, $4, $4)`,
        [empresaBruno, sol.id, fornecedorBruno.id, idBruno], /cotacao_solicitacao_fk|encerrada/],
      // Linha gravada com a empresa da Ana a partir do contexto do Bruno.
      [`insert into parceiro (empresa_id, nome, criado_por, atualizado_por) values ($1, 'Intruso', $2, $2)`, [empresaAna, idBruno], /row-level security/],
    ];
    for (const [comando, parametros, erro] of comoBruno) {
      await comoApp(idBruno, empresaBruno, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }
    // Solicitação a partir de orçamento em rascunho é recusada pelo próprio banco.
    const rascunho = (
      await pedir(app, 'POST', `${base(empresaBruno)}/obras/${doBruno.obraId}/orcamentos`, { cookie: bruno.cookie, payload: {} })
    ).json() as OrcamentoDetalhe;
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        appDb.query(
          `insert into solicitacao_compra (empresa_id, obra_id, orcamento_id, numero, titulo, criado_por, atualizado_por) values ($1, $2, $3, 9003, 'De rascunho', $4, $4)`,
          [empresaBruno, doBruno.obraId, rascunho.id, idBruno],
        ),
      ).rejects.toThrow(/exige revisao aprovada/);
    });
  });
});
