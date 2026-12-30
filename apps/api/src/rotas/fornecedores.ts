import {
  fornecedorAtualizarSchema,
  fornecedorCriarSchema,
  PAPEIS_PARCEIRO,
  parceiroAtualizarSchema,
  parceiroCriarSchema,
  type Fornecedor,
  type FornecedoresDaEmpresa,
  type ParceirosDaEmpresa,
} from '@gestao-obras/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import { parceiro } from '../db/schema';
import { ErroApp } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';

type LinhaParceiro = typeof parceiro.$inferSelect;

const uuid = z.uuid();
const naoEncontrado = () => new ErroApp(404, 'FORNECEDOR_NAO_ENCONTRADO', 'Fornecedor não encontrado.');
const parceiroNaoEncontrado = () => new ErroApp(404, 'PARCEIRO_NAO_ENCONTRADO', 'Parceiro não encontrado.');
const conflitoVersao = () =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', 'O cadastro foi alterado por outra pessoa. Recarregue e tente novamente.');

function paraFornecedor(linha: LinhaParceiro): Fornecedor {
  return {
    id: linha.id,
    nome: linha.nome,
    contatoNome: linha.contatoNome,
    telefone: linha.telefone,
    email: linha.email,
    observacoes: linha.observacoes,
    ativo: linha.ativo,
    ehFornecedor: linha.ehFornecedor,
    ehCliente: linha.ehCliente,
    versao: linha.versao,
    atualizadoEm: linha.atualizadoEm.toISOString(),
  };
}

type Campos = Partial<Pick<LinhaParceiro, 'nome' | 'contatoNome' | 'telefone' | 'email' | 'observacoes' | 'ativo' | 'ehFornecedor' | 'ehCliente'>>;

/** Atualização com controle de versão, comum a fornecedores e parceiros. */
async function atualizar(
  tx: Transacao,
  filtro: ReturnType<typeof and>,
  versao: number,
  dados: Campos,
  usuarioId: string,
  ausente: () => ErroApp,
): Promise<Fornecedor> {
  const [linha] = await tx
    .update(parceiro)
    .set({ ...dados, versao: sql`${parceiro.versao} + 1`, atualizadoPor: usuarioId, atualizadoEm: sql`now()` })
    .where(and(filtro, eq(parceiro.versao, versao)))
    .returning();
  if (linha) return paraFornecedor(linha);
  const [existe] = await tx.select({ id: parceiro.id }).from(parceiro).where(filtro);
  if (!existe) throw ausente();
  throw conflitoVersao();
}

const filtroPapel = z.object({ papel: z.enum(PAPEIS_PARCEIRO, { error: 'Papel inválido.' }).optional() });

export async function rotasFornecedores(app: FastifyInstance): Promise<void> {
  // -------------------------------------------------------------------------
  // Fornecedores (usado pelas cotações). Mantido como estava na entrega de compras.
  // -------------------------------------------------------------------------

  app.get('/api/empresas/:empresaId/fornecedores', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<FornecedoresDaEmpresa> => {
      const linhas = await tx
        .select()
        .from(parceiro)
        .where(and(eq(parceiro.empresaId, empresa.id), eq(parceiro.ehFornecedor, true)))
        .orderBy(asc(parceiro.nome));
      return { papel, fornecedores: linhas.map(paraFornecedor) };
    }),
  );

  app.post('/api/empresas/:empresaId/fornecedores', async (request, reply) => {
    const criado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const dados = fornecedorCriarSchema.parse(request.body);
      const [linha] = await tx
        .insert(parceiro)
        .values({ ...dados, empresaId: empresa.id, ehFornecedor: true, criadoPor: usuario.id, atualizadoPor: usuario.id })
        .returning();
      if (!linha) throw new Error('inclusão de fornecedor não retornou linha');
      return paraFornecedor(linha);
    });
    reply.status(201);
    return criado;
  });

  /** Edição e ativação/inativação. Não altera os papéis do parceiro. */
  app.put('/api/empresas/:empresaId/fornecedores/:fornecedorId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const id = uuid.safeParse((request.params as { fornecedorId?: unknown }).fornecedorId);
      if (!id.success) throw naoEncontrado();
      const { versao, ...dados } = fornecedorAtualizarSchema.parse(request.body);
      const filtro = and(eq(parceiro.id, id.data), eq(parceiro.empresaId, empresa.id), eq(parceiro.ehFornecedor, true));
      return atualizar(tx, filtro, versao, dados, usuario.id, naoEncontrado);
    }),
  );

  // -------------------------------------------------------------------------
  // Parceiros: o mesmo cadastro, com os papéis de fornecedor e de cliente.
  // Parceiros não são excluídos: ficam inativos.
  // -------------------------------------------------------------------------

  app.get('/api/empresas/:empresaId/parceiros', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<ParceirosDaEmpresa> => {
      const filtros = filtroPapel.parse(request.query);
      const linhas = await tx
        .select()
        .from(parceiro)
        .where(
          and(
            eq(parceiro.empresaId, empresa.id),
            filtros.papel === 'FORNECEDOR' ? eq(parceiro.ehFornecedor, true) : undefined,
            filtros.papel === 'CLIENTE' ? eq(parceiro.ehCliente, true) : undefined,
          ),
        )
        .orderBy(asc(parceiro.nome));
      return { papel, parceiros: linhas.map(paraFornecedor) };
    }),
  );

  app.post('/api/empresas/:empresaId/parceiros', async (request, reply) => {
    const criado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const dados = parceiroCriarSchema.parse(request.body);
      const [linha] = await tx
        .insert(parceiro)
        .values({ ...dados, empresaId: empresa.id, criadoPor: usuario.id, atualizadoPor: usuario.id })
        .returning();
      if (!linha) throw new Error('inclusão de parceiro não retornou linha');
      return paraFornecedor(linha);
    });
    reply.status(201);
    return criado;
  });

  app.put('/api/empresas/:empresaId/parceiros/:parceiroId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const id = uuid.safeParse((request.params as { parceiroId?: unknown }).parceiroId);
      if (!id.success) throw parceiroNaoEncontrado();
      const { versao, ...dados } = parceiroAtualizarSchema.parse(request.body);
      const filtro = and(eq(parceiro.id, id.data), eq(parceiro.empresaId, empresa.id));
      return atualizar(tx, filtro, versao, dados, usuario.id, parceiroNaoEncontrado);
    }),
  );
}
