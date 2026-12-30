import {
  normalizarQuantidade,
  orcamentoAprovarSchema,
  orcamentoCriarSchema,
  orcamentoSalvarSchema,
  somar,
  TOTAL_MAXIMO_CENTAVOS,
  totalDoItem,
  type OrcamentoDetalhe,
  type OrcamentoEtapa,
  type OrcamentoResumo,
  type OrcamentosDaObra,
} from '@gestao-obras/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import { authUser, obra, orcamento, orcamentoEtapa, orcamentoItem } from '../db/schema';
import { ErroApp, obraNaoEncontrada, orcamentoNaoEncontrado } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';

type LinhaOrcamento = typeof orcamento.$inferSelect;

const uuid = z.uuid();

function idDaRota(params: unknown, campo: 'obraId' | 'orcamentoId'): string {
  const id = uuid.safeParse((params as Record<string, unknown>)[campo]);
  if (!id.success) throw campo === 'obraId' ? obraNaoEncontrada() : orcamentoNaoEncontrado();
  return id.data;
}

const conflitoVersao = () =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', 'O orçamento foi alterado por outra pessoa. Recarregue e tente novamente.');
const naoEhRascunho = () =>
  new ErroApp(409, 'ORCAMENTO_NAO_EDITAVEL', 'Esta revisão já foi aprovada e não pode ser alterada. Crie uma nova revisão.');

function paraResumo(
  linha: LinhaOrcamento,
  extras: { totalCentavos: string; aprovadoPorNome: string | null; baseadoEmRevisao: number | null },
): OrcamentoResumo {
  return {
    id: linha.id,
    obraId: linha.obraId,
    revisao: linha.revisao,
    status: linha.status,
    vigente: linha.status === 'APROVADO',
    totalCentavos: extras.totalCentavos,
    baseadoEmRevisao: extras.baseadoEmRevisao,
    versao: linha.versao,
    criadoEm: linha.criadoEm.toISOString(),
    atualizadoEm: linha.atualizadoEm.toISOString(),
    aprovadoPorNome: extras.aprovadoPorNome,
    aprovadoEm: linha.aprovadoEm?.toISOString() ?? null,
    substituidoEm: linha.substituidoEm?.toISOString() ?? null,
  };
}

/** Revisão completa. Subtotais e total são somas inteiras dos totais dos itens. */
async function carregarDetalhe(tx: Transacao, empresaId: string, orcamentoId: string): Promise<OrcamentoDetalhe> {
  const [linha] = await tx
    .select({ orc: orcamento, aprovadoPorNome: authUser.name })
    .from(orcamento)
    .leftJoin(authUser, eq(authUser.id, orcamento.aprovadoPor))
    .where(and(eq(orcamento.id, orcamentoId), eq(orcamento.empresaId, empresaId)));
  if (!linha) throw orcamentoNaoEncontrado();

  let baseadoEmRevisao: number | null = null;
  if (linha.orc.baseadoEmId) {
    const [base] = await tx
      .select({ revisao: orcamento.revisao })
      .from(orcamento)
      .where(and(eq(orcamento.id, linha.orc.baseadoEmId), eq(orcamento.empresaId, empresaId)));
    baseadoEmRevisao = base?.revisao ?? null;
  }

  const etapas = await tx
    .select()
    .from(orcamentoEtapa)
    .where(and(eq(orcamentoEtapa.orcamentoId, orcamentoId), eq(orcamentoEtapa.empresaId, empresaId)))
    .orderBy(asc(orcamentoEtapa.ordem));
  const itens = await tx
    .select()
    .from(orcamentoItem)
    .where(and(eq(orcamentoItem.orcamentoId, orcamentoId), eq(orcamentoItem.empresaId, empresaId)))
    .orderBy(asc(orcamentoItem.ordem));

  const etapasSaida: OrcamentoEtapa[] = etapas.map((etapa) => {
    const daEtapa = itens.filter((item) => item.etapaId === etapa.id);
    return {
      id: etapa.id,
      ordem: etapa.ordem,
      nome: etapa.nome,
      subtotalCentavos: somar(daEtapa.map((item) => item.totalCentavos)).toString(),
      itens: daEtapa.map((item) => ({
        id: item.id,
        ordem: item.ordem,
        descricao: item.descricao,
        unidade: item.unidade,
        quantidade: normalizarQuantidade(item.quantidade),
        precoUnitarioCentavos: item.precoUnitarioCentavos.toString(),
        totalCentavos: item.totalCentavos.toString(),
      })),
    };
  });

  return {
    ...paraResumo(linha.orc, {
      totalCentavos: somar(itens.map((item) => item.totalCentavos)).toString(),
      aprovadoPorNome: linha.aprovadoPorNome,
      baseadoEmRevisao,
    }),
    etapas: etapasSaida,
  };
}

/**
 * Trava a linha da obra até o fim da transação. Criação de revisão e aprovação passam por
 * aqui, de modo que duas operações sobre o orçamento da mesma obra nunca correm em paralelo.
 */
async function travarObra(tx: Transacao, empresaId: string, obraId: string): Promise<{ id: string; nome: string }> {
  const [linha] = await tx
    .select({ id: obra.id, nome: obra.nome })
    .from(obra)
    .where(and(eq(obra.id, obraId), eq(obra.empresaId, empresaId)))
    .for('update');
  if (!linha) throw obraNaoEncontrada();
  return linha;
}

export async function rotasOrcamentos(app: FastifyInstance): Promise<void> {
  /** Histórico de revisões da obra, da mais nova para a mais antiga. */
  app.get('/api/empresas/:empresaId/obras/:obraId/orcamentos', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<OrcamentosDaObra> => {
      const obraId = idDaRota(request.params, 'obraId');
      const [daObra] = await tx
        .select({ id: obra.id, nome: obra.nome })
        .from(obra)
        .where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id)));
      if (!daObra) throw obraNaoEncontrada();

      const linhas = await tx
        .select({
          orc: orcamento,
          aprovadoPorNome: authUser.name,
          // Soma inteira feita no banco e devolvida como texto: nenhum número de ponto flutuante.
          totalCentavos: sql<string>`(
            select coalesce(sum(i.total_centavos), 0)::text
            from orcamento_item i
            where i.orcamento_id = ${orcamento.id} and i.empresa_id = ${orcamento.empresaId}
          )`,
        })
        .from(orcamento)
        .leftJoin(authUser, eq(authUser.id, orcamento.aprovadoPor))
        .where(and(eq(orcamento.obraId, obraId), eq(orcamento.empresaId, empresa.id)))
        .orderBy(desc(orcamento.revisao));

      const revisaoPorId = new Map(linhas.map((l) => [l.orc.id, l.orc.revisao]));
      return {
        obra: daObra,
        papel,
        revisoes: linhas.map((l) =>
          paraResumo(l.orc, {
            totalCentavos: l.totalCentavos,
            aprovadoPorNome: l.aprovadoPorNome,
            baseadoEmRevisao: l.orc.baseadoEmId ? (revisaoPorId.get(l.orc.baseadoEmId) ?? null) : null,
          }),
        ),
      };
    }),
  );

  /**
   * Cria um rascunho. É a primeira revisão (vazia) ou uma nova revisão copiada de outra:
   * por padrão da vigente, ou da revisão indicada em `baseadoEmId`. A vigente não é tocada.
   */
  app.post('/api/empresas/:empresaId/obras/:obraId/orcamentos', async (request, reply) => {
    const criado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const obraId = idDaRota(request.params, 'obraId');
      const { baseadoEmId } = orcamentoCriarSchema.parse(request.body ?? {});
      await travarObra(tx, empresa.id, obraId);

      const existentes = await tx
        .select({ id: orcamento.id, revisao: orcamento.revisao, status: orcamento.status })
        .from(orcamento)
        .where(and(eq(orcamento.obraId, obraId), eq(orcamento.empresaId, empresa.id)));

      if (existentes.some((e) => e.status === 'RASCUNHO')) {
        throw new ErroApp(409, 'RASCUNHO_EXISTENTE', 'Já existe um rascunho de orçamento para esta obra.');
      }

      const base = baseadoEmId
        ? existentes.find((e) => e.id === baseadoEmId)
        : existentes.find((e) => e.status === 'APROVADO');
      if (baseadoEmId && !base) throw orcamentoNaoEncontrado();

      const [novo] = await tx
        .insert(orcamento)
        .values({
          empresaId: empresa.id,
          obraId,
          revisao: Math.max(0, ...existentes.map((e) => e.revisao)) + 1,
          baseadoEmId: base?.id ?? null,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: orcamento.id });
      if (!novo) throw new Error('criação de orçamento não retornou linha');

      if (base) {
        const etapasBase = await tx
          .select()
          .from(orcamentoEtapa)
          .where(and(eq(orcamentoEtapa.orcamentoId, base.id), eq(orcamentoEtapa.empresaId, empresa.id)))
          .orderBy(asc(orcamentoEtapa.ordem));
        const itensBase = await tx
          .select()
          .from(orcamentoItem)
          .where(and(eq(orcamentoItem.orcamentoId, base.id), eq(orcamentoItem.empresaId, empresa.id)));

        for (const etapa of etapasBase) {
          const [copia] = await tx
            .insert(orcamentoEtapa)
            .values({ empresaId: empresa.id, orcamentoId: novo.id, ordem: etapa.ordem, nome: etapa.nome })
            .returning({ id: orcamentoEtapa.id });
          if (!copia) throw new Error('cópia de etapa não retornou linha');
          const itens = itensBase.filter((item) => item.etapaId === etapa.id);
          if (itens.length > 0) {
            await tx.insert(orcamentoItem).values(
              itens.map((item) => ({
                empresaId: empresa.id,
                orcamentoId: novo.id,
                etapaId: copia.id,
                ordem: item.ordem,
                descricao: item.descricao,
                unidade: item.unidade,
                quantidade: item.quantidade,
                precoUnitarioCentavos: item.precoUnitarioCentavos,
                totalCentavos: item.totalCentavos,
              })),
            );
          }
        }
      }

      return carregarDetalhe(tx, empresa.id, novo.id);
    });
    reply.status(201);
    return criado;
  });

  app.get('/api/empresas/:empresaId/orcamentos/:orcamentoId', (request) =>
    comEmpresa(request, ({ tx, empresa }) =>
      carregarDetalhe(tx, empresa.id, idDaRota(request.params, 'orcamentoId')),
    ),
  );

  /**
   * Salva o rascunho: troca etapas e itens pelos enviados, recalculando todos os totais.
   * A primeira escrita é a atualização condicional da linha do orçamento, que a trava até o
   * fim da transação; etapas e itens só são tocados depois. Assim, salvar e aprovar nunca se
   * intercalam: quem chega depois espera e encontra a versão ou a situação já mudada.
   */
  app.put('/api/empresas/:empresaId/orcamentos/:orcamentoId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const orcamentoId = idDaRota(request.params, 'orcamentoId');
      const dados = orcamentoSalvarSchema.parse(request.body);

      // Os totais são calculados aqui, com inteiros; valores enviados pelo cliente são ignorados.
      const etapas = dados.etapas.map((etapa) => ({
        nome: etapa.nome,
        itens: etapa.itens.map((item) => ({
          ...item,
          totalCentavos: totalDoItem(item.quantidade, item.precoUnitarioCentavos),
        })),
      }));
      const total = somar(etapas.flatMap((etapa) => etapa.itens.map((item) => item.totalCentavos)));
      if (total > TOTAL_MAXIMO_CENTAVOS) {
        throw new ErroApp(400, 'DADOS_INVALIDOS', 'O total do orçamento ultrapassa o limite suportado.');
      }

      // A atualização condicional é o controle de concorrência: só passa quem leu a versão atual.
      const [atualizado] = await tx
        .update(orcamento)
        .set({ versao: sql`${orcamento.versao} + 1`, atualizadoPor: usuario.id, atualizadoEm: sql`now()` })
        .where(
          and(
            eq(orcamento.id, orcamentoId),
            eq(orcamento.empresaId, empresa.id),
            eq(orcamento.status, 'RASCUNHO'),
            eq(orcamento.versao, dados.versao),
          ),
        )
        .returning({ id: orcamento.id });

      if (!atualizado) {
        const [atual] = await tx
          .select({ status: orcamento.status })
          .from(orcamento)
          .where(and(eq(orcamento.id, orcamentoId), eq(orcamento.empresaId, empresa.id)));
        if (!atual) throw orcamentoNaoEncontrado();
        throw atual.status === 'RASCUNHO' ? conflitoVersao() : naoEhRascunho();
      }

      await tx
        .delete(orcamentoEtapa)
        .where(and(eq(orcamentoEtapa.orcamentoId, orcamentoId), eq(orcamentoEtapa.empresaId, empresa.id)));

      for (const [indiceEtapa, etapa] of etapas.entries()) {
        const [criada] = await tx
          .insert(orcamentoEtapa)
          .values({ empresaId: empresa.id, orcamentoId, ordem: indiceEtapa + 1, nome: etapa.nome })
          .returning({ id: orcamentoEtapa.id });
        if (!criada) throw new Error('inclusão de etapa não retornou linha');
        if (etapa.itens.length > 0) {
          await tx.insert(orcamentoItem).values(
            etapa.itens.map((item, indiceItem) => ({
              empresaId: empresa.id,
              orcamentoId,
              etapaId: criada.id,
              ordem: indiceItem + 1,
              descricao: item.descricao,
              unidade: item.unidade,
              quantidade: item.quantidade,
              precoUnitarioCentavos: BigInt(item.precoUnitarioCentavos),
              totalCentavos: item.totalCentavos,
            })),
          );
        }
      }

      return carregarDetalhe(tx, empresa.id, orcamentoId);
    }),
  );

  /**
   * Aprova o rascunho. Na mesma transação: a vigente anterior passa a SUBSTITUIDO e o rascunho
   * passa a APROVADO, com responsável e data. Se qualquer passo falhar, nada muda.
   */
  app.post('/api/empresas/:empresaId/orcamentos/:orcamentoId/aprovar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const orcamentoId = idDaRota(request.params, 'orcamentoId');
      const { versao } = orcamentoAprovarSchema.parse(request.body);

      const [alvo] = await tx
        .select({ obraId: orcamento.obraId })
        .from(orcamento)
        .where(and(eq(orcamento.id, orcamentoId), eq(orcamento.empresaId, empresa.id)));
      if (!alvo) throw orcamentoNaoEncontrado();

      await travarObra(tx, empresa.id, alvo.obraId);

      // Ordem das travas, sempre a mesma: primeiro a obra, depois a linha do orçamento.
      // A releitura trava a linha (FOR UPDATE): se um salvamento concorrente estiver em
      // andamento, a aprovação espera ele terminar e só então lê situação e versão, já
      // atualizadas. Daqui até o fim da transação ninguém mais altera esta revisão.
      const [atual] = await tx
        .select({ status: orcamento.status, versao: orcamento.versao })
        .from(orcamento)
        .where(and(eq(orcamento.id, orcamentoId), eq(orcamento.empresaId, empresa.id)))
        .for('update');
      if (!atual) throw orcamentoNaoEncontrado();
      if (atual.status !== 'RASCUNHO') throw naoEhRascunho();
      if (atual.versao !== versao) throw conflitoVersao();

      const [conteudo] = await tx
        .select({ itens: sql<number>`count(*)::int` })
        .from(orcamentoItem)
        .where(and(eq(orcamentoItem.orcamentoId, orcamentoId), eq(orcamentoItem.empresaId, empresa.id)));
      if (!conteudo || conteudo.itens === 0) {
        throw new ErroApp(409, 'ORCAMENTO_VAZIO', 'Inclua pelo menos um item antes de aprovar o orçamento.');
      }

      await tx
        .update(orcamento)
        .set({ status: 'SUBSTITUIDO', substituidoEm: sql`now()` })
        .where(
          and(eq(orcamento.obraId, alvo.obraId), eq(orcamento.empresaId, empresa.id), eq(orcamento.status, 'APROVADO')),
        );

      const aprovados = await tx
        .update(orcamento)
        .set({
          status: 'APROVADO',
          aprovadoPor: usuario.id,
          aprovadoEm: sql`now()`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
          versao: sql`${orcamento.versao} + 1`,
        })
        .where(
          and(
            eq(orcamento.id, orcamentoId),
            eq(orcamento.empresaId, empresa.id),
            eq(orcamento.status, 'RASCUNHO'),
            eq(orcamento.versao, versao),
          ),
        )
        .returning({ id: orcamento.id });
      // A atualização final repete as condições (rascunho e versão pedida). Se não alterar
      // exatamente uma linha, a transação inteira é desfeita, inclusive a substituição da
      // vigente anterior feita logo acima.
      if (aprovados.length !== 1) throw conflitoVersao();

      return carregarDetalhe(tx, empresa.id, orcamentoId);
    }),
  );
}
