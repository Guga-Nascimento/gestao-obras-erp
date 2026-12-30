// Contratos de execução para clientes, aditivos e medições.
import { z } from 'zod';
import { dataExiste } from './datas';
import { centavosValidos, quantidadeParaDecimilesimos, quantidadeValida } from './dinheiro';
import type { StatusDocumento } from './financeiro';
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

const dataOpcional = z.preprocess(vazioParaNulo, data('Use uma data válida.').nullish()).transform((valor) => valor ?? null);

const quantidade = z
  .string({ error: 'Informe a quantidade.' })
  .refine(quantidadeValida, 'Use uma quantidade com até quatro casas decimais.')
  .refine((valor) => !quantidadeValida(valor) || quantidadeParaDecimilesimos(valor) > 0n, 'A quantidade deve ser maior que zero.');

const centavos = (mensagem: string) => z.string({ error: mensagem }).refine(centavosValidos, mensagem);

// ---------------------------------------------------------------------------
// Cálculo
// ---------------------------------------------------------------------------

const DELTA = /^-?\d{1,10}(\.\d{1,4})?$/;

/** Alteração de quantidade com sinal, em décimos de milésimo: "-2.5" -> -25000n. */
export function deltaParaDecimilesimos(texto: string): bigint {
  if (!DELTA.test(texto)) throw new Error('alteração de quantidade inválida');
  const negativo = texto.startsWith('-');
  const valor = quantidadeParaDecimilesimos(negativo ? texto.slice(1) : texto);
  return negativo ? -valor : valor;
}

/** Décimos de milésimo com sinal -> texto: -25000n -> "-2.5". */
export function decimilesimosComSinal(valor: bigint): string {
  const absoluto = valor < 0n ? -valor : valor;
  const inteiro = absoluto / 10000n;
  const fracao = (absoluto % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
  const texto = fracao ? `${inteiro}.${fracao}` : inteiro.toString();
  return valor < 0n ? `-${texto}` : texto;
}

/** Valor acumulado de um item: quantidade acumulada × preço, arredondado ao centavo (HALF_UP). */
export const valorAcumulado = (quantidadeDecimilesimos: bigint, precoCentavos: bigint): bigint =>
  (quantidadeDecimilesimos * precoCentavos + 5000n) / 10000n;

/**
 * Valor de um item nesta medição, pelo método acumulado: o valor do total medido depois desta
 * medição menos o que as medições válidas anteriores já somaram. Arredonda-se o acumulado,
 * nunca cada parcela: três medições de 0,5 a R$ 100,01 dão 50,01 + 50,00 + 50,01 = 150,02,
 * exatamente o valor de 1,5 de uma vez. Nunca é negativo.
 */
export function valorDoItemNaMedicao(anterior: { quantidade: bigint; valor: bigint }, quantidadeAgora: bigint, precoCentavos: bigint): bigint {
  const valor = valorAcumulado(anterior.quantidade + quantidadeAgora, precoCentavos) - anterior.valor;
  return valor > 0n ? valor : 0n;
}

// ---------------------------------------------------------------------------
// Entradas
// ---------------------------------------------------------------------------

export const STATUS_CONTRATO = ['RASCUNHO', 'ATIVO', 'ENCERRADO', 'CANCELADO'] as const;
export type StatusContrato = (typeof STATUS_CONTRATO)[number];
export const ROTULO_STATUS_CONTRATO: Record<StatusContrato, string> = {
  RASCUNHO: 'Rascunho',
  ATIVO: 'Ativo',
  ENCERRADO: 'Encerrado',
  CANCELADO: 'Cancelado',
};

export type StatusAditivo = 'RASCUNHO' | 'APROVADO' | 'CANCELADO';
export const ROTULO_STATUS_ADITIVO: Record<StatusAditivo, string> = { RASCUNHO: 'Rascunho', APROVADO: 'Aprovado', CANCELADO: 'Cancelado' };

export type StatusMedicao = 'RASCUNHO' | 'APROVADA' | 'ESTORNADA' | 'CANCELADA';
export const ROTULO_STATUS_MEDICAO: Record<StatusMedicao, string> = { RASCUNHO: 'Rascunho', APROVADA: 'Aprovada', ESTORNADA: 'Estornada', CANCELADA: 'Cancelada' };

const itemContrato = z.object({
  descricao: textoObrigatorio(1, 200, 'Informe a descrição do item.'),
  unidade: textoObrigatorio(1, 20, 'Informe a unidade.'),
  quantidade,
  /** Preço unitário de venda, em centavos inteiros como texto. */
  precoUnitarioCentavos: centavos('Preço unitário inválido.'),
});

const camposContrato = {
  numero: textoObrigatorio(1, 40, 'Informe o número do contrato.'),
  clienteId: z.uuid('Selecione o cliente.'),
  objeto: textoObrigatorio(1, 500, 'Informe o objeto do contrato.'),
  dataAssinatura: dataOpcional,
  dataInicio: dataOpcional,
  dataTermino: dataOpcional,
  itens: z.array(itemContrato).max(500, 'Use no máximo 500 itens.'),
};

type ComDatas = { dataInicio: string | null; dataTermino: string | null };
const datasCoerentes = (v: ComDatas) => !v.dataInicio || !v.dataTermino || v.dataTermino >= v.dataInicio;
const erroDatas = { path: ['dataTermino'], message: 'O término não pode ser anterior ao início.' };

export const contratoCriarSchema = z.object(camposContrato).refine(datasCoerentes, erroDatas);
export const contratoAtualizarSchema = z.object({ ...camposContrato, versao }).refine(datasCoerentes, erroDatas);
export const contratoAprovarSchema = z.object({ versao });
export const contratoEncerrarSchema = z.object({ versao });
export const contratoCancelarSchema = z.object({ versao, motivo: motivo('Informe o motivo do cancelamento (mínimo de 5 caracteres).') });

const camposAditivo = {
  motivo: motivo('Informe o motivo do aditivo (mínimo de 5 caracteres).'),
  /** Aumento ou redução da quantidade de itens já vigentes. */
  alteracoes: z
    .array(
      z.object({
        contratoItemId: z.uuid('Item do contrato inválido.'),
        /** Com sinal, até quatro casas: "5" aumenta, "-2.5" reduz. */
        deltaQuantidade: z
          .string({ error: 'Informe a alteração de quantidade.' })
          .regex(DELTA, 'Alteração de quantidade inválida.')
          .refine((v) => !DELTA.test(v) || deltaParaDecimilesimos(v) !== 0n, 'A alteração não pode ser zero.'),
      }),
    )
    .max(500, 'Use no máximo 500 alterações.'),
  /** Itens acrescentados ao contrato, com seu próprio preço de venda. */
  novosItens: z.array(itemContrato).max(200, 'Use no máximo 200 itens novos.'),
};

export const aditivoCriarSchema = z.object(camposAditivo);
export const aditivoAtualizarSchema = z.object({ ...camposAditivo, versao });
/** Cancelamento de rascunho (aditivo ou medição): versão lida e motivo. */
export const rascunhoCancelarSchema = z.object({ versao, motivo: motivo('Informe o motivo do cancelamento (mínimo de 5 caracteres).') });

/** Aprovações levam também a versão do contrato lida: se ele mudou, é preciso recarregar. */
export const aprovarComContratoSchema = z.object({ versao, versaoContrato: versao });

const camposMedicao = {
  periodoInicio: data('Informe o início do período.'),
  periodoFim: data('Informe o fim do período.'),
  observacoes: textoOpcional(2000),
  itens: z.array(z.object({ contratoItemId: z.uuid('Item do contrato inválido.'), quantidade })).max(500, 'Use no máximo 500 itens.'),
};
type ComPeriodo = { periodoInicio: string; periodoFim: string };
const periodoCoerente = (v: ComPeriodo) => v.periodoFim >= v.periodoInicio;
const erroPeriodo = { path: ['periodoFim'], message: 'O fim do período não pode ser anterior ao início.' };

export const medicaoCriarSchema = z.object(camposMedicao).refine(periodoCoerente, erroPeriodo);
export const medicaoAtualizarSchema = z.object({ ...camposMedicao, versao }).refine(periodoCoerente, erroPeriodo);
export const medicaoEstornarSchema = z.object({ versao, motivo: motivo('Informe o motivo do estorno (mínimo de 5 caracteres).') });

/** Geração do documento a receber: o valor vem da medição; aqui só se confirmam as parcelas. */
export const medicaoCobrarSchema = z.object({
  chaveIdempotencia: z.string({ error: 'Chave de idempotência ausente.' }).regex(/^[A-Za-z0-9_-]{8,100}$/, 'Chave de idempotência inválida.'),
  descricao: textoOpcional(200),
  dataEmissao: data('Informe a data de emissão.'),
  competencia: z.string({ error: 'Informe a competência.' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Competência inválida. Use mês e ano.'),
  parcelas: z
    .array(
      z.object({
        vencimento: data('Informe o vencimento da parcela.'),
        valorCentavos: centavos('Valor da parcela inválido.').refine((v) => !centavosValidos(v) || BigInt(v) > 0n, 'O valor deve ser maior que zero.'),
      }),
    )
    .min(1, 'Informe pelo menos uma parcela.')
    .max(120, 'Use no máximo 120 parcelas.'),
});

export type ContratoCriar = z.infer<typeof contratoCriarSchema>;
export type ContratoAtualizar = z.infer<typeof contratoAtualizarSchema>;
export type AditivoCriar = z.infer<typeof aditivoCriarSchema>;
export type AditivoAtualizar = z.infer<typeof aditivoAtualizarSchema>;
export type MedicaoCriar = z.infer<typeof medicaoCriarSchema>;
export type MedicaoAtualizar = z.infer<typeof medicaoAtualizarSchema>;
export type MedicaoCobrar = z.infer<typeof medicaoCobrarSchema>;

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export interface ContratoItem {
  id: string;
  ordem: number;
  descricao: string;
  unidade: string;
  origem: 'BASE' | 'ADITIVO';
  /** Número do aditivo que acrescentou o item, quando não é da base. */
  aditivoNumero: number | null;
  /** Falso enquanto o item pertence a um aditivo ainda em rascunho. */
  vigente: boolean;
  /** Quantidade original do item (base do contrato ou do aditivo que o criou). Nunca muda. */
  quantidadeBase: string;
  /** Base mais alterações de aditivos aprovados. */
  quantidadeVigente: string;
  /** Medições aprovadas e não estornadas. */
  quantidadeMedida: string;
  /** Vigente menos medida: saldo a executar. */
  saldo: string;
  precoUnitarioCentavos: string;
  valorVigenteCentavos: string;
  valorMedidoCentavos: string;
}

export interface AditivoAlteracao {
  contratoItemId: string;
  descricao: string;
  unidade: string;
  /** Com sinal: positivo aumenta, negativo reduz. */
  deltaQuantidade: string;
}

export interface Aditivo {
  id: string;
  numero: number;
  status: StatusAditivo;
  motivo: string;
  versao: number;
  criadoPorNome: string;
  criadoEm: string;
  aprovadoPorNome: string | null;
  aprovadoEm: string | null;
  alteracoes: AditivoAlteracao[];
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  novosItens: { id: string; descricao: string; unidade: string; quantidade: string; precoUnitarioCentavos: string }[];
  /**
   * Efeito do aditivo no valor do contrato, com sinal. Aprovado: valor gravado na aprovação,
   * que não muda com aditivos posteriores. Rascunho: prévia. Cancelado: zero.
   */
  deltaValorCentavos: string;
}

export interface MedicaoItem {
  contratoItemId: string;
  descricao: string;
  unidade: string;
  quantidade: string;
  /** Aprovada ou estornada: valor gravado. Rascunho: prévia pelo método acumulado. Cancelada: zero. */
  valorCentavos: string;
}

export interface DocumentoDaMedicao {
  id: string;
  numero: number;
  status: StatusDocumento;
  valorPrincipalCentavos: string;
  baixadoCentavos: string;
  saldoCentavos: string;
}

export interface Medicao {
  id: string;
  numero: number;
  status: StatusMedicao;
  periodoInicio: string;
  periodoFim: string;
  observacoes: string | null;
  versao: number;
  valorCentavos: string;
  criadoPorNome: string;
  criadoEm: string;
  aprovadoPorNome: string | null;
  aprovadoEm: string | null;
  estornadoPorNome: string | null;
  estornadoEm: string | null;
  motivoEstorno: string | null;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  itens: MedicaoItem[];
  /** Documento a receber ativo desta medição, se houver. */
  documento: DocumentoDaMedicao | null;
}

export interface ContratoEvento {
  id: string;
  tipo: string;
  descricao: string;
  usuarioNome: string;
  criadoEm: string;
}

export interface ContratoResumo {
  id: string;
  numero: string;
  status: StatusContrato;
  obraId: string;
  obraNome: string;
  clienteId: string;
  clienteNome: string;
  objeto: string;
  valorVigenteCentavos: string;
  valorMedidoCentavos: string;
  criadoEm: string;
}

export interface ContratosDaObra {
  papel: PapelMembro;
  obra: { id: string; nome: string; tipo: 'EXECUCAO_CLIENTE' | 'EMPREENDIMENTO' };
  contratos: ContratoResumo[];
}

/**
 * Quatro medidas distintas do mesmo contrato, que não são somadas entre si:
 * o que foi medido, o que virou documento, o que foi recebido e o que falta receber.
 */
export interface FinanceiroDoContrato {
  medidoCentavos: string;
  documentadoCentavos: string;
  recebidoCentavos: string;
  /** Documentado menos recebido. */
  saldoAReceberCentavos: string;
  /** Medido que ainda não virou documento. */
  aDocumentarCentavos: string;
}

export interface ContratoDetalhe extends ContratoResumo {
  papel: PapelMembro;
  versao: number;
  dataAssinatura: string | null;
  dataInicio: string | null;
  dataTermino: string | null;
  criadoPorNome: string;
  aprovadoPorNome: string | null;
  aprovadoEm: string | null;
  canceladoPorNome: string | null;
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  encerradoPorNome: string | null;
  encerradoEm: string | null;
  /** Valor da base aprovada, sem aditivos. */
  valorBaseCentavos: string;
  itens: ContratoItem[];
  aditivos: Aditivo[];
  medicoes: Medicao[];
  financeiro: FinanceiroDoContrato;
  podeCancelar: boolean;
  podeEncerrar: boolean;
  eventos: ContratoEvento[];
}
