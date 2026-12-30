import { empresaCriarSchema, type EmpresaDoUsuario, type Me } from '@gestao-obras/contracts';
import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { comContexto, type Transacao } from '../db/client';
import { empresa, membro } from '../db/schema';
import { exigirSessao } from '../seguranca';

async function empresasDoUsuario(tx: Transacao, usuarioId: string): Promise<EmpresaDoUsuario[]> {
  return tx
    .select({ id: empresa.id, nome: empresa.nome, papel: membro.papel })
    .from(membro)
    .innerJoin(empresa, eq(empresa.id, membro.empresaId))
    .where(eq(membro.usuarioId, usuarioId))
    .orderBy(asc(empresa.nome));
}

export async function rotasEmpresas(app: FastifyInstance): Promise<void> {
  /** Usuário da sessão e as empresas às quais ele pertence. */
  app.get('/api/me', async (request): Promise<Me> => {
    const usuario = await exigirSessao(request);
    const empresas = await comContexto({ usuarioId: usuario.id }, (tx) => empresasDoUsuario(tx, usuario.id));
    return { usuario, empresas };
  });

  /** Cria a empresa e vincula o criador como ADMIN, de forma atômica (função criar_empresa). */
  app.post('/api/empresas', async (request, reply): Promise<EmpresaDoUsuario> => {
    const usuario = await exigirSessao(request);
    const dados = empresaCriarSchema.parse(request.body);

    const criada = await comContexto({ usuarioId: usuario.id }, async (tx) => {
      const resultado = await tx.execute<{ id: string }>(sql`select criar_empresa(${dados.nome}) as id`);
      const id = resultado.rows[0]?.id;
      if (!id) throw new Error('criar_empresa não retornou identificador');
      return id;
    });

    reply.status(201);
    return { id: criada, nome: dados.nome, papel: 'ADMIN' };
  });
}
