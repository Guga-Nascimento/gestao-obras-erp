import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const CABECALHOS_DE_SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

/**
 * Entrega a interface já compilada (pasta `dist` do Vite). Usado só em produção, para que
 * um único serviço fique atrás do proxy HTTPS. Somente leitura, sem listagem de pastas e sem
 * sair da pasta informada. Rotas desconhecidas fora de /api recebem o index.html, porque a
 * navegação é feita pela própria interface.
 */
export function servirInterface(app: FastifyInstance, pasta: string): void {
  const raiz = resolve(pasta);
  const indice = resolve(raiz, 'index.html');
  if (!existsSync(indice)) throw new Error(`WEB_DIST não contém index.html: ${raiz}`);

  const enviar = (reply: FastifyReply, arquivo: string, cache: string) =>
    reply
      .headers({ ...CABECALHOS_DE_SEGURANCA, 'Content-Type': TIPOS[extname(arquivo).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': cache })
      .send(createReadStream(arquivo));

  app.setNotFoundHandler((request, reply) => {
    const caminho = request.url.split('?')[0] ?? '/';
    if (caminho.startsWith('/api/') || caminho === '/api' || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return reply.status(404).send({ codigo: 'ROTA_NAO_ENCONTRADA', mensagem: 'Rota não encontrada.' });
    }
    let relativo: string;
    try {
      relativo = decodeURIComponent(caminho);
    } catch {
      return reply.status(400).send({ codigo: 'REQUISICAO_INVALIDA', mensagem: 'Requisição inválida.' });
    }
    const arquivo = resolve(raiz, `.${relativo}`);
    // Nunca fora da pasta da interface.
    const dentro = arquivo === raiz || arquivo.startsWith(raiz + sep);
    if (dentro && !relativo.includes('\0') && existsSync(arquivo) && statSync(arquivo).isFile()) {
      // Arquivos com resumo no nome (pasta assets) nunca mudam; o restante é sempre revalidado.
      return enviar(reply, arquivo, relativo.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    }
    // Arquivo estático inexistente não vira página.
    if (extname(relativo) !== '') return reply.status(404).send({ codigo: 'ROTA_NAO_ENCONTRADA', mensagem: 'Rota não encontrada.' });
    return enviar(reply, indice, 'no-cache');
  });
}
