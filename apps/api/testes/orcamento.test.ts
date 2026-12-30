import {
  totalDoItem,
  type ErroResposta,
  type Me,
  type Obra,
  type OrcamentoDetalhe,
  type OrcamentosDaObra,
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

const idDe = async (sessao: Sessao) =>
  ((await pedir(app, 'GET', '/api/me', { cookie: sessao.cookie })).json() as Me).usuario.id;

async function novaObra(nome: string, cookie = ana.cookie, empresa = empresaAna): Promise<string> {
  const resposta = await pedir(app, 'POST', `/api/empresas/${empresa}/obras`, {
    cookie,
    payload: { nome, tipo: 'EXECUCAO_CLIENTE' },
  });
  expect(resposta.statusCode).toBe(201);
  return (resposta.json() as Obra).id;
}

const urlOrcamentos = (obraId: string, empresa = empresaAna) => `/api/empresas/${empresa}/obras/${obraId}/orcamentos`;
const urlOrcamento = (id: string, empresa = empresaAna) => `/api/empresas/${empresa}/orcamentos/${id}`;

async function novoRascunho(obraId: string, payload?: unknown): Promise<OrcamentoDetalhe> {
  const resposta = await pedir(app, 'POST', urlOrcamentos(obraId), { cookie: ana.cookie, payload: payload ?? {} });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return resposta.json() as OrcamentoDetalhe;
}

const ETAPAS = [
  {
    nome: 'Fundação',
    itens: [
      { descricao: 'Concreto usinado', unidade: 'm³', quantidade: '1.5', precoUnitarioCentavos: '10001' },
      { descricao: 'Aço CA-50', unidade: 'kg', quantidade: '120.75', precoUnitarioCentavos: '899' },
    ],
  },
  {
    nome: 'Estrutura',
    itens: [{ descricao: 'Forma de madeira', unidade: 'm²', quantidade: '33.3333', precoUnitarioCentavos: '4567' }],
  },
];
// 1,5 x 100,01 = 150,015 -> 15002 | 120,75 x 8,99 = 1085,5425 -> 108554 | 33,3333 x 45,67 = 1522,331811 -> 152233
const TOTAIS_ESPERADOS = { itens: ['15002', '108554', '152233'], etapas: ['123556', '152233'], total: '275789' };

async function salvar(orc: OrcamentoDetalhe, etapas: unknown = ETAPAS, cookie = ana.cookie) {
  return pedir(app, 'PUT', urlOrcamento(orc.id), { cookie, payload: { versao: orc.versao, etapas } });
}

async function aprovar(orc: { id: string; versao: number }, cookie = ana.cookie) {
  return pedir(app, 'POST', `${urlOrcamento(orc.id)}/aprovar`, { cookie, payload: { versao: orc.versao } });
}

/** Cria, preenche e aprova a primeira revisão de uma obra nova. */
async function obraComOrcamentoAprovado(nome: string) {
  const obraId = await novaObra(nome);
  const salvo = (await salvar(await novoRascunho(obraId))).json() as OrcamentoDetalhe;
  const aprovado = (await aprovar(salvo)).json() as OrcamentoDetalhe;
  expect(aprovado.status).toBe('APROVADO');
  return { obraId, aprovado };
}

/** Executa consultas como gestao_app, com o contexto informado, e desfaz tudo ao final. */
async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [
      usuarioId,
      empresaId,
    ]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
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
  await appDb.connect();
});

afterAll(async () => {
  await appDb.end();
  await app.close();
  await pool.end();
});

describe('cálculo exato', () => {
  it('caso de aceitação: 1,5 x R$ 100,01 = R$ 150,02', () => {
    expect(totalDoItem('1.5', '10001')).toBe(15002n);
  });

  it('arredonda ao centavo com HALF_UP, sem ponto flutuante', () => {
    expect(totalDoItem('0.0001', '5000')).toBe(1n); // 0,5 centavo sobe
    expect(totalDoItem('0.0001', '4999')).toBe(0n); // 0,4999 centavo desce
    expect(totalDoItem('2.5', '1')).toBe(3n); // 2,5 centavos sobe
    expect(totalDoItem('0.5', '1')).toBe(1n);
    expect(totalDoItem('0.4999', '1')).toBe(0n);
    expect(totalDoItem('3', '3333')).toBe(9999n);
    expect(totalDoItem('0.1', '30')).toBe(3n); // 0,1 x 0,30 em ponto flutuante daria 0,030000000000000002
    expect(totalDoItem('1.1', '110')).toBe(121n);
    // Valor grande: seria impreciso em número de ponto flutuante.
    expect(totalDoItem('9999999999.9999', '9999999999999')).toBe(99999999999989000000000n);
  });
});

describe('rascunho, totais e validação', () => {
  it('cria o primeiro orçamento como rascunho vazio, revisão 1', async () => {
    const obraId = await novaObra('Obra orçamento inicial');
    const orc = await novoRascunho(obraId);
    expect(orc).toMatchObject({
      obraId,
      revisao: 1,
      status: 'RASCUNHO',
      vigente: false,
      totalCentavos: '0',
      baseadoEmRevisao: null,
      aprovadoPorNome: null,
      aprovadoEm: null,
      etapas: [],
      versao: 1,
    });
  });

  it('salva o rascunho com etapas ordenadas, totais por item, subtotais e total', async () => {
    const obraId = await novaObra('Obra com totais');
    const resposta = await salvar(await novoRascunho(obraId));
    expect(resposta.statusCode, resposta.body).toBe(200);
    const orc = resposta.json() as OrcamentoDetalhe;

    expect(orc.versao).toBe(2);
    expect(orc.etapas.map((e) => [e.ordem, e.nome])).toEqual([
      [1, 'Fundação'],
      [2, 'Estrutura'],
    ]);
    expect(orc.etapas[0]?.itens.map((i) => i.ordem)).toEqual([1, 2]);
    expect(orc.etapas.flatMap((e) => e.itens.map((i) => i.totalCentavos))).toEqual(TOTAIS_ESPERADOS.itens);
    expect(orc.etapas.map((e) => e.subtotalCentavos)).toEqual(TOTAIS_ESPERADOS.etapas);
    expect(orc.totalCentavos).toBe(TOTAIS_ESPERADOS.total);

    // Valores monetários e quantidades trafegam como texto.
    const item = orc.etapas[0]?.itens[0];
    expect(item).toMatchObject({ quantidade: '1.5', precoUnitarioCentavos: '10001', totalCentavos: '15002' });
    expect(typeof item?.totalCentavos).toBe('string');
    expect(typeof orc.totalCentavos).toBe('string');
    expect(resposta.body).toContain('"totalCentavos":"15002"');

    // O total do orçamento é a soma dos totais dos itens, conferida no próprio banco.
    const { rows } = await comoApp(idAna, empresaAna, () =>
      appDb.query<{ soma: string; recalculado: string }>(
        `select sum(total_centavos)::text as soma,
                sum(round(quantidade * preco_unitario_centavos))::text as recalculado
         from orcamento_item where orcamento_id = $1`,
        [orc.id],
      ),
    );
    expect(rows[0]).toEqual({ soma: TOTAIS_ESPERADOS.total, recalculado: TOTAIS_ESPERADOS.total });

    const lista = (await pedir(app, 'GET', urlOrcamentos(obraId), { cookie: ana.cookie })).json() as OrcamentosDaObra;
    expect(lista.revisoes).toHaveLength(1);
    expect(lista.revisoes[0]?.totalCentavos).toBe(TOTAIS_ESPERADOS.total);
  });

  it('salvar de novo substitui o conteúdo e reordena as etapas', async () => {
    const obraId = await novaObra('Obra reordenada');
    const primeiro = (await salvar(await novoRascunho(obraId))).json() as OrcamentoDetalhe;
    const invertido = [...ETAPAS].reverse();
    const segundo = (await salvar(primeiro, invertido)).json() as OrcamentoDetalhe;
    expect(segundo.etapas.map((e) => e.nome)).toEqual(['Estrutura', 'Fundação']);
    expect(segundo.totalCentavos).toBe(TOTAIS_ESPERADOS.total);
    expect(segundo.versao).toBe(3);
  });

  it('ignora totais enviados pelo cliente', async () => {
    const obraId = await novaObra('Obra com total forjado');
    const forjado = [
      {
        nome: 'Etapa',
        subtotalCentavos: '1',
        itens: [{ descricao: 'Item', unidade: 'un', quantidade: '2', precoUnitarioCentavos: '1000', totalCentavos: '1' }],
      },
    ];
    const orc = (await salvar(await novoRascunho(obraId), forjado)).json() as OrcamentoDetalhe;
    expect(orc.totalCentavos).toBe('2000');
  });

  it.each([
    ['quantidade com cinco casas', { quantidade: '1.00001' }],
    ['quantidade com vírgula', { quantidade: '1,5' }],
    ['quantidade zero', { quantidade: '0' }],
    ['quantidade negativa', { quantidade: '-1' }],
    ['quantidade como número', { quantidade: 1.5 }],
    ['preço com casas decimais', { precoUnitarioCentavos: '100.01' }],
    ['preço negativo', { precoUnitarioCentavos: '-100' }],
    ['preço como número', { precoUnitarioCentavos: 10001 }],
    ['descrição vazia', { descricao: '  ' }],
    ['unidade vazia', { unidade: '' }],
  ])('recusa %s', async (_nome, campo) => {
    const obraId = await novaObra(`Obra inválida ${_nome}`);
    const rascunho = await novoRascunho(obraId);
    const item = { descricao: 'Item', unidade: 'un', quantidade: '1', precoUnitarioCentavos: '100', ...campo };
    const resposta = await salvar(rascunho, [{ nome: 'Etapa', itens: [item] }]);
    expect(resposta.statusCode, resposta.body).toBe(400);
    expect((resposta.json() as ErroResposta).codigo).toBe('DADOS_INVALIDOS');

    const intacto = (await pedir(app, 'GET', urlOrcamento(rascunho.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(intacto).toMatchObject({ versao: 1, etapas: [] });
  });

  it('o banco recusa item cujo total não confere com quantidade x preço', async () => {
    const obraId = await novaObra('Obra com total errado no banco');
    const orc = (await salvar(await novoRascunho(obraId))).json() as OrcamentoDetalhe;
    const etapaId = orc.etapas[0]?.id;
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into orcamento_item (empresa_id, orcamento_id, etapa_id, ordem, descricao, unidade, quantidade, preco_unitario_centavos, total_centavos)
           values ($1, $2, $3, 99, 'Item', 'un', 1.5, 10001, 15001)`,
          [empresaAna, orc.id, etapaId],
        ),
      ).rejects.toThrow(/orcamento_item_total_exato/);
    });
  });
});

describe('aprovação, revisões e histórico', () => {
  it('não aprova orçamento sem itens', async () => {
    const obraId = await novaObra('Obra vazia');
    const resposta = await aprovar(await novoRascunho(obraId));
    expect(resposta.statusCode).toBe(409);
    expect((resposta.json() as ErroResposta).codigo).toBe('ORCAMENTO_VAZIO');
  });

  it('aprova registrando responsável e data, e a revisão passa a vigente', async () => {
    const antes = Date.now();
    const { obraId, aprovado } = await obraComOrcamentoAprovado('Obra aprovada');
    expect(aprovado).toMatchObject({ status: 'APROVADO', vigente: true, aprovadoPorNome: 'Ana', substituidoEm: null });
    expect(Date.parse(aprovado.aprovadoEm ?? '')).toBeGreaterThanOrEqual(antes - 5000);
    expect(aprovado.totalCentavos).toBe(TOTAIS_ESPERADOS.total);

    const lista = (await pedir(app, 'GET', urlOrcamentos(obraId), { cookie: ana.cookie })).json() as OrcamentosDaObra;
    expect(lista.revisoes.map((r) => [r.revisao, r.status, r.vigente])).toEqual([[1, 'APROVADO', true]]);
  });

  it('a revisão aprovada é imutável pela API', async () => {
    const { aprovado } = await obraComOrcamentoAprovado('Obra imutável pela API');

    const editar = await salvar(aprovado, [{ nome: 'Alterada', itens: [] }]);
    expect(editar.statusCode).toBe(409);
    expect((editar.json() as ErroResposta).codigo).toBe('ORCAMENTO_NAO_EDITAVEL');

    const reaprovar = await aprovar(aprovado);
    expect(reaprovar.statusCode).toBe(409);

    const depois = (await pedir(app, 'GET', urlOrcamento(aprovado.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(depois).toEqual(aprovado);
  });

  it('a revisão aprovada é imutável no banco, mesmo para um ADMIN com acesso direto', async () => {
    const { aprovado } = await obraComOrcamentoAprovado('Obra imutável no banco');
    const etapaId = aprovado.etapas[0]?.id;
    const itemId = aprovado.etapas[0]?.itens[0]?.id;

    const tentativas: [string, unknown[]][] = [
      [`update orcamento_item set preco_unitario_centavos = 1, total_centavos = 2 where id = $1`, [itemId]],
      [`update orcamento_item set descricao = 'Alterado' where id = $1`, [itemId]],
      [`delete from orcamento_item where id = $1`, [itemId]],
      [`update orcamento_etapa set nome = 'Alterada' where id = $1`, [etapaId]],
      [`delete from orcamento_etapa where id = $1`, [etapaId]],
      [
        `insert into orcamento_item (empresa_id, orcamento_id, etapa_id, ordem, descricao, unidade, quantidade, preco_unitario_centavos, total_centavos)
         values ($2, $3, $1, 50, 'Novo', 'un', 1, 100, 100)`,
        [etapaId, empresaAna, aprovado.id],
      ],
      [`insert into orcamento_etapa (empresa_id, orcamento_id, ordem, nome) values ($1, $2, 50, 'Nova')`, [empresaAna, aprovado.id]],
      [`update orcamento set status = 'RASCUNHO', aprovado_por = null, aprovado_em = null where id = $1`, [aprovado.id]],
      [`update orcamento set aprovado_em = now() where id = $1`, [aprovado.id]],
      [`update orcamento set revisao = 9 where id = $1`, [aprovado.id]],
    ];
    for (const [comando, parametros] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(/imutavel|nao podem ser alterados/);
      });
    }
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`delete from orcamento where id = $1`, [aprovado.id])).rejects.toThrow(/permission denied/);
    });

    const depois = (await pedir(app, 'GET', urlOrcamento(aprovado.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(depois).toEqual(aprovado);
  });

  it('nova revisão copia a vigente, não a substitui, e a aprovação troca a vigente preservando a anterior', async () => {
    const { obraId, aprovado: rev1 } = await obraComOrcamentoAprovado('Obra com revisões');

    // Novo rascunho baseado na vigente.
    const rev2 = await novoRascunho(obraId);
    expect(rev2).toMatchObject({ revisao: 2, status: 'RASCUNHO', baseadoEmRevisao: 1, totalCentavos: rev1.totalCentavos });
    expect(rev2.id).not.toBe(rev1.id);
    const semIds = (o: OrcamentoDetalhe) =>
      o.etapas.map((e) => ({ ...e, id: null, itens: e.itens.map((i) => ({ ...i, id: null })) }));
    expect(semIds(rev2)).toEqual(semIds(rev1));

    // Só um rascunho por obra.
    const duplicado = await pedir(app, 'POST', urlOrcamentos(obraId), { cookie: ana.cookie, payload: {} });
    expect(duplicado.statusCode).toBe(409);
    expect((duplicado.json() as ErroResposta).codigo).toBe('RASCUNHO_EXISTENTE');

    // Enquanto o rascunho existe (e mesmo depois de editado), a revisão 1 segue vigente e intacta.
    const alteradas = [{ nome: 'Fundação revisada', itens: [{ descricao: 'Concreto', unidade: 'm³', quantidade: '2', precoUnitarioCentavos: '20000' }] }];
    const rev2Salva = (await salvar(rev2, alteradas)).json() as OrcamentoDetalhe;
    expect(rev2Salva.totalCentavos).toBe('40000');
    let lista = (await pedir(app, 'GET', urlOrcamentos(obraId), { cookie: ana.cookie })).json() as OrcamentosDaObra;
    expect(lista.revisoes.map((r) => [r.revisao, r.status, r.vigente, r.totalCentavos])).toEqual([
      [2, 'RASCUNHO', false, '40000'],
      [1, 'APROVADO', true, TOTAIS_ESPERADOS.total],
    ]);
    expect((await pedir(app, 'GET', urlOrcamento(rev1.id), { cookie: ana.cookie })).json()).toEqual(rev1);

    // Aprovar a revisão 2 substitui a vigente.
    const rev2Aprovada = (await aprovar(rev2Salva)).json() as OrcamentoDetalhe;
    expect(rev2Aprovada).toMatchObject({ revisao: 2, status: 'APROVADO', vigente: true, totalCentavos: '40000' });

    lista = (await pedir(app, 'GET', urlOrcamentos(obraId), { cookie: ana.cookie })).json() as OrcamentosDaObra;
    expect(lista.revisoes.map((r) => [r.revisao, r.status, r.vigente, r.totalCentavos])).toEqual([
      [2, 'APROVADO', true, '40000'],
      [1, 'SUBSTITUIDO', false, TOTAIS_ESPERADOS.total],
    ]);

    // A revisão 1 preserva etapas, itens, valores, responsável e data da aprovação.
    const rev1Depois = (await pedir(app, 'GET', urlOrcamento(rev1.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(rev1Depois.etapas).toEqual(rev1.etapas);
    expect(rev1Depois).toMatchObject({
      status: 'SUBSTITUIDO',
      vigente: false,
      totalCentavos: rev1.totalCentavos,
      aprovadoPorNome: rev1.aprovadoPorNome,
      aprovadoEm: rev1.aprovadoEm,
      versao: rev1.versao,
    });
    expect(rev1Depois.substituidoEm).not.toBeNull();

    // Uma revisão pode nascer de uma revisão antiga do histórico.
    const rev3 = await novoRascunho(obraId, { baseadoEmId: rev1.id });
    expect(rev3).toMatchObject({ revisao: 3, baseadoEmRevisao: 1, totalCentavos: TOTAIS_ESPERADOS.total });
  });
});

describe('concorrência', () => {
  it('duas aprovações simultâneas: só uma passa e sobra uma única vigente', async () => {
    const { obraId } = await obraComOrcamentoAprovado('Obra aprovação concorrente');
    const rev2 = await novoRascunho(obraId);

    const respostas = await Promise.all([aprovar(rev2), aprovar(rev2), aprovar(rev2)]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);

    const { rows } = await comoApp(idAna, empresaAna, () =>
      appDb.query<{ status: string; total: number }>(
        `select status, count(*)::int as total from orcamento where obra_id = $1 group by status order by status`,
        [obraId],
      ),
    );
    expect(rows).toEqual([
      { status: 'APROVADO', total: 1 },
      { status: 'SUBSTITUIDO', total: 1 },
    ]);
  });

  it('duas edições simultâneas com a mesma versão: só uma grava', async () => {
    const obraId = await novaObra('Obra edição concorrente');
    const rascunho = await novoRascunho(obraId);
    const a = [{ nome: 'Versão A', itens: [{ descricao: 'A', unidade: 'un', quantidade: '1', precoUnitarioCentavos: '100' }] }];
    const b = [{ nome: 'Versão B', itens: [{ descricao: 'B', unidade: 'un', quantidade: '1', precoUnitarioCentavos: '200' }] }];

    const respostas = await Promise.all([salvar(rascunho, a), salvar(rascunho, b)]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const perdedora = respostas.find((r) => r.statusCode === 409);
    expect((perdedora?.json() as ErroResposta).codigo).toBe('VERSAO_DESATUALIZADA');

    const vencedora = respostas.find((r) => r.statusCode === 200)?.json() as OrcamentoDetalhe;
    const final = (await pedir(app, 'GET', urlOrcamento(rascunho.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(final).toEqual(vencedora);
    expect(final.etapas).toHaveLength(1);
    expect(final.versao).toBe(2);
  });

  it('edição com versão antiga e aprovação com versão antiga são recusadas', async () => {
    const obraId = await novaObra('Obra versão antiga');
    const rascunho = await novoRascunho(obraId);
    const salvo = (await salvar(rascunho)).json() as OrcamentoDetalhe;

    expect((await salvar(rascunho)).statusCode).toBe(409);
    const aprovacaoAntiga = await aprovar(rascunho);
    expect(aprovacaoAntiga.statusCode).toBe(409);
    expect((aprovacaoAntiga.json() as ErroResposta).codigo).toBe('VERSAO_DESATUALIZADA');
    expect((await aprovar(salvo)).statusCode).toBe(200);
  });

  it('duas criações simultâneas de rascunho: só uma passa', async () => {
    const obraId = await novaObra('Obra criação concorrente');
    const criar = () => pedir(app, 'POST', urlOrcamentos(obraId), { cookie: ana.cookie, payload: {} });
    const respostas = await Promise.all([criar(), criar()]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it('o banco impede uma segunda revisão vigente e um segundo rascunho na mesma obra', async () => {
    const { obraId } = await obraComOrcamentoAprovado('Obra índice único');
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into orcamento (empresa_id, obra_id, revisao, status, criado_por, atualizado_por, aprovado_por, aprovado_em)
           values ($1, $2, 2, 'APROVADO', $3, $3, $3, now())`,
          [empresaAna, obraId, idAna],
        ),
      ).rejects.toThrow(/orcamento_uma_vigente_por_obra/);
    });
    await comoApp(idAna, empresaAna, async () => {
      await appDb.query(
        `insert into orcamento (empresa_id, obra_id, revisao, criado_por, atualizado_por) values ($1, $2, 2, $3, $3)`,
        [empresaAna, obraId, idAna],
      );
      await expect(
        appDb.query(
          `insert into orcamento (empresa_id, obra_id, revisao, criado_por, atualizado_por) values ($1, $2, 3, $3, $3)`,
          [empresaAna, obraId, idAna],
        ),
      ).rejects.toThrow(/orcamento_um_rascunho_por_obra/);
    });
  });
});

describe('permissões: ADMIN altera, MEMBRO consulta', () => {
  it('MEMBRO consulta histórico e revisão', async () => {
    const { obraId, aprovado } = await obraComOrcamentoAprovado('Obra consultada por membro');
    const lista = await pedir(app, 'GET', urlOrcamentos(obraId), { cookie: marcos.cookie });
    expect(lista.statusCode).toBe(200);
    expect(lista.json()).toMatchObject({ papel: 'MEMBRO', revisoes: [{ id: aprovado.id }] });
    const detalhe = await pedir(app, 'GET', urlOrcamento(aprovado.id), { cookie: marcos.cookie });
    expect(detalhe.statusCode).toBe(200);
    expect(detalhe.json()).toEqual(aprovado);
  });

  it('MEMBRO não cria, não edita e não aprova orçamento, nem altera obras', async () => {
    const { obraId } = await obraComOrcamentoAprovado('Obra protegida de membro');
    const rascunho = await novoRascunho(obraId);

    const tentativas = [
      await pedir(app, 'POST', urlOrcamentos(await novaObra('Obra sem orçamento')), { cookie: marcos.cookie, payload: {} }),
      await salvar(rascunho, ETAPAS, marcos.cookie),
      await aprovar(rascunho, marcos.cookie),
      await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
        cookie: marcos.cookie,
        payload: { nome: 'Obra criada por membro', tipo: 'EMPREENDIMENTO' },
      }),
    ];
    for (const resposta of tentativas) {
      expect(resposta.statusCode, resposta.body).toBe(403);
      expect((resposta.json() as ErroResposta).codigo).toBe('SEM_PERMISSAO');
    }

    const intacto = (await pedir(app, 'GET', urlOrcamento(rascunho.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(intacto).toMatchObject({ status: 'RASCUNHO', versao: rascunho.versao });
  });

  it('o banco também nega escrita ao MEMBRO (RLS), mas permite a leitura', async () => {
    const obraId = await novaObra('Obra RLS de membro');
    const rascunho = (await salvar(await novoRascunho(obraId))).json() as OrcamentoDetalhe;

    await comoApp(idMarcos, empresaAna, async () => {
      expect((await appDb.query('select 1 from orcamento where id = $1', [rascunho.id])).rowCount).toBe(1);
      expect((await appDb.query('select 1 from orcamento_item where orcamento_id = $1', [rascunho.id])).rowCount).toBe(3);
      expect((await appDb.query(`update orcamento_item set descricao = 'x' where orcamento_id = $1`, [rascunho.id])).rowCount).toBe(0);
      expect((await appDb.query(`delete from orcamento_etapa where orcamento_id = $1`, [rascunho.id])).rowCount).toBe(0);
      expect((await appDb.query(`update orcamento set versao = versao + 1 where id = $1`, [rascunho.id])).rowCount).toBe(0);
    });
    await comoApp(idMarcos, empresaAna, async () => {
      await expect(
        appDb.query(`insert into orcamento_etapa (empresa_id, orcamento_id, ordem, nome) values ($1, $2, 9, 'Etapa')`, [
          empresaAna,
          rascunho.id,
        ]),
      ).rejects.toThrow(/row-level security/);
    });
  });
});

describe('isolamento entre empresas', () => {
  it('outra empresa não lê nem altera o orçamento, por nenhuma rota', async () => {
    const { obraId, aprovado } = await obraComOrcamentoAprovado('Obra sigilosa com orçamento');
    const rascunho = await novoRascunho(obraId);
    const obraBruno = await novaObra('Obra do Bruno', bruno.cookie, empresaBruno);

    const tentativas = [
      // Pela empresa da Ana (Bruno não pertence a ela).
      await pedir(app, 'GET', urlOrcamentos(obraId), { cookie: bruno.cookie }),
      await pedir(app, 'GET', urlOrcamento(aprovado.id), { cookie: bruno.cookie }),
      await pedir(app, 'POST', urlOrcamentos(obraId), { cookie: bruno.cookie, payload: {} }),
      await salvar(rascunho, ETAPAS, bruno.cookie),
      await aprovar(rascunho, bruno.cookie),
      // Pela própria empresa, apontando para identificadores da Ana.
      await pedir(app, 'GET', urlOrcamentos(obraId, empresaBruno), { cookie: bruno.cookie }),
      await pedir(app, 'GET', urlOrcamento(aprovado.id, empresaBruno), { cookie: bruno.cookie }),
      await pedir(app, 'POST', urlOrcamentos(obraId, empresaBruno), { cookie: bruno.cookie, payload: {} }),
      await pedir(app, 'PUT', urlOrcamento(rascunho.id, empresaBruno), {
        cookie: bruno.cookie,
        payload: { versao: rascunho.versao, etapas: [] },
      }),
      await pedir(app, 'POST', `${urlOrcamento(rascunho.id, empresaBruno)}/aprovar`, {
        cookie: bruno.cookie,
        payload: { versao: rascunho.versao },
      }),
      // Revisão própria baseada em revisão alheia.
      await pedir(app, 'POST', urlOrcamentos(obraBruno, empresaBruno), {
        cookie: bruno.cookie,
        payload: { baseadoEmId: aprovado.id },
      }),
    ];
    for (const [indice, resposta] of tentativas.entries()) {
      expect(resposta.statusCode, `tentativa ${indice}: ${resposta.body}`).toBe(404);
      expect(resposta.body).not.toContain('Concreto');
    }

    const intacto = (await pedir(app, 'GET', urlOrcamento(rascunho.id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
    expect(intacto).toMatchObject({ status: 'RASCUNHO', versao: rascunho.versao, totalCentavos: aprovado.totalCentavos });
  });

  it('o banco isola orçamento, etapas e itens e recusa vínculos cruzados', async () => {
    const { obraId, aprovado } = await obraComOrcamentoAprovado('Obra isolada no banco');
    // Rascunho da Ana: alvo dos vínculos cruzados (a revisão aprovada seria barrada antes, pela imutabilidade).
    const rascunhoAna = await novoRascunho(obraId);
    const obraAnaSemOrcamento = await novaObra('Obra da Ana sem orçamento');
    const obraBruno = await novaObra('Obra do Bruno 2', bruno.cookie, empresaBruno);
    const criado = await pedir(app, 'POST', urlOrcamentos(obraBruno, empresaBruno), { cookie: bruno.cookie, payload: {} });
    const rascunhoBruno = criado.json() as OrcamentoDetalhe;

    // Contexto forjado (empresa da Ana com o usuário Bruno): nada visível.
    await comoApp(idBruno, empresaAna, async () => {
      for (const tabela of ['orcamento', 'orcamento_etapa', 'orcamento_item']) {
        expect((await appDb.query(`select 1 from ${tabela}`)).rowCount, tabela).toBe(0);
      }
    });
    // No próprio contexto, Bruno só enxerga o que é dele.
    await comoApp(idBruno, empresaBruno, async () => {
      expect((await appDb.query('select 1 from orcamento where id = $1', [aprovado.id])).rowCount).toBe(0);
      expect((await appDb.query('select 1 from orcamento_item where orcamento_id = $1', [aprovado.id])).rowCount).toBe(0);
    });

    const etapaAna = rascunhoAna.etapas[0]?.id;
    const vinculosCruzados: [string, unknown[], RegExp][] = [
      // Orçamento da empresa do Bruno apontando para obra da Ana.
      [
        `insert into orcamento (empresa_id, obra_id, revisao, criado_por, atualizado_por) values ($1, $2, 7, $3, $3)`,
        [empresaBruno, obraAnaSemOrcamento, idBruno],
        /orcamento_obra_fk/,
      ],
      // Etapa da empresa do Bruno dentro de orçamento da Ana.
      [
        `insert into orcamento_etapa (empresa_id, orcamento_id, ordem, nome) values ($1, $2, 7, 'Intrusa')`,
        [empresaBruno, rascunhoAna.id],
        /orcamento_etapa_orcamento_fk/,
      ],
      // Item do orçamento do Bruno pendurado em etapa da Ana.
      [
        `insert into orcamento_item (empresa_id, orcamento_id, etapa_id, ordem, descricao, unidade, quantidade, preco_unitario_centavos, total_centavos)
         values ($1, $2, $3, 7, 'Intruso', 'un', 1, 100, 100)`,
        [empresaBruno, rascunhoBruno.id, etapaAna],
        /orcamento_item_etapa_fk/,
      ],
      // Linha gravada com a empresa da Ana a partir do contexto do Bruno.
      [
        `insert into orcamento_etapa (empresa_id, orcamento_id, ordem, nome) values ($1, $2, 7, 'Intrusa')`,
        [empresaAna, rascunhoAna.id],
        /row-level security/,
      ],
    ];
    for (const [comando, parametros, erro] of vinculosCruzados) {
      await comoApp(idBruno, empresaBruno, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }
  });
});
