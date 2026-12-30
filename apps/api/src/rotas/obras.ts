import {
  obraAtualizarSchema,
  obraCriarSchema,
  STATUS_OBRA,
  TIPOS_OBRA,
  type Obra,
  type Painel,
  type StatusObra,
  type TipoObra,
} from '@gestao-obras/contracts';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { membro, obra } from '../db/schema';
import { ErroApp, obraNaoEncontrada } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';

type LinhaObra = typeof obra.$inferSelect;

function paraObra(linha: LinhaObra): Obra {
  return {
    id: linha.id,
    empresaId: linha.empresaId,
    nome: linha.nome,
    codigo: linha.codigo,
    tipo: linha.tipo,
    status: linha.status,
    clienteNome: linha.clienteNome,
    endereco: linha.endereco,
    cidade: linha.cidade,
    uf: linha.uf,
    dataInicio: linha.dataInicio,
    dataPrevisaoTermino: linha.dataPrevisaoTermino,
    descricao: linha.descricao,
    versao: linha.versao,
    criadoEm: linha.criadoEm.toISOString(),
    atualizadoEm: linha.atualizadoEm.toISOString(),
  };
}

const uuid = z.uuid();

function obraIdDaRota(params: unknown): string {
  const id = uuid.safeParse((params as { obraId?: unknown }).obraId);
  if (!id.success) throw obraNaoEncontrada();
  return id.data;
}

/** O nome do cliente só faz sentido em obra executada para cliente. */
const clienteParaTipo = (tipo: TipoObra, clienteNome: string | null) =>
  tipo === 'EXECUCAO_CLIENTE' ? clienteNome : null;

const zerado = <T extends string>(chaves: readonly T[]) =>
  Object.fromEntries(chaves.map((c) => [c, 0])) as Record<T, number>;

export async function rotasObras(app: FastifyInstance): Promise<void> {
  // Toda consulta filtra por empresa explicitamente; o RLS repete a mesma restrição no banco.

  app.get('/api/empresas/:empresaId/painel', (request) =>
    comEmpresa(request, async ({ tx, empresa }): Promise<Painel> => {
      const grupos = await tx
        .select({ tipo: obra.tipo, status: obra.status, total: count() })
        .from(obra)
        .where(eq(obra.empresaId, empresa.id))
        .groupBy(obra.tipo, obra.status);

      const porTipo = zerado<TipoObra>(TIPOS_OBRA);
      const porStatus = zerado<StatusObra>(STATUS_OBRA);
      let totalObras = 0;
      for (const g of grupos) {
        porTipo[g.tipo] += g.total;
        porStatus[g.status] += g.total;
        totalObras += g.total;
      }

      const [membros] = await tx.select({ total: count() }).from(membro).where(eq(membro.empresaId, empresa.id));

      const recentes = await tx
        .select()
        .from(obra)
        .where(eq(obra.empresaId, empresa.id))
        .orderBy(desc(obra.atualizadoEm))
        .limit(5);

      return {
        empresa,
        totalObras,
        porTipo,
        porStatus,
        membros: membros?.total ?? 0,
        recentes: recentes.map(paraObra),
      };
    }),
  );

  app.get('/api/empresas/:empresaId/obras', (request) =>
    comEmpresa(request, async ({ tx, empresa }) => {
      const linhas = await tx.select().from(obra).where(eq(obra.empresaId, empresa.id)).orderBy(desc(obra.atualizadoEm));
      return { obras: linhas.map(paraObra) };
    }),
  );

  app.post('/api/empresas/:empresaId/obras', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const dados = obraCriarSchema.parse(request.body);
      const [linha] = await tx
        .insert(obra)
        .values({
          ...dados,
          clienteNome: clienteParaTipo(dados.tipo, dados.clienteNome),
          empresaId: empresa.id,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning();
      if (!linha) throw new Error('inserção de obra não retornou linha');
      return paraObra(linha);
    });
    reply.status(201);
    return criada;
  });

  app.get('/api/empresas/:empresaId/obras/:obraId', (request) =>
    comEmpresa(request, async ({ tx, empresa }) => {
      const obraId = obraIdDaRota(request.params);
      const [linha] = await tx
        .select()
        .from(obra)
        .where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id)));
      if (!linha) throw obraNaoEncontrada();
      return paraObra(linha);
    }),
  );

  app.put('/api/empresas/:empresaId/obras/:obraId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const obraId = obraIdDaRota(request.params);
      const { versao, ...dados } = obraAtualizarSchema.parse(request.body);

      const [atual] = await tx
        .select({ tipo: obra.tipo, versao: obra.versao })
        .from(obra)
        .where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id)));
      if (!atual) throw obraNaoEncontrada();

      const conflito = () =>
        new ErroApp(409, 'VERSAO_DESATUALIZADA', 'A obra foi alterada por outra pessoa. Recarregue e tente novamente.');
      if (atual.versao !== versao) throw conflito();

      const [linha] = await tx
        .update(obra)
        .set({
          ...dados,
          clienteNome: clienteParaTipo(atual.tipo, dados.clienteNome),
          versao: sql`${obra.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id), eq(obra.versao, versao)))
        .returning();
      if (!linha) throw conflito();
      return paraObra(linha);
    }),
  );
}
