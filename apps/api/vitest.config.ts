import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['testes/**/*.test.ts'],
    globalSetup: ['testes/preparar-banco.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Os testes usam sempre o banco isolado de testes, nunca o de desenvolvimento.
    env: { DB_NAME: 'gestao_obras_test', NODE_ENV: 'test' },
  },
});
