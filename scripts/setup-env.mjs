// Gera o arquivo .env local com segredos aleatórios. Nunca sobrescreve um .env existente
// e nunca imprime os valores gerados.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destino = resolve(raiz, '.env');

if (existsSync(destino)) {
  console.log('.env já existe; nada foi alterado.');
  process.exit(0);
}

const segredo = (bytes) => randomBytes(bytes).toString('hex');

const conteudo = [
  'POSTGRES_PORT=54329',
  `POSTGRES_SUPERUSER_PASSWORD=${segredo(24)}`,
  `DB_MIGRATOR_PASSWORD=${segredo(24)}`,
  `DB_APP_PASSWORD=${segredo(24)}`,
  'API_PORT=3333',
  'WEB_PORT=5173',
  'WEB_ORIGIN=http://localhost:5173',
  `BETTER_AUTH_SECRET=${segredo(32)}`,
  '',
].join('\n');

writeFileSync(destino, conteudo, { mode: 0o600 });
console.log('.env criado com segredos aleatórios (valores não exibidos).');
