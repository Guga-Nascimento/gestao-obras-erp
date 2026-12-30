import { createHash } from 'node:crypto';
import {
  decimilesimosParaQuantidade,
  formatarCentavos,
  normalizarQuantidade,
  pedidoCancelarSchema,
  quantidadeParaDecimilesimos,
  quantidadeParaTexto,
  recebimentoCriarSchema,
  recebimentoEstornarSchema,
  situacaoDoPedido,
  STATUS_PEDIDO,
  type PapelMembro,
  type PedidoDetalhe,
  type PedidoItem,
  type PedidoResumo,
  type PedidosDaEmpresa,
  type Recebimento,
  type RecebimentoCriar,
} from '@gestao-obras/contracts';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import {
  authUser,
  cotacao,
  cotacaoItem,
  obra,
  orcamento,
  parceiro,
  pedidoCompra,
  pedidoEvento,
  pedidoItem,
  recebimento,
  recebimentoItem,
  solicitacaoCompra,
  solicitacaoEvento,
  solicitacaoItem,
} from '../db/schema';
import { ErroApp } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';
import { financeiroDoPedido, pedidoTemDocumentoAtivo } from './financeiro';

const uuid = z.uuid();

const pedidoNaoEncontrado = () => new ErroApp(404, 'PEDIDO_NAO_ENCONTRADO', 'Pedido não encontrado.');
const cotacaoNaoEncontrada = () => new ErroApp(404, 'COTACAO_NAO_ENCONTRADA', 'Cotação não encontrada.');
const recebimentoNaoEncontrado = () => new ErroApp(404, 'RECEBIMENTO_NAO_ENCONTRADO', 'Recebimento não encontrado.');
const pedidoCancelado = () => new ErroApp(409, 'PEDIDO_CANCELADO', 'Este pedido está cancelado e não pode mais ser alterado.');
const conflitoVersao = () =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', 'O pedido foi alterado por outra pessoa. Recarregue e tente novamente.');
const dadosInvalidos = (mensagem: string) => new ErroApp(400, 'DADOS_INVALIDOS', mensagem);

function idDaRota(params: unknown, campo: string, naoEncontrado: () => ErroApp): string {
  const id = uuid.safeParse((params as Record<string, unknown>)[campo]);
  if (!id.success) throw naoEncontrado();
  return id.data;
}

const nomeDoUsuario = (coluna: unknown) => sql<string | null>`(select u.name from auth_user u where u.id = ${coluna})`;

async function registrarEvento(
  tx: Transacao,
  dados: { empresaId: string; pedidoId: string; tipo: string; descricao: string; usuarioId: string },
): Promise<void> {
  await tx.insert(pedidoEvento).values(dados);
}

/**
 * Trava a linha do pedido até o fim da transação. Receber, estornar e cancelar começam por
 * aqui: as três operações sobre o mesmo pedido nunca se intercalam, e o saldo é sempre
 * conferido sobre dados já confirmados.
 */
async function travarPedido(tx: Transacao, empresaId: string, pedidoId: string) {
  const [linha] = await tx
    .select()
    .from(pedidoCompra)
    .where(and(eq(pedidoCompra.id, pedidoId), eq(pedidoCompra.empresaId, empresaId)))
    .for('update');
  if (!linha) throw pedidoNaoEncontrado();
  return linha;
}

/** Quantidade recebida válida (não estornada) por item do pedido, em décimos de milésimo. */
async function recebidoPorItem(tx: Transacao, empresaId: string, pedidoId?: string): Promise<Map<string, bigint>> {
  const linhas = await tx
    .select({ pedidoItemId: recebimentoItem.pedidoItemId, quantidade: recebimentoItem.quantidade })
    .from(recebimentoItem)
    .innerJoin(recebimento, eq(recebimento.id, recebimentoItem.recebimentoId))
    .where(
      and(
        eq(recebimentoItem.empresaId, empresaId),
        isNull(recebimento.estornadoEm),
        pedidoId ? eq(recebimentoItem.pedidoId, pedidoId) : undefined,
      ),
    );
  const mapa = new Map<string, bigint>();
  for (const linha of linhas) {
    const atual = mapa.get(linha.pedidoItemId) ?? 0n;
    mapa.set(linha.pedidoItemId, atual + quantidadeParaDecimilesimos(normalizarQuantidade(linha.quantidade)));
  }
  return mapa;
}

async function carregarPedido(tx: Transacao, empresaId: string, pedidoId: string, papel: PapelMembro): Promise<PedidoDetalhe> {
  const [linha] = await tx
    .select({
      ped: pedidoCompra,
      obraNome: obra.nome,
      fornecedorNome: parceiro.nome,
      solicitacaoNumero: solicitacaoCompra.numero,
      orcamentoRevisao: orcamento.revisao,
      emitidoPorNome: nomeDoUsuario(pedidoCompra.emitidoPor),
      canceladoPorNome: nomeDoUsuario(pedidoCompra.canceladoPor),
    })
    .from(pedidoCompra)
    .innerJoin(obra, eq(obra.id, pedidoCompra.obraId))
    .innerJoin(parceiro, eq(parceiro.id, pedidoCompra.fornecedorId))
    .innerJoin(solicitacaoCompra, eq(solicitacaoCompra.id, pedidoCompra.solicitacaoId))
    .innerJoin(orcamento, eq(orcamento.id, pedidoCompra.orcamentoId))
    .where(and(eq(pedidoCompra.id, pedidoId), eq(pedidoCompra.empresaId, empresaId)));
  if (!linha) throw pedidoNaoEncontrado();
  const { ped } = linha;

  const itensBanco = await tx
    .select()
    .from(pedidoItem)
    .where(and(eq(pedidoItem.pedidoId, pedidoId), eq(pedidoItem.empresaId, empresaId)))
    .orderBy(asc(pedidoItem.ordem));
  const recebido = await recebidoPorItem(tx, empresaId, pedidoId);

  const quantidades: { pedida: bigint; recebida: bigint }[] = [];
  const itens: PedidoItem[] = itensBanco.map((item) => {
    const pedida = quantidadeParaDecimilesimos(normalizarQuantidade(item.quantidade));
    const recebida = recebido.get(item.id) ?? 0n;
    quantidades.push({ pedida, recebida });
    return {
      id: item.id,
      ordem: item.ordem,
      descricao: item.descricao,
      unidade: item.unidade,
      quantidade: decimilesimosParaQuantidade(pedida),
      precoUnitarioCentavos: item.precoUnitarioCentavos.toString(),
      totalCentavos: item.totalCentavos.toString(),
      quantidadeRecebida: decimilesimosParaQuantidade(recebida),
      saldo: decimilesimosParaQuantidade(pedida - recebida),
    };
  });

  const recebimentosBanco = await tx
    .select({
      rec: recebimento,
      registradoPorNome: nomeDoUsuario(recebimento.registradoPor),
      estornadoPorNome: nomeDoUsuario(recebimento.estornadoPor),
    })
    .from(recebimento)
    .where(and(eq(recebimento.pedidoId, pedidoId), eq(recebimento.empresaId, empresaId)))
    .orderBy(asc(recebimento.numero));
  const itensRecebidos = await tx
    .select()
    .from(recebimentoItem)
    .where(and(eq(recebimentoItem.pedidoId, pedidoId), eq(recebimentoItem.empresaId, empresaId)));

  const recebimentos: Recebimento[] = recebimentosBanco.map(({ rec, registradoPorNome, estornadoPorNome }) => ({
    id: rec.id,
    numero: rec.numero,
    dataRecebimento: rec.dataRecebimento,
    documentoReferencia: rec.documentoReferencia,
    observacoes: rec.observacoes,
    registradoPorNome: registradoPorNome ?? '',
    registradoEm: rec.registradoEm.toISOString(),
    estornado: rec.estornadoEm !== null,
    estornadoPorNome,
    estornadoEm: rec.estornadoEm?.toISOString() ?? null,
    motivoEstorno: rec.motivoEstorno,
    // Na ordem dos itens do pedido.
    itens: itensBanco.flatMap((item) => {
      const doItem = itensRecebidos.find((r) => r.recebimentoId === rec.id && r.pedidoItemId === item.id);
      return doItem
        ? [{ pedidoItemId: item.id, descricao: item.descricao, unidade: item.unidade, quantidade: normalizarQuantidade(doItem.quantidade) }]
        : [];
    }),
  }));

  const eventos = await tx
    .select({
      id: pedidoEvento.id,
      tipo: pedidoEvento.tipo,
      descricao: pedidoEvento.descricao,
      usuarioNome: authUser.name,
      criadoEm: pedidoEvento.criadoEm,
    })
    .from(pedidoEvento)
    .innerJoin(authUser, eq(authUser.id, pedidoEvento.usuarioId))
    .where(and(eq(pedidoEvento.pedidoId, pedidoId), eq(pedidoEvento.empresaId, empresaId)))
    .orderBy(asc(pedidoEvento.criadoEm), asc(pedidoEvento.id));

  const cancelado = ped.canceladoEm !== null;
  const temRecebimentoValido = recebimentos.some((r) => !r.estornado);
  const financeiro = await financeiroDoPedido(tx, empresaId, pedidoId, ped.totalFinalCentavos);
  const temDocumentoAtivo = financeiro.documentos.some((d) => d.status !== 'CANCELADO');

  return {
    id: ped.id,
    numero: ped.numero,
    // Calculada dos registros: não existe coluna de situação de recebimento.
    status: situacaoDoPedido(cancelado, quantidades),
    obraId: ped.obraId,
    obraNome: linha.obraNome,
    fornecedorId: ped.fornecedorId,
    fornecedorNome: linha.fornecedorNome,
    solicitacaoId: ped.solicitacaoId,
    solicitacaoNumero: linha.solicitacaoNumero,
    totalFinalCentavos: ped.totalFinalCentavos.toString(),
    emitidoEm: ped.emitidoEm.toISOString(),
    papel,
    versao: ped.versao,
    cotacaoId: ped.cotacaoId,
    orcamento: { id: ped.orcamentoId, revisao: linha.orcamentoRevisao },
    prazoEntregaDias: ped.prazoEntregaDias,
    condicoesPagamento: ped.condicoesPagamento,
    observacoesCotacao: ped.observacoesCotacao,
    freteCentavos: ped.freteCentavos.toString(),
    descontoCentavos: ped.descontoCentavos.toString(),
    totalMateriaisCentavos: ped.totalMateriaisCentavos.toString(),
    emitidoPorNome: linha.emitidoPorNome ?? '',
    canceladoPorNome: linha.canceladoPorNome,
    canceladoEm: ped.canceladoEm?.toISOString() ?? null,
    motivoCancelamento: ped.motivoCancelamento,
    podeCancelar: !cancelado && !temRecebimentoValido && !temDocumentoAtivo,
    itens,
    recebimentos,
    financeiro,
    eventos: eventos.map((e) => ({ ...e, criadoEm: e.criadoEm.toISOString() })),
  };
}

/** Resumo canônico do conteúdo de um recebimento, para comparar reenvios com a mesma chave. */
function hashDoRecebimento(dados: RecebimentoCriar): string {
  const canonico = {
    dataRecebimento: dados.dataRecebimento,
    documentoReferencia: dados.documentoReferencia,
    observacoes: dados.observacoes,
    itens: dados.itens
      .map((item) => [item.pedidoItemId, quantidadeParaDecimilesimos(item.quantidade).toString()])
      .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? '')),
  };
  return createHash('sha256').update(JSON.stringify(canonico)).digest('hex');
}

const filtrosLista = z.object({
  obraId: z.uuid('Obra inválida.').optional(),
  situacao: z.enum(STATUS_PEDIDO, { error: 'Situação inválida.' }).optional(),
});

export async function rotasPedidos(app: FastifyInstance): Promise<void> {
  /** Listagem com filtros por obra e por situação. */
  app.get('/api/empresas/:empresaId/pedidos', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<PedidosDaEmpresa> => {
      const filtros = filtrosLista.parse(request.query);

      const linhas = await tx
        .select({
          ped: pedidoCompra,
          obraNome: obra.nome,
          fornecedorNome: parceiro.nome,
          solicitacaoNumero: solicitacaoCompra.numero,
        })
        .from(pedidoCompra)
        .innerJoin(obra, eq(obra.id, pedidoCompra.obraId))
        .innerJoin(parceiro, eq(parceiro.id, pedidoCompra.fornecedorId))
        .innerJoin(solicitacaoCompra, eq(solicitacaoCompra.id, pedidoCompra.solicitacaoId))
        .where(and(eq(pedidoCompra.empresaId, empresa.id), filtros.obraId ? eq(pedidoCompra.obraId, filtros.obraId) : undefined))
        .orderBy(desc(pedidoCompra.numero));

      const itens = await tx
        .select({ id: pedidoItem.id, pedidoId: pedidoItem.pedidoId, quantidade: pedidoItem.quantidade })
        .from(pedidoItem)
        .where(eq(pedidoItem.empresaId, empresa.id));
      const recebido = await recebidoPorItem(tx, empresa.id);

      const pedidos: PedidoResumo[] = linhas.map(({ ped, obraNome, fornecedorNome, solicitacaoNumero }) => ({
        id: ped.id,
        numero: ped.numero,
        status: situacaoDoPedido(
          ped.canceladoEm !== null,
          itens
            .filter((item) => item.pedidoId === ped.id)
            .map((item) => ({
              pedida: quantidadeParaDecimilesimos(normalizarQuantidade(item.quantidade)),
              recebida: recebido.get(item.id) ?? 0n,
            })),
        ),
        obraId: ped.obraId,
        obraNome,
        fornecedorId: ped.fornecedorId,
        fornecedorNome,
        solicitacaoId: ped.solicitacaoId,
        solicitacaoNumero,
        totalFinalCentavos: ped.totalFinalCentavos.toString(),
        emitidoEm: ped.emitidoEm.toISOString(),
      }));

      return { papel, pedidos: filtros.situacao ? pedidos.filter((p) => p.status === filtros.situacao) : pedidos };
    }),
  );

  app.get('/api/empresas/:empresaId/pedidos/:pedidoId', (request) =>
    comEmpresa(request, ({ tx, empresa, papel }) =>
      carregarPedido(tx, empresa.id, idDaRota(request.params, 'pedidoId', pedidoNaoEncontrado), papel),
    ),
  );

  /**
   * Emite o pedido da cotação selecionada, copiando itens, quantidades, preços, frete, desconto,
   * total e condições comerciais. É idempotente por natureza: há no máximo um pedido por
   * cotação, e repetir a chamada devolve o pedido já emitido (200) em vez de criar outro.
   */
  app.post('/api/empresas/:empresaId/cotacoes/:cotacaoId/pedido', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const cotacaoId = idDaRota(request.params, 'cotacaoId', cotacaoNaoEncontrada);

      // A trava na cotação enfileira emissões simultâneas: a segunda já encontra o pedido criado.
      const [cot] = await tx
        .select()
        .from(cotacao)
        .where(and(eq(cotacao.id, cotacaoId), eq(cotacao.empresaId, empresa.id)))
        .for('update');
      if (!cot) throw cotacaoNaoEncontrada();

      const [existente] = await tx
        .select({ id: pedidoCompra.id })
        .from(pedidoCompra)
        .where(and(eq(pedidoCompra.cotacaoId, cotacaoId), eq(pedidoCompra.empresaId, empresa.id)));
      if (existente) return { novo: false, pedido: await carregarPedido(tx, empresa.id, existente.id, papel) };

      if (cot.status !== 'SELECIONADA' || cot.totalMateriaisSelecionadoCentavos === null || cot.totalFinalSelecionadoCentavos === null) {
        throw new ErroApp(409, 'COTACAO_NAO_SELECIONADA', 'O pedido só pode ser emitido a partir da cotação selecionada.');
      }

      const [sol] = await tx
        .select({ obraId: solicitacaoCompra.obraId, orcamentoId: solicitacaoCompra.orcamentoId, numero: solicitacaoCompra.numero })
        .from(solicitacaoCompra)
        .where(and(eq(solicitacaoCompra.id, cot.solicitacaoId), eq(solicitacaoCompra.empresaId, empresa.id)));
      if (!sol) throw cotacaoNaoEncontrada();

      const itensCotados = await tx
        .select({ cotado: cotacaoItem, ordem: solicitacaoItem.ordem, descricao: solicitacaoItem.descricao, unidade: solicitacaoItem.unidade })
        .from(cotacaoItem)
        .innerJoin(solicitacaoItem, eq(solicitacaoItem.id, cotacaoItem.solicitacaoItemId))
        .where(and(eq(cotacaoItem.cotacaoId, cotacaoId), eq(cotacaoItem.empresaId, empresa.id)))
        .orderBy(asc(solicitacaoItem.ordem));

      // Numeração sequencial por empresa.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pedido:${empresa.id}`}, 0))`);
      const [ultimo] = await tx
        .select({ numero: sql<number>`coalesce(max(${pedidoCompra.numero}), 0)::int` })
        .from(pedidoCompra)
        .where(eq(pedidoCompra.empresaId, empresa.id));

      // emitido_em fica com o padrão do banco (início da transação): é o que autoriza a
      // inclusão dos itens somente dentro desta mesma transação.
      const [novo] = await tx
        .insert(pedidoCompra)
        .values({
          empresaId: empresa.id,
          obraId: sol.obraId,
          solicitacaoId: cot.solicitacaoId,
          orcamentoId: sol.orcamentoId,
          cotacaoId,
          fornecedorId: cot.fornecedorId,
          numero: (ultimo?.numero ?? 0) + 1,
          prazoEntregaDias: cot.prazoEntregaDias,
          condicoesPagamento: cot.condicoesPagamento,
          observacoesCotacao: cot.observacoes,
          freteCentavos: cot.freteCentavos,
          descontoCentavos: cot.descontoCentavos,
          // Os totais são os gravados na seleção, não um novo cálculo.
          totalMateriaisCentavos: cot.totalMateriaisSelecionadoCentavos,
          totalFinalCentavos: cot.totalFinalSelecionadoCentavos,
          emitidoPor: usuario.id,
        })
        .returning({ id: pedidoCompra.id, numero: pedidoCompra.numero });
      if (!novo) throw new Error('emissão de pedido não retornou linha');

      await tx.insert(pedidoItem).values(
        itensCotados.map(({ cotado, ordem, descricao, unidade }) => ({
          empresaId: empresa.id,
          pedidoId: novo.id,
          solicitacaoId: cot.solicitacaoId,
          solicitacaoItemId: cotado.solicitacaoItemId,
          ordem,
          descricao,
          unidade,
          quantidade: cotado.quantidade,
          precoUnitarioCentavos: cotado.precoUnitarioCentavos,
          totalCentavos: cotado.totalCentavos,
        })),
      );

      const total = formatarCentavos(cot.totalFinalSelecionadoCentavos);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        pedidoId: novo.id,
        tipo: 'PEDIDO_EMITIDO',
        descricao: `Pedido emitido a partir da cotação selecionada na solicitação nº ${sol.numero}. Total final ${total}.`,
        usuarioId: usuario.id,
      });
      await tx.insert(solicitacaoEvento).values({
        empresaId: empresa.id,
        solicitacaoId: cot.solicitacaoId,
        tipo: 'PEDIDO_EMITIDO',
        descricao: `Pedido de compra nº ${novo.numero} emitido. Total final ${total}.`,
        usuarioId: usuario.id,
      });
      return { novo: true, pedido: await carregarPedido(tx, empresa.id, novo.id, papel) };
    });
    reply.status(resultado.novo ? 201 : 200);
    return resultado.pedido;
  });

  /**
   * Registra uma entrega, total ou parcial. Com o pedido travado: confere a chave de
   * idempotência, o cancelamento e o saldo de cada item, e só então grava.
   */
  app.post('/api/empresas/:empresaId/pedidos/:pedidoId/recebimentos', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const pedidoId = idDaRota(request.params, 'pedidoId', pedidoNaoEncontrado);
      const dados = recebimentoCriarSchema.parse(request.body);
      const hash = hashDoRecebimento(dados);

      const ped = await travarPedido(tx, empresa.id, pedidoId);

      // Reenvio: a mesma chave com o mesmo conteúdo devolve o estado atual, sem gravar de novo.
      const [anterior] = await tx
        .select({ conteudoHash: recebimento.conteudoHash })
        .from(recebimento)
        .where(and(eq(recebimento.pedidoId, pedidoId), eq(recebimento.chaveIdempotencia, dados.chaveIdempotencia)));
      if (anterior) {
        if (anterior.conteudoHash !== hash) {
          throw new ErroApp(
            409,
            'CHAVE_IDEMPOTENCIA_REUTILIZADA',
            'Esta operação já foi registrada com outro conteúdo. Recarregue o pedido antes de tentar de novo.',
          );
        }
        return { novo: false, pedido: await carregarPedido(tx, empresa.id, pedidoId, papel) };
      }

      if (ped.canceladoEm !== null) throw pedidoCancelado();

      const ids = dados.itens.map((item) => item.pedidoItemId);
      if (new Set(ids).size !== ids.length) throw dadosInvalidos('O mesmo item aparece mais de uma vez no recebimento.');

      const itensDoPedido = await tx
        .select()
        .from(pedidoItem)
        .where(and(eq(pedidoItem.pedidoId, pedidoId), eq(pedidoItem.empresaId, empresa.id)));
      const porId = new Map(itensDoPedido.map((item) => [item.id, item]));
      const recebido = await recebidoPorItem(tx, empresa.id, pedidoId);

      for (const item of dados.itens) {
        const doPedido = porId.get(item.pedidoItemId);
        if (!doPedido) throw dadosInvalidos('Há item que não pertence a este pedido.');
        const saldo = quantidadeParaDecimilesimos(normalizarQuantidade(doPedido.quantidade)) - (recebido.get(doPedido.id) ?? 0n);
        if (quantidadeParaDecimilesimos(item.quantidade) > saldo) {
          throw new ErroApp(
            409,
            'QUANTIDADE_ACIMA_DO_SALDO',
            `A quantidade recebida de "${doPedido.descricao}" passa do saldo pendente (${quantidadeParaTexto(decimilesimosParaQuantidade(saldo))} ${doPedido.unidade}).`,
          );
        }
      }

      const [ultimo] = await tx
        .select({ numero: sql<number>`coalesce(max(${recebimento.numero}), 0)::int` })
        .from(recebimento)
        .where(eq(recebimento.pedidoId, pedidoId));
      const [novo] = await tx
        .insert(recebimento)
        .values({
          empresaId: empresa.id,
          pedidoId,
          numero: (ultimo?.numero ?? 0) + 1,
          dataRecebimento: dados.dataRecebimento,
          documentoReferencia: dados.documentoReferencia,
          observacoes: dados.observacoes,
          chaveIdempotencia: dados.chaveIdempotencia,
          conteudoHash: hash,
          registradoPor: usuario.id,
        })
        .returning({ id: recebimento.id, numero: recebimento.numero });
      if (!novo) throw new Error('inclusão de recebimento não retornou linha');

      await tx.insert(recebimentoItem).values(
        dados.itens.map((item) => ({
          empresaId: empresa.id,
          pedidoId,
          recebimentoId: novo.id,
          pedidoItemId: item.pedidoItemId,
          quantidade: item.quantidade,
        })),
      );
      await tx
        .update(pedidoCompra)
        .set({ versao: sql`${pedidoCompra.versao} + 1`, atualizadoEm: sql`now()` })
        .where(and(eq(pedidoCompra.id, pedidoId), eq(pedidoCompra.empresaId, empresa.id)));

      const resumo = dados.itens
        .map((item) => {
          const doPedido = porId.get(item.pedidoItemId);
          return `${quantidadeParaTexto(item.quantidade)} ${doPedido?.unidade ?? ''} de ${doPedido?.descricao ?? ''}`;
        })
        .join('; ');
      await registrarEvento(tx, {
        empresaId: empresa.id,
        pedidoId,
        tipo: 'RECEBIMENTO_REGISTRADO',
        descricao: `Recebimento nº ${novo.numero} registrado: ${resumo}.`,
        usuarioId: usuario.id,
      });
      return { novo: true, pedido: await carregarPedido(tx, empresa.id, pedidoId, papel) };
    });
    reply.status(resultado.novo ? 201 : 200);
    return resultado.pedido;
  });

  /**
   * Estorno integral de um recebimento. O registro original permanece, marcado como
   * estornado, e deixa de contar no saldo. Um recebimento só pode ser estornado uma vez.
   */
  app.post('/api/empresas/:empresaId/recebimentos/:recebimentoId/estornar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const recebimentoId = idDaRota(request.params, 'recebimentoId', recebimentoNaoEncontrado);
      const dados = recebimentoEstornarSchema.parse(request.body);

      const [alvo] = await tx
        .select({ pedidoId: recebimento.pedidoId })
        .from(recebimento)
        .where(and(eq(recebimento.id, recebimentoId), eq(recebimento.empresaId, empresa.id)));
      if (!alvo) throw recebimentoNaoEncontrado();

      const ped = await travarPedido(tx, empresa.id, alvo.pedidoId);

      // Relido depois da trava do pedido: reflete um estorno concorrente já confirmado.
      const [atual] = await tx
        .select({ numero: recebimento.numero, estornadoEm: recebimento.estornadoEm })
        .from(recebimento)
        .where(and(eq(recebimento.id, recebimentoId), eq(recebimento.empresaId, empresa.id)));
      if (!atual) throw recebimentoNaoEncontrado();
      if (atual.estornadoEm !== null) {
        throw new ErroApp(409, 'RECEBIMENTO_JA_ESTORNADO', 'Este recebimento já foi estornado.');
      }
      if (ped.versao !== dados.versao) throw conflitoVersao();

      const estornados = await tx
        .update(recebimento)
        .set({ estornadoPor: usuario.id, estornadoEm: sql`now()`, motivoEstorno: dados.motivo })
        .where(and(eq(recebimento.id, recebimentoId), eq(recebimento.empresaId, empresa.id), isNull(recebimento.estornadoEm)))
        .returning({ id: recebimento.id });
      if (estornados.length !== 1) throw new ErroApp(409, 'RECEBIMENTO_JA_ESTORNADO', 'Este recebimento já foi estornado.');

      await tx
        .update(pedidoCompra)
        .set({ versao: sql`${pedidoCompra.versao} + 1`, atualizadoEm: sql`now()` })
        .where(and(eq(pedidoCompra.id, alvo.pedidoId), eq(pedidoCompra.empresaId, empresa.id)));
      await registrarEvento(tx, {
        empresaId: empresa.id,
        pedidoId: alvo.pedidoId,
        tipo: 'RECEBIMENTO_ESTORNADO',
        descricao: `Recebimento nº ${atual.numero} estornado. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarPedido(tx, empresa.id, alvo.pedidoId, papel);
    }),
  );

  /**
   * Cancela o pedido. Só é possível enquanto não houver recebimento válido. Não altera a
   * cotação escolhida nem a solicitação: uma compra substituta começa em nova solicitação.
   */
  app.post('/api/empresas/:empresaId/pedidos/:pedidoId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const pedidoId = idDaRota(request.params, 'pedidoId', pedidoNaoEncontrado);
      const dados = pedidoCancelarSchema.parse(request.body);

      const ped = await travarPedido(tx, empresa.id, pedidoId);
      if (ped.canceladoEm !== null) throw pedidoCancelado();
      if (ped.versao !== dados.versao) throw conflitoVersao();

      const [validos] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(recebimento)
        .where(and(eq(recebimento.pedidoId, pedidoId), eq(recebimento.empresaId, empresa.id), isNull(recebimento.estornadoEm)));
      if ((validos?.total ?? 0) > 0) {
        throw new ErroApp(
          409,
          'PEDIDO_COM_RECEBIMENTO',
          'O pedido tem recebimento registrado e não pode ser cancelado. Estorne os recebimentos antes, se for o caso.',
        );
      }

      // Com cobrança ativa, o pedido não pode ser cancelado: cancele antes o documento financeiro.
      if (await pedidoTemDocumentoAtivo(tx, empresa.id, pedidoId)) {
        throw new ErroApp(
          409,
          'PEDIDO_COM_DOCUMENTO',
          'O pedido tem documento financeiro ativo e não pode ser cancelado. Cancele o documento antes, se for o caso.',
        );
      }

      const cancelados = await tx
        .update(pedidoCompra)
        .set({
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${pedidoCompra.versao} + 1`,
          atualizadoEm: sql`now()`,
        })
        .where(
          and(eq(pedidoCompra.id, pedidoId), eq(pedidoCompra.empresaId, empresa.id), isNull(pedidoCompra.canceladoEm), eq(pedidoCompra.versao, dados.versao)),
        )
        .returning({ id: pedidoCompra.id });
      if (cancelados.length !== 1) throw conflitoVersao();

      await registrarEvento(tx, {
        empresaId: empresa.id,
        pedidoId,
        tipo: 'PEDIDO_CANCELADO',
        descricao: `Pedido cancelado. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      await tx.insert(solicitacaoEvento).values({
        empresaId: empresa.id,
        solicitacaoId: ped.solicitacaoId,
        tipo: 'PEDIDO_CANCELADO',
        descricao: `Pedido de compra nº ${ped.numero} cancelado. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarPedido(tx, empresa.id, pedidoId, papel);
    }),
  );
}
