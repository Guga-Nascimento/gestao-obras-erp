// Unidades de empreendimento, reservas e vendas.
import { z } from 'zod';
import { dataExiste } from './datas';
import { centavosValidos } from './dinheiro';
import type { Parcela, StatusDocumento } from './financeiro';
import type { PapelMembro } from './index';

const vazioParaNulo = (valor: unknown) => (typeof valor === 'string' && valor.trim() === '' ? null : valor);

const textoOpcional = (maximo: number) =>
  z
    .preprocess(vazioParaNulo, z.string().trim().max(maximo, `Use no máximo ${maximo} caracteres.`).nullish())
    .transform((valor) => valor ?? null);

const textoObrigatorio = (minimo: number, maximo: number, mensagem: string) =>
  z.string({ error: mensagem }).trim().min(minimo, mensagem).max(maximo, `Use no máximo ${maximo} caracteres.`);

const versao = z.number({ error: 'Versão ausente.' }).int().positive();
const motivo = (mensagem: string) => textoObrigatorio(5, 500, mensagem);

const data = (mensagem: string) =>
  z
    .string({ error: mensagem })
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use uma data válida.')
    .refine(dataExiste, 'Essa data não existe no calendário.');

const valorPositivo = (mensagem: string) =>
  z
    .string({ error: mensagem })
    .refine(centavosValidos, mensagem)
    .refine((valor) => !centavosValidos(valor) || BigInt(valor) > 0n, 'O valor deve ser maior que zero.');

// ---------------------------------------------------------------------------
// Unidades
// ---------------------------------------------------------------------------

export const TIPOS_UNIDADE = ['APARTAMENTO', 'CASA', 'LOTE', 'SALA_COMERCIAL', 'LOJA', 'GARAGEM', 'OUTRO'] as const;
export type TipoUnidade = (typeof TIPOS_UNIDADE)[number];
export const ROTULO_TIPO_UNIDADE: Record<TipoUnidade, string> = {
  APARTAMENTO: 'Apartamento',
  CASA: 'Casa',
  LOTE: 'Lote',
  SALA_COMERCIAL: 'Sala comercial',
  LOJA: 'Loja',
  GARAGEM: 'Garagem',
  OUTRO: 'Outro',
};

/**
 * Disponibilidade calculada, nunca gravada: VENDIDA = tem venda confirmada; RESERVADA = tem
 * reserva válida; INATIVA = fora de comercialização; DISPONIVEL = nenhuma das anteriores.
 */
export const SITUACOES_UNIDADE = ['DISPONIVEL', 'RESERVADA', 'VENDIDA', 'INATIVA'] as const;
export type SituacaoUnidade = (typeof SITUACOES_UNIDADE)[number];
export const ROTULO_SITUACAO_UNIDADE: Record<SituacaoUnidade, string> = {
  DISPONIVEL: 'Disponível',
  RESERVADA: 'Reservada',
  VENDIDA: 'Vendida',
  INATIVA: 'Inativa',
};

/** Área em m², com até duas casas, como texto: "68.5". */
const AREA = /^\d{1,10}(\.\d{1,2})?$/;
const areaOpcional = z
  .preprocess(
    vazioParaNulo,
    z
      .string()
      .regex(AREA, 'Use uma área com até duas casas decimais.')
      .refine((v) => !AREA.test(v) || Number(v) > 0, 'A área deve ser maior que zero.')
      .nullish(),
  )
  .transform((valor) => valor ?? null);

const camposUnidade = {
  identificacao: textoObrigatorio(1, 40, 'Informe a identificação da unidade.'),
  tipo: z.enum(TIPOS_UNIDADE, { error: 'Selecione o tipo da unidade.' }),
  bloco: textoOpcional(40),
  areaM2: areaOpcional,
  precoTabelaCentavos: valorPositivo('Preço de tabela inválido.'),
};

export const unidadeCriarSchema = z.object(camposUnidade);
export const unidadeAtualizarSchema = z.object({ ...camposUnidade, ativo: z.boolean({ error: 'Situação inválida.' }), versao });
export type UnidadeCriar = z.infer<typeof unidadeCriarSchema>;
export type UnidadeAtualizar = z.infer<typeof unidadeAtualizarSchema>;

// ---------------------------------------------------------------------------
// Reservas
// ---------------------------------------------------------------------------

/** CANCELADA e CONVERTIDA são gravadas; EXPIRADA e VALIDA vêm do relógio do servidor. */
export const STATUS_RESERVA = ['VALIDA', 'EXPIRADA', 'CANCELADA', 'CONVERTIDA'] as const;
export type StatusReserva = (typeof STATUS_RESERVA)[number];
export const ROTULO_STATUS_RESERVA: Record<StatusReserva, string> = {
  VALIDA: 'Válida',
  EXPIRADA: 'Expirada',
  CANCELADA: 'Cancelada',
  CONVERTIDA: 'Convertida em venda',
};

export const reservaCriarSchema = z.object({
  clienteId: z.uuid('Selecione o interessado.'),
  /** Data e hora do fim da validade, em ISO 8601 com fuso. O servidor confere se está no futuro. */
  validaAte: z.iso.datetime({ offset: true, error: 'Informe a validade da reserva.' }),
  observacoes: textoOpcional(500),
});
export const reservaCancelarSchema = z.object({ versao, motivo: motivo('Informe o motivo do cancelamento (mínimo de 5 caracteres).') });
export type ReservaCriar = z.infer<typeof reservaCriarSchema>;

// ---------------------------------------------------------------------------
// Vendas
// ---------------------------------------------------------------------------

export const STATUS_VENDA = ['RASCUNHO', 'CONFIRMADA', 'CANCELADA'] as const;
export type StatusVenda = (typeof STATUS_VENDA)[number];
export const ROTULO_STATUS_VENDA: Record<StatusVenda, string> = { RASCUNHO: 'Rascunho', CONFIRMADA: 'Confirmada', CANCELADA: 'Cancelada' };

export const TIPOS_PARCELA_VENDA = ['ENTRADA', 'PARCELA'] as const;
export type TipoParcelaVenda = (typeof TIPOS_PARCELA_VENDA)[number];
export const ROTULO_TIPO_PARCELA_VENDA: Record<TipoParcelaVenda, string> = { ENTRADA: 'Entrada', PARCELA: 'Parcela' };

const parcelaDaVenda = z.object({
  tipo: z.enum(TIPOS_PARCELA_VENDA, { error: 'Tipo de parcela inválido.' }),
  vencimento: data('Informe o vencimento da parcela.'),
  valorCentavos: valorPositivo('Valor da parcela inválido.'),
});

/**
 * Rascunho de venda. Entrada e parcelas compõem o mesmo valor negociado; a soma exata só é
 * exigida na confirmação, para que o rascunho possa ser salvo incompleto.
 */
const camposVenda = {
  clienteId: z.uuid('Selecione o comprador.'),
  valorNegociadoCentavos: valorPositivo('Valor negociado inválido.'),
  observacoes: textoOpcional(1000),
  parcelas: z.array(parcelaDaVenda).max(120, 'Use no máximo 120 parcelas.'),
};

export const vendaCriarSchema = z.object(camposVenda);
export const vendaAtualizarSchema = z.object({ ...camposVenda, versao });
export const vendaCancelarSchema = z.object({ versao, motivo: motivo('Informe o motivo do cancelamento (mínimo de 5 caracteres).') });

/** Confirmação: gera o documento a receber na mesma transação. */
export const vendaConfirmarSchema = z.object({
  versao,
  chaveIdempotencia: z.string({ error: 'Chave de idempotência ausente.' }).regex(/^[A-Za-z0-9_-]{8,100}$/, 'Chave de idempotência inválida.'),
  dataEmissao: data('Informe a data de emissão.'),
  competencia: z.string({ error: 'Informe a competência.' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Competência inválida. Use mês e ano.'),
});

export type VendaCriar = z.infer<typeof vendaCriarSchema>;
export type VendaAtualizar = z.infer<typeof vendaAtualizarSchema>;
export type VendaConfirmar = z.infer<typeof vendaConfirmarSchema>;

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export interface Reserva {
  id: string;
  unidadeId: string;
  clienteId: string;
  clienteNome: string;
  status: StatusReserva;
  validaAte: string;
  observacoes: string | null;
  versao: number;
  criadoPorNome: string;
  criadoEm: string;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  /** Venda confirmada que consumiu a reserva. */
  vendaId: string | null;
  vendaNumero: number | null;
  convertidaEm: string | null;
}

export interface UnidadeResumo {
  id: string;
  obraId: string;
  identificacao: string;
  tipo: TipoUnidade;
  bloco: string | null;
  areaM2: string | null;
  precoTabelaCentavos: string;
  ativo: boolean;
  situacao: SituacaoUnidade;
  versao: number;
  /** Reserva válida agora, se houver. */
  reserva: { id: string; clienteId: string; clienteNome: string; validaAte: string } | null;
  /** Venda confirmada, se houver. */
  venda: { id: string; numero: number; clienteNome: string; valorNegociadoCentavos: string } | null;
}

/** Cobrança da venda: documento do financeiro, com as suas parcelas e baixas. */
export interface DocumentoDaVenda {
  id: string;
  numero: number;
  status: StatusDocumento;
  atrasado: boolean;
  valorPrincipalCentavos: string;
  baixadoCentavos: string;
  saldoCentavos: string;
  parcelas: Parcela[];
}

export interface VendaParcela {
  numero: number;
  tipo: TipoParcelaVenda;
  vencimento: string;
  valorCentavos: string;
}

export interface VendaResumo {
  id: string;
  numero: number;
  status: StatusVenda;
  obraId: string;
  unidadeId: string;
  unidadeIdentificacao: string;
  clienteId: string;
  clienteNome: string;
  valorNegociadoCentavos: string;
  /** Recebido e saldo da cobrança ativa; zero em rascunho e em venda cancelada. */
  recebidoCentavos: string;
  saldoAReceberCentavos: string;
  criadoEm: string;
  confirmadoEm: string | null;
}

export interface UnidadeEvento {
  id: string;
  tipo: string;
  descricao: string;
  usuarioNome: string;
  criadoEm: string;
}

export interface VendaDetalhe extends VendaResumo {
  papel: PapelMembro;
  versao: number;
  obraNome: string;
  /** Confirmada ou cancelada depois de confirmada: preço preservado. Rascunho: preço atual da unidade. */
  precoTabelaCentavos: string;
  observacoes: string | null;
  parcelas: VendaParcela[];
  criadoPorNome: string;
  confirmadoPorNome: string | null;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  /** Cobrança ativa da venda confirmada; em venda cancelada, o documento cancelado, preservado. */
  documento: DocumentoDaVenda | null;
  /** Reserva válida da unidade neste momento (de qualquer comprador). */
  reservaDaUnidade: { id: string; clienteId: string; clienteNome: string; validaAte: string } | null;
  situacaoDaUnidade: SituacaoUnidade;
  /** Confirmada sem recebimento válido, ou rascunho. */
  podeCancelar: boolean;
  eventos: UnidadeEvento[];
}

export interface UnidadeDetalhe extends UnidadeResumo {
  papel: PapelMembro;
  obraNome: string;
  criadoPorNome: string;
  criadoEm: string;
  reservas: Reserva[];
  vendas: VendaResumo[];
  eventos: UnidadeEvento[];
}

/**
 * Acompanhamento comercial do empreendimento. São medidas distintas, que não se somam: o
 * preço de tabela é referência; a venda confirmada é o que foi negociado; o documento
 * formaliza a venda; o recebimento quita o documento. Vendas canceladas ficam fora.
 */
export interface AcompanhamentoDeVendas {
  disponiveis: number;
  reservadas: number;
  vendidas: number;
  inativas: number;
  /** Preço de tabela das unidades ativas, e a parte ainda não vendida. */
  tabelaCentavos: string;
  tabelaAVenderCentavos: string;
  vendasConfirmadasCentavos: string;
  documentadoCentavos: string;
  recebidoCentavos: string;
  saldoAReceberCentavos: string;
  parcelasAbertas: { quantidade: number; valorCentavos: string };
  parcelasVencidas: { quantidade: number; valorCentavos: string };
}

export interface UnidadesDaObra {
  papel: PapelMembro;
  obra: { id: string; nome: string; tipo: 'EXECUCAO_CLIENTE' | 'EMPREENDIMENTO' };
  acompanhamento: AcompanhamentoDeVendas;
  unidades: UnidadeResumo[];
  vendas: VendaResumo[];
}
