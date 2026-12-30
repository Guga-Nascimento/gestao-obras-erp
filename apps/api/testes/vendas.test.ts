import { randomUUID } from 'node:crypto';
import type {
  ContaFinanceira,
  ContasDaEmpresa,
  DocumentoDetalhe,
  DocumentosDaEmpresa,
  ErroResposta,
  Me,
  Obra,
  Parceiro,
  UnidadeDetalhe,
  UnidadesDaObra,
  VendaDetalhe,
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
let carla: Parceiro; // compradores fictícios
let diego: Parceiro;
let conta: ContaFinanceira;
let appDb: pg.Client;

const base = (empresa = empresaAna) => `/api/empresas/${empresa}`;
const idDe = async (s: Sessao) => ((await pedir(app, 'GET', '/api/me', { cookie: s.cookie })).json() as Me).usuario.id;
const erroDe = (resposta: { json: () => unknown }) => (resposta.json() as ErroResposta).codigo;
const novaChave = () => `teste-${randomUUID()}`;
const DIA_BAIXA = '2026-06-10';
const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [usuarioId, empresaId]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
  }
}

type Resposta = { statusCode: number; body: string; json: () => unknown };
const get = (url: string, cookie = ana.cookie, empresa = empresaAna) => pedir(app, 'GET', `${base(empresa)}${url}`, { cookie });
const post = (url: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna) => pedir(app, 'POST', `${base(empresa)}${url}`, { cookie, payload });
const put = (url: string, payload: unknown, cookie = ana.cookie, empresa = empresaAna) => pedir(app, 'PUT', `${base(empresa)}${url}`, { cookie, payload });

async function ok<T>(resposta: Promise<Resposta>, status = 200): Promise<T> {
  const r = await resposta;
  if (r.statusCode !== status) throw new Error(`esperava ${status}: ${r.statusCode} ${r.body}`);
  return r.json() as T;
}
const recusa = async (resposta: Promise<Resposta>) => {
  const r = await resposta;
  return [r.statusCode, erroDe(r)];
};

const novaObra = async (nome: string, tipo = 'EMPREENDIMENTO') => (await ok<Obra>(post('/obras', { nome, tipo }), 201)).id;
const lerObra = (obraId: string, cookie = ana.cookie) => ok<UnidadesDaObra>(get(`/obras/${obraId}/unidades`, cookie));
const lerUnidade = (id: string, cookie = ana.cookie) => ok<UnidadeDetalhe>(get(`/unidades/${id}`, cookie));
const lerVenda = (id: string, cookie = ana.cookie) => ok<VendaDetalhe>(get(`/vendas/${id}`, cookie));
const lerDocumento = (id: string) => ok<DocumentoDetalhe>(get(`/documentos/${id}`));
const documentosDaObra = async (obraId: string) => (await ok<DocumentosDaEmpresa>(get(`/documentos?obraId=${obraId}`))).documentos;

// Preço de tabela R$ 300.000,00; venda negociada por R$ 285.000,01 (o centavo é proposital).
const TABELA = '30000000';
const NEGOCIADO = '28500001';
const PLANO = [
  { tipo: 'ENTRADA', vencimento: '2099-01-10', valorCentavos: '8500001' },
  { tipo: 'PARCELA', vencimento: '2099-02-10', valorCentavos: '10000000' },
  { tipo: 'PARCELA', vencimento: '2099-03-10', valorCentavos: '10000000' },
];

let sequencia = 0;
const corpoUnidade = (extras: Record<string, unknown> = {}) => ({
  identificacao: `Apto ${++sequencia}`,
  tipo: 'APARTAMENTO',
  bloco: 'A',
  areaM2: '68.5',
  precoTabelaCentavos: TABELA,
  ...extras,
});
const novaUnidade = (obraId: string, extras: Record<string, unknown> = {}) => ok<UnidadeDetalhe>(post(`/obras/${obraId}/unidades`, corpoUnidade(extras)), 201);
const validade = (ms = 86_400_000) => new Date(Date.now() + ms).toISOString();
const reservar = (unidadeId: string, clienteId: string, ms?: number) => post(`/unidades/${unidadeId}/reservas`, { clienteId, validaAte: validade(ms) });
const corpoVenda = (clienteId: string, extras: Record<string, unknown> = {}) => ({ clienteId, valorNegociadoCentavos: NEGOCIADO, parcelas: PLANO, ...extras });
const rascunho = (unidadeId: string, clienteId = carla.id, extras: Record<string, unknown> = {}) =>
  ok<VendaDetalhe>(post(`/unidades/${unidadeId}/vendas`, corpoVenda(clienteId, extras)), 201);
const corpoConfirmar = (v: { versao: number }, extras: Record<string, unknown> = {}) => ({
  versao: v.versao,
  chaveIdempotencia: novaChave(),
  dataEmissao: '2026-04-01',
  competencia: '2026-04',
  ...extras,
});
const confirmar = (v: VendaDetalhe, extras: Record<string, unknown> = {}) => post(`/vendas/${v.id}/confirmar`, corpoConfirmar(v, extras));

/** Empreendimento com uma unidade vendida para Carla. */
async function vendaConfirmada(nome: string) {
  const obraId = await novaObra(nome);
  const unidade = await novaUnidade(obraId);
  const venda = await ok<VendaDetalhe>(confirmar(await rascunho(unidade.id)));
  return { obraId, unidade, venda };
}

const baixar = (parcelaId: string | undefined, valor: string) =>
  post(`/parcelas/${parcelaId}/baixas`, { chaveIdempotencia: novaChave(), contaId: conta.id, dataBaixa: DIA_BAIXA, valorCentavos: valor });

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
  ana = await cadastrar(app, 'Ana');
  marcos = await cadastrar(app, 'Marcos');
  bruno = await cadastrar(app, 'Bruno');
  empresaAna = await criarEmpresa(app, ana.cookie, 'Incorporadora Exemplo Alfa');
  empresaBruno = await criarEmpresa(app, bruno.cookie, 'Incorporadora Exemplo Ômega');
  [idAna, idMarcos, idBruno] = await Promise.all([idDe(ana), idDe(marcos), idDe(bruno)]);
  await adicionarMembro(empresaAna, idMarcos, 'MEMBRO');
  appDb = new pg.Client({ connectionString: config.urlApp });
  await appDb.connect();
  carla = await ok<Parceiro>(post('/parceiros', { nome: 'Carla Compradora Exemplo', ehFornecedor: false, ehCliente: true }), 201);
  diego = await ok<Parceiro>(post('/parceiros', { nome: 'Diego Comprador Exemplo', ehFornecedor: false, ehCliente: true }), 201);
  conta = await ok<ContaFinanceira>(post('/contas', { nome: 'Conta das vendas', tipo: 'BANCO', saldoInicialCentavos: '0', dataAbertura: '2026-01-01' }), 201);
});

afterAll(async () => {
  await appDb.end();
  await app.close();
  await pool.end();
});

describe('unidades do empreendimento', () => {
  it('cadastra só em empreendimento, com identificação única, valores exatos e edição com versão', async () => {
    const obraId = await novaObra('Residencial Exemplo Jatobá');
    const unidade = await novaUnidade(obraId, { identificacao: 'Apto 101', bloco: 'Torre A', areaM2: '68.50', precoTabelaCentavos: '30000001' });
    expect(unidade).toMatchObject({
      obraId,
      identificacao: 'Apto 101',
      tipo: 'APARTAMENTO',
      bloco: 'Torre A',
      areaM2: '68.5',
      precoTabelaCentavos: '30000001',
      ativo: true,
      situacao: 'DISPONIVEL',
      versao: 1,
      reserva: null,
      venda: null,
      criadoPorNome: 'Ana',
      papel: 'ADMIN',
    });
    expect(unidade.eventos.map((e) => e.tipo)).toEqual(['UNIDADE_CRIADA']);

    // Bloco e área são opcionais.
    const lote = await novaUnidade(obraId, { identificacao: 'Lote 7', tipo: 'LOTE', bloco: '', areaM2: null });
    expect(lote).toMatchObject({ bloco: null, areaM2: null, tipo: 'LOTE' });

    // Identificação única por empreendimento, sem diferenciar maiúsculas; em outro, pode repetir.
    expect(await recusa(post(`/obras/${obraId}/unidades`, corpoUnidade({ identificacao: 'APTO 101' })))).toEqual([409, 'UNIDADE_DUPLICADA']);
    const outraObra = await novaObra('Residencial Exemplo Cedro');
    expect((await post(`/obras/${outraObra}/unidades`, corpoUnidade({ identificacao: 'Apto 101' }))).statusCode).toBe(201);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into unidade (empresa_id, obra_id, identificacao, tipo, preco_tabela_centavos, criado_por, atualizado_por) values ($1, $2, 'apto 101', 'CASA', 100, $3, $3)`,
          [empresaAna, obraId, idAna],
        ),
      ).rejects.toThrow(/unidade_identificacao_unica/);
    });

    // Só em obra do tipo empreendimento, na API e no banco.
    const obraCliente = await novaObra('Obra de cliente sem unidades', 'EXECUCAO_CLIENTE');
    expect(await recusa(post(`/obras/${obraCliente}/unidades`, corpoUnidade()))).toEqual([409, 'OBRA_NAO_E_EMPREENDIMENTO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into unidade (empresa_id, obra_id, identificacao, tipo, preco_tabela_centavos, criado_por, atualizado_por) values ($1, $2, 'X', 'CASA', 100, $3, $3)`,
          [empresaAna, obraCliente, idAna],
        ),
      ).rejects.toThrow(/exige obra do tipo empreendimento/);
    });

    // Entradas inválidas.
    for (const extras of [{ identificacao: '' }, { tipo: 'CASTELO' }, { precoTabelaCentavos: '0' }, { precoTabelaCentavos: '10.5' }, { areaM2: '0' }, { areaM2: '10.123' }]) {
      expect((await post(`/obras/${obraId}/unidades`, corpoUnidade(extras))).statusCode, JSON.stringify(extras)).toBe(400);
    }

    // Edição com versão; a mudança de preço fica no histórico.
    const edicao = { identificacao: 'Apto 101', tipo: 'APARTAMENTO', bloco: 'Torre A', areaM2: '70', precoTabelaCentavos: '31000000', ativo: true };
    const editada = await ok<UnidadeDetalhe>(put(`/unidades/${unidade.id}`, { ...edicao, versao: unidade.versao }));
    expect(editada).toMatchObject({ areaM2: '70', precoTabelaCentavos: '31000000', versao: 2 });
    expect(editada.eventos.at(-1)?.descricao).toContain('R$ 300.000,01 para R$ 310.000,00');
    expect(await recusa(put(`/unidades/${unidade.id}`, { ...edicao, versao: unidade.versao }))).toEqual([409, 'VERSAO_DESATUALIZADA']);
    expect(await recusa(put(`/unidades/${unidade.id}`, { ...edicao, identificacao: 'lote 7', versao: editada.versao }))).toEqual([409, 'UNIDADE_DUPLICADA']);

    // Não há exclusão definitiva.
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query('delete from unidade where id = $1', [unidade.id])).rejects.toThrow(/permission denied/);
    });
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query('delete from unidade_evento where unidade_id = $1', [unidade.id])).rejects.toThrow(/permission denied/);
    });
  });

  it('unidade inativa não é reservada nem vendida; reservada ou vendida não é inativada', async () => {
    const obraId = await novaObra('Residencial Exemplo Inativas');
    const unidade = await novaUnidade(obraId);
    const campos = { identificacao: unidade.identificacao, tipo: unidade.tipo, bloco: unidade.bloco, areaM2: unidade.areaM2, precoTabelaCentavos: unidade.precoTabelaCentavos };

    const inativa = await ok<UnidadeDetalhe>(put(`/unidades/${unidade.id}`, { ...campos, ativo: false, versao: unidade.versao }));
    expect(inativa).toMatchObject({ ativo: false, situacao: 'INATIVA' });
    expect(await recusa(reservar(unidade.id, carla.id))).toEqual([409, 'UNIDADE_INATIVA']);
    expect(await recusa(post(`/unidades/${unidade.id}/vendas`, corpoVenda(carla.id)))).toEqual([409, 'UNIDADE_INATIVA']);

    const ativa = await ok<UnidadeDetalhe>(put(`/unidades/${unidade.id}`, { ...campos, ativo: true, versao: inativa.versao }));
    const reservada = await ok<UnidadeDetalhe>(reservar(unidade.id, carla.id), 201);
    expect(await recusa(put(`/unidades/${unidade.id}`, { ...campos, ativo: false, versao: ativa.versao }))).toEqual([409, 'UNIDADE_EM_USO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query('update unidade set ativo = false where id = $1', [unidade.id])).rejects.toThrow(/reservada ou vendida nao pode ser inativada/);
    });

    // Rascunho criado com a unidade ativa não é confirmado depois de a unidade ser inativada.
    await ok(post(`/reservas/${reservada.reservas[0]?.id}/cancelar`, { versao: reservada.reservas[0]?.versao, motivo: 'Liberando a unidade.' }));
    const venda = await rascunho(unidade.id);
    await ok(put(`/unidades/${unidade.id}`, { ...campos, ativo: false, versao: ativa.versao }));
    expect(await recusa(confirmar(venda))).toEqual([409, 'UNIDADE_INATIVA']);
  });

  it('não existe unidade vendida sem venda: a situação vem da venda confirmada e o banco exige a cobrança', async () => {
    const obraId = await novaObra('Residencial Exemplo Situação');
    const unidade = await novaUnidade(obraId);
    const venda = await rascunho(unidade.id);
    // A unidade não tem campo de situação para ser alterado.
    const colunas = await pool.query(`select column_name from information_schema.columns where table_name = 'unidade'`);
    expect(colunas.rows.map((c: { column_name: string }) => c.column_name)).not.toContain('situacao');

    // Venda não nasce confirmada.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(
          `insert into venda (empresa_id, obra_id, unidade_id, cliente_id, numero, status, valor_negociado_centavos, preco_tabela_centavos, confirmado_por, confirmado_em, criado_por, atualizado_por)
           values ($1, $2, $3, $4, 9000, 'CONFIRMADA', 100, 100, $5, now(), $5, $5)`,
          [empresaAna, obraId, unidade.id, carla.id, idAna],
        ),
      ).rejects.toThrow(/nasce em rascunho/);
    });
    // Confirmar direto no banco, sem o documento a receber, não passa: a conferência roda ao fim da transação.
    await comoApp(idAna, empresaAna, async () => {
      await appDb.query(`update venda set status = 'CONFIRMADA', confirmado_por = $2, confirmado_em = now() where id = $1`, [venda.id, idAna]);
      await expect(appDb.query('set constraints all immediate')).rejects.toThrow(/confirmada exige documento a receber ativo/);
    });
    expect((await lerUnidade(unidade.id)).situacao).toBe('DISPONIVEL');
  });
});

describe('reservas', () => {
  it('registra unidade, interessado, validade e responsável; uma válida por unidade; cancelamento com motivo e versão', async () => {
    const obraId = await novaObra('Residencial Exemplo Reservas');
    const unidade = await novaUnidade(obraId);
    const ate = validade();

    // Interessado precisa ser cliente ativo; a validade precisa estar no futuro.
    const fornecedor = await ok<Parceiro>(post('/parceiros', { nome: 'Fornecedor sem papel de cliente', ehFornecedor: true, ehCliente: false }), 201);
    expect((await reservar(unidade.id, fornecedor.id)).statusCode).toBe(400);
    expect((await reservar(unidade.id, randomUUID())).statusCode).toBe(404);
    expect((await post(`/unidades/${unidade.id}/reservas`, { clienteId: carla.id, validaAte: new Date(Date.now() - 1000).toISOString() })).statusCode).toBe(400);
    expect((await post(`/unidades/${unidade.id}/reservas`, { clienteId: carla.id, validaAte: '2099-01-01' })).statusCode).toBe(400);

    const reservada = await ok<UnidadeDetalhe>(post(`/unidades/${unidade.id}/reservas`, { clienteId: carla.id, validaAte: ate, observacoes: 'Visita marcada.' }), 201);
    const r = reservada.reservas[0];
    expect(reservada.situacao).toBe('RESERVADA');
    expect(reservada.reserva).toEqual({ id: r?.id, clienteId: carla.id, clienteNome: carla.nome, validaAte: ate });
    expect(r).toMatchObject({ status: 'VALIDA', clienteNome: carla.nome, validaAte: ate, observacoes: 'Visita marcada.', criadoPorNome: 'Ana', versao: 1, vendaId: null });
    expect(reservada.eventos.at(-1)).toMatchObject({ tipo: 'RESERVA_CRIADA', usuarioNome: 'Ana' });

    // No máximo uma reserva válida por unidade, para qualquer interessado.
    expect(await recusa(reservar(unidade.id, diego.id))).toEqual([409, 'UNIDADE_RESERVADA']);
    expect(await recusa(reservar(unidade.id, carla.id))).toEqual([409, 'UNIDADE_RESERVADA']);

    // Reserva não gera cobrança nem movimentação financeira.
    expect(await documentosDaObra(obraId)).toEqual([]);
    expect((await lerObra(obraId)).acompanhamento).toMatchObject({ reservadas: 1, disponiveis: 0, vendidas: 0, vendasConfirmadasCentavos: '0', documentadoCentavos: '0', recebidoCentavos: '0' });

    // Cancelamento: motivo, versão e ADMIN.
    const url = `/reservas/${r?.id}/cancelar`;
    for (const motivo of [undefined, '', 'abc']) expect((await post(url, { versao: r?.versao, motivo })).statusCode).toBe(400);
    expect(await recusa(post(url, { versao: 99, motivo: 'Versão errada.' }))).toEqual([409, 'VERSAO_DESATUALIZADA']);
    expect(await recusa(post(url, { versao: r?.versao, motivo: 'Tentativa do membro.' }, marcos.cookie))).toEqual([403, 'SEM_PERMISSAO']);
    const cancelada = await ok<UnidadeDetalhe>(post(url, { versao: r?.versao, motivo: 'Cliente desistiu da visita.' }));
    expect(cancelada.situacao).toBe('DISPONIVEL');
    expect(cancelada.reservas[0]).toMatchObject({ status: 'CANCELADA', canceladoPorNome: 'Ana', motivoCancelamento: 'Cliente desistiu da visita.', versao: 2 });
    expect(cancelada.eventos.at(-1)?.tipo).toBe('RESERVA_CANCELADA');

    // Cancelada, fica no histórico e não muda mais.
    expect(await recusa(post(url, { versao: 2, motivo: 'Cancelar de novo.' }))).toEqual([409, 'RESERVA_NAO_VALIDA']);
    for (const comando of [`update reserva set motivo_cancelamento = 'outro motivo' where id = $1`, `update reserva set cancelado_em = null, cancelado_por = null, motivo_cancelamento = null where id = $1`]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [r?.id])).rejects.toThrow(/cancelada ou convertida e imutavel/);
      });
    }
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query('delete from reserva where id = $1', [r?.id])).rejects.toThrow(/permission denied/);
    });

    // Liberada, a unidade aceita outra reserva; a validade de uma reserva não é alterada depois.
    const outra = await ok<UnidadeDetalhe>(reservar(unidade.id, diego.id), 201);
    expect(outra.reservas.map((x) => x.status)).toEqual(['VALIDA', 'CANCELADA']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update reserva set valida_ate = valida_ate + interval '30 days' where id = $1`, [outra.reservas[0]?.id])).rejects.toThrow(/registrada e imutavel/);
    });
  });

  it('reserva expirada deixa de impedir nova reserva e venda, pelo relógio do servidor, sem rotina externa', async () => {
    const obraId = await novaObra('Residencial Exemplo Expiração');
    const paraReserva = await novaUnidade(obraId);
    const paraVenda = await novaUnidade(obraId);

    const curta = await ok<UnidadeDetalhe>(reservar(paraReserva.id, carla.id, 1500), 201);
    await ok(reservar(paraVenda.id, carla.id, 1500), 201);
    // Enquanto válida, segura a unidade: nem outra reserva, nem venda a outro comprador.
    expect(await recusa(reservar(paraReserva.id, diego.id))).toEqual([409, 'UNIDADE_RESERVADA']);
    const vendaDoDiego = await rascunho(paraVenda.id, diego.id);
    const bloqueada = await confirmar(vendaDoDiego);
    expect([bloqueada.statusCode, erroDe(bloqueada)]).toEqual([409, 'UNIDADE_RESERVADA_PARA_OUTRO']);
    expect((bloqueada.json() as ErroResposta).mensagem).toContain(carla.nome);

    await esperar(1700);

    // Nada foi executado: só o relógio andou.
    const expirada = await lerUnidade(paraReserva.id);
    expect(expirada.situacao).toBe('DISPONIVEL');
    expect(expirada.reserva).toBeNull();
    expect(expirada.reservas[0]).toMatchObject({ status: 'EXPIRADA', canceladoEm: null, versao: curta.reservas[0]?.versao });
    expect((await lerObra(obraId)).acompanhamento).toMatchObject({ reservadas: 0, disponiveis: 2 });
    // Reserva expirada não se cancela.
    expect(await recusa(post(`/reservas/${curta.reservas[0]?.id}/cancelar`, { versao: curta.reservas[0]?.versao, motivo: 'Cancelar expirada.' }))).toEqual([409, 'RESERVA_NAO_VALIDA']);

    // Nova reserva, para outro interessado, na API e no banco.
    const nova = await ok<UnidadeDetalhe>(reservar(paraReserva.id, diego.id), 201);
    expect(nova.reservas.map((r) => [r.clienteNome, r.status])).toEqual([[diego.nome, 'VALIDA'], [carla.nome, 'EXPIRADA']]);

    // E a venda ao outro comprador agora é confirmada; a reserva expirada não é convertida.
    const vendida = await ok<VendaDetalhe>(confirmar(await lerVenda(vendaDoDiego.id)));
    expect(vendida).toMatchObject({ status: 'CONFIRMADA', clienteNome: diego.nome, situacaoDaUnidade: 'VENDIDA' });
    expect((await lerUnidade(paraVenda.id)).reservas[0]).toMatchObject({ status: 'EXPIRADA', vendaId: null });
  });

  it('reservas simultâneas: só uma fica válida, na API e no banco', async () => {
    const obraId = await novaObra('Residencial Exemplo Reservas Concorrentes');
    const unidade = await novaUnidade(obraId);
    const respostas = await Promise.all([carla.id, diego.id, carla.id, diego.id].map((clienteId) => reservar(unidade.id, clienteId)));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    for (const r of respostas.filter((x) => x.statusCode === 409)) expect(erroDe(r)).toBe('UNIDADE_RESERVADA');
    const depois = await lerUnidade(unidade.id);
    expect(depois.reservas).toHaveLength(1);
    expect(depois.reservas[0]?.status).toBe('VALIDA');
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`insert into reserva (empresa_id, obra_id, unidade_id, cliente_id, valida_ate, criado_por) values ($1, $2, $3, $4, now() + interval '1 day', $5)`, [
          empresaAna,
          obraId,
          unidade.id,
          diego.id,
          idAna,
        ]),
      ).rejects.toThrow(/ja possui reserva valida/);
    });
  });

  it('unidade vendida não pode ser reservada', async () => {
    const { obraId, unidade } = await vendaConfirmada('Residencial Exemplo Vendida sem Reserva');
    expect(await recusa(reservar(unidade.id, diego.id))).toEqual([409, 'UNIDADE_VENDIDA']);
    expect(await recusa(reservar(unidade.id, carla.id))).toEqual([409, 'UNIDADE_VENDIDA']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`insert into reserva (empresa_id, obra_id, unidade_id, cliente_id, valida_ate, criado_por) values ($1, $2, $3, $4, now() + interval '1 day', $5)`, [
          empresaAna,
          obraId,
          unidade.id,
          diego.id,
          idAna,
        ]),
      ).rejects.toThrow(/unidade vendida nao pode ser reservada/);
    });
  });
});

describe('vendas', () => {
  it('rascunho editável, que não bloqueia a unidade, com cancelamento auditado', async () => {
    const obraId = await novaObra('Residencial Exemplo Rascunhos');
    const unidade = await novaUnidade(obraId);

    // O rascunho pode ser salvo incompleto: a soma só é exigida na confirmação.
    const venda = await rascunho(unidade.id, carla.id, { parcelas: [PLANO[0]], observacoes: 'Proposta inicial.' });
    expect(venda).toMatchObject({
      status: 'RASCUNHO',
      unidadeId: unidade.id,
      unidadeIdentificacao: unidade.identificacao,
      clienteNome: carla.nome,
      valorNegociadoCentavos: NEGOCIADO,
      precoTabelaCentavos: TABELA,
      observacoes: 'Proposta inicial.',
      criadoPorNome: 'Ana',
      confirmadoEm: null,
      documento: null,
      podeCancelar: true,
      situacaoDaUnidade: 'DISPONIVEL',
      recebidoCentavos: '0',
      saldoAReceberCentavos: '0',
    });
    expect(venda.parcelas).toEqual([{ numero: 1, tipo: 'ENTRADA', vencimento: '2099-01-10', valorCentavos: '8500001' }]);

    // Não bloqueia: a unidade segue disponível, aceita outro rascunho e reserva de outro interessado.
    expect((await lerUnidade(unidade.id)).situacao).toBe('DISPONIVEL');
    const outro = await rascunho(unidade.id, diego.id);
    // Numeração sequencial por empresa.
    expect(outro.numero).toBe(venda.numero + 1);
    const comReserva = await ok<UnidadeDetalhe>(reservar(unidade.id, diego.id), 201);
    expect(comReserva.situacao).toBe('RESERVADA');
    expect(await documentosDaObra(obraId)).toEqual([]);

    // Edição com versão.
    const editada = await ok<VendaDetalhe>(put(`/vendas/${venda.id}`, { ...corpoVenda(carla.id, { valorNegociadoCentavos: '29000000' }), versao: venda.versao }));
    expect(editada).toMatchObject({ valorNegociadoCentavos: '29000000', versao: 2 });
    expect(editada.parcelas).toHaveLength(3);
    expect(await recusa(put(`/vendas/${venda.id}`, { ...corpoVenda(carla.id), versao: venda.versao }))).toEqual([409, 'VERSAO_DESATUALIZADA']);
    for (const extras of [{ valorNegociadoCentavos: '0' }, { clienteId: 'x' }, { parcelas: [{ tipo: 'SINAL', vencimento: '2099-01-10', valorCentavos: '1' }] }, { parcelas: [{ tipo: 'ENTRADA', vencimento: '2099-02-31', valorCentavos: '1' }] }]) {
      expect((await put(`/vendas/${venda.id}`, { ...corpoVenda(carla.id, extras), versao: editada.versao })).statusCode, JSON.stringify(extras)).toBe(400);
    }

    // Cancelamento do rascunho: motivo, versão, ADMIN e histórico.
    const url = `/vendas/${venda.id}/cancelar`;
    for (const motivo of [undefined, 'abc']) expect((await post(url, { versao: editada.versao, motivo })).statusCode).toBe(400);
    expect(await recusa(post(url, { versao: venda.versao, motivo: 'Versão antiga.' }))).toEqual([409, 'VERSAO_DESATUALIZADA']);
    expect(await recusa(post(url, { versao: editada.versao, motivo: 'Tentativa do membro.' }, marcos.cookie))).toEqual([403, 'SEM_PERMISSAO']);
    const cancelada = await ok<VendaDetalhe>(post(url, { versao: editada.versao, motivo: 'Proposta recusada pelo cliente.' }));
    expect(cancelada).toMatchObject({ status: 'CANCELADA', canceladoPorNome: 'Ana', motivoCancelamento: 'Proposta recusada pelo cliente.', documento: null, podeCancelar: false, confirmadoEm: null });
    expect(cancelada.eventos.map((e) => e.tipo)).toEqual(['VENDA_CRIADA', 'VENDA_RASCUNHO_CANCELADO']);
    expect(cancelada.parcelas).toHaveLength(3);

    // Cancelada, é imutável.
    const tentativas: [Resposta, string][] = [
      [await put(`/vendas/${venda.id}`, { ...corpoVenda(carla.id), versao: cancelada.versao }), 'VENDA_NAO_EDITAVEL'],
      [await confirmar(cancelada), 'VENDA_NAO_EDITAVEL'],
      [await post(url, { versao: cancelada.versao, motivo: 'Cancelar de novo.' }), 'VENDA_JA_CANCELADA'],
    ];
    for (const [t, codigo] of tentativas) expect([t.statusCode, erroDe(t)], t.body).toEqual([409, codigo]);
    for (const comando of [`update venda set observacoes = 'x' where id = $1`, `delete from venda_parcela where venda_id = $1`, `update venda set status = 'RASCUNHO', cancelado_por = null, cancelado_em = null, motivo_cancelamento = null where id = $1`]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [venda.id])).rejects.toThrow(/imutavel/);
      });
    }
    expect(await lerVenda(venda.id)).toEqual(cancelada);
  });

  it('a confirmação confere tudo de novo, converte a reserva do mesmo comprador e cria o documento na mesma transação', async () => {
    const obraId = await novaObra('Residencial Exemplo Confirmação');
    const unidade = await novaUnidade(obraId);
    const reservada = await ok<UnidadeDetalhe>(reservar(unidade.id, carla.id), 201);

    // Reserva válida de Carla: Diego só compra depois do cancelamento explícito.
    const doDiego = await rascunho(unidade.id, diego.id);
    expect(await recusa(confirmar(doDiego))).toEqual([409, 'UNIDADE_RESERVADA_PARA_OUTRO']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update venda set status = 'CONFIRMADA', confirmado_por = $2, confirmado_em = now() where id = $1`, [doDiego.id, idAna])).rejects.toThrow(
        /reservada para outro comprador/,
      );
    });

    // Condições comerciais: precisam existir e fechar exatamente o valor negociado.
    let venda = await rascunho(unidade.id, carla.id, { parcelas: [] });
    expect(await recusa(confirmar(venda))).toEqual([409, 'VENDA_SEM_PARCELAS']);
    venda = await ok<VendaDetalhe>(put(`/vendas/${venda.id}`, { ...corpoVenda(carla.id, { parcelas: [PLANO[0], PLANO[1], { ...PLANO[2], valorCentavos: '9999999' }] }), versao: venda.versao }));
    const naoFecha = await confirmar(venda);
    expect([naoFecha.statusCode, erroDe(naoFecha)]).toEqual([409, 'PARCELAS_NAO_FECHAM']);
    expect((naoFecha.json() as ErroResposta).mensagem).toContain('R$ 285.000,00');
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update venda set status = 'CONFIRMADA', confirmado_por = $2, confirmado_em = now() where id = $1`, [venda.id, idAna])).rejects.toThrow(
        /devem somar exatamente o valor negociado/,
      );
    });
    venda = await ok<VendaDetalhe>(put(`/vendas/${venda.id}`, { ...corpoVenda(carla.id), versao: venda.versao }));

    // Versão antiga, dados inválidos, MEMBRO.
    expect(await recusa(confirmar({ ...venda, versao: 1 }))).toEqual([409, 'VERSAO_DESATUALIZADA']);
    for (const extras of [{ chaveIdempotencia: 'curta' }, { dataEmissao: '2026-02-31' }, { competencia: '2026-13' }]) expect((await confirmar(venda, extras)).statusCode).toBe(400);
    expect(await recusa(post(`/vendas/${venda.id}/confirmar`, corpoConfirmar(venda), marcos.cookie))).toEqual([403, 'SEM_PERMISSAO']);
    // Comprador inativado depois do rascunho.
    const inativo = await ok<Parceiro>(put(`/parceiros/${carla.id}`, { nome: carla.nome, ehFornecedor: false, ehCliente: true, ativo: false, versao: carla.versao }));
    expect(await recusa(confirmar(venda))).toEqual([409, 'PARCEIRO_INATIVO']);
    carla = await ok<Parceiro>(put(`/parceiros/${carla.id}`, { nome: carla.nome, ehFornecedor: false, ehCliente: true, ativo: true, versao: inativo.versao }));
    expect(await documentosDaObra(obraId)).toEqual([]);
    expect((await lerVenda(venda.id)).status).toBe('RASCUNHO');

    // Confirmação.
    const confirmada = await ok<VendaDetalhe>(confirmar(venda));
    expect(confirmada).toMatchObject({
      status: 'CONFIRMADA',
      clienteId: carla.id,
      unidadeId: unidade.id,
      precoTabelaCentavos: TABELA,
      valorNegociadoCentavos: NEGOCIADO,
      confirmadoPorNome: 'Ana',
      situacaoDaUnidade: 'VENDIDA',
      reservaDaUnidade: null,
      podeCancelar: true,
      recebidoCentavos: '0',
      saldoAReceberCentavos: NEGOCIADO,
      versao: venda.versao + 1,
    });
    expect(confirmada.confirmadoEm).not.toBeNull();
    expect(confirmada.documento).toMatchObject({ status: 'ABERTO', valorPrincipalCentavos: NEGOCIADO, baixadoCentavos: '0', saldoCentavos: NEGOCIADO });
    // Entrada e parcelas viram as parcelas do financeiro, somando exatamente o valor negociado.
    expect(confirmada.documento?.parcelas.map((p) => [p.numero, p.vencimento, p.valorCentavos, p.status])).toEqual([
      [1, '2099-01-10', '8500001', 'ABERTA'],
      [2, '2099-02-10', '10000000', 'ABERTA'],
      [3, '2099-03-10', '10000000', 'ABERTA'],
    ]);
    expect(confirmada.eventos.map((e) => e.tipo)).toEqual(['VENDA_CRIADA', 'RESERVA_CONVERTIDA', 'VENDA_CONFIRMADA']);
    expect(confirmada.eventos.at(-1)?.descricao).toContain('R$ 285.000,01 (tabela R$ 300.000,00)');

    // O documento a receber aponta para a venda, com comprador e obra da venda.
    const doc = await lerDocumento(confirmada.documento?.id ?? '');
    expect(doc).toMatchObject({
      natureza: 'RECEBER',
      status: 'ABERTO',
      parceiroId: carla.id,
      obraId,
      pedidoId: null,
      medicaoId: null,
      vendaId: confirmada.id,
      vendaNumero: confirmada.numero,
      unidadeId: unidade.id,
      unidadeIdentificacao: unidade.identificacao,
      descricao: `Venda nº ${confirmada.numero} — unidade ${unidade.identificacao}`,
      valorPrincipalCentavos: NEGOCIADO,
      dataEmissao: '2026-04-01',
      competencia: '2026-04',
      podeCancelar: false,
    });
    expect(await documentosDaObra(obraId)).toHaveLength(1);

    // Unidade vendida; a reserva de Carla foi convertida nesta venda.
    const vendida = await lerUnidade(unidade.id);
    expect(vendida).toMatchObject({ situacao: 'VENDIDA', reserva: null, venda: { id: confirmada.id, numero: confirmada.numero, clienteNome: carla.nome, valorNegociadoCentavos: NEGOCIADO } });
    expect(vendida.reservas[0]).toMatchObject({ id: reservada.reservas[0]?.id, status: 'CONVERTIDA', vendaId: confirmada.id, vendaNumero: confirmada.numero });

    // Dados comerciais confirmados são imutáveis; o preço de tabela preservado não acompanha a unidade.
    await ok(put(`/unidades/${unidade.id}`, { identificacao: unidade.identificacao, tipo: unidade.tipo, bloco: unidade.bloco, areaM2: unidade.areaM2, precoTabelaCentavos: '35000000', ativo: true, versao: vendida.versao }));
    expect((await lerVenda(confirmada.id)).precoTabelaCentavos).toBe(TABELA);
    expect(await recusa(put(`/vendas/${confirmada.id}`, { ...corpoVenda(diego.id), versao: confirmada.versao }))).toEqual([409, 'VENDA_NAO_EDITAVEL']);
    for (const comando of [
      `update venda set valor_negociado_centavos = 1 where id = $1`,
      `update venda set cliente_id = '${diego.id}' where id = $1`,
      `update venda set preco_tabela_centavos = 1 where id = $1`,
      `update venda set confirmado_em = now() where id = $1`,
      `update venda set status = 'RASCUNHO', confirmado_por = null, confirmado_em = null, preco_tabela_centavos = null where id = $1`,
      `delete from venda_parcela where venda_id = $1`,
      `update venda_parcela set valor_centavos = 1 where venda_id = $1`,
    ]) {
      await comoApp(idAna, empresaAna, async () => {
        await expect(appDb.query(comando, [confirmada.id]), comando).rejects.toThrow(/imutavel|permission denied/);
      });
    }

    // Uma única venda confirmada por unidade: o rascunho do Diego não confirma mais.
    expect(await recusa(confirmar(await lerVenda(doDiego.id)))).toEqual([409, 'UNIDADE_VENDIDA']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update venda set status = 'CONFIRMADA', confirmado_por = $2, confirmado_em = now() where id = $1`, [doDiego.id, idAna])).rejects.toThrow(
        /ja possui venda confirmada/,
      );
    });
  });

  it('idempotência: reenvio idêntico devolve a mesma venda e o mesmo documento; conteúdo diferente é conflito', async () => {
    const obraId = await novaObra('Residencial Exemplo Idempotência');
    const unidade = await novaUnidade(obraId);
    const venda = await rascunho(unidade.id);
    const corpo = corpoConfirmar(venda);

    const primeira = await ok<VendaDetalhe>(post(`/vendas/${venda.id}/confirmar`, corpo));
    const eventosDaUnidade = (await lerUnidade(unidade.id)).eventos.length;
    const documento = await lerDocumento(primeira.documento?.id ?? '');

    // Reenvio idêntico (inclusive com a versão já antiga): nada é repetido.
    for (let i = 0; i < 2; i++) expect(await ok<VendaDetalhe>(post(`/vendas/${venda.id}/confirmar`, corpo))).toEqual(primeira);
    expect(await documentosDaObra(obraId)).toHaveLength(1);
    expect(await lerDocumento(documento.id)).toEqual(documento);
    expect(documento.parcelas).toHaveLength(3);
    expect(documento.eventos).toHaveLength(1);
    expect((await lerUnidade(unidade.id)).eventos).toHaveLength(eventosDaUnidade);
    await comoApp(idAna, empresaAna, async () => {
      expect((await appDb.query('select 1 from parcela where documento_id = $1', [documento.id])).rowCount).toBe(3);
      expect((await appDb.query(`select 1 from unidade_evento where venda_id = $1 and tipo = 'VENDA_CONFIRMADA'`, [venda.id])).rowCount).toBe(1);
    });

    // Mesma chave com conteúdo diferente: conflito, e nada muda.
    expect(await recusa(post(`/vendas/${venda.id}/confirmar`, { ...corpo, competencia: '2026-05' }))).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    expect(await recusa(post(`/vendas/${venda.id}/confirmar`, { ...corpo, dataEmissao: '2026-04-02' }))).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    // A origem faz parte do conteúdo: a mesma chave em outra venda, igual em todo o resto, é conflito.
    const outraUnidade = await novaUnidade(obraId);
    const outraVenda = await rascunho(outraUnidade.id);
    expect(await recusa(post(`/vendas/${outraVenda.id}/confirmar`, { ...corpo, versao: outraVenda.versao }))).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    expect((await lerVenda(outraVenda.id)).status).toBe('RASCUNHO');
    // Outra chave na venda já confirmada não cria segundo documento.
    expect(await recusa(confirmar(primeira))).toEqual([409, 'VENDA_NAO_EDITAVEL']);
    expect(await documentosDaObra(obraId)).toHaveLength(1);
    expect(await lerVenda(venda.id)).toEqual(primeira);

    // Os resumos antigos continuam valendo: lançamento manual (sem origem) ainda é idempotente.
    const manual = {
      chaveIdempotencia: novaChave(),
      natureza: 'RECEBER',
      parceiroId: carla.id,
      obraId,
      descricao: 'Taxa de personalização',
      dataEmissao: '2026-04-01',
      competencia: '2026-04',
      valorPrincipalCentavos: '50000',
      parcelas: [{ vencimento: '2099-01-10', valorCentavos: '50000' }],
    };
    const lancado = await ok<DocumentoDetalhe>(post('/documentos', manual), 201);
    expect(lancado).toMatchObject({ vendaId: null, vendaNumero: null, unidadeId: null, podeCancelar: true });
    expect(await ok<DocumentoDetalhe>(post('/documentos', manual))).toEqual(lancado);
    // E a chave de um lançamento manual não serve para confirmar uma venda.
    expect(await recusa(post(`/vendas/${outraVenda.id}/confirmar`, { ...corpoConfirmar(outraVenda), chaveIdempotencia: manual.chaveIdempotencia }))).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
  });

  it('correção: reenvio da confirmação depois de corrigir a identificação da unidade devolve a mesma venda e o mesmo documento', async () => {
    const obraId = await novaObra('Residencial Exemplo Reenvio');
    const unidade = await novaUnidade(obraId, { identificacao: 'Apto 2O1' }); // digitado com a letra O
    const venda = await rascunho(unidade.id);
    const corpo = corpoConfirmar(venda);
    const url = `/vendas/${venda.id}/confirmar`;

    // Confirmar e repetir normalmente.
    const primeira = await ok<VendaDetalhe>(post(url, corpo));
    expect(await ok<VendaDetalhe>(post(url, corpo))).toEqual(primeira);
    const docId = primeira.documento?.id ?? '';
    const descricaoOriginal = `Venda nº ${primeira.numero} — unidade Apto 2O1`;
    expect((await lerDocumento(docId)).descricao).toBe(descricaoOriginal);

    // Um recebimento parcial entra antes da correção cadastral.
    const comBaixa = await ok<DocumentoDetalhe>(baixar(primeira.documento?.parcelas[0]?.id, '2500001'), 201);

    // Correção cadastral permitida: a identificação de uma unidade vendida pode ser corrigida.
    const vendida = await lerUnidade(unidade.id);
    const corrigida = await ok<UnidadeDetalhe>(
      put(`/unidades/${unidade.id}`, { identificacao: 'Apto 201', tipo: unidade.tipo, bloco: unidade.bloco, areaM2: unidade.areaM2, precoTabelaCentavos: unidade.precoTabelaCentavos, ativo: true, versao: vendida.versao }),
    );
    expect(corrigida).toMatchObject({ identificacao: 'Apto 201', situacao: 'VENDIDA' });
    const depoisDaCorrecao = await lerVenda(venda.id);
    expect(depoisDaCorrecao).toMatchObject({ unidadeIdentificacao: 'Apto 201', status: 'CONFIRMADA', recebidoCentavos: '2500001' });
    const documentoAntes = await lerDocumento(docId);

    // Reenvio exatamente igual ao original: 200, mesma venda e mesmo documento.
    for (let i = 0; i < 2; i++) {
      const reenvio = await post(url, corpo);
      expect([reenvio.statusCode, reenvio.body], `reenvio ${i}`).toEqual([200, JSON.stringify(depoisDaCorrecao)]);
    }
    const reenviada = await lerVenda(venda.id);
    expect(reenviada).toEqual(depoisDaCorrecao);
    expect(reenviada.id).toBe(primeira.id);
    expect(reenviada.documento?.id).toBe(docId);

    // Nada foi duplicado nem reescrito: um documento, três parcelas, um evento de confirmação.
    expect(await documentosDaObra(obraId)).toHaveLength(1);
    await comoApp(idAna, empresaAna, async () => {
      expect((await appDb.query('select 1 from documento_financeiro where venda_id = $1', [venda.id])).rowCount).toBe(1);
      expect((await appDb.query('select 1 from parcela where documento_id = $1', [docId])).rowCount).toBe(3);
      expect((await appDb.query(`select 1 from unidade_evento where venda_id = $1 and tipo = 'VENDA_CONFIRMADA'`, [venda.id])).rowCount).toBe(1);
      expect((await appDb.query(`select 1 from financeiro_evento where documento_id = $1 and tipo = 'DOCUMENTO_REGISTRADO'`, [docId])).rowCount).toBe(1);
    });
    // Valores, descrição histórica, resumo gravado e baixa existentes continuam como estavam.
    const documentoDepois = await lerDocumento(docId);
    expect(documentoDepois).toEqual(documentoAntes);
    expect(documentoDepois).toMatchObject({ descricao: descricaoOriginal, unidadeIdentificacao: 'Apto 201', valorPrincipalCentavos: NEGOCIADO, baixadoCentavos: '2500001', versao: comBaixa.versao });
    expect(documentoDepois.parcelas[0]?.baixas).toEqual(comBaixa.parcelas[0]?.baixas);
    expect(reenviada).toMatchObject({ valorNegociadoCentavos: NEGOCIADO, precoTabelaCentavos: TABELA, clienteId: carla.id, confirmadoEm: primeira.confirmadoEm, versao: primeira.versao });
    expect(reenviada.parcelas).toEqual(primeira.parcelas);

    // Conteúdo realmente diferente com a mesma chave continua sendo conflito.
    expect(await recusa(post(url, { ...corpo, competencia: '2026-05' }))).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    expect(await recusa(post(url, { ...corpo, dataEmissao: '2026-04-02' }))).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);

    // Outra venda não recupera o documento da primeira, nem com descrição que coincida:
    // outra unidade recebe a identificação antiga e a sua venda leva o mesmo corpo e a mesma chave.
    const outraUnidade = await novaUnidade(obraId, { identificacao: 'Apto 2O1' });
    const outraVenda = await rascunho(outraUnidade.id);
    const intrusa = await post(`/vendas/${outraVenda.id}/confirmar`, { ...corpo, versao: outraVenda.versao });
    expect([intrusa.statusCode, erroDe(intrusa)]).toEqual([409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA']);
    expect(intrusa.body).not.toContain(docId);
    expect(await lerVenda(outraVenda.id)).toMatchObject({ status: 'RASCUNHO', documento: null });
    expect(await documentosDaObra(obraId)).toHaveLength(1);
    expect(await lerDocumento(docId)).toEqual(documentoAntes);
  });

  it('confirmações simultâneas: uma única venda confirmada e um único documento por unidade', async () => {
    const obraId = await novaObra('Residencial Exemplo Vendas Concorrentes');
    const unidade = await novaUnidade(obraId);

    // Dois compradores disputam a mesma unidade.
    const vendas = [await rascunho(unidade.id, carla.id), await rascunho(unidade.id, diego.id), await rascunho(unidade.id, carla.id)];
    const respostas = await Promise.all(vendas.map((v) => confirmar(v)));
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    for (const r of respostas.filter((x) => x.statusCode === 409)) expect(erroDe(r)).toBe('UNIDADE_VENDIDA');
    const daObra = await lerObra(obraId);
    expect(daObra.vendas.filter((v) => v.status === 'CONFIRMADA')).toHaveLength(1);
    expect(daObra.acompanhamento).toMatchObject({ vendidas: 1, vendasConfirmadasCentavos: NEGOCIADO, documentadoCentavos: NEGOCIADO });
    expect(await documentosDaObra(obraId)).toHaveLength(1);

    // A mesma venda confirmada ao mesmo tempo com chaves diferentes: uma vale.
    const outra = await novaUnidade(obraId);
    const venda = await rascunho(outra.id);
    const distintas = await Promise.all([1, 2, 3].map(() => confirmar(venda)));
    expect(distintas.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    // E com a mesma chave: todas devolvem a mesma venda, com um só documento.
    const terceira = await novaUnidade(obraId);
    const repetida = await rascunho(terceira.id);
    const corpo = corpoConfirmar(repetida);
    const iguais = await Promise.all([1, 2, 3].map(() => post(`/vendas/${repetida.id}/confirmar`, corpo)));
    expect(iguais.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(iguais.map((r) => r.body)).size).toBe(1);
    expect(await documentosDaObra(obraId)).toHaveLength(3);
    await comoApp(idAna, empresaAna, async () => {
      expect((await appDb.query(`select 1 from unidade_evento where venda_id = $1 and tipo = 'VENDA_CONFIRMADA'`, [repetida.id])).rowCount).toBe(1);
    });

    // Reserva e venda disputando a unidade: ou a venda confirma e a reserva é recusada, ou o contrário.
    const quarta = await novaUnidade(obraId);
    const doDiego = await rascunho(quarta.id, diego.id);
    const [reserva, confirmacao] = await Promise.all([reservar(quarta.id, carla.id), confirmar(doDiego)]);
    const final = await lerUnidade(quarta.id);
    if (confirmacao.statusCode === 200) {
      expect([reserva.statusCode, erroDe(reserva)]).toEqual([409, 'UNIDADE_VENDIDA']);
      expect(final.situacao).toBe('VENDIDA');
    } else {
      expect([reserva.statusCode, confirmacao.statusCode, erroDe(confirmacao)]).toEqual([201, 409, 'UNIDADE_RESERVADA_PARA_OUTRO']);
      expect(final.situacao).toBe('RESERVADA');
    }
  });
});

describe('integração financeira e cancelamento de venda', () => {
  it('o documento de venda confirmada não é cancelado sozinho, na API e no banco', async () => {
    const { venda } = await vendaConfirmada('Residencial Exemplo Documento Protegido');
    const doc = await lerDocumento(venda.documento?.id ?? '');
    const r = await post(`/documentos/${doc.id}/cancelar`, { versao: doc.versao, motivo: 'Cancelar só a cobrança.' });
    expect([r.statusCode, erroDe(r)]).toEqual([409, 'DOCUMENTO_DE_VENDA']);
    expect((r.json() as ErroResposta).mensagem).toContain(`venda nº ${venda.numero}`);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update documento_financeiro set cancelado_por = $2, cancelado_em = now(), motivo_cancelamento = 'direto no banco' where id = $1`, [doc.id, idAna])).rejects.toThrow(
        /pertence a venda confirmada/,
      );
    });
    // E nenhum outro documento se pendura na venda: a origem é conferida pelo banco.
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update documento_financeiro set venda_id = null where id = $1`, [doc.id])).rejects.toThrow(/confirmado e imutavel/);
    });
    expect(await lerDocumento(doc.id)).toEqual(doc);
    expect(await lerVenda(venda.id)).toEqual(venda);
  });

  it('usa parcelas, baixas e estornos do financeiro: baixa parcial atualiza o saldo da venda', async () => {
    const { obraId, venda } = await vendaConfirmada('Residencial Exemplo Recebimentos');
    const entrada = venda.documento?.parcelas[0];
    const recebida = await ok<DocumentoDetalhe>(baixar(entrada?.id, '5000001'), 201);
    expect(recebida).toMatchObject({ status: 'PARCIAL', baixadoCentavos: '5000001', saldoCentavos: '23500000' });

    const depois = await lerVenda(venda.id);
    expect(depois).toMatchObject({ recebidoCentavos: '5000001', saldoAReceberCentavos: '23500000', podeCancelar: false });
    expect(depois.documento).toMatchObject({ status: 'PARCIAL', baixadoCentavos: '5000001', saldoCentavos: '23500000' });
    expect(depois.documento?.parcelas[0]).toMatchObject({ status: 'PARCIAL', baixadoCentavos: '5000001', saldoCentavos: '3500000' });
    expect((await lerObra(obraId)).acompanhamento).toMatchObject({
      vendasConfirmadasCentavos: NEGOCIADO,
      documentadoCentavos: NEGOCIADO,
      recebidoCentavos: '5000001',
      saldoAReceberCentavos: '23500000',
      parcelasAbertas: { quantidade: 3, valorCentavos: '23500000' },
      parcelasVencidas: { quantidade: 0, valorCentavos: '0' },
    });

    // Estorno da baixa pelo financeiro: o saldo da venda volta.
    const estornada = await ok<DocumentoDetalhe>(post(`/baixas/${recebida.parcelas[0]?.baixas[0]?.id}/estornar`, { versao: recebida.versao, motivo: 'Recebimento lançado por engano.' }));
    expect(estornada.baixadoCentavos).toBe('0');
    expect(await lerVenda(venda.id)).toMatchObject({ recebidoCentavos: '0', saldoAReceberCentavos: NEGOCIADO, podeCancelar: true });
  });

  it('cancela venda confirmada sem recebimento: cobrança cancelada e unidade liberada na mesma transação', async () => {
    const obraId = await novaObra('Residencial Exemplo Cancelamento');
    const unidade = await novaUnidade(obraId);
    await ok(reservar(unidade.id, carla.id), 201);
    const venda = await ok<VendaDetalhe>(confirmar(await rascunho(unidade.id)));
    const docId = venda.documento?.id ?? '';

    const url = `/vendas/${venda.id}/cancelar`;
    for (const motivo of [undefined, '', 'abc']) expect((await post(url, { versao: venda.versao, motivo })).statusCode).toBe(400);
    expect(await recusa(post(url, { versao: venda.versao - 1, motivo: 'Versão antiga.' }))).toEqual([409, 'VERSAO_DESATUALIZADA']);
    expect(await recusa(post(url, { versao: venda.versao, motivo: 'Tentativa do membro.' }, marcos.cookie))).toEqual([403, 'SEM_PERMISSAO']);
    expect(await lerVenda(venda.id)).toEqual(venda);

    const cancelada = await ok<VendaDetalhe>(post(url, { versao: venda.versao, motivo: 'Comprador desistiu antes de pagar.' }));
    expect(cancelada).toMatchObject({
      status: 'CANCELADA',
      canceladoPorNome: 'Ana',
      motivoCancelamento: 'Comprador desistiu antes de pagar.',
      situacaoDaUnidade: 'DISPONIVEL',
      podeCancelar: false,
      recebidoCentavos: '0',
      saldoAReceberCentavos: '0',
      // Dados comerciais preservados.
      precoTabelaCentavos: TABELA,
      valorNegociadoCentavos: NEGOCIADO,
      clienteId: carla.id,
      confirmadoPorNome: 'Ana',
    });
    expect(cancelada.confirmadoEm).toBe(venda.confirmadoEm);
    expect(cancelada.parcelas).toEqual(venda.parcelas);
    expect(cancelada.eventos.at(-1)).toMatchObject({ tipo: 'VENDA_CANCELADA', usuarioNome: 'Ana' });
    expect(cancelada.eventos.at(-1)?.descricao).toContain('Unidade liberada');

    // O documento anterior fica preservado, cancelado, com as suas parcelas.
    expect(cancelada.documento).toMatchObject({ id: docId, status: 'CANCELADO', saldoCentavos: '0' });
    expect(cancelada.documento?.parcelas.map((p) => p.status)).toEqual(['CANCELADA', 'CANCELADA', 'CANCELADA']);
    const doc = await lerDocumento(docId);
    expect(doc).toMatchObject({ status: 'CANCELADO', canceladoPorNome: 'Ana', vendaId: venda.id });
    expect(doc.motivoCancelamento).toContain(`Cancelamento da venda nº ${venda.numero}`);
    expect(doc.eventos.at(-1)?.tipo).toBe('DOCUMENTO_CANCELADO');

    // Unidade liberada; a reserva antiga não é reativada.
    const liberada = await lerUnidade(unidade.id);
    expect(liberada).toMatchObject({ situacao: 'DISPONIVEL', reserva: null, venda: null });
    expect(liberada.reservas[0]).toMatchObject({ status: 'CONVERTIDA', vendaId: venda.id });
    // Venda cancelada fica fora dos totais vigentes.
    expect((await lerObra(obraId)).acompanhamento).toMatchObject({
      disponiveis: 1,
      vendidas: 0,
      vendasConfirmadasCentavos: '0',
      documentadoCentavos: '0',
      recebidoCentavos: '0',
      saldoAReceberCentavos: '0',
      parcelasAbertas: { quantidade: 0, valorCentavos: '0' },
    });

    // Cancelada, é imutável; e a unidade pode ser vendida de novo, com outra cobrança.
    expect(await recusa(post(url, { versao: cancelada.versao, motivo: 'Cancelar de novo.' }))).toEqual([409, 'VENDA_JA_CANCELADA']);
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query(`update venda set status = 'CONFIRMADA', cancelado_por = null, cancelado_em = null, motivo_cancelamento = null where id = $1`, [venda.id])).rejects.toThrow(/cancelada e imutavel/);
    });
    const nova = await ok<VendaDetalhe>(confirmar(await rascunho(unidade.id, diego.id)));
    expect(nova).toMatchObject({ status: 'CONFIRMADA', clienteNome: diego.nome, situacaoDaUnidade: 'VENDIDA' });
    expect(nova.documento?.id).not.toBe(docId);
    expect((await documentosDaObra(obraId)).map((d) => d.status).sort()).toEqual(['ABERTO', 'CANCELADO']);
    expect(await lerVenda(venda.id)).toEqual({ ...cancelada, situacaoDaUnidade: 'VENDIDA' });
  });

  it('com recebimento válido o cancelamento é bloqueado e nada é desfeito', async () => {
    const { obraId, unidade, venda } = await vendaConfirmada('Residencial Exemplo Cancelamento Bloqueado');
    const recebida = await ok<DocumentoDetalhe>(baixar(venda.documento?.parcelas[0]?.id, '1000000'), 201);
    const antes = await lerVenda(venda.id);
    const saldoDaConta = async () => (await ok<ContasDaEmpresa>(get('/contas'))).contas.find((c) => c.id === conta.id)?.saldoAtualCentavos;
    const saldoAntes = await saldoDaConta();

    const bloqueada = await post(`/vendas/${venda.id}/cancelar`, { versao: antes.versao, motivo: 'Tentativa com recebimento.' });
    expect([bloqueada.statusCode, erroDe(bloqueada)]).toEqual([409, 'VENDA_COM_RECEBIMENTO']);
    expect((bloqueada.json() as ErroResposta).mensagem).toContain(`documento nº ${recebida.numero}`);
    // Venda, documento, baixa, saldo da conta e unidade continuam como estavam.
    expect(await lerVenda(venda.id)).toEqual(antes);
    expect(await lerDocumento(recebida.id)).toEqual(recebida);
    expect(await saldoDaConta()).toBe(saldoAntes);
    expect((await lerUnidade(unidade.id)).situacao).toBe('VENDIDA');
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        appDb.query(`update venda set status = 'CANCELADA', cancelado_por = $2, cancelado_em = now(), motivo_cancelamento = 'direto no banco' where id = $1`, [venda.id, idAna]),
      ).rejects.toThrow(/possui recebimento valido/);
    });
    // Cancelar a venda no banco sem cancelar a cobrança também não passa.
    const { venda: outra } = await vendaConfirmada('Residencial Exemplo Cancelamento Incompleto');
    await comoApp(idAna, empresaAna, async () => {
      await appDb.query(`update venda set status = 'CANCELADA', cancelado_por = $2, cancelado_em = now(), motivo_cancelamento = 'direto no banco' where id = $1`, [outra.id, idAna]);
      await expect(appDb.query('set constraints all immediate')).rejects.toThrow(/cancelada nao pode manter documento ativo/);
    });

    // Estornada a baixa no financeiro (decisão explícita de alguém), o cancelamento passa.
    await ok(post(`/baixas/${recebida.parcelas[0]?.baixas[0]?.id}/estornar`, { versao: recebida.versao, motivo: 'Recebimento devolvido ao comprador.' }));
    const liberada = await lerVenda(venda.id);
    const cancelada = await ok<VendaDetalhe>(post(`/vendas/${venda.id}/cancelar`, { versao: liberada.versao, motivo: 'Distrato tratado fora do sistema.' }));
    expect(cancelada).toMatchObject({ status: 'CANCELADA', situacaoDaUnidade: 'DISPONIVEL' });
    // A baixa estornada continua no histórico do documento.
    const doc = await lerDocumento(recebida.id);
    expect(doc.status).toBe('CANCELADO');
    expect(doc.parcelas[0]?.baixas[0]).toMatchObject({ estornada: true, valorCentavos: '1000000' });
    expect((await lerObra(obraId)).acompanhamento).toMatchObject({ vendidas: 0, recebidoCentavos: '0' });
  });
});

describe('acompanhamento', () => {
  it('mostra disponíveis, reservadas e vendidas, tabela, vendas, documentado, recebido, saldo e parcelas abertas e vencidas', async () => {
    const obraId = await novaObra('Residencial Exemplo Acompanhamento');
    const vendida = await novaUnidade(obraId, { precoTabelaCentavos: '30000000' });
    const reservada = await novaUnidade(obraId, { precoTabelaCentavos: '20000000' });
    const disponivel = await novaUnidade(obraId, { precoTabelaCentavos: '10000000' });
    const inativa = await novaUnidade(obraId, { precoTabelaCentavos: '90000000' });
    await ok(put(`/unidades/${inativa.id}`, { identificacao: inativa.identificacao, tipo: inativa.tipo, bloco: inativa.bloco, areaM2: inativa.areaM2, precoTabelaCentavos: '90000000', ativo: false, versao: inativa.versao }));
    await ok(reservar(reservada.id, diego.id), 201);

    // Venda com uma parcela já vencida e duas futuras.
    const plano = [
      { tipo: 'ENTRADA', vencimento: '2020-01-10', valorCentavos: '8500001' },
      { tipo: 'PARCELA', vencimento: '2099-02-10', valorCentavos: '10000000' },
      { tipo: 'PARCELA', vencimento: '2099-03-10', valorCentavos: '10000000' },
    ];
    const venda = await ok<VendaDetalhe>(confirmar(await rascunho(vendida.id, carla.id, { parcelas: plano })));
    expect(venda.documento).toMatchObject({ atrasado: true });
    await ok(baixar(venda.documento?.parcelas[0]?.id, '2500001'), 201);
    await ok(baixar(venda.documento?.parcelas[1]?.id, '10000000'), 201);

    // Ruído que não pode entrar nos totais: rascunho, rascunho cancelado e venda cancelada.
    await rascunho(disponivel.id, diego.id);
    const descartada = await rascunho(disponivel.id, carla.id);
    await ok(post(`/vendas/${descartada.id}/cancelar`, { versao: descartada.versao, motivo: 'Rascunho descartado.' }));
    const desfeita = await ok<VendaDetalhe>(confirmar(await rascunho(disponivel.id, carla.id)));
    await ok(post(`/vendas/${desfeita.id}/cancelar`, { versao: desfeita.versao, motivo: 'Venda desfeita antes de pagar.' }));

    const daObra = await lerObra(obraId);
    expect(daObra.acompanhamento).toEqual({
      disponiveis: 1,
      reservadas: 1,
      vendidas: 1,
      inativas: 1,
      // Tabela das unidades ativas (300 + 200 + 100 mil) e a parte ainda não vendida.
      tabelaCentavos: '60000000',
      tabelaAVenderCentavos: '30000000',
      vendasConfirmadasCentavos: NEGOCIADO,
      documentadoCentavos: NEGOCIADO,
      recebidoCentavos: '12500001',
      saldoAReceberCentavos: '16000000',
      parcelasAbertas: { quantidade: 1, valorCentavos: '10000000' },
      parcelasVencidas: { quantidade: 1, valorCentavos: '6000000' },
    });
    // As medidas não se somam: documentado é a própria venda, e recebido + saldo = documentado.
    const a = daObra.acompanhamento;
    expect(BigInt(a.recebidoCentavos) + BigInt(a.saldoAReceberCentavos)).toBe(BigInt(a.documentadoCentavos));
    expect(a.documentadoCentavos).toBe(a.vendasConfirmadasCentavos);

    expect(daObra.unidades.map((u) => [u.identificacao, u.situacao, u.precoTabelaCentavos])).toEqual([
      [vendida.identificacao, 'VENDIDA', '30000000'],
      [reservada.identificacao, 'RESERVADA', '20000000'],
      [disponivel.identificacao, 'DISPONIVEL', '10000000'],
      [inativa.identificacao, 'INATIVA', '90000000'],
    ]);
    expect(daObra.vendas.map((v) => [v.status, v.recebidoCentavos, v.saldoAReceberCentavos])).toEqual([
      ['CANCELADA', '0', '0'],
      ['CANCELADA', '0', '0'],
      ['RASCUNHO', '0', '0'],
      ['CONFIRMADA', '12500001', '16000000'],
    ]);

    // No financeiro, o documento da venda aparece com a origem e entra uma vez só nos documentos da obra.
    const documentos = await documentosDaObra(obraId);
    expect(documentos.map((d) => [d.status, d.vendaNumero, d.unidadeIdentificacao, d.atrasado])).toEqual([
      ['CANCELADO', desfeita.numero, disponivel.identificacao, false],
      ['PARCIAL', venda.numero, vendida.identificacao, true],
    ]);
  });
});

describe('permissões e isolamento em unidades e vendas', () => {
  it('MEMBRO consulta tudo e não altera nada', async () => {
    const { obraId, unidade, venda } = await vendaConfirmada('Residencial Exemplo Permissões');
    const livre = await novaUnidade(obraId);
    const reservada = await ok<UnidadeDetalhe>(reservar(livre.id, diego.id), 201);
    const r = reservada.reservas[0];
    const outra = await rascunho(livre.id, diego.id);
    const m = marcos.cookie;

    expect(await lerObra(obraId, m)).toEqual({ ...(await lerObra(obraId)), papel: 'MEMBRO' });
    expect(await lerUnidade(unidade.id, m)).toEqual({ ...(await lerUnidade(unidade.id)), papel: 'MEMBRO' });
    expect(await lerVenda(venda.id, m)).toEqual({ ...venda, papel: 'MEMBRO' });

    const tentativas = [
      await post(`/obras/${obraId}/unidades`, corpoUnidade(), m),
      await put(`/unidades/${livre.id}`, { ...corpoUnidade(), ativo: true, versao: livre.versao }, m),
      await reservar(unidade.id, carla.id).then(() => post(`/unidades/${livre.id}/reservas`, { clienteId: carla.id, validaAte: validade() }, m)),
      await post(`/reservas/${r?.id}/cancelar`, { versao: r?.versao, motivo: 'Tentativa do membro.' }, m),
      await post(`/unidades/${livre.id}/vendas`, corpoVenda(carla.id), m),
      await put(`/vendas/${outra.id}`, { ...corpoVenda(carla.id), versao: outra.versao }, m),
      await post(`/vendas/${outra.id}/confirmar`, corpoConfirmar(outra), m),
      await post(`/vendas/${outra.id}/cancelar`, { versao: outra.versao, motivo: 'Tentativa do membro.' }, m),
      await post(`/vendas/${venda.id}/cancelar`, { versao: venda.versao, motivo: 'Tentativa do membro.' }, m),
    ];
    for (const [i, t] of tentativas.entries()) expect([t.statusCode, erroDe(t)], `tentativa ${i}: ${t.body}`).toEqual([403, 'SEM_PERMISSAO']);
    expect(await lerVenda(venda.id)).toEqual(venda);
    expect(await lerVenda(outra.id)).toEqual(outra);

    // O banco repete a regra: MEMBRO lê, mas não escreve.
    await comoApp(idMarcos, empresaAna, async () => {
      expect((await appDb.query('select 1 from unidade where obra_id = $1', [obraId])).rowCount).toBe(2);
      expect((await appDb.query('select 1 from venda where obra_id = $1', [obraId])).rowCount).toBe(2);
      expect((await appDb.query('select 1 from reserva where id = $1', [r?.id])).rowCount).toBe(1);
      expect((await appDb.query('update unidade set preco_tabela_centavos = 1 where id = $1', [livre.id])).rowCount).toBe(0);
      expect((await appDb.query(`update venda set observacoes = 'x' where id = $1`, [outra.id])).rowCount).toBe(0);
      expect((await appDb.query(`update reserva set cancelado_em = now() where id = $1`, [r?.id])).rowCount).toBe(0);
      expect((await appDb.query('delete from venda_parcela where venda_id = $1', [outra.id])).rowCount).toBe(0);
    });
    await comoApp(idMarcos, empresaAna, async () => {
      await expect(
        appDb.query(`insert into unidade (empresa_id, obra_id, identificacao, tipo, preco_tabela_centavos, criado_por, atualizado_por) values ($1, $2, 'Intrusa', 'CASA', 100, $3, $3)`, [empresaAna, obraId, idMarcos]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('outra empresa não lê nem altera unidades, reservas e vendas, por nenhuma rota', async () => {
    const { obraId, unidade, venda } = await vendaConfirmada('Residencial Exemplo Sigiloso');
    const livre = await novaUnidade(obraId, { identificacao: 'Cobertura Secreta' });
    const reservada = await ok<UnidadeDetalhe>(reservar(livre.id, diego.id), 201);
    const r = reservada.reservas[0];
    const outra = await rascunho(livre.id, diego.id);
    const b = bruno.cookie;

    const tentativas = [];
    for (const empresa of [empresaAna, empresaBruno]) {
      tentativas.push(
        await get(`/obras/${obraId}/unidades`, b, empresa),
        await get(`/unidades/${unidade.id}`, b, empresa),
        await get(`/vendas/${venda.id}`, b, empresa),
        await post(`/obras/${obraId}/unidades`, corpoUnidade(), b, empresa),
        await put(`/unidades/${livre.id}`, { ...corpoUnidade(), ativo: true, versao: livre.versao }, b, empresa),
        await post(`/unidades/${livre.id}/reservas`, { clienteId: carla.id, validaAte: validade() }, b, empresa),
        await post(`/reservas/${r?.id}/cancelar`, { versao: r?.versao, motivo: 'Tentativa de fora.' }, b, empresa),
        await post(`/unidades/${livre.id}/vendas`, corpoVenda(carla.id), b, empresa),
        await put(`/vendas/${outra.id}`, { ...corpoVenda(carla.id), versao: outra.versao }, b, empresa),
        await post(`/vendas/${outra.id}/confirmar`, corpoConfirmar(outra), b, empresa),
        await post(`/vendas/${venda.id}/cancelar`, { versao: venda.versao, motivo: 'Tentativa de fora.' }, b, empresa),
      );
    }
    for (const [i, t] of tentativas.entries()) {
      expect(t.statusCode, `tentativa ${i}: ${t.body}`).toBe(404);
      expect(t.body).not.toContain('Cobertura Secreta');
      expect(t.body).not.toContain(carla.nome);
    }
    expect(await lerVenda(venda.id)).toEqual(venda);
    expect(await lerVenda(outra.id)).toEqual(outra);

    // Comprador de outra empresa não entra em reserva nem em venda daqui.
    const clienteBruno = await ok<Parceiro>(post('/parceiros', { nome: 'Cliente do Bruno', ehFornecedor: false, ehCliente: true }, b, empresaBruno), 201);
    expect((await reservar(unidade.id, clienteBruno.id)).statusCode).toBe(404);
    expect((await post(`/unidades/${livre.id}/vendas`, corpoVenda(clienteBruno.id))).statusCode).toBe(404);

    // O banco isola as tabelas e recusa vínculos cruzados.
    await comoApp(idBruno, empresaBruno, async () => {
      for (const tabela of ['unidade', 'reserva', 'venda', 'venda_parcela', 'unidade_evento']) {
        expect((await appDb.query(`select 1 from ${tabela} where empresa_id = $1`, [empresaAna])).rowCount, tabela).toBe(0);
      }
      expect((await appDb.query('update unidade set preco_tabela_centavos = 1 where id = $1', [livre.id])).rowCount).toBe(0);
    });
    // Mesmo com o contexto da empresa de Ana: Bruno não é membro dela.
    await comoApp(idBruno, empresaAna, async () => {
      expect((await appDb.query('select 1 from venda where id = $1', [venda.id])).rowCount).toBe(0);
    });
    const obraBruno = (await ok<Obra>(post('/obras', { nome: 'Empreendimento do Bruno', tipo: 'EMPREENDIMENTO' }, b, empresaBruno), 201)).id;
    const unidadeBruno = await ok<UnidadeDetalhe>(post(`/obras/${obraBruno}/unidades`, corpoUnidade(), b, empresaBruno), 201);
    const semReserva = await novaUnidade(obraId);
    await comoApp(idAna, empresaAna, async () => {
      // Reserva daqui com cliente de lá: a chave composta com a empresa recusa.
      await expect(
        appDb.query(`insert into reserva (empresa_id, obra_id, unidade_id, cliente_id, valida_ate, criado_por) values ($1, $2, $3, $4, now() + interval '1 day', $5)`, [empresaAna, obraId, semReserva.id, clienteBruno.id, idAna]),
      ).rejects.toThrow(/reserva_cliente_fk/);
    });
    await comoApp(idAna, empresaAna, async () => {
      // Venda daqui em unidade de lá.
      await expect(
        appDb.query(`insert into venda (empresa_id, obra_id, unidade_id, cliente_id, numero, valor_negociado_centavos, criado_por, atualizado_por) values ($1, $2, $3, $4, 9001, 100, $5, $5)`, [empresaAna, obraId, unidadeBruno.id, carla.id, idAna]),
      ).rejects.toThrow(/venda_unidade_fk/);
    });
    await comoApp(idAna, empresaAna, async () => {
      // Documento a receber apontando para a venda, mas com outro comprador.
      await expect(
        appDb.query(
          `insert into documento_financeiro (empresa_id, natureza, parceiro_id, obra_id, venda_id, numero, descricao, data_emissao, competencia, valor_principal_centavos, chave_idempotencia, conteudo_hash, criado_por)
           values ($1, 'RECEBER', $2, $3, $4, 99001, 'x', '2026-04-01', '2026-04-01', $5, $6, 'x', $7)`,
          [empresaAna, diego.id, obraId, venda.id, NEGOCIADO, novaChave(), idAna],
        ),
      ).rejects.toThrow(/documento_venda_fk|documento_um_ativo_por_venda/);
    });
  });
});
