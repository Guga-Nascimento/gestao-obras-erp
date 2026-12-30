// Contratos de pedidos de compra e recebimentos.
import { z } from 'zod';
import { dataExiste } from './datas';
import { quantidadeParaDecimilesimos, quantidadeValida } from './dinheiro';
import type { FinanceiroDoPedido } from './financeiro';
import type { PapelMembro } from './index';

const vazioParaNulo = (valor: unknown) => (typeof valor === 'string' && valor.trim() === '' ? null : valor);

const textoOpcional = (maximo: number) =>
  z
    .preprocess(vazioParaNulo, z.string().trim().max(maximo, `Use no máximo ${maximo} caracteres.`).nullish())
    .transform((valor) => valor ?? null);

const motivo = (mensagem: string) =>
  z.string({ error: mensagem }).trim().min(5, mensagem).max(500, 'Use no máximo 500 caracteres.');

const versao = z.number({ error: 'Versão ausente.' }).int().positive();

/**
 * Situação do pedido. Só CANCELADO é gravado; as demais são calculadas dos recebimentos
 * válidos (não estornados) e nunca são marcadas à mão.
 */
export const STATUS_PEDIDO = ['EMITIDO', 'PARCIALMENTE_RECEBIDO', 'RECEBIDO', 'CANCELADO'] as const;
export type StatusPedido = (typeof STATUS_PEDIDO)[number];

export const ROTULO_STATUS_PEDIDO: Record<StatusPedido, string> = {
  EMITIDO: 'Emitido',
  PARCIALMENTE_RECEBIDO: 'Parcialmente recebido',
  RECEBIDO: 'Recebido',
  CANCELADO: 'Cancelado',
};

/**
 * Calcula a situação a partir das quantidades, em inteiros escalados (décimos de milésimo).
 * `itens` traz, por item, a quantidade pedida e a recebida válida.
 */
export function situacaoDoPedido(cancelado: boolean, itens: { pedida: bigint; recebida: bigint }[]): StatusPedido {
  if (cancelado) return 'CANCELADO';
  if (itens.length > 0 && itens.every((item) => item.recebida >= item.pedida)) return 'RECEBIDO';
  if (itens.some((item) => item.recebida > 0n)) return 'PARCIALMENTE_RECEBIDO';
  return 'EMITIDO';
}

export const recebimentoCriarSchema = z.object({
  /**
   * Identifica a operação. O reenvio com a mesma chave e o mesmo conteúdo não cria outro
   * recebimento; a mesma chave com conteúdo diferente é recusada como conflito.
   */
  chaveIdempotencia: z
    .string({ error: 'Chave de idempotência ausente.' })
    .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Chave de idempotência inválida.'),
  dataRecebimento: z
    .string({ error: 'Informe a data do recebimento.' })
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use uma data válida.')
    .refine(dataExiste, 'Essa data não existe no calendário.'),
  documentoReferencia: textoOpcional(80),
  observacoes: textoOpcional(2000),
  itens: z
    .array(
      z.object({
        pedidoItemId: z.uuid('Item do pedido inválido.'),
        quantidade: z
          .string({ error: 'Informe a quantidade recebida.' })
          .refine(quantidadeValida, 'Use uma quantidade com até quatro casas decimais.')
          .refine((valor) => !quantidadeValida(valor) || quantidadeParaDecimilesimos(valor) > 0n, 'A quantidade recebida deve ser maior que zero.'),
      }),
    )
    .min(1, 'Informe a quantidade recebida de pelo menos um item.')
    .max(500, 'Use no máximo 500 itens.'),
});

export const recebimentoEstornarSchema = z.object({
  versao,
  motivo: motivo('Informe o motivo do estorno (mínimo de 5 caracteres).'),
});

export const pedidoCancelarSchema = z.object({
  versao,
  motivo: motivo('Informe o motivo do cancelamento (mínimo de 5 caracteres).'),
});

export type RecebimentoCriar = z.infer<typeof recebimentoCriarSchema>;

export interface PedidoItem {
  id: string;
  ordem: number;
  descricao: string;
  unidade: string;
  /** Quantidade pedida. */
  quantidade: string;
  precoUnitarioCentavos: string;
  totalCentavos: string;
  /** Soma dos recebimentos válidos (não estornados). */
  quantidadeRecebida: string;
  /** Quantidade pedida menos a recebida válida. */
  saldo: string;
}

export interface RecebimentoItem {
  pedidoItemId: string;
  descricao: string;
  unidade: string;
  quantidade: string;
}

export interface Recebimento {
  id: string;
  numero: number;
  dataRecebimento: string;
  documentoReferencia: string | null;
  observacoes: string | null;
  registradoPorNome: string;
  registradoEm: string;
  /** Verdadeiro quando o registro foi estornado: permanece no histórico, mas não conta no saldo. */
  estornado: boolean;
  estornadoPorNome: string | null;
  estornadoEm: string | null;
  motivoEstorno: string | null;
  itens: RecebimentoItem[];
}

export interface PedidoEvento {
  id: string;
  tipo: string;
  descricao: string;
  usuarioNome: string;
  criadoEm: string;
}

export interface PedidoResumo {
  id: string;
  numero: number;
  status: StatusPedido;
  obraId: string;
  obraNome: string;
  fornecedorId: string;
  fornecedorNome: string;
  solicitacaoId: string;
  solicitacaoNumero: number;
  totalFinalCentavos: string;
  emitidoEm: string;
}

export interface PedidosDaEmpresa {
  papel: PapelMembro;
  pedidos: PedidoResumo[];
}

export interface PedidoDetalhe extends PedidoResumo {
  papel: PapelMembro;
  versao: number;
  /** Origem do pedido: referências para a futura integração financeira. */
  cotacaoId: string;
  orcamento: { id: string; revisao: number };
  // Condições comerciais copiadas da proposta escolhida; imutáveis após a emissão.
  prazoEntregaDias: number | null;
  condicoesPagamento: string | null;
  observacoesCotacao: string | null;
  freteCentavos: string;
  descontoCentavos: string;
  totalMateriaisCentavos: string;
  emitidoPorNome: string;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  /** Verdadeiro enquanto não há recebimento válido nem documento financeiro ativo, e o pedido não foi cancelado. */
  podeCancelar: boolean;
  itens: PedidoItem[];
  recebimentos: Recebimento[];
  /** Cobranças geradas do pedido: total contratado, documentado e saldo a faturar. */
  financeiro: FinanceiroDoPedido;
  eventos: PedidoEvento[];
}

/** Ligação exibida na solicitação quando a cotação selecionada já virou pedido. */
export interface PedidoDaSolicitacao {
  id: string;
  numero: number;
  cancelado: boolean;
}
