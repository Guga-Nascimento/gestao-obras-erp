import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// src/config.ts e dist/server.js ficam à mesma profundidade em relação à raiz do projeto.
const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const arquivoEnv = resolve(raiz, '.env');
if (existsSync(arquivoEnv)) process.loadEnvFile(arquivoEnv);

function obrigatoria(nome: string): string {
  const valor = process.env[nome];
  if (!valor) throw new Error(`Variável de ambiente ausente: ${nome}. Execute "npm run setup:env".`);
  return valor;
}

function numero(nome: string, padrao: number): number {
  const bruto = process.env[nome];
  if (!bruto) return padrao;
  const valor = Number(bruto);
  if (!Number.isInteger(valor) || valor <= 0) throw new Error(`Variável ${nome} inválida.`);
  return valor;
}

function logico(nome: string, padrao: boolean): boolean {
  const bruto = process.env[nome]?.trim().toLowerCase();
  if (!bruto) return padrao;
  if (bruto === 'true' || bruto === '1') return true;
  if (bruto === 'false' || bruto === '0') return false;
  throw new Error(`Variável ${nome} inválida: use true ou false.`);
}

const producao = process.env.NODE_ENV === 'production';
const teste = process.env.NODE_ENV === 'test';

const bancoHost = process.env.POSTGRES_HOST ?? '127.0.0.1';
const bancoPorta = numero('POSTGRES_PORT', 54329);
const bancoNome = process.env.DB_NAME ?? 'gestao_obras';

const urlBanco = (usuario: string, senha: string) =>
  `postgresql://${usuario}:${encodeURIComponent(senha)}@${bancoHost}:${bancoPorta}/${bancoNome}`;

const webOrigin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';

export type TransporteEmail = 'memoria' | 'arquivo' | 'smtp';

/**
 * Como os e-mails saem. Em teste ficam em memória; em desenvolvimento são gravados em
 * arquivo (captura local, nada é enviado). Em produção a escolha tem de ser explícita,
 * para que ninguém publique achando que envia quando só captura.
 */
function transporteEmail(): TransporteEmail {
  const bruto = process.env.EMAIL_TRANSPORTE?.trim().toLowerCase();
  if (!bruto) {
    if (producao) throw new Error('Variável de ambiente ausente: EMAIL_TRANSPORTE (use smtp, ou arquivo para captura local).');
    return teste ? 'memoria' : 'arquivo';
  }
  if (bruto === 'memoria' || bruto === 'arquivo' || bruto === 'smtp') return bruto;
  throw new Error('Variável EMAIL_TRANSPORTE inválida: use smtp, arquivo ou memoria.');
}

export const config = {
  producao,
  teste,
  apiHost: process.env.API_HOST ?? '127.0.0.1',
  apiPorta: numero('API_PORT', 3333),
  webOrigin,
  authBaseUrl: process.env.AUTH_BASE_URL ?? webOrigin,
  bancoNome,
  /** Atrás de proxy HTTPS: confia nos cabeçalhos X-Forwarded-* do proxy. */
  confiarProxy: logico('CONFIAR_PROXY', false),
  /** Pasta com a interface já compilada. Quando existe, a própria API a serve (produção). */
  webDist: process.env.WEB_DIST ? resolve(process.env.WEB_DIST) : null,
  /** Exige e-mail confirmado para entrar. Ligado na publicação; desligado no desenvolvimento. */
  exigirEmailVerificado: logico('EXIGIR_EMAIL_VERIFICADO', false),
  conviteValidadeHoras: numero('CONVITE_VALIDADE_HORAS', 72),
  email: {
    // Lido sob demanda: o serviço de migração não precisa de configuração de e-mail.
    get transporte(): TransporteEmail {
      return transporteEmail();
    },
    remetente: process.env.EMAIL_REMETENTE ?? 'Gestão de Obras <nao-responda@exemplo.test>',
    capturaDir: resolve(process.env.EMAIL_CAPTURA_DIR ?? resolve(raiz, '.emails')),
    /** Lido só quando o transporte é smtp. A senha nunca é registrada em log. */
    smtp: () => ({
      host: obrigatoria('SMTP_HOST'),
      port: numero('SMTP_PORT', 587),
      // true = TLS desde a conexão (porta 465); false = STARTTLS (porta 587).
      secure: logico('SMTP_SEGURO', false),
      auth: { user: obrigatoria('SMTP_USUARIO'), pass: obrigatoria('SMTP_SENHA') },
    }),
  },
  // Segredos lidos sob demanda: quem só migra não precisa dos segredos da aplicação, e a
  // aplicação nunca lê a senha do usuário de migração.
  get authSecret(): string {
    return obrigatoria('BETTER_AUTH_SECRET');
  },
  /** Conexão da aplicação: papel sem superusuário, sem BYPASSRLS e sem posse de tabelas. */
  get urlApp(): string {
    return urlBanco('gestao_app', obrigatoria('DB_APP_PASSWORD'));
  },
  /** Conexão das migrações: lida somente por quem migra, nunca pelo servidor da API. */
  urlMigrador: () => urlBanco('gestao_migrator', obrigatoria('DB_MIGRATOR_PASSWORD')),
};
