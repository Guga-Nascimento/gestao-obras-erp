import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { config } from '../config';
import * as schema from './schema';

/** Pool da aplicação: conecta sempre como gestao_app (sujeito a RLS). */
export const pool = new pg.Pool({ connectionString: config.urlApp, max: 5 });

export const db = drizzle(pool, { schema });

export type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface Contexto {
  usuarioId: string;
  empresaId?: string;
}

/**
 * Executa `fn` em uma transação com o contexto de segurança definido. As políticas de RLS
 * leem `app.usuario_id` e `app.empresa_id`; os valores valem só até o fim da transação,
 * portanto não vazam para outra requisição que reutilize a conexão do pool.
 */
export async function comContexto<T>(contexto: Contexto, fn: (tx: Transacao) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.usuario_id', ${contexto.usuarioId}, true),
                 set_config('app.empresa_id', ${contexto.empresaId ?? ''}, true)`,
    );
    return fn(tx);
  });
}
