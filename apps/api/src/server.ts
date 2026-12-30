import { criarApp } from './app';
import { config } from './config';
import { pool } from './db/client';

const app = await criarApp();

async function encerrar(): Promise<void> {
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void encerrar());
process.on('SIGTERM', () => void encerrar());

await app.listen({ host: config.apiHost, port: config.apiPorta });
