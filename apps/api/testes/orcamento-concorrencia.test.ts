// Concorrência entre salvar e aprovar o orçamento, reproduzida de forma determinística:
// uma transação auxiliar segura a trava da linha, as chamadas concorrentes são iniciadas em
// ordem conhecida e só então a trava é liberada. Nada depende de sorte no agendamento.
import type { ErroResposta, Me, Obra, OrcamentoDetalhe, OrcamentosDaObra } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';

let app: FastifyInstance;
let ana: Sessao;
let empresa: string;
let idAna: string;
let auxiliar: pg.Client; // dono das tabelas: segura travas sem depender de RLS
let direto: pg.Client; // gestao_app: simula acesso direto ao banco
let monitor: pg.Client;

const etapasCom = (precoCentavos: string) => [
  { nome: 'Etapa única', itens: [{ descricao: 'Item único', unidade: 'un', quantidade: '1', precoUnitarioCentavos: precoCentavos }] },
];
const CEM_REAIS = '10000';
const DUZENTOS_REAIS = '20000';

const url = (id: string) => `/api/empresas/${empresa}/orcamentos/${id}`;
const ler = async (id: string) => (await pedir(app, 'GET', url(id), { cookie: ana.cookie })).json() as OrcamentoDetalhe;
const salvar = (orc: { id: string; versao: number }, precoCentavos: string) =>
  pedir(app, 'PUT', url(orc.id), { cookie: ana.cookie, payload: { versao: orc.versao, etapas: etapasCom(precoCentavos) } });
const aprovar = (orc: { id: string; versao: number }) =>
  pedir(app, 'POST', `${url(orc.id)}/aprovar`, { cookie: ana.cookie, payload: { versao: orc.versao } });

async function novaObra(nome: string): Promise<string> {
  const resposta = await pedir(app, 'POST', `/api/empresas/${empresa}/obras`, {
    cookie: ana.cookie,
    payload: { nome, tipo: 'EXECUCAO_CLIENTE' },
  });
  return (resposta.json() as Obra).id;
}

async function novoRascunho(obraId: string): Promise<OrcamentoDetalhe> {
  const resposta = await pedir(app, 'POST', `/api/empresas/${empresa}/obras/${obraId}/orcamentos`, {
    cookie: ana.cookie,
    payload: {},
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return resposta.json() as OrcamentoDetalhe;
}

/**
 * Obra com a revisão 1 aprovada (R$ 50,00) e a revisão 2 em rascunho com R$ 100,00, na versão 2.
 * É o ponto de partida do cenário: há uma vigente anterior que não pode ser substituída por engano.
 */
async function cenario(nome: string) {
  const obraId = await novaObra(nome);
  const rev1 = (await salvar(await novoRascunho(obraId), '5000')).json() as OrcamentoDetalhe;
  const vigente = (await aprovar(rev1)).json() as OrcamentoDetalhe;
  expect(vigente.status).toBe('APROVADO');
  const rascunho = (await salvar(await novoRascunho(obraId), CEM_REAIS)).json() as OrcamentoDetalhe;
  expect(rascunho).toMatchObject({ revisao: 2, status: 'RASCUNHO', versao: 2, totalCentavos: CEM_REAIS });
  return { obraId, vigente, rascunho };
}

/** Quantas sessões estão paradas esperando uma trava neste momento. */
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

async function situacao(obraId: string) {
  const lista = (
    await pedir(app, 'GET', `/api/empresas/${empresa}/obras/${obraId}/orcamentos`, { cookie: ana.cookie })
  ).json() as OrcamentosDaObra;
  return lista.revisoes.map((r) => [r.revisao, r.status, r.totalCentavos]);
}

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
  ana = await cadastrar(app, 'Ana');
  empresa = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Concorrência');
  idAna = ((await pedir(app, 'GET', '/api/me', { cookie: ana.cookie })).json() as Me).usuario.id;

  auxiliar = new pg.Client({ connectionString: config.urlMigrador() });
  direto = new pg.Client({ connectionString: config.urlApp });
  monitor = new pg.Client({ connectionString: config.urlMigrador() });
  await Promise.all([auxiliar.connect(), direto.connect(), monitor.connect()]);
});

afterAll(async () => {
  await Promise.all([auxiliar.end(), direto.end(), monitor.end()]);
  await app.close();
  await pool.end();
});

describe('salvar e aprovar em paralelo, com a mesma versão', () => {
  it('se o salvamento vence, a aprovação antiga é recusada e a vigente anterior permanece', async () => {
    const { obraId, vigente, rascunho } = await cenario('Obra salvar vence');
    expect(await emEspera()).toBe(0);

    await auxiliar.query('BEGIN');
    await auxiliar.query('select 1 from orcamento where id = $1 for update', [rascunho.id]);

    // Ordem conhecida: primeiro o salvamento entra na fila da trava, depois a aprovação.
    const salvamento = salvar(rascunho, DUZENTOS_REAIS);
    await aguardarEmEspera(1);
    const aprovacao = aprovar(rascunho);
    await aguardarEmEspera(2);
    await auxiliar.query('COMMIT');

    const [respostaSalvar, respostaAprovar] = await Promise.all([salvamento, aprovacao]);

    expect(respostaSalvar.statusCode, respostaSalvar.body).toBe(200);
    expect(respostaSalvar.json()).toMatchObject({ versao: 3, totalCentavos: DUZENTOS_REAIS, status: 'RASCUNHO' });

    // A aprovação foi pedida para a versão 2 (R$ 100,00), que não existe mais.
    expect(respostaAprovar.statusCode, respostaAprovar.body).toBe(409);
    expect((respostaAprovar.json() as ErroResposta).codigo).toBe('VERSAO_DESATUALIZADA');

    expect(await ler(rascunho.id)).toMatchObject({ status: 'RASCUNHO', versao: 3, totalCentavos: DUZENTOS_REAIS, aprovadoEm: null });
    // O conflito não substituiu a revisão vigente anterior.
    expect(await ler(vigente.id)).toEqual(vigente);
    expect(await situacao(obraId)).toEqual([
      [2, 'RASCUNHO', DUZENTOS_REAIS],
      [1, 'APROVADO', '5000'],
    ]);
  });

  it('se a aprovação vence, o salvamento é recusado e o conteúdo aprovado fica intacto', async () => {
    const { obraId, vigente, rascunho } = await cenario('Obra aprovar vence');
    expect(await emEspera()).toBe(0);

    await auxiliar.query('BEGIN');
    await auxiliar.query('select 1 from orcamento where id = $1 for update', [rascunho.id]);

    // Ordem conhecida: primeiro a aprovação entra na fila da trava, depois o salvamento.
    const aprovacao = aprovar(rascunho);
    await aguardarEmEspera(1);
    const salvamento = salvar(rascunho, DUZENTOS_REAIS);
    await aguardarEmEspera(2);
    await auxiliar.query('COMMIT');

    const [respostaAprovar, respostaSalvar] = await Promise.all([aprovacao, salvamento]);

    expect(respostaAprovar.statusCode, respostaAprovar.body).toBe(200);
    const aprovado = respostaAprovar.json() as OrcamentoDetalhe;
    expect(aprovado).toMatchObject({ status: 'APROVADO', versao: 3, totalCentavos: CEM_REAIS });
    expect(aprovado.etapas).toEqual(rascunho.etapas);

    expect(respostaSalvar.statusCode, respostaSalvar.body).toBe(409);
    expect((respostaSalvar.json() as ErroResposta).codigo).toBe('ORCAMENTO_NAO_EDITAVEL');

    expect(await ler(rascunho.id)).toEqual(aprovado);
    expect(await ler(vigente.id)).toMatchObject({ status: 'SUBSTITUIDO', totalCentavos: '5000', etapas: vigente.etapas });
    expect(await situacao(obraId)).toEqual([
      [2, 'APROVADO', CEM_REAIS],
      [1, 'SUBSTITUIDO', '5000'],
    ]);
  });

  it('aprovação com versão antiga, sem disputa de trava, não altera nada', async () => {
    const { obraId, vigente, rascunho } = await cenario('Obra versão antiga');
    const salvo = (await salvar(rascunho, DUZENTOS_REAIS)).json() as OrcamentoDetalhe;

    const resposta = await aprovar(rascunho);
    expect(resposta.statusCode).toBe(409);
    expect(await ler(vigente.id)).toEqual(vigente);
    expect(await ler(rascunho.id)).toEqual(salvo);
    expect(await situacao(obraId)).toEqual([
      [2, 'RASCUNHO', DUZENTOS_REAIS],
      [1, 'APROVADO', '5000'],
    ]);
  });
});

describe('alteração direta de etapas e itens em paralelo à aprovação', () => {
  const comContexto = `select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`;

  /**
   * Aprovação iniciada e ainda não confirmada, feita pela transação auxiliar com os mesmos
   * passos da API: a vigente anterior é substituída e o rascunho passa a aprovado.
   */
  async function aprovacaoPendente(obraId: string, orcamentoId: string) {
    await auxiliar.query('BEGIN');
    await auxiliar.query(
      `update orcamento set status = 'SUBSTITUIDO', substituido_em = now() where obra_id = $1 and status = 'APROVADO'`,
      [obraId],
    );
    await auxiliar.query(
      `update orcamento set status = 'APROVADO', aprovado_por = $2, aprovado_em = now() where id = $1`,
      [orcamentoId, idAna],
    );
  }

  it.each([
    [
      'inclusão de item',
      (orc: OrcamentoDetalhe) =>
        direto.query(
          `insert into orcamento_item (empresa_id, orcamento_id, etapa_id, ordem, descricao, unidade, quantidade, preco_unitario_centavos, total_centavos)
           values ($1, $2, $3, 2, 'Item tardio', 'un', 1, 99900, 99900)`,
          [empresa, orc.id, orc.etapas[0]?.id],
        ),
    ],
    [
      'alteração de item',
      (orc: OrcamentoDetalhe) =>
        direto.query(`update orcamento_item set preco_unitario_centavos = 1, total_centavos = 1 where id = $1`, [
          orc.etapas[0]?.itens[0]?.id,
        ]),
    ],
    [
      'exclusão de item',
      (orc: OrcamentoDetalhe) => direto.query(`delete from orcamento_item where id = $1`, [orc.etapas[0]?.itens[0]?.id]),
    ],
    [
      'inclusão de etapa',
      (orc: OrcamentoDetalhe) =>
        direto.query(`insert into orcamento_etapa (empresa_id, orcamento_id, ordem, nome) values ($1, $2, 2, 'Etapa tardia')`, [
          empresa,
          orc.id,
        ]),
    ],
    [
      'alteração de etapa',
      (orc: OrcamentoDetalhe) =>
        direto.query(`update orcamento_etapa set nome = 'Alterada' where id = $1`, [orc.etapas[0]?.id]),
    ],
  ])('%s iniciada durante a aprovação é recusada quando a aprovação se confirma', async (nome, alterar) => {
    const { obraId, rascunho } = await cenario(`Obra ${nome}`);
    expect(await emEspera()).toBe(0);

    try {
      await aprovacaoPendente(obraId, rascunho.id);
      await direto.query('BEGIN');
      await direto.query(comContexto, [idAna, empresa]);
      // A alteração precisa esperar o desfecho da aprovação, e não decidir pelo estado antigo.
      const resultado = alterar(rascunho).then(
        () => 'gravou' as const,
        (erro: Error) => erro.message,
      );
      await aguardarEmEspera(1);
      await auxiliar.query('COMMIT');

      expect(await resultado).toMatch(/revisao aprovada e imutavel/);
    } finally {
      await direto.query('ROLLBACK').catch(() => undefined);
      await auxiliar.query('ROLLBACK').catch(() => undefined);
    }

    const depois = await ler(rascunho.id);
    expect(depois.status).toBe('APROVADO');
    expect(depois.etapas).toEqual(rascunho.etapas);
    expect(depois.totalCentavos).toBe(CEM_REAIS);
  });

  it('a mesma alteração passa se a aprovação for desfeita', async () => {
    const { obraId, rascunho } = await cenario('Obra aprovação desfeita');
    try {
      await aprovacaoPendente(obraId, rascunho.id);
      await direto.query('BEGIN');
      await direto.query(comContexto, [idAna, empresa]);
      const resultado = direto
        .query(`update orcamento_etapa set nome = 'Renomeada' where id = $1`, [rascunho.etapas[0]?.id])
        .then(
          (r) => r.rowCount,
          (erro: Error) => erro.message,
        );
      await aguardarEmEspera(1);
      await auxiliar.query('ROLLBACK');
      expect(await resultado).toBe(1);
      await direto.query('COMMIT');
    } finally {
      await direto.query('ROLLBACK').catch(() => undefined);
      await auxiliar.query('ROLLBACK').catch(() => undefined);
    }
    expect((await ler(rascunho.id)).etapas[0]?.nome).toBe('Renomeada');
  });
});
