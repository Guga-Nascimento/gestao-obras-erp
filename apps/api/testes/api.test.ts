import type { Me, Obra, Painel } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { cadastrar, criarEmpresa, entrar, novaSenha, novoEmail, ORIGEM, pedir, type Sessao } from './apoio';

let app: FastifyInstance;

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('cadastro, login e logout', () => {
  it('cadastra, mantém a sessão, encerra e volta a entrar', async () => {
    const sessao = await cadastrar(app, 'Ana');
    expect(sessao.cookie).not.toBe('');

    const eu = await pedir(app, 'GET', '/api/me', { cookie: sessao.cookie });
    expect(eu.statusCode).toBe(200);
    const me = eu.json() as Me;
    expect(me.usuario.email).toBe(sessao.email);
    expect(me.empresas).toEqual([]);

    const sair = await pedir(app, 'POST', '/api/auth/sign-out', { cookie: sessao.cookie, payload: {} });
    expect(sair.statusCode).toBe(200);

    // A sessão foi invalidada no servidor: o cookie antigo não serve mais.
    const depois = await pedir(app, 'GET', '/api/me', { cookie: sessao.cookie });
    expect(depois.statusCode).toBe(401);

    const novoLogin = await entrar(app, sessao.email, sessao.senha);
    expect(novoLogin.resposta.statusCode).toBe(200);
    const eu2 = await pedir(app, 'GET', '/api/me', { cookie: novoLogin.cookie });
    expect(eu2.statusCode).toBe(200);
  });

  it('recusa senha errada, senha curta e e-mail repetido', async () => {
    const sessao = await cadastrar(app, 'Bia');

    const errada = await entrar(app, sessao.email, novaSenha());
    expect(errada.resposta.statusCode).toBe(401);

    const curta = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: ORIGEM },
      payload: { name: 'Curta', email: novoEmail('curta'), password: 'abc12' },
    });
    expect(curta.statusCode).toBe(400);

    const repetido = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: ORIGEM },
      payload: { name: 'Bia 2', email: sessao.email, password: novaSenha() },
    });
    expect(repetido.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('não devolve a senha e a guarda somente como hash', async () => {
    const sessao = await cadastrar(app, 'Caio');
    const eu = await pedir(app, 'GET', '/api/me', { cookie: sessao.cookie });
    expect(eu.body).not.toContain(sessao.senha);

    const migrador = new pg.Client({ connectionString: config.urlMigrador() });
    await migrador.connect();
    try {
      const { rows } = await migrador.query<{ password: string }>(
        `select a.password from auth_account a join auth_user u on u.id = a.user_id where u.email = $1`,
        [sessao.email],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.password).toBeTruthy();
      expect(rows[0]?.password).not.toContain(sessao.senha);
    } finally {
      await migrador.end();
    }
  });

  it('marca o cookie de sessão como HttpOnly e SameSite', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: ORIGEM },
      payload: { name: 'Davi', email: novoEmail('davi'), password: novaSenha() },
    });
    const cabecalho = [resposta.headers['set-cookie']].flat().join('\n').toLowerCase();
    expect(cabecalho).toContain('httponly');
    expect(cabecalho).toContain('samesite=lax');
  });

  it('exige sessão nas rotas protegidas', async () => {
    expect((await pedir(app, 'GET', '/api/me')).statusCode).toBe(401);
    expect((await pedir(app, 'POST', '/api/empresas', { payload: { nome: 'Sem sessão' } })).statusCode).toBe(401);
  });
});

describe('empresas e obras', () => {
  let ana: Sessao;
  let empresaAna: string;

  beforeAll(async () => {
    ana = await cadastrar(app, 'Ana');
    empresaAna = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Alfa');
  });

  it('cria a empresa e vincula o criador como ADMIN', async () => {
    const me = (await pedir(app, 'GET', '/api/me', { cookie: ana.cookie })).json() as Me;
    expect(me.empresas).toEqual([{ id: empresaAna, nome: 'Construtora Exemplo Alfa', papel: 'ADMIN' }]);
  });

  it('permite ao usuário pertencer a mais de uma empresa', async () => {
    const segunda = await criarEmpresa(app, ana.cookie, 'Incorporadora Exemplo Beta');
    const me = (await pedir(app, 'GET', '/api/me', { cookie: ana.cookie })).json() as Me;
    expect(me.empresas.map((e) => e.id).sort()).toEqual([empresaAna, segunda].sort());
  });

  it('cadastra e edita obra do tipo EXECUCAO_CLIENTE', async () => {
    const criar = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: {
        nome: 'Residência Jardim das Acácias',
        codigo: 'OB-001',
        tipo: 'EXECUCAO_CLIENTE',
        clienteNome: 'Cliente Fictício Ltda',
        cidade: 'Ribeirão Preto',
        uf: 'sp',
        dataInicio: '2027-01-10',
        dataPrevisaoTermino: '2027-09-30',
      },
    });
    expect(criar.statusCode).toBe(201);
    const obra = criar.json() as Obra;
    expect(obra).toMatchObject({
      tipo: 'EXECUCAO_CLIENTE',
      status: 'PLANEJAMENTO',
      clienteNome: 'Cliente Fictício Ltda',
      uf: 'SP',
      versao: 1,
      empresaId: empresaAna,
    });

    const editar = await pedir(app, 'PUT', `/api/empresas/${empresaAna}/obras/${obra.id}`, {
      cookie: ana.cookie,
      payload: { ...obra, nome: 'Residência Jardim das Acácias — Fase 1', status: 'EM_ANDAMENTO', versao: obra.versao },
    });
    expect(editar.statusCode).toBe(200);
    expect(editar.json()).toMatchObject({
      nome: 'Residência Jardim das Acácias — Fase 1',
      status: 'EM_ANDAMENTO',
      tipo: 'EXECUCAO_CLIENTE',
      versao: 2,
    });

    const detalhe = await pedir(app, 'GET', `/api/empresas/${empresaAna}/obras/${obra.id}`, { cookie: ana.cookie });
    expect(detalhe.json()).toMatchObject({ status: 'EM_ANDAMENTO', versao: 2 });
  });

  it('cadastra e edita obra do tipo EMPREENDIMENTO (sem cliente)', async () => {
    const criar = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: { nome: 'Edifício Exemplo Aurora', tipo: 'EMPREENDIMENTO', clienteNome: 'Não deve ficar' },
    });
    expect(criar.statusCode).toBe(201);
    const obra = criar.json() as Obra;
    expect(obra).toMatchObject({ tipo: 'EMPREENDIMENTO', clienteNome: null });

    const editar = await pedir(app, 'PUT', `/api/empresas/${empresaAna}/obras/${obra.id}`, {
      cookie: ana.cookie,
      payload: { ...obra, descricao: 'Torre única com 48 unidades.', versao: obra.versao },
    });
    expect(editar.statusCode).toBe(200);
    expect(editar.json()).toMatchObject({
      tipo: 'EMPREENDIMENTO',
      descricao: 'Torre única com 48 unidades.',
      versao: 2,
    });
  });

  it('valida os dados da obra', async () => {
    const semTipo = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: { nome: 'Obra sem tipo' },
    });
    expect(semTipo.statusCode).toBe(400);

    const tipoInvalido = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: { nome: 'Obra', tipo: 'OUTRO' },
    });
    expect(tipoInvalido.statusCode).toBe(400);

    const datas = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: { nome: 'Obra', tipo: 'EMPREENDIMENTO', dataInicio: '2027-05-01', dataPrevisaoTermino: '2027-04-01' },
    });
    expect(datas.statusCode).toBe(400);
  });

  it('recusa edição com versão desatualizada e código repetido', async () => {
    const criar = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: { nome: 'Galpão Exemplo', tipo: 'EXECUCAO_CLIENTE', codigo: 'OB-777' },
    });
    const obra = criar.json() as Obra;

    const ok = await pedir(app, 'PUT', `/api/empresas/${empresaAna}/obras/${obra.id}`, {
      cookie: ana.cookie,
      payload: { ...obra, nome: 'Galpão Exemplo A', versao: 1 },
    });
    expect(ok.statusCode).toBe(200);

    const atrasada = await pedir(app, 'PUT', `/api/empresas/${empresaAna}/obras/${obra.id}`, {
      cookie: ana.cookie,
      payload: { ...obra, nome: 'Galpão Exemplo B', versao: 1 },
    });
    expect(atrasada.statusCode).toBe(409);

    const repetida = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: ana.cookie,
      payload: { nome: 'Outro galpão', tipo: 'EXECUCAO_CLIENTE', codigo: 'OB-777' },
    });
    expect(repetida.statusCode).toBe(409);
  });

  it('monta o painel com os dados reais do banco', async () => {
    const lista = (await pedir(app, 'GET', `/api/empresas/${empresaAna}/obras`, { cookie: ana.cookie })).json() as {
      obras: Obra[];
    };
    const painel = (
      await pedir(app, 'GET', `/api/empresas/${empresaAna}/painel`, { cookie: ana.cookie })
    ).json() as Painel;

    expect(painel.empresa).toEqual({ id: empresaAna, nome: 'Construtora Exemplo Alfa' });
    expect(painel.totalObras).toBe(lista.obras.length);
    expect(painel.porTipo.EXECUCAO_CLIENTE).toBe(lista.obras.filter((o) => o.tipo === 'EXECUCAO_CLIENTE').length);
    expect(painel.porTipo.EMPREENDIMENTO).toBe(lista.obras.filter((o) => o.tipo === 'EMPREENDIMENTO').length);
    expect(painel.porStatus.EM_ANDAMENTO).toBe(lista.obras.filter((o) => o.status === 'EM_ANDAMENTO').length);
    expect(painel.membros).toBe(1);
    expect(painel.recentes.length).toBeLessThanOrEqual(5);
  });

  it('recusa alteração vinda de outra origem', async () => {
    const semOrigem = await pedir(app, 'POST', '/api/empresas', {
      cookie: ana.cookie,
      origem: null,
      payload: { nome: 'Empresa sem origem' },
    });
    expect(semOrigem.statusCode).toBe(403);

    const outraOrigem = await pedir(app, 'POST', '/api/empresas', {
      cookie: ana.cookie,
      origem: 'https://site-malicioso.test',
      payload: { nome: 'Empresa de outra origem' },
    });
    expect(outraOrigem.statusCode).toBe(403);
  });
});
