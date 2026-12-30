import { randomUUID } from 'node:crypto';
import type { AcessosDaEmpresa, ConviteParaAceitar, ErroResposta, Me } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { caixaDeSaida } from '../src/email';
import { cadastrar, criarEmpresa, novoEmail, novaSenha, pedir, ORIGEM, type Sessao } from './apoio';

let app: FastifyInstance;
let ana: Sessao; // ADMIN e criadora da empresa
let bruno: Sessao; // ADMIN de outra empresa
let empresaAna: string;
let empresaBruno: string;
let idAna: string;
let idBruno: string;
let appDb: pg.Client;
let migrador: pg.Client;

const base = (empresa = empresaAna) => `/api/empresas/${empresa}`;
const eu = async (s: Sessao) => (await pedir(app, 'GET', '/api/me', { cookie: s.cookie })).json() as Me;
const erroDe = (resposta: { json: () => unknown }) => (resposta.json() as ErroResposta).codigo;
const recusa = async (resposta: Promise<{ statusCode: number; json: () => unknown }>) => {
  const r = await resposta;
  return [r.statusCode, erroDe(r)];
};

const get = (url: string, s: Sessao, empresa = empresaAna) => pedir(app, 'GET', `${base(empresa)}${url}`, { cookie: s.cookie });
const post = (url: string, payload: unknown, s: Sessao = ana, empresa = empresaAna) => pedir(app, 'POST', `${base(empresa)}${url}`, { cookie: s.cookie, payload });
const put = (url: string, payload: unknown, s: Sessao = ana, empresa = empresaAna) => pedir(app, 'PUT', `${base(empresa)}${url}`, { cookie: s.cookie, payload });
const acessos = async (s: Sessao = ana, empresa = empresaAna) => (await get('/membros', s, empresa)).json() as AcessosDaEmpresa;

async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
  await appDb.query('BEGIN');
  try {
    await appDb.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [usuarioId, empresaId]);
    return await fn();
  } finally {
    await appDb.query('ROLLBACK');
  }
}

/** Cadastra uma pessoa com um e-mail escolhido (para casar com o convite). */
async function cadastrarCom(nome: string, email: string): Promise<Sessao> {
  const senha = novaSenha();
  const r = await app.inject({ method: 'POST', url: '/api/auth/sign-up/email', headers: { origin: ORIGEM }, payload: { name: nome, email, password: senha } });
  if (r.statusCode !== 200) throw new Error(`cadastro falhou: ${r.statusCode} ${r.body}`);
  return { cookie: r.cookies.map((c) => `${c.name}=${c.value}`).join('; '), email, senha };
}

/** Convida e devolve o token que foi no e-mail capturado. */
async function convidar(email: string, papel: 'ADMIN' | 'MEMBRO' = 'MEMBRO', s: Sessao = ana, empresa = empresaAna) {
  const r = await post('/convites', { email, papel }, s, empresa);
  if (r.statusCode !== 201) throw new Error(`convite falhou: ${r.statusCode} ${r.body}`);
  const mensagem = caixaDeSaida.filter((m) => m.tipo === 'CONVITE' && m.para === email.toLowerCase()).at(-1);
  const token = /\/convite\/([A-Za-z0-9_-]+)/.exec(mensagem?.texto ?? '')?.[1];
  if (!token) throw new Error('convite não capturado');
  return { token, mensagem, resposta: r.json() as AcessosDaEmpresa };
}

const aceitar = (token: string, s: Sessao) => pedir(app, 'POST', `/api/convites/${token}/aceitar`, { cookie: s.cookie, payload: {} });
const verConvite = (token: string, s?: Sessao) => pedir(app, 'GET', `/api/convites/${token}`, { cookie: s?.cookie });

/** Entra na empresa de Ana por convite e devolve a sessão e o id. */
async function novoMembro(nome: string, papel: 'ADMIN' | 'MEMBRO' = 'MEMBRO') {
  const email = novoEmail(nome.toLowerCase());
  const { token } = await convidar(email, papel);
  const sessao = await cadastrarCom(nome, email);
  const r = await aceitar(token, sessao);
  if (r.statusCode !== 200) throw new Error(`aceite falhou: ${r.statusCode} ${r.body}`);
  return { sessao, id: (await eu(sessao)).usuario.id, email };
}

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
  ana = await cadastrar(app, 'Ana');
  bruno = await cadastrar(app, 'Bruno');
  empresaAna = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Acessos');
  empresaBruno = await criarEmpresa(app, bruno.cookie, 'Outra Construtora Exemplo');
  idAna = (await eu(ana)).usuario.id;
  idBruno = (await eu(bruno)).usuario.id;
  appDb = new pg.Client({ connectionString: config.urlApp });
  await appDb.connect();
  migrador = new pg.Client({ connectionString: config.urlMigrador() });
  await migrador.connect();
});

afterAll(async () => {
  await appDb.end();
  await migrador.end();
  await app.close();
  await pool.end();
});

describe('convites', () => {
  it('convida por e-mail, com token só na mensagem, validade e uso único; aceita só a conta do e-mail convidado', async () => {
    const email = novoEmail('carol');
    // Entradas inválidas e papéis.
    for (const corpo of [{ email: 'sem-arroba', papel: 'MEMBRO' }, { email, papel: 'DONO' }, { papel: 'MEMBRO' }]) expect((await post('/convites', corpo)).statusCode).toBe(400);

    const { token, mensagem, resposta } = await convidar(email.toUpperCase(), 'MEMBRO');
    expect(mensagem).toMatchObject({ tipo: 'CONVITE', para: email, assunto: 'Convite para a empresa Construtora Exemplo Acessos — Gestão de Obras' });
    expect(mensagem?.texto).toContain(`${config.webOrigin}/convite/${token}`);
    expect(mensagem?.texto).toContain('vale por 72 horas e só pode ser usado uma vez');
    const convite = resposta.convites.find((c) => c.email === email);
    expect(convite).toMatchObject({ papel: 'MEMBRO', situacao: 'PENDENTE', criadoPorNome: 'Ana' });
    const horas = (new Date(convite?.expiraEm ?? 0).getTime() - new Date(convite?.criadoEm ?? 0).getTime()) / 3_600_000;
    expect(Math.round(horas)).toBe(72);
    // A resposta da API nunca traz o token, e o banco guarda só o resumo.
    expect(JSON.stringify(resposta)).not.toContain(token);
    const gravado = await migrador.query('select token_hash from convite where id = $1', [convite?.id]);
    expect(gravado.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(gravado.rows[0].token_hash).not.toBe(token);
    expect((await migrador.query(`select 1 from convite where id = $1 and to_jsonb(convite)::text like '%' || $2 || '%'`, [convite?.id, token])).rowCount).toBe(0);

    // Sem sessão não se consulta nem se aceita.
    expect((await verConvite(token)).statusCode).toBe(401);
    expect((await pedir(app, 'POST', `/api/convites/${token}/aceitar`, { payload: {} })).statusCode).toBe(401);

    // Outra conta enxerga só que o convite não é dela, e não consegue aceitar.
    const deOutro = (await verConvite(token, bruno)).json() as ConviteParaAceitar;
    expect(deOutro).toEqual({ empresaNome: 'Construtora Exemplo Acessos', papel: 'MEMBRO', emailConfere: false, jaMembro: false });
    expect(JSON.stringify(deOutro)).not.toContain(email);
    expect(await recusa(aceitar(token, bruno))).toEqual([403, 'CONVITE_DE_OUTRO_EMAIL']);
    expect((await eu(bruno)).empresas.map((e) => e.id)).toEqual([empresaBruno]);

    // A convidada cria a conta com o mesmo e-mail e aceita.
    const carol = await cadastrarCom('Carol', email);
    expect((await verConvite(token, carol)).json()).toMatchObject({ emailConfere: true, jaMembro: false });
    expect((await get('/membros', carol)).statusCode).toBe(404); // ainda não é da empresa
    const aceite = await aceitar(token, carol);
    expect([aceite.statusCode, aceite.json()]).toEqual([200, { empresaId: empresaAna, jaEraMembro: false }]);
    expect((await eu(carol)).empresas).toEqual([{ id: empresaAna, nome: 'Construtora Exemplo Acessos', papel: 'MEMBRO' }]);

    // Uso único: o mesmo link não serve de novo, para ninguém.
    expect(await recusa(aceitar(token, carol))).toEqual([409, 'CONVITE_INVALIDO']);
    expect(await recusa(verConvite(token, carol))).toEqual([409, 'CONVITE_INVALIDO']);
    expect(await recusa(aceitar('token-que-nao-existe', carol))).toEqual([409, 'CONVITE_INVALIDO']);

    const depois = await acessos();
    expect(depois.convites.find((c) => c.email === email)?.situacao).toBe('ACEITO');
    expect(depois.membros.find((m) => m.email === email)).toMatchObject({ nome: 'Carol', papel: 'MEMBRO', voce: false });
    expect(depois.eventos.map((e) => e.tipo)).toEqual(['CONVITE_CRIADO', 'CONVITE_ACEITO']);
    // Quem já faz parte não é convidado de novo.
    expect(await recusa(post('/convites', { email, papel: 'ADMIN' }))).toEqual([409, 'JA_E_MEMBRO']);
    // Convite aceito é imutável no banco.
    await comoApp(idAna, empresaAna, async () => {
      await expect(appDb.query('update convite set aceito_em = null, aceito_por = null where id = $1', [convite?.id])).rejects.toThrow(/aceito ou revogado e imutavel/);
    });

    // MEMBRO consulta os membros, sem e-mails, convites nem histórico; e não convida.
    const visaoDaCarol = await acessos(carol);
    expect(visaoDaCarol.papel).toBe('MEMBRO');
    expect(visaoDaCarol.membros.map((m) => [m.nome, m.papel, m.email, m.voce])).toEqual([
      ['Ana', 'ADMIN', null, false],
      ['Carol', 'MEMBRO', null, true],
    ]);
    expect([visaoDaCarol.convites, visaoDaCarol.eventos]).toEqual([[], []]);
    expect(await recusa(post('/convites', { email: novoEmail('intruso'), papel: 'MEMBRO' }, carol))).toEqual([403, 'SEM_PERMISSAO']);
  });

  it('convite expirado não é aceito; o relógio é o do servidor', async () => {
    const email = novoEmail('dora');
    const { token, resposta } = await convidar(email);
    const convite = resposta.convites.find((c) => c.email === email);
    const dora = await cadastrarCom('Dora', email);
    expect((await verConvite(token, dora)).statusCode).toBe(200);

    // Envelhece o convite direto no banco (o registro é imutável para a aplicação).
    await migrador.query('BEGIN');
    await migrador.query('ALTER TABLE convite DISABLE TRIGGER convite_protege');
    await migrador.query(`update convite set criado_em = now() - interval '4 days', expira_em = now() - interval '1 second' where id = $1`, [convite?.id]);
    await migrador.query('ALTER TABLE convite ENABLE TRIGGER convite_protege');
    await migrador.query('COMMIT');

    expect(await recusa(verConvite(token, dora))).toEqual([409, 'CONVITE_INVALIDO']);
    expect(await recusa(aceitar(token, dora))).toEqual([409, 'CONVITE_INVALIDO']);
    expect((await eu(dora)).empresas).toEqual([]);
    expect((await acessos()).convites.find((c) => c.id === convite?.id)?.situacao).toBe('EXPIRADO');

    // Um novo convite para o mesmo e-mail funciona; o expirado fica revogado no histórico.
    const novo = await convidar(email);
    expect(novo.resposta.convites.filter((c) => c.email === email).map((c) => c.situacao)).toEqual(['PENDENTE', 'REVOGADO']);
    expect((await aceitar(novo.token, dora)).statusCode).toBe(200);
  });

  it('revogar o convite invalida o link; reconvidar invalida o link anterior', async () => {
    const email = novoEmail('elis');
    const primeiro = await convidar(email);
    const elis = await cadastrarCom('Elis', email);
    const id = primeiro.resposta.convites.find((c) => c.email === email)?.id;

    expect(await recusa(post(`/convites/${id}/revogar`, {}, elis))).toEqual([404, 'EMPRESA_NAO_ENCONTRADA']);
    const revogado = (await post(`/convites/${id}/revogar`, {})).json() as AcessosDaEmpresa;
    expect(revogado.convites.find((c) => c.id === id)?.situacao).toBe('REVOGADO');
    expect(revogado.eventos.at(-1)?.tipo).toBe('CONVITE_REVOGADO');
    expect(await recusa(aceitar(primeiro.token, elis))).toEqual([409, 'CONVITE_INVALIDO']);
    expect(await recusa(post(`/convites/${id}/revogar`, {}))).toEqual([409, 'CONVITE_ENCERRADO']);
    expect(await recusa(post(`/convites/${randomUUID()}/revogar`, {}))).toEqual([404, 'CONVITE_NAO_ENCONTRADO']);

    // Dois convites seguidos: só o último link vale.
    const segundo = await convidar(email);
    const terceiro = await convidar(email, 'ADMIN');
    expect(await recusa(aceitar(segundo.token, elis))).toEqual([409, 'CONVITE_INVALIDO']);
    expect((await aceitar(terceiro.token, elis)).statusCode).toBe(200);
    expect((await eu(elis)).empresas[0]).toMatchObject({ id: empresaAna, papel: 'ADMIN' });
    // No banco há no máximo um convite em aberto por e-mail em cada empresa.
    await comoApp(idAna, empresaAna, async () => {
      const outro = novoEmail('duplicado');
      const inserir = () =>
        appDb.query(`insert into convite (empresa_id, email, papel, token_hash, expira_em, criado_por) values ($1, $2, 'MEMBRO', md5(random()::text) || md5(random()::text), now() + interval '1 day', $3)`, [empresaAna, outro, idAna]);
      await inserir();
      await expect(inserir()).rejects.toThrow(/convite_um_aberto_por_email/);
    });
  });
});

describe('papéis e último administrador', () => {
  it('ADMIN altera papéis; MEMBRO não; a empresa nunca fica sem ADMIN', async () => {
    const empresa = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Papéis');
    const email = novoEmail('fabio');
    const { token } = await convidar(email, 'MEMBRO', ana, empresa);
    const fabio = await cadastrarCom('Fábio', email);
    await aceitar(token, fabio);
    const idFabio = (await eu(fabio)).usuario.id;

    // Única ADMIN: não se rebaixa nem se remove, na API e no banco.
    expect(await recusa(put(`/membros/${idAna}`, { papel: 'MEMBRO' }, ana, empresa))).toEqual([409, 'ULTIMO_ADMIN']);
    expect(await recusa(post(`/membros/${idAna}/remover`, {}, ana, empresa))).toEqual([409, 'ULTIMO_ADMIN']);
    for (const comando of [`update membro set papel = 'MEMBRO' where empresa_id = $1 and usuario_id = $2`, `delete from membro where empresa_id = $1 and usuario_id = $2`]) {
      await comoApp(idAna, empresa, async () => {
        await expect(appDb.query(comando, [empresa, idAna])).rejects.toThrow(/ultimo administrador/);
      });
    }

    // MEMBRO não altera nada, nem pela API nem direto no banco.
    expect(await recusa(put(`/membros/${idFabio}`, { papel: 'ADMIN' }, fabio, empresa))).toEqual([403, 'SEM_PERMISSAO']);
    expect(await recusa(post(`/membros/${idAna}/remover`, {}, fabio, empresa))).toEqual([403, 'SEM_PERMISSAO']);
    await comoApp(idFabio, empresa, async () => {
      expect((await appDb.query(`update membro set papel = 'ADMIN' where empresa_id = $1 and usuario_id = $2`, [empresa, idFabio])).rowCount).toBe(0);
      expect((await appDb.query(`delete from membro where empresa_id = $1 and usuario_id = $2`, [empresa, idAna])).rowCount).toBe(0);
    });
    // A aplicação não inclui vínculos por conta própria, nem como ADMIN.
    await comoApp(idAna, empresa, async () => {
      await expect(appDb.query(`insert into membro (empresa_id, usuario_id, papel) values ($1, $2, 'ADMIN')`, [empresa, idBruno])).rejects.toThrow(/permission denied/);
    });

    // Promoção e rebaixamento, com histórico.
    expect((await put(`/membros/${idFabio}`, { papel: 'DONO' }, ana, empresa)).statusCode).toBe(400);
    expect(await recusa(put(`/membros/${idBruno}`, { papel: 'ADMIN' }, ana, empresa))).toEqual([404, 'MEMBRO_NAO_ENCONTRADO']);
    const promovido = (await put(`/membros/${idFabio}`, { papel: 'ADMIN' }, ana, empresa)).json() as AcessosDaEmpresa;
    expect(promovido.membros.map((m) => [m.nome, m.papel])).toEqual([['Ana', 'ADMIN'], ['Fábio', 'ADMIN']]);
    expect(promovido.eventos.at(-1)).toMatchObject({ tipo: 'PAPEL_ALTERADO', usuarioNome: 'Ana' });
    expect(promovido.eventos.at(-1)?.descricao).toBe('Papel de Fábio alterado de membro para administrador.');

    // Com dois ADMIN, Ana pode se rebaixar; aí deixa de poder alterar acessos.
    const rebaixada = (await put(`/membros/${idAna}`, { papel: 'MEMBRO' }, ana, empresa)).json() as AcessosDaEmpresa;
    expect(rebaixada.papel).toBe('MEMBRO');
    expect([rebaixada.convites, rebaixada.eventos]).toEqual([[], []]);
    expect(await recusa(put(`/membros/${idAna}`, { papel: 'ADMIN' }, ana, empresa))).toEqual([403, 'SEM_PERMISSAO']);
    // E Fábio, agora o único ADMIN, não pode sair.
    expect(await recusa(post(`/membros/${idFabio}/remover`, {}, fabio, empresa))).toEqual([409, 'ULTIMO_ADMIN']);
  });

  it('operações simultâneas não deixam a empresa sem ADMIN', async () => {
    // Dois administradores se rebaixam um ao outro ao mesmo tempo, várias vezes.
    for (let rodada = 0; rodada < 3; rodada++) {
      const empresa = await criarEmpresa(app, ana.cookie, `Construtora Exemplo Concorrência ${rodada}`);
      const email = novoEmail('gil');
      const { token } = await convidar(email, 'ADMIN', ana, empresa);
      const gil = await cadastrarCom('Gil', email);
      await aceitar(token, gil);
      const idGil = (await eu(gil)).usuario.id;

      const operacoes =
        rodada === 0
          ? [put(`/membros/${idGil}`, { papel: 'MEMBRO' }, ana, empresa), put(`/membros/${idAna}`, { papel: 'MEMBRO' }, gil, empresa)]
          : rodada === 1
            ? [post(`/membros/${idGil}/remover`, {}, ana, empresa), post(`/membros/${idAna}/remover`, {}, gil, empresa)]
            : // Cada um tira a si mesmo.
              [put(`/membros/${idAna}`, { papel: 'MEMBRO' }, ana, empresa), post(`/membros/${idGil}/remover`, {}, gil, empresa)];
      const respostas = await Promise.all(operacoes);
      // Exatamente uma passa; a outra é recusada (último ADMIN, ou quem pediu já não é ADMIN nem membro).
      expect(respostas.filter((r) => r.statusCode === 200), `rodada ${rodada}: ${respostas.map((r) => r.statusCode)}`).toHaveLength(1);
      expect([403, 404, 409]).toContain(respostas.find((r) => r.statusCode !== 200)?.statusCode);
      const admins = await migrador.query(`select count(*)::int as total from membro where empresa_id = $1 and papel = 'ADMIN'`, [empresa]);
      expect(admins.rows[0].total).toBe(1);
    }

    // O mesmo direto no banco, em duas conexões: a segunda espera a primeira e é recusada.
    const empresa = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Concorrência no Banco');
    const email = novoEmail('hugo');
    const { token } = await convidar(email, 'ADMIN', ana, empresa);
    const hugo = await cadastrarCom('Hugo', email);
    await aceitar(token, hugo);
    const idHugo = (await eu(hugo)).usuario.id;
    const outra = new pg.Client({ connectionString: config.urlApp });
    await outra.connect();
    try {
      const contexto = `select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`;
      const rebaixar = `update membro set papel = 'MEMBRO' where empresa_id = $1 and usuario_id = $2`;
      await appDb.query('BEGIN');
      await appDb.query(contexto, [idAna, empresa]);
      await appDb.query(rebaixar, [empresa, idHugo]); // Ana rebaixa Hugo e ainda não confirmou
      await outra.query('BEGIN');
      await outra.query(contexto, [idHugo, empresa]);
      const pendente = outra.query(rebaixar, [empresa, idAna]).then(
        () => 'passou',
        (erro: Error) => erro.message,
      ); // Hugo rebaixa Ana: fica esperando
      await new Promise((resolve) => setTimeout(resolve, 300));
      await appDb.query('COMMIT');
      expect(await pendente).toMatch(/ultimo administrador/);
      await outra.query('ROLLBACK');
    } finally {
      await outra.end();
    }
    const final = await migrador.query(`select usuario_id from membro where empresa_id = $1 and papel = 'ADMIN'`, [empresa]);
    expect(final.rows).toEqual([{ usuario_id: idAna }]);
  });
});

describe('revogação de acesso', () => {
  it('membro removido perde o acesso à empresa na hora; a conta e as outras empresas não são tocadas', async () => {
    const { sessao: ivo, id: idIvo, email } = await novoMembro('Ivo');
    const empresaDoIvo = await criarEmpresa(app, ivo.cookie, 'Empresa Exemplo do Ivo');
    const obra = await post('/obras', { nome: 'Obra Exemplo de Acesso', tipo: 'EMPREENDIMENTO' });
    const obraId = (obra.json() as { id: string }).id;
    expect((await get(`/obras/${obraId}`, ivo)).statusCode).toBe(200);

    const depois = (await post(`/membros/${idIvo}/remover`, {})).json() as AcessosDaEmpresa;
    expect(depois.membros.some((m) => m.usuarioId === idIvo)).toBe(false);
    expect(depois.eventos.at(-1)).toMatchObject({ tipo: 'MEMBRO_REMOVIDO', descricao: 'Acesso de Ivo à empresa revogado.' });

    // Com a mesma sessão, toda rota da empresa passa a responder como empresa inexistente.
    for (const url of ['/membros', '/obras', `/obras/${obraId}`, '/painel', '/documentos', '/parceiros']) {
      expect(await recusa(get(url, ivo)), url).toEqual([404, 'EMPRESA_NAO_ENCONTRADA']);
    }
    expect(await recusa(post('/obras', { nome: 'Tentativa após revogação', tipo: 'EMPREENDIMENTO' }, ivo))).toEqual([404, 'EMPRESA_NAO_ENCONTRADA']);
    // Um novo login também não devolve o acesso.
    const novoLogin = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', headers: { origin: ORIGEM }, payload: { email, password: ivo.senha } });
    expect(novoLogin.statusCode).toBe(200);
    const outraSessao = { ...ivo, cookie: novoLogin.cookies.map((c) => `${c.name}=${c.value}`).join('; ') };
    expect((await get('/membros', outraSessao)).statusCode).toBe(404);
    // O banco também não mostra nada da empresa a quem saiu.
    await comoApp(idIvo, empresaAna, async () => {
      for (const tabela of ['obra', 'membro', 'convite', 'acesso_evento']) expect((await appDb.query(`select 1 from ${tabela} where empresa_id = $1`, [empresaAna])).rowCount, tabela).toBe(0);
    });

    // A conta continua existindo e a outra empresa dele segue acessível.
    expect((await eu(ivo)).empresas.map((e) => e.id)).toEqual([empresaDoIvo]);
    expect((await get('/membros', ivo, empresaDoIvo)).statusCode).toBe(200);
    expect(await recusa(post(`/membros/${idIvo}/remover`, {}))).toEqual([404, 'MEMBRO_NAO_ENCONTRADO']);

    // Para voltar, só com um novo convite.
    const { token } = await convidar(email);
    expect((await aceitar(token, ivo)).statusCode).toBe(200);
    expect((await get(`/obras/${obraId}`, ivo)).statusCode).toBe(200);
  });

  it('administrador que não é o último pode sair da empresa', async () => {
    const empresa = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Saída');
    const email = novoEmail('joao');
    const { token } = await convidar(email, 'ADMIN', ana, empresa);
    const joao = await cadastrarCom('João', email);
    await aceitar(token, joao);
    const saida = await post(`/membros/${idAna}/remover`, {}, ana, empresa);
    expect([saida.statusCode, saida.json()]).toEqual([200, { saiu: true }]);
    expect((await get('/membros', ana, empresa)).statusCode).toBe(404);
    const visao = await acessos(joao, empresa);
    expect(visao.membros.map((m) => m.nome)).toEqual(['João']);
    expect(visao.eventos.at(-1)).toMatchObject({ tipo: 'MEMBRO_REMOVIDO', descricao: 'Ana saiu da empresa.' });
  });
});

describe('isolamento e limites do administrador', () => {
  it('administrador de outra empresa não consulta nem altera acessos daqui', async () => {
    const { id: idMembro } = await novoMembro('Katia');
    const pendente = await convidar(novoEmail('pendente'));
    const idConvite = pendente.resposta.convites[0]?.id;
    const antes = await acessos();

    const tentativas = [];
    for (const empresa of [empresaAna, empresaBruno]) {
      tentativas.push(
        await post('/convites', { email: novoEmail('intruso'), papel: 'ADMIN' }, bruno, empresa === empresaAna ? empresaAna : empresaBruno).then((r) => (empresa === empresaAna ? r : null)),
        empresa === empresaAna ? await get('/membros', bruno, empresaAna) : null,
        await post(`/convites/${idConvite}/revogar`, {}, bruno, empresa),
        await put(`/membros/${idMembro}`, { papel: 'ADMIN' }, bruno, empresa),
        await post(`/membros/${idMembro}/remover`, {}, bruno, empresa),
        await put(`/membros/${idAna}`, { papel: 'MEMBRO' }, bruno, empresa),
      );
    }
    for (const [i, t] of tentativas.entries()) if (t) expect(t.statusCode, `tentativa ${i}: ${t.body}`).toBe(404);
    expect(await acessos()).toEqual(antes);

    // O banco isola convites e histórico; nem com o contexto da empresa alheia.
    for (const contexto of [empresaBruno, empresaAna]) {
      await comoApp(idBruno, contexto, async () => {
        for (const tabela of ['convite', 'acesso_evento']) expect((await appDb.query(`select 1 from ${tabela} where empresa_id = $1`, [empresaAna])).rowCount, tabela).toBe(0);
        expect((await appDb.query(`update membro set papel = 'ADMIN' where empresa_id = $1 and usuario_id = $2`, [empresaAna, idMembro])).rowCount).toBe(0);
        expect((await appDb.query(`delete from membro where empresa_id = $1 and usuario_id = $2`, [empresaAna, idMembro])).rowCount).toBe(0);
      });
    }
    // Aceitar um convite não depende de contexto de empresa, mas o token de outra empresa não é adivinhável:
    // sem o token do e-mail, não há como entrar.
    expect(await recusa(aceitar(String(idConvite), bruno))).toEqual([409, 'CONVITE_INVALIDO']);
  });

  it('administrador não troca a senha de outro usuário nem alcança os tokens de recuperação dele', async () => {
    const { sessao: lia, id: idLia, email } = await novoMembro('Lia');
    // Lia pede a redefinição de senha: o token existe e está só no e-mail dela.
    const pedido = await app.inject({ method: 'POST', url: '/api/auth/request-password-reset', headers: { origin: ORIGEM }, payload: { email } });
    expect(pedido.statusCode).toBe(200);
    const tokenDaLia = /token=([A-Za-z0-9_%-]+)/.exec(caixaDeSaida.filter((m) => m.tipo === 'REDEFINICAO_SENHA' && m.para === email).at(-1)?.texto ?? '')?.[1];
    expect(tokenDaLia).toBeTruthy();

    // Nenhuma resposta dada à administradora contém senha, resumo de senha ou token.
    const respostas = [await get('/membros', ana), await pedir(app, 'GET', '/api/me', { cookie: ana.cookie }), await put(`/membros/${idLia}`, { papel: 'MEMBRO' })];
    for (const r of respostas) {
      expect(r.statusCode).toBe(200);
      expect(r.body).not.toContain(String(tokenDaLia));
      expect(r.body.toLowerCase()).not.toMatch(/password|senha|token|hash/);
    }
    // Não existem rotas administrativas sobre contas.
    const administrativas = [
      ['POST', '/api/auth/admin/set-user-password', { userId: idLia, newPassword: novaSenha() }],
      ['POST', '/api/auth/admin/impersonate-user', { userId: idLia }],
      ['POST', '/api/auth/admin/list-users', {}],
      ['POST', `/api/empresas/${empresaAna}/membros/${idLia}/senha`, { senha: novaSenha() }],
      ['PUT', `/api/empresas/${empresaAna}/membros/${idLia}`, { papel: 'MEMBRO', senha: novaSenha(), email: 'outro@exemplo.test' }],
    ] as const;
    for (const [metodo, url, payload] of administrativas) {
      const r = await pedir(app, metodo, url, { cookie: ana.cookie, payload });
      // A última é a rota de papel: aceita, mas ignora os campos que não são dela.
      expect([200, 404]).toContain(r.statusCode);
    }
    // Trocar a própria senha exige a senha atual; a de Ana não serve para a conta de Lia.
    const troca = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { origin: ORIGEM, cookie: ana.cookie }, payload: { currentPassword: ana.senha, newPassword: novaSenha() } });
    expect(troca.statusCode).toBe(200); // muda a senha DA ANA, e só a dela
    const loginDaLia = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', headers: { origin: ORIGEM }, payload: { email, password: lia.senha } });
    expect(loginDaLia.statusCode).toBe(200);
    // E-mail e senha de Lia continuam os mesmos no banco.
    const conta = await migrador.query('select email from auth_user where id = $1', [idLia]);
    expect(conta.rows[0].email).toBe(email);
  });
});
