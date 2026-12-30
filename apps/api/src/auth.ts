import { SENHA_TAMANHO_MINIMO } from '@gestao-obras/contracts';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { config } from './config';
import { db } from './db/client';
import { authAccount, authSession, authUser, authVerification } from './db/schema';
import { enviarEmail, mensagens } from './email';

/**
 * Identidade e sessões. A senha é armazenada somente como hash (scrypt, padrão da biblioteca)
 * e a sessão trafega em cookie httpOnly. A autorização por empresa NÃO fica aqui: é feita
 * pela API (vínculo em `membro`) e reforçada pelo RLS do banco.
 *
 * Não há função administrativa sobre contas: ninguém troca a senha de outra pessoa nem lê
 * os tokens de recuperação dela. A senha só muda por quem a conhece ou por quem recebe, no
 * próprio e-mail, o link de redefinição.
 */
export const auth = betterAuth({
  appName: 'Gestão de Obras',
  baseURL: config.authBaseUrl,
  basePath: '/api/auth',
  secret: config.authSecret,
  trustedOrigins: [config.webOrigin],
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: authUser,
      session: authSession,
      account: authAccount,
      verification: authVerification,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: SENHA_TAMANHO_MINIMO,
    maxPasswordLength: 128,
    // Na publicação: só entra quem confirmou o e-mail, e o cadastro responde igual para
    // e-mail novo e e-mail já existente. No desenvolvimento, entra direto após o cadastro.
    requireEmailVerification: config.exigirEmailVerificado,
    autoSignIn: !config.exigirEmailVerificado,
    // Redefinição de senha: token gravado com validade de 1 hora e consumido no uso.
    resetPasswordTokenExpiresIn: 60 * 60,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, token }) => {
      await enviarEmail(mensagens.redefinicaoDeSenha(user.email, user.name, `${config.webOrigin}/redefinir-senha?token=${encodeURIComponent(token)}`));
    },
  },
  emailVerification: {
    // Token assinado, com validade de 24 horas. O uso único é garantido pela rota
    // /api/conta/confirmar-email; o caminho direto da biblioteca fica fechado (ver app.ts).
    expiresIn: 60 * 60 * 24,
    sendOnSignUp: true,
    sendOnSignIn: config.exigirEmailVerificado,
    autoSignInAfterVerification: false,
    sendVerificationEmail: async ({ user, token }) => {
      await enviarEmail(mensagens.confirmacaoDeEmail(user.email, user.name, `${config.webOrigin}/confirmar-email?token=${encodeURIComponent(token)}`));
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  advanced: {
    useSecureCookies: config.producao,
  },
});
