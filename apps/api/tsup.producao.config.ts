import { defineConfig } from 'tsup';

/**
 * Build da imagem de produção: as dependências entram no próprio pacote, para que a
 * imagem final não carregue node_modules (nem pacotes de desenvolvimento por engano).
 * Só a extensão nativa opcional do driver do PostgreSQL fica de fora: ela nunca é usada.
 */
export default defineConfig({
  entry: ['src/server.ts', 'src/db/migrate.ts'],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  clean: true,
  sourcemap: false,
  minify: false,
  noExternal: [/.*/],
  external: ['pg-native'],
  // Módulos CommonJS empacotados em ESM ainda chamam require() para módulos do Node.
  banner: { js: "import { createRequire as __criarRequire } from 'node:module'; const require = __criarRequire(import.meta.url);" },
});
