import { defineConfig } from '@playwright/test';

// O teste de interface sobe API e interface próprias, em portas separadas das de
// desenvolvimento, e usa o banco de testes (gestao_obras_test). Nada é simulado.
const PORTA_API = 3334;
const PORTA_WEB = 5174;
const ORIGEM = `http://localhost:${PORTA_WEB}`;

const ambiente = {
  DB_NAME: 'gestao_obras_test',
  API_PORT: String(PORTA_API),
  WEB_PORT: String(PORTA_WEB),
  WEB_ORIGIN: ORIGEM,
  // E-mails gravados em arquivo, dentro de test-results: nenhuma mensagem real sai.
  EMAIL_TRANSPORTE: 'arquivo',
  EMAIL_CAPTURA_DIR: 'test-results/emails',
};

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  outputDir: 'test-results',
  use: {
    baseURL: ORIGEM,
    // Usa o Microsoft Edge já instalado no Windows, sem baixar outro navegador.
    channel: 'msedge',
    locale: 'pt-BR',
    colorScheme: 'light',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'npm run migrate -w @gestao-obras/api && npx tsx apps/api/src/server.ts',
      url: `http://127.0.0.1:${PORTA_API}/api/saude`,
      env: ambiente,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: 'npm run dev -w @gestao-obras/web',
      url: ORIGEM,
      env: ambiente,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
