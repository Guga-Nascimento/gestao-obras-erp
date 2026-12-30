// Confirmação de e-mail e recuperação de senha, no modo usado na publicação: só entra quem
// confirmou o e-mail. Os envios são capturados em memória; nenhuma mensagem real é enviada.
import { createServer, type Server } from 'node:net';
import type { ErroResposta, Me } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { novoEmail, novaSenha, pedir, ORIGEM } from './apoio';

// Tem de valer antes de a configuração ser lida: roda antes de qualquer importação do arquivo.
vi.hoisted(() => {
  process.env.EXIGIR_EMAIL_VERIFICADO = 'true';
});

let app: FastifyInstance;
let migrador: pg.Client;
let encerrarPool: () => Promise<void>;
let caixa: { tipo: string; para: string; texto: string; assunto: string; de: string }[];
let segredo: string;
let origemWeb: string;

const auth = (rota: string, payload: unknown, cookie?: string) =>
  app.inject({ method: 'POST', url: `/api/auth/${rota}`, headers: { origin: ORIGEM, ...(cookie ? { cookie } : {}) }, payload: payload as object });
const cookieDe = (r: { cookies: { name: string; value: string }[] }) => r.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
const confirmar = (token: string) => pedir(app, 'POST', '/api/conta/confirmar-email', { payload: { token } });
const ultima = (tipo: string, para: string) => caixa.filter((m) => m.tipo === tipo && m.para === para).at(-1);
const tokenDe = (texto: string | undefined) => decodeURIComponent(/token=([^\s]+)/.exec(texto ?? '')?.[1] ?? '');
const erroDe = (r: { json: () => unknown }) => (r.json() as ErroResposta).codigo;

async function cadastrar(nome: string) {
  const email = novoEmail(nome.toLowerCase());
  const senha = novaSenha();
  const resposta = await auth('sign-up/email', { name: nome, email, password: senha });
  return { email, senha, resposta };
}

/** Cadastra, confirma o e-mail e entra. */
async function contaAtiva(nome: string) {
  const conta = await cadastrar(nome);
  await confirmar(tokenDe(ultima('CONFIRMACAO_EMAIL', conta.email)?.texto));
  const entrada = await auth('sign-in/email', { email: conta.email, password: conta.senha });
  return { ...conta, cookie: cookieDe(entrada) };
}

beforeAll(async () => {
  const [{ criarApp }, { config }, { pool }, email] = await Promise.all([import('../src/app'), import('../src/config'), import('../src/db/client'), import('../src/email')]);
  expect(config.exigirEmailVerificado).toBe(true);
  expect(config.email.transporte).toBe('memoria');
  caixa = email.caixaDeSaida;
  segredo = config.authSecret;
  origemWeb = config.webOrigin;
  encerrarPool = () => pool.end();
  app = await criarApp();
  await app.ready();
  migrador = new pg.Client({ connectionString: config.urlMigrador() });
  await migrador.connect();
});

afterAll(async () => {
  await migrador.end();
  await app.close();
  await encerrarPool();
});

describe('confirmação de e-mail', () => {
  it('o cadastro não entra sozinho, responde igual para e-mail novo e repetido, e envia o link de confirmação', async () => {
    const { email, senha, resposta } = await cadastrar('Marta');
    expect(resposta.statusCode).toBe(200);
    expect(resposta.cookies.some((c) => c.name.includes('session_token'))).toBe(false);
    expect((resposta.json() as { token: unknown }).token).toBeNull();

    const mensagem = ultima('CONFIRMACAO_EMAIL', email);
    expect(mensagem).toMatchObject({ assunto: 'Confirme o seu e-mail — Gestão de Obras', para: email });
    expect(mensagem?.texto).toContain(`${origemWeb}/confirmar-email?token=`);
    expect(mensagem?.texto).toContain('vale por 24 horas e só pode ser usado uma vez');

    // Sem confirmar, não entra.
    const antes = await auth('sign-in/email', { email, password: senha });
    expect(antes.statusCode).toBe(403);
    expect(antes.cookies.some((c) => c.name.includes('session_token'))).toBe(false);

    // Cadastro repetido: mesma resposta de um cadastro novo, sem criar outra conta nem revelar que existe.
    const repetido = await auth('sign-up/email', { name: 'Outra Pessoa', email, password: novaSenha() });
    expect(repetido.statusCode).toBe(200);
    expect(Object.keys(repetido.json() as object).sort()).toEqual(Object.keys(resposta.json() as object).sort());
    expect((repetido.json() as { token: unknown }).token).toBeNull();
    const contas = await migrador.query('select name, email_verified from auth_user where email = $1', [email]);
    expect(contas.rows).toEqual([{ name: 'Marta', email_verified: false }]);
  });

  it('o link confirma uma única vez; inválido, expirado e repetido têm a mesma resposta', async () => {
    const { email, senha } = await cadastrar('Nina');
    const token = tokenDe(ultima('CONFIRMACAO_EMAIL', email)?.texto);
    expect(token.split('.')).toHaveLength(3);

    // O caminho direto da biblioteca (que aceitaria o mesmo token outra vez) está fechado.
    const direto = await app.inject({ method: 'GET', url: `/api/auth/verify-email?token=${encodeURIComponent(token)}`, headers: { origin: ORIGEM } });
    expect(direto.statusCode).toBe(404);
    expect((await migrador.query('select email_verified from auth_user where email = $1', [email])).rows[0].email_verified).toBe(false);

    // Tokens recusados: lixo, assinatura de outro segredo e token vencido (assinado com o segredo certo).
    const assinar = (chave: string, validade: string) =>
      new SignJWT({ email }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(Math.floor(Date.now() / 1000) - 7200).setExpirationTime(validade).sign(new TextEncoder().encode(chave));
    const recusados = ['lixo-que-nao-e-token', await assinar('segredo-de-outra-instalacao-qualquer', '1h'), await assinar(segredo, Math.floor(Date.now() / 1000) - 60 as unknown as string)];
    const respostas = [];
    for (const t of recusados) respostas.push(await confirmar(t));
    for (const r of respostas) expect([r.statusCode, erroDe(r)]).toEqual([400, 'LINK_INVALIDO']);
    expect(new Set(respostas.map((r) => r.body)).size).toBe(1);
    expect((await auth('sign-in/email', { email, password: senha })).statusCode).toBe(403);

    // Uso válido: confirma, sem abrir sessão sozinho.
    const ok = await confirmar(token);
    expect([ok.statusCode, ok.json()]).toEqual([200, { ok: true }]);
    expect(ok.cookies).toEqual([]);
    expect((await migrador.query('select email_verified from auth_user where email = $1', [email])).rows[0].email_verified).toBe(true);

    // Segunda vez: mesma resposta dos tokens inválidos.
    const denovo = await confirmar(token);
    expect([denovo.statusCode, denovo.body]).toEqual([400, respostas[0]?.body]);
    // O banco guarda só o resumo do token usado.
    const usados = await migrador.query(`select hash from token_usado where tipo = 'CONFIRMACAO_EMAIL'`);
    expect(usados.rows.every((l: { hash: string }) => /^[0-9a-f]{64}$/.test(l.hash) && l.hash !== token)).toBe(true);

    // Agora entra.
    const entrada = await auth('sign-in/email', { email, password: senha });
    expect(entrada.statusCode).toBe(200);
    const eu = (await pedir(app, 'GET', '/api/me', { cookie: cookieDe(entrada) })).json() as Me;
    expect(eu.usuario.email).toBe(email);
  });

  it('o reenvio do e-mail de confirmação responde igual para conta existente e inexistente', async () => {
    const { email } = await cadastrar('Olga');
    const enviadas = caixa.length;
    const existente = await auth('send-verification-email', { email });
    const inexistente = await auth('send-verification-email', { email: novoEmail('ninguem') });
    expect([existente.statusCode, existente.body]).toEqual([200, inexistente.body]);
    // Só a conta real recebeu mensagem.
    expect(caixa.length).toBe(enviadas + 1);
    expect(caixa.at(-1)).toMatchObject({ tipo: 'CONFIRMACAO_EMAIL', para: email });
  });
});

describe('recuperação de senha', () => {
  it('o pedido responde igual para e-mail existente e inexistente; o link troca a senha uma única vez e derruba as sessões', async () => {
    const conta = await contaAtiva('Paula');
    expect((await pedir(app, 'GET', '/api/me', { cookie: conta.cookie })).statusCode).toBe(200);

    const enviadas = caixa.length;
    const existente = await auth('request-password-reset', { email: conta.email });
    const inexistente = await auth('request-password-reset', { email: novoEmail('fantasma') });
    expect([existente.statusCode, existente.body]).toEqual([200, inexistente.body]);
    expect(caixa.length).toBe(enviadas + 1);

    const mensagem = ultima('REDEFINICAO_SENHA', conta.email);
    expect(mensagem?.assunto).toBe('Redefinição de senha — Gestão de Obras');
    expect(mensagem?.texto).toContain(`${origemWeb}/redefinir-senha?token=`);
    expect(mensagem?.texto).toContain('vale por 1 hora e só pode ser usado uma vez');
    const token = tokenDe(mensagem?.texto);
    // Validade gravada: uma hora.
    const gravado = await migrador.query(`select extract(epoch from (expires_at - created_at))::int as segundos from auth_verification where identifier = $1`, [`reset-password:${token}`]);
    expect(Math.abs(gravado.rows[0].segundos - 3600)).toBeLessThan(5);

    // Senha fraca e token errado não mudam nada.
    const nova = novaSenha();
    expect((await auth('reset-password', { newPassword: 'curta', token })).statusCode).toBe(400);
    expect((await auth('reset-password', { newPassword: nova, token: 'token-inventado' })).statusCode).toBe(400);
    expect((await auth('sign-in/email', { email: conta.email, password: conta.senha })).statusCode).toBe(200);

    // Uso válido.
    expect((await auth('reset-password', { newPassword: nova, token })).statusCode).toBe(200);
    expect((await auth('sign-in/email', { email: conta.email, password: conta.senha })).statusCode).toBe(401);
    expect((await auth('sign-in/email', { email: conta.email, password: nova })).statusCode).toBe(200);
    // As sessões abertas antes da troca deixam de valer.
    expect((await pedir(app, 'GET', '/api/me', { cookie: conta.cookie })).statusCode).toBe(401);

    // Uso único: o mesmo link não troca de novo, e o token foi apagado.
    expect((await auth('reset-password', { newPassword: novaSenha(), token })).statusCode).toBe(400);
    expect((await migrador.query(`select 1 from auth_verification where identifier = $1`, [`reset-password:${token}`])).rowCount).toBe(0);
    expect((await auth('sign-in/email', { email: conta.email, password: nova })).statusCode).toBe(200);
  });

  it('link de redefinição vencido não é aceito', async () => {
    const conta = await contaAtiva('Rita');
    await auth('request-password-reset', { email: conta.email });
    const token = tokenDe(ultima('REDEFINICAO_SENHA', conta.email)?.texto);
    await migrador.query(`update auth_verification set expires_at = now() - interval '1 second' where identifier = $1`, [`reset-password:${token}`]);
    expect((await auth('reset-password', { newPassword: novaSenha(), token })).statusCode).toBe(400);
    expect((await auth('sign-in/email', { email: conta.email, password: conta.senha })).statusCode).toBe(200);
  });
});

describe('envio por SMTP, com servidor de captura local', () => {
  it('a mensagem sai pelo protocolo SMTP para um servidor local que só captura', async () => {
    // Servidor SMTP mínimo, na própria máquina: aceita a conversa e guarda o que recebeu.
    const recebido: string[] = [];
    const servidor: Server = createServer((conexao) => {
      let emDados = false;
      conexao.write('220 captura.local ESMTP\r\n');
      conexao.on('data', (bloco) => {
        const texto = bloco.toString('utf8');
        recebido.push(texto);
        if (emDados) {
          if (texto.endsWith('\r\n.\r\n')) {
            emDados = false;
            conexao.write('250 capturada\r\n');
          }
          return;
        }
        const comando = texto.slice(0, 4).toUpperCase();
        if (comando === 'EHLO' || comando === 'HELO') conexao.write('250 captura.local\r\n');
        else if (comando === 'DATA') {
          emDados = true;
          conexao.write('354 envie\r\n');
        } else if (comando === 'QUIT') conexao.end('221 ate logo\r\n');
        else conexao.write('250 ok\r\n');
      });
    });
    await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
    const porta = (servidor.address() as { port: number }).port;
    try {
      const { mensagens } = await import('../src/email');
      const m = mensagens.convite('convidada@exemplo.test', 'Construtora Exemplo', 'Ana', 'membro', `${origemWeb}/convite/token-de-teste`, 72);
      const transporte = nodemailer.createTransport({ host: '127.0.0.1', port: porta, secure: false, ignoreTLS: true });
      const envio = await transporte.sendMail({ from: 'Gestão de Obras <nao-responda@exemplo.test>', to: m.para, subject: m.assunto, text: m.texto });
      expect(envio.accepted).toEqual(['convidada@exemplo.test']);
      const conversa = recebido.join('');
      expect(conversa).toContain('RCPT TO:<convidada@exemplo.test>');
      expect(conversa).toContain('MAIL FROM:<nao-responda@exemplo.test>');
      expect(conversa).toContain('Subject:');
      // O corpo trafega codificado; decodificado, traz o link do convite.
      const corpo = conversa.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
      expect(corpo).toContain('/convite/token-de-teste');
    } finally {
      await new Promise((resolve) => servidor.close(resolve));
    }
  });
});
