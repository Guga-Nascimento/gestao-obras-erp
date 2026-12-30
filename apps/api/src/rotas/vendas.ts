import {
  formatarCentavos,
  reservaCancelarSchema,
  reservaCriarSchema,
  unidadeAtualizarSchema,
  unidadeCriarSchema,
  vendaAtualizarSchema,
  vendaCancelarSchema,
  vendaConfirmarSchema,
  vendaCriarSchema,
  type AcompanhamentoDeVendas,
  type DocumentoDaVenda,
  type PapelMembro,
  type Reserva,
  type SituacaoUnidade,
  type StatusReserva,
  type StatusVenda,
  type TipoParcelaVenda,
  type TipoUnidade,
  type UnidadeDetalhe,
  type UnidadeEvento,
  type UnidadeResumo,
  type UnidadesDaObra,
  type VendaCriar,
  type VendaDetalhe,
  type VendaResumo,
} from '@gestao-obras/contracts';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import { baixa, documentoFinanceiro, obra, parceiro, reserva, unidade, unidadeEvento, venda, vendaParcela } from '../db/schema';
import { ErroApp, obraNaoEncontrada } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';
import { documentoJaRegistrado, gravarDocumento, lerCobrancas, registrarEventoFinanceiro, travarChave, travarDocumento, type NovoDocumento } from './financeiro';

const uuid = z.uuid();

const unidadeNaoEncontrada = () => new ErroApp(404, 'UNIDADE_NAO_ENCONTRADA', 'Unidade não encontrada.');
const reservaNaoEncontrada = () => new ErroApp(404, 'RESERVA_NAO_ENCONTRADA', 'Reserva não encontrada.');
const vendaNaoEncontrada = () => new ErroApp(404, 'VENDA_NAO_ENCONTRADA', 'Venda não encontrada.');
const conflitoVersao = (o: string) =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', `${o} foi alterada por outra pessoa. Recarregue e tente novamente.`);
const dadosInvalidos = (mensagem: string) => new ErroApp(400, 'DADOS_INVALIDOS', mensagem);

function idDaRota(params: unknown, campo: string, naoEncontrado: () => ErroApp): string {
  const id = uuid.safeParse((params as Record<string, unknown>)[campo]);
  if (!id.success) throw naoEncontrado();
  return id.data;
}

const vazio = sql``;
const iso = (coluna: string) => sql.raw(`to_char(${coluna} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

/**
 * Reserva que ainda segura a unidade: não cancelada, não convertida e com a validade no
 * futuro pelo relógio do servidor NESTE instante (clock_timestamp, não o início da
 * transação). Avaliada depois da trava da unidade, não depende de nenhuma rotina externa.
 */
const reservaValida = (alias: string) =>
  sql.raw(`${alias}.cancelado_em is null and ${alias}.convertida_em is null and ${alias}.valida_ate > clock_timestamp()`);

async function consultar<T>(tx: Transacao, consulta: SQL): Promise<T[]> {
  return (await tx.execute(consulta)).rows as T[];
}

async function registrarEvento(
  tx: Transacao,
  dados: { empresaId: string; obraId: string; unidadeId: string; reservaId?: string; vendaId?: string; tipo: string; descricao: string; usuarioId: string },
): Promise<void> {
  // Relógio real, e não o início da transação: dois eventos da mesma operação ficam em ordem.
  await tx.insert(unidadeEvento).values({ ...dados, criadoEm: sql`clock_timestamp()` });
}

/**
 * Trava a linha da unidade até o fim da transação. Reservar, cancelar reserva, editar,
 * confirmar e cancelar venda começam por aqui: duas operações sobre a mesma unidade nunca
 * se intercalam, e a disponibilidade é sempre conferida sobre dados já confirmados.
 */
async function travarUnidade(tx: Transacao, empresaId: string, unidadeId: string) {
  const [linha] = await tx
    .select()
    .from(unidade)
    .where(and(eq(unidade.id, unidadeId), eq(unidade.empresaId, empresaId)))
    .for('update');
  if (!linha) throw unidadeNaoEncontrada();
  return linha;
}

/** Comprador ou interessado: parceiro da empresa, com papel de cliente e ativo. */
async function conferirCliente(tx: Transacao, empresaId: string, clienteId: string) {
  const [cliente] = await tx
    .select({ nome: parceiro.nome, ativo: parceiro.ativo, ehCliente: parceiro.ehCliente })
    .from(parceiro)
    .where(and(eq(parceiro.id, clienteId), eq(parceiro.empresaId, empresaId)));
  if (!cliente) throw new ErroApp(404, 'PARCEIRO_NAO_ENCONTRADO', 'Cliente não encontrado.');
  if (!cliente.ehCliente) throw dadosInvalidos('O parceiro escolhido não tem o papel de cliente.');
  if (!cliente.ativo) throw new ErroApp(409, 'PARCEIRO_INATIVO', 'Este cliente está inativo.');
  return cliente;
}

type ReservaAtiva = { id: string; unidade_id: string; cliente_id: string; cliente_nome: string; valida_ate: string; versao: number };

/** Reserva válida da unidade neste instante, se houver. */
async function reservaValidaDaUnidade(tx: Transacao, empresaId: string, unidadeId: string): Promise<ReservaAtiva | null> {
  const [linha] = await consultar<ReservaAtiva>(
    tx,
    sql`select r.id, r.unidade_id, r.cliente_id, p.nome as cliente_nome, ${iso('r.valida_ate')} as valida_ate, r.versao
        from reserva r join parceiro p on p.id = r.cliente_id
        where r.empresa_id = ${empresaId} and r.unidade_id = ${unidadeId} and ${reservaValida('r')}`,
  );
  return linha ?? null;
}

async function vendaConfirmadaDaUnidade(tx: Transacao, empresaId: string, unidadeId: string) {
  const [linha] = await tx
    .select({ id: venda.id, numero: venda.numero })
    .from(venda)
    .where(and(eq(venda.unidadeId, unidadeId), eq(venda.empresaId, empresaId), eq(venda.status, 'CONFIRMADA')));
  return linha ?? null;
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

interface FiltroUnidades {
  obraId?: string;
  unidadeId?: string;
}

async function lerUnidades(tx: Transacao, empresaId: string, filtro: FiltroUnidades): Promise<UnidadeResumo[]> {
  const onde = sql`${filtro.obraId ? sql`and u.obra_id = ${filtro.obraId}` : vazio} ${filtro.unidadeId ? sql`and u.id = ${filtro.unidadeId}` : vazio}`;
  const unidades = await consultar<{
    id: string;
    obra_id: string;
    identificacao: string;
    tipo: TipoUnidade;
    bloco: string | null;
    area: string | null;
    preco: string;
    ativo: boolean;
    versao: number;
  }>(
    tx,
    sql`select u.id, u.obra_id, u.identificacao, u.tipo, u.bloco, trim_scale(u.area_m2)::text as area,
               u.preco_tabela_centavos::text as preco, u.ativo, u.versao
        from unidade u
        where u.empresa_id = ${empresaId} ${onde}
        order by u.bloco nulls first, u.identificacao, u.id`,
  );
  const reservas = await consultar<ReservaAtiva>(
    tx,
    sql`select r.id, r.unidade_id, r.cliente_id, p.nome as cliente_nome, ${iso('r.valida_ate')} as valida_ate, r.versao
        from reserva r join parceiro p on p.id = r.cliente_id join unidade u on u.id = r.unidade_id
        where r.empresa_id = ${empresaId} and ${reservaValida('r')} ${onde}`,
  );
  const vendidas = await consultar<{ id: string; unidade_id: string; numero: number; cliente_nome: string; valor: string }>(
    tx,
    sql`select v.id, v.unidade_id, v.numero, p.nome as cliente_nome, v.valor_negociado_centavos::text as valor
        from venda v join parceiro p on p.id = v.cliente_id join unidade u on u.id = v.unidade_id
        where v.empresa_id = ${empresaId} and v.status = 'CONFIRMADA' ${onde}`,
  );

  return unidades.map((u) => {
    const vendida = vendidas.find((v) => v.unidade_id === u.id);
    const reservada = reservas.find((r) => r.unidade_id === u.id);
    // A situação é calculada: não existe unidade vendida sem venda confirmada.
    const situacao: SituacaoUnidade = vendida ? 'VENDIDA' : reservada ? 'RESERVADA' : u.ativo ? 'DISPONIVEL' : 'INATIVA';
    return {
      id: u.id,
      obraId: u.obra_id,
      identificacao: u.identificacao,
      tipo: u.tipo,
      bloco: u.bloco,
      areaM2: u.area,
      precoTabelaCentavos: u.preco,
      ativo: u.ativo,
      situacao,
      versao: u.versao,
      reserva: reservada ? { id: reservada.id, clienteId: reservada.cliente_id, clienteNome: reservada.cliente_nome, validaAte: reservada.valida_ate } : null,
      venda: vendida ? { id: vendida.id, numero: vendida.numero, clienteNome: vendida.cliente_nome, valorNegociadoCentavos: vendida.valor } : null,
    };
  });
}

interface FiltroVendas {
  obraId?: string;
  unidadeId?: string;
  vendaId?: string;
}

async function lerVendas(tx: Transacao, empresaId: string, filtro: FiltroVendas): Promise<VendaResumo[]> {
  const linhas = await consultar<{
    id: string;
    numero: number;
    status: StatusVenda;
    obra_id: string;
    unidade_id: string;
    identificacao: string;
    cliente_id: string;
    cliente_nome: string;
    valor: string;
    recebido: string;
    criado_em: string;
    confirmado_em: string | null;
  }>(
    tx,
    sql`select v.id, v.numero, v.status, v.obra_id, v.unidade_id, u.identificacao, v.cliente_id, p.nome as cliente_nome,
               v.valor_negociado_centavos::text as valor, ${iso('v.criado_em')} as criado_em, ${iso('v.confirmado_em')} as confirmado_em,
               coalesce((select sum(b.valor_centavos) from baixa b join documento_financeiro d on d.id = b.documento_id
                         where d.venda_id = v.id and d.cancelado_em is null and b.estornado_em is null), 0)::text as recebido
        from venda v join unidade u on u.id = v.unidade_id join parceiro p on p.id = v.cliente_id
        where v.empresa_id = ${empresaId}
          ${filtro.obraId ? sql`and v.obra_id = ${filtro.obraId}` : vazio}
          ${filtro.unidadeId ? sql`and v.unidade_id = ${filtro.unidadeId}` : vazio}
          ${filtro.vendaId ? sql`and v.id = ${filtro.vendaId}` : vazio}
        order by v.numero desc`,
  );
  return linhas.map((v) => {
    const confirmada = v.status === 'CONFIRMADA';
    return {
      id: v.id,
      numero: v.numero,
      status: v.status,
      obraId: v.obra_id,
      unidadeId: v.unidade_id,
      unidadeIdentificacao: v.identificacao,
      clienteId: v.cliente_id,
      clienteNome: v.cliente_nome,
      valorNegociadoCentavos: v.valor,
      // Só a venda confirmada tem cobrança vigente; rascunho e cancelada ficam fora dos totais.
      recebidoCentavos: confirmada ? v.recebido : '0',
      saldoAReceberCentavos: confirmada ? (BigInt(v.valor) - BigInt(v.recebido)).toString() : '0',
      criadoEm: v.criado_em,
      confirmadoEm: v.confirmado_em,
    };
  });
}

async function lerEventos(tx: Transacao, empresaId: string, filtro: { unidadeId?: string; vendaId?: string }): Promise<UnidadeEvento[]> {
  const linhas = await consultar<{ id: string; tipo: string; descricao: string; usuario_nome: string; criado_em: string }>(
    tx,
    sql`select e.id, e.tipo, e.descricao, u.name as usuario_nome, ${iso('e.criado_em')} as criado_em
        from unidade_evento e join auth_user u on u.id = e.usuario_id
        where e.empresa_id = ${empresaId}
          ${filtro.unidadeId ? sql`and e.unidade_id = ${filtro.unidadeId}` : vazio}
          ${filtro.vendaId ? sql`and e.venda_id = ${filtro.vendaId}` : vazio}
        order by e.criado_em, e.id`,
  );
  return linhas.map((e) => ({ id: e.id, tipo: e.tipo, descricao: e.descricao, usuarioNome: e.usuario_nome, criadoEm: e.criado_em }));
}

async function carregarUnidade(tx: Transacao, empresaId: string, unidadeId: string, papel: PapelMembro): Promise<UnidadeDetalhe> {
  const [resumo] = await lerUnidades(tx, empresaId, { unidadeId });
  if (!resumo) throw unidadeNaoEncontrada();
  const [extra] = await consultar<{ obra_nome: string; criado_por_nome: string | null; criado_em: string }>(
    tx,
    sql`select o.nome as obra_nome, (select a.name from auth_user a where a.id = u.criado_por) as criado_por_nome, ${iso('u.criado_em')} as criado_em
        from unidade u join obra o on o.id = u.obra_id where u.id = ${unidadeId} and u.empresa_id = ${empresaId}`,
  );
  const reservas = await consultar<{
    id: string;
    cliente_id: string;
    cliente_nome: string;
    status: StatusReserva;
    valida_ate: string;
    observacoes: string | null;
    versao: number;
    criado_por_nome: string | null;
    criado_em: string;
    cancelado_por_nome: string | null;
    cancelado_em: string | null;
    motivo_cancelamento: string | null;
    venda_id: string | null;
    venda_numero: number | null;
    convertida_em: string | null;
  }>(
    tx,
    sql`select r.id, r.cliente_id, p.nome as cliente_nome, ${iso('r.valida_ate')} as valida_ate, r.observacoes, r.versao,
               case when r.cancelado_em is not null then 'CANCELADA'
                    when r.convertida_em is not null then 'CONVERTIDA'
                    when r.valida_ate <= clock_timestamp() then 'EXPIRADA'
                    else 'VALIDA' end as status,
               (select a.name from auth_user a where a.id = r.criado_por) as criado_por_nome, ${iso('r.criado_em')} as criado_em,
               (select a.name from auth_user a where a.id = r.cancelado_por) as cancelado_por_nome, ${iso('r.cancelado_em')} as cancelado_em,
               r.motivo_cancelamento, r.venda_id, v.numero as venda_numero, ${iso('r.convertida_em')} as convertida_em
        from reserva r join parceiro p on p.id = r.cliente_id left join venda v on v.id = r.venda_id
        where r.empresa_id = ${empresaId} and r.unidade_id = ${unidadeId}
        order by r.criado_em desc, r.id`,
  );
  return {
    ...resumo,
    papel,
    obraNome: extra?.obra_nome ?? '',
    criadoPorNome: extra?.criado_por_nome ?? '',
    criadoEm: extra?.criado_em ?? '',
    reservas: reservas.map(
      (r): Reserva => ({
        id: r.id,
        unidadeId,
        clienteId: r.cliente_id,
        clienteNome: r.cliente_nome,
        status: r.status,
        validaAte: r.valida_ate,
        observacoes: r.observacoes,
        versao: r.versao,
        criadoPorNome: r.criado_por_nome ?? '',
        criadoEm: r.criado_em,
        canceladoPorNome: r.cancelado_por_nome,
        canceladoEm: r.cancelado_em,
        motivoCancelamento: r.motivo_cancelamento,
        vendaId: r.venda_id,
        vendaNumero: r.venda_numero,
        convertidaEm: r.convertida_em,
      }),
    ),
    vendas: await lerVendas(tx, empresaId, { unidadeId }),
    eventos: await lerEventos(tx, empresaId, { unidadeId }),
  };
}

async function carregarVenda(tx: Transacao, empresaId: string, vendaId: string, papel: PapelMembro): Promise<VendaDetalhe> {
  const [resumo] = await lerVendas(tx, empresaId, { vendaId });
  if (!resumo) throw vendaNaoEncontrada();
  const [extra] = await consultar<{
    versao: number;
    obra_nome: string;
    preco_venda: string | null;
    preco_unidade: string;
    observacoes: string | null;
    criado_por_nome: string | null;
    confirmado_por_nome: string | null;
    cancelado_por_nome: string | null;
    cancelado_em: string | null;
    motivo_cancelamento: string | null;
  }>(
    tx,
    sql`select v.versao, o.nome as obra_nome, v.preco_tabela_centavos::text as preco_venda, u.preco_tabela_centavos::text as preco_unidade,
               v.observacoes, v.motivo_cancelamento, ${iso('v.cancelado_em')} as cancelado_em,
               (select a.name from auth_user a where a.id = v.criado_por) as criado_por_nome,
               (select a.name from auth_user a where a.id = v.confirmado_por) as confirmado_por_nome,
               (select a.name from auth_user a where a.id = v.cancelado_por) as cancelado_por_nome
        from venda v join obra o on o.id = v.obra_id join unidade u on u.id = v.unidade_id
        where v.id = ${vendaId} and v.empresa_id = ${empresaId}`,
  );
  if (!extra) throw vendaNaoEncontrada();

  const parcelas = await tx
    .select({ numero: vendaParcela.numero, tipo: vendaParcela.tipo, vencimento: vendaParcela.vencimento, valor: vendaParcela.valorCentavos })
    .from(vendaParcela)
    .where(and(eq(vendaParcela.vendaId, vendaId), eq(vendaParcela.empresaId, empresaId)))
    .orderBy(asc(vendaParcela.numero));

  // A cobrança é o documento do financeiro. Ativa na venda confirmada; na cancelada, o
  // documento cancelado continua visível (o mais recente).
  const cobrancas = await lerCobrancas(tx, empresaId, { vendaId });
  const cobranca = cobrancas.find((c) => c.resumo.status !== 'CANCELADO') ?? cobrancas[0];
  const documento: DocumentoDaVenda | null = cobranca
    ? {
        id: cobranca.resumo.id,
        numero: cobranca.resumo.numero,
        status: cobranca.resumo.status,
        atrasado: cobranca.resumo.atrasado,
        valorPrincipalCentavos: cobranca.resumo.valorPrincipalCentavos,
        baixadoCentavos: cobranca.resumo.baixadoCentavos,
        saldoCentavos: cobranca.resumo.saldoCentavos,
        parcelas: cobranca.parcelas,
      }
    : null;

  const [daUnidade] = await lerUnidades(tx, empresaId, { unidadeId: resumo.unidadeId });
  const semRecebimento = !documento || documento.baixadoCentavos === '0';
  return {
    ...resumo,
    papel,
    versao: extra.versao,
    obraNome: extra.obra_nome,
    precoTabelaCentavos: extra.preco_venda ?? extra.preco_unidade,
    observacoes: extra.observacoes,
    parcelas: parcelas.map((p) => ({ numero: p.numero, tipo: p.tipo, vencimento: p.vencimento, valorCentavos: p.valor.toString() })),
    criadoPorNome: extra.criado_por_nome ?? '',
    confirmadoPorNome: extra.confirmado_por_nome,
    canceladoPorNome: extra.cancelado_por_nome,
    canceladoEm: extra.cancelado_em,
    motivoCancelamento: extra.motivo_cancelamento,
    documento,
    reservaDaUnidade: daUnidade?.reserva ?? null,
    situacaoDaUnidade: daUnidade?.situacao ?? 'INATIVA',
    podeCancelar: resumo.status === 'RASCUNHO' || (resumo.status === 'CONFIRMADA' && semRecebimento),
    eventos: await lerEventos(tx, empresaId, { vendaId }),
  };
}

/**
 * Acompanhamento do empreendimento. Preço de tabela, venda confirmada, documento e
 * recebimento são quatro medidas diferentes: aparecem lado a lado e nunca são somadas.
 */
async function acompanhar(tx: Transacao, empresaId: string, obraId: string, unidades: UnidadeResumo[], vendas: VendaResumo[]): Promise<AcompanhamentoDeVendas> {
  const conta = (s: SituacaoUnidade) => unidades.filter((u) => u.situacao === s).length;
  const soma = (valores: string[]) => valores.reduce((total, v) => total + BigInt(v), 0n).toString();
  const ativas = unidades.filter((u) => u.ativo);

  // Só as cobranças ativas das vendas: documento de venda cancelada fica fora.
  const cobrancas = (await lerCobrancas(tx, empresaId, { obraId, deVenda: true })).filter((c) => c.resumo.status !== 'CANCELADO');
  const pendentes = cobrancas.flatMap((c) => c.parcelas).filter((p) => BigInt(p.saldoCentavos) > 0n);
  const grupo = (parcelas: typeof pendentes) => ({ quantidade: parcelas.length, valorCentavos: soma(parcelas.map((p) => p.saldoCentavos)) });

  return {
    disponiveis: conta('DISPONIVEL'),
    reservadas: conta('RESERVADA'),
    vendidas: conta('VENDIDA'),
    inativas: conta('INATIVA'),
    tabelaCentavos: soma(ativas.map((u) => u.precoTabelaCentavos)),
    tabelaAVenderCentavos: soma(ativas.filter((u) => u.situacao !== 'VENDIDA').map((u) => u.precoTabelaCentavos)),
    vendasConfirmadasCentavos: soma(vendas.filter((v) => v.status === 'CONFIRMADA').map((v) => v.valorNegociadoCentavos)),
    documentadoCentavos: soma(cobrancas.map((c) => c.resumo.valorPrincipalCentavos)),
    recebidoCentavos: soma(cobrancas.map((c) => c.resumo.baixadoCentavos)),
    saldoAReceberCentavos: soma(cobrancas.map((c) => c.resumo.saldoCentavos)),
    parcelasAbertas: grupo(pendentes.filter((p) => p.status !== 'VENCIDA')),
    parcelasVencidas: grupo(pendentes.filter((p) => p.status === 'VENCIDA')),
  };
}

// ---------------------------------------------------------------------------
// Gravação
// ---------------------------------------------------------------------------

async function identificacaoEmUso(tx: Transacao, empresaId: string, obraId: string, identificacao: string, ignorar?: string): Promise<boolean> {
  const linhas = await consultar<{ id: string }>(
    tx,
    sql`select id from unidade where empresa_id = ${empresaId} and obra_id = ${obraId} and lower(identificacao) = lower(${identificacao})`,
  );
  return linhas.some((l) => l.id !== ignorar);
}

const unidadeDuplicada = () => new ErroApp(409, 'UNIDADE_DUPLICADA', 'Já existe uma unidade com esta identificação neste empreendimento.');

async function gravarParcelas(tx: Transacao, empresaId: string, vendaId: string, parcelas: VendaCriar['parcelas']): Promise<void> {
  await tx.delete(vendaParcela).where(and(eq(vendaParcela.vendaId, vendaId), eq(vendaParcela.empresaId, empresaId)));
  if (parcelas.length === 0) return;
  await tx.insert(vendaParcela).values(
    parcelas.map((p, indice) => ({ empresaId, vendaId, numero: indice + 1, tipo: p.tipo as TipoParcelaVenda, vencimento: p.vencimento, valorCentavos: BigInt(p.valorCentavos) })),
  );
}

async function buscarVenda(tx: Transacao, empresaId: string, vendaId: string, travar = false) {
  const consulta = tx.select().from(venda).where(and(eq(venda.id, vendaId), eq(venda.empresaId, empresaId)));
  const [linha] = travar ? await consulta.for('update') : await consulta;
  if (!linha) throw vendaNaoEncontrada();
  return linha;
}

export async function rotasVendas(app: FastifyInstance): Promise<void> {
  // -------------------------------------------------------------------------
  // Unidades
  // -------------------------------------------------------------------------

  /** Unidades do empreendimento, as suas vendas e o acompanhamento comercial e financeiro. */
  app.get('/api/empresas/:empresaId/obras/:obraId/unidades', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<UnidadesDaObra> => {
      const obraId = idDaRota(request.params, 'obraId', obraNaoEncontrada);
      const [daObra] = await tx.select({ id: obra.id, nome: obra.nome, tipo: obra.tipo }).from(obra).where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id)));
      if (!daObra) throw obraNaoEncontrada();
      const unidades = await lerUnidades(tx, empresa.id, { obraId });
      const vendas = await lerVendas(tx, empresa.id, { obraId });
      return { papel, obra: daObra, acompanhamento: await acompanhar(tx, empresa.id, obraId, unidades, vendas), unidades, vendas };
    }),
  );

  app.post('/api/empresas/:empresaId/obras/:obraId/unidades', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const obraId = idDaRota(request.params, 'obraId', obraNaoEncontrada);
      const dados = unidadeCriarSchema.parse(request.body);

      // A trava na obra enfileira criações simultâneas com a mesma identificação.
      const [daObra] = await tx.select({ tipo: obra.tipo }).from(obra).where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id))).for('update');
      if (!daObra) throw obraNaoEncontrada();
      if (daObra.tipo !== 'EMPREENDIMENTO') {
        throw new ErroApp(409, 'OBRA_NAO_E_EMPREENDIMENTO', 'Unidades só existem em obras do tipo empreendimento próprio.');
      }
      if (await identificacaoEmUso(tx, empresa.id, obraId, dados.identificacao)) throw unidadeDuplicada();

      const [nova] = await tx
        .insert(unidade)
        .values({
          empresaId: empresa.id,
          obraId,
          identificacao: dados.identificacao,
          tipo: dados.tipo,
          bloco: dados.bloco,
          areaM2: dados.areaM2,
          precoTabelaCentavos: BigInt(dados.precoTabelaCentavos),
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: unidade.id });
      if (!nova) throw new Error('inclusão de unidade não retornou linha');
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId,
        unidadeId: nova.id,
        tipo: 'UNIDADE_CRIADA',
        descricao: `Unidade ${dados.identificacao} cadastrada com preço de tabela de ${formatarCentavos(dados.precoTabelaCentavos)}.`,
        usuarioId: usuario.id,
      });
      return carregarUnidade(tx, empresa.id, nova.id, papel);
    });
    reply.status(201);
    return criada;
  });

  app.get('/api/empresas/:empresaId/unidades/:unidadeId', (request) =>
    comEmpresa(request, ({ tx, empresa, papel }) => carregarUnidade(tx, empresa.id, idDaRota(request.params, 'unidadeId', unidadeNaoEncontrada), papel)),
  );

  /**
   * Edita a unidade. O preço de tabela pode mudar a qualquer momento: a venda confirmada
   * guarda a sua própria cópia. Unidade reservada ou vendida não é inativada.
   */
  app.put('/api/empresas/:empresaId/unidades/:unidadeId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const unidadeId = idDaRota(request.params, 'unidadeId', unidadeNaoEncontrada);
      const dados = unidadeAtualizarSchema.parse(request.body);

      const atual = await travarUnidade(tx, empresa.id, unidadeId);
      if (atual.versao !== dados.versao) throw conflitoVersao('A unidade');
      if (await identificacaoEmUso(tx, empresa.id, atual.obraId, dados.identificacao, unidadeId)) throw unidadeDuplicada();
      if (atual.ativo && !dados.ativo) {
        if ((await vendaConfirmadaDaUnidade(tx, empresa.id, unidadeId)) || (await reservaValidaDaUnidade(tx, empresa.id, unidadeId))) {
          throw new ErroApp(409, 'UNIDADE_EM_USO', 'Unidade reservada ou vendida não pode ser inativada.');
        }
      }

      await tx
        .update(unidade)
        .set({
          identificacao: dados.identificacao,
          tipo: dados.tipo,
          bloco: dados.bloco,
          areaM2: dados.areaM2,
          precoTabelaCentavos: BigInt(dados.precoTabelaCentavos),
          ativo: dados.ativo,
          versao: sql`${unidade.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(unidade.id, unidadeId), eq(unidade.empresaId, empresa.id)));

      const mudancas: string[] = [];
      const novoPreco = BigInt(dados.precoTabelaCentavos);
      if (novoPreco !== atual.precoTabelaCentavos) mudancas.push(`preço de tabela de ${formatarCentavos(atual.precoTabelaCentavos)} para ${formatarCentavos(novoPreco)}`);
      if (dados.identificacao !== atual.identificacao) mudancas.push(`identificação de ${atual.identificacao} para ${dados.identificacao}`);
      if (dados.ativo !== atual.ativo) mudancas.push(dados.ativo ? 'unidade reativada' : 'unidade inativada');
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId: atual.obraId,
        unidadeId,
        tipo: 'UNIDADE_ALTERADA',
        descricao: mudancas.length > 0 ? `Unidade alterada: ${mudancas.join('; ')}.` : 'Dados da unidade alterados.',
        usuarioId: usuario.id,
      });
      return carregarUnidade(tx, empresa.id, unidadeId, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Reservas. Não geram cobrança nem movimentação financeira.
  // -------------------------------------------------------------------------

  /**
   * Reserva a unidade para um cliente. Com a unidade travada: confere a validade pelo relógio
   * do servidor, recusa unidade vendida e recusa se já houver reserva válida. Reserva
   * expirada não impede nada, sem depender de rotina externa.
   */
  app.post('/api/empresas/:empresaId/unidades/:unidadeId/reservas', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const unidadeId = idDaRota(request.params, 'unidadeId', unidadeNaoEncontrada);
      const dados = reservaCriarSchema.parse(request.body);

      const daUnidade = await travarUnidade(tx, empresa.id, unidadeId);
      if (!daUnidade.ativo) throw new ErroApp(409, 'UNIDADE_INATIVA', 'Esta unidade está inativa e não pode ser reservada.');
      const cliente = await conferirCliente(tx, empresa.id, dados.clienteId);

      const [relogio] = await consultar<{ futura: boolean }>(tx, sql`select ${dados.validaAte}::timestamptz > clock_timestamp() as futura`);
      if (!relogio?.futura) throw dadosInvalidos('A validade da reserva precisa estar no futuro.');

      const vendida = await vendaConfirmadaDaUnidade(tx, empresa.id, unidadeId);
      if (vendida) throw new ErroApp(409, 'UNIDADE_VENDIDA', `Esta unidade já foi vendida (venda nº ${vendida.numero}) e não pode ser reservada.`);
      const existente = await reservaValidaDaUnidade(tx, empresa.id, unidadeId);
      if (existente) {
        throw new ErroApp(409, 'UNIDADE_RESERVADA', `Esta unidade já tem uma reserva válida, para ${existente.cliente_nome}. Cancele a reserva atual antes de criar outra.`);
      }

      const [nova] = await tx
        .insert(reserva)
        .values({
          empresaId: empresa.id,
          obraId: daUnidade.obraId,
          unidadeId,
          clienteId: dados.clienteId,
          validaAte: new Date(dados.validaAte),
          observacoes: dados.observacoes,
          criadoPor: usuario.id,
        })
        .returning({ id: reserva.id });
      if (!nova) throw new Error('inclusão de reserva não retornou linha');
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId: daUnidade.obraId,
        unidadeId,
        reservaId: nova.id,
        tipo: 'RESERVA_CRIADA',
        descricao: `Unidade reservada para ${cliente.nome}.`,
        usuarioId: usuario.id,
      });
      return carregarUnidade(tx, empresa.id, unidadeId, papel);
    });
    reply.status(201);
    return criada;
  });

  /** Cancela uma reserva válida, com motivo e versão. O registro permanece no histórico. */
  app.post('/api/empresas/:empresaId/reservas/:reservaId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const reservaId = idDaRota(request.params, 'reservaId', reservaNaoEncontrada);
      const dados = reservaCancelarSchema.parse(request.body);

      const [alvo] = await tx.select({ unidadeId: reserva.unidadeId }).from(reserva).where(and(eq(reserva.id, reservaId), eq(reserva.empresaId, empresa.id)));
      if (!alvo) throw reservaNaoEncontrada();
      const daUnidade = await travarUnidade(tx, empresa.id, alvo.unidadeId);
      // Relida sob a trava: a validade é reavaliada pelo relógio do servidor.
      const [atual] = await consultar<{ versao: number; valida: boolean; cliente_nome: string }>(
        tx,
        sql`select r.versao, (${reservaValida('r')}) as valida, p.nome as cliente_nome
            from reserva r join parceiro p on p.id = r.cliente_id where r.id = ${reservaId} and r.empresa_id = ${empresa.id}`,
      );
      if (!atual) throw reservaNaoEncontrada();
      if (!atual.valida) throw new ErroApp(409, 'RESERVA_NAO_VALIDA', 'Esta reserva já foi cancelada, convertida em venda ou expirou.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A reserva');

      await tx
        .update(reserva)
        .set({ canceladoPor: usuario.id, canceladoEm: sql`now()`, motivoCancelamento: dados.motivo, versao: sql`${reserva.versao} + 1`, atualizadoEm: sql`now()` })
        .where(and(eq(reserva.id, reservaId), eq(reserva.empresaId, empresa.id)));
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId: daUnidade.obraId,
        unidadeId: alvo.unidadeId,
        reservaId,
        tipo: 'RESERVA_CANCELADA',
        descricao: `Reserva de ${atual.cliente_nome} cancelada. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarUnidade(tx, empresa.id, alvo.unidadeId, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Vendas
  // -------------------------------------------------------------------------

  /** Rascunho de venda. Não bloqueia a unidade: quem segura a unidade é a reserva ou a confirmação. */
  app.post('/api/empresas/:empresaId/unidades/:unidadeId/vendas', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const unidadeId = idDaRota(request.params, 'unidadeId', unidadeNaoEncontrada);
      const dados = vendaCriarSchema.parse(request.body);

      const daUnidade = await travarUnidade(tx, empresa.id, unidadeId);
      if (!daUnidade.ativo) throw new ErroApp(409, 'UNIDADE_INATIVA', 'Esta unidade está inativa e não pode ser vendida.');
      await conferirCliente(tx, empresa.id, dados.clienteId);

      // Numeração sequencial por empresa.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`venda:${empresa.id}`}, 0))`);
      const [ultima] = await tx.select({ numero: sql<number>`coalesce(max(${venda.numero}), 0)::int` }).from(venda).where(eq(venda.empresaId, empresa.id));
      const [nova] = await tx
        .insert(venda)
        .values({
          empresaId: empresa.id,
          obraId: daUnidade.obraId,
          unidadeId,
          clienteId: dados.clienteId,
          numero: (ultima?.numero ?? 0) + 1,
          valorNegociadoCentavos: BigInt(dados.valorNegociadoCentavos),
          observacoes: dados.observacoes,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: venda.id, numero: venda.numero });
      if (!nova) throw new Error('inclusão de venda não retornou linha');
      await gravarParcelas(tx, empresa.id, nova.id, dados.parcelas);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId: daUnidade.obraId,
        unidadeId,
        vendaId: nova.id,
        tipo: 'VENDA_CRIADA',
        descricao: `Venda nº ${nova.numero} criada em rascunho, no valor de ${formatarCentavos(dados.valorNegociadoCentavos)}.`,
        usuarioId: usuario.id,
      });
      return carregarVenda(tx, empresa.id, nova.id, papel);
    });
    reply.status(201);
    return criada;
  });

  app.get('/api/empresas/:empresaId/vendas/:vendaId', (request) =>
    comEmpresa(request, ({ tx, empresa, papel }) => carregarVenda(tx, empresa.id, idDaRota(request.params, 'vendaId', vendaNaoEncontrada), papel)),
  );

  /** Edita o rascunho: comprador, valor negociado e condições comerciais. */
  app.put('/api/empresas/:empresaId/vendas/:vendaId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const vendaId = idDaRota(request.params, 'vendaId', vendaNaoEncontrada);
      const dados = vendaAtualizarSchema.parse(request.body);

      const alvo = await buscarVenda(tx, empresa.id, vendaId);
      await travarUnidade(tx, empresa.id, alvo.unidadeId);
      const atual = await buscarVenda(tx, empresa.id, vendaId, true);
      if (atual.status !== 'RASCUNHO') throw new ErroApp(409, 'VENDA_NAO_EDITAVEL', 'Só venda em rascunho pode ser editada. Dados comerciais confirmados são imutáveis.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A venda');
      await conferirCliente(tx, empresa.id, dados.clienteId);

      await tx
        .update(venda)
        .set({
          clienteId: dados.clienteId,
          valorNegociadoCentavos: BigInt(dados.valorNegociadoCentavos),
          observacoes: dados.observacoes,
          versao: sql`${venda.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(venda.id, vendaId), eq(venda.empresaId, empresa.id)));
      await gravarParcelas(tx, empresa.id, vendaId, dados.parcelas);
      return carregarVenda(tx, empresa.id, vendaId, papel);
    }),
  );

  /**
   * Confirma a venda e cria o documento a receber na mesma transação.
   * Ordem das travas: chave de idempotência, unidade, venda, documento.
   * Com a unidade travada, tudo é conferido de novo: disponibilidade, reserva, comprador,
   * versão e condições comerciais. O reenvio idêntico devolve a mesma venda e o mesmo
   * documento, sem repetir parcelas nem eventos.
   */
  app.post('/api/empresas/:empresaId/vendas/:vendaId/confirmar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const vendaId = idDaRota(request.params, 'vendaId', vendaNaoEncontrada);
      const dados = vendaConfirmarSchema.parse(request.body);

      await travarChave(tx, empresa.id, dados.chaveIdempotencia);
      const alvo = await buscarVenda(tx, empresa.id, vendaId);
      const daUnidade = await travarUnidade(tx, empresa.id, alvo.unidadeId);
      const atual = await buscarVenda(tx, empresa.id, vendaId, true);
      const parcelas = await tx
        .select({ vencimento: vendaParcela.vencimento, valor: vendaParcela.valorCentavos })
        .from(vendaParcela)
        .where(and(eq(vendaParcela.vendaId, vendaId), eq(vendaParcela.empresaId, empresa.id)))
        .orderBy(asc(vendaParcela.numero));

      // Reenvio: a identidade da operação original é a do documento já gravado com esta chave
      // PARA ESTA VENDA. A descrição dele é um registro histórico, escrito com a identificação
      // que a unidade tinha na confirmação; a identificação é um dado cadastral que pode ser
      // corrigido depois, e essa correção não muda a operação original. Por isso a descrição
      // comparada é a persistida, nunca uma reconstruída com o cadastro de hoje.
      // Documento da mesma chave em outra venda (ou sem venda) não empresta nada: a origem
      // continua no conteúdo comparado e a chamada termina em conflito.
      const [gravado] = await tx
        .select({ vendaId: documentoFinanceiro.vendaId, descricao: documentoFinanceiro.descricao })
        .from(documentoFinanceiro)
        .where(and(eq(documentoFinanceiro.empresaId, empresa.id), eq(documentoFinanceiro.chaveIdempotencia, dados.chaveIdempotencia)));
      const descricao = gravado?.vendaId === vendaId ? gravado.descricao : `Venda nº ${atual.numero} — unidade ${daUnidade.identificacao}`;

      // Cliente, obra, origem, valor e parcelas vêm da venda; quem chama só informa emissão e competência.
      const novo: NovoDocumento = {
        empresaId: empresa.id,
        usuarioId: usuario.id,
        natureza: 'RECEBER',
        parceiroId: atual.clienteId,
        obraId: atual.obraId,
        pedidoId: null,
        vendaId,
        descricao,
        chaveIdempotencia: dados.chaveIdempotencia,
        dataEmissao: dados.dataEmissao,
        competencia: dados.competencia,
        valorPrincipalCentavos: atual.valorNegociadoCentavos.toString(),
        parcelas: parcelas.map((p) => ({ vencimento: p.vencimento, valorCentavos: p.valor.toString() })),
      };

      // Emissão, competência, valor, parcelas, comprador e origem (esta venda) continuam sendo
      // comparados: qualquer diferença real com a mesma chave é conflito.
      if (await documentoJaRegistrado(tx, novo)) return carregarVenda(tx, empresa.id, vendaId, papel);

      if (atual.status !== 'RASCUNHO') throw new ErroApp(409, 'VENDA_NAO_EDITAVEL', 'Esta venda já foi confirmada ou cancelada.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A venda');
      if (!daUnidade.ativo) throw new ErroApp(409, 'UNIDADE_INATIVA', 'Esta unidade está inativa e não pode ser vendida.');
      const vendida = await vendaConfirmadaDaUnidade(tx, empresa.id, atual.unidadeId);
      if (vendida) throw new ErroApp(409, 'UNIDADE_VENDIDA', `Esta unidade já foi vendida (venda nº ${vendida.numero}).`);
      const comprador = await conferirCliente(tx, empresa.id, atual.clienteId);

      // Reserva válida neste instante: só o próprio comprador pode converter.
      const reservada = await reservaValidaDaUnidade(tx, empresa.id, atual.unidadeId);
      if (reservada && reservada.cliente_id !== atual.clienteId) {
        throw new ErroApp(
          409,
          'UNIDADE_RESERVADA_PARA_OUTRO',
          `A unidade está reservada para ${reservada.cliente_nome}. Para vender a outro comprador, cancele a reserva antes.`,
        );
      }

      if (parcelas.length === 0) throw new ErroApp(409, 'VENDA_SEM_PARCELAS', 'Informe a entrada e as parcelas antes de confirmar a venda.');
      const soma = parcelas.reduce((total, p) => total + p.valor, 0n);
      if (soma !== atual.valorNegociadoCentavos) {
        throw new ErroApp(
          409,
          'PARCELAS_NAO_FECHAM',
          `Entrada e parcelas somam ${formatarCentavos(soma)}, mas o valor negociado é ${formatarCentavos(atual.valorNegociadoCentavos)}. A soma precisa fechar exatamente.`,
        );
      }

      const confirmadas = await tx
        .update(venda)
        .set({ status: 'CONFIRMADA', confirmadoPor: usuario.id, confirmadoEm: sql`now()`, versao: sql`${venda.versao} + 1`, atualizadoPor: usuario.id, atualizadoEm: sql`now()` })
        .where(and(eq(venda.id, vendaId), eq(venda.empresaId, empresa.id), eq(venda.status, 'RASCUNHO'), eq(venda.versao, dados.versao)))
        .returning({ id: venda.id });
      if (confirmadas.length !== 1) throw conflitoVersao('A venda');

      const documento = await gravarDocumento(tx, novo);

      if (reservada) {
        await tx
          .update(reserva)
          .set({ vendaId, convertidaEm: sql`now()`, versao: sql`${reserva.versao} + 1`, atualizadoEm: sql`now()` })
          .where(and(eq(reserva.id, reservada.id), eq(reserva.empresaId, empresa.id)));
        await registrarEvento(tx, {
          empresaId: empresa.id,
          obraId: atual.obraId,
          unidadeId: atual.unidadeId,
          reservaId: reservada.id,
          vendaId,
          tipo: 'RESERVA_CONVERTIDA',
          descricao: `Reserva de ${comprador.nome} convertida na venda nº ${atual.numero}.`,
          usuarioId: usuario.id,
        });
      }
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId: atual.obraId,
        unidadeId: atual.unidadeId,
        vendaId,
        tipo: 'VENDA_CONFIRMADA',
        descricao: `Venda nº ${atual.numero} confirmada para ${comprador.nome}: ${formatarCentavos(atual.valorNegociadoCentavos)} (tabela ${formatarCentavos(daUnidade.precoTabelaCentavos)}). Documento a receber nº ${documento.numero} gerado com ${parcelas.length} ${parcelas.length === 1 ? 'parcela' : 'parcelas'}.`,
        usuarioId: usuario.id,
      });
      return carregarVenda(tx, empresa.id, vendaId, papel);
    }),
  );

  /**
   * Cancela a venda. Rascunho: cancelamento simples, auditado. Confirmada: só sem baixa
   * válida; a cobrança é cancelada e a unidade liberada na mesma transação. Venda, parcelas
   * e documento permanecem no histórico, e nenhuma reserva antiga é reativada.
   */
  app.post('/api/empresas/:empresaId/vendas/:vendaId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const vendaId = idDaRota(request.params, 'vendaId', vendaNaoEncontrada);
      const dados = vendaCancelarSchema.parse(request.body);

      const alvo = await buscarVenda(tx, empresa.id, vendaId);
      await travarUnidade(tx, empresa.id, alvo.unidadeId);
      const atual = await buscarVenda(tx, empresa.id, vendaId, true);
      if (atual.status === 'CANCELADA') throw new ErroApp(409, 'VENDA_JA_CANCELADA', 'Esta venda já foi cancelada.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A venda');

      const confirmada = atual.status === 'CONFIRMADA';
      let documento: { id: string; numero: number } | null = null;
      if (confirmada) {
        const [ativo] = await tx
          .select({ id: documentoFinanceiro.id })
          .from(documentoFinanceiro)
          .where(and(eq(documentoFinanceiro.vendaId, vendaId), eq(documentoFinanceiro.empresaId, empresa.id), isNull(documentoFinanceiro.canceladoEm)));
        if (ativo) {
          const travado = await travarDocumento(tx, empresa.id, ativo.id);
          const [validas] = await tx
            .select({ total: sql<number>`count(*)::int` })
            .from(baixa)
            .where(and(eq(baixa.documentoId, ativo.id), eq(baixa.empresaId, empresa.id), isNull(baixa.estornadoEm)));
          if ((validas?.total ?? 0) > 0) {
            throw new ErroApp(
              409,
              'VENDA_COM_RECEBIMENTO',
              `A venda tem recebimento registrado no documento nº ${travado.numero} e não pode ser cancelada. Distrato com retenção ou reembolso ainda não é atendido pelo sistema, e recebimentos não são desfeitos automaticamente.`,
            );
          }
          documento = { id: travado.id, numero: travado.numero };
        }
      }

      const canceladas = await tx
        .update(venda)
        .set({
          status: 'CANCELADA',
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${venda.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(venda.id, vendaId), eq(venda.empresaId, empresa.id), eq(venda.versao, dados.versao)))
        .returning({ id: venda.id });
      if (canceladas.length !== 1) throw conflitoVersao('A venda');

      // A venda já não está confirmada nesta transação: o documento pode ser cancelado junto.
      if (documento) {
        await tx
          .update(documentoFinanceiro)
          .set({
            canceladoPor: usuario.id,
            canceladoEm: sql`now()`,
            motivoCancelamento: `Cancelamento da venda nº ${atual.numero}: ${dados.motivo}`.slice(0, 500),
            versao: sql`${documentoFinanceiro.versao} + 1`,
            atualizadoEm: sql`now()`,
          })
          .where(and(eq(documentoFinanceiro.id, documento.id), eq(documentoFinanceiro.empresaId, empresa.id)));
        await registrarEventoFinanceiro(tx, {
          empresaId: empresa.id,
          documentoId: documento.id,
          tipo: 'DOCUMENTO_CANCELADO',
          descricao: `Documento cancelado pelo cancelamento da venda nº ${atual.numero}. Motivo: ${dados.motivo}`,
          usuarioId: usuario.id,
        });
      }
      await registrarEvento(tx, {
        empresaId: empresa.id,
        obraId: atual.obraId,
        unidadeId: atual.unidadeId,
        vendaId,
        tipo: confirmada ? 'VENDA_CANCELADA' : 'VENDA_RASCUNHO_CANCELADO',
        descricao: confirmada
          ? `Venda nº ${atual.numero} cancelada. Motivo: ${dados.motivo}.${documento ? ` Documento a receber nº ${documento.numero} cancelado.` : ''} Unidade liberada.`
          : `Rascunho da venda nº ${atual.numero} cancelado. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarVenda(tx, empresa.id, vendaId, papel);
    }),
  );
}
