/**
 * Registros (logs) sem tokens. Links de confirmação de e-mail, redefinição de senha e convite
 * carregam tokens de uso único na consulta (?token=) ou no caminho (/convite/<token>). Tudo o
 * que vai para o registro passa por aqui: a URL da requisição, as mensagens, os erros e os
 * textos dentro de objetos registrados.
 *
 * Fica para diagnóstico: método, caminho reconhecível (com o token trocado por [REMOVIDO]),
 * nomes dos parâmetros, status, tempo de resposta e o identificador da requisição.
 */
export const REMOVIDO = '[REMOVIDO]';

/** Parâmetros de consulta cujo valor nunca é registrado (sem diferenciar maiúsculas). */
const PARAMETROS_SENSIVEIS = new Set(['token', 'code', 'otp', 'key', 'secret', 'senha', 'password', 'newpassword', 'signature', 'sig']);

/** Segmentos de caminho que vêm logo depois destes trechos são tokens. */
const ANTES_DE_TOKEN = [
  ['convite'],
  ['api', 'convites'],
  ['api', 'auth', 'reset-password'],
  ['api', 'auth', 'magic-link'],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Formato de token, como defesa extra: JWT, ou sequência longa base64url/hexadecimal que não é um UUID. */
const pareceToken = (valor: string) =>
  !UUID.test(valor) && (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(valor) || /^[A-Za-z0-9_%-]{32,}$/.test(valor));

function sanitizarCaminho(caminho: string): string {
  const partes = caminho.split('/');
  return partes
    .map((parte, i) => {
      if (parte === '') return parte;
      const anteriores = partes.slice(1, i).map((p) => p.toLowerCase());
      const depoisDePrefixo = ANTES_DE_TOKEN.some((prefixo) => prefixo.length === anteriores.length && prefixo.every((p, k) => p === anteriores[k]));
      return depoisDePrefixo || pareceToken(parte) ? REMOVIDO : parte;
    })
    .join('/');
}

function sanitizarConsulta(consulta: string): string {
  return consulta
    .split('&')
    .map((par) => {
      const igual = par.indexOf('=');
      if (igual < 0) return pareceToken(par) ? REMOVIDO : par;
      const nome = par.slice(0, igual);
      const valor = par.slice(igual + 1);
      let nomeDecodificado = nome;
      try {
        nomeDecodificado = decodeURIComponent(nome);
      } catch {
        // nome mal codificado: avaliado como veio
      }
      let valorDecodificado = valor;
      try {
        valorDecodificado = decodeURIComponent(valor);
      } catch {
        // valor mal codificado: avaliado como veio
      }
      const sensivel = PARAMETROS_SENSIVEIS.has(nomeDecodificado.toLowerCase()) || pareceToken(valorDecodificado);
      return sensivel ? `${nome}=${REMOVIDO}` : par;
    })
    .join('&');
}

/** URL de requisição (caminho e consulta, sem o domínio) com os tokens removidos. */
export function sanitizarUrl(url: string): string {
  const marca = url.indexOf('?');
  const caminho = marca < 0 ? url : url.slice(0, marca);
  const consulta = marca < 0 ? null : url.slice(marca + 1);
  // Fragmento (#...) não chega ao servidor, mas por segurança some junto.
  const semFragmento = consulta?.split('#')[0] ?? null;
  return sanitizarCaminho(caminho) + (semFragmento === null ? '' : `?${sanitizarConsulta(semFragmento)}`);
}

/**
 * Texto livre (mensagens, erros, pilhas): remove valores de parâmetros sensíveis, tokens em
 * caminhos conhecidos e qualquer JWT. Não altera o resto do texto.
 */
export function sanitizarTexto(texto: string): string {
  return texto
    .replace(/([?&](?:token|code|otp|key|secret|senha|password|newPassword|signature|sig)=)[^&\s"'#<>]+/gi, `$1${REMOVIDO}`)
    .replace(/(\/(?:api\/)?convites?\/)[A-Za-z0-9_%-]+/gi, (_t, prefixo: string) => `${prefixo}${REMOVIDO}`)
    .replace(/(\/api\/auth\/(?:reset-password|magic-link)\/)[A-Za-z0-9_%.-]+/gi, `$1${REMOVIDO}`)
    .replace(/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REMOVIDO);
}

const objetoSimples = (v: object) => {
  const prototipo: unknown = Object.getPrototypeOf(v);
  return prototipo === Object.prototype || prototipo === null;
};

/**
 * Percorre objetos registrados e sanitiza os textos (profundidade limitada). Só objetos simples
 * e listas são percorridos; requisição, resposta e erros ficam para os serializadores, que
 * leem os campos certos e também sanitizam.
 */
function sanitizarValor(valor: unknown, profundidade = 0): unknown {
  if (typeof valor === 'string') return sanitizarTexto(valor);
  if (profundidade > 4 || valor === null || typeof valor !== 'object') return valor;
  if (Array.isArray(valor)) return valor.map((v) => sanitizarValor(v, profundidade + 1));
  if (!objetoSimples(valor)) return valor;
  return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, k === 'req' || k === 'res' || k === 'err' ? v : sanitizarValor(v, profundidade + 1)]));
}

/** Erro com tipo, mensagem, pilha, código e status, tudo sanitizado. */
function serializarErro(erro: unknown): unknown {
  if (!(erro instanceof Error)) return sanitizarValor(erro);
  const extra = erro as Error & { code?: unknown; statusCode?: unknown; cause?: unknown };
  return {
    type: erro.name,
    message: sanitizarTexto(erro.message),
    stack: erro.stack ? sanitizarTexto(erro.stack) : undefined,
    ...(extra.code !== undefined ? { code: sanitizarValor(extra.code) } : {}),
    ...(extra.statusCode !== undefined ? { statusCode: extra.statusCode } : {}),
    ...(extra.cause instanceof Error ? { cause: serializarErro(extra.cause) } : {}),
  };
}

/**
 * Opções do logger (pino) usadas pela API. Sem cabeçalhos na requisição registrada: cookies,
 * autorização e o Referer (que pode trazer o link com o token) nunca vão para o registro.
 */
export const opcoesDeRegistro = {
  serializers: {
    req: (req: { method?: string; url?: string; hostname?: string; ip?: string }) => ({
      method: req.method,
      url: sanitizarUrl(req.url ?? ''),
      hostname: req.hostname,
      remoteAddress: req.ip,
    }),
    err: serializarErro,
  },
  hooks: {
    /** Toda mensagem e todo objeto registrado passam pela sanitização, inclusive os da biblioteca. */
    logMethod(this: unknown, argumentos: unknown[], metodo: (...args: unknown[]) => void) {
      metodo.apply(
        this,
        argumentos.map((a) => sanitizarValor(a)),
      );
    },
  },
};
