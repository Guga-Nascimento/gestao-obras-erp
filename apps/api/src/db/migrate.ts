import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { config } from '../config';

// Tanto src/db/migrate.ts quanto dist/db/migrate.js resolvem para apps/api/drizzle.
const pastaMigracoes = resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/** Aplica as migrações pendentes no banco configurado, usando o papel de migração. */
export async function migrar(): Promise<void> {
  const cliente = new pg.Client({ connectionString: config.urlMigrador() });
  await cliente.connect();
  try {
    await migrate(drizzle(cliente), { migrationsFolder: pastaMigracoes });
  } finally {
    await cliente.end();
  }
}

const executadoDireto = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (executadoDireto) {
  await migrar();
  console.log(`Migrações aplicadas no banco "${config.bancoNome}".`);
}
