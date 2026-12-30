// Contratos compartilhados entre API e interface: validação de entrada e formatos de resposta.
import { z } from 'zod';
import { dataExiste } from './datas';

export const TIPOS_OBRA = ['EXECUCAO_CLIENTE', 'EMPREENDIMENTO'] as const;
export type TipoObra = (typeof TIPOS_OBRA)[number];

export const STATUS_OBRA = ['PLANEJAMENTO', 'EM_ANDAMENTO', 'PAUSADA', 'CONCLUIDA', 'CANCELADA'] as const;
export type StatusObra = (typeof STATUS_OBRA)[number];

export const PAPEIS_MEMBRO = ['ADMIN', 'MEMBRO'] as const;
export type PapelMembro = (typeof PAPEIS_MEMBRO)[number];

export const ROTULO_TIPO_OBRA: Record<TipoObra, string> = {
  EXECUCAO_CLIENTE: 'Execução para cliente',
  EMPREENDIMENTO: 'Empreendimento próprio',
};

export const ROTULO_STATUS_OBRA: Record<StatusObra, string> = {
  PLANEJAMENTO: 'Planejamento',
  EM_ANDAMENTO: 'Em andamento',
  PAUSADA: 'Pausada',
  CONCLUIDA: 'Concluída',
  CANCELADA: 'Cancelada',
};

export const SENHA_TAMANHO_MINIMO = 10;

const vazioParaNulo = (valor: unknown) => (typeof valor === 'string' && valor.trim() === '' ? null : valor);

const textoOpcional = (maximo: number) =>
  z
    .preprocess(vazioParaNulo, z.string().trim().max(maximo, `Use no máximo ${maximo} caracteres.`).nullish())
    .transform((valor) => valor ?? null);

export { dataExiste };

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

const ufOpcional = z
  .preprocess(
    (valor) => vazioParaNulo(typeof valor === 'string' ? valor.toUpperCase() : valor),
    z
      .string()
      .trim()
      .regex(/^[A-Z]{2}$/, 'Use a sigla do estado com duas letras.')
      .nullish(),
  )
  .transform((valor) => valor ?? null);

const camposObra = {
  nome: z
    .string({ error: 'Informe o nome da obra.' })
    .trim()
    .min(2, 'Informe o nome da obra.')
    .max(120, 'Use no máximo 120 caracteres.'),
  codigo: textoOpcional(30),
  status: z.enum(STATUS_OBRA, { error: 'Status inválido.' }).default('PLANEJAMENTO'),
  clienteNome: textoOpcional(120),
  endereco: textoOpcional(200),
  cidade: textoOpcional(80),
  uf: ufOpcional,
  dataInicio: dataOpcional,
  dataPrevisaoTermino: dataOpcional,
  descricao: textoOpcional(2000),
};

const datasCoerentes = (valor: { dataInicio: string | null; dataPrevisaoTermino: string | null }) =>
  !valor.dataInicio || !valor.dataPrevisaoTermino || valor.dataPrevisaoTermino >= valor.dataInicio;

const erroDatas = {
  path: ['dataPrevisaoTermino'],
  message: 'A previsão de término não pode ser anterior ao início.',
};

/** Criação de obra. O tipo é definido aqui e não muda depois. */
export const obraCriarSchema = z
  .object({ ...camposObra, tipo: z.enum(TIPOS_OBRA, { error: 'Selecione o tipo da obra.' }) })
  .refine(datasCoerentes, erroDatas);

/** Edição de obra. Exige a versão lida, para detectar edição concorrente. */
export const obraAtualizarSchema = z
  .object({ ...camposObra, versao: z.number({ error: 'Versão ausente.' }).int().positive() })
  .refine(datasCoerentes, erroDatas);

export const empresaCriarSchema = z.object({
  nome: z
    .string({ error: 'Informe o nome da empresa.' })
    .trim()
    .min(2, 'Informe o nome da empresa.')
    .max(120, 'Use no máximo 120 caracteres.'),
});

export type ObraCriar = z.infer<typeof obraCriarSchema>;
export type ObraAtualizar = z.infer<typeof obraAtualizarSchema>;
export type EmpresaCriar = z.infer<typeof empresaCriarSchema>;

export interface Obra {
  id: string;
  empresaId: string;
  nome: string;
  codigo: string | null;
  tipo: TipoObra;
  status: StatusObra;
  clienteNome: string | null;
  endereco: string | null;
  cidade: string | null;
  uf: string | null;
  dataInicio: string | null;
  dataPrevisaoTermino: string | null;
  descricao: string | null;
  versao: number;
  criadoEm: string;
  atualizadoEm: string;
}

export interface EmpresaDoUsuario {
  id: string;
  nome: string;
  papel: PapelMembro;
}

export interface Me {
  usuario: { id: string; nome: string; email: string };
  empresas: EmpresaDoUsuario[];
}

export interface Painel {
  empresa: { id: string; nome: string };
  totalObras: number;
  porTipo: Record<TipoObra, number>;
  porStatus: Record<StatusObra, number>;
  membros: number;
  recentes: Obra[];
}

export interface ErroResposta {
  codigo: string;
  mensagem: string;
  campos?: { campo: string; mensagem: string }[];
}

// ---------------------------------------------------------------------------
// Orçamento por obra
// ---------------------------------------------------------------------------

export * from './dinheiro';
import { centavosValidos, quantidadeParaDecimilesimos, quantidadeValida } from './dinheiro';

export const STATUS_ORCAMENTO = ['RASCUNHO', 'APROVADO', 'SUBSTITUIDO'] as const;
export type StatusOrcamento = (typeof STATUS_ORCAMENTO)[number];

export const ROTULO_STATUS_ORCAMENTO: Record<StatusOrcamento, string> = {
  RASCUNHO: 'Rascunho',
  APROVADO: 'Vigente',
  SUBSTITUIDO: 'Substituída',
};

const textoObrigatorio = (maximo: number, mensagem: string) =>
  z.string({ error: mensagem }).trim().min(1, mensagem).max(maximo, `Use no máximo ${maximo} caracteres.`);

const versaoSchema = z.number({ error: 'Versão ausente.' }).int().positive();

export const orcamentoItemEntradaSchema = z.object({
  descricao: textoObrigatorio(200, 'Informe a descrição do item.'),
  unidade: textoObrigatorio(20, 'Informe a unidade.'),
  /** Decimal com ponto e até 4 casas, como texto: "1.5". */
  quantidade: z
    .string({ error: 'Informe a quantidade.' })
    .refine(quantidadeValida, 'Use uma quantidade com até quatro casas decimais.')
    .refine((valor) => !quantidadeValida(valor) || quantidadeParaDecimilesimos(valor) > 0n, 'A quantidade deve ser maior que zero.'),
  /** Centavos inteiros, como texto: "10001" = R$ 100,01. */
  precoUnitarioCentavos: z.string({ error: 'Informe o preço unitário.' }).refine(centavosValidos, 'Preço unitário inválido.'),
});

export const orcamentoEtapaEntradaSchema = z.object({
  nome: textoObrigatorio(120, 'Informe o nome da etapa.'),
  itens: z.array(orcamentoItemEntradaSchema).max(500, 'Use no máximo 500 itens por etapa.'),
});

/** Salvamento do rascunho: substitui etapas e itens. A ordem é a posição na lista. */
export const orcamentoSalvarSchema = z.object({
  versao: versaoSchema,
  etapas: z.array(orcamentoEtapaEntradaSchema).max(100, 'Use no máximo 100 etapas.'),
});

export const orcamentoAprovarSchema = z.object({ versao: versaoSchema });

export const orcamentoCriarSchema = z
  .object({ baseadoEmId: z.uuid('Revisão de origem inválida.').nullish() })
  .default({});

export type OrcamentoSalvar = z.infer<typeof orcamentoSalvarSchema>;
export type OrcamentoItemEntrada = z.infer<typeof orcamentoItemEntradaSchema>;

export interface OrcamentoItem {
  id: string;
  ordem: number;
  descricao: string;
  unidade: string;
  quantidade: string;
  precoUnitarioCentavos: string;
  totalCentavos: string;
}

export interface OrcamentoEtapa {
  id: string;
  ordem: number;
  nome: string;
  subtotalCentavos: string;
  itens: OrcamentoItem[];
}

export interface OrcamentoResumo {
  id: string;
  obraId: string;
  revisao: number;
  status: StatusOrcamento;
  /** Verdadeiro somente para a revisão aprovada em vigor. */
  vigente: boolean;
  totalCentavos: string;
  baseadoEmRevisao: number | null;
  versao: number;
  criadoEm: string;
  atualizadoEm: string;
  aprovadoPorNome: string | null;
  aprovadoEm: string | null;
  substituidoEm: string | null;
}

export interface OrcamentoDetalhe extends OrcamentoResumo {
  etapas: OrcamentoEtapa[];
}

export interface OrcamentosDaObra {
  obra: { id: string; nome: string };
  /** Papel do usuário na empresa: define se a interface oferece edição. */
  papel: PapelMembro;
  revisoes: OrcamentoResumo[];
}

export * from './compras';
export * from './pedidos';
export * from './financeiro';
export * from './contratos';
export * from './vendas';
export * from './acessos';
