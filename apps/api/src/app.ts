import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { sql } from 'drizzle-orm';
import { ZodError } from 'zod';
import { auth } from './auth';
import { config } from './config';
import { db } from './db/client';
import { ErroApp } from './erros';
import { servirInterface } from './interface';
import { opcoesDeRegistro } from './registros';
import { rotasAcessos } from './rotas/acessos';
import { rotasCompras } from './rotas/compras';
import { rotasContratos } from './rotas/contratos';
import { rotasEmpresas } from './rotas/empresas';
import { rotasFinanceiro } from './rotas/financeiro';
import { rotasFornecedores } from './rotas/fornecedores';
import { rotasObras } from './rotas/obras';
import { rotasOrcamentos } from './rotas/orcamentos';
import { rotasPedidos } from './rotas/pedidos';
import { rotasVendas } from './rotas/vendas';

const METODOS_SEGUROS = new Set(['GET', 'HEAD', 'OPTIONS']);

function codigoPostgres(erro: unknown): string | undefined {
  let atual: unknown = erro;
  for (let i = 0; i < 4 && atual && typeof atual === 'object'; i++) {
    const codigo = (atual as { code?: unknown }).code;
    if (typeof codigo === 'string' && /^[0-9A-Z]{5}$/.test(codigo)) return codigo;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

export interface OpcoesApp {
  /** Destino dos registros. Usado pelos testes para ligar o logger e examinar a saída. */
  destinoRegistros?: { write(linha: string): void };
}

export async function criarApp(opcoes: OpcoesApp = {}): Promise<FastifyInstance> {
  const registrar = !config.teste || opcoes.destinoRegistros !== undefined;
  const registro: FastifyServerOptions['logger'] = registrar
      ? ({
          level: 'info',
          // Sem tokens nos registros: URL, mensagens e erros passam por src/registros.ts.
          ...opcoesDeRegistro,
          redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers.referer'],
          ...(opcoes.destinoRegistros ? { stream: opcoes.destinoRegistros } : {}),
        } as FastifyServerOptions['logger'])
      : false;
  const app = Fastify({
    logger: registro,
    bodyLimit: 256 * 1024,
    // Atrás do proxy HTTPS, o endereço e o protocolo do cliente vêm dos cabeçalhos do proxy.
    trustProxy: config.confiarProxy,
  });

  // Defesa contra CSRF nas rotas próprias: toda alteração precisa vir da origem da interface.
  // (As rotas /api/auth/* têm a verificação de origem da própria biblioteca.)
  app.addHook('onRequest', async (request) => {
    if (METODOS_SEGUROS.has(request.method) || request.url.startsWith('/api/auth/')) return;
    if (request.headers.origin !== config.webOrigin) {
      throw new ErroApp(403, 'ORIGEM_NAO_PERMITIDA', 'Origem da requisição não permitida.');
    }
  });

  app.setErrorHandler((erro: unknown, request, reply) => {
    if (erro instanceof ErroApp) {
      return reply.status(erro.status).send({ codigo: erro.codigo, mensagem: erro.message });
    }
    if (erro instanceof ZodError) {
      return reply.status(400).send({
        codigo: 'DADOS_INVALIDOS',
        mensagem: 'Confira os campos informados.',
        campos: erro.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })),
      });
    }
    const codigoBanco = codigoPostgres(erro);
    if (codigoBanco === '23505') {
      return reply.status(409).send({ codigo: 'DUPLICADO', mensagem: 'Já existe um registro com esses dados.' });
    }
    // Segunda linha de defesa: valor recusado pelo banco (classe 22) ou por uma restrição
    // CHECK é erro de dados, não falha interna.
    if (codigoBanco?.startsWith('22') || codigoBanco === '23514') {
      request.log.warn({ err: erro }, 'dados recusados pelo banco');
      return reply.status(400).send({ codigo: 'DADOS_INVALIDOS', mensagem: 'Confira os campos informados.' });
    }
    const status = (erro as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.status(status).send({ codigo: 'REQUISICAO_INVALIDA', mensagem: 'Requisição inválida.' });
    }
    request.log.error({ err: erro }, 'erro não tratado');
    return reply.status(500).send({ codigo: 'ERRO_INTERNO', mensagem: 'Erro interno. Tente novamente.' });
  });

  if (!config.webDist) {
    app.setNotFoundHandler((_request, reply) => reply.status(404).send({ codigo: 'ROTA_NAO_ENCONTRADA', mensagem: 'Rota não encontrada.' }));
  }

  // A confirmação de e-mail passa só por /api/conta/confirmar-email, que garante o uso único
  // do link. O caminho direto da biblioteca (que aceitaria o mesmo token outra vez) fica fechado.
  app.all('/api/auth/verify-email', (_request, reply) => reply.status(404).send({ codigo: 'ROTA_NAO_ENCONTRADA', mensagem: 'Rota não encontrada.' }));

  // Better Auth: cadastro, login, logout, sessão, pedido e redefinição de senha.
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      const url = new URL(request.url, config.authBaseUrl);
      const headers = new Headers();
      for (const [nome, valor] of Object.entries(request.headers)) {
        if (valor !== undefined) headers.append(nome, Array.isArray(valor) ? valor.join(', ') : valor);
      }
      const temCorpo = request.method !== 'GET' && request.body !== undefined && request.body !== null;
      const resposta = await auth.handler(
        new Request(url, {
          method: request.method,
          headers,
          body: temCorpo ? JSON.stringify(request.body) : undefined,
        }),
      );
      reply.status(resposta.status);
      resposta.headers.forEach((valor, nome) => {
        if (nome.toLowerCase() !== 'set-cookie') reply.header(nome, valor);
      });
      const cookies = resposta.headers.getSetCookie();
      if (cookies.length > 0) reply.header('set-cookie', cookies);
      return reply.send(resposta.body ? await resposta.text() : null);
    },
  });

  app.get('/api/saude', async () => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });

  await app.register(rotasEmpresas);
  await app.register(rotasObras);
  await app.register(rotasOrcamentos);
  await app.register(rotasFornecedores);
  await app.register(rotasCompras);
  await app.register(rotasPedidos);
  await app.register(rotasFinanceiro);
  await app.register(rotasContratos);
  await app.register(rotasVendas);
  await app.register(rotasAcessos);

  // Em produção a própria API entrega a interface compilada (um só serviço atrás do proxy).
  if (config.webDist) servirInterface(app, config.webDist);

  return app;
}
