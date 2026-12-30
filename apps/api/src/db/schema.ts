import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  foreignKey,
  integer,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const criadoEm = () => timestamp('criado_em', { withTimezone: true }).notNull().defaultNow();

// ---------------------------------------------------------------------------
// Identidade e sessões (Better Auth). Não são tabelas de negócio: não carregam
// dados de empresa e são acessadas somente pela biblioteca de autenticação.
// ---------------------------------------------------------------------------

export const authUser = pgTable('auth_user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authSession = pgTable('auth_session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => authUser.id, { onDelete: 'cascade' }),
});

export const authAccount = pgTable('auth_account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => authUser.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authVerification = pgTable('auth_verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Tabelas de negócio. Todas têm RLS (ver migração 0001_seguranca_rls.sql).
// ---------------------------------------------------------------------------

export const papelMembro = pgEnum('papel_membro', ['ADMIN', 'MEMBRO']);
export const tipoObra = pgEnum('tipo_obra', ['EXECUCAO_CLIENTE', 'EMPREENDIMENTO']);
export const statusObra = pgEnum('status_obra', [
  'PLANEJAMENTO',
  'EM_ANDAMENTO',
  'PAUSADA',
  'CONCLUIDA',
  'CANCELADA',
]);

export const empresa = pgTable('empresa', {
  id: uuid('id').primaryKey().defaultRandom(),
  nome: text('nome').notNull(),
  criadoPor: text('criado_por')
    .notNull()
    .references(() => authUser.id),
  criadoEm: criadoEm(),
});

export const membro = pgTable(
  'membro',
  {
    empresaId: uuid('empresa_id')
      .notNull()
      .references(() => empresa.id),
    usuarioId: text('usuario_id')
      .notNull()
      .references(() => authUser.id),
    papel: papelMembro('papel').notNull(),
    criadoEm: criadoEm(),
  },
  (t) => [primaryKey({ columns: [t.empresaId, t.usuarioId] })],
);

export const obra = pgTable(
  'obra',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id')
      .notNull()
      .references(() => empresa.id),
    nome: text('nome').notNull(),
    codigo: text('codigo'),
    tipo: tipoObra('tipo').notNull(),
    status: statusObra('status').notNull().default('PLANEJAMENTO'),
    clienteNome: text('cliente_nome'),
    endereco: text('endereco'),
    cidade: text('cidade'),
    uf: text('uf'),
    dataInicio: date('data_inicio', { mode: 'string' }),
    dataPrevisaoTermino: date('data_previsao_termino', { mode: 'string' }),
    descricao: text('descricao'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Permite, nas próximas tabelas, chaves estrangeiras compostas (empresa_id, obra_id).
    unique('obra_empresa_id_id_unico').on(t.empresaId, t.id),
    unique('obra_empresa_codigo_unico').on(t.empresaId, t.codigo),
  ],
);

// ---------------------------------------------------------------------------
// Orçamento por obra. Cada linha de `orcamento` é uma revisão.
//   RASCUNHO     em edição (no máximo um por obra);
//   APROVADO     revisão vigente (no máximo uma por obra);
//   SUBSTITUIDO  revisão que já foi vigente e deu lugar a outra.
// Dinheiro sempre em centavos inteiros (bigint); quantidade com 4 casas (numeric).
// ---------------------------------------------------------------------------

export const statusOrcamento = pgEnum('status_orcamento', ['RASCUNHO', 'APROVADO', 'SUBSTITUIDO']);

export const orcamento = pgTable(
  'orcamento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    revisao: integer('revisao').notNull(),
    status: statusOrcamento('status').notNull().default('RASCUNHO'),
    baseadoEmId: uuid('baseado_em_id'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    aprovadoPor: text('aprovado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    aprovadoEm: timestamp('aprovado_em', { withTimezone: true }),
    substituidoEm: timestamp('substituido_em', { withTimezone: true }),
  },
  (t) => [
    // O orçamento só pode apontar para uma obra da mesma empresa.
    foreignKey({
      name: 'orcamento_obra_fk',
      columns: [t.empresaId, t.obraId],
      foreignColumns: [obra.empresaId, obra.id],
    }),
    foreignKey({
      name: 'orcamento_baseado_em_fk',
      columns: [t.empresaId, t.baseadoEmId],
      foreignColumns: [t.empresaId, t.id],
    }),
    unique('orcamento_empresa_id_id_unico').on(t.empresaId, t.id),
    unique('orcamento_obra_revisao_unico').on(t.obraId, t.revisao),
    // Alvo da chave composta de solicitacao_compra: orçamento da mesma obra e empresa.
    unique('orcamento_vinculo_obra_unico').on(t.empresaId, t.obraId, t.id),
    uniqueIndex('orcamento_uma_vigente_por_obra')
      .on(t.obraId)
      .where(sql`${t.status} = 'APROVADO'`),
    uniqueIndex('orcamento_um_rascunho_por_obra')
      .on(t.obraId)
      .where(sql`${t.status} = 'RASCUNHO'`),
  ],
);

export const orcamentoEtapa = pgTable(
  'orcamento_etapa',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    orcamentoId: uuid('orcamento_id').notNull(),
    ordem: integer('ordem').notNull(),
    nome: text('nome').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'orcamento_etapa_orcamento_fk',
      columns: [t.empresaId, t.orcamentoId],
      foreignColumns: [orcamento.empresaId, orcamento.id],
    }).onDelete('cascade'),
    unique('orcamento_etapa_vinculo_unico').on(t.empresaId, t.orcamentoId, t.id),
    unique('orcamento_etapa_ordem_unica').on(t.orcamentoId, t.ordem),
  ],
);

export const orcamentoItem = pgTable(
  'orcamento_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    orcamentoId: uuid('orcamento_id').notNull(),
    etapaId: uuid('etapa_id').notNull(),
    ordem: integer('ordem').notNull(),
    descricao: text('descricao').notNull(),
    unidade: text('unidade').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
    precoUnitarioCentavos: bigint('preco_unitario_centavos', { mode: 'bigint' }).notNull(),
    totalCentavos: bigint('total_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    // O item só pode apontar para uma etapa do mesmo orçamento e da mesma empresa.
    foreignKey({
      name: 'orcamento_item_etapa_fk',
      columns: [t.empresaId, t.orcamentoId, t.etapaId],
      foreignColumns: [orcamentoEtapa.empresaId, orcamentoEtapa.orcamentoId, orcamentoEtapa.id],
    }).onDelete('cascade'),
    unique('orcamento_item_ordem_unica').on(t.etapaId, t.ordem),
    // Alvo da chave composta de solicitacao_item: item do orçamento referenciado.
    unique('orcamento_item_vinculo_unico').on(t.empresaId, t.orcamentoId, t.id),
  ],
);

// ---------------------------------------------------------------------------
// Parceiros. Nesta entrega só o papel de fornecedor é usado; clientes e compradores
// entrarão como novos papéis (colunas eh_*) na mesma tabela.
// ---------------------------------------------------------------------------

export const parceiro = pgTable(
  'parceiro',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id')
      .notNull()
      .references(() => empresa.id),
    nome: text('nome').notNull(),
    contatoNome: text('contato_nome'),
    telefone: text('telefone'),
    email: text('email'),
    observacoes: text('observacoes'),
    ehFornecedor: boolean('eh_fornecedor').notNull().default(true),
    // Um mesmo parceiro pode ser fornecedor e cliente.
    ehCliente: boolean('eh_cliente').notNull().default(false),
    ativo: boolean('ativo').notNull().default(true),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('parceiro_empresa_id_id_unico').on(t.empresaId, t.id)],
);

// ---------------------------------------------------------------------------
// Compras: solicitação -> cotações -> seleção. Pedido, recebimento e contas a pagar
// ficam para a próxima entrega.
// ---------------------------------------------------------------------------

export const statusSolicitacao = pgEnum('status_solicitacao', ['ABERTA', 'COTACAO_SELECIONADA', 'CANCELADA']);
export const statusCotacao = pgEnum('status_cotacao', ['ABERTA', 'SELECIONADA', 'NAO_SELECIONADA']);

export const solicitacaoCompra = pgTable(
  'solicitacao_compra',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    /** Revisão aprovada do orçamento que serviu de base. Nunca muda depois de criada. */
    orcamentoId: uuid('orcamento_id').notNull(),
    numero: integer('numero').notNull(),
    titulo: text('titulo').notNull(),
    dataNecessidade: date('data_necessidade', { mode: 'string' }),
    observacoes: text('observacoes'),
    status: statusSolicitacao('status').notNull().default('ABERTA'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    // Empresa, obra e orçamento precisam ser coerentes entre si.
    foreignKey({
      name: 'solicitacao_orcamento_fk',
      columns: [t.empresaId, t.obraId, t.orcamentoId],
      foreignColumns: [orcamento.empresaId, orcamento.obraId, orcamento.id],
    }),
    unique('solicitacao_empresa_id_id_unico').on(t.empresaId, t.id),
    unique('solicitacao_vinculo_orcamento_unico').on(t.empresaId, t.id, t.orcamentoId),
    unique('solicitacao_numero_unico').on(t.empresaId, t.numero),
    // Alvo da chave composta de pedido_compra: solicitação, obra e orçamento coerentes.
    unique('solicitacao_vinculo_pedido_unico').on(t.empresaId, t.id, t.obraId, t.orcamentoId),
  ],
);

export const solicitacaoItem = pgTable(
  'solicitacao_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    solicitacaoId: uuid('solicitacao_id').notNull(),
    orcamentoId: uuid('orcamento_id').notNull(),
    orcamentoItemId: uuid('orcamento_item_id').notNull(),
    ordem: integer('ordem').notNull(),
    // Cópia dos dados do orçamento no momento da solicitação.
    etapaNome: text('etapa_nome').notNull(),
    descricao: text('descricao').notNull(),
    unidade: text('unidade').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
    precoReferenciaCentavos: bigint('preco_referencia_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    // O item pertence a uma solicitação do mesmo orçamento...
    foreignKey({
      name: 'solicitacao_item_solicitacao_fk',
      columns: [t.empresaId, t.solicitacaoId, t.orcamentoId],
      foreignColumns: [solicitacaoCompra.empresaId, solicitacaoCompra.id, solicitacaoCompra.orcamentoId],
    }).onDelete('cascade'),
    // ...e aponta para um item desse mesmo orçamento.
    foreignKey({
      name: 'solicitacao_item_orcamento_item_fk',
      columns: [t.empresaId, t.orcamentoId, t.orcamentoItemId],
      foreignColumns: [orcamentoItem.empresaId, orcamentoItem.orcamentoId, orcamentoItem.id],
    }),
    unique('solicitacao_item_vinculo_unico').on(t.empresaId, t.solicitacaoId, t.id),
    unique('solicitacao_item_sem_repeticao').on(t.solicitacaoId, t.orcamentoItemId),
  ],
);

export const cotacao = pgTable(
  'cotacao',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    solicitacaoId: uuid('solicitacao_id').notNull(),
    fornecedorId: uuid('fornecedor_id').notNull(),
    status: statusCotacao('status').notNull().default('ABERTA'),
    prazoEntregaDias: integer('prazo_entrega_dias'),
    condicoesPagamento: text('condicoes_pagamento'),
    freteCentavos: bigint('frete_centavos', { mode: 'bigint' }).notNull().default(sql`0`),
    descontoCentavos: bigint('desconto_centavos', { mode: 'bigint' }).notNull().default(sql`0`),
    observacoes: text('observacoes'),
    versao: integer('versao').notNull().default(1),
    // Preenchidos somente na seleção; registram a escolha e os valores escolhidos.
    justificativaSelecao: text('justificativa_selecao'),
    totalMateriaisSelecionadoCentavos: bigint('total_materiais_selecionado_centavos', { mode: 'bigint' }),
    totalFinalSelecionadoCentavos: bigint('total_final_selecionado_centavos', { mode: 'bigint' }),
    selecionadoPor: text('selecionado_por').references(() => authUser.id),
    selecionadoEm: timestamp('selecionado_em', { withTimezone: true }),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'cotacao_solicitacao_fk',
      columns: [t.empresaId, t.solicitacaoId],
      foreignColumns: [solicitacaoCompra.empresaId, solicitacaoCompra.id],
    }),
    foreignKey({
      name: 'cotacao_fornecedor_fk',
      columns: [t.empresaId, t.fornecedorId],
      foreignColumns: [parceiro.empresaId, parceiro.id],
    }),
    unique('cotacao_vinculo_unico').on(t.empresaId, t.solicitacaoId, t.id),
    unique('cotacao_uma_por_fornecedor').on(t.solicitacaoId, t.fornecedorId),
    // Alvo da chave composta de pedido_compra: cotação, solicitação e fornecedor coerentes.
    unique('cotacao_vinculo_pedido_unico').on(t.empresaId, t.solicitacaoId, t.id, t.fornecedorId),
    uniqueIndex('cotacao_uma_selecionada_por_solicitacao')
      .on(t.solicitacaoId)
      .where(sql`${t.status} = 'SELECIONADA'`),
  ],
);

export const cotacaoItem = pgTable(
  'cotacao_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    solicitacaoId: uuid('solicitacao_id').notNull(),
    cotacaoId: uuid('cotacao_id').notNull(),
    solicitacaoItemId: uuid('solicitacao_item_id').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
    precoUnitarioCentavos: bigint('preco_unitario_centavos', { mode: 'bigint' }).notNull(),
    totalCentavos: bigint('total_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    // Cotação e item solicitado precisam ser da mesma solicitação.
    foreignKey({
      name: 'cotacao_item_cotacao_fk',
      columns: [t.empresaId, t.solicitacaoId, t.cotacaoId],
      foreignColumns: [cotacao.empresaId, cotacao.solicitacaoId, cotacao.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'cotacao_item_solicitacao_item_fk',
      columns: [t.empresaId, t.solicitacaoId, t.solicitacaoItemId],
      foreignColumns: [solicitacaoItem.empresaId, solicitacaoItem.solicitacaoId, solicitacaoItem.id],
    }),
    unique('cotacao_item_sem_repeticao').on(t.cotacaoId, t.solicitacaoItemId),
  ],
);

/** Histórico do processo de compra. Só recebe inclusões. */
export const solicitacaoEvento = pgTable(
  'solicitacao_evento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    solicitacaoId: uuid('solicitacao_id').notNull(),
    tipo: text('tipo').notNull(),
    descricao: text('descricao').notNull(),
    usuarioId: text('usuario_id')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
  },
  (t) => [
    foreignKey({
      name: 'solicitacao_evento_solicitacao_fk',
      columns: [t.empresaId, t.solicitacaoId],
      foreignColumns: [solicitacaoCompra.empresaId, solicitacaoCompra.id],
    }),
  ],
);

// ---------------------------------------------------------------------------
// Pedidos de compra e recebimentos.
//
// O pedido é o compromisso de compra: nasce de uma cotação selecionada e guarda uma cópia
// imutável dos valores comerciais. O recebimento registra a entrega física. Nenhuma tabela
// aqui representa conta a pagar, pagamento ou caixa: a integração financeira vai referenciar
// pedido_compra.id e recebimento.id, sem duplicar valores.
//
// A situação de recebimento não é gravada: é calculada dos registros (ver rotas/pedidos.ts).
// Só o cancelamento fica gravado no pedido.
// ---------------------------------------------------------------------------

export const pedidoCompra = pgTable(
  'pedido_compra',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    solicitacaoId: uuid('solicitacao_id').notNull(),
    orcamentoId: uuid('orcamento_id').notNull(),
    cotacaoId: uuid('cotacao_id').notNull(),
    fornecedorId: uuid('fornecedor_id').notNull(),
    numero: integer('numero').notNull(),
    // Cópia das condições comerciais da proposta escolhida. Imutável após a emissão.
    prazoEntregaDias: integer('prazo_entrega_dias'),
    condicoesPagamento: text('condicoes_pagamento'),
    observacoesCotacao: text('observacoes_cotacao'),
    freteCentavos: bigint('frete_centavos', { mode: 'bigint' }).notNull(),
    descontoCentavos: bigint('desconto_centavos', { mode: 'bigint' }).notNull(),
    totalMateriaisCentavos: bigint('total_materiais_centavos', { mode: 'bigint' }).notNull(),
    totalFinalCentavos: bigint('total_final_centavos', { mode: 'bigint' }).notNull(),
    versao: integer('versao').notNull().default(1),
    emitidoPor: text('emitido_por')
      .notNull()
      .references(() => authUser.id),
    emitidoEm: timestamp('emitido_em', { withTimezone: true }).notNull().defaultNow(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    // A solicitação é desta empresa, desta obra e deste orçamento...
    foreignKey({
      name: 'pedido_solicitacao_fk',
      columns: [t.empresaId, t.solicitacaoId, t.obraId, t.orcamentoId],
      foreignColumns: [solicitacaoCompra.empresaId, solicitacaoCompra.id, solicitacaoCompra.obraId, solicitacaoCompra.orcamentoId],
    }),
    // ...e a cotação é desta solicitação e deste fornecedor.
    foreignKey({
      name: 'pedido_cotacao_fk',
      columns: [t.empresaId, t.solicitacaoId, t.cotacaoId, t.fornecedorId],
      foreignColumns: [cotacao.empresaId, cotacao.solicitacaoId, cotacao.id, cotacao.fornecedorId],
    }),
    unique('pedido_empresa_id_id_unico').on(t.empresaId, t.id),
    unique('pedido_vinculo_solicitacao_unico').on(t.empresaId, t.id, t.solicitacaoId),
    unique('pedido_numero_unico').on(t.empresaId, t.numero),
    // Alvo da chave composta de documento_financeiro: pedido, obra e fornecedor coerentes.
    unique('pedido_vinculo_financeiro_unico').on(t.empresaId, t.id, t.obraId, t.fornecedorId),
    // Um pedido por cotação: reenvio ou clique duplicado não cria outro.
    unique('pedido_um_por_cotacao').on(t.cotacaoId),
  ],
);

export const pedidoItem = pgTable(
  'pedido_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    pedidoId: uuid('pedido_id').notNull(),
    solicitacaoId: uuid('solicitacao_id').notNull(),
    solicitacaoItemId: uuid('solicitacao_item_id').notNull(),
    ordem: integer('ordem').notNull(),
    descricao: text('descricao').notNull(),
    unidade: text('unidade').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
    precoUnitarioCentavos: bigint('preco_unitario_centavos', { mode: 'bigint' }).notNull(),
    totalCentavos: bigint('total_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'pedido_item_pedido_fk',
      columns: [t.empresaId, t.pedidoId, t.solicitacaoId],
      foreignColumns: [pedidoCompra.empresaId, pedidoCompra.id, pedidoCompra.solicitacaoId],
    }),
    foreignKey({
      name: 'pedido_item_solicitacao_item_fk',
      columns: [t.empresaId, t.solicitacaoId, t.solicitacaoItemId],
      foreignColumns: [solicitacaoItem.empresaId, solicitacaoItem.solicitacaoId, solicitacaoItem.id],
    }),
    unique('pedido_item_vinculo_unico').on(t.empresaId, t.pedidoId, t.id),
    unique('pedido_item_sem_repeticao').on(t.pedidoId, t.solicitacaoItemId),
  ],
);

export const recebimento = pgTable(
  'recebimento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    pedidoId: uuid('pedido_id').notNull(),
    numero: integer('numero').notNull(),
    dataRecebimento: date('data_recebimento', { mode: 'string' }).notNull(),
    documentoReferencia: text('documento_referencia'),
    observacoes: text('observacoes'),
    // Idempotência: a mesma chave não cria outro registro; com conteúdo diferente, é conflito.
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    conteudoHash: text('conteudo_hash').notNull(),
    registradoPor: text('registrado_por')
      .notNull()
      .references(() => authUser.id),
    registradoEm: timestamp('registrado_em', { withTimezone: true }).notNull().defaultNow(),
    // Estorno integral: o registro original permanece; só estes campos são preenchidos.
    estornadoPor: text('estornado_por').references(() => authUser.id),
    estornadoEm: timestamp('estornado_em', { withTimezone: true }),
    motivoEstorno: text('motivo_estorno'),
  },
  (t) => [
    foreignKey({
      name: 'recebimento_pedido_fk',
      columns: [t.empresaId, t.pedidoId],
      foreignColumns: [pedidoCompra.empresaId, pedidoCompra.id],
    }),
    unique('recebimento_vinculo_unico').on(t.empresaId, t.pedidoId, t.id),
    unique('recebimento_numero_unico').on(t.pedidoId, t.numero),
    unique('recebimento_chave_unica').on(t.pedidoId, t.chaveIdempotencia),
  ],
);

export const recebimentoItem = pgTable(
  'recebimento_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    pedidoId: uuid('pedido_id').notNull(),
    recebimentoId: uuid('recebimento_id').notNull(),
    pedidoItemId: uuid('pedido_item_id').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
  },
  (t) => [
    // Recebimento e item precisam ser do mesmo pedido.
    foreignKey({
      name: 'recebimento_item_recebimento_fk',
      columns: [t.empresaId, t.pedidoId, t.recebimentoId],
      foreignColumns: [recebimento.empresaId, recebimento.pedidoId, recebimento.id],
    }),
    foreignKey({
      name: 'recebimento_item_pedido_item_fk',
      columns: [t.empresaId, t.pedidoId, t.pedidoItemId],
      foreignColumns: [pedidoItem.empresaId, pedidoItem.pedidoId, pedidoItem.id],
    }),
    unique('recebimento_item_sem_repeticao').on(t.recebimentoId, t.pedidoItemId),
  ],
);

/** Histórico do pedido. Só recebe inclusões. */
export const pedidoEvento = pgTable(
  'pedido_evento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    pedidoId: uuid('pedido_id').notNull(),
    tipo: text('tipo').notNull(),
    descricao: text('descricao').notNull(),
    usuarioId: text('usuario_id')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
  },
  (t) => [
    foreignKey({
      name: 'pedido_evento_pedido_fk',
      columns: [t.empresaId, t.pedidoId],
      foreignColumns: [pedidoCompra.empresaId, pedidoCompra.id],
    }),
  ],
);

// ---------------------------------------------------------------------------
// Financeiro: contas, documentos a pagar e a receber, parcelas e baixas.
//
// Quatro medidas diferentes, que nunca são somadas entre si:
//   orçamento (orcamento_item), compra contratada (pedido_compra),
//   despesa documentada (documento_financeiro PAGAR) e pagamento (baixa).
//
// A baixa é o movimento da conta: uma linha de baixa movimenta a conta exatamente uma vez.
// Situações e saldos não são gravados; saem das parcelas e das baixas válidas.
// ---------------------------------------------------------------------------

export const tipoConta = pgEnum('tipo_conta', ['BANCO', 'CAIXA']);
export const naturezaDocumento = pgEnum('natureza_documento', ['PAGAR', 'RECEBER']);

export const contaFinanceira = pgTable(
  'conta_financeira',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id')
      .notNull()
      .references(() => empresa.id),
    nome: text('nome').notNull(),
    tipo: tipoConta('tipo').notNull(),
    // Ponto de partida do saldo. Não é receita: não entra em nenhum fluxo.
    saldoInicialCentavos: bigint('saldo_inicial_centavos', { mode: 'bigint' }).notNull(),
    dataAbertura: date('data_abertura', { mode: 'string' }).notNull(),
    ativo: boolean('ativo').notNull().default(true),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('conta_empresa_id_id_unico').on(t.empresaId, t.id)],
);

export const documentoFinanceiro = pgTable(
  'documento_financeiro',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    natureza: naturezaDocumento('natureza').notNull(),
    parceiroId: uuid('parceiro_id').notNull(),
    /** Nulo = documento da empresa, sem obra. */
    obraId: uuid('obra_id'),
    /** Preenchido quando a cobrança nasce de um pedido de compra. */
    pedidoId: uuid('pedido_id'),
    /** Preenchido quando o documento a receber nasce de uma medição aprovada. */
    medicaoId: uuid('medicao_id'),
    /** Preenchido quando o documento a receber nasce de uma venda de unidade confirmada. */
    vendaId: uuid('venda_id'),
    numero: integer('numero').notNull(),
    descricao: text('descricao').notNull(),
    dataEmissao: date('data_emissao', { mode: 'string' }).notNull(),
    /** Primeiro dia do mês de competência. */
    competencia: date('competencia', { mode: 'string' }).notNull(),
    valorPrincipalCentavos: bigint('valor_principal_centavos', { mode: 'bigint' }).notNull(),
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    conteudoHash: text('conteudo_hash').notNull(),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    foreignKey({
      name: 'documento_parceiro_fk',
      columns: [t.empresaId, t.parceiroId],
      foreignColumns: [parceiro.empresaId, parceiro.id],
    }),
    foreignKey({
      name: 'documento_obra_fk',
      columns: [t.empresaId, t.obraId],
      foreignColumns: [obra.empresaId, obra.id],
    }),
    // Quando vem de pedido: mesma empresa, mesma obra e mesmo fornecedor do pedido.
    foreignKey({
      name: 'documento_pedido_fk',
      columns: [t.empresaId, t.pedidoId, t.obraId, t.parceiroId],
      foreignColumns: [pedidoCompra.empresaId, pedidoCompra.id, pedidoCompra.obraId, pedidoCompra.fornecedorId],
    }),
    unique('documento_empresa_id_id_unico').on(t.empresaId, t.id),
    unique('documento_numero_unico').on(t.empresaId, t.numero),
    unique('documento_chave_unica').on(t.empresaId, t.chaveIdempotencia),
  ],
);

export const parcela = pgTable(
  'parcela',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    documentoId: uuid('documento_id').notNull(),
    numero: integer('numero').notNull(),
    vencimento: date('vencimento', { mode: 'string' }).notNull(),
    valorCentavos: bigint('valor_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'parcela_documento_fk',
      columns: [t.empresaId, t.documentoId],
      foreignColumns: [documentoFinanceiro.empresaId, documentoFinanceiro.id],
    }),
    unique('parcela_vinculo_unico').on(t.empresaId, t.documentoId, t.id),
    unique('parcela_numero_unico').on(t.documentoId, t.numero),
  ],
);

export const baixa = pgTable(
  'baixa',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    documentoId: uuid('documento_id').notNull(),
    parcelaId: uuid('parcela_id').notNull(),
    contaId: uuid('conta_id').notNull(),
    dataBaixa: date('data_baixa', { mode: 'string' }).notNull(),
    valorCentavos: bigint('valor_centavos', { mode: 'bigint' }).notNull(),
    observacao: text('observacao'),
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    conteudoHash: text('conteudo_hash').notNull(),
    registradoPor: text('registrado_por')
      .notNull()
      .references(() => authUser.id),
    registradoEm: timestamp('registrado_em', { withTimezone: true }).notNull().defaultNow(),
    // Estorno integral: o registro original permanece; só estes campos são preenchidos.
    estornadoPor: text('estornado_por').references(() => authUser.id),
    estornadoEm: timestamp('estornado_em', { withTimezone: true }),
    motivoEstorno: text('motivo_estorno'),
  },
  (t) => [
    // A parcela é do documento, e a conta é da mesma empresa.
    foreignKey({
      name: 'baixa_parcela_fk',
      columns: [t.empresaId, t.documentoId, t.parcelaId],
      foreignColumns: [parcela.empresaId, parcela.documentoId, parcela.id],
    }),
    foreignKey({
      name: 'baixa_conta_fk',
      columns: [t.empresaId, t.contaId],
      foreignColumns: [contaFinanceira.empresaId, contaFinanceira.id],
    }),
    unique('baixa_chave_unica').on(t.empresaId, t.chaveIdempotencia),
  ],
);

/** Histórico dos documentos financeiros. Só recebe inclusões. */
export const financeiroEvento = pgTable(
  'financeiro_evento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    documentoId: uuid('documento_id').notNull(),
    tipo: text('tipo').notNull(),
    descricao: text('descricao').notNull(),
    usuarioId: text('usuario_id')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
  },
  (t) => [
    foreignKey({
      name: 'financeiro_evento_documento_fk',
      columns: [t.empresaId, t.documentoId],
      foreignColumns: [documentoFinanceiro.empresaId, documentoFinanceiro.id],
    }),
  ],
);

// ---------------------------------------------------------------------------
// Contratos de execução para clientes, aditivos e medições.
//
// O contrato guarda o PREÇO DE VENDA combinado com o cliente. Ele não nasce do orçamento de
// custos: são referências distintas e nenhum valor é copiado de uma para a outra.
//
// Quantidade vigente de um item = quantidade base (se o item é da base ou de um aditivo já
// aprovado) + soma das alterações de aditivos aprovados. A base nunca é reescrita.
// Situação de avanço e saldos não são gravados; saem das medições aprovadas e não estornadas.
// ---------------------------------------------------------------------------

export const statusContrato = pgEnum('status_contrato', ['RASCUNHO', 'ATIVO', 'ENCERRADO', 'CANCELADO']);
export const statusAditivo = pgEnum('status_aditivo', ['RASCUNHO', 'APROVADO', 'CANCELADO']);
export const statusMedicao = pgEnum('status_medicao', ['RASCUNHO', 'APROVADA', 'ESTORNADA', 'CANCELADA']);

export const contrato = pgTable(
  'contrato',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    clienteId: uuid('cliente_id').notNull(),
    numero: text('numero').notNull(),
    objeto: text('objeto').notNull(),
    dataAssinatura: date('data_assinatura', { mode: 'string' }),
    dataInicio: date('data_inicio', { mode: 'string' }),
    dataTermino: date('data_termino', { mode: 'string' }),
    status: statusContrato('status').notNull().default('RASCUNHO'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    aprovadoPor: text('aprovado_por').references(() => authUser.id),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    encerradoPor: text('encerrado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    aprovadoEm: timestamp('aprovado_em', { withTimezone: true }),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    encerradoEm: timestamp('encerrado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    foreignKey({ name: 'contrato_obra_fk', columns: [t.empresaId, t.obraId], foreignColumns: [obra.empresaId, obra.id] }),
    foreignKey({ name: 'contrato_cliente_fk', columns: [t.empresaId, t.clienteId], foreignColumns: [parceiro.empresaId, parceiro.id] }),
    unique('contrato_empresa_id_id_unico').on(t.empresaId, t.id),
    // Alvo da chave composta de medicao: contrato, obra e cliente coerentes.
    unique('contrato_vinculo_medicao_unico').on(t.empresaId, t.id, t.obraId, t.clienteId),
    unique('contrato_numero_unico').on(t.empresaId, t.numero),
    // MVP: no máximo um contrato em aberto (rascunho ou ativo) por obra.
    uniqueIndex('contrato_um_aberto_por_obra')
      .on(t.obraId)
      .where(sql`${t.status} in ('RASCUNHO', 'ATIVO')`),
  ],
);

export const aditivo = pgTable(
  'aditivo',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    contratoId: uuid('contrato_id').notNull(),
    numero: integer('numero').notNull(),
    motivo: text('motivo').notNull(),
    status: statusAditivo('status').notNull().default('RASCUNHO'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    aprovadoPor: text('aprovado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    aprovadoEm: timestamp('aprovado_em', { withTimezone: true }),
    /** Efeito no valor do contrato, gravado na aprovação. Nunca é recalculado depois. */
    deltaValorCentavos: bigint('delta_valor_centavos', { mode: 'bigint' }),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    foreignKey({ name: 'aditivo_contrato_fk', columns: [t.empresaId, t.contratoId], foreignColumns: [contrato.empresaId, contrato.id] }),
    unique('aditivo_vinculo_unico').on(t.empresaId, t.contratoId, t.id),
    unique('aditivo_numero_unico').on(t.contratoId, t.numero),
    uniqueIndex('aditivo_um_rascunho_por_contrato')
      .on(t.contratoId)
      .where(sql`${t.status} = 'RASCUNHO'`),
  ],
);

export const contratoItem = pgTable(
  'contrato_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    contratoId: uuid('contrato_id').notNull(),
    /** Nulo = item da base do contrato. Preenchido = item acrescentado por esse aditivo. */
    aditivoId: uuid('aditivo_id'),
    ordem: integer('ordem').notNull(),
    descricao: text('descricao').notNull(),
    unidade: text('unidade').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
    /** Preço unitário de venda. Não muda depois que o item é aprovado. */
    precoUnitarioCentavos: bigint('preco_unitario_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    foreignKey({ name: 'contrato_item_contrato_fk', columns: [t.empresaId, t.contratoId], foreignColumns: [contrato.empresaId, contrato.id] }),
    foreignKey({
      name: 'contrato_item_aditivo_fk',
      columns: [t.empresaId, t.contratoId, t.aditivoId],
      foreignColumns: [aditivo.empresaId, aditivo.contratoId, aditivo.id],
    }),
    unique('contrato_item_vinculo_unico').on(t.empresaId, t.contratoId, t.id),
  ],
);

export const aditivoAlteracao = pgTable(
  'aditivo_alteracao',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    contratoId: uuid('contrato_id').notNull(),
    aditivoId: uuid('aditivo_id').notNull(),
    contratoItemId: uuid('contrato_item_id').notNull(),
    /** Aumento (positivo) ou redução (negativo) da quantidade contratada. */
    deltaQuantidade: numeric('delta_quantidade', { precision: 14, scale: 4 }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'aditivo_alteracao_aditivo_fk',
      columns: [t.empresaId, t.contratoId, t.aditivoId],
      foreignColumns: [aditivo.empresaId, aditivo.contratoId, aditivo.id],
    }),
    foreignKey({
      name: 'aditivo_alteracao_item_fk',
      columns: [t.empresaId, t.contratoId, t.contratoItemId],
      foreignColumns: [contratoItem.empresaId, contratoItem.contratoId, contratoItem.id],
    }),
    unique('aditivo_alteracao_sem_repeticao').on(t.aditivoId, t.contratoItemId),
  ],
);

export const medicao = pgTable(
  'medicao',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    contratoId: uuid('contrato_id').notNull(),
    // Cópia de obra e cliente do contrato: origem da cobrança, conferida por chave composta.
    obraId: uuid('obra_id').notNull(),
    clienteId: uuid('cliente_id').notNull(),
    numero: integer('numero').notNull(),
    periodoInicio: date('periodo_inicio', { mode: 'string' }).notNull(),
    periodoFim: date('periodo_fim', { mode: 'string' }).notNull(),
    observacoes: text('observacoes'),
    status: statusMedicao('status').notNull().default('RASCUNHO'),
    versao: integer('versao').notNull().default(1),
    /** Valor desta medição, calculado de forma acumulada na aprovação. Nulo em rascunho. */
    valorCentavos: bigint('valor_centavos', { mode: 'bigint' }),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    aprovadoPor: text('aprovado_por').references(() => authUser.id),
    estornadoPor: text('estornado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    aprovadoEm: timestamp('aprovado_em', { withTimezone: true }),
    estornadoEm: timestamp('estornado_em', { withTimezone: true }),
    motivoEstorno: text('motivo_estorno'),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    foreignKey({
      name: 'medicao_contrato_fk',
      columns: [t.empresaId, t.contratoId, t.obraId, t.clienteId],
      foreignColumns: [contrato.empresaId, contrato.id, contrato.obraId, contrato.clienteId],
    }),
    unique('medicao_vinculo_unico').on(t.empresaId, t.contratoId, t.id),
    // Alvo da chave composta de documento_financeiro: medição, obra e cliente coerentes.
    unique('medicao_vinculo_financeiro_unico').on(t.empresaId, t.id, t.obraId, t.clienteId),
    unique('medicao_numero_unico').on(t.contratoId, t.numero),
  ],
);

export const medicaoItem = pgTable(
  'medicao_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    contratoId: uuid('contrato_id').notNull(),
    medicaoId: uuid('medicao_id').notNull(),
    contratoItemId: uuid('contrato_item_id').notNull(),
    quantidade: numeric('quantidade', { precision: 14, scale: 4 }).notNull(),
    /** Valor do item nesta medição, gravado na aprovação (diferença do acumulado). */
    valorCentavos: bigint('valor_centavos', { mode: 'bigint' }),
  },
  (t) => [
    foreignKey({
      name: 'medicao_item_medicao_fk',
      columns: [t.empresaId, t.contratoId, t.medicaoId],
      foreignColumns: [medicao.empresaId, medicao.contratoId, medicao.id],
    }),
    foreignKey({
      name: 'medicao_item_contrato_item_fk',
      columns: [t.empresaId, t.contratoId, t.contratoItemId],
      foreignColumns: [contratoItem.empresaId, contratoItem.contratoId, contratoItem.id],
    }),
    unique('medicao_item_sem_repeticao').on(t.medicaoId, t.contratoItemId),
  ],
);

/** Histórico do contrato, de seus aditivos e medições. Só recebe inclusões. */
export const contratoEvento = pgTable(
  'contrato_evento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    contratoId: uuid('contrato_id').notNull(),
    tipo: text('tipo').notNull(),
    descricao: text('descricao').notNull(),
    usuarioId: text('usuario_id')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
  },
  (t) => [foreignKey({ name: 'contrato_evento_contrato_fk', columns: [t.empresaId, t.contratoId], foreignColumns: [contrato.empresaId, contrato.id] })],
);

// ---------------------------------------------------------------------------
// Unidades de empreendimento, reservas e vendas
// ---------------------------------------------------------------------------

export const tipoUnidade = pgEnum('tipo_unidade', ['APARTAMENTO', 'CASA', 'LOTE', 'SALA_COMERCIAL', 'LOJA', 'GARAGEM', 'OUTRO']);
export const statusVenda = pgEnum('status_venda', ['RASCUNHO', 'CONFIRMADA', 'CANCELADA']);
export const tipoParcelaVenda = pgEnum('tipo_parcela_venda', ['ENTRADA', 'PARCELA']);

/**
 * Unidade de um empreendimento. A disponibilidade não é gravada: vem das reservas válidas e
 * da venda confirmada. Assim não existe unidade "vendida" sem venda.
 */
export const unidade = pgTable(
  'unidade',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    identificacao: text('identificacao').notNull(),
    tipo: tipoUnidade('tipo').notNull(),
    bloco: text('bloco'),
    areaM2: numeric('area_m2', { precision: 12, scale: 2 }),
    precoTabelaCentavos: bigint('preco_tabela_centavos', { mode: 'bigint' }).notNull(),
    ativo: boolean('ativo').notNull().default(true),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'unidade_obra_fk', columns: [t.empresaId, t.obraId], foreignColumns: [obra.empresaId, obra.id] }),
    unique('unidade_vinculo_unico').on(t.empresaId, t.obraId, t.id),
    uniqueIndex('unidade_identificacao_unica').on(t.obraId, sql`lower(${t.identificacao})`),
  ],
);

export const venda = pgTable(
  'venda',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    unidadeId: uuid('unidade_id').notNull(),
    clienteId: uuid('cliente_id').notNull(),
    numero: integer('numero').notNull(),
    status: statusVenda('status').notNull().default('RASCUNHO'),
    /** Preço de tabela da unidade no momento da confirmação. Nulo em rascunho. */
    precoTabelaCentavos: bigint('preco_tabela_centavos', { mode: 'bigint' }),
    valorNegociadoCentavos: bigint('valor_negociado_centavos', { mode: 'bigint' }).notNull(),
    observacoes: text('observacoes'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    atualizadoPor: text('atualizado_por')
      .notNull()
      .references(() => authUser.id),
    confirmadoPor: text('confirmado_por').references(() => authUser.id),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    confirmadoEm: timestamp('confirmado_em', { withTimezone: true }),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
  },
  (t) => [
    foreignKey({ name: 'venda_unidade_fk', columns: [t.empresaId, t.obraId, t.unidadeId], foreignColumns: [unidade.empresaId, unidade.obraId, unidade.id] }),
    foreignKey({ name: 'venda_cliente_fk', columns: [t.empresaId, t.clienteId], foreignColumns: [parceiro.empresaId, parceiro.id] }),
    unique('venda_vinculo_unico').on(t.empresaId, t.id),
    // Alvo da chave composta de documento_financeiro: venda, obra e comprador coerentes.
    unique('venda_vinculo_financeiro_unico').on(t.empresaId, t.id, t.obraId, t.clienteId),
    unique('venda_vinculo_unidade_unico').on(t.empresaId, t.unidadeId, t.id),
    unique('venda_numero_unico').on(t.empresaId, t.numero),
    // Uma única venda confirmada por unidade, mesmo com confirmações simultâneas.
    uniqueIndex('venda_uma_confirmada_por_unidade')
      .on(t.unidadeId)
      .where(sql`${t.status} = 'CONFIRMADA'`),
  ],
);

/** Condições comerciais da venda: entrada e parcelas. Congeladas na confirmação. */
export const vendaParcela = pgTable(
  'venda_parcela',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    vendaId: uuid('venda_id').notNull(),
    numero: integer('numero').notNull(),
    tipo: tipoParcelaVenda('tipo').notNull(),
    vencimento: date('vencimento', { mode: 'string' }).notNull(),
    valorCentavos: bigint('valor_centavos', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    foreignKey({ name: 'venda_parcela_venda_fk', columns: [t.empresaId, t.vendaId], foreignColumns: [venda.empresaId, venda.id] }),
    unique('venda_parcela_numero_unico').on(t.vendaId, t.numero),
  ],
);

/**
 * Reserva de unidade. A situação é calculada: cancelada, convertida em venda, expirada
 * (validade vencida pelo relógio do servidor) ou válida. Nada depende de rotina externa.
 */
export const reserva = pgTable(
  'reserva',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    unidadeId: uuid('unidade_id').notNull(),
    clienteId: uuid('cliente_id').notNull(),
    validaAte: timestamp('valida_ate', { withTimezone: true }).notNull(),
    observacoes: text('observacoes'),
    versao: integer('versao').notNull().default(1),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    canceladoPor: text('cancelado_por').references(() => authUser.id),
    criadoEm: criadoEm(),
    atualizadoEm: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
    canceladoEm: timestamp('cancelado_em', { withTimezone: true }),
    motivoCancelamento: text('motivo_cancelamento'),
    /** Venda confirmada que consumiu esta reserva. */
    vendaId: uuid('venda_id'),
    convertidaEm: timestamp('convertida_em', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: 'reserva_unidade_fk', columns: [t.empresaId, t.obraId, t.unidadeId], foreignColumns: [unidade.empresaId, unidade.obraId, unidade.id] }),
    foreignKey({ name: 'reserva_cliente_fk', columns: [t.empresaId, t.clienteId], foreignColumns: [parceiro.empresaId, parceiro.id] }),
    foreignKey({ name: 'reserva_venda_fk', columns: [t.empresaId, t.unidadeId, t.vendaId], foreignColumns: [venda.empresaId, venda.unidadeId, venda.id] }),
    unique('reserva_vinculo_unico').on(t.empresaId, t.id),
  ],
);

/** Histórico da unidade, com as suas reservas e vendas. Só aceita inclusão. */
export const unidadeEvento = pgTable(
  'unidade_evento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id').notNull(),
    obraId: uuid('obra_id').notNull(),
    unidadeId: uuid('unidade_id').notNull(),
    reservaId: uuid('reserva_id'),
    vendaId: uuid('venda_id'),
    tipo: text('tipo').notNull(),
    descricao: text('descricao').notNull(),
    usuarioId: text('usuario_id')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
  },
  (t) => [
    foreignKey({ name: 'unidade_evento_unidade_fk', columns: [t.empresaId, t.obraId, t.unidadeId], foreignColumns: [unidade.empresaId, unidade.obraId, unidade.id] }),
    foreignKey({ name: 'unidade_evento_reserva_fk', columns: [t.empresaId, t.reservaId], foreignColumns: [reserva.empresaId, reserva.id] }),
    foreignKey({ name: 'unidade_evento_venda_fk', columns: [t.empresaId, t.vendaId], foreignColumns: [venda.empresaId, venda.id] }),
  ],
);

// ---------------------------------------------------------------------------
// Gestão de acessos: convites, histórico e tokens de uso único
// ---------------------------------------------------------------------------

/**
 * Convite para entrar em uma empresa. O token vai só no e-mail; aqui fica apenas o resumo
 * (SHA-256), de modo que quem lê o banco não consegue aceitar convites.
 */
export const convite = pgTable(
  'convite',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    empresaId: uuid('empresa_id')
      .notNull()
      .references(() => empresa.id),
    email: text('email').notNull(),
    papel: papelMembro('papel').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiraEm: timestamp('expira_em', { withTimezone: true }).notNull(),
    criadoPor: text('criado_por')
      .notNull()
      .references(() => authUser.id),
    criadoEm: criadoEm(),
    aceitoPor: text('aceito_por').references(() => authUser.id),
    aceitoEm: timestamp('aceito_em', { withTimezone: true }),
    revogadoPor: text('revogado_por').references(() => authUser.id),
    revogadoEm: timestamp('revogado_em', { withTimezone: true }),
  },
  (t) => [
    // Um convite em aberto por e-mail em cada empresa.
    uniqueIndex('convite_um_aberto_por_email')
      .on(t.empresaId, t.email)
      .where(sql`${t.aceitoEm} is null and ${t.revogadoEm} is null`),
  ],
);

/** Histórico de acessos da empresa: convites, papéis e remoções. Só aceita inclusão. */
export const acessoEvento = pgTable('acesso_evento', {
  id: uuid('id').primaryKey().defaultRandom(),
  empresaId: uuid('empresa_id')
    .notNull()
    .references(() => empresa.id),
  tipo: text('tipo').notNull(),
  descricao: text('descricao').notNull(),
  usuarioId: text('usuario_id')
    .notNull()
    .references(() => authUser.id),
  criadoEm: criadoEm(),
});

/**
 * Tokens de confirmação de e-mail já usados (só o resumo). O token da biblioteca de
 * autenticação é assinado e tem validade, mas não é de uso único por si só; este registro
 * garante que cada link funcione uma única vez.
 */
export const tokenUsado = pgTable('token_usado', {
  hash: text('hash').primaryKey(),
  tipo: text('tipo').notNull(),
  usadoEm: timestamp('usado_em', { withTimezone: true }).notNull().defaultNow(),
});
