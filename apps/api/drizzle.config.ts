import { defineConfig } from 'drizzle-kit';

// Usado apenas para gerar arquivos de migração a partir do esquema (sem conexão com o banco).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
