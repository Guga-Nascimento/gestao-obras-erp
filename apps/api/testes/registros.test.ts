// Registros (logs) da API sem tokens. O logger é ligado e a saída é capturada em memória.
// Parte 1: tokens fictícios em todas as formas de URL que carregam token.
// Parte 2: os fluxos reais de confirmação, recuperação e convite, com os tokens que eles geram.
import type { AcessosDaEmpresa } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { pool } from '../src/db/client';
import { caixaDeSaida } from '../src/email';
import { cadastrar, criarEmpresa, novaSenha, novoEmail, ORIGEM, pedir, type Sessao } from './apoio';

let app: FastifyInstance;
const linhas: string[] = [];
const registros = () => linhas.join('');
const registrosComo = () => linhas.map((l) => JSON.parse(l) as Record<string, unknown>);

// Tokens fictícios, com formatos parecidos com os reais (base64url longo, JWT e hexadecimal).
const FICTICIOS = {
  senha: 'FicticioSenhaTokenAbc123',
  confirmacao: 'eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImZpY3RpY2lvQGV4ZW1wbG8udGVzdCJ9.FicticiaAssinaturaXyz987',
  convite: 'FicticioConviteTokenQ7wErTyUiOpAsDfGhJkL0123',
  conviteApi: 'FicticioConviteApiZx9cVbNm8LkJhGfDsA7654321',
  callback: 'FicticioCallbackToken55555',
  decodificado: 'FicticioMalCodificado4444',
  hexa: 'ab'.repeat(32),
};

async function chamar(metodo: 'GET' | 'POST', url: string, payload?: object) {
  return app.inject({ method: metodo, url, headers: { origin: ORIGEM }, payload });
}

beforeAll(async () => {
  app = await criarApp({ destinoRegistros: { write: (linha) => void linhas.push(linha) } });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('registros sem tokens', () => {
  it('URLs da interface e da API com token na consulta ou no caminho não expõem o token', async () => {
    linhas.length = 0;
    const respostas = [
      await chamar('GET', `/redefinir-senha?token=${FICTICIOS.senha}`),
      await chamar('GET', `/confirmar-email?token=${encodeURIComponent(FICTICIOS.confirmacao)}`),
      await chamar('GET', `/convite/${FICTICIOS.convite}`),
      await chamar('GET', `/api/convites/${FICTICIOS.conviteApi}`),
      await chamar('POST', `/api/convites/${FICTICIOS.conviteApi}/aceitar`, {}),
      await chamar('GET', `/api/auth/reset-password/${FICTICIOS.senha}?callbackURL=%2Fredefinir-senha`),
      await chamar('GET', `/api/auth/verify-email?token=${encodeURIComponent(FICTICIOS.confirmacao)}&callbackURL=%2F`),
      await chamar('GET', `/qualquer?Token=${FICTICIOS.callback}&outro=1`),
      await chamar('GET', `/api/nao-existe/${FICTICIOS.hexa}`),
      // Codificação inválida no caminho: o erro de URL também não pode vazar o token.
      await chamar('GET', `/convite/%E0%A4%A${FICTICIOS.decodificado}`),
    ];
    expect(respostas.every((r) => r.statusCode >= 200)).toBe(true);
    const saida = registros();
    expect(saida.length).toBeGreaterThan(0);

    for (const token of Object.values(FICTICIOS)) expect(saida, token).not.toContain(token);
    // Também não sobra a parte central do JWT.
    expect(saida).not.toContain(FICTICIOS.confirmacao.split('.')[1]);

    // O que serve para diagnóstico continua lá: método, caminho reconhecível, status e id da requisição.
    const entradas = registrosComo();
    const pedidos = entradas.filter((e) => e.msg === 'incoming request');
    const concluidos = entradas.filter((e) => e.msg === 'request completed');
    expect(pedidos).toHaveLength(respostas.length);
    expect(concluidos).toHaveLength(respostas.length);
    const urls = pedidos.map((e) => (e.req as { url: string }).url);
    expect(urls.slice(0, 9)).toEqual([
      '/redefinir-senha?token=[REMOVIDO]',
      '/confirmar-email?token=[REMOVIDO]',
      '/convite/[REMOVIDO]',
      '/api/convites/[REMOVIDO]',
      '/api/convites/[REMOVIDO]/aceitar',
      '/api/auth/reset-password/[REMOVIDO]?callbackURL=%2Fredefinir-senha',
      '/api/auth/verify-email?token=[REMOVIDO]&callbackURL=%2F',
      '/qualquer?Token=[REMOVIDO]&outro=1',
      '/api/nao-existe/[REMOVIDO]',
    ]);
    for (const e of pedidos) {
      expect(e.reqId).toBeTruthy();
      expect((e.req as { method: string }).method).toMatch(/^(GET|POST)$/);
    }
    for (const e of concluidos) {
      expect(e.reqId).toBeTruthy();
      expect(typeof (e.res as { statusCode: number }).statusCode).toBe('number');
      expect(typeof e.responseTime).toBe('number');
    }
    // Cada pedido e a sua conclusão continuam ligados pelo mesmo identificador.
    expect(new Set(pedidos.map((e) => e.reqId))).toEqual(new Set(concluidos.map((e) => e.reqId)));
  });

  it('registros de erro também saem sem tokens, com tipo e mensagem úteis', async () => {
    linhas.length = 0;
    app.log.error({ err: new Error(`falha ao chamar /redefinir-senha?token=${FICTICIOS.senha} e /convite/${FICTICIOS.convite}`) }, 'erro de teste');
    app.log.warn(`aviso com o link ${'https://obras.exemplo.test'}/confirmar-email?token=${FICTICIOS.confirmacao}`);
    app.log.info({ link: `/api/convites/${FICTICIOS.conviteApi}/aceitar` }, 'objeto com link');
    const saida = registros();
    for (const token of Object.values(FICTICIOS)) expect(saida, token).not.toContain(token);
    const [erro, aviso, objeto] = registrosComo();
    expect(erro).toMatchObject({ level: 50, msg: 'erro de teste', err: { type: 'Error' } });
    expect((erro?.err as { message: string }).message).toBe('falha ao chamar /redefinir-senha?token=[REMOVIDO] e /convite/[REMOVIDO]');
    expect((erro?.err as { stack: string }).stack).toContain('Error: falha ao chamar /redefinir-senha?token=[REMOVIDO]');
    expect(aviso?.msg).toBe('aviso com o link https://obras.exemplo.test/confirmar-email?token=[REMOVIDO]');
    expect(objeto?.link).toBe('/api/convites/[REMOVIDO]/aceitar');
  });

  it('fluxos de confirmação, recuperação de senha e convite funcionam e os tokens reais não vão para os registros', async () => {
    linhas.length = 0;
    const tokenDe = (texto?: string) => decodeURIComponent(/token=([^\s]+)/.exec(texto ?? '')?.[1] ?? '');

    // Confirmação de e-mail (o link é enviado mesmo sem a confirmação obrigatória).
    const email = novoEmail('registros');
    const senha = novaSenha();
    const cadastro = await chamar('POST', '/api/auth/sign-up/email', { name: 'Pessoa Fictícia', email, password: senha });
    expect(cadastro.statusCode).toBe(200);
    const confirmacao = tokenDe(caixaDeSaida.filter((m) => m.tipo === 'CONFIRMACAO_EMAIL' && m.para === email).at(-1)?.texto);
    expect(confirmacao.split('.')).toHaveLength(3);
    await chamar('GET', `/confirmar-email?token=${encodeURIComponent(confirmacao)}`); // a página aberta pelo link
    expect((await chamar('POST', '/api/conta/confirmar-email', { token: confirmacao })).statusCode).toBe(200);

    // Recuperação de senha, pelo link do e-mail.
    expect((await chamar('POST', '/api/auth/request-password-reset', { email })).statusCode).toBe(200);
    const redefinicao = tokenDe(caixaDeSaida.filter((m) => m.tipo === 'REDEFINICAO_SENHA' && m.para === email).at(-1)?.texto);
    expect(redefinicao.length).toBeGreaterThan(10);
    await chamar('GET', `/redefinir-senha?token=${encodeURIComponent(redefinicao)}`);
    await chamar('GET', `/api/auth/reset-password/${redefinicao}?callbackURL=%2Fredefinir-senha`);
    const novaSenhaDaConta = novaSenha();
    expect((await chamar('POST', '/api/auth/reset-password', { token: redefinicao, newPassword: novaSenhaDaConta })).statusCode).toBe(200);
    expect((await chamar('POST', '/api/auth/sign-in/email', { email, password: novaSenhaDaConta })).statusCode).toBe(200);

    // Convite: administradora convida, convidada abre o link, consulta e aceita.
    const admin: Sessao = await cadastrar(app, 'Administradora');
    const empresa = await criarEmpresa(app, admin.cookie, 'Construtora Fictícia dos Registros');
    const convidada = novoEmail('convidada');
    const convite = await pedir(app, 'POST', `/api/empresas/${empresa}/convites`, { cookie: admin.cookie, payload: { email: convidada, papel: 'MEMBRO' } });
    expect(convite.statusCode).toBe(201);
    const tokenConvite = /\/convite\/([A-Za-z0-9_-]+)/.exec(caixaDeSaida.filter((m) => m.tipo === 'CONVITE' && m.para === convidada).at(-1)?.texto ?? '')?.[1] ?? '';
    expect(tokenConvite.length).toBeGreaterThan(20);
    const cadastroConvidada = await app.inject({ method: 'POST', url: '/api/auth/sign-up/email', headers: { origin: ORIGEM }, payload: { name: 'Convidada Fictícia', email: convidada, password: novaSenha() } });
    const sessao = cadastroConvidada.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    await chamar('GET', `/convite/${tokenConvite}`);
    expect((await pedir(app, 'GET', `/api/convites/${tokenConvite}`, { cookie: sessao })).statusCode).toBe(200);
    expect((await pedir(app, 'POST', `/api/convites/${tokenConvite}/aceitar`, { cookie: sessao, payload: {} })).statusCode).toBe(200);
    const membros = (await pedir(app, 'GET', `/api/empresas/${empresa}/membros`, { cookie: admin.cookie })).json() as AcessosDaEmpresa;
    expect(membros.membros.map((m) => m.email)).toContain(convidada);

    const saida = registros();
    expect(saida.length).toBeGreaterThan(0);
    for (const token of [confirmacao, confirmacao.split('.')[1] ?? '', redefinicao, tokenConvite]) expect(saida).not.toContain(token);
    // Os caminhos continuam reconhecíveis para diagnóstico.
    expect(saida).toContain('/convite/[REMOVIDO]');
    expect(saida).toContain('/api/convites/[REMOVIDO]/aceitar');
    expect(saida).toContain('/redefinir-senha?token=[REMOVIDO]');
    expect(saida).toContain('/api/auth/reset-password/[REMOVIDO]');
  });
});
