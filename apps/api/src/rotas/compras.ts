import {
  cotacaoAtualizarSchema,
  cotacaoCriarSchema,
  cotacaoSelecionarSchema,
  formatarCentavos,
  normalizarQuantidade,
  quantidadeParaDecimilesimos,
  solicitacaoAtualizarSchema,
  solicitacaoCancelarSchema,
  solicitacaoCriarSchema,
  somar,
  TOTAL_MAXIMO_CENTAVOS,
  totalDoItem,
  totalFinalDaCotacao,
  type Cotacao,
  type CotacaoCriar,
  type PapelMembro,
  type PendenciaCotacao,
  type SolicitacaoDetalhe,
  type SolicitacaoItem,
  type SolicitacoesDaEmpresa,
} from '@gestao-obras/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import {
  authUser,
  cotacao,
  cotacaoItem,
  obra,
  orcamento,
  orcamentoEtapa,
  orcamentoItem,
  parceiro,
  pedidoCompra,
  solicitacaoCompra,
  solicitacaoEvento,
  solicitacaoItem,
} from '../db/schema';
import { ErroApp, obraNaoEncontrada, orcamentoNaoEncontrado } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';

const uuid = z.uuid();

const solicitacaoNaoEncontrada = () => new ErroApp(404, 'SOLICITACAO_NAO_ENCONTRADA', 'Solicitação não encontrada.');
const cotacaoNaoEncontrada = () => new ErroApp(404, 'COTACAO_NAO_ENCONTRADA', 'Cotação não encontrada.');
const solicitacaoEncerrada = () =>
  new ErroApp(409, 'SOLICITACAO_ENCERRADA', 'Esta solicitação está encerrada e não pode mais ser alterada.');
const conflitoVersao = (o: string) =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', `${o} foi alterada por outra pessoa. Recarregue e tente novamente.`);
const dadosInvalidos = (mensagem: string) => new ErroApp(400, 'DADOS_INVALIDOS', mensagem);

function idDaRota(params: unknown, campo: string, naoEncontrado: () => ErroApp): string {
  const id = uuid.safeParse((params as Record<string, unknown>)[campo]);
  if (!id.success) throw naoEncontrado();
  return id.data;
}

const nomeDoUsuario = (coluna: unknown) => sql<string | null>`(select u.name from auth_user u where u.id = ${coluna})`;

async function registrarEvento(
  tx: Transacao,
  dados: { empresaId: string; solicitacaoId: string; tipo: string; descricao: string; usuarioId: string },
): Promise<void> {
  await tx.insert(solicitacaoEvento).values(dados);
}

/**
 * Trava a linha da solicitação até o fim da transação. Toda alteração do processo (editar,
 * cancelar, criar ou alterar cotação, selecionar) começa por aqui: a ordem das travas é sempre
 * solicitação primeiro, cotação depois, e duas operações sobre a mesma solicitação nunca se
 * intercalam.
 */
async function travarSolicitacao(tx: Transacao, empresaId: string, solicitacaoId: string) {
  const [linha] = await tx
    .select()
    .from(solicitacaoCompra)
    .where(and(eq(solicitacaoCompra.id, solicitacaoId), eq(solicitacaoCompra.empresaId, empresaId)))
    .for('update');
  if (!linha) throw solicitacaoNaoEncontrada();
  return linha;
}

/** Solicitação completa: itens, cotações com totais e pendências, comparação e histórico. */
async function carregarDetalhe(
  tx: Transacao,
  empresaId: string,
  solicitacaoId: string,
  papel: PapelMembro,
): Promise<SolicitacaoDetalhe> {
  const [linha] = await tx
    .select({
      sol: solicitacaoCompra,
      obraNome: obra.nome,
      orcamentoRevisao: orcamento.revisao,
      orcamentoStatus: orcamento.status,
      criadoPorNome: nomeDoUsuario(solicitacaoCompra.criadoPor),
      canceladoPorNome: nomeDoUsuario(solicitacaoCompra.canceladoPor),
    })
    .from(solicitacaoCompra)
    .innerJoin(obra, and(eq(obra.id, solicitacaoCompra.obraId), eq(obra.empresaId, solicitacaoCompra.empresaId)))
    .innerJoin(orcamento, eq(orcamento.id, solicitacaoCompra.orcamentoId))
    .where(and(eq(solicitacaoCompra.id, solicitacaoId), eq(solicitacaoCompra.empresaId, empresaId)));
  if (!linha) throw solicitacaoNaoEncontrada();

  const [vigente] = await tx
    .select({ revisao: orcamento.revisao })
    .from(orcamento)
    .where(and(eq(orcamento.obraId, linha.sol.obraId), eq(orcamento.empresaId, empresaId), eq(orcamento.status, 'APROVADO')));

  const itensBanco = await tx
    .select()
    .from(solicitacaoItem)
    .where(and(eq(solicitacaoItem.solicitacaoId, solicitacaoId), eq(solicitacaoItem.empresaId, empresaId)))
    .orderBy(asc(solicitacaoItem.ordem));

  const itens: SolicitacaoItem[] = itensBanco.map((item) => {
    const quantidade = normalizarQuantidade(item.quantidade);
    const preco = item.precoReferenciaCentavos.toString();
    return {
      id: item.id,
      ordem: item.ordem,
      orcamentoItemId: item.orcamentoItemId,
      etapaNome: item.etapaNome,
      descricao: item.descricao,
      unidade: item.unidade,
      quantidade,
      precoReferenciaCentavos: preco,
      totalReferenciaCentavos: totalDoItem(quantidade, preco).toString(),
    };
  });
  const referencia = somar(itens.map((item) => BigInt(item.totalReferenciaCentavos)));

  const cotacoesBanco = await tx
    .select({
      cot: cotacao,
      fornecedorNome: parceiro.nome,
      selecionadoPorNome: nomeDoUsuario(cotacao.selecionadoPor),
    })
    .from(cotacao)
    .innerJoin(parceiro, and(eq(parceiro.id, cotacao.fornecedorId), eq(parceiro.empresaId, cotacao.empresaId)))
    .where(and(eq(cotacao.solicitacaoId, solicitacaoId), eq(cotacao.empresaId, empresaId)))
    .orderBy(asc(cotacao.criadoEm));
  const itensCotados = await tx
    .select()
    .from(cotacaoItem)
    .where(and(eq(cotacaoItem.solicitacaoId, solicitacaoId), eq(cotacaoItem.empresaId, empresaId)));

  const cotacoes: Cotacao[] = cotacoesBanco.map(({ cot, fornecedorNome, selecionadoPorNome }) => {
    const daCotacao = itensCotados.filter((item) => item.cotacaoId === cot.id);
    const porItem = new Map(daCotacao.map((item) => [item.solicitacaoItemId, item]));

    // Uma proposta só é completa se traz todos os itens nas mesmas quantidades da solicitação.
    // A comparação usa os inteiros escalados (décimos de milésimo): "10" e "10.0000" são iguais.
    // Quantidade diferente, para mais ou para menos, é pendência; nada é ajustado automaticamente.
    const pendencias: PendenciaCotacao[] = [];
    for (const item of itens) {
      const cotado = porItem.get(item.id);
      if (!cotado) {
        pendencias.push({ solicitacaoItemId: item.id, descricao: item.descricao, motivo: 'AUSENTE' });
        continue;
      }
      const ofertada = quantidadeParaDecimilesimos(normalizarQuantidade(cotado.quantidade));
      const solicitada = quantidadeParaDecimilesimos(item.quantidade);
      if (ofertada !== solicitada) {
        pendencias.push({
          solicitacaoItemId: item.id,
          descricao: item.descricao,
          motivo: ofertada < solicitada ? 'QUANTIDADE_MENOR' : 'QUANTIDADE_MAIOR',
        });
      }
    }
    const completa = pendencias.length === 0;

    const materiais = somar(daCotacao.map((item) => item.totalCentavos));
    const frete = cot.freteCentavos.toString();
    const desconto = cot.descontoCentavos.toString();
    const totalFinal = totalFinalDaCotacao(materiais, frete, desconto);

    return {
      id: cot.id,
      fornecedorId: cot.fornecedorId,
      fornecedorNome,
      status: cot.status,
      prazoEntregaDias: cot.prazoEntregaDias,
      condicoesPagamento: cot.condicoesPagamento,
      freteCentavos: frete,
      descontoCentavos: desconto,
      observacoes: cot.observacoes,
      versao: cot.versao,
      // Na ordem dos itens da solicitação.
      itens: itens.flatMap((item) => {
        const cotado = porItem.get(item.id);
        return cotado
          ? [
              {
                solicitacaoItemId: item.id,
                quantidade: normalizarQuantidade(cotado.quantidade),
                precoUnitarioCentavos: cotado.precoUnitarioCentavos.toString(),
                totalCentavos: cotado.totalCentavos.toString(),
              },
            ]
          : [];
      }),
      totalMateriaisCentavos: materiais.toString(),
      totalFinalCentavos: totalFinal.toString(),
      completa,
      pendencias,
      // Total final (materiais + frete − desconto) menos o valor de referência da solicitação.
      // Só existe para proposta completa: comparar parte dos itens com o todo não faz sentido.
      diferencaOrcamentoCentavos: completa ? (totalFinal - referencia).toString() : null,
      justificativaSelecao: cot.justificativaSelecao,
      selecionadoPorNome,
      selecionadoEm: cot.selecionadoEm?.toISOString() ?? null,
      atualizadoEm: cot.atualizadoEm.toISOString(),
    };
  });

  const eventos = await tx
    .select({
      id: solicitacaoEvento.id,
      tipo: solicitacaoEvento.tipo,
      descricao: solicitacaoEvento.descricao,
      usuarioNome: authUser.name,
      criadoEm: solicitacaoEvento.criadoEm,
    })
    .from(solicitacaoEvento)
    .innerJoin(authUser, eq(authUser.id, solicitacaoEvento.usuarioId))
    .where(and(eq(solicitacaoEvento.solicitacaoId, solicitacaoId), eq(solicitacaoEvento.empresaId, empresaId)))
    .orderBy(asc(solicitacaoEvento.criadoEm), asc(solicitacaoEvento.id));

  const [pedido] = await tx
    .select({ id: pedidoCompra.id, numero: pedidoCompra.numero, canceladoEm: pedidoCompra.canceladoEm })
    .from(pedidoCompra)
    .where(and(eq(pedidoCompra.solicitacaoId, solicitacaoId), eq(pedidoCompra.empresaId, empresaId)));

  const { sol } = linha;
  return {
    id: sol.id,
    numero: sol.numero,
    obraId: sol.obraId,
    obraNome: linha.obraNome,
    titulo: sol.titulo,
    status: sol.status,
    orcamentoRevisao: linha.orcamentoRevisao,
    totalReferenciaCentavos: referencia.toString(),
    quantidadeCotacoes: cotacoes.length,
    criadoEm: sol.criadoEm.toISOString(),
    papel,
    dataNecessidade: sol.dataNecessidade,
    observacoes: sol.observacoes,
    versao: sol.versao,
    criadoPorNome: linha.criadoPorNome ?? '',
    atualizadoEm: sol.atualizadoEm.toISOString(),
    canceladoPorNome: linha.canceladoPorNome,
    canceladoEm: sol.canceladoEm?.toISOString() ?? null,
    motivoCancelamento: sol.motivoCancelamento,
    orcamento: {
      id: sol.orcamentoId,
      revisao: linha.orcamentoRevisao,
      vigente: linha.orcamentoStatus === 'APROVADO',
      revisaoVigente: vigente?.revisao ?? null,
    },
    itens,
    cotacoes,
    pedido: pedido ? { id: pedido.id, numero: pedido.numero, cancelado: pedido.canceladoEm !== null } : null,
    eventos: eventos.map((e) => ({ ...e, criadoEm: e.criadoEm.toISOString() })),
  };
}

type ItemPedido = { orcamentoItemId: string; quantidade: string };

/** Confere os itens pedidos contra o orçamento de referência e devolve as linhas a gravar. */
async function montarItensDaSolicitacao(tx: Transacao, empresaId: string, orcamentoId: string, pedidos: ItemPedido[]) {
  const ids = pedidos.map((p) => p.orcamentoItemId);
  if (new Set(ids).size !== ids.length) throw dadosInvalidos('O mesmo item do orçamento aparece mais de uma vez.');

  const doOrcamento = await tx
    .select({ item: orcamentoItem, etapaNome: orcamentoEtapa.nome })
    .from(orcamentoItem)
    .innerJoin(orcamentoEtapa, eq(orcamentoEtapa.id, orcamentoItem.etapaId))
    .where(
      and(eq(orcamentoItem.orcamentoId, orcamentoId), eq(orcamentoItem.empresaId, empresaId), inArray(orcamentoItem.id, ids)),
    );
  const porId = new Map(doOrcamento.map((linha) => [linha.item.id, linha]));

  return pedidos.map((pedido, indice) => {
    const origem = porId.get(pedido.orcamentoItemId);
    if (!origem) throw dadosInvalidos('Há item que não pertence à revisão do orçamento desta solicitação.');
    return {
      empresaId,
      orcamentoId,
      orcamentoItemId: origem.item.id,
      ordem: indice + 1,
      etapaNome: origem.etapaNome,
      descricao: origem.item.descricao,
      unidade: origem.item.unidade,
      quantidade: pedido.quantidade,
      precoReferenciaCentavos: origem.item.precoUnitarioCentavos,
    };
  });
}

type CamposCotacao = Omit<CotacaoCriar, 'fornecedorId'>;

/** Confere os itens da proposta contra a solicitação e calcula os totais com inteiros. */
async function montarItensDaCotacao(tx: Transacao, empresaId: string, solicitacaoId: string, dados: CamposCotacao) {
  const ids = dados.itens.map((item) => item.solicitacaoItemId);
  if (new Set(ids).size !== ids.length) throw dadosInvalidos('O mesmo item aparece mais de uma vez na cotação.');

  const daSolicitacao = await tx
    .select({ id: solicitacaoItem.id })
    .from(solicitacaoItem)
    .where(and(eq(solicitacaoItem.solicitacaoId, solicitacaoId), eq(solicitacaoItem.empresaId, empresaId)));
  const validos = new Set(daSolicitacao.map((item) => item.id));

  const itens = dados.itens.map((item) => {
    if (!validos.has(item.solicitacaoItemId)) throw dadosInvalidos('Há item que não pertence a esta solicitação.');
    return {
      empresaId,
      solicitacaoId,
      solicitacaoItemId: item.solicitacaoItemId,
      quantidade: item.quantidade,
      precoUnitarioCentavos: BigInt(item.precoUnitarioCentavos),
      totalCentavos: totalDoItem(item.quantidade, item.precoUnitarioCentavos),
    };
  });

  const materiais = somar(itens.map((item) => item.totalCentavos));
  const final = totalFinalDaCotacao(materiais, dados.freteCentavos, dados.descontoCentavos);
  if (final < 0n) throw dadosInvalidos('O desconto não pode ser maior que a soma dos materiais com o frete.');
  if (final > TOTAL_MAXIMO_CENTAVOS) throw dadosInvalidos('O total da cotação ultrapassa o limite suportado.');
  return { itens, final };
}

const cabecalhoDaCotacao = (dados: CamposCotacao) => ({
  prazoEntregaDias: dados.prazoEntregaDias,
  condicoesPagamento: dados.condicoesPagamento,
  freteCentavos: BigInt(dados.freteCentavos),
  descontoCentavos: BigInt(dados.descontoCentavos),
  observacoes: dados.observacoes,
});

export async function rotasCompras(app: FastifyInstance): Promise<void> {
  // -------------------------------------------------------------------------
  // Solicitações
  // -------------------------------------------------------------------------

  app.get('/api/empresas/:empresaId/solicitacoes', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<SolicitacoesDaEmpresa> => {
      const linhas = await tx
        .select({
          sol: solicitacaoCompra,
          obraNome: obra.nome,
          orcamentoRevisao: orcamento.revisao,
          quantidadeCotacoes: sql<number>`(select count(*)::int from cotacao c where c.solicitacao_id = ${solicitacaoCompra.id})`,
          // Soma dos totais de referência, arredondados item a item, feita no banco e devolvida como texto.
          totalReferencia: sql<string>`(
            select coalesce(sum(round(i.quantidade * i.preco_referencia_centavos)), 0)::bigint::text
            from solicitacao_item i where i.solicitacao_id = ${solicitacaoCompra.id}
          )`,
        })
        .from(solicitacaoCompra)
        .innerJoin(obra, and(eq(obra.id, solicitacaoCompra.obraId), eq(obra.empresaId, solicitacaoCompra.empresaId)))
        .innerJoin(orcamento, eq(orcamento.id, solicitacaoCompra.orcamentoId))
        .where(eq(solicitacaoCompra.empresaId, empresa.id))
        .orderBy(desc(solicitacaoCompra.numero));

      return {
        papel,
        solicitacoes: linhas.map((l) => ({
          id: l.sol.id,
          numero: l.sol.numero,
          obraId: l.sol.obraId,
          obraNome: l.obraNome,
          titulo: l.sol.titulo,
          status: l.sol.status,
          orcamentoRevisao: l.orcamentoRevisao,
          totalReferenciaCentavos: l.totalReferencia,
          quantidadeCotacoes: l.quantidadeCotacoes,
          criadoEm: l.sol.criadoEm.toISOString(),
        })),
      };
    }),
  );

  /** Cria a solicitação a partir da revisão vigente do orçamento da obra. */
  app.post('/api/empresas/:empresaId/obras/:obraId/solicitacoes', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const obraId = idDaRota(request.params, 'obraId', obraNaoEncontrada);
      const dados = solicitacaoCriarSchema.parse(request.body);

      const [daObra] = await tx
        .select({ id: obra.id })
        .from(obra)
        .where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id)));
      if (!daObra) throw obraNaoEncontrada();

      const [referencia] = await tx
        .select({ id: orcamento.id, status: orcamento.status })
        .from(orcamento)
        .where(and(eq(orcamento.id, dados.orcamentoId), eq(orcamento.empresaId, empresa.id), eq(orcamento.obraId, obraId)));
      if (!referencia) throw orcamentoNaoEncontrado();
      if (referencia.status !== 'APROVADO') {
        throw new ErroApp(
          409,
          'ORCAMENTO_NAO_VIGENTE',
          'A solicitação deve partir da revisão vigente do orçamento. Recarregue para ver a revisão atual.',
        );
      }

      const itens = await montarItensDaSolicitacao(tx, empresa.id, referencia.id, dados.itens);

      // Numeração sequencial por empresa, sem buracos por concorrência.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`solicitacao:${empresa.id}`}, 0))`);
      const [ultimo] = await tx
        .select({ numero: sql<number>`coalesce(max(${solicitacaoCompra.numero}), 0)::int` })
        .from(solicitacaoCompra)
        .where(eq(solicitacaoCompra.empresaId, empresa.id));

      const [nova] = await tx
        .insert(solicitacaoCompra)
        .values({
          empresaId: empresa.id,
          obraId,
          orcamentoId: referencia.id,
          numero: (ultimo?.numero ?? 0) + 1,
          titulo: dados.titulo,
          dataNecessidade: dados.dataNecessidade,
          observacoes: dados.observacoes,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: solicitacaoCompra.id });
      if (!nova) throw new Error('inclusão de solicitação não retornou linha');

      await tx.insert(solicitacaoItem).values(itens.map((item) => ({ ...item, solicitacaoId: nova.id })));
      await registrarEvento(tx, {
        empresaId: empresa.id,
        solicitacaoId: nova.id,
        tipo: 'SOLICITACAO_CRIADA',
        descricao: `Solicitação criada com ${itens.length} ${itens.length === 1 ? 'item' : 'itens'}.`,
        usuarioId: usuario.id,
      });
      return carregarDetalhe(tx, empresa.id, nova.id, papel);
    });
    reply.status(201);
    return criada;
  });

  app.get('/api/empresas/:empresaId/solicitacoes/:solicitacaoId', (request) =>
    comEmpresa(request, ({ tx, empresa, papel }) =>
      carregarDetalhe(tx, empresa.id, idDaRota(request.params, 'solicitacaoId', solicitacaoNaoEncontrada), papel),
    ),
  );

  /** Edita a solicitação aberta. Os itens só podem mudar enquanto não houver cotação. */
  app.put('/api/empresas/:empresaId/solicitacoes/:solicitacaoId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const id = idDaRota(request.params, 'solicitacaoId', solicitacaoNaoEncontrada);
      const dados = solicitacaoAtualizarSchema.parse(request.body);

      const atual = await travarSolicitacao(tx, empresa.id, id);
      if (atual.status !== 'ABERTA') throw solicitacaoEncerrada();
      if (atual.versao !== dados.versao) throw conflitoVersao('A solicitação');

      const itensAtuais = await tx
        .select({ orcamentoItemId: solicitacaoItem.orcamentoItemId, quantidade: solicitacaoItem.quantidade })
        .from(solicitacaoItem)
        .where(and(eq(solicitacaoItem.solicitacaoId, id), eq(solicitacaoItem.empresaId, empresa.id)))
        .orderBy(asc(solicitacaoItem.ordem));
      const assinatura = (lista: ItemPedido[]) =>
        lista.map((i) => `${i.orcamentoItemId}:${quantidadeParaDecimilesimos(normalizarQuantidade(i.quantidade))}`).join('|');
      const itensMudaram = assinatura(itensAtuais) !== assinatura(dados.itens);

      if (itensMudaram) {
        const [cotacoes] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(cotacao)
          .where(and(eq(cotacao.solicitacaoId, id), eq(cotacao.empresaId, empresa.id)));
        if ((cotacoes?.total ?? 0) > 0) {
          throw new ErroApp(
            409,
            'ITENS_COM_COTACAO',
            'Os itens não podem mudar depois que há cotações. Cancele esta solicitação e crie outra.',
          );
        }
      }

      await tx
        .update(solicitacaoCompra)
        .set({
          titulo: dados.titulo,
          dataNecessidade: dados.dataNecessidade,
          observacoes: dados.observacoes,
          versao: sql`${solicitacaoCompra.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(solicitacaoCompra.id, id), eq(solicitacaoCompra.empresaId, empresa.id)));

      if (itensMudaram) {
        const itens = await montarItensDaSolicitacao(tx, empresa.id, atual.orcamentoId, dados.itens);
        await tx.delete(solicitacaoItem).where(and(eq(solicitacaoItem.solicitacaoId, id), eq(solicitacaoItem.empresaId, empresa.id)));
        await tx.insert(solicitacaoItem).values(itens.map((item) => ({ ...item, solicitacaoId: id })));
      }

      await registrarEvento(tx, {
        empresaId: empresa.id,
        solicitacaoId: id,
        tipo: 'SOLICITACAO_ALTERADA',
        descricao: itensMudaram ? 'Dados e itens da solicitação alterados.' : 'Dados da solicitação alterados.',
        usuarioId: usuario.id,
      });
      return carregarDetalhe(tx, empresa.id, id, papel);
    }),
  );

  /** Cancela a solicitação aberta. O registro e as cotações recebidas permanecem no histórico. */
  app.post('/api/empresas/:empresaId/solicitacoes/:solicitacaoId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const id = idDaRota(request.params, 'solicitacaoId', solicitacaoNaoEncontrada);
      const dados = solicitacaoCancelarSchema.parse(request.body);

      const atual = await travarSolicitacao(tx, empresa.id, id);
      if (atual.status !== 'ABERTA') throw solicitacaoEncerrada();
      if (atual.versao !== dados.versao) throw conflitoVersao('A solicitação');

      await tx
        .update(solicitacaoCompra)
        .set({
          status: 'CANCELADA',
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${solicitacaoCompra.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(solicitacaoCompra.id, id), eq(solicitacaoCompra.empresaId, empresa.id)));

      await registrarEvento(tx, {
        empresaId: empresa.id,
        solicitacaoId: id,
        tipo: 'SOLICITACAO_CANCELADA',
        descricao: `Solicitação cancelada. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarDetalhe(tx, empresa.id, id, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Cotações
  // -------------------------------------------------------------------------

  /** Registra a proposta de um fornecedor. Pode ser incompleta: fica como rascunho da cotação. */
  app.post('/api/empresas/:empresaId/solicitacoes/:solicitacaoId/cotacoes', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const solicitacaoId = idDaRota(request.params, 'solicitacaoId', solicitacaoNaoEncontrada);
      const { fornecedorId, ...dados } = cotacaoCriarSchema.parse(request.body);

      const atual = await travarSolicitacao(tx, empresa.id, solicitacaoId);
      if (atual.status !== 'ABERTA') throw solicitacaoEncerrada();

      const [fornecedor] = await tx
        .select({ nome: parceiro.nome, ativo: parceiro.ativo })
        .from(parceiro)
        .where(and(eq(parceiro.id, fornecedorId), eq(parceiro.empresaId, empresa.id), eq(parceiro.ehFornecedor, true)));
      if (!fornecedor) throw new ErroApp(404, 'FORNECEDOR_NAO_ENCONTRADO', 'Fornecedor não encontrado.');
      if (!fornecedor.ativo) {
        throw new ErroApp(409, 'FORNECEDOR_INATIVO', 'Este fornecedor está inativo. Reative o cadastro para cotar com ele.');
      }

      const [repetida] = await tx
        .select({ id: cotacao.id })
        .from(cotacao)
        .where(and(eq(cotacao.solicitacaoId, solicitacaoId), eq(cotacao.fornecedorId, fornecedorId)));
      if (repetida) {
        throw new ErroApp(409, 'COTACAO_DUPLICADA', 'Já existe uma cotação deste fornecedor para esta solicitação.');
      }

      const { itens, final } = await montarItensDaCotacao(tx, empresa.id, solicitacaoId, dados);
      const [nova] = await tx
        .insert(cotacao)
        .values({
          empresaId: empresa.id,
          solicitacaoId,
          fornecedorId,
          ...cabecalhoDaCotacao(dados),
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: cotacao.id });
      if (!nova) throw new Error('inclusão de cotação não retornou linha');
      if (itens.length > 0) await tx.insert(cotacaoItem).values(itens.map((item) => ({ ...item, cotacaoId: nova.id })));

      await registrarEvento(tx, {
        empresaId: empresa.id,
        solicitacaoId,
        tipo: 'COTACAO_REGISTRADA',
        descricao: `Cotação de ${fornecedor.nome} registrada. Total final ${formatarCentavos(final)}.`,
        usuarioId: usuario.id,
      });
      return carregarDetalhe(tx, empresa.id, solicitacaoId, papel);
    });
    reply.status(201);
    return resultado;
  });

  app.put('/api/empresas/:empresaId/cotacoes/:cotacaoId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const cotacaoId = idDaRota(request.params, 'cotacaoId', cotacaoNaoEncontrada);
      const { versao, ...dados } = cotacaoAtualizarSchema.parse(request.body);

      const [alvo] = await tx
        .select({ solicitacaoId: cotacao.solicitacaoId, fornecedorNome: parceiro.nome })
        .from(cotacao)
        .innerJoin(parceiro, eq(parceiro.id, cotacao.fornecedorId))
        .where(and(eq(cotacao.id, cotacaoId), eq(cotacao.empresaId, empresa.id)));
      if (!alvo) throw cotacaoNaoEncontrada();

      const solicitacao = await travarSolicitacao(tx, empresa.id, alvo.solicitacaoId);
      if (solicitacao.status !== 'ABERTA') throw solicitacaoEncerrada();

      const { itens, final } = await montarItensDaCotacao(tx, empresa.id, alvo.solicitacaoId, dados);

      const alteradas = await tx
        .update(cotacao)
        .set({
          ...cabecalhoDaCotacao(dados),
          versao: sql`${cotacao.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(
          and(eq(cotacao.id, cotacaoId), eq(cotacao.empresaId, empresa.id), eq(cotacao.status, 'ABERTA'), eq(cotacao.versao, versao)),
        )
        .returning({ id: cotacao.id });
      if (alteradas.length !== 1) throw conflitoVersao('A cotação');

      await tx.delete(cotacaoItem).where(and(eq(cotacaoItem.cotacaoId, cotacaoId), eq(cotacaoItem.empresaId, empresa.id)));
      if (itens.length > 0) await tx.insert(cotacaoItem).values(itens.map((item) => ({ ...item, cotacaoId })));

      await registrarEvento(tx, {
        empresaId: empresa.id,
        solicitacaoId: alvo.solicitacaoId,
        tipo: 'COTACAO_ALTERADA',
        descricao: `Cotação de ${alvo.fornecedorNome} alterada. Total final ${formatarCentavos(final)}.`,
        usuarioId: usuario.id,
      });
      return carregarDetalhe(tx, empresa.id, alvo.solicitacaoId, papel);
    }),
  );

  /**
   * Seleciona a proposta vencedora. Na mesma transação, com a solicitação travada: a proposta
   * escolhida registra justificativa, responsável, data e os totais escolhidos; as demais ficam
   * como não selecionadas; a solicitação é encerrada. Depois disso nada do processo muda.
   */
  app.post('/api/empresas/:empresaId/cotacoes/:cotacaoId/selecionar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const cotacaoId = idDaRota(request.params, 'cotacaoId', cotacaoNaoEncontrada);
      const { versao, justificativa } = cotacaoSelecionarSchema.parse(request.body);

      const [alvo] = await tx
        .select({ solicitacaoId: cotacao.solicitacaoId })
        .from(cotacao)
        .where(and(eq(cotacao.id, cotacaoId), eq(cotacao.empresaId, empresa.id)));
      if (!alvo) throw cotacaoNaoEncontrada();

      // Ordem das travas: solicitação, depois cotação.
      const solicitacao = await travarSolicitacao(tx, empresa.id, alvo.solicitacaoId);
      if (solicitacao.status !== 'ABERTA') throw solicitacaoEncerrada();

      const [travada] = await tx
        .select({ versao: cotacao.versao, status: cotacao.status })
        .from(cotacao)
        .where(and(eq(cotacao.id, cotacaoId), eq(cotacao.empresaId, empresa.id)))
        .for('update');
      if (!travada) throw cotacaoNaoEncontrada();
      if (travada.status !== 'ABERTA') throw solicitacaoEncerrada();
      if (travada.versao !== versao) throw conflitoVersao('A cotação');

      // Os valores escolhidos são os que estão gravados agora, relidos sob a trava.
      const detalhe = await carregarDetalhe(tx, empresa.id, alvo.solicitacaoId, papel);
      const escolhida = detalhe.cotacoes.find((c) => c.id === cotacaoId);
      if (!escolhida) throw cotacaoNaoEncontrada();
      if (!escolhida.completa) {
        const nomes = escolhida.pendencias.map((p) => p.descricao).join(', ');
        throw new ErroApp(
          409,
          'COTACAO_INCOMPLETA',
          `Esta cotação não traz todos os itens nas quantidades solicitadas (${nomes}). Ajuste a proposta antes de selecionar.`,
        );
      }

      await tx
        .update(cotacao)
        .set({ status: 'NAO_SELECIONADA' })
        .where(
          and(
            eq(cotacao.solicitacaoId, alvo.solicitacaoId),
            eq(cotacao.empresaId, empresa.id),
            eq(cotacao.status, 'ABERTA'),
            sql`${cotacao.id} <> ${cotacaoId}`,
          ),
        );

      // A seleção não altera a versão nem os valores da proposta: registra a escolha sobre eles.
      const selecionadas = await tx
        .update(cotacao)
        .set({
          status: 'SELECIONADA',
          justificativaSelecao: justificativa,
          totalMateriaisSelecionadoCentavos: BigInt(escolhida.totalMateriaisCentavos),
          totalFinalSelecionadoCentavos: BigInt(escolhida.totalFinalCentavos),
          selecionadoPor: usuario.id,
          selecionadoEm: sql`now()`,
        })
        .where(
          and(eq(cotacao.id, cotacaoId), eq(cotacao.empresaId, empresa.id), eq(cotacao.status, 'ABERTA'), eq(cotacao.versao, versao)),
        )
        .returning({ id: cotacao.id });
      if (selecionadas.length !== 1) throw conflitoVersao('A cotação');

      await tx
        .update(solicitacaoCompra)
        .set({
          status: 'COTACAO_SELECIONADA',
          versao: sql`${solicitacaoCompra.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(solicitacaoCompra.id, alvo.solicitacaoId), eq(solicitacaoCompra.empresaId, empresa.id)));

      // O evento é incluído antes do fechamento valer para o histórico: a tabela de eventos
      // não depende da situação da solicitação.
      await registrarEvento(tx, {
        empresaId: empresa.id,
        solicitacaoId: alvo.solicitacaoId,
        tipo: 'COTACAO_SELECIONADA',
        descricao: `Cotação de ${escolhida.fornecedorNome} selecionada (versão ${versao}), total final ${formatarCentavos(escolhida.totalFinalCentavos)}. Justificativa: ${justificativa}`,
        usuarioId: usuario.id,
      });
      return carregarDetalhe(tx, empresa.id, alvo.solicitacaoId, papel);
    }),
  );
}
