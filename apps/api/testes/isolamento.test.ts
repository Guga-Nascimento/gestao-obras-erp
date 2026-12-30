import type { Me, Obra } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db/client';
import { cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';

let app: FastifyInstance;
let ana: Sessao;
let bruno: Sessao;
let empresaAna: string;
let empresaBruno: string;
let obraAna: Obra;
let idAna: string;
let idBruno: string;

beforeAll(async () => {
  app = await criarApp();
  await app.ready();

  ana = await cadastrar(app, 'Ana');
  bruno = await cadastrar(app, 'Bruno');
  empresaAna = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Alfa');
  empresaBruno = await criarEmpresa(app, bruno.cookie, 'Construtora Exemplo Ômega');

  const criada = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
    cookie: ana.cookie,
    payload: { nome: 'Obra sigilosa da Alfa', tipo: 'EXECUCAO_CLIENTE', clienteNome: 'Cliente Fictício' },
  });
  obraAna = criada.json() as Obra;

  idAna = ((await pedir(app, 'GET', '/api/me', { cookie: ana.cookie })).json() as Me).usuario.id;
  idBruno = ((await pedir(app, 'GET', '/api/me', { cookie: bruno.cookie })).json() as Me).usuario.id;
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('isolamento pela API', () => {
  it('permite o acesso à própria empresa', async () => {
    const lista = await pedir(app, 'GET', `/api/empresas/${empresaAna}/obras`, { cookie: ana.cookie });
    expect(lista.statusCode).toBe(200);
    expect((lista.json() as { obras: Obra[] }).obras.map((o) => o.id)).toContain(obraAna.id);
  });

  it('não lista a empresa de outro usuário', async () => {
    const me = (await pedir(app, 'GET', '/api/me', { cookie: bruno.cookie })).json() as Me;
    expect(me.empresas.map((e) => e.id)).toEqual([empresaBruno]);
  });

  it('nega leitura de painel, lista e obra de outra empresa', async () => {
    for (const url of [
      `/api/empresas/${empresaAna}/painel`,
      `/api/empresas/${empresaAna}/obras`,
      `/api/empresas/${empresaAna}/obras/${obraAna.id}`,
    ]) {
      const resposta = await pedir(app, 'GET', url, { cookie: bruno.cookie });
      expect(resposta.statusCode, url).toBe(404);
      expect(resposta.body, url).not.toContain('sigilosa');
    }
  });

  it('nega leitura da obra alheia pela rota da própria empresa', async () => {
    const resposta = await pedir(app, 'GET', `/api/empresas/${empresaBruno}/obras/${obraAna.id}`, {
      cookie: bruno.cookie,
    });
    expect(resposta.statusCode).toBe(404);
  });

  it('nega inclusão de obra em outra empresa', async () => {
    const resposta = await pedir(app, 'POST', `/api/empresas/${empresaAna}/obras`, {
      cookie: bruno.cookie,
      payload: { nome: 'Obra intrusa', tipo: 'EMPREENDIMENTO' },
    });
    expect(resposta.statusCode).toBe(404);
  });

  it('nega alteração de obra de outra empresa, por qualquer rota', async () => {
    const corpo = { ...obraAna, nome: 'Alterada por Bruno', versao: obraAna.versao };

    const direta = await pedir(app, 'PUT', `/api/empresas/${empresaAna}/obras/${obraAna.id}`, {
      cookie: bruno.cookie,
      payload: corpo,
    });
    expect(direta.statusCode).toBe(404);

    const cruzada = await pedir(app, 'PUT', `/api/empresas/${empresaBruno}/obras/${obraAna.id}`, {
      cookie: bruno.cookie,
      payload: corpo,
    });
    expect(cruzada.statusCode).toBe(404);

    // Um empresaId enviado no corpo é ignorado: a empresa vem só da rota já validada.
    const comEmpresaNoCorpo = await pedir(app, 'POST', `/api/empresas/${empresaBruno}/obras`, {
      cookie: bruno.cookie,
      payload: { nome: 'Obra com empresa forjada', tipo: 'EMPREENDIMENTO', empresaId: empresaAna },
    });
    expect(comEmpresaNoCorpo.statusCode).toBe(201);
    expect((comEmpresaNoCorpo.json() as Obra).empresaId).toBe(empresaBruno);

    const intacta = await pedir(app, 'GET', `/api/empresas/${empresaAna}/obras/${obraAna.id}`, { cookie: ana.cookie });
    expect(intacta.json()).toMatchObject({ nome: 'Obra sigilosa da Alfa', versao: 1 });
  });
});

describe('isolamento no banco (RLS), sem passar pela API', () => {
  let cliente: pg.Client;

  /** Executa consultas como gestao_app, em transação, com o contexto informado. */
  async function comoApp<T>(usuarioId: string, empresaId: string, fn: () => Promise<T>): Promise<T> {
    await cliente.query('BEGIN');
    try {
      await cliente.query(`select set_config('app.usuario_id', $1, true), set_config('app.empresa_id', $2, true)`, [
        usuarioId,
        empresaId,
      ]);
      return await fn();
    } finally {
      await cliente.query('ROLLBACK');
    }
  }

  beforeAll(async () => {
    cliente = new pg.Client({ connectionString: config.urlApp });
    await cliente.connect();
  });

  afterAll(async () => {
    await cliente.end();
  });

  it('o papel da aplicação não é superusuário, não tem BYPASSRLS e não é dono das tabelas', async () => {
    const { rows } = await cliente.query<{ usuario: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `select current_user as usuario, rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(rows[0]).toEqual({ usuario: 'gestao_app', rolsuper: false, rolbypassrls: false });

    const tabelas = await cliente.query<{ tablename: string; tableowner: string; rowsecurity: boolean }>(
      `select tablename, tableowner, rowsecurity from pg_tables where schemaname = 'public' order by tablename`,
    );
    expect(tabelas.rows.length).toBeGreaterThan(0);
    for (const t of tabelas.rows) expect(t.tableowner, t.tablename).toBe('gestao_migrator');

    // Toda tabela de negócio tem RLS; só as tabelas de identidade ficam de fora: as da
    // biblioteca de autenticação (auth_*) e a de tokens de confirmação já usados, que guarda
    // só resumos e não tem dado de empresa.
    const semRls = tabelas.rows.filter((t) => !t.rowsecurity).map((t) => t.tablename);
    expect(semRls).toEqual(['auth_account', 'auth_session', 'auth_user', 'auth_verification', 'token_usado']);
    expect(tabelas.rows.filter((t) => t.rowsecurity).length).toBeGreaterThanOrEqual(12);
  });

  it('sem contexto, nenhuma linha de negócio é visível', async () => {
    for (const tabela of ['empresa', 'membro', 'obra']) {
      const { rowCount } = await cliente.query(`select 1 from ${tabela}`);
      expect(rowCount, tabela).toBe(0);
    }
  });

  it('com o contexto correto, a dona enxerga a própria obra', async () => {
    const linhas = await comoApp(idAna, empresaAna, async () => (await cliente.query('select id from obra')).rows);
    expect(linhas.map((l: { id: string }) => l.id)).toContain(obraAna.id);
  });

  it('forjar a empresa no contexto não dá acesso: o banco confere o vínculo', async () => {
    await comoApp(idBruno, empresaAna, async () => {
      expect((await cliente.query('select 1 from obra')).rowCount).toBe(0);
      expect((await cliente.query('select 1 from empresa where id = $1', [empresaAna])).rowCount).toBe(0);
      expect((await cliente.query('select 1 from membro where empresa_id = $1', [empresaAna])).rowCount).toBe(0);

      const alteradas = await cliente.query(`update obra set nome = 'Invadida' where id = $1`, [obraAna.id]);
      expect(alteradas.rowCount).toBe(0);
    });
  });

  it('não insere obra em empresa alheia nem move obra para outra empresa', async () => {
    await comoApp(idBruno, empresaAna, async () => {
      await expect(
        cliente.query(
          `insert into obra (empresa_id, nome, tipo, criado_por, atualizado_por)
           values ($1, 'Obra intrusa', 'EMPREENDIMENTO', $2, $2)`,
          [empresaAna, idBruno],
        ),
      ).rejects.toThrow(/row-level security/);
    });

    // Bruno, na própria empresa, não consegue gravar linha apontando para a empresa da Ana.
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        cliente.query(
          `insert into obra (empresa_id, nome, tipo, criado_por, atualizado_por)
           values ($1, 'Obra desviada', 'EMPREENDIMENTO', $2, $2)`,
          [empresaAna, idBruno],
        ),
      ).rejects.toThrow(/row-level security/);
    });

    // Ana não consegue transferir a própria obra para a empresa do Bruno.
    await comoApp(idAna, empresaAna, async () => {
      await expect(
        cliente.query(`update obra set empresa_id = $1 where id = $2`, [empresaBruno, obraAna.id]),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('a aplicação não insere em empresa/membro diretamente nem exclui obras', async () => {
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        cliente.query(`insert into membro (empresa_id, usuario_id, papel) values ($1, $2, 'ADMIN')`, [
          empresaAna,
          idBruno,
        ]),
      ).rejects.toThrow(/permission denied/);
    });
    await comoApp(idBruno, empresaBruno, async () => {
      await expect(
        cliente.query(`insert into empresa (nome, criado_por) values ('Empresa direta', $1)`, [idBruno]),
      ).rejects.toThrow(/permission denied/);
    });
    await comoApp(idAna, empresaAna, async () => {
      await expect(cliente.query(`delete from obra where id = $1`, [obraAna.id])).rejects.toThrow(/permission denied/);
    });
  });
});
