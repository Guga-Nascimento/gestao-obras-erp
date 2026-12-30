import { createHash } from 'node:crypto';
import {
  baixaCriarSchema,
  baixaEstornarSchema,
  contaAtualizarSchema,
  contaCriarSchema,
  documentoCancelarSchema,
  documentoCriarSchema,
  documentoDoPedidoSchema,
  formatarCentavos,
  NATUREZAS,
  situacaoDaParcela,
  situacaoDoDocumento,
  STATUS_DOCUMENTO,
  type Baixa,
  type ContaFinanceira,
  type ContasDaEmpresa,
  type DocumentoDetalhe,
  type DocumentoResumo,
  type DocumentosDaEmpresa,
  type FinanceiroDoPedido,
  type FluxoDoMes,
  type Natureza,
  type PainelFinanceiro,
  type PapelMembro,
  type Parcela,
  type TotaisDaNatureza,
} from '@gestao-obras/contracts';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import {
  baixa,
  contaFinanceira,
  documentoFinanceiro,
  financeiroEvento,
  obra,
  parceiro,
  parcela,
  pedidoCompra,
  pedidoEvento,
  venda,
} from '../db/schema';
import { ErroApp, obraNaoEncontrada } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';

const uuid = z.uuid();

const documentoNaoEncontrado = () => new ErroApp(404, 'DOCUMENTO_NAO_ENCONTRADO', 'Documento financeiro não encontrado.');
const contaNaoEncontrada = () => new ErroApp(404, 'CONTA_NAO_ENCONTRADA', 'Conta financeira não encontrada.');
const parcelaNaoEncontrada = () => new ErroApp(404, 'PARCELA_NAO_ENCONTRADA', 'Parcela não encontrada.');
const baixaNaoEncontrada = () => new ErroApp(404, 'BAIXA_NAO_ENCONTRADA', 'Baixa não encontrada.');
const pedidoNaoEncontrado = () => new ErroApp(404, 'PEDIDO_NAO_ENCONTRADO', 'Pedido não encontrado.');
const documentoCancelado = () =>
  new ErroApp(409, 'DOCUMENTO_CANCELADO', 'Este documento está cancelado e não pode mais ser alterado.');
const conflitoVersao = (o: string) =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', `${o} foi alterado por outra pessoa. Recarregue e tente novamente.`);
const chaveReutilizada = () =>
  new ErroApp(409, 'CHAVE_IDEMPOTENCIA_REUTILIZADA', 'Esta operação já foi registrada com outro conteúdo. Recarregue antes de tentar de novo.');
const dadosInvalidos = (mensagem: string) => new ErroApp(400, 'DADOS_INVALIDOS', mensagem);

function idDaRota(params: unknown, campo: string, naoEncontrado: () => ErroApp): string {
  const id = uuid.safeParse((params as Record<string, unknown>)[campo]);
  if (!id.success) throw naoEncontrado();
  return id.data;
}

/** Data de hoje no fuso do negócio, "AAAA-MM-DD". O banco usa o mesmo fuso em hoje_no_brasil(). */
export const hojeNoBrasil = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

const hash = (conteudo: unknown) => createHash('sha256').update(JSON.stringify(conteudo)).digest('hex');
const vazio = sql``;

/** Coluna de data e hora formatada em ISO 8601 (UTC), para sair do banco já como texto. */
const iso = (coluna: string) => sql.raw(`to_char(${coluna} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

async function consultar<T>(tx: Transacao, consulta: SQL): Promise<T[]> {
  const resultado = await tx.execute(consulta);
  return resultado.rows as T[];
}

export async function registrarEventoFinanceiro(
  tx: Transacao,
  dados: { empresaId: string; documentoId: string; tipo: string; descricao: string; usuarioId: string },
): Promise<void> {
  await tx.insert(financeiroEvento).values(dados);
}

/**
 * Trava a chave de idempotência da operação até o fim da transação. É a PRIMEIRA trava de
 * criar documento e de registrar baixa: duas chamadas com a mesma chave nunca consultam a
 * chave ao mesmo tempo. A segunda espera a primeira terminar e, ao consultar, já encontra o
 * que foi gravado: devolve o mesmo registro (mesmo conteúdo) ou recusa (conteúdo diferente).
 *
 * Ordem das travas: chave -> pedido -> numeração/documento -> conta. A chave vem sempre
 * primeiro, então não há inversão possível com as travas de compras e do financeiro.
 */
export async function travarChave(tx: Transacao, empresaId: string, chave: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`idempotencia:${empresaId}:${chave}`}, 0))`);
}

/** Trava a linha do documento até o fim da transação. Baixar, estornar e cancelar começam aqui. */
export async function travarDocumento(tx: Transacao, empresaId: string, documentoId: string) {
  const [linha] = await tx
    .select()
    .from(documentoFinanceiro)
    .where(and(eq(documentoFinanceiro.id, documentoId), eq(documentoFinanceiro.empresaId, empresaId)))
    .for('update');
  if (!linha) throw documentoNaoEncontrado();
  return linha;
}

// ---------------------------------------------------------------------------
// Leitura de documentos
// ---------------------------------------------------------------------------

interface LinhaDocumento {
  id: string;
  numero: number;
  natureza: Natureza;
  parceiro_id: string;
  parceiro_nome: string;
  obra_id: string | null;
  obra_nome: string | null;
  pedido_id: string | null;
  pedido_numero: number | null;
  medicao_id: string | null;
  medicao_numero: number | null;
  contrato_id: string | null;
  venda_id: string | null;
  venda_numero: number | null;
  venda_status: string | null;
  unidade_id: string | null;
  unidade_identificacao: string | null;
  descricao: string;
  data_emissao: string;
  competencia: string;
  principal: string;
  versao: number;
  criado_em: string;
  criado_por_nome: string | null;
  cancelado_em: string | null;
  cancelado_por_nome: string | null;
  motivo_cancelamento: string | null;
}

interface LinhaParcela {
  id: string;
  documento_id: string;
  numero: number;
  vencimento: string;
  valor: string;
  baixado: string;
}

interface FiltroDocumentos {
  id?: string;
  natureza?: Natureza;
  obraId?: string;
  semObra?: boolean;
  pedidoId?: string;
  vendaId?: string;
  /** Só documentos nascidos de venda de unidade. */
  deVenda?: boolean;
}

const condicoes = (f: FiltroDocumentos): SQL => sql`
  ${f.id ? sql`and d.id = ${f.id}` : vazio}
  ${f.natureza ? sql`and d.natureza = ${f.natureza}` : vazio}
  ${f.obraId ? sql`and d.obra_id = ${f.obraId}` : vazio}
  ${f.semObra ? sql`and d.obra_id is null` : vazio}
  ${f.pedidoId ? sql`and d.pedido_id = ${f.pedidoId}` : vazio}
  ${f.vendaId ? sql`and d.venda_id = ${f.vendaId}` : vazio}
  ${f.deVenda ? sql`and d.venda_id is not null` : vazio}`;

/** Documentos com suas parcelas e o total baixado de cada uma (só baixas válidas). */
async function lerDocumentos(tx: Transacao, empresaId: string, filtro: FiltroDocumentos) {
  const documentos = await consultar<LinhaDocumento>(
    tx,
    sql`select d.id, d.numero, d.natureza, d.parceiro_id, p.nome as parceiro_nome, d.obra_id, o.nome as obra_nome,
               d.pedido_id, pc.numero as pedido_numero, d.medicao_id, me.numero as medicao_numero, me.contrato_id,
               d.venda_id, ve.numero as venda_numero, ve.status::text as venda_status, ve.unidade_id, un.identificacao as unidade_identificacao, d.descricao, d.data_emissao::text as data_emissao,
               to_char(d.competencia, 'YYYY-MM') as competencia, d.valor_principal_centavos::text as principal,
               d.versao, ${iso('d.criado_em')} as criado_em, ${iso('d.cancelado_em')} as cancelado_em, d.motivo_cancelamento,
               (select u.name from auth_user u where u.id = d.criado_por) as criado_por_nome,
               (select u.name from auth_user u where u.id = d.cancelado_por) as cancelado_por_nome
        from documento_financeiro d
        join parceiro p on p.id = d.parceiro_id
        left join obra o on o.id = d.obra_id
        left join pedido_compra pc on pc.id = d.pedido_id
        left join medicao me on me.id = d.medicao_id
        left join venda ve on ve.id = d.venda_id
        left join unidade un on un.id = ve.unidade_id
        where d.empresa_id = ${empresaId} ${condicoes(filtro)}
        order by d.numero desc`,
  );
  const parcelas = await consultar<LinhaParcela>(
    tx,
    sql`select pa.id, pa.documento_id, pa.numero, pa.vencimento::text as vencimento, pa.valor_centavos::text as valor,
               coalesce((select sum(b.valor_centavos) from baixa b where b.parcela_id = pa.id and b.estornado_em is null), 0)::text as baixado
        from parcela pa
        join documento_financeiro d on d.id = pa.documento_id
        where pa.empresa_id = ${empresaId} ${condicoes(filtro)}
        order by pa.numero`,
  );
  return { documentos, parcelas };
}

function montarParcelas(doc: LinhaDocumento, parcelas: LinhaParcela[], hoje: string): Parcela[] {
  return parcelas
    .filter((p) => p.documento_id === doc.id)
    .map((p) => {
      const valor = BigInt(p.valor);
      const baixado = BigInt(p.baixado);
      return {
        id: p.id,
        numero: p.numero,
        vencimento: p.vencimento,
        valorCentavos: p.valor,
        baixadoCentavos: p.baixado,
        saldoCentavos: (valor - baixado).toString(),
        status: situacaoDaParcela({ cancelada: doc.cancelado_em !== null, valor, baixado, vencimento: p.vencimento }, hoje),
        baixas: [],
      };
    });
}

function montarResumo(doc: LinhaDocumento, parcelas: Parcela[]): DocumentoResumo {
  const principal = BigInt(doc.principal);
  const baixado = parcelas.reduce((soma, p) => soma + BigInt(p.baixadoCentavos), 0n);
  const cancelado = doc.cancelado_em !== null;
  const pendentes = parcelas.filter((p) => BigInt(p.saldoCentavos) > 0n);
  return {
    id: doc.id,
    numero: doc.numero,
    natureza: doc.natureza,
    status: situacaoDoDocumento(cancelado, principal, baixado),
    atrasado: !cancelado && parcelas.some((p) => p.status === 'VENCIDA'),
    parceiroId: doc.parceiro_id,
    parceiroNome: doc.parceiro_nome,
    obraId: doc.obra_id,
    obraNome: doc.obra_nome,
    pedidoId: doc.pedido_id,
    pedidoNumero: doc.pedido_numero,
    medicaoId: doc.medicao_id,
    medicaoNumero: doc.medicao_numero,
    contratoId: doc.contrato_id,
    vendaId: doc.venda_id,
    vendaNumero: doc.venda_numero,
    unidadeId: doc.unidade_id,
    unidadeIdentificacao: doc.unidade_identificacao,
    descricao: doc.descricao,
    dataEmissao: doc.data_emissao,
    competencia: doc.competencia,
    valorPrincipalCentavos: doc.principal,
    baixadoCentavos: baixado.toString(),
    // Documento cancelado não tem saldo a pagar nem a receber.
    saldoCentavos: cancelado ? '0' : (principal - baixado).toString(),
    proximoVencimento: cancelado ? null : (pendentes.map((p) => p.vencimento).sort()[0] ?? null),
  };
}

/**
 * Cobranças por origem, já com a situação de cada parcela. Usado por quem acompanha vendas:
 * as parcelas, as baixas e os estornos continuam sendo os do financeiro, sem controle paralelo.
 */
export async function lerCobrancas(
  tx: Transacao,
  empresaId: string,
  filtro: { vendaId?: string; obraId?: string; deVenda?: boolean },
): Promise<{ resumo: DocumentoResumo; parcelas: Parcela[] }[]> {
  const { documentos, parcelas } = await lerDocumentos(tx, empresaId, filtro);
  const hoje = hojeNoBrasil();
  return documentos.map((doc) => {
    const doDocumento = montarParcelas(doc, parcelas, hoje);
    return { resumo: montarResumo(doc, doDocumento), parcelas: doDocumento };
  });
}

export async function carregarDocumento(tx: Transacao, empresaId: string, documentoId: string, papel: PapelMembro): Promise<DocumentoDetalhe> {
  const { documentos, parcelas: linhasParcelas } = await lerDocumentos(tx, empresaId, { id: documentoId });
  const doc = documentos[0];
  if (!doc) throw documentoNaoEncontrado();
  const parcelas = montarParcelas(doc, linhasParcelas, hojeNoBrasil());

  const baixas = await consultar<{
    id: string;
    parcela_id: string;
    conta_id: string;
    conta_nome: string;
    data_baixa: string;
    valor: string;
    observacao: string | null;
    registrado_por_nome: string | null;
    registrado_em: string;
    estornado_em: string | null;
    estornado_por_nome: string | null;
    motivo_estorno: string | null;
  }>(
    tx,
    sql`select b.id, b.parcela_id, b.conta_id, c.nome as conta_nome, b.data_baixa::text as data_baixa,
               b.valor_centavos::text as valor, b.observacao, ${iso('b.registrado_em')} as registrado_em, ${iso('b.estornado_em')} as estornado_em, b.motivo_estorno,
               (select u.name from auth_user u where u.id = b.registrado_por) as registrado_por_nome,
               (select u.name from auth_user u where u.id = b.estornado_por) as estornado_por_nome
        from baixa b join conta_financeira c on c.id = b.conta_id
        where b.empresa_id = ${empresaId} and b.documento_id = ${documentoId}
        order by b.registrado_em, b.id`,
  );
  for (const p of parcelas) {
    p.baixas = baixas
      .filter((b) => b.parcela_id === p.id)
      .map(
        (b): Baixa => ({
          id: b.id,
          parcelaId: b.parcela_id,
          contaId: b.conta_id,
          contaNome: b.conta_nome,
          dataBaixa: b.data_baixa,
          valorCentavos: b.valor,
          observacao: b.observacao,
          registradoPorNome: b.registrado_por_nome ?? '',
          registradoEm: b.registrado_em,
          estornada: b.estornado_em !== null,
          estornadoPorNome: b.estornado_por_nome,
          estornadoEm: b.estornado_em,
          motivoEstorno: b.motivo_estorno,
        }),
      );
  }

  const eventos = await consultar<{ id: string; tipo: string; descricao: string; usuario_nome: string; criado_em: string }>(
    tx,
    sql`select e.id, e.tipo, e.descricao, u.name as usuario_nome, ${iso('e.criado_em')} as criado_em
        from financeiro_evento e join auth_user u on u.id = e.usuario_id
        where e.empresa_id = ${empresaId} and e.documento_id = ${documentoId}
        order by e.criado_em, e.id`,
  );

  const cancelado = doc.cancelado_em !== null;
  const temBaixaValida = baixas.some((b) => b.estornado_em === null);
  return {
    ...montarResumo(doc, parcelas),
    papel,
    versao: doc.versao,
    criadoPorNome: doc.criado_por_nome ?? '',
    criadoEm: doc.criado_em,
    canceladoPorNome: doc.cancelado_por_nome,
    canceladoEm: doc.cancelado_em,
    motivoCancelamento: doc.motivo_cancelamento,
    podeCancelar: !cancelado && !temBaixaValida && doc.venda_status !== 'CONFIRMADA',
    parcelas,
    eventos: eventos.map((e) => ({ id: e.id, tipo: e.tipo, descricao: e.descricao, usuarioNome: e.usuario_nome, criadoEm: e.criado_em })),
  };
}

/**
 * Situação financeira de um pedido: total contratado, documentado e saldo a faturar.
 * O total contratado é o total final do pedido, que já traz frete e desconto uma única vez;
 * cada documento carrega só o seu valor principal.
 */
export async function financeiroDoPedido(tx: Transacao, empresaId: string, pedidoId: string, totalFinal: bigint): Promise<FinanceiroDoPedido> {
  const { documentos, parcelas } = await lerDocumentos(tx, empresaId, { pedidoId });
  const hoje = hojeNoBrasil();
  const resumos = documentos.map((doc) => montarResumo(doc, montarParcelas(doc, parcelas, hoje)));
  const documentado = resumos.filter((d) => d.status !== 'CANCELADO').reduce((soma, d) => soma + BigInt(d.valorPrincipalCentavos), 0n);
  return {
    totalContratadoCentavos: totalFinal.toString(),
    documentadoCentavos: documentado.toString(),
    saldoAFaturarCentavos: (totalFinal - documentado).toString(),
    documentos: resumos.map((d) => ({
      id: d.id,
      numero: d.numero,
      status: d.status,
      valorPrincipalCentavos: d.valorPrincipalCentavos,
      saldoCentavos: d.saldoCentavos,
    })),
  };
}

/** Verdadeiro quando o pedido tem documento financeiro não cancelado. */
export async function pedidoTemDocumentoAtivo(tx: Transacao, empresaId: string, pedidoId: string): Promise<boolean> {
  const [linha] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(documentoFinanceiro)
    .where(and(eq(documentoFinanceiro.pedidoId, pedidoId), eq(documentoFinanceiro.empresaId, empresaId), isNull(documentoFinanceiro.canceladoEm)));
  return (linha?.total ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Criação de documento (lançamento manual e cobrança de pedido)
// ---------------------------------------------------------------------------

export interface NovoDocumento {
  /** Medição de origem, quando o documento a receber nasce de uma medição aprovada. */
  medicaoId?: string | null;
  /** Venda de origem, quando o documento a receber nasce da confirmação de uma venda. */
  vendaId?: string | null;
  empresaId: string;
  usuarioId: string;
  natureza: Natureza;
  parceiroId: string;
  obraId: string | null;
  pedidoId: string | null;
  descricao: string;
  chaveIdempotencia: string;
  dataEmissao: string;
  competencia: string;
  valorPrincipalCentavos: string;
  parcelas: { vencimento: string; valorCentavos: string }[];
}

/** Resumo canônico do conteúdo, para comparar reenvios com a mesma chave. */
const hashDoDocumento = (d: NovoDocumento) =>
  hash({
    natureza: d.natureza,
    parceiroId: d.parceiroId,
    obraId: d.obraId,
    pedidoId: d.pedidoId,
    descricao: d.descricao,
    dataEmissao: d.dataEmissao,
    competencia: d.competencia,
    valorPrincipalCentavos: BigInt(d.valorPrincipalCentavos).toString(),
    parcelas: d.parcelas.map((p) => [p.vencimento, BigInt(p.valorCentavos).toString()]),
    // A origem faz parte do conteúdo. Só entra quando existe, para não mudar o resumo dos
    // documentos gravados antes de a origem em medição existir.
    ...(d.medicaoId ? { medicaoId: d.medicaoId } : {}),
    ...(d.vendaId ? { vendaId: d.vendaId } : {}),
  });

/** Reenvio com a mesma chave: mesmo conteúdo devolve o documento já gravado; outro conteúdo é conflito. */
export async function documentoJaRegistrado(tx: Transacao, dados: NovoDocumento): Promise<string | null> {
  const [anterior] = await tx
    .select({ id: documentoFinanceiro.id, conteudoHash: documentoFinanceiro.conteudoHash })
    .from(documentoFinanceiro)
    .where(and(eq(documentoFinanceiro.empresaId, dados.empresaId), eq(documentoFinanceiro.chaveIdempotencia, dados.chaveIdempotencia)));
  if (!anterior) return null;
  if (anterior.conteudoHash !== hashDoDocumento(dados)) throw chaveReutilizada();
  return anterior.id;
}

export async function gravarDocumento(tx: Transacao, dados: NovoDocumento): Promise<{ id: string; numero: number }> {
  // Numeração sequencial por empresa.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`documento:${dados.empresaId}`}, 0))`);
  const [ultimo] = await tx
    .select({ numero: sql<number>`coalesce(max(${documentoFinanceiro.numero}), 0)::int` })
    .from(documentoFinanceiro)
    .where(eq(documentoFinanceiro.empresaId, dados.empresaId));

  const [novo] = await tx
    .insert(documentoFinanceiro)
    .values({
      empresaId: dados.empresaId,
      natureza: dados.natureza,
      parceiroId: dados.parceiroId,
      obraId: dados.obraId,
      pedidoId: dados.pedidoId,
      medicaoId: dados.medicaoId ?? null,
      vendaId: dados.vendaId ?? null,
      numero: (ultimo?.numero ?? 0) + 1,
      descricao: dados.descricao,
      dataEmissao: dados.dataEmissao,
      competencia: `${dados.competencia}-01`,
      valorPrincipalCentavos: BigInt(dados.valorPrincipalCentavos),
      chaveIdempotencia: dados.chaveIdempotencia,
      conteudoHash: hashDoDocumento(dados),
      criadoPor: dados.usuarioId,
    })
    .returning({ id: documentoFinanceiro.id, numero: documentoFinanceiro.numero });
  if (!novo) throw new Error('inclusão de documento não retornou linha');

  // As parcelas entram na mesma transação; o banco confere a soma ao confirmar.
  await tx.insert(parcela).values(
    dados.parcelas.map((p, indice) => ({
      empresaId: dados.empresaId,
      documentoId: novo.id,
      numero: indice + 1,
      vencimento: p.vencimento,
      valorCentavos: BigInt(p.valorCentavos),
    })),
  );
  await registrarEventoFinanceiro(tx, {
    empresaId: dados.empresaId,
    documentoId: novo.id,
    tipo: 'DOCUMENTO_REGISTRADO',
    descricao: `Documento ${dados.natureza === 'PAGAR' ? 'a pagar' : 'a receber'} registrado: ${formatarCentavos(dados.valorPrincipalCentavos)} em ${dados.parcelas.length} ${dados.parcelas.length === 1 ? 'parcela' : 'parcelas'}.`,
    usuarioId: dados.usuarioId,
  });
  return novo;
}

// ---------------------------------------------------------------------------
// Contas
// ---------------------------------------------------------------------------

interface LinhaConta {
  id: string;
  nome: string;
  tipo: 'BANCO' | 'CAIXA';
  saldo_inicial: string;
  data_abertura: string;
  ativo: boolean;
  versao: number;
  responsavel_nome: string | null;
  movimentada: boolean;
  saldo_atual: string;
}

/**
 * Contas com o saldo atual: saldo inicial + recebimentos válidos − pagamentos válidos.
 * Cada baixa é um movimento e entra uma única vez; baixa estornada não entra.
 */
async function lerContas(tx: Transacao, empresaId: string, contaId?: string): Promise<ContaFinanceira[]> {
  const linhas = await consultar<LinhaConta>(
    tx,
    sql`select c.id, c.nome, c.tipo, c.saldo_inicial_centavos::text as saldo_inicial, c.data_abertura::text as data_abertura,
               c.ativo, c.versao, (select u.name from auth_user u where u.id = c.criado_por) as responsavel_nome,
               exists (select 1 from baixa b where b.conta_id = c.id) as movimentada,
               (c.saldo_inicial_centavos + coalesce((
                  select sum(case when d.natureza = 'RECEBER' then b.valor_centavos else -b.valor_centavos end)
                  from baixa b join documento_financeiro d on d.id = b.documento_id
                  where b.conta_id = c.id and b.estornado_em is null), 0))::text as saldo_atual
        from conta_financeira c
        where c.empresa_id = ${empresaId} ${contaId ? sql`and c.id = ${contaId}` : vazio}
        order by c.nome`,
  );
  return linhas.map((c) => ({
    id: c.id,
    nome: c.nome,
    tipo: c.tipo,
    saldoInicialCentavos: c.saldo_inicial,
    dataAbertura: c.data_abertura,
    ativo: c.ativo,
    versao: c.versao,
    responsavelNome: c.responsavel_nome ?? '',
    movimentada: c.movimentada,
    saldoAtualCentavos: c.saldo_atual,
  }));
}

const filtrosDocumentos = z.object({
  natureza: z.enum(NATUREZAS, { error: 'Natureza inválida.' }).optional(),
  obraId: z.uuid('Obra inválida.').optional(),
  semObra: z.enum(['true'], { error: 'Filtro inválido.' }).optional(),
  situacao: z.enum([...STATUS_DOCUMENTO, 'ATRASADO'], { error: 'Situação inválida.' }).optional(),
});

const dataFiltro = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.')
  .optional();
const filtrosPainel = z.object({ obraId: z.uuid('Obra inválida.').optional(), inicio: dataFiltro, fim: dataFiltro });

export async function rotasFinanceiro(app: FastifyInstance): Promise<void> {
  // -------------------------------------------------------------------------
  // Contas financeiras
  // -------------------------------------------------------------------------

  app.get('/api/empresas/:empresaId/contas', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<ContasDaEmpresa> => ({ papel, contas: await lerContas(tx, empresa.id) })),
  );

  app.post('/api/empresas/:empresaId/contas', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const dados = contaCriarSchema.parse(request.body);
      const [nova] = await tx
        .insert(contaFinanceira)
        .values({
          empresaId: empresa.id,
          nome: dados.nome,
          tipo: dados.tipo,
          saldoInicialCentavos: BigInt(dados.saldoInicialCentavos),
          dataAbertura: dados.dataAbertura,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: contaFinanceira.id });
      if (!nova) throw new Error('inclusão de conta não retornou linha');
      const [conta] = await lerContas(tx, empresa.id, nova.id);
      return conta;
    });
    reply.status(201);
    return criada;
  });

  /** Edita a conta. Depois de movimentada, saldo inicial e data de abertura ficam travados. */
  app.put('/api/empresas/:empresaId/contas/:contaId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contaId = idDaRota(request.params, 'contaId', contaNaoEncontrada);
      const dados = contaAtualizarSchema.parse(request.body);

      const [atual] = await tx
        .select()
        .from(contaFinanceira)
        .where(and(eq(contaFinanceira.id, contaId), eq(contaFinanceira.empresaId, empresa.id)))
        .for('update');
      if (!atual) throw contaNaoEncontrada();
      if (atual.versao !== dados.versao) throw conflitoVersao('A conta');

      const mudouBase = atual.saldoInicialCentavos !== BigInt(dados.saldoInicialCentavos) || atual.dataAbertura !== dados.dataAbertura;
      if (mudouBase) {
        const [movimentos] = await tx.select({ total: sql<number>`count(*)::int` }).from(baixa).where(eq(baixa.contaId, contaId));
        if ((movimentos?.total ?? 0) > 0) {
          throw new ErroApp(
            409,
            'CONTA_MOVIMENTADA',
            'Esta conta já tem movimentos: o saldo inicial e a data de abertura não podem mais ser alterados.',
          );
        }
      }

      await tx
        .update(contaFinanceira)
        .set({
          nome: dados.nome,
          tipo: dados.tipo,
          saldoInicialCentavos: BigInt(dados.saldoInicialCentavos),
          dataAbertura: dados.dataAbertura,
          ativo: dados.ativo,
          versao: sql`${contaFinanceira.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(contaFinanceira.id, contaId), eq(contaFinanceira.empresaId, empresa.id)));
      const [conta] = await lerContas(tx, empresa.id, contaId);
      return conta;
    }),
  );

  // -------------------------------------------------------------------------
  // Documentos a pagar e a receber
  // -------------------------------------------------------------------------

  app.get('/api/empresas/:empresaId/documentos', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<DocumentosDaEmpresa> => {
      const filtros = filtrosDocumentos.parse(request.query);
      const { documentos, parcelas } = await lerDocumentos(tx, empresa.id, {
        natureza: filtros.natureza,
        obraId: filtros.obraId,
        semObra: filtros.semObra === 'true',
      });
      const hoje = hojeNoBrasil();
      const resumos = documentos.map((doc) => montarResumo(doc, montarParcelas(doc, parcelas, hoje)));
      const situacao = filtros.situacao;
      return {
        papel,
        documentos: !situacao ? resumos : resumos.filter((d) => (situacao === 'ATRASADO' ? d.atrasado : d.status === situacao)),
      };
    }),
  );

  app.get('/api/empresas/:empresaId/documentos/:documentoId', (request) =>
    comEmpresa(request, ({ tx, empresa, papel }) =>
      carregarDocumento(tx, empresa.id, idDaRota(request.params, 'documentoId', documentoNaoEncontrado), papel),
    ),
  );

  /** Lançamento manual, a pagar ou a receber, com ou sem obra. */
  app.post('/api/empresas/:empresaId/documentos', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const dados = documentoCriarSchema.parse(request.body);
      const novo: NovoDocumento = { ...dados, empresaId: empresa.id, usuarioId: usuario.id, pedidoId: null };

      // Verificar a chave e criar são uma coisa só: com a chave travada, um reenvio simultâneo
      // espera aqui e depois encontra o documento já gravado.
      await travarChave(tx, empresa.id, dados.chaveIdempotencia);
      const existente = await documentoJaRegistrado(tx, novo);
      if (existente) return { novo: false, documento: await carregarDocumento(tx, empresa.id, existente, papel) };

      const [doParceiro] = await tx
        .select({ ativo: parceiro.ativo, ehFornecedor: parceiro.ehFornecedor, ehCliente: parceiro.ehCliente })
        .from(parceiro)
        .where(and(eq(parceiro.id, dados.parceiroId), eq(parceiro.empresaId, empresa.id)));
      if (!doParceiro) throw new ErroApp(404, 'PARCEIRO_NAO_ENCONTRADO', 'Parceiro não encontrado.');
      if (!doParceiro.ativo) throw new ErroApp(409, 'PARCEIRO_INATIVO', 'Este parceiro está inativo.');
      if (dados.natureza === 'PAGAR' && !doParceiro.ehFornecedor) throw dadosInvalidos('Documento a pagar exige um parceiro que seja fornecedor.');
      if (dados.natureza === 'RECEBER' && !doParceiro.ehCliente) throw dadosInvalidos('Documento a receber exige um parceiro que seja cliente.');

      if (dados.obraId) {
        const [daObra] = await tx.select({ id: obra.id }).from(obra).where(and(eq(obra.id, dados.obraId), eq(obra.empresaId, empresa.id)));
        if (!daObra) throw obraNaoEncontrada();
      }

      const { id } = await gravarDocumento(tx, novo);
      return { novo: true, documento: await carregarDocumento(tx, empresa.id, id, papel) };
    });
    reply.status(resultado.novo ? 201 : 200);
    return resultado.documento;
  });

  /**
   * Gera um documento a pagar a partir do pedido. É sempre uma ação explícita: emitir o pedido
   * ou registrar um recebimento físico não cria cobrança. O valor é limitado ao saldo a
   * faturar: a soma dos documentos não cancelados nunca passa do total final do pedido.
   * Ordem das travas: pedido primeiro.
   */
  app.post('/api/empresas/:empresaId/pedidos/:pedidoId/documentos', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const pedidoId = idDaRota(request.params, 'pedidoId', pedidoNaoEncontrado);
      const dados = documentoDoPedidoSchema.parse(request.body);

      // Chave primeiro, pedido depois: a mesma chave usada em outro pedido também espera aqui.
      await travarChave(tx, empresa.id, dados.chaveIdempotencia);

      const [ped] = await tx
        .select()
        .from(pedidoCompra)
        .where(and(eq(pedidoCompra.id, pedidoId), eq(pedidoCompra.empresaId, empresa.id)))
        .for('update');
      if (!ped) throw pedidoNaoEncontrado();

      const novo: NovoDocumento = {
        ...dados,
        descricao: dados.descricao ?? `Pedido de compra nº ${ped.numero}`,
        empresaId: empresa.id,
        usuarioId: usuario.id,
        natureza: 'PAGAR',
        // Fornecedor, obra e referência vêm do pedido, nunca do cliente da API.
        parceiroId: ped.fornecedorId,
        obraId: ped.obraId,
        pedidoId,
      };

      const existente = await documentoJaRegistrado(tx, novo);
      if (existente) return { novo: false, documento: await carregarDocumento(tx, empresa.id, existente, papel) };

      if (ped.canceladoEm !== null) throw new ErroApp(409, 'PEDIDO_CANCELADO', 'Este pedido está cancelado.');

      const situacao = await financeiroDoPedido(tx, empresa.id, pedidoId, ped.totalFinalCentavos);
      if (BigInt(dados.valorPrincipalCentavos) > BigInt(situacao.saldoAFaturarCentavos)) {
        throw new ErroApp(
          409,
          'VALOR_ACIMA_DO_SALDO_A_FATURAR',
          `O valor passa do saldo a faturar do pedido (${formatarCentavos(situacao.saldoAFaturarCentavos)}).`,
        );
      }

      const { id, numero } = await gravarDocumento(tx, novo);
      await tx.insert(pedidoEvento).values({
        empresaId: empresa.id,
        pedidoId,
        tipo: 'DOCUMENTO_GERADO',
        descricao: `Documento a pagar nº ${numero} gerado: ${formatarCentavos(dados.valorPrincipalCentavos)}.`,
        usuarioId: usuario.id,
      });
      return { novo: true, documento: await carregarDocumento(tx, empresa.id, id, papel) };
    });
    reply.status(resultado.novo ? 201 : 200);
    return resultado.documento;
  });

  /** Cancela o documento. Só é possível enquanto não houver baixa válida. */
  app.post('/api/empresas/:empresaId/documentos/:documentoId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const documentoId = idDaRota(request.params, 'documentoId', documentoNaoEncontrado);
      const dados = documentoCancelarSchema.parse(request.body);

      const doc = await travarDocumento(tx, empresa.id, documentoId);
      if (doc.canceladoEm !== null) throw documentoCancelado();
      if (doc.versao !== dados.versao) throw conflitoVersao('O documento');

      // Documento de venda confirmada não é cancelado sozinho: a venda ficaria sem cobrança.
      // A venda é só lida (sem trava), para manter a ordem unidade -> venda -> documento.
      if (doc.vendaId) {
        const [daVenda] = await tx.select({ status: venda.status, numero: venda.numero }).from(venda).where(and(eq(venda.id, doc.vendaId), eq(venda.empresaId, empresa.id)));
        if (daVenda?.status === 'CONFIRMADA') {
          throw new ErroApp(
            409,
            'DOCUMENTO_DE_VENDA',
            `Este documento é a cobrança da venda nº ${daVenda.numero}, que está confirmada. Para cancelá-lo, cancele a venda: o documento é cancelado junto e a unidade é liberada.`,
          );
        }
      }

      const [validas] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(baixa)
        .where(and(eq(baixa.documentoId, documentoId), eq(baixa.empresaId, empresa.id), isNull(baixa.estornadoEm)));
      if ((validas?.total ?? 0) > 0) {
        throw new ErroApp(409, 'DOCUMENTO_COM_BAIXA', 'O documento tem baixa registrada e não pode ser cancelado. Estorne as baixas antes, se for o caso.');
      }

      const cancelados = await tx
        .update(documentoFinanceiro)
        .set({
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${documentoFinanceiro.versao} + 1`,
          atualizadoEm: sql`now()`,
        })
        .where(
          and(
            eq(documentoFinanceiro.id, documentoId),
            eq(documentoFinanceiro.empresaId, empresa.id),
            isNull(documentoFinanceiro.canceladoEm),
            eq(documentoFinanceiro.versao, dados.versao),
          ),
        )
        .returning({ id: documentoFinanceiro.id });
      if (cancelados.length !== 1) throw conflitoVersao('O documento');

      await registrarEventoFinanceiro(tx, {
        empresaId: empresa.id,
        documentoId,
        tipo: 'DOCUMENTO_CANCELADO',
        descricao: `Documento cancelado. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      if (doc.pedidoId) {
        await tx.insert(pedidoEvento).values({
          empresaId: empresa.id,
          pedidoId: doc.pedidoId,
          tipo: 'DOCUMENTO_CANCELADO',
          descricao: `Documento a pagar nº ${doc.numero} cancelado. Motivo: ${dados.motivo}`,
          usuarioId: usuario.id,
        });
      }
      return carregarDocumento(tx, empresa.id, documentoId, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Baixas e estornos. São registros manuais: nenhuma operação bancária é executada.
  // -------------------------------------------------------------------------

  /**
   * Registra pagamento (documento a pagar) ou recebimento (documento a receber) de uma parcela,
   * total ou parcial. A baixa é o próprio movimento da conta: uma linha, um movimento.
   */
  app.post('/api/empresas/:empresaId/parcelas/:parcelaId/baixas', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const parcelaId = idDaRota(request.params, 'parcelaId', parcelaNaoEncontrada);
      const dados = baixaCriarSchema.parse(request.body);
      const conteudo = hash({
        parcelaId,
        contaId: dados.contaId,
        dataBaixa: dados.dataBaixa,
        valorCentavos: BigInt(dados.valorCentavos).toString(),
        observacao: dados.observacao,
      });

      // Chave primeiro, documento depois: a mesma chave usada em outra parcela também espera aqui.
      await travarChave(tx, empresa.id, dados.chaveIdempotencia);

      const [alvo] = await tx
        .select({ documentoId: parcela.documentoId, numero: parcela.numero, valorCentavos: parcela.valorCentavos })
        .from(parcela)
        .where(and(eq(parcela.id, parcelaId), eq(parcela.empresaId, empresa.id)));
      if (!alvo) throw parcelaNaoEncontrada();

      const doc = await travarDocumento(tx, empresa.id, alvo.documentoId);

      // Reenvio: a mesma chave com o mesmo conteúdo não movimenta a conta de novo.
      const [anterior] = await tx
        .select({ conteudoHash: baixa.conteudoHash })
        .from(baixa)
        .where(and(eq(baixa.empresaId, empresa.id), eq(baixa.chaveIdempotencia, dados.chaveIdempotencia)));
      if (anterior) {
        if (anterior.conteudoHash !== conteudo) throw chaveReutilizada();
        return { novo: false, documento: await carregarDocumento(tx, empresa.id, alvo.documentoId, papel) };
      }

      if (doc.canceladoEm !== null) throw documentoCancelado();

      const [conta] = await tx
        .select({ nome: contaFinanceira.nome, ativo: contaFinanceira.ativo, dataAbertura: contaFinanceira.dataAbertura })
        .from(contaFinanceira)
        .where(and(eq(contaFinanceira.id, dados.contaId), eq(contaFinanceira.empresaId, empresa.id)));
      if (!conta) throw contaNaoEncontrada();
      if (!conta.ativo) throw new ErroApp(409, 'CONTA_INATIVA', 'Esta conta está inativa.');
      if (dados.dataBaixa > hojeNoBrasil()) throw dadosInvalidos('A baixa registra algo já realizado: a data não pode ser futura.');
      if (dados.dataBaixa < conta.dataAbertura) throw dadosInvalidos('A data da baixa é anterior à abertura da conta.');

      const [baixado] = await tx
        .select({ total: sql<string>`coalesce(sum(${baixa.valorCentavos}), 0)::text` })
        .from(baixa)
        .where(and(eq(baixa.parcelaId, parcelaId), eq(baixa.empresaId, empresa.id), isNull(baixa.estornadoEm)));
      const saldo = alvo.valorCentavos - BigInt(baixado?.total ?? '0');
      if (BigInt(dados.valorCentavos) > saldo) {
        throw new ErroApp(409, 'VALOR_ACIMA_DO_SALDO', `O valor passa do saldo da parcela (${formatarCentavos(saldo)}).`);
      }

      await tx.insert(baixa).values({
        empresaId: empresa.id,
        documentoId: alvo.documentoId,
        parcelaId,
        contaId: dados.contaId,
        dataBaixa: dados.dataBaixa,
        valorCentavos: BigInt(dados.valorCentavos),
        observacao: dados.observacao,
        chaveIdempotencia: dados.chaveIdempotencia,
        conteudoHash: conteudo,
        registradoPor: usuario.id,
      });
      await tx
        .update(documentoFinanceiro)
        .set({ versao: sql`${documentoFinanceiro.versao} + 1`, atualizadoEm: sql`now()` })
        .where(and(eq(documentoFinanceiro.id, alvo.documentoId), eq(documentoFinanceiro.empresaId, empresa.id)));
      await registrarEventoFinanceiro(tx, {
        empresaId: empresa.id,
        documentoId: alvo.documentoId,
        tipo: 'BAIXA_REGISTRADA',
        descricao: `${doc.natureza === 'PAGAR' ? 'Pagamento' : 'Recebimento'} de ${formatarCentavos(dados.valorCentavos)} na parcela ${alvo.numero}, conta ${conta.nome}.`,
        usuarioId: usuario.id,
      });
      return { novo: true, documento: await carregarDocumento(tx, empresa.id, alvo.documentoId, papel) };
    });
    reply.status(resultado.novo ? 201 : 200);
    return resultado.documento;
  });

  /**
   * Estorno integral de uma baixa. O registro original permanece, marcado como estornado, e
   * deixa de contar no saldo da parcela e no saldo da conta.
   */
  app.post('/api/empresas/:empresaId/baixas/:baixaId/estornar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const baixaId = idDaRota(request.params, 'baixaId', baixaNaoEncontrada);
      const dados = baixaEstornarSchema.parse(request.body);

      const [alvo] = await tx
        .select({ documentoId: baixa.documentoId })
        .from(baixa)
        .where(and(eq(baixa.id, baixaId), eq(baixa.empresaId, empresa.id)));
      if (!alvo) throw baixaNaoEncontrada();

      const doc = await travarDocumento(tx, empresa.id, alvo.documentoId);

      // Relido depois da trava: reflete um estorno concorrente já confirmado.
      const [atual] = await tx
        .select({ estornadoEm: baixa.estornadoEm, valorCentavos: baixa.valorCentavos })
        .from(baixa)
        .where(and(eq(baixa.id, baixaId), eq(baixa.empresaId, empresa.id)));
      if (!atual) throw baixaNaoEncontrada();
      const jaEstornada = () => new ErroApp(409, 'BAIXA_JA_ESTORNADA', 'Esta baixa já foi estornada.');
      if (atual.estornadoEm !== null) throw jaEstornada();
      if (doc.versao !== dados.versao) throw conflitoVersao('O documento');

      const estornadas = await tx
        .update(baixa)
        .set({ estornadoPor: usuario.id, estornadoEm: sql`now()`, motivoEstorno: dados.motivo })
        .where(and(eq(baixa.id, baixaId), eq(baixa.empresaId, empresa.id), isNull(baixa.estornadoEm)))
        .returning({ id: baixa.id });
      if (estornadas.length !== 1) throw jaEstornada();

      await tx
        .update(documentoFinanceiro)
        .set({ versao: sql`${documentoFinanceiro.versao} + 1`, atualizadoEm: sql`now()` })
        .where(and(eq(documentoFinanceiro.id, alvo.documentoId), eq(documentoFinanceiro.empresaId, empresa.id)));
      await registrarEventoFinanceiro(tx, {
        empresaId: empresa.id,
        documentoId: alvo.documentoId,
        tipo: 'BAIXA_ESTORNADA',
        descricao: `Baixa de ${formatarCentavos(atual.valorCentavos)} estornada. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarDocumento(tx, empresa.id, alvo.documentoId, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Painel financeiro
  // -------------------------------------------------------------------------

  app.get('/api/empresas/:empresaId/financeiro/painel', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<PainelFinanceiro> => {
      const filtros = filtrosPainel.parse(request.query);
      const hoje = hojeNoBrasil();
      const daObra = filtros.obraId ? sql`and d.obra_id = ${filtros.obraId}` : vazio;

      let obraNome: string | null = null;
      if (filtros.obraId) {
        const [linha] = await tx.select({ nome: obra.nome }).from(obra).where(and(eq(obra.id, filtros.obraId), eq(obra.empresaId, empresa.id)));
        if (!linha) throw obraNaoEncontrada();
        obraNome = linha.nome;
      }

      // Previsto: saldo pendente das parcelas de documentos ativos, pelo vencimento.
      const pendentes = await consultar<{ natureza: Natureza; vencimento: string; saldo: string }>(
        tx,
        sql`select d.natureza, pa.vencimento::text as vencimento,
                   (pa.valor_centavos - coalesce((select sum(b.valor_centavos) from baixa b where b.parcela_id = pa.id and b.estornado_em is null), 0))::text as saldo
            from parcela pa join documento_financeiro d on d.id = pa.documento_id
            where pa.empresa_id = ${empresa.id} and d.cancelado_em is null ${daObra}
              ${filtros.inicio ? sql`and pa.vencimento >= ${filtros.inicio}` : vazio}
              ${filtros.fim ? sql`and pa.vencimento <= ${filtros.fim}` : vazio}`,
      );
      // Realizado: baixas válidas, pela data da baixa. Saldo inicial de conta não entra aqui.
      const realizadas = await consultar<{ natureza: Natureza; data_baixa: string; valor: string }>(
        tx,
        sql`select d.natureza, b.data_baixa::text as data_baixa, b.valor_centavos::text as valor
            from baixa b join documento_financeiro d on d.id = b.documento_id
            where b.empresa_id = ${empresa.id} and b.estornado_em is null ${daObra}
              ${filtros.inicio ? sql`and b.data_baixa >= ${filtros.inicio}` : vazio}
              ${filtros.fim ? sql`and b.data_baixa <= ${filtros.fim}` : vazio}`,
      );

      const totais: Record<Natureza, { aberto: bigint; vencido: bigint; realizado: bigint }> = {
        PAGAR: { aberto: 0n, vencido: 0n, realizado: 0n },
        RECEBER: { aberto: 0n, vencido: 0n, realizado: 0n },
      };
      const previsto = new Map<string, Record<Natureza, bigint>>();
      const realizado = new Map<string, Record<Natureza, bigint>>();
      const somarNoMes = (mapa: Map<string, Record<Natureza, bigint>>, data: string, natureza: Natureza, valor: bigint) => {
        const mes = data.slice(0, 7);
        const atual = mapa.get(mes) ?? { PAGAR: 0n, RECEBER: 0n };
        atual[natureza] += valor;
        mapa.set(mes, atual);
      };

      for (const p of pendentes) {
        const saldo = BigInt(p.saldo);
        if (saldo <= 0n) continue;
        totais[p.natureza].aberto += saldo;
        if (p.vencimento < hoje) totais[p.natureza].vencido += saldo;
        somarNoMes(previsto, p.vencimento, p.natureza, saldo);
      }
      for (const b of realizadas) {
        totais[b.natureza].realizado += BigInt(b.valor);
        somarNoMes(realizado, b.data_baixa, b.natureza, BigInt(b.valor));
      }
      const paraFluxo = (mapa: Map<string, Record<Natureza, bigint>>): FluxoDoMes[] =>
        [...mapa.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([mes, v]) => ({ mes, pagarCentavos: v.PAGAR.toString(), receberCentavos: v.RECEBER.toString() }));
      const paraTotais = (t: { aberto: bigint; vencido: bigint; realizado: bigint }): TotaisDaNatureza => ({
        abertoCentavos: t.aberto.toString(),
        vencidoCentavos: t.vencido.toString(),
        realizadoCentavos: t.realizado.toString(),
      });

      // Medidas acumuladas. Cada uma vem de uma tabela diferente e nenhuma é somada a outra.
      const [medidas] = await consultar<{ orcamento: string; compras: string; documentadas: string; pagamentos: string }>(
        tx,
        sql`select
              (select coalesce(sum(i.total_centavos), 0) from orcamento_item i join orcamento d on d.id = i.orcamento_id
                where d.empresa_id = ${empresa.id} and d.status = 'APROVADO' ${daObra})::text as orcamento,
              (select coalesce(sum(d.total_final_centavos), 0) from pedido_compra d
                where d.empresa_id = ${empresa.id} and d.cancelado_em is null ${daObra})::text as compras,
              (select coalesce(sum(d.valor_principal_centavos), 0) from documento_financeiro d
                where d.empresa_id = ${empresa.id} and d.natureza = 'PAGAR' and d.cancelado_em is null ${daObra})::text as documentadas,
              (select coalesce(sum(b.valor_centavos), 0) from baixa b join documento_financeiro d on d.id = b.documento_id
                where b.empresa_id = ${empresa.id} and d.natureza = 'PAGAR' and b.estornado_em is null ${daObra})::text as pagamentos`,
      );
      const documentadas = BigInt(medidas?.documentadas ?? '0');
      const pagamentos = BigInt(medidas?.pagamentos ?? '0');

      const contas = await lerContas(tx, empresa.id);
      return {
        papel,
        hoje,
        filtros: { obraId: filtros.obraId ?? null, obraNome, inicio: filtros.inicio ?? null, fim: filtros.fim ?? null },
        pagar: paraTotais(totais.PAGAR),
        receber: paraTotais(totais.RECEBER),
        contas,
        saldoTotalContasCentavos: contas.reduce((soma, c) => soma + BigInt(c.saldoAtualCentavos), 0n).toString(),
        fluxoPrevisto: paraFluxo(previsto),
        fluxoRealizado: paraFluxo(realizado),
        medidas: {
          orcamentoCentavos: medidas?.orcamento ?? '0',
          comprasContratadasCentavos: medidas?.compras ?? '0',
          despesasDocumentadasCentavos: documentadas.toString(),
          pagamentosCentavos: pagamentos.toString(),
          saldoAPagarCentavos: (documentadas - pagamentos).toString(),
        },
      };
    }),
  );
}
