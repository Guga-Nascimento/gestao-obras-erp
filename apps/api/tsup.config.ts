import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts', 'src/db/migrate.ts'],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  clean: true,
  sourcemap: true,
  // O pacote de contratos é código-fonte TypeScript do workspace: entra no bundle.
  noExternal: [/^@gestao-obras\//],
});
