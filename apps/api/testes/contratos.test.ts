import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type {
  ContaFinanceira,
  ContratoDetalhe,
  ContratosDaObra,
  DocumentoDetalhe,
  ErroResposta,
  Me,
  Obra,
  Parceiro,
} from '@gestao-obras/contracts';
import { valorAcumulado, valorDoItemNaMedicao } from '@gestao-obras/contracts';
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
let cliente: Parceiro;
let conta: ContaFinanceira;
let appDb: pg.Client;

const base = (empresa = empresaAna) => `/api/empresas/${empresa}`;
const idDe = async (s: Sessao) => ((await pedir(app, 'GET', '/api/me', { cookie: s.cookie })).json() as Me).usuario.id;
const erroDe = (resposta: { json: () => unknown }) => (resposta.json() as ErroResposta).codigo;
const novaChave = () => `teste-${randomUUID()}`;
const FUTURO = '2099-01-10';
const DIA_BAIXA = '2026-06-10';

async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [usuarioId, empresaId]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
  }
}

const post = (url: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna) => pedir(app, 'POST', `${base(empresa)}${url}`, { cookie, payload });
const put = (url: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna) => pedir(app, 'PUT', `${base(empresa)}${url}`, { cookie, payload });

async function criar<T>(url: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna): Promise<T> {
  const r = await post(url, payload, cookie, empresa);
  if (r.statusCode !== 201) throw new Error(`${url}: ${r.statusCode} ${r.body}`);
  return r.json() as T;
}

/** Faz a chamada e devolve o contrato atualizado, exigindo o status esperado. */
async function ok(resposta: Promise<{ statusCode: number; body: string; json: () => unknown }>, status = 200): Promise<ContratoDetalhe> {
  const r = await resposta;
  if (r.statusCode !== status) throw new Error(`esperava ${status}: ${r.statusCode} ${r.body}`);
  return r.json() as ContratoDetalhe;
}

const novaObra = async (nome: string, tipo = 'EXECUCAO_CLIENTE') => (await criar<Obra>('/obras', { nome, tipo })).id;
const ler = async (id: string, cookie = ana.cookie) => (await pedir(app, 'GET', `${base()}/contratos/${id}`, { cookie })).json() as ContratoDetalhe;

// Alvenaria: 100 m² a R$ 50,00. Reboco: 1,5 m² a R$ 100,01 (o caso de arredondamento).
const ITENS = [
  { descricao: 'Alvenaria', unidade: 'm²', quantidade: '100', precoUnitarioCentavos: '5000' },
  { descricao: 'Reboco', unidade: 'm²', quantidade: '1.5', precoUnitarioCentavos: '10001' },
];

let sequencia = 0;
const corpoContrato = (extras: Record<string, unknown> = {}) => ({
  numero: `CT-${++sequencia}-${randomUUID().slice(0, 6)}`,
  clienteId: cliente.id,
  objeto: 'Execução de obra residencial',
  dataAssinatura: '2026-01-10',
  dataInicio: '2026-02-01',
  dataTermino: '2026-12-20',
  itens: ITENS,
  ...extras,
});

async function contratoRascunho(nome: string, extras: Record<string, unknown> = {}) {
  const obraId = await novaObra(nome);
  return ok(post(`/obras/${obraId}/contratos`, corpoContrato(extras)), 201);
}

async function contratoAtivo(nome: string, extras: Record<string, unknown> = {}) {
  const rascunho = await contratoRascunho(nome, extras);
  return ok(post(`/contratos/${rascunho.id}/aprovar`, { versao: rascunho.versao }));
}

const item = (c: ContratoDetalhe, descricao: string) => {
  const achado = c.itens.find((i) => i.descricao === descricao);
  if (!achado) throw new Error(`item ${descricao} não encontrado`);
  return achado;
};

/** Cria e aprova uma medição com as quantidades informadas por descrição do item. */
async function medir(c: ContratoDetalhe, quantidades: Record<string, string>): Promise<ContratoDetalhe> {
  const criada = await ok(
    post(`/contratos/${c.id}/medicoes`, {
      periodoInicio: '2026-03-01',
      periodoFim: '2026-03-31',
      itens: Object.entries(quantidades).map(([descricao, quantidade]) => ({ contratoItemId: item(c, descricao).id, quantidade })),
    }),
    201,
  );
  const med = criada.medicoes.at(-1);
  return ok(post(`/medicoes/${med?.id}/aprovar`, { versao: med?.versao, versaoContrato: criada.versao }));
}

const corpoCobranca = (valor: string, extras: Record<string, unknown> = {}) => ({
  chaveIdempotencia: novaChave(),
  dataEmissao: '2026-04-01',
  competencia: '2026-03',
  parcelas: [{ vencimento: FUTURO, valorCentavos: valor }],
  ...extras,
});

const quadro = (c: ContratoDetalhe) => c.itens.map((i) => [i.descricao, i.quantidadeBase, i.quantidadeVigente, i.quantidadeMedida, i.saldo]);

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
  cliente = await criar<Parceiro>('/parceiros', { nome: 'Cliente do Contrato Exemplo', ehFornecedor: false, ehCliente: true });
  conta = await criar<ContaFinanceira>('/contas', { nome: 'Conta dos contratos', tipo: 'BANCO', saldoInicialCentavos: '0', dataAbertura: '2026-01-01' });
});

afterAll(async () => {
  await appDb.end();
  await app.close();
  await pool.end();
});

describe('cálculo acumulado', () => {
  it('regressão obrigatória: 1,5 x 10001 centavos em três partes de 0,5 totaliza 15002', () => {
    const preco = 10001n;
    let anterior = { quantidade: 0n, valor: 0n };
    const parcelas: bigint[] = [];
    for (let i = 0; i < 3; i++) {
      const valor = valorDoItemNaMedicao(anterior, 5000n, preco);
      parcelas.push(valor);
      anterior = { quantidade: anterior.quantidade + 5000n, valor: anterior.valor + valor };
    }
    // Arredonda-se o acumulado, não cada parte: 50,01 + 50,00 + 50,01.
    expect(parcelas).toEqual([5001n, 5000n, 5001n]);
    expect(anterior.valor).toBe(15002n);
    expect(valorAcumulado(15000n, preco)).toBe(15002n);
    // Arredondar cada parte isoladamente daria 3 x 50,01 = 150,03.
    expect(3n * valorAcumulado(5000n, preco)).toBe(15003n);
  });
});

describe('contratos', () => {
  it('cria rascunho com número, objeto, datas, responsável e itens de venda; edita com versão', async () => {
    const rascunho = await contratoRascunho('Obra do contrato');
    expect(rascunho).toMatchObject({
      status: 'RASCUNHO',
      versao: 1,
      clienteId: cliente.id,
      clienteNome: cliente.nome,
      objeto: 'Execução de obra residencial',
      dataAssinatura: '2026-01-10',
      dataInicio: '2026-02-01',
      dataTermino: '2026-12-20',
      criadoPorNome: 'Ana',
      aprovadoEm: null,
      // 100 x 50,00 + 1,5 x 100,01 (150,015 -> 150,02)
      valorBaseCentavos: '515002',
      valorVigenteCentavos: '515002',
      valorMedidoCentavos: '0',
      podeCancelar: true,
      podeEncerrar: false,
    });
    expect(rascunho.itens.map((i) => [i.ordem, i.descricao, i.unidade, i.origem, i.quantidadeVigente, i.precoUnitarioCentavos, i.valorVigenteCentavos])).toEqual([
      [1, 'Alvenaria', 'm²', 'BASE', '100', '5000', '500000'],
      [2, 'Reboco', 'm²', 'BASE', '1.5', '10001', '15002'],
    ]);
    expect(typeof rascunho.valorVigenteCentavos).toBe('string');

    const corpo = { ...corpoContrato({ numero: rascunho.numero, objeto: 'Objeto revisado' }), itens: [ITENS[0], { ...ITENS[1], quantidade: '2' }] };
    const editado = await ok(put(`/contratos/${rascunho.id}`, { ...corpo, versao: 1 }));
    expect(editado).toMatchObject({ versao: 2, objeto: 'Objeto revisado', valorBaseCentavos: '520002' });
    const antiga = await put(`/contratos/${rascunho.id}`, { ...corpo, versao: 1 });
    expect([antiga.statusCode, erroDe(antiga)]).toEqual([409, 'VERSAO_DESATUALIZADA']);

    const lista = (await pedir(app, 'GET', `${base()}/obras/${rascunho.obraId}/contratos`, { cookie: ana.cookie })).json() as ContratosDaObra;
    expect(lista.contratos.map((c) => [c.id, c.status])).toEqual([[rascunho.id, 'RASCUNHO']]);
  });

  it('exige obra de execução para cliente e parceiro com papel de cliente; um contrato aberto por obra', async () => {
    const empreendimento = await novaObra('Empreendimento sem contrato', 'EMPREENDIMENTO');
    const emEmpreendimento = await post(`/obras/${empreendimento}/contratos`, corpoContrato());
    expect([emEmpreendimento.statusCode, erroDe(emEmpreendimento)]).toEqual([409, 'OBRA_NAO_E_DE_CLIENTE']);

    const fornecedor = await criar<Parceiro>('/parceiros', { nome: 'Só fornecedor', ehFornecedor: true, ehCliente: false });
    const obraId = await novaObra('Obra validações de contrato');
    expect((await post(`/obras/${obraId}/contratos`, corpoContrato({ clienteId: fornecedor.id }))).statusCode).toBe(400);
    for (const invalido of [{ numero: ' ' }, { objeto: '' }, { dataInicio: '2026-02-30' }, { dataInicio: '2026-05-01', dataTermino: '2026-04-01' }, { itens: [{ ...ITENS[0], quantidade: '0' }] }, { itens: [{ ...ITENS[0], precoUnitarioCentavos: '50.00' }] }]) {
      expect((await post(`/obras/${obraId}/contratos`, corpoContrato(invalido))).statusCode, JSON.stringify(invalido)).toBe(400);
    }

    const primeiro = await ok(post(`/obras/${obraId}/contratos`, corpoContrato()), 201);
    const segundo = await post(`/obras/${obraId}/contratos`, corpoContrato());
    expect([segundo.statusCode, erroDe(segundo)]).toEqual([409, 'CONTRATO_ABERTO_EXISTENTE']);
    // O banco repete as regras.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`insert into contrato (empresa_id, obra_id, cliente_id, numero, objeto, criado_por, atualizado_por) values ($1, $2, $3, 'X-1', 'Direto', $4, $4)`, [empresaAna, empreendimento, cliente.id, idAna]),
      ).rejects.toThrow(/exige obra executada para cliente/);
    });
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`insert into contrato (empresa_id, obra_id, cliente_id, numero, objeto, criado_por, atualizado_por) values ($1, $2, $3, 'X-2', 'Direto', $4, $4)`, [empresaAna, obraId, cliente.id, idAna]),
      ).rejects.toThrow(/contrato_um_aberto_por_obra/);
    });

    // Cancelado o primeiro, a obra pode ter outro contrato; o anterior permanece no histórico.
    await ok(post(`/contratos/${primeiro.id}/cancelar`, { versao: primeiro.versao, motivo: 'Negociação refeita.' }));
    const novo = await ok(post(`/obras/${obraId}/contratos`, corpoContrato()), 201);
    const lista = (await pedir(app, 'GET', `${base()}/obras/${obraId}/contratos`, { cookie: ana.cookie })).json() as ContratosDaObra;
    expect(lista.contratos.map((c) => [c.id, c.status]).sort()).toEqual([[primeiro.id, 'CANCELADO'], [novo.id, 'RASCUNHO']].sort());
  });

  it('a aprovação registra responsável e data e congela a base', async () => {
    const semItens = await contratoRascunho('Obra contrato sem itens', { itens: [] });
    const vazio = await post(`/contratos/${semItens.id}/aprovar`, { versao: semItens.versao });
    expect([vazio.statusCode, erroDe(vazio)]).toEqual([409, 'CONTRATO_SEM_ITENS']);

    const antes = Date.now();
    const ativo = await contratoAtivo('Obra contrato aprovado');
    expect(ativo).toMatchObject({ status: 'ATIVO', aprovadoPorNome: 'Ana', versao: 2, valorBaseCentavos: '515002' });
    expect(Date.parse(ativo.aprovadoEm ?? '')).toBeGreaterThanOrEqual(antes - 5000);
    expect(ativo.eventos.map((e) => e.tipo)).toEqual(['CONTRATO_CRIADO', 'CONTRATO_APROVADO']);

    const editar = await put(`/contratos/${ativo.id}`, { ...corpoContrato({ numero: ativo.numero }), versao: ativo.versao });
    expect([editar.statusCode, erroDe(editar)]).toEqual([409, 'CONTRATO_NAO_EDITAVEL']);
    const tentativas: [string, unknown[], RegExp][] = [
      [`update contrato set objeto = 'Alterado' where id = $1`, [ativo.id], /base aprovada e imutavel/],
      [`update contrato set cliente_id = cliente_id, numero = 'OUTRO' where id = $1`, [ativo.id], /base aprovada e imutavel/],
      [`update contrato set status = 'RASCUNHO', aprovado_em = null, aprovado_por = null where id = $1`, [ativo.id], /imutavel|invalida/],
      [`update contrato_item set preco_unitario_centavos = 1 where contrato_id = $1`, [ativo.id], /base aprovada e imutavel/],
      [`update contrato_item set quantidade = 999 where contrato_id = $1`, [ativo.id], /base aprovada e imutavel/],
      [`delete from contrato_item where contrato_id = $1`, [ativo.id], /base aprovada e imutavel/],
      [`insert into contrato_item (empresa_id, contrato_id, ordem, descricao, unidade, quantidade, preco_unitario_centavos) values ($2, $1, 9, 'Extra', 'un', 1, 100)`, [ativo.id, empresaAna], /base aprovada e imutavel/],
      [`delete from contrato where id = $1`, [ativo.id], /permission denied/],
    ];
    for (const [comando, parametros, erro] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }
    expect(await ler(ativo.id)).toEqual(ativo);
  });
});

describe('aditivos', () => {
  it('acrescenta itens e aumenta ou reduz quantidades, preservando a base e os preços', async () => {
    const ativo = await contratoAtivo('Obra com aditivo');
    const alvenaria = item(ativo, 'Alvenaria');
    const reboco = item(ativo, 'Reboco');

    const comRascunho = await ok(
      post(`/contratos/${ativo.id}/aditivos`, {
        motivo: 'Ampliação da área construída.',
        alteracoes: [{ contratoItemId: alvenaria.id, deltaQuantidade: '20' }],
        novosItens: [{ descricao: 'Pintura', unidade: 'm²', quantidade: '80', precoUnitarioCentavos: '2500' }],
      }),
      201,
    );
    const rascunho = comRascunho.aditivos[0];
    expect(rascunho).toMatchObject({ numero: 1, status: 'RASCUNHO', motivo: 'Ampliação da área construída.', criadoPorNome: 'Ana', versao: 1 });
    // Enquanto é rascunho, o contrato vigente não muda.
    expect(comRascunho.valorVigenteCentavos).toBe('515002');
    expect(quadro(comRascunho)).toEqual([
      ['Alvenaria', '100', '100', '0', '100'],
      ['Reboco', '1.5', '1.5', '0', '1.5'],
      ['Pintura', '80', '0', '0', '0'],
    ]);
    expect(item(comRascunho, 'Pintura')).toMatchObject({ origem: 'ADITIVO', vigente: false, aditivoNumero: 1 });

    // Só um aditivo em rascunho por contrato.
    const outro = await post(`/contratos/${ativo.id}/aditivos`, { motivo: 'Segundo aditivo.', alteracoes: [], novosItens: [] });
    expect([outro.statusCode, erroDe(outro)]).toEqual([409, 'ADITIVO_RASCUNHO_EXISTENTE']);

    // Edição do rascunho com versão: agora também reduz o reboco.
    const editado = await ok(
      put(`/aditivos/${rascunho?.id}`, {
        versao: 1,
        motivo: 'Ampliação da área e ajuste do reboco.',
        alteracoes: [
          { contratoItemId: alvenaria.id, deltaQuantidade: '20' },
          { contratoItemId: reboco.id, deltaQuantidade: '-0.5' },
        ],
        novosItens: [{ descricao: 'Pintura', unidade: 'm²', quantidade: '80', precoUnitarioCentavos: '2500' }],
      }),
    );
    expect(editado.aditivos[0]).toMatchObject({ versao: 2, motivo: 'Ampliação da área e ajuste do reboco.' });
    expect((await put(`/aditivos/${rascunho?.id}`, { versao: 1, motivo: 'Versão antiga.', alteracoes: [], novosItens: [] })).statusCode).toBe(409);

    // Aprovação exige a versão do contrato lida.
    const semContrato = await post(`/aditivos/${rascunho?.id}/aprovar`, { versao: 2, versaoContrato: editado.versao + 5 });
    expect([semContrato.statusCode, erroDe(semContrato)]).toEqual([409, 'CONTRATO_ALTERADO']);
    const aprovado = await ok(post(`/aditivos/${rascunho?.id}/aprovar`, { versao: 2, versaoContrato: editado.versao }));

    expect(aprovado.aditivos[0]).toMatchObject({ status: 'APROVADO', aprovadoPorNome: 'Ana' });
    expect(aprovado.versao).toBe(editado.versao + 1);
    // A base original fica preservada; a quantidade vigente reflete o aditivo.
    expect(quadro(aprovado)).toEqual([
      ['Alvenaria', '100', '120', '0', '120'],
      ['Reboco', '1.5', '1', '0', '1'],
      ['Pintura', '80', '80', '0', '80'],
    ]);
    // Preços históricos não mudam.
    expect(aprovado.itens.map((i) => i.precoUnitarioCentavos)).toEqual(['5000', '10001', '2500']);
    expect(aprovado.valorBaseCentavos).toBe('515002');
    // 120 x 50,00 + 1 x 100,01 + 80 x 25,00
    expect(aprovado.valorVigenteCentavos).toBe('810001');
    // Efeito do aditivo: +1.000,00 (alvenaria) − 50,01 (reboco: 150,02 -> 100,01) + 2.000,00 (pintura).
    expect(aprovado.aditivos[0]?.deltaValorCentavos).toBe('294999');
    expect(aprovado.eventos.at(-1)).toMatchObject({ tipo: 'ADITIVO_APROVADO', usuarioNome: 'Ana' });

    // Aprovado, o aditivo é imutável na API e no banco.
    const reeditar = await put(`/aditivos/${rascunho?.id}`, { versao: 3, motivo: 'Tentativa de edição.', alteracoes: [], novosItens: [] });
    expect([reeditar.statusCode, erroDe(reeditar)]).toEqual([409, 'ADITIVO_NAO_EDITAVEL']);
    const tentativas: [string, RegExp][] = [
      [`update aditivo set motivo = 'Alterado depois' where id = $1`, /aprovado e imutavel/],
      [`update aditivo_alteracao set delta_quantidade = 999 where aditivo_id = $1`, /aprovado e imutavel/],
      [`delete from aditivo_alteracao where aditivo_id = $1`, /aprovado e imutavel/],
      [`update contrato_item set preco_unitario_centavos = 1 where aditivo_id = $1`, /aprovado e imutavel/],
      [`delete from contrato_item where aditivo_id = $1`, /aprovado e imutavel/],
      [`delete from aditivo where id = $1`, /permission denied/],
    ];
    for (const [comando, erro] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [rascunho?.id]), comando).rejects.toThrow(erro);
      });
    }

    // Correção passa por outro aditivo, numerado em sequência.
    const segundo = await ok(
      post(`/contratos/${ativo.id}/aditivos`, { motivo: 'Correção do reboco.', alteracoes: [{ contratoItemId: reboco.id, deltaQuantidade: '0.5' }], novosItens: [] }),
      201,
    );
    const adt2 = segundo.aditivos[1];
    const final = await ok(post(`/aditivos/${adt2?.id}/aprovar`, { versao: adt2?.versao, versaoContrato: segundo.versao }));
    expect(final.aditivos.map((a) => [a.numero, a.status])).toEqual([[1, 'APROVADO'], [2, 'APROVADO']]);
    expect(item(final, 'Reboco')).toMatchObject({ quantidadeBase: '1.5', quantidadeVigente: '1.5' });
  });

  it('recusa redução abaixo do que já foi medido, na gravação, na aprovação e no banco', async () => {
    const ativo = await contratoAtivo('Obra redução de aditivo');
    const comMedicao = await medir(ativo, { Alvenaria: '60' });
    const alvenaria = item(comMedicao, 'Alvenaria');
    expect(alvenaria).toMatchObject({ quantidadeMedida: '60', saldo: '40' });

    // Reduzir 41 deixaria 59 contratados, abaixo dos 60 medidos.
    const abaixo = await post(`/contratos/${ativo.id}/aditivos`, { motivo: 'Redução excessiva.', alteracoes: [{ contratoItemId: alvenaria.id, deltaQuantidade: '-41' }], novosItens: [] });
    expect([abaixo.statusCode, erroDe(abaixo)]).toEqual([409, 'REDUCAO_ABAIXO_DO_MEDIDO']);
    expect((abaixo.json() as ErroResposta).mensagem).toContain('Alvenaria');
    expect((await ler(ativo.id)).aditivos).toEqual([]);

    // Reduzir exatamente até o medido é aceito.
    const noLimite = await ok(post(`/contratos/${ativo.id}/aditivos`, { motivo: 'Redução até o executado.', alteracoes: [{ contratoItemId: alvenaria.id, deltaQuantidade: '-40' }], novosItens: [] }), 201);
    const adt = noLimite.aditivos[0];

    // Entre a gravação do rascunho e a aprovação, outra medição consome o saldo.
    const maisMedido = await medir(noLimite, { Alvenaria: '10' });
    const aprovacao = await post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: maisMedido.versao });
    expect([aprovacao.statusCode, erroDe(aprovacao)]).toEqual([409, 'REDUCAO_ABAIXO_DO_MEDIDO']);
    // O banco repete a regra para quem aprovar direto.
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update aditivo set status = 'APROVADO', aprovado_por = $2, aprovado_em = now() where id = $1`, [adt?.id, idAna])).rejects.toThrow(
        /reducao abaixo da quantidade ja medida/,
      );
    });
    const depois = await ler(ativo.id);
    expect(depois.aditivos[0]?.status).toBe('RASCUNHO');
    expect(item(depois, 'Alvenaria')).toMatchObject({ quantidadeVigente: '100', quantidadeMedida: '70', saldo: '30' });

    // Outras recusas de conteúdo.
    const novo = item(depois, 'Reboco');
    for (const alteracoes of [
      [{ contratoItemId: novo.id, deltaQuantidade: '0' }],
      [{ contratoItemId: novo.id, deltaQuantidade: '1.00001' }],
      [{ contratoItemId: novo.id, deltaQuantidade: '1' }, { contratoItemId: novo.id, deltaQuantidade: '1' }],
      [{ contratoItemId: randomUUID(), deltaQuantidade: '1' }],
    ]) {
      const r = await put(`/aditivos/${adt?.id}`, { versao: adt?.versao, motivo: 'Conteúdo inválido.', alteracoes, novosItens: [] });
      expect(r.statusCode, JSON.stringify(alteracoes)).toBe(400);
    }
    const semMotivo = await put(`/aditivos/${adt?.id}`, { versao: adt?.versao, motivo: 'abc', alteracoes: [], novosItens: [] });
    expect(semMotivo.statusCode).toBe(400);
  });

  it('aditivo vazio não é aprovado', async () => {
    const ativo = await contratoAtivo('Obra aditivo vazio');
    const comAditivo = await ok(post(`/contratos/${ativo.id}/aditivos`, { motivo: 'Ainda sem conteúdo.', alteracoes: [], novosItens: [] }), 201);
    const adt = comAditivo.aditivos[0];
    const r = await post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: comAditivo.versao });
    expect([r.statusCode, erroDe(r)]).toEqual([409, 'ADITIVO_VAZIO']);
  });
});

describe('medições', () => {
  it('salva rascunho, edita com versão, aprova e mostra contratado, medido e saldo por item', async () => {
    const ativo = await contratoAtivo('Obra das medições');
    const alvenaria = item(ativo, 'Alvenaria');
    const reboco = item(ativo, 'Reboco');

    const criada = await ok(
      post(`/contratos/${ativo.id}/medicoes`, {
        periodoInicio: '2026-03-01',
        periodoFim: '2026-03-31',
        observacoes: 'Primeira medição.',
        itens: [{ contratoItemId: alvenaria.id, quantidade: '30' }],
      }),
      201,
    );
    const rascunho = criada.medicoes[0];
    expect(rascunho).toMatchObject({
      numero: 1,
      status: 'RASCUNHO',
      periodoInicio: '2026-03-01',
      periodoFim: '2026-03-31',
      observacoes: 'Primeira medição.',
      versao: 1,
      criadoPorNome: 'Ana',
      // Prévia do valor: 30 x 50,00.
      valorCentavos: '150000',
      documento: null,
    });
    // Rascunho não conta no medido.
    expect(item(criada, 'Alvenaria')).toMatchObject({ quantidadeMedida: '0', saldo: '100' });

    const editada = await ok(
      put(`/medicoes/${rascunho?.id}`, {
        versao: 1,
        periodoInicio: '2026-03-01',
        periodoFim: '2026-03-31',
        observacoes: 'Primeira medição, revisada.',
        itens: [
          { contratoItemId: alvenaria.id, quantidade: '40' },
          { contratoItemId: reboco.id, quantidade: '0.5' },
        ],
      }),
    );
    expect(editada.medicoes[0]).toMatchObject({ versao: 2, valorCentavos: '205001' }); // 2.000,00 + 50,01
    expect((await put(`/medicoes/${rascunho?.id}`, { versao: 1, periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [] })).statusCode).toBe(409);
    for (const invalido of [{ periodoFim: '2026-02-01' }, { periodoInicio: '2026-02-30' }, { itens: [{ contratoItemId: alvenaria.id, quantidade: '0' }] }, { itens: [{ contratoItemId: alvenaria.id, quantidade: '1' }, { contratoItemId: alvenaria.id, quantidade: '1' }] }]) {
      const r = await put(`/medicoes/${rascunho?.id}`, { versao: 2, periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [], ...invalido });
      expect(r.statusCode, JSON.stringify(invalido)).toBe(400);
    }

    const antes = Date.now();
    const aprovada = await ok(post(`/medicoes/${rascunho?.id}/aprovar`, { versao: 2, versaoContrato: editada.versao }));
    const med = aprovada.medicoes[0];
    expect(med).toMatchObject({ status: 'APROVADA', aprovadoPorNome: 'Ana', valorCentavos: '205001' });
    expect(med?.itens.map((i) => [i.descricao, i.quantidade, i.valorCentavos])).toEqual([
      ['Alvenaria', '40', '200000'],
      ['Reboco', '0.5', '5001'],
    ]);
    expect(Date.parse(med?.aprovadoEm ?? '')).toBeGreaterThanOrEqual(antes - 5000);
    expect(aprovada.versao).toBe(editada.versao + 1);
    expect(quadro(aprovada)).toEqual([
      ['Alvenaria', '100', '100', '40', '60'],
      ['Reboco', '1.5', '1.5', '0.5', '1'],
    ]);
    expect(aprovada.valorMedidoCentavos).toBe('205001');
    expect(aprovada.itens.map((i) => i.valorMedidoCentavos)).toEqual(['200000', '5001']);

    // Aprovada, a medição é imutável na API e no banco.
    const reeditar = await put(`/medicoes/${rascunho?.id}`, { versao: 3, periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [] });
    expect([reeditar.statusCode, erroDe(reeditar)]).toEqual([409, 'MEDICAO_NAO_EDITAVEL']);
    const tentativas: [string, RegExp][] = [
      [`update medicao set valor_centavos = 1 where id = $1`, /aprovada e imutavel/],
      [`update medicao set observacoes = 'x' where id = $1`, /aprovada e imutavel/],
      [`update medicao set status = 'RASCUNHO', aprovado_em = null, aprovado_por = null, valor_centavos = null where id = $1`, /aprovada e imutavel/],
      [`update medicao_item set quantidade = 1 where medicao_id = $1`, /aprovada e imutavel/],
      [`delete from medicao_item where medicao_id = $1`, /aprovada e imutavel/],
      [`delete from medicao where id = $1`, /permission denied/],
    ];
    for (const [comando, erro] of tentativas) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [rascunho?.id]), comando).rejects.toThrow(erro);
      });
    }
    expect(await ler(ativo.id)).toEqual(aprovada);
  });

  it('regressão obrigatória pela API: três medições de 0,5 a R$ 100,01 totalizam R$ 150,02', async () => {
    let c = await contratoAtivo('Obra regressão acumulada');
    for (let i = 0; i < 3; i++) c = await medir(c, { Reboco: '0.5' });

    expect(c.medicoes.map((m) => m.valorCentavos)).toEqual(['5001', '5000', '5001']);
    expect(item(c, 'Reboco')).toMatchObject({ quantidadeMedida: '1.5', saldo: '0', valorMedidoCentavos: '15002', valorVigenteCentavos: '15002' });
    expect(c.valorMedidoCentavos).toBe('15002');
    // A soma gravada no banco confere com o total.
    const { rows } = await comoApp(idAna, empresaAna, () =>
      appDb.query<{ soma: string }>(`select sum(valor_centavos)::text as soma from medicao where contrato_id = $1 and status = 'APROVADA'`, [c.id]),
    );
    expect(rows[0]?.soma).toBe('15002');
  });

  it('estorno seguido de nova medição: o total continua exato', async () => {
    let c = await contratoAtivo('Obra estorno e nova medição');
    for (let i = 0; i < 3; i++) c = await medir(c, { Reboco: '0.5' });
    const segunda = c.medicoes[1];

    // Estorna a medição do meio (R$ 50,00) e mede 0,5 de novo.
    c = await ok(post(`/medicoes/${segunda?.id}/estornar`, { versao: segunda?.versao, motivo: 'Quantidade lançada no período errado.' }));
    expect(c.medicoes.map((m) => [m.numero, m.status])).toEqual([[1, 'APROVADA'], [2, 'ESTORNADA'], [3, 'APROVADA']]);
    expect(item(c, 'Reboco')).toMatchObject({ quantidadeMedida: '1', saldo: '0.5', valorMedidoCentavos: '10002' });

    c = await medir(c, { Reboco: '0.5' });
    // O acumulado de 1,5 é R$ 150,02; já havia R$ 100,02 medidos: a nova medição vale R$ 50,00.
    expect(c.medicoes.at(-1)).toMatchObject({ numero: 4, status: 'APROVADA', valorCentavos: '5000' });
    expect(item(c, 'Reboco')).toMatchObject({ quantidadeMedida: '1.5', saldo: '0', valorMedidoCentavos: '15002' });
    expect(c.valorMedidoCentavos).toBe('15002');
    // O registro estornado permanece, com valor e responsável.
    expect(c.medicoes[1]).toMatchObject({ valorCentavos: '5000', estornadoPorNome: 'Ana', motivoEstorno: 'Quantidade lançada no período errado.' });
  });

  it('não mede além do contratado, na API e no banco', async () => {
    const ativo = await contratoAtivo('Obra limite de medição');
    const alvenaria = item(ativo, 'Alvenaria');
    const acima = await post(`/contratos/${ativo.id}/medicoes`, { periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [{ contratoItemId: alvenaria.id, quantidade: '100.0001' }] });
    expect([acima.statusCode, erroDe(acima)]).toEqual([409, 'QUANTIDADE_ACIMA_DO_SALDO']);

    // Dois rascunhos que cabem sozinhos, mas não juntos.
    const corpo = { periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [{ contratoItemId: alvenaria.id, quantidade: '60' }] };
    await ok(post(`/contratos/${ativo.id}/medicoes`, corpo), 201);
    const comDois = await ok(post(`/contratos/${ativo.id}/medicoes`, corpo), 201);
    const [m1, m2] = comDois.medicoes;

    const depoisDaPrimeira = await ok(post(`/medicoes/${m1?.id}/aprovar`, { versao: m1?.versao, versaoContrato: comDois.versao }));
    // Com a versão antiga do contrato: precisa recarregar.
    const versaoAntiga = await post(`/medicoes/${m2?.id}/aprovar`, { versao: m2?.versao, versaoContrato: comDois.versao });
    expect([versaoAntiga.statusCode, erroDe(versaoAntiga)]).toEqual([409, 'CONTRATO_ALTERADO']);
    // Com a versão atual: o saldo é conferido de novo e não cabe.
    const semSaldo = await post(`/medicoes/${m2?.id}/aprovar`, { versao: m2?.versao, versaoContrato: depoisDaPrimeira.versao });
    expect([semSaldo.statusCode, erroDe(semSaldo)]).toEqual([409, 'QUANTIDADE_ACIMA_DO_SALDO']);
    // O banco repete a regra para quem aprovar direto.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update medicao set status = 'APROVADA', aprovado_por = $2, aprovado_em = now(), valor_centavos = 1 where id = $1`, [m2?.id, idAna]),
      ).rejects.toThrow(/quantidade acima do saldo contratado/);
    });
    expect(item(await ler(ativo.id), 'Alvenaria')).toMatchObject({ quantidadeMedida: '60', saldo: '40' });

    const vazia = await ok(post(`/contratos/${ativo.id}/medicoes`, { periodoInicio: '2026-04-01', periodoFim: '2026-04-30', itens: [] }), 201);
    const m3 = vazia.medicoes.at(-1);
    const aprovarVazia = await post(`/medicoes/${m3?.id}/aprovar`, { versao: m3?.versao, versaoContrato: vazia.versao });
    expect([aprovarVazia.statusCode, erroDe(aprovarVazia)]).toEqual([409, 'MEDICAO_VAZIA']);
  });

  it('duas aprovações simultâneas não medem além do contratado', async () => {
    const ativo = await contratoAtivo('Obra aprovação concorrente de medição');
    const alvenaria = item(ativo, 'Alvenaria');
    const corpo = { periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [{ contratoItemId: alvenaria.id, quantidade: '60' }] };
    await ok(post(`/contratos/${ativo.id}/medicoes`, corpo), 201);
    await ok(post(`/contratos/${ativo.id}/medicoes`, corpo), 201);
    const comTres = await ok(post(`/contratos/${ativo.id}/medicoes`, corpo), 201);

    const respostas = await Promise.all(comTres.medicoes.map((m) => post(`/medicoes/${m.id}/aprovar`, { versao: m.versao, versaoContrato: comTres.versao })));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    const final = await ler(ativo.id);
    expect(final.medicoes.filter((m) => m.status === 'APROVADA')).toHaveLength(1);
    expect(item(final, 'Alvenaria')).toMatchObject({ quantidadeMedida: '60', saldo: '40' });

    // A mesma medição aprovada duas vezes ao mesmo tempo: só uma vale.
    const restante = final.medicoes.find((m) => m.status === 'RASCUNHO');
    const ajustada = await ok(put(`/medicoes/${restante?.id}`, { versao: restante?.versao, periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [{ contratoItemId: alvenaria.id, quantidade: '40' }] }));
    const m = ajustada.medicoes.find((x) => x.id === restante?.id);
    const duplas = await Promise.all([1, 2, 3].map(() => post(`/medicoes/${m?.id}/aprovar`, { versao: m?.versao, versaoContrato: ajustada.versao })));
    expect(duplas.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect(item(await ler(ativo.id), 'Alvenaria')).toMatchObject({ quantidadeMedida: '100', saldo: '0' });
  });
});

describe('cobrança integrada ao financeiro', () => {
  it('gera documento a receber da medição aprovada, com cliente, obra, origem e valor da medição', async () => {
    const c = await medir(await contratoAtivo('Obra cobrança de medição'), { Alvenaria: '40', Reboco: '0.5' });
    const med = c.medicoes[0];
    expect(c.financeiro).toEqual({ medidoCentavos: '205001', documentadoCentavos: '0', recebidoCentavos: '0', saldoAReceberCentavos: '0', aDocumentarCentavos: '205001' });

    // As parcelas precisam somar exatamente o valor da medição.
    const somaErrada = await post(`/medicoes/${med?.id}/documento`, corpoCobranca('205000'));
    expect(somaErrada.statusCode).toBe(400);

    const corpo = { ...corpoCobranca('205001'), parcelas: [{ vencimento: FUTURO, valorCentavos: '100000' }, { vencimento: '2099-02-10', valorCentavos: '105001' }] };
    const r = await post(`/medicoes/${med?.id}/documento`, corpo);
    expect(r.statusCode, r.body).toBe(201);
    const doc = r.json() as DocumentoDetalhe;
    expect(doc).toMatchObject({
      natureza: 'RECEBER',
      status: 'ABERTO',
      parceiroId: cliente.id,
      parceiroNome: cliente.nome,
      obraId: c.obraId,
      pedidoId: null,
      medicaoId: med?.id,
      medicaoNumero: 1,
      contratoId: c.id,
      descricao: `Medição nº 1 — contrato ${c.numero}`,
      valorPrincipalCentavos: '205001',
    });
    expect(doc.parcelas.map((p) => p.valorCentavos)).toEqual(['100000', '105001']);

    // Reenvio idempotente; mesma chave com outro conteúdo é conflito.
    const reenvio = await post(`/medicoes/${med?.id}/documento`, corpo);
    expect(reenvio.statusCode).toBe(200);
    expect(reenvio.json()).toEqual(doc);
    const outroConteudo = await post(`/medicoes/${med?.id}/documento`, { ...corpo, competencia: '2026-05' });
    expect([outroConteudo.statusCode, erroDe(outroConteudo)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    // Um só documento ativo por medição.
    const segundo = await post(`/medicoes/${med?.id}/documento`, corpoCobranca('205001'));
    expect([segundo.statusCode, erroDe(segundo)]).toEqual([409, 'MEDICAO_JA_DOCUMENTADA']);

    // Recebimento parcial: medido, documentado, recebido e saldo são medidas distintas.
    const baixa = await post(`/parcelas/${doc.parcelas[0]?.id}/baixas`, { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '60000' });
    expect(baixa.statusCode, baixa.body).toBe(201);
    const depois = await ler(c.id);
    expect(depois.financeiro).toEqual({
      medidoCentavos: '205001',
      documentadoCentavos: '205001',
      recebidoCentavos: '60000',
      saldoAReceberCentavos: '145001',
      aDocumentarCentavos: '0',
    });
    expect(depois.medicoes[0]?.documento).toEqual({ id: doc.id, numero: doc.numero, status: 'PARCIAL', valorPrincipalCentavos: '205001', baixadoCentavos: '60000', saldoCentavos: '145001' });
    expect(depois.eventos.at(-1)?.tipo).toBe('DOCUMENTO_GERADO');
  });

  it('a origem faz parte da chave: mesma chave e mesmo corpo em outra medição é conflito', async () => {
    let c = await medir(await contratoAtivo('Obra origem na chave'), { Alvenaria: '10' });
    c = await medir(c, { Alvenaria: '10' });
    const [m1, m2] = c.medicoes;
    expect([m1?.valorCentavos, m2?.valorCentavos]).toEqual(['50000', '50000']);
    const corpo = corpoCobranca('50000');

    expect((await post(`/medicoes/${m1?.id}/documento`, corpo)).statusCode).toBe(201);
    // Conteúdo idêntico, mas a medição de origem é outra.
    const outraOrigem = await post(`/medicoes/${m2?.id}/documento`, corpo);
    expect([outraOrigem.statusCode, erroDe(outraOrigem)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    expect((await ler(c.id)).medicoes.map((m) => m.documento !== null)).toEqual([true, false]);

    // Reenvios simultâneos da mesma operação: um cria, os demais recuperam.
    const corpo2 = corpoCobranca('50000');
    const respostas = await Promise.all([1, 2, 3].map(() => post(`/medicoes/${m2?.id}/documento`, corpo2)));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    expect(new Set(respostas.map((r) => (r.json() as DocumentoDetalhe).id)).size).toBe(1);
    // Chaves diferentes ao mesmo tempo: só um documento ativo por medição.
    const c3 = await medir(await ler(c.id), { Alvenaria: '10' });
    const m3 = c3.medicoes.at(-1);
    const disputa = await Promise.all([1, 2, 3].map(() => post(`/medicoes/${m3?.id}/documento`, corpoCobranca('50000'))));
    expect(disputa.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
  });

  it('medição em rascunho ou sem valor faturável não gera documento', async () => {
    const ativo = await contratoAtivo('Obra sem valor faturável', {
      itens: [{ descricao: 'Serviço sem custo', unidade: 'un', quantidade: '10', precoUnitarioCentavos: '0' }],
    });
    const criada = await ok(
      post(`/contratos/${ativo.id}/medicoes`, { periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [{ contratoItemId: ativo.itens[0]?.id, quantidade: '5' }] }),
      201,
    );
    const rascunho = criada.medicoes[0];
    const emRascunho = await post(`/medicoes/${rascunho?.id}/documento`, corpoCobranca('1'));
    expect([emRascunho.statusCode, erroDe(emRascunho)]).toEqual([409, 'MEDICAO_NAO_APROVADA']);

    const aprovada = await ok(post(`/medicoes/${rascunho?.id}/aprovar`, { versao: rascunho?.versao, versaoContrato: criada.versao }));
    expect(aprovada.medicoes[0]).toMatchObject({ status: 'APROVADA', valorCentavos: '0' });
    const semValor = await post(`/medicoes/${rascunho?.id}/documento`, corpoCobranca('1'));
    expect([semValor.statusCode, erroDe(semValor)]).toEqual([409, 'MEDICAO_SEM_VALOR']);
    expect((await ler(ativo.id)).medicoes[0]?.documento).toBeNull();

    // O banco não aceita documento com valor diferente do da medição, nem de medição não aprovada.
    const c = await medir(await contratoAtivo('Obra documento direto no banco'), { Alvenaria: '10' });
    const med = c.medicoes[0];
    const inserir = (valor: number, chave: string) =>
      appDb.query(
        `insert into documento_financeiro (empresa_id, natureza, parceiro_id, obra_id, medicao_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
         values ($1, 'RECEBER', $2, $3, $4, 99501, 'Direto', '2026-04-01', '2026-04-01', $5, $6, 'x', $7)`,
        [empresaAna, cliente.id, c.obraId, med?.id, valor, chave, idAna],
      );
    await comoApp(idAna, empresaAna, async () => {
      await expect(inserir(49999, 'medicao-valor-errado')).rejects.toThrow(/valor difere do valor da medicao/);
    });
    // Lançamentos manuais continuam funcionando.
    const manual = await post('/documentos', {
      ...corpoCobranca('30000'),
      valorPrincipalCentavos: '30000',
      natureza: 'RECEBER',
      parceiroId: cliente.id,
      descricao: 'Lançamento manual a receber',
    });
    expect(manual.statusCode, manual.body).toBe(201);
    expect(manual.json()).toMatchObject({ medicaoId: null, contratoId: null });
  });
});

describe('estorno de medição, cancelamento e encerramento', () => {
  it('estorno integral cancela a cobrança sem baixa na mesma transação e recalcula os saldos', async () => {
    const c = await medir(await contratoAtivo('Obra estorno com cobrança'), { Alvenaria: '40' });
    const med = c.medicoes[0];
    const doc = (await post(`/medicoes/${med?.id}/documento`, corpoCobranca('200000'))).json() as DocumentoDetalhe;

    for (const motivo of ['', '  ', 'abc']) expect((await post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo })).statusCode).toBe(400);
    expect((await post(`/medicoes/${med?.id}/estornar`, { versao: 99, motivo: 'Versão antiga.' })).statusCode).toBe(409);

    const estornado = await ok(post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Medição lançada no contrato errado.' }));
    expect(estornado.medicoes[0]).toMatchObject({
      status: 'ESTORNADA',
      estornadoPorNome: 'Ana',
      motivoEstorno: 'Medição lançada no contrato errado.',
      valorCentavos: '200000', // o original permanece
      documento: null,
    });
    expect(estornado.medicoes[0]?.itens).toEqual(med?.itens);
    expect(item(estornado, 'Alvenaria')).toMatchObject({ quantidadeMedida: '0', saldo: '100', valorMedidoCentavos: '0' });
    expect(estornado.financeiro).toEqual({ medidoCentavos: '0', documentadoCentavos: '0', recebidoCentavos: '0', saldoAReceberCentavos: '0', aDocumentarCentavos: '0' });
    expect(estornado.eventos.at(-1)?.descricao).toContain(`Documento a receber nº ${doc.numero} cancelado`);

    // O documento foi cancelado junto, com motivo e histórico.
    const cancelado = (await pedir(app, 'GET', `${base()}/documentos/${doc.id}`, { cookie: ana.cookie })).json() as DocumentoDetalhe;
    expect(cancelado).toMatchObject({ status: 'CANCELADO', canceladoPorNome: 'Ana' });
    expect(cancelado.motivoCancelamento).toContain('Estorno da medição nº 1');
    expect(cancelado.eventos.at(-1)?.tipo).toBe('DOCUMENTO_CANCELADO');

    const duplicado = await post(`/medicoes/${med?.id}/estornar`, { versao: estornado.medicoes[0]?.versao, motivo: 'Estorno repetido.' });
    expect([duplicado.statusCode, erroDe(duplicado)]).toEqual([409, 'MEDICAO_JA_ESTORNADA']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update medicao set status = 'APROVADA', estornado_em = null, estornado_por = null, motivo_estorno = null where id = $1`, [med?.id])).rejects.toThrow(
        /estornada e imutavel/,
      );
    });
    // O saldo liberado pode ser medido de novo.
    expect(item(await medir(estornado, { Alvenaria: '100' }), 'Alvenaria')).toMatchObject({ quantidadeMedida: '100', saldo: '0' });
  });

  it('com baixa válida o estorno é bloqueado e nada muda; depois de estornar a baixa, pode', async () => {
    const c = await medir(await contratoAtivo('Obra estorno com recebimento'), { Alvenaria: '40' });
    const med = c.medicoes[0];
    const doc = (await post(`/medicoes/${med?.id}/documento`, corpoCobranca('200000'))).json() as DocumentoDetalhe;
    const comBaixa = (
      await post(`/parcelas/${doc.parcelas[0]?.id}/baixas`, { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '50000' })
    ).json() as DocumentoDetalhe;
    const antes = await ler(c.id);

    const bloqueado = await post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Tentativa com recebimento.' });
    expect([bloqueado.statusCode, erroDe(bloqueado)]).toEqual([409, 'MEDICAO_COM_RECEBIMENTO']);
    expect((bloqueado.json() as ErroResposta).mensagem).toContain(`documento nº ${doc.numero}`);
    // Nada foi desfeito: medição, documento e recebimento continuam como estavam.
    expect(await ler(c.id)).toEqual(antes);
    expect((await pedir(app, 'GET', `${base()}/documentos/${doc.id}`, { cookie: ana.cookie })).json()).toEqual(comBaixa);
    // O banco também não deixa estornar com documento ativo.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update medicao set status = 'ESTORNADA', estornado_por = $2, estornado_em = now(), motivo_estorno = 'direto no banco' where id = $1`, [med?.id, idAna]),
      ).rejects.toThrow(/possui documento financeiro ativo/);
    });

    // Estornada a baixa no financeiro, o estorno da medição passa e cancela o documento.
    const semBaixa = await post(`/baixas/${comBaixa.parcelas[0]?.baixas[0]?.id}/estornar`, { versao: comBaixa.versao, motivo: 'Recebimento lançado por engano.' });
    expect(semBaixa.statusCode).toBe(200);
    const estornado = await ok(post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Agora sem recebimento.' }));
    expect(estornado.medicoes[0]?.status).toBe('ESTORNADA');
    expect(((await pedir(app, 'GET', `${base()}/documentos/${doc.id}`, { cookie: ana.cookie })).json() as DocumentoDetalhe).status).toBe('CANCELADO');
  });

  it('contrato só é cancelado sem medição aprovada válida e sem documento ativo', async () => {
    const ativo = await contratoAtivo('Obra cancelamento de contrato');
    for (const motivo of ['', 'abc']) expect((await post(`/contratos/${ativo.id}/cancelar`, { versao: ativo.versao, motivo })).statusCode).toBe(400);

    const comMedicao = await medir(ativo, { Alvenaria: '10' });
    expect(comMedicao.podeCancelar).toBe(false);
    const bloqueado = await post(`/contratos/${ativo.id}/cancelar`, { versao: comMedicao.versao, motivo: 'Cliente desistiu.' });
    expect([bloqueado.statusCode, erroDe(bloqueado)]).toEqual([409, 'CONTRATO_COM_MEDICAO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update contrato set status = 'CANCELADO', cancelado_por = $2, cancelado_em = now(), motivo_cancelamento = 'direto no banco' where id = $1`, [ativo.id, idAna]),
      ).rejects.toThrow(/possui medicao aprovada/);
    });

    // Estornada a medição, o contrato pode ser cancelado; tudo permanece no histórico.
    const med = comMedicao.medicoes[0];
    const semMedicao = await ok(post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Preparando o cancelamento.' }));
    expect(semMedicao.podeCancelar).toBe(true);
    const cancelado = await ok(post(`/contratos/${ativo.id}/cancelar`, { versao: semMedicao.versao, motivo: 'Cliente desistiu da obra.' }));
    expect(cancelado).toMatchObject({ status: 'CANCELADO', canceladoPorNome: 'Ana', motivoCancelamento: 'Cliente desistiu da obra.', podeCancelar: false });
    expect(cancelado.medicoes).toHaveLength(1);
    expect(cancelado.itens).toHaveLength(2);

    // Cancelado, não aceita mais nada.
    const tentativas = [
      await post(`/contratos/${ativo.id}/aditivos`, { motivo: 'Aditivo tardio.', alteracoes: [], novosItens: [] }),
      await post(`/contratos/${ativo.id}/medicoes`, { periodoInicio: '2026-03-01', periodoFim: '2026-03-31', itens: [] }),
      await post(`/contratos/${ativo.id}/encerrar`, { versao: cancelado.versao }),
    ];
    for (const t of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([409, 'CONTRATO_NAO_ATIVO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update contrato set objeto = 'x' where id = $1`, [ativo.id])).rejects.toThrow(/encerrado ou cancelado e imutavel/);
    });
  });

  it('encerramento exige execução integral e nenhum rascunho; cobranças abertas seguem no financeiro', async () => {
    let c = await contratoAtivo('Obra encerramento');
    const incompleto = await post(`/contratos/${c.id}/encerrar`, { versao: c.versao });
    expect([incompleto.statusCode, erroDe(incompleto)]).toEqual([409, 'EXECUCAO_INCOMPLETA']);
    expect((incompleto.json() as ErroResposta).mensagem).toContain('Alvenaria');

    c = await medir(c, { Alvenaria: '100', Reboco: '1' });
    expect(c.podeEncerrar).toBe(false); // falta 0,5 de reboco
    const med = c.medicoes[0];
    const doc = (await post(`/medicoes/${med?.id}/documento`, corpoCobranca(med?.valorCentavos ?? '0'))).json() as DocumentoDetalhe;

    // Um rascunho de medição também impede o encerramento.
    const comRascunho = await ok(
      post(`/contratos/${c.id}/medicoes`, { periodoInicio: '2026-04-01', periodoFim: '2026-04-30', itens: [{ contratoItemId: item(c, 'Reboco').id, quantidade: '0.5' }] }),
      201,
    );
    const rascunho = comRascunho.medicoes.at(-1);
    const comPendencia = await post(`/contratos/${c.id}/encerrar`, { versao: comRascunho.versao });
    expect([comPendencia.statusCode, erroDe(comPendencia)]).toEqual([409, 'CONTRATO_COM_RASCUNHO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update contrato set status = 'ENCERRADO', encerrado_por = $2, encerrado_em = now() where id = $1`, [c.id, idAna])).rejects.toThrow(
        /em rascunho|execucao incompleta/,
      );
    });

    const completo = await ok(post(`/medicoes/${rascunho?.id}/aprovar`, { versao: rascunho?.versao, versaoContrato: comRascunho.versao }));
    expect(completo.podeEncerrar).toBe(true);
    expect(completo.itens.map((i) => i.saldo)).toEqual(['0', '0']);
    expect((await post(`/contratos/${c.id}/encerrar`, { versao: 1 })).statusCode).toBe(409);

    const encerrado = await ok(post(`/contratos/${c.id}/encerrar`, { versao: completo.versao }));
    expect(encerrado).toMatchObject({ status: 'ENCERRADO', encerradoPorNome: 'Ana', podeEncerrar: false, podeCancelar: false });
    expect(encerrado.encerradoEm).not.toBeNull();
    // 100 x 50,00 + 1,5 x 100,01: medido igual ao contratado.
    expect(encerrado.valorMedidoCentavos).toBe('515002');
    expect(encerrado.valorMedidoCentavos).toBe(encerrado.valorVigenteCentavos);

    // A cobrança aberta continua acompanhada no financeiro, e pode ser recebida.
    expect(encerrado.financeiro).toMatchObject({ documentadoCentavos: doc.valorPrincipalCentavos, recebidoCentavos: '0', saldoAReceberCentavos: doc.valorPrincipalCentavos });
    const baixa = await post(`/parcelas/${doc.parcelas[0]?.id}/baixas`, { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '10000' });
    expect(baixa.statusCode).toBe(201);
    expect((await ler(c.id)).financeiro.recebidoCentavos).toBe('10000');

    // Encerrado, a obra pode receber um novo contrato.
    expect((await post(`/obras/${c.obraId}/contratos`, corpoContrato())).statusCode).toBe(201);
    const estorno = await post(`/medicoes/${med?.id}/estornar`, { versao: (await ler(c.id)).medicoes[0]?.versao, motivo: 'Estorno depois de encerrado.' });
    expect([estorno.statusCode, erroDe(estorno)]).toEqual([409, 'CONTRATO_NAO_ATIVO']);
  });
});

describe('permissões e isolamento em contratos', () => {
  it('MEMBRO consulta e não altera nada', async () => {
    const obraId = await novaObra('Obra membro sem contrato');
    const c = await medir(await contratoAtivo('Obra permissões de contrato'), { Alvenaria: '10' });
    const med = c.medicoes[0];
    const comAditivo = await ok(post(`/contratos/${c.id}/aditivos`, { motivo: 'Aditivo para o teste.', alteracoes: [{ contratoItemId: item(c, 'Alvenaria').id, deltaQuantidade: '5' }], novosItens: [] }), 201);
    const adt = comAditivo.aditivos[0];
    const comRascunho = await ok(post(`/contratos/${c.id}/medicoes`, { periodoInicio: '2026-04-01', periodoFim: '2026-04-30', itens: [{ contratoItemId: item(c, 'Alvenaria').id, quantidade: '5' }] }), 201);
    const rascunho = comRascunho.medicoes.at(-1);

    expect(await ler(c.id, marcos.cookie)).toEqual({ ...comRascunho, papel: 'MEMBRO' });
    const lista = await pedir(app, 'GET', `${base()}/obras/${c.obraId}/contratos`, { cookie: marcos.cookie });
    expect((lista.json() as ContratosDaObra).papel).toBe('MEMBRO');

    const m = marcos.cookie;
    const periodo = { periodoInicio: '2026-04-01', periodoFim: '2026-04-30', itens: [] };
    const tentativas = [
      await post(`/obras/${obraId}/contratos`, corpoContrato(), m),
      await put(`/contratos/${c.id}`, { ...corpoContrato(), versao: comRascunho.versao }, m),
      await post(`/contratos/${c.id}/aprovar`, { versao: comRascunho.versao }, m),
      await post(`/contratos/${c.id}/cancelar`, { versao: comRascunho.versao, motivo: 'Tentativa do membro.' }, m),
      await post(`/contratos/${c.id}/encerrar`, { versao: comRascunho.versao }, m),
      await post(`/contratos/${c.id}/aditivos`, { motivo: 'Aditivo do membro.', alteracoes: [], novosItens: [] }, m),
      await put(`/aditivos/${adt?.id}`, { versao: adt?.versao, motivo: 'Edição do membro.', alteracoes: [], novosItens: [] }, m),
      await post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: comRascunho.versao }, m),
      await post(`/contratos/${c.id}/medicoes`, periodo, m),
      await put(`/medicoes/${rascunho?.id}`, { ...periodo, versao: rascunho?.versao }, m),
      await post(`/medicoes/${rascunho?.id}/aprovar`, { versao: rascunho?.versao, versaoContrato: comRascunho.versao }, m),
      await post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Estorno do membro.' }, m),
      await post(`/medicoes/${med?.id}/documento`, corpoCobranca('50000'), m),
    ];
    for (const t of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([403, 'SEM_PERMISSAO']);
    expect(await ler(c.id)).toEqual(comRascunho);

    // O banco repete a regra: MEMBRO lê, mas não escreve.
    await comoApp(idMarcos, empresaAna, async () => {
      expect((await appDb.query('select 1 from contrato where id = $1', [c.id])).rowCount).toBe(1);
      expect((await appDb.query('select 1 from medicao where contrato_id = $1', [c.id])).rowCount).toBe(2);
      expect((await appDb.query(`update contrato set versao = versao + 1 where id = $1`, [c.id])).rowCount).toBe(0);
      expect((await appDb.query(`update medicao set observacoes = 'x' where id = $1`, [rascunho?.id])).rowCount).toBe(0);
      expect((await appDb.query(`delete from medicao_item where medicao_id = $1`, [rascunho?.id])).rowCount).toBe(0);
    });
    await comoApp(idMarcos, empresaAna, async () => {
      await expect(
        appDb.query(`insert into medicao (empresa_id, contrato_id, obra_id, cliente_id, numero, periodo_inicio, periodo_fim, criado_por, atualizado_por) values ($1, $2, $3, $4, 90, '2026-05-01', '2026-05-31', $5, $5)`, [empresaAna, c.id, c.obraId, cliente.id, idMarcos]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('outra empresa não lê nem altera contratos, aditivos e medições, por nenhuma rota', async () => {
    const c = await medir(await contratoAtivo('Obra sigilosa de contrato'), { Alvenaria: '10' });
    const med = c.medicoes[0];
    const comAditivo = await ok(post(`/contratos/${c.id}/aditivos`, { motivo: 'Aditivo sigiloso.', alteracoes: [{ contratoItemId: item(c, 'Alvenaria').id, deltaQuantidade: '5' }], novosItens: [] }), 201);
    const adt = comAditivo.aditivos[0];
    const b = bruno.cookie;

    const tentativas = [];
    for (const empresa of [empresaAna, empresaBruno]) {
      tentativas.push(
        await pedir(app, 'GET', `${base(empresa)}/contratos/${c.id}`, { cookie: b }),
        await pedir(app, 'GET', `${base(empresa)}/obras/${c.obraId}/contratos`, { cookie: b }),
        await post(`/obras/${c.obraId}/contratos`, corpoContrato(), b, empresa),
        await put(`/contratos/${c.id}`, { ...corpoContrato(), versao: comAditivo.versao }, b, empresa),
        await post(`/contratos/${c.id}/cancelar`, { versao: comAditivo.versao, motivo: 'Tentativa de outra empresa.' }, b, empresa),
        await post(`/contratos/${c.id}/aditivos`, { motivo: 'Aditivo intruso.', alteracoes: [], novosItens: [] }, b, empresa),
        await post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: comAditivo.versao }, b, empresa),
        await post(`/contratos/${c.id}/medicoes`, { periodoInicio: '2026-04-01', periodoFim: '2026-04-30', itens: [] }, b, empresa),
        await post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Estorno intruso.' }, b, empresa),
        await post(`/medicoes/${med?.id}/documento`, corpoCobranca('50000'), b, empresa),
      );
    }
    for (const [i, t] of tentativas.entries()) {
      expect(t.statusCode, `tentativa ${i}: ${t.body}`).toBe(404);
      expect(t.body).not.toContain('Alvenaria');
    }
    expect(await ler(c.id)).toEqual(comAditivo);

    // Cliente de outra empresa não entra em contrato daqui.
    const clienteBruno = await criar<Parceiro>('/parceiros', { nome: 'Cliente do Bruno', ehFornecedor: false, ehCliente: true }, b, empresaBruno);
    const obraId = await novaObra('Obra com cliente alheio');
    expect((await post(`/obras/${obraId}/contratos`, corpoContrato({ clienteId: clienteBruno.id }))).statusCode).toBe(404);
  });

  it('o banco isola as tabelas de contratos e recusa vínculos cruzados', async () => {
    const a = await medir(await contratoAtivo('Obra vínculos de contrato A'), { Alvenaria: '10' });
    const outro = await contratoAtivo('Obra vínculos de contrato B');
    const comRascunho = await ok(post(`/contratos/${a.id}/medicoes`, { periodoInicio: '2026-04-01', periodoFim: '2026-04-30', itens: [] }), 201);
    const rascunho = comRascunho.medicoes.at(-1);
    const comAditivo = await ok(post(`/contratos/${a.id}/aditivos`, { motivo: 'Aditivo para vínculos.', alteracoes: [], novosItens: [] }), 201);
    const adt = comAditivo.aditivos[0];

    await comoApp(idBruno, empresaAna, async () => {
      for (const tabela of ['contrato', 'contrato_item', 'aditivo', 'aditivo_alteracao', 'medicao', 'medicao_item', 'contrato_evento']) {
        expect((await appDb.query(`select 1 from ${tabela}`)).rowCount, tabela).toBe(0);
      }
    });

    const cruzados: [string, unknown[], RegExp][] = [
      // Item de medição apontando para item de outro contrato.
      [`insert into medicao_item (empresa_id, contrato_id, medicao_id, contrato_item_id, quantidade) values ($1, $2, $3, $4, 1)`, [empresaAna, a.id, rascunho?.id, outro.itens[0]?.id], /medicao_item_contrato_item_fk/],
      // Item de medição pendurado em medição de outro contrato.
      [`insert into medicao_item (empresa_id, contrato_id, medicao_id, contrato_item_id, quantidade) values ($1, $2, $3, $4, 1)`, [empresaAna, outro.id, rascunho?.id, outro.itens[0]?.id], /medicao_item_medicao_fk/],
      // Alteração de aditivo em item de outro contrato.
      [`insert into aditivo_alteracao (empresa_id, contrato_id, aditivo_id, contrato_item_id, delta_quantidade) values ($1, $2, $3, $4, 1)`, [empresaAna, a.id, adt?.id, outro.itens[0]?.id], /aditivo_alteracao_item_fk/],
      // Medição com obra que não é a do contrato.
      [
        `insert into medicao (empresa_id, contrato_id, obra_id, cliente_id, numero, periodo_inicio, periodo_fim, criado_por, atualizado_por) values ($1, $2, $3, $4, 91, '2026-05-01', '2026-05-31', $5, $5)`,
        [empresaAna, a.id, outro.obraId, cliente.id, idAna],
        /medicao_contrato_fk/,
      ],
      // Documento de medição com obra diferente da medição.
      [
        `insert into documento_financeiro (empresa_id, natureza, parceiro_id, obra_id, medicao_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
         values ($1, 'RECEBER', $2, $3, $4, 99601, 'Cruzado', '2026-04-01', '2026-04-01', 50000, 'cruzado-medicao', 'x', $5)`,
        [empresaAna, cliente.id, outro.obraId, a.medicoes[0]?.id, idAna],
        /documento_medicao_fk/,
      ],
    ];
    for (const [comando, parametros, erro] of cruzados) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, parametros), comando).rejects.toThrow(erro);
      });
    }
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        appDb.query(`insert into contrato_evento (empresa_id, contrato_id, tipo, descricao, usuario_id) values ($1, $2, 'X', 'Intruso', $3)`, [empresaAna, a.id, idBruno]),
      ).rejects.toThrow(/row-level security/);
    });
    for (const comando of [`delete from contrato_evento where contrato_id = $1`, `update contrato_evento set descricao = 'x' where contrato_id = $1`]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [a.id])).rejects.toThrow(/permission denied/);
      });
    }
  });
});

describe('correção: efeito histórico dos aditivos', () => {
  const aditivar = async (c: ContratoDetalhe, delta: string): Promise<ContratoDetalhe> => {
    const comRascunho = await ok(
      post(`/contratos/${c.id}/aditivos`, { motivo: `Alteração de ${delta} no reboco.`, alteracoes: [{ contratoItemId: item(c, 'Reboco').id, deltaQuantidade: delta }], novosItens: [] }),
      201,
    );
    const adt = comRascunho.aditivos.at(-1);
    return ok(post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: comRascunho.versao }));
  };
  const efeitos = (c: ContratoDetalhe) => c.aditivos.map((a) => a.deltaValorCentavos);

  it('regressão obrigatória: o efeito de um aditivo aprovado não muda com os aditivos seguintes', async () => {
    // Base: 1,5 x 10001 centavos = 15002.
    let c = await contratoAtivo('Obra histórico de aditivos', { itens: [ITENS[1]] });
    expect(c.valorBaseCentavos).toBe('15002');

    // Primeiro acréscimo de 0,5: 2,0 x 10001 = 20002; efeito de 5000.
    c = await aditivar(c, '0.5');
    expect(efeitos(c)).toEqual(['5000']);

    // Segundo acréscimo de 0,5: 2,5 x 10001 = 25002,5 -> 25003; efeito de 5001.
    c = await aditivar(c, '0.5');
    expect(efeitos(c)).toEqual(['5000', '5001']);
    expect(BigInt(c.valorBaseCentavos) + 5000n + 5001n).toBe(25003n);
    expect(c.valorVigenteCentavos).toBe('25003');

    // Uma redução posterior também não reescreve os anteriores; o rascunho mostra a prévia.
    const comRascunho = await ok(
      post(`/contratos/${c.id}/aditivos`, { motivo: 'Redução de meio metro.', alteracoes: [{ contratoItemId: item(c, 'Reboco').id, deltaQuantidade: '-0.5' }], novosItens: [] }),
      201,
    );
    expect(efeitos(comRascunho)).toEqual(['5000', '5001', '-5001']);
    const adt = comRascunho.aditivos.at(-1);
    c = await ok(post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: comRascunho.versao }));
    expect(efeitos(c)).toEqual(['5000', '5001', '-5001']);
    expect(c.valorVigenteCentavos).toBe('20002');
    expect(efeitos(c).reduce((soma, e) => soma + BigInt(e), BigInt(c.valorBaseCentavos))).toBe(20002n);

    // O efeito fica gravado na aprovação e não pode ser reescrito.
    const consulta = 'select delta_valor_centavos::text as efeito from aditivo where contrato_id = $1 order by numero';
    const lidos = (linhas: { efeito: string }[]) => linhas.map((l) => l.efeito);
    await comoApp(idAna, empresaAna, async () => {
      expect(lidos((await appDb.query(consulta, [c.id])).rows)).toEqual(['5000', '5001', '-5001']);
      await expect(appDb.query('update aditivo set delta_valor_centavos = 1 where id = $1', [c.aditivos[0]?.id])).rejects.toThrow(/imutavel/);
    });

    // Registros anteriores à correção: a migração reconstrói o efeito em ordem cronológica.
    // Aqui o mesmo comando da migração é reaplicado sobre efeitos zerados, e desfeito ao final.
    const migracao = readFileSync(new URL('../drizzle/0015_contratos_rascunhos_seguranca.sql', import.meta.url), 'utf8');
    const reconstrucao = migracao.split('--> statement-breakpoint').find((trecho) => trecho.includes('UPDATE "aditivo" a SET "delta_valor_centavos"'));
    expect(reconstrucao).toBeDefined();
    const migrador = new pg.Client({ connectionString: config.urlMigrador() });
    await migrador.connect();
    try {
      await migrador.query('BEGIN');
      await migrador.query('ALTER TABLE aditivo DISABLE TRIGGER aditivo_protege');
      await migrador.query('update aditivo set delta_valor_centavos = 0 where contrato_id = $1', [c.id]);
      await migrador.query(reconstrucao ?? '');
      expect(lidos((await migrador.query(consulta, [c.id])).rows)).toEqual(['5000', '5001', '-5001']);
    } finally {
      await migrador.query('ROLLBACK');
      await migrador.end();
    }
  });

  it('itens novos e alterações somam no efeito gravado; base mais efeitos é o valor vigente', async () => {
    let c = await contratoAtivo('Obra efeito com item novo');
    const comRascunho = await ok(
      post(`/contratos/${c.id}/aditivos`, {
        motivo: 'Pintura e mais reboco.',
        alteracoes: [{ contratoItemId: item(c, 'Reboco').id, deltaQuantidade: '0.5' }],
        novosItens: [{ descricao: 'Pintura', unidade: 'm²', quantidade: '1.5', precoUnitarioCentavos: '10001' }],
      }),
      201,
    );
    const adt = comRascunho.aditivos[0];
    c = await ok(post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: comRascunho.versao }));
    // Reboco 1,5 -> 2,0: +5000. Pintura: 15002.
    expect(efeitos(c)).toEqual(['20002']);
    c = await aditivar(c, '0.5');
    expect(efeitos(c)).toEqual(['20002', '5001']);
    expect(efeitos(c).reduce((soma, e) => soma + BigInt(e), BigInt(c.valorBaseCentavos)).toString()).toBe(c.valorVigenteCentavos);
  });
});

describe('correção: cancelamento de rascunhos', () => {
  it('dois rascunhos de medição: o primeiro aprovado, cobrado e quitado; o segundo cancelado; contrato encerrado', async () => {
    let c = await contratoAtivo('Obra cancelamento de rascunho de medição');
    const periodo = { periodoInicio: '2026-03-01', periodoFim: '2026-03-31' };
    c = await ok(
      post(`/contratos/${c.id}/medicoes`, { ...periodo, itens: [{ contratoItemId: item(c, 'Alvenaria').id, quantidade: '100' }, { contratoItemId: item(c, 'Reboco').id, quantidade: '1.5' }] }),
      201,
    );
    c = await ok(post(`/contratos/${c.id}/medicoes`, { ...periodo, observacoes: 'Duplicada por engano.', itens: [{ contratoItemId: item(c, 'Alvenaria').id, quantidade: '10' }] }), 201);
    const [primeira, segunda] = c.medicoes;

    c = await ok(post(`/medicoes/${primeira?.id}/aprovar`, { versao: primeira?.versao, versaoContrato: c.versao }));
    const doc = (await post(`/medicoes/${primeira?.id}/documento`, corpoCobranca('515002'))).json() as DocumentoDetalhe;
    const quitado = await post(`/parcelas/${doc.parcelas[0]?.id}/baixas`, { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: '515002' });
    expect(quitado.statusCode, quitado.body).toBe(201);
    const documentoQuitado = quitado.json() as DocumentoDetalhe;
    expect(documentoQuitado.status).toBe('QUITADO');

    // Execução integral, mas o rascunho que sobrou impede o encerramento.
    let antes = await ler(c.id);
    expect(antes.itens.map((i) => i.saldo)).toEqual(['0', '0']);
    expect(antes.podeEncerrar).toBe(false);
    const preso = await post(`/contratos/${c.id}/encerrar`, { versao: antes.versao });
    expect([preso.statusCode, erroDe(preso)]).toEqual([409, 'CONTRATO_COM_RASCUNHO']);

    // Cancelar exige ADMIN, motivo e a versão atual; outra empresa nem enxerga.
    const url = `/medicoes/${segunda?.id}/cancelar`;
    const doMembro = await post(url, { versao: segunda?.versao, motivo: 'Tentativa do membro.' }, marcos.cookie);
    expect([doMembro.statusCode, erroDe(doMembro)]).toEqual([403, 'SEM_PERMISSAO']);
    expect((await post(url, { versao: segunda?.versao, motivo: 'Tentativa de fora.' }, bruno.cookie, empresaBruno)).statusCode).toBe(404);
    for (const motivo of [undefined, '', 'abc']) expect((await post(url, { versao: segunda?.versao, motivo })).statusCode).toBe(400);
    const editada = await ok(put(`/medicoes/${segunda?.id}`, { ...periodo, versao: segunda?.versao, itens: [] }));
    const versaoAntiga = await post(url, { versao: segunda?.versao, motivo: 'Com versão antiga.' });
    expect([versaoAntiga.statusCode, erroDe(versaoAntiga)]).toEqual([409, 'VERSAO_DESATUALIZADA']);
    antes = await ler(c.id);
    expect(antes).toEqual(editada);

    const cancelada = await ok(post(url, { versao: antes.medicoes[1]?.versao, motivo: 'Medição lançada em duplicidade.' }));
    expect(cancelada.medicoes[1]).toMatchObject({
      numero: 2,
      status: 'CANCELADA',
      canceladoPorNome: 'Ana',
      motivoCancelamento: 'Medição lançada em duplicidade.',
      aprovadoEm: null,
      documento: null,
    });
    expect(cancelada.medicoes[1]?.canceladoEm).not.toBeNull();
    expect(cancelada.eventos.at(-1)).toMatchObject({ tipo: 'MEDICAO_CANCELADA', usuarioNome: 'Ana' });
    expect(cancelada.eventos.at(-1)?.descricao).toContain('Medição lançada em duplicidade.');

    // Nada do que é legítimo mudou: medição aprovada, itens, valores, cobrança e recebimento.
    expect(cancelada.medicoes[0]).toEqual(antes.medicoes[0]);
    expect(cancelada.itens).toEqual(antes.itens);
    expect(cancelada.financeiro).toEqual(antes.financeiro);
    expect(cancelada.financeiro).toMatchObject({ medidoCentavos: '515002', documentadoCentavos: '515002', recebidoCentavos: '515002', saldoAReceberCentavos: '0' });
    expect((await pedir(app, 'GET', `${base()}/documentos/${doc.id}`, { cookie: ana.cookie })).json()).toEqual(documentoQuitado);

    // Cancelada, é imutável por todas as rotas e no banco.
    const med = cancelada.medicoes[1];
    const tentativas: [Awaited<ReturnType<typeof post>>, string][] = [
      [await put(`/medicoes/${med?.id}`, { ...periodo, versao: med?.versao, itens: [] }), 'MEDICAO_NAO_EDITAVEL'],
      [await post(`/medicoes/${med?.id}/aprovar`, { versao: med?.versao, versaoContrato: cancelada.versao }), 'MEDICAO_NAO_EDITAVEL'],
      [await post(url, { versao: med?.versao, motivo: 'Cancelar de novo.' }), 'MEDICAO_NAO_RASCUNHO'],
      [await post(`/medicoes/${med?.id}/estornar`, { versao: med?.versao, motivo: 'Estornar cancelada.' }), 'MEDICAO_NAO_APROVADA'],
      [await post(`/medicoes/${med?.id}/documento`, corpoCobranca('1000')), 'MEDICAO_NAO_APROVADA'],
      // Medição aprovada não se cancela: o caminho dela é o estorno.
      [await post(`/medicoes/${primeira?.id}/cancelar`, { versao: cancelada.medicoes[0]?.versao, motivo: 'Cancelar aprovada.' }), 'MEDICAO_NAO_RASCUNHO'],
    ];
    for (const [t, codigo] of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([409, codigo]);
    for (const sqlTexto of [
      `update medicao set observacoes = 'x' where id = $1`,
      `update medicao set status = 'RASCUNHO', cancelado_por = null, cancelado_em = null, motivo_cancelamento = null where id = $1`,
      `insert into medicao_item (empresa_id, contrato_id, medicao_id, contrato_item_id, quantidade) select empresa_id, contrato_id, id, '${item(cancelada, 'Alvenaria').id}', 1 from medicao where id = $1`,
    ]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(sqlTexto, [med?.id])).rejects.toThrow(/imutavel/);
      });
    }
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update medicao set status = 'CANCELADA', cancelado_por = $2, cancelado_em = now(), motivo_cancelamento = 'direto no banco' where id = $1`, [primeira?.id, idAna]),
      ).rejects.toThrow(/imutavel/);
    });
    // Cancelamento sem responsável, data ou motivo não passa pelo banco.
    await comoApp(idAna, empresaAna, async () => {
      const outra = await appDb.query(
        `insert into medicao (empresa_id, contrato_id, obra_id, cliente_id, numero, periodo_inicio, periodo_fim, criado_por, atualizado_por) values ($1, $2, $3, $4, 90, '2026-05-01', '2026-05-31', $5, $5) returning id`,
        [empresaAna, c.id, c.obraId, cliente.id, idAna],
      );
      await expect(appDb.query(`update medicao set status = 'CANCELADA' where id = $1`, [outra.rows[0].id])).rejects.toThrow(/medicao_situacao_coerente/);
    });
    expect(await ler(c.id)).toEqual(cancelada);

    // O rascunho cancelado não bloqueia o encerramento; o recebimento continua lá.
    expect(cancelada.podeEncerrar).toBe(true);
    const encerrado = await ok(post(`/contratos/${c.id}/encerrar`, { versao: cancelada.versao }));
    expect(encerrado.status).toBe('ENCERRADO');
    expect(encerrado.medicoes.map((m) => m.status)).toEqual(['APROVADA', 'CANCELADA']);
    expect(encerrado.financeiro).toEqual(antes.financeiro);
  });

  it('cancela rascunho de aditivo: fica no histórico, não entra nos cálculos e não bloqueia outro aditivo nem o encerramento', async () => {
    let c = await contratoAtivo('Obra cancelamento de rascunho de aditivo');
    const conteudo = {
      motivo: 'Cliente pediu pintura e mais alvenaria.',
      alteracoes: [{ contratoItemId: item(c, 'Alvenaria').id, deltaQuantidade: '5' }],
      novosItens: [{ descricao: 'Pintura', unidade: 'm²', quantidade: '10', precoUnitarioCentavos: '2000' }],
    };
    c = await ok(post(`/contratos/${c.id}/aditivos`, conteudo), 201);
    const rascunho = c.aditivos[0];
    const bloqueado = await post(`/contratos/${c.id}/aditivos`, conteudo);
    expect([bloqueado.statusCode, erroDe(bloqueado)]).toEqual([409, 'ADITIVO_RASCUNHO_EXISTENTE']);

    const url = `/aditivos/${rascunho?.id}/cancelar`;
    const doMembro = await post(url, { versao: rascunho?.versao, motivo: 'Tentativa do membro.' }, marcos.cookie);
    expect([doMembro.statusCode, erroDe(doMembro)]).toEqual([403, 'SEM_PERMISSAO']);
    expect((await post(url, { versao: rascunho?.versao, motivo: 'Tentativa de fora.' }, bruno.cookie, empresaBruno)).statusCode).toBe(404);
    for (const motivo of [undefined, '', 'abc']) expect((await post(url, { versao: rascunho?.versao, motivo })).statusCode).toBe(400);
    const editado = await ok(put(`/aditivos/${rascunho?.id}`, { ...conteudo, versao: rascunho?.versao }));
    const versaoAntiga = await post(url, { versao: rascunho?.versao, motivo: 'Com versão antiga.' });
    expect([versaoAntiga.statusCode, erroDe(versaoAntiga)]).toEqual([409, 'VERSAO_DESATUALIZADA']);
    expect(await ler(c.id)).toEqual(editado);

    const cancelado = await ok(post(url, { versao: editado.aditivos[0]?.versao, motivo: 'Cliente desistiu da pintura.' }));
    const adt = cancelado.aditivos[0];
    expect(adt).toMatchObject({ numero: 1, status: 'CANCELADO', canceladoPorNome: 'Ana', motivoCancelamento: 'Cliente desistiu da pintura.', aprovadoEm: null });
    expect(adt?.canceladoEm).not.toBeNull();
    // O conteúdo fica visível no histórico do aditivo.
    expect(adt?.alteracoes).toEqual([{ contratoItemId: item(c, 'Alvenaria').id, descricao: 'Alvenaria', unidade: 'm²', deltaQuantidade: '5' }]);
    expect(adt?.novosItens.map((n) => n.descricao)).toEqual(['Pintura']);
    expect(cancelado.eventos.at(-1)).toMatchObject({ tipo: 'ADITIVO_CANCELADO', usuarioNome: 'Ana' });
    // Mas não entra nos cálculos vigentes.
    expect(quadro(cancelado)).toEqual([
      ['Alvenaria', '100', '100', '0', '100'],
      ['Reboco', '1.5', '1.5', '0', '1.5'],
    ]);
    expect(cancelado.valorVigenteCentavos).toBe('515002');

    // Imutável por todas as rotas e no banco.
    const tentativas: [Awaited<ReturnType<typeof post>>, string][] = [
      [await put(`/aditivos/${adt?.id}`, { ...conteudo, versao: adt?.versao }), 'ADITIVO_NAO_EDITAVEL'],
      [await post(`/aditivos/${adt?.id}/aprovar`, { versao: adt?.versao, versaoContrato: cancelado.versao }), 'ADITIVO_NAO_EDITAVEL'],
      [await post(url, { versao: adt?.versao, motivo: 'Cancelar de novo.' }), 'ADITIVO_NAO_RASCUNHO'],
    ];
    for (const [t, codigo] of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([409, codigo]);
    for (const sqlTexto of [
      `update aditivo set motivo = 'outro motivo' where id = $1`,
      `update aditivo set status = 'RASCUNHO', cancelado_por = null, cancelado_em = null, motivo_cancelamento = null where id = $1`,
      `delete from aditivo_alteracao where aditivo_id = $1`,
      `update contrato_item set quantidade = 99 where aditivo_id = $1`,
    ]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(sqlTexto, [adt?.id])).rejects.toThrow(/imutavel/);
      });
    }
    expect(await ler(c.id)).toEqual(cancelado);

    // Não bloqueia outro aditivo: o seguinte recebe o número 2 e pode ser aprovado.
    let comOutro = await ok(post(`/contratos/${c.id}/aditivos`, { motivo: 'Mais dez metros de alvenaria.', alteracoes: [{ contratoItemId: item(c, 'Alvenaria').id, deltaQuantidade: '10' }], novosItens: [] }), 201);
    const outro = comOutro.aditivos[1];
    expect(outro).toMatchObject({ numero: 2, status: 'RASCUNHO' });
    comOutro = await ok(post(`/aditivos/${outro?.id}/aprovar`, { versao: outro?.versao, versaoContrato: comOutro.versao }));
    expect(comOutro.aditivos.map((a) => [a.status, a.deltaValorCentavos])).toEqual([['CANCELADO', '0'], ['APROVADO', '50000']]);
    expect(comOutro.valorVigenteCentavos).toBe('565002');
    // Aditivo aprovado não se cancela.
    const aprovadoNaoCancela = await post(`/aditivos/${outro?.id}/cancelar`, { versao: comOutro.aditivos[1]?.versao, motivo: 'Cancelar aprovado.' });
    expect([aprovadoNaoCancela.statusCode, erroDe(aprovadoNaoCancela)]).toEqual([409, 'ADITIVO_NAO_RASCUNHO']);

    // Nem o encerramento: executado por inteiro, com um terceiro rascunho também cancelado.
    await medir(comOutro, { Alvenaria: '110', Reboco: '1.5' });
    let medido = await ok(post(`/contratos/${c.id}/aditivos`, { motivo: 'Rascunho que será cancelado.', alteracoes: [], novosItens: [] }), 201);
    expect(medido.podeEncerrar).toBe(false);
    const terceiro = medido.aditivos[2];
    medido = await ok(post(`/aditivos/${terceiro?.id}/cancelar`, { versao: terceiro?.versao, motivo: 'Rascunho aberto por engano.' }));
    expect(medido.podeEncerrar).toBe(true);
    const encerrado = await ok(post(`/contratos/${c.id}/encerrar`, { versao: medido.versao }));
    expect(encerrado.status).toBe('ENCERRADO');
    expect(encerrado.aditivos.map((a) => a.status)).toEqual(['CANCELADO', 'APROVADO', 'CANCELADO']);
    expect(encerrado.valorMedidoCentavos).toBe('565002');
  });
});
