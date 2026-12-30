import type { ErroResposta, Obra } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarApp } from '../src/app';
import { pool } from '../src/db/client';
import { cadastrar, criarEmpresa, pedir, type Sessao } from './apoio';

let app: FastifyInstance;
let ana: Sessao;
let empresa: string;

beforeAll(async () => {
  app = await criarApp();
  await app.ready();
  ana = await cadastrar(app, 'Ana');
  empresa = await criarEmpresa(app, ana.cookie, 'Construtora Exemplo Datas');
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

const criar = (campos: Record<string, unknown>) =>
  pedir(app, 'POST', `/api/empresas/${empresa}/obras`, {
    cookie: ana.cookie,
    payload: { nome: 'Obra de teste de datas', tipo: 'EMPREENDIMENTO', ...campos },
  });

const DATAS_INEXISTENTES = ['2026-02-31', '2026-04-31', '2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '2026-06-00'];

describe('datas da obra', () => {
  it.each(DATAS_INEXISTENTES)('criação recusa a data inexistente %s nos dois campos', async (data) => {
    const inicio = await criar({ dataInicio: data });
    expect(inicio.statusCode).toBe(400);
    const corpoInicio = inicio.json() as ErroResposta;
    expect(corpoInicio.codigo).toBe('DADOS_INVALIDOS');
    expect(corpoInicio.campos?.map((c) => c.campo)).toContain('dataInicio');

    const termino = await criar({ dataPrevisaoTermino: data });
    expect(termino.statusCode).toBe(400);
    expect((termino.json() as ErroResposta).campos?.map((c) => c.campo)).toContain('dataPrevisaoTermino');
  });

  it('criação aceita o último dia de fevereiro e 29/02 em ano bissexto', async () => {
    const comum = await criar({ dataInicio: '2026-02-28', dataPrevisaoTermino: '2026-04-30' });
    expect(comum.statusCode).toBe(201);
    expect(comum.json()).toMatchObject({ dataInicio: '2026-02-28', dataPrevisaoTermino: '2026-04-30' });

    const bissexto = await criar({ dataInicio: '2028-02-29', dataPrevisaoTermino: '2028-02-29' });
    expect(bissexto.statusCode).toBe(201);
    expect(bissexto.json()).toMatchObject({ dataInicio: '2028-02-29', dataPrevisaoTermino: '2028-02-29' });
  });

  it('edição recusa datas inexistentes e preserva a obra', async () => {
    const obra = (await criar({ dataInicio: '2027-01-10', dataPrevisaoTermino: '2027-06-30' })).json() as Obra;
    const editar = (campos: Record<string, unknown>, versao: number) =>
      pedir(app, 'PUT', `/api/empresas/${empresa}/obras/${obra.id}`, {
        cookie: ana.cookie,
        payload: { ...obra, ...campos, versao },
      });

    for (const data of DATAS_INEXISTENTES) {
      const inicio = await editar({ dataInicio: data }, obra.versao);
      expect(inicio.statusCode, `início ${data}`).toBe(400);
      const termino = await editar({ dataPrevisaoTermino: data }, obra.versao);
      expect(termino.statusCode, `término ${data}`).toBe(400);
    }

    const intacta = await pedir(app, 'GET', `/api/empresas/${empresa}/obras/${obra.id}`, { cookie: ana.cookie });
    expect(intacta.json()).toMatchObject({ dataInicio: '2027-01-10', dataPrevisaoTermino: '2027-06-30', versao: 1 });

    const bissexto = await editar({ dataInicio: '2028-02-29', dataPrevisaoTermino: '2028-03-31' }, obra.versao);
    expect(bissexto.statusCode).toBe(200);
    expect(bissexto.json()).toMatchObject({ dataInicio: '2028-02-29', dataPrevisaoTermino: '2028-03-31', versao: 2 });
  });
});
