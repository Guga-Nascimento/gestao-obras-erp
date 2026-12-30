import { createHash, randomBytes } from 'node:crypto';
import {
  confirmarEmailSchema,
  conviteCriarSchema,
  membroPapelSchema,
  ROTULO_PAPEL,
  type AcessosDaEmpresa,
  type ConviteParaAceitar,
  type PapelMembro,
  type SituacaoConvite,
} from '@gestao-obras/contracts';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { auth } from '../auth';
import { config } from '../config';
import { comContexto, db, type Transacao } from '../db/client';
import { acessoEvento, authUser, convite, membro, tokenUsado } from '../db/schema';
import { enviarEmail, mensagens } from '../email';
import { empresaNaoEncontrada, ErroApp } from '../erros';
import { comEmpresa, exigirAdmin, exigirSessao } from '../seguranca';

const resumo = (token: string) => createHash('sha256').update(token).digest('hex');
const iso = (coluna: string) => sql.raw(`to_char(${coluna} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

const membroNaoEncontrado = () => new ErroApp(404, 'MEMBRO_NAO_ENCONTRADO', 'Membro não encontrado nesta empresa.');
const conviteNaoEncontrado = () => new ErroApp(404, 'CONVITE_NAO_ENCONTRADO', 'Convite não encontrado.');
// Uma só resposta para inexistente, expirado, revogado e já usado: não revela qual é o caso.
const conviteInvalido = () => new ErroApp(409, 'CONVITE_INVALIDO', 'Este convite é inválido, expirou ou já foi utilizado. Peça um novo convite ao administrador da empresa.');
const ultimoAdmin = () =>
  new ErroApp(409, 'ULTIMO_ADMIN', 'Esta pessoa é o único administrador da empresa. Promova outro administrador antes de rebaixar ou remover.');

async function consultar<T>(tx: Transacao, consulta: SQL): Promise<T[]> {
  return (await tx.execute(consulta)).rows as T[];
}

/**
 * Enfileira as alterações de acesso da mesma empresa (convites, papéis e remoções) e, já com
 * a trava, confere de novo quem está pedindo: o papel lido no início da requisição pode ter
 * mudado enquanto ela esperava (a pessoa foi rebaixada ou removida por outra operação).
 */
async function travarAcessos(tx: Transacao, empresaId: string, usuarioId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`acessos:${empresaId}`}, 0))`);
  const [vinculo] = await tx.select({ papel: membro.papel }).from(membro).where(and(eq(membro.empresaId, empresaId), eq(membro.usuarioId, usuarioId)));
  if (!vinculo) throw empresaNaoEncontrada();
  exigirAdmin(vinculo.papel);
}

async function registrarEvento(tx: Transacao, dados: { empresaId: string; tipo: string; descricao: string; usuarioId: string }): Promise<void> {
  await tx.insert(acessoEvento).values({ ...dados, criadoEm: sql`clock_timestamp()` });
}

async function carregarAcessos(tx: Transacao, empresaId: string, usuarioId: string, papel: PapelMembro): Promise<AcessosDaEmpresa> {
  const admin = papel === 'ADMIN';
  const membros = await consultar<{ usuario_id: string; nome: string; email: string; papel: PapelMembro; desde: string }>(
    tx,
    sql`select m.usuario_id, u.name as nome, u.email, m.papel, ${iso('m.criado_em')} as desde
        from membro m join auth_user u on u.id = m.usuario_id
        where m.empresa_id = ${empresaId}
        order by m.papel, u.name, m.usuario_id`,
  );
  // Convites e histórico só para ADMIN (a própria RLS não devolve nada a MEMBRO).
  const convites = admin
    ? await consultar<{ id: string; email: string; papel: PapelMembro; situacao: SituacaoConvite; expira_em: string; criado_por_nome: string | null; criado_em: string }>(
        tx,
        sql`select c.id, c.email, c.papel, ${iso('c.expira_em')} as expira_em, ${iso('c.criado_em')} as criado_em,
                   case when c.aceito_em is not null then 'ACEITO'
                        when c.revogado_em is not null then 'REVOGADO'
                        when c.expira_em <= clock_timestamp() then 'EXPIRADO'
                        else 'PENDENTE' end as situacao,
                   (select u.name from auth_user u where u.id = c.criado_por) as criado_por_nome
            from convite c where c.empresa_id = ${empresaId}
            order by c.criado_em desc, c.id`,
      )
    : [];
  const eventos = admin
    ? await consultar<{ id: string; tipo: string; descricao: string; usuario_nome: string; criado_em: string }>(
        tx,
        sql`select e.id, e.tipo, e.descricao, u.name as usuario_nome, ${iso('e.criado_em')} as criado_em
            from acesso_evento e join auth_user u on u.id = e.usuario_id
            where e.empresa_id = ${empresaId} order by e.criado_em, e.id`,
      )
    : [];
  return {
    papel,
    membros: membros.map((m) => ({ usuarioId: m.usuario_id, nome: m.nome, email: admin ? m.email : null, papel: m.papel, desde: m.desde, voce: m.usuario_id === usuarioId })),
    convites: convites.map((c) => ({ id: c.id, email: c.email, papel: c.papel, situacao: c.situacao, expiraEm: c.expira_em, criadoPorNome: c.criado_por_nome ?? '', criadoEm: c.criado_em })),
    eventos: eventos.map((e) => ({ id: e.id, tipo: e.tipo, descricao: e.descricao, usuarioNome: e.usuario_nome, criadoEm: e.criado_em })),
  };
}

async function buscarMembro(tx: Transacao, empresaId: string, usuarioId: string) {
  const [linha] = await tx
    .select({ papel: membro.papel, nome: authUser.name })
    .from(membro)
    .innerJoin(authUser, eq(authUser.id, membro.usuarioId))
    .where(and(eq(membro.empresaId, empresaId), eq(membro.usuarioId, usuarioId)));
  if (!linha) throw membroNaoEncontrado();
  return linha;
}

async function outrosAdmins(tx: Transacao, empresaId: string, usuarioId: string): Promise<number> {
  const [linha] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(membro)
    .where(and(eq(membro.empresaId, empresaId), eq(membro.papel, 'ADMIN'), sql`${membro.usuarioId} <> ${usuarioId}`));
  return linha?.total ?? 0;
}

const usuarioDaRota = (params: unknown) => {
  const id = (params as { usuarioId?: unknown }).usuarioId;
  if (typeof id !== 'string' || id.length < 1 || id.length > 100) throw membroNaoEncontrado();
  return id;
};

export async function rotasAcessos(app: FastifyInstance): Promise<void> {
  /** Membros da empresa. ADMIN vê também e-mails, convites e histórico. */
  app.get('/api/empresas/:empresaId/membros', (request) =>
    comEmpresa(request, ({ tx, empresa, usuario, papel }) => carregarAcessos(tx, empresa.id, usuario.id, papel)),
  );

  /**
   * Convida um e-mail para a empresa. O token vai só na mensagem; o banco guarda o resumo.
   * Um convite em aberto anterior para o mesmo e-mail é revogado: só o último link vale.
   */
  app.post('/api/empresas/:empresaId/convites', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const dados = conviteCriarSchema.parse(request.body);
      await travarAcessos(tx, empresa.id, usuario.id);

      const [jaMembro] = await consultar<{ id: string }>(
        tx,
        sql`select u.id from membro m join auth_user u on u.id = m.usuario_id where m.empresa_id = ${empresa.id} and lower(u.email) = ${dados.email}`,
      );
      if (jaMembro) throw new ErroApp(409, 'JA_E_MEMBRO', 'Esta pessoa já faz parte da empresa.');

      await tx
        .update(convite)
        .set({ revogadoPor: usuario.id, revogadoEm: sql`now()` })
        .where(and(eq(convite.empresaId, empresa.id), eq(convite.email, dados.email), isNull(convite.aceitoEm), isNull(convite.revogadoEm)));

      const token = randomBytes(32).toString('base64url');
      await tx.insert(convite).values({
        empresaId: empresa.id,
        email: dados.email,
        papel: dados.papel,
        tokenHash: resumo(token),
        expiraEm: sql`now() + make_interval(hours => ${config.conviteValidadeHoras}::int)`,
        criadoPor: usuario.id,
      });
      await registrarEvento(tx, {
        empresaId: empresa.id,
        tipo: 'CONVITE_CRIADO',
        descricao: `Convite enviado para ${dados.email}, como ${ROTULO_PAPEL[dados.papel].toLowerCase()}.`,
        usuarioId: usuario.id,
      });
      // Se o envio falhar, a transação é desfeita: não fica convite sem mensagem.
      await enviarEmail(
        mensagens.convite(dados.email, empresa.nome, usuario.nome, ROTULO_PAPEL[dados.papel].toLowerCase(), `${config.webOrigin}/convite/${token}`, config.conviteValidadeHoras),
      );
      return carregarAcessos(tx, empresa.id, usuario.id, papel);
    });
    reply.status(201);
    return resultado;
  });

  /** Revoga um convite pendente. O link deixa de funcionar na hora. */
  app.post('/api/empresas/:empresaId/convites/:conviteId/revogar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const conviteId = (request.params as { conviteId?: string }).conviteId ?? '';
      if (!/^[0-9a-f-]{36}$/i.test(conviteId)) throw conviteNaoEncontrado();
      await travarAcessos(tx, empresa.id, usuario.id);
      const [alvo] = await tx.select().from(convite).where(and(eq(convite.id, conviteId), eq(convite.empresaId, empresa.id)));
      if (!alvo) throw conviteNaoEncontrado();
      if (alvo.aceitoEm !== null || alvo.revogadoEm !== null) throw new ErroApp(409, 'CONVITE_ENCERRADO', 'Este convite já foi aceito ou revogado.');

      await tx.update(convite).set({ revogadoPor: usuario.id, revogadoEm: sql`now()` }).where(and(eq(convite.id, conviteId), eq(convite.empresaId, empresa.id)));
      await registrarEvento(tx, { empresaId: empresa.id, tipo: 'CONVITE_REVOGADO', descricao: `Convite para ${alvo.email} revogado.`, usuarioId: usuario.id });
      return carregarAcessos(tx, empresa.id, usuario.id, papel);
    }),
  );

  /**
   * Altera o papel de um membro. A empresa nunca fica sem ADMIN: a conferência é feita aqui,
   * com as alterações de acesso enfileiradas, e repetida pelo gatilho do banco.
   */
  app.put('/api/empresas/:empresaId/membros/:usuarioId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const alvoId = usuarioDaRota(request.params);
      const dados = membroPapelSchema.parse(request.body);
      await travarAcessos(tx, empresa.id, usuario.id);
      const alvo = await buscarMembro(tx, empresa.id, alvoId);
      if (alvo.papel === dados.papel) return carregarAcessos(tx, empresa.id, usuario.id, papel);
      if (alvo.papel === 'ADMIN' && (await outrosAdmins(tx, empresa.id, alvoId)) === 0) throw ultimoAdmin();

      // O histórico é gravado antes: quem rebaixa a si mesmo deixa de ser ADMIN logo em seguida.
      await registrarEvento(tx, {
        empresaId: empresa.id,
        tipo: 'PAPEL_ALTERADO',
        descricao: `Papel de ${alvo.nome} alterado de ${ROTULO_PAPEL[alvo.papel].toLowerCase()} para ${ROTULO_PAPEL[dados.papel].toLowerCase()}.`,
        usuarioId: usuario.id,
      });
      const alterados = await tx.update(membro).set({ papel: dados.papel }).where(and(eq(membro.empresaId, empresa.id), eq(membro.usuarioId, alvoId))).returning({ papel: membro.papel });
      if (alterados.length !== 1) throw membroNaoEncontrado();
      // Quem se rebaixou deixa de ser ADMIN já nesta resposta.
      return carregarAcessos(tx, empresa.id, usuario.id, alvoId === usuario.id ? dados.papel : papel);
    }),
  );

  /**
   * Revoga o acesso de um membro à empresa. O vínculo é removido: a partir daí toda rota da
   * empresa responde a essa pessoa como se a empresa não existisse. A conta dela, a senha e
   * os acessos a outras empresas não são tocados.
   */
  app.post('/api/empresas/:empresaId/membros/:usuarioId/remover', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const alvoId = usuarioDaRota(request.params);
      await travarAcessos(tx, empresa.id, usuario.id);
      const alvo = await buscarMembro(tx, empresa.id, alvoId);
      if (alvo.papel === 'ADMIN' && (await outrosAdmins(tx, empresa.id, alvoId)) === 0) throw ultimoAdmin();

      // O histórico é gravado antes: depois da remoção, quem removeu a si mesmo já não é ADMIN.
      await registrarEvento(tx, {
        empresaId: empresa.id,
        tipo: 'MEMBRO_REMOVIDO',
        descricao: alvoId === usuario.id ? `${alvo.nome} saiu da empresa.` : `Acesso de ${alvo.nome} à empresa revogado.`,
        usuarioId: usuario.id,
      });
      const removidos = await tx.delete(membro).where(and(eq(membro.empresaId, empresa.id), eq(membro.usuarioId, alvoId))).returning({ usuarioId: membro.usuarioId });
      if (removidos.length !== 1) throw membroNaoEncontrado();
      if (alvoId === usuario.id) return { saiu: true };
      return carregarAcessos(tx, empresa.id, usuario.id, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Aceite de convite: rotas sem empresa, para quem já está autenticado.
  // -------------------------------------------------------------------------

  app.get('/api/convites/:token', async (request): Promise<ConviteParaAceitar> => {
    const usuario = await exigirSessao(request);
    const token = (request.params as { token?: string }).token ?? '';
    const linhas = await comContexto({ usuarioId: usuario.id }, (tx) =>
      consultar<{ empresa_nome: string; papel: PapelMembro; valido: boolean; email_confere: boolean; ja_membro: boolean }>(tx, sql`select * from convite_por_token(${resumo(token)})`),
    );
    const achado = linhas[0];
    if (!achado?.valido) throw conviteInvalido();
    return { empresaNome: achado.empresa_nome, papel: achado.papel, emailConfere: achado.email_confere, jaMembro: achado.ja_membro };
  });

  app.post('/api/convites/:token/aceitar', async (request) => {
    const usuario = await exigirSessao(request);
    const token = (request.params as { token?: string }).token ?? '';
    const [resultado] = await comContexto({ usuarioId: usuario.id }, (tx) =>
      consultar<{ situacao: 'ACEITO' | 'INVALIDO' | 'OUTRO_EMAIL' | 'JA_MEMBRO'; empresa_id: string | null }>(tx, sql`select * from aceitar_convite(${resumo(token)})`),
    );
    if (!resultado || resultado.situacao === 'INVALIDO') throw conviteInvalido();
    if (resultado.situacao === 'OUTRO_EMAIL') {
      throw new ErroApp(403, 'CONVITE_DE_OUTRO_EMAIL', 'Este convite foi enviado para outro e-mail. Entre com a conta do e-mail convidado para aceitar.');
    }
    return { empresaId: resultado.empresa_id, jaEraMembro: resultado.situacao === 'JA_MEMBRO' };
  });

  // -------------------------------------------------------------------------
  // Confirmação de e-mail, de uso único.
  // -------------------------------------------------------------------------

  /**
   * Confirma o e-mail com o token enviado pela biblioteca de autenticação. O token é assinado
   * e tem validade; o uso único é garantido aqui, registrando o resumo de cada token usado.
   * A resposta de erro é uma só, para token inválido, expirado ou repetido.
   */
  app.post('/api/conta/confirmar-email', async (request) => {
    const { token } = confirmarEmailSchema.parse(request.body);
    const invalido = () => new ErroApp(400, 'LINK_INVALIDO', 'Este link é inválido, expirou ou já foi utilizado. Peça um novo e-mail de confirmação.');
    await db.transaction(async (tx) => {
      const novos = await tx.insert(tokenUsado).values({ hash: resumo(token), tipo: 'CONFIRMACAO_EMAIL' }).onConflictDoNothing().returning({ hash: tokenUsado.hash });
      if (novos.length !== 1) throw invalido();
      try {
        await auth.api.verifyEmail({ query: { token } });
      } catch {
        // Token recusado pela biblioteca: o registro de uso é desfeito junto com a transação.
        throw invalido();
      }
    });
    return { ok: true };
  });
}
