import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../src/config';

export const ORIGEM = config.webOrigin;

// Dados fictícios: e-mails em domínio reservado para exemplos e senha gerada a cada execução.
export const novoEmail = (prefixo: string) => `${prefixo}.${randomUUID().slice(0, 8)}@exemplo.test`;
export const novaSenha = () => `Teste-${randomUUID()}`;

export interface Sessao {
  cookie: string;
  email: string;
  senha: string;
}

function cookieDaResposta(resposta: { cookies: { name: string; value: string }[] }): string {
  return resposta.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

export async function cadastrar(app: FastifyInstance, nome: string): Promise<Sessao> {
  const email = novoEmail(nome.toLowerCase());
  const senha = novaSenha();
  const resposta = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { origin: ORIGEM },
    payload: { name: nome, email, password: senha },
  });
  if (resposta.statusCode !== 200) throw new Error(`cadastro falhou: ${resposta.statusCode} ${resposta.body}`);
  return { cookie: cookieDaResposta(resposta), email, senha };
}

export async function entrar(app: FastifyInstance, email: string, senha: string) {
  const resposta = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { origin: ORIGEM },
    payload: { email, password: senha },
  });
  return { resposta, cookie: cookieDaResposta(resposta) };
}

interface Pedido {
  cookie?: string;
  payload?: unknown;
  origem?: string | null;
}

export function pedir(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT', url: string, pedido: Pedido = {}) {
  const headers: Record<string, string> = {};
  if (pedido.cookie) headers.cookie = pedido.cookie;
  if (pedido.origem !== null) headers.origin = pedido.origem ?? ORIGEM;
  return app.inject({ method, url, headers, payload: pedido.payload as object | undefined });
}

export async function criarEmpresa(app: FastifyInstance, cookie: string, nome: string): Promise<string> {
  const resposta = await pedir(app, 'POST', '/api/empresas', { cookie, payload: { nome } });
  if (resposta.statusCode !== 201) throw new Error(`criar empresa falhou: ${resposta.statusCode} ${resposta.body}`);
  return (resposta.json() as { id: string }).id;
}

/** Vincula um usuário a uma empresa direto no banco (ainda não existe convite pela API). */
export async function adicionarMembro(empresaId: string, usuarioId: string, papel: 'ADMIN' | 'MEMBRO'): Promise<void> {
  const { default: pg } = await import('pg');
  const cliente = new pg.Client({ connectionString: config.urlMigrador() });
  await cliente.connect();
  try {
    await cliente.query('insert into membro (empresa_id, usuario_id, papel) values ($1, $2, $3)', [
      empresaId,
      usuarioId,
      papel,
    ]);
  } finally {
    await cliente.end();
  }
}
