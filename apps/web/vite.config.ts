import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Lê apenas as portas do .env da raiz; nenhum segredo é exposto à interface.
const arquivoEnv = resolve(import.meta.dirname, '../../.env');
if (existsSync(arquivoEnv)) process.loadEnvFile(arquivoEnv);

const portaWeb = Number(process.env.WEB_PORT ?? 5173);
const portaApi = Number(process.env.API_PORT ?? 3333);

export default defineConfig({
  plugins: [react()],
  server: {
    host: 'localhost',
    port: portaWeb,
    strictPort: true,
    // A interface fala com a API na mesma origem (/api), então o cookie de sessão
    // é de primeira parte e não há CORS.
    proxy: {
      '/api': { target: `http://127.0.0.1:${portaApi}`, changeOrigin: false },
    },
  },
});
