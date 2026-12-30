import type { PapelMembro } from '@gestao-obras/contracts';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auth } from './auth';
import { comContexto, type Transacao } from './db/client';
import { empresa, membro } from './db/schema';
import { empresaNaoEncontrada, ErroApp, naoAutenticado } from './erros';

export interface UsuarioSessao {
  id: string;
  nome: string;
  email: string;
}

/** Exige sessão válida; caso contrário responde 401. */
export async function exigirSessao(request: FastifyRequest): Promise<UsuarioSessao> {
  const sessao = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  if (!sessao) throw naoAutenticado();
  return { id: sessao.user.id, nome: sessao.user.name, email: sessao.user.email };
}

export interface ContextoEmpresa {
  tx: Transacao;
  usuario: UsuarioSessao;
  empresa: { id: string; nome: string };
  papel: PapelMembro;
}

/** Criar, editar e aprovar são exclusivos de ADMIN; MEMBRO apenas consulta. */
export function exigirAdmin(papel: PapelMembro): void {
  if (papel !== 'ADMIN') {
    throw new ErroApp(403, 'SEM_PERMISSAO', 'Somente administradores da empresa podem fazer esta alteração.');
  }
}

const uuid = z.uuid();

/**
 * Porta de entrada de toda rota de empresa. Em ordem:
 *   1. exige sessão;
 *   2. abre a transação com o contexto de RLS (usuário + empresa pedida);
 *   3. confirma, na API, o vínculo do usuário com a empresa;
 *   4. só então executa a regra da rota, na mesma transação.
 * Sem vínculo, responde 404 (igual a empresa inexistente).
 */
export async function comEmpresa<T>(
  request: FastifyRequest,
  fn: (contexto: ContextoEmpresa) => Promise<T>,
): Promise<T> {
  const usuario = await exigirSessao(request);
  const empresaId = uuid.safeParse((request.params as { empresaId?: unknown }).empresaId);
  if (!empresaId.success) throw empresaNaoEncontrada();

  return comContexto({ usuarioId: usuario.id, empresaId: empresaId.data }, async (tx) => {
    const [vinculo] = await tx
      .select({ papel: membro.papel, nome: empresa.nome })
      .from(membro)
      .innerJoin(empresa, eq(empresa.id, membro.empresaId))
      .where(and(eq(membro.empresaId, empresaId.data), eq(membro.usuarioId, usuario.id)));
    if (!vinculo) throw empresaNaoEncontrada();

    return fn({ tx, usuario, empresa: { id: empresaId.data, nome: vinculo.nome }, papel: vinculo.papel });
  });
}
