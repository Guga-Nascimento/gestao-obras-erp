// Contratos do financeiro: contas, documentos a pagar e a receber, parcelas, baixas e painel.
import { z } from 'zod';
import { dataExiste } from './datas';
import { centavosValidos } from './dinheiro';
import type { PapelMembro } from './index';

const vazioParaNulo = (valor: unknown) => (typeof valor === 'string' && valor.trim() === '' ? null : valor);

const textoOpcional = (maximo: number) =>
  z
    .preprocess(vazioParaNulo, z.string().trim().max(maximo, `Use no máximo ${maximo} caracteres.`).nullish())
    .transform((valor) => valor ?? null);

const textoObrigatorio = (minimo: number, maximo: number, mensagem: string) =>
  z.string({ error: mensagem }).trim().min(minimo, mensagem).max(maximo, `Use no máximo ${maximo} caracteres.`);

const versao = z.number({ error: 'Versão ausente.' }).int().positive();

const data = (mensagem: string) =>
  z
    .string({ error: mensagem })
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use uma data válida.')
    .refine(dataExiste, 'Essa data não existe no calendário.');

/** Centavos inteiros positivos, como texto. */
const valorPositivo = (mensagem: string) =>
  z
    .string({ error: mensagem })
    .refine(centavosValidos, mensagem)
    .refine((valor) => !centavosValidos(valor) || BigInt(valor) > 0n, 'O valor deve ser maior que zero.');

const chaveIdempotencia = z
  .string({ error: 'Chave de idempotência ausente.' })
  .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Chave de idempotência inválida.');

const motivo = (mensagem: string) => textoObrigatorio(5, 500, mensagem);

// ---------------------------------------------------------------------------
// Contas financeiras
// ---------------------------------------------------------------------------

export const TIPOS_CONTA = ['BANCO', 'CAIXA'] as const;
export type TipoConta = (typeof TIPOS_CONTA)[number];
export const ROTULO_TIPO_CONTA: Record<TipoConta, string> = { BANCO: 'Banco', CAIXA: 'Caixa' };

const camposConta = {
  nome: textoObrigatorio(2, 80, 'Informe o nome da conta.'),
  tipo: z.enum(TIPOS_CONTA, { error: 'Selecione o tipo da conta.' }),
  /** Centavos inteiros com sinal, como texto: "150000" ou "-2500". */
  saldoInicialCentavos: z.string({ error: 'Informe o saldo inicial.' }).regex(/^-?\d{1,13}$/, 'Saldo inicial inválido.'),
  dataAbertura: data('Informe a data de abertura.'),
};

export const contaCriarSchema = z.object(camposConta);
export const contaAtualizarSchema = z.object({ ...camposConta, ativo: z.boolean({ error: 'Situação inválida.' }), versao });
export type ContaCriar = z.infer<typeof contaCriarSchema>;
export type ContaAtualizar = z.infer<typeof contaAtualizarSchema>;

export interface ContaFinanceira {
  id: string;
  nome: string;
  tipo: TipoConta;
  /** Ponto de partida do saldo. Não é receita e não entra nos fluxos. */
  saldoInicialCentavos: string;
  dataAbertura: string;
  ativo: boolean;
  versao: number;
  responsavelNome: string;
  /** Verdadeiro quando já recebeu alguma baixa: saldo inicial e abertura ficam travados. */
  movimentada: boolean;
  /** Saldo inicial + recebimentos válidos − pagamentos válidos. */
  saldoAtualCentavos: string;
}

export interface ContasDaEmpresa {
  papel: PapelMembro;
  contas: ContaFinanceira[];
}

// ---------------------------------------------------------------------------
// Documentos, parcelas e baixas
// ---------------------------------------------------------------------------

export const NATUREZAS = ['PAGAR', 'RECEBER'] as const;
export type Natureza = (typeof NATUREZAS)[number];
export const ROTULO_NATUREZA: Record<Natureza, string> = { PAGAR: 'A pagar', RECEBER: 'A receber' };

/** Situação do documento. Só CANCELADO é gravado; as demais saem das parcelas e baixas válidas. */
export const STATUS_DOCUMENTO = ['ABERTO', 'PARCIAL', 'QUITADO', 'CANCELADO'] as const;
export type StatusDocumento = (typeof STATUS_DOCUMENTO)[number];
export const ROTULO_STATUS_DOCUMENTO: Record<StatusDocumento, string> = {
  ABERTO: 'Em aberto',
  PARCIAL: 'Parcialmente baixado',
  QUITADO: 'Quitado',
  CANCELADO: 'Cancelado',
};

export const STATUS_PARCELA = ['ABERTA', 'PARCIAL', 'VENCIDA', 'QUITADA', 'CANCELADA'] as const;
export type StatusParcela = (typeof STATUS_PARCELA)[number];
export const ROTULO_STATUS_PARCELA: Record<StatusParcela, string> = {
  ABERTA: 'Em aberto',
  PARCIAL: 'Parcialmente baixada',
  VENCIDA: 'Vencida',
  QUITADA: 'Quitada',
  CANCELADA: 'Cancelada',
};

/** Vencida = tem saldo pendente e o vencimento já passou. `hoje` em "AAAA-MM-DD". */
export function situacaoDaParcela(p: { cancelada: boolean; valor: bigint; baixado: bigint; vencimento: string }, hoje: string): StatusParcela {
  if (p.cancelada) return 'CANCELADA';
  if (p.baixado >= p.valor) return 'QUITADA';
  if (p.vencimento < hoje) return 'VENCIDA';
  return p.baixado > 0n ? 'PARCIAL' : 'ABERTA';
}

export function situacaoDoDocumento(cancelado: boolean, principal: bigint, baixado: bigint): StatusDocumento {
  if (cancelado) return 'CANCELADO';
  if (baixado >= principal) return 'QUITADO';
  return baixado > 0n ? 'PARCIAL' : 'ABERTO';
}

/** Divide um total em N parcelas iguais; o resto em centavos vai para a última. */
export function dividirEmParcelas(totalCentavos: bigint, quantidade: number): bigint[] {
  if (quantidade < 1) return [];
  const n = BigInt(quantidade);
  const base = totalCentavos / n;
  return Array.from({ length: quantidade }, (_, i) => (i === quantidade - 1 ? totalCentavos - base * (n - 1n) : base));
}

const parcelaEntrada = z.object({
  vencimento: data('Informe o vencimento da parcela.'),
  valorCentavos: valorPositivo('Valor da parcela inválido.'),
});

const camposDocumento = {
  chaveIdempotencia,
  dataEmissao: data('Informe a data de emissão.'),
  /** Mês de competência, "AAAA-MM". */
  competencia: z.string({ error: 'Informe a competência.' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Competência inválida. Use mês e ano.'),
  valorPrincipalCentavos: valorPositivo('Valor principal inválido.'),
  parcelas: z.array(parcelaEntrada).min(1, 'Informe pelo menos uma parcela.').max(120, 'Use no máximo 120 parcelas.'),
};

type ComParcelas = { valorPrincipalCentavos: string; parcelas: { valorCentavos: string }[] };

/** A soma das parcelas tem de ser exatamente o valor principal, em centavos inteiros. */
const somaConfere = (dados: ComParcelas) => {
  if (!centavosValidos(dados.valorPrincipalCentavos) || dados.parcelas.some((p) => !centavosValidos(p.valorCentavos))) return true;
  return dados.parcelas.reduce((soma, p) => soma + BigInt(p.valorCentavos), 0n) === BigInt(dados.valorPrincipalCentavos);
};
const erroSoma = { path: ['parcelas'], message: 'A soma das parcelas deve ser exatamente igual ao valor principal.' };

/** Lançamento manual, a pagar ou a receber. `obraId` nulo = documento da empresa, sem obra. */
export const documentoCriarSchema = z
  .object({
    ...camposDocumento,
    natureza: z.enum(NATUREZAS, { error: 'Selecione a natureza do documento.' }),
    parceiroId: z.uuid('Parceiro inválido.'),
    obraId: z.preprocess(vazioParaNulo, z.uuid('Obra inválida.').nullish()).transform((valor) => valor ?? null),
    descricao: textoObrigatorio(1, 200, 'Informe a descrição do documento.'),
  })
  .refine(somaConfere, erroSoma);

/** Cobrança a pagar gerada de um pedido: fornecedor e obra vêm do pedido. */
export const documentoDoPedidoSchema = z
  .object({ ...camposDocumento, descricao: textoOpcional(200) })
  .refine(somaConfere, erroSoma);

export const documentoCancelarSchema = z.object({
  versao,
  motivo: motivo('Informe o motivo do cancelamento (mínimo de 5 caracteres).'),
});

export const baixaCriarSchema = z.object({
  chaveIdempotencia,
  contaId: z.uuid('Selecione a conta.'),
  dataBaixa: data('Informe a data da baixa.'),
  valorCentavos: valorPositivo('Valor da baixa inválido.'),
  observacao: textoOpcional(500),
});

export const baixaEstornarSchema = z.object({
  versao,
  motivo: motivo('Informe o motivo do estorno (mínimo de 5 caracteres).'),
});

export type DocumentoCriar = z.infer<typeof documentoCriarSchema>;
export type DocumentoDoPedido = z.infer<typeof documentoDoPedidoSchema>;
export type BaixaCriar = z.infer<typeof baixaCriarSchema>;

export interface Baixa {
  id: string;
  parcelaId: string;
  contaId: string;
  contaNome: string;
  dataBaixa: string;
  valorCentavos: string;
  observacao: string | null;
  registradoPorNome: string;
  registradoEm: string;
  /** Baixa estornada permanece no histórico, mas não conta em nenhum saldo. */
  estornada: boolean;
  estornadoPorNome: string | null;
  estornadoEm: string | null;
  motivoEstorno: string | null;
}

export interface Parcela {
  id: string;
  numero: number;
  vencimento: string;
  valorCentavos: string;
  /** Soma das baixas válidas. */
  baixadoCentavos: string;
  saldoCentavos: string;
  status: StatusParcela;
  baixas: Baixa[];
}

export interface FinanceiroEvento {
  id: string;
  tipo: string;
  descricao: string;
  usuarioNome: string;
  criadoEm: string;
}

export interface DocumentoResumo {
  id: string;
  numero: number;
  natureza: Natureza;
  status: StatusDocumento;
  /** Verdadeiro quando há parcela vencida com saldo pendente. */
  atrasado: boolean;
  parceiroId: string;
  parceiroNome: string;
  /** Nulos em documento da empresa, sem obra. */
  obraId: string | null;
  obraNome: string | null;
  pedidoId: string | null;
  pedidoNumero: number | null;
  /** Preenchidos quando o documento a receber nasceu de uma medição de contrato. */
  medicaoId: string | null;
  medicaoNumero: number | null;
  contratoId: string | null;
  /** Preenchidos quando o documento a receber nasceu de uma venda de unidade. */
  vendaId: string | null;
  vendaNumero: number | null;
  unidadeId: string | null;
  unidadeIdentificacao: string | null;
  descricao: string;
  dataEmissao: string;
  /** "AAAA-MM". */
  competencia: string;
  valorPrincipalCentavos: string;
  baixadoCentavos: string;
  saldoCentavos: string;
  /** Vencimento mais próximo entre as parcelas com saldo. */
  proximoVencimento: string | null;
}

export interface DocumentosDaEmpresa {
  papel: PapelMembro;
  documentos: DocumentoResumo[];
}

export interface DocumentoDetalhe extends DocumentoResumo {
  papel: PapelMembro;
  versao: number;
  criadoPorNome: string;
  criadoEm: string;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  /**
   * Verdadeiro enquanto não há baixa válida e o documento não foi cancelado. Documento de
   * venda confirmada nunca é cancelado sozinho: o caminho é cancelar a venda.
   */
  podeCancelar: boolean;
  parcelas: Parcela[];
  eventos: FinanceiroEvento[];
}

/** Situação financeira de um pedido de compra. Os três valores são medidas diferentes. */
export interface FinanceiroDoPedido {
  /** Total final do pedido (frete e desconto incluídos uma única vez). */
  totalContratadoCentavos: string;
  /** Soma do valor principal dos documentos não cancelados. */
  documentadoCentavos: string;
  saldoAFaturarCentavos: string;
  documentos: { id: string; numero: number; status: StatusDocumento; valorPrincipalCentavos: string; saldoCentavos: string }[];
}

// ---------------------------------------------------------------------------
// Painel financeiro
// ---------------------------------------------------------------------------

export interface TotaisDaNatureza {
  /** Saldo pendente das parcelas (com vencimento no período, quando informado). */
  abertoCentavos: string;
  /** Parte do saldo pendente com vencimento já passado. */
  vencidoCentavos: string;
  /** Baixas válidas (com data no período, quando informado). */
  realizadoCentavos: string;
}

export interface FluxoDoMes {
  /** "AAAA-MM". */
  mes: string;
  pagarCentavos: string;
  receberCentavos: string;
}

export interface PainelFinanceiro {
  papel: PapelMembro;
  hoje: string;
  filtros: { obraId: string | null; obraNome: string | null; inicio: string | null; fim: string | null };
  pagar: TotaisDaNatureza;
  receber: TotaisDaNatureza;
  /** Saldos atuais das contas. Não dependem de obra nem de período. */
  contas: ContaFinanceira[];
  saldoTotalContasCentavos: string;
  /** Saldo pendente por mês de vencimento. */
  fluxoPrevisto: FluxoDoMes[];
  /** Baixas válidas por mês da data da baixa. */
  fluxoRealizado: FluxoDoMes[];
  /**
   * Quatro medidas diferentes da mesma despesa, em estágios distintos. Nunca são somadas:
   * o pedido realiza parte do orçamento, o documento formaliza o pedido e o pagamento quita o
   * documento. Acumuladas (não dependem do período).
   */
  medidas: {
    orcamentoCentavos: string;
    comprasContratadasCentavos: string;
    despesasDocumentadasCentavos: string;
    pagamentosCentavos: string;
    /** Despesas documentadas menos pagamentos. */
    saldoAPagarCentavos: string;
  };
}

export const PAPEIS_PARCEIRO = ['FORNECEDOR', 'CLIENTE'] as const;
export type PapelParceiro = (typeof PAPEIS_PARCEIRO)[number];
