// Contratos de fornecedores, solicitações de compra e cotações.
import { z } from 'zod';
import { centavosValidos, quantidadeParaDecimilesimos, quantidadeValida } from './dinheiro';
import { dataExiste } from './datas';
import type { PapelMembro } from './index';
import type { PedidoDaSolicitacao } from './pedidos';

const vazioParaNulo = (valor: unknown) => (typeof valor === 'string' && valor.trim() === '' ? null : valor);

const textoOpcional = (maximo: number) =>
  z
    .preprocess(vazioParaNulo, z.string().trim().max(maximo, `Use no máximo ${maximo} caracteres.`).nullish())
    .transform((valor) => valor ?? null);

const textoObrigatorio = (minimo: number, maximo: number, mensagem: string) =>
  z.string({ error: mensagem }).trim().min(minimo, mensagem).max(maximo, `Use no máximo ${maximo} caracteres.`);

const versao = z.number({ error: 'Versão ausente.' }).int().positive();

const quantidade = z
  .string({ error: 'Informe a quantidade.' })
  .refine(quantidadeValida, 'Use uma quantidade com até quatro casas decimais.')
  .refine((valor) => !quantidadeValida(valor) || quantidadeParaDecimilesimos(valor) > 0n, 'A quantidade deve ser maior que zero.');

const centavos = (mensagem: string) => z.string({ error: mensagem }).refine(centavosValidos, mensagem);

const dataOpcional = z
  .preprocess(
    vazioParaNulo,
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use uma data válida.')
      .refine(dataExiste, 'Essa data não existe no calendário.')
      .nullish(),
  )
  .transform((valor) => valor ?? null);

// ---------------------------------------------------------------------------
// Fornecedores
// ---------------------------------------------------------------------------

const camposFornecedor = {
  nome: textoObrigatorio(2, 120, 'Informe o nome do fornecedor.'),
  contatoNome: textoOpcional(120),
  telefone: textoOpcional(40),
  email: z
    .preprocess(vazioParaNulo, z.email('Informe um e-mail válido.').max(160, 'Use no máximo 160 caracteres.').nullish())
    .transform((valor) => valor ?? null),
  observacoes: textoOpcional(2000),
  ativo: z.boolean({ error: 'Situação inválida.' }).default(true),
};

export const fornecedorCriarSchema = z.object(camposFornecedor);
export const fornecedorAtualizarSchema = z.object({ ...camposFornecedor, versao });

// Parceiro: o mesmo cadastro, com os papéis explícitos. Um parceiro pode ser cliente e fornecedor.
const papeisParceiro = {
  ehFornecedor: z.boolean({ error: 'Papel inválido.' }),
  ehCliente: z.boolean({ error: 'Papel inválido.' }),
};
const temPapel = (dados: { ehFornecedor: boolean; ehCliente: boolean }) => dados.ehFornecedor || dados.ehCliente;
const erroPapel = { path: ['ehFornecedor'], message: 'Marque ao menos um papel: fornecedor ou cliente.' };

export const parceiroCriarSchema = z.object({ ...camposFornecedor, ...papeisParceiro }).refine(temPapel, erroPapel);
export const parceiroAtualizarSchema = z.object({ ...camposFornecedor, ...papeisParceiro, versao }).refine(temPapel, erroPapel);
export type ParceiroCriar = z.infer<typeof parceiroCriarSchema>;
export type ParceiroAtualizar = z.infer<typeof parceiroAtualizarSchema>;

export type FornecedorCriar = z.infer<typeof fornecedorCriarSchema>;
export type FornecedorAtualizar = z.infer<typeof fornecedorAtualizarSchema>;

export interface Fornecedor {
  id: string;
  nome: string;
  contatoNome: string | null;
  telefone: string | null;
  email: string | null;
  observacoes: string | null;
  ativo: boolean;
  ehFornecedor: boolean;
  ehCliente: boolean;
  versao: number;
  atualizadoEm: string;
}

/** Parceiro é o mesmo cadastro do fornecedor, com os papéis de fornecedor e de cliente. */
export type Parceiro = Fornecedor;

export interface ParceirosDaEmpresa {
  papel: PapelMembro;
  parceiros: Parceiro[];
}

export interface FornecedoresDaEmpresa {
  papel: PapelMembro;
  fornecedores: Fornecedor[];
}

// ---------------------------------------------------------------------------
// Solicitações de compra
// ---------------------------------------------------------------------------

export const STATUS_SOLICITACAO = ['ABERTA', 'COTACAO_SELECIONADA', 'CANCELADA'] as const;
export type StatusSolicitacao = (typeof STATUS_SOLICITACAO)[number];

export const ROTULO_STATUS_SOLICITACAO: Record<StatusSolicitacao, string> = {
  ABERTA: 'Aberta',
  COTACAO_SELECIONADA: 'Cotação selecionada',
  CANCELADA: 'Cancelada',
};

const camposSolicitacao = {
  titulo: textoObrigatorio(1, 160, 'Informe um título para a solicitação.'),
  dataNecessidade: dataOpcional,
  observacoes: textoOpcional(2000),
  itens: z
    .array(z.object({ orcamentoItemId: z.uuid('Item do orçamento inválido.'), quantidade }))
    .min(1, 'Inclua pelo menos um item do orçamento.')
    .max(500, 'Use no máximo 500 itens.'),
};

/** A solicitação nasce da revisão vigente do orçamento, informada explicitamente. */
export const solicitacaoCriarSchema = z.object({ orcamentoId: z.uuid('Orçamento inválido.'), ...camposSolicitacao });
export const solicitacaoAtualizarSchema = z.object({ versao, ...camposSolicitacao });
export const solicitacaoCancelarSchema = z.object({
  versao,
  motivo: textoObrigatorio(5, 500, 'Informe o motivo do cancelamento (mínimo de 5 caracteres).'),
});

export type SolicitacaoCriar = z.infer<typeof solicitacaoCriarSchema>;
export type SolicitacaoAtualizar = z.infer<typeof solicitacaoAtualizarSchema>;

// ---------------------------------------------------------------------------
// Cotações
// ---------------------------------------------------------------------------

export const STATUS_COTACAO = ['ABERTA', 'SELECIONADA', 'NAO_SELECIONADA'] as const;
export type StatusCotacao = (typeof STATUS_COTACAO)[number];

export const ROTULO_STATUS_COTACAO: Record<StatusCotacao, string> = {
  ABERTA: 'Em cotação',
  SELECIONADA: 'Selecionada',
  NAO_SELECIONADA: 'Não selecionada',
};

const camposCotacao = {
  prazoEntregaDias: z
    .number({ error: 'Prazo inválido.' })
    .int('Use um número inteiro de dias.')
    .min(0, 'Prazo inválido.')
    .max(3650, 'Prazo inválido.')
    .nullish()
    .transform((valor) => valor ?? null),
  condicoesPagamento: textoOpcional(300),
  freteCentavos: centavos('Frete inválido.').default('0'),
  descontoCentavos: centavos('Desconto inválido.').default('0'),
  observacoes: textoOpcional(2000),
  /** Pode ficar incompleta: itens ausentes ou com quantidade diferente são aceitos no rascunho. */
  itens: z
    .array(
      z.object({
        solicitacaoItemId: z.uuid('Item da solicitação inválido.'),
        quantidade,
        precoUnitarioCentavos: centavos('Preço unitário inválido.'),
      }),
    )
    .max(500, 'Use no máximo 500 itens.'),
};

export const cotacaoCriarSchema = z.object({ fornecedorId: z.uuid('Fornecedor inválido.'), ...camposCotacao });
export const cotacaoAtualizarSchema = z.object({ versao, ...camposCotacao });
export const cotacaoSelecionarSchema = z.object({
  versao,
  justificativa: textoObrigatorio(10, 1000, 'Explique o motivo da escolha (mínimo de 10 caracteres).'),
});

export type CotacaoCriar = z.infer<typeof cotacaoCriarSchema>;
export type CotacaoAtualizar = z.infer<typeof cotacaoAtualizarSchema>;

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export interface SolicitacaoItem {
  id: string;
  ordem: number;
  orcamentoItemId: string;
  etapaNome: string;
  descricao: string;
  unidade: string;
  quantidade: string;
  /** Preço unitário do orçamento de referência. */
  precoReferenciaCentavos: string;
  totalReferenciaCentavos: string;
}

/**
 * Por que um item impede a seleção da cotação:
 *   AUSENTE           o item não foi cotado;
 *   QUANTIDADE_MENOR  a quantidade ofertada é menor que a solicitada;
 *   QUANTIDADE_MAIOR  a quantidade ofertada é maior que a solicitada.
 * A comparação é feita com inteiros escalados: "10" e "10.0000" são a mesma quantidade.
 */
export type MotivoPendencia = 'AUSENTE' | 'QUANTIDADE_MENOR' | 'QUANTIDADE_MAIOR';

export const ROTULO_PENDENCIA: Record<MotivoPendencia, string> = {
  AUSENTE: 'sem preço',
  QUANTIDADE_MENOR: 'quantidade menor que a solicitada',
  QUANTIDADE_MAIOR: 'quantidade maior que a solicitada',
};

export interface PendenciaCotacao {
  solicitacaoItemId: string;
  descricao: string;
  motivo: MotivoPendencia;
}

export interface CotacaoItem {
  solicitacaoItemId: string;
  quantidade: string;
  precoUnitarioCentavos: string;
  totalCentavos: string;
}

export interface Cotacao {
  id: string;
  fornecedorId: string;
  fornecedorNome: string;
  status: StatusCotacao;
  prazoEntregaDias: number | null;
  condicoesPagamento: string | null;
  freteCentavos: string;
  descontoCentavos: string;
  observacoes: string | null;
  versao: number;
  itens: CotacaoItem[];
  totalMateriaisCentavos: string;
  /** Materiais + frete − desconto. */
  totalFinalCentavos: string;
  /** Verdadeiro quando traz todos os itens exatamente nas quantidades solicitadas. */
  completa: boolean;
  /** Itens ausentes ou com quantidade diferente da solicitada (menor ou maior). */
  pendencias: PendenciaCotacao[];
  /**
   * Total final da cotação (materiais + frete − desconto) menos o valor de referência da
   * solicitação, em centavos e com sinal: positivo = acima do orçado. Nulo se incompleta.
   */
  diferencaOrcamentoCentavos: string | null;
  justificativaSelecao: string | null;
  selecionadoPorNome: string | null;
  selecionadoEm: string | null;
  atualizadoEm: string;
}

export interface SolicitacaoEvento {
  id: string;
  tipo: string;
  descricao: string;
  usuarioNome: string;
  criadoEm: string;
}

export interface SolicitacaoResumo {
  id: string;
  numero: number;
  obraId: string;
  obraNome: string;
  titulo: string;
  status: StatusSolicitacao;
  orcamentoRevisao: number;
  totalReferenciaCentavos: string;
  quantidadeCotacoes: number;
  criadoEm: string;
}

export interface SolicitacoesDaEmpresa {
  papel: PapelMembro;
  solicitacoes: SolicitacaoResumo[];
}

export interface SolicitacaoDetalhe extends SolicitacaoResumo {
  papel: PapelMembro;
  dataNecessidade: string | null;
  observacoes: string | null;
  versao: number;
  criadoPorNome: string;
  atualizadoEm: string;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  /** Revisão do orçamento em que a solicitação se baseou, e a situação dela hoje. */
  orcamento: {
    id: string;
    revisao: number;
    /** Falso quando outra revisão passou a vigente depois da solicitação. */
    vigente: boolean;
    revisaoVigente: number | null;
  };
  itens: SolicitacaoItem[];
  cotacoes: Cotacao[];
  /** Pedido emitido a partir da cotação selecionada, se houver. */
  pedido: PedidoDaSolicitacao | null;
  eventos: SolicitacaoEvento[];
}
