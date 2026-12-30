// Gestão de acessos: membros da empresa e convites.
import { z } from 'zod';
import type { PapelMembro } from './index';

export const ROTULO_PAPEL: Record<PapelMembro, string> = { ADMIN: 'Administrador', MEMBRO: 'Membro' };

// Lista repetida aqui (e não importada do índice) para não criar dependência circular.
const papel = z.enum(['ADMIN', 'MEMBRO'] satisfies PapelMembro[], { error: 'Selecione o papel.' });

export const conviteCriarSchema = z.object({
  email: z
    .string({ error: 'Informe o e-mail do convidado.' })
    .trim()
    .toLowerCase()
    .pipe(z.email('Informe um e-mail válido.').max(254, 'Use no máximo 254 caracteres.')),
  papel,
});
export const membroPapelSchema = z.object({ papel });
export const confirmarEmailSchema = z.object({ token: z.string({ error: 'Link inválido.' }).min(10, 'Link inválido.').max(2000, 'Link inválido.') });

export type ConviteCriar = z.infer<typeof conviteCriarSchema>;

export interface MembroDaEmpresa {
  usuarioId: string;
  nome: string;
  /** Visível só para ADMIN. */
  email: string | null;
  papel: PapelMembro;
  desde: string;
  /** Verdadeiro na linha do próprio usuário. */
  voce: boolean;
}

/** PENDENTE e EXPIRADO vêm do relógio do servidor; ACEITO e REVOGADO são gravados. */
export type SituacaoConvite = 'PENDENTE' | 'EXPIRADO' | 'ACEITO' | 'REVOGADO';
export const ROTULO_SITUACAO_CONVITE: Record<SituacaoConvite, string> = { PENDENTE: 'Pendente', EXPIRADO: 'Expirado', ACEITO: 'Aceito', REVOGADO: 'Revogado' };

export interface Convite {
  id: string;
  email: string;
  papel: PapelMembro;
  situacao: SituacaoConvite;
  expiraEm: string;
  criadoPorNome: string;
  criadoEm: string;
}

export interface AcessoEvento {
  id: string;
  tipo: string;
  descricao: string;
  usuarioNome: string;
  criadoEm: string;
}

export interface AcessosDaEmpresa {
  papel: PapelMembro;
  membros: MembroDaEmpresa[];
  /** Convites e histórico só chegam para ADMIN; para MEMBRO vêm vazios. */
  convites: Convite[];
  eventos: AcessoEvento[];
}

/** O que a tela de aceite mostra. O e-mail convidado não é revelado. */
export interface ConviteParaAceitar {
  empresaNome: string;
  papel: PapelMembro;
  emailConfere: boolean;
  jaMembro: boolean;
}
