import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { config } from './config';

export interface Mensagem {
  para: string;
  assunto: string;
  /** Texto simples. Os links ficam em linhas próprias, sem formatação. */
  texto: string;
  /** Tipo do envio, para quem captura localizar a mensagem (convite, confirmação, senha). */
  tipo: 'CONVITE' | 'CONFIRMACAO_EMAIL' | 'REDEFINICAO_SENHA';
}

export interface MensagemCapturada extends Mensagem {
  de: string;
  em: string;
}

/**
 * Caixa de saída em memória, usada só nos testes da API (transporte "memoria").
 * Nada sai da máquina.
 */
export const caixaDeSaida: MensagemCapturada[] = [];

let smtp: Transporter | null = null;

/**
 * Envia (ou captura) uma mensagem. O conteúdo carrega links com tokens de uso único,
 * então nunca é escrito no log da aplicação.
 *   memoria: guarda em `caixaDeSaida` (testes).
 *   arquivo: grava um JSON por mensagem em EMAIL_CAPTURA_DIR (desenvolvimento e prévias).
 *   smtp:    envia pelo provedor configurado (publicação).
 */
export async function enviarEmail(mensagem: Mensagem): Promise<void> {
  const capturada: MensagemCapturada = { ...mensagem, de: config.email.remetente, em: new Date().toISOString() };
  switch (config.email.transporte) {
    case 'memoria':
      caixaDeSaida.push(capturada);
      return;
    case 'arquivo': {
      await mkdir(config.email.capturaDir, { recursive: true });
      const nome = `${capturada.em.replace(/[:.]/g, '-')}-${mensagem.tipo.toLowerCase()}-${randomUUID().slice(0, 8)}.json`;
      await writeFile(resolve(config.email.capturaDir, nome), JSON.stringify(capturada, null, 2), { mode: 0o600 });
      return;
    }
    case 'smtp':
      smtp ??= nodemailer.createTransport(config.email.smtp());
      await smtp.sendMail({ from: config.email.remetente, to: mensagem.para, subject: mensagem.assunto, text: mensagem.texto });
      return;
  }
}

const rodape = '\n\nSe você não reconhece esta mensagem, ignore-a: nada muda sem o uso do link.\n\nGestão de Obras — CasaDigitalRP';

export const mensagens = {
  confirmacaoDeEmail: (para: string, nome: string, link: string): Mensagem => ({
    tipo: 'CONFIRMACAO_EMAIL',
    para,
    assunto: 'Confirme o seu e-mail — Gestão de Obras',
    texto: `Olá, ${nome}.\n\nPara confirmar o seu e-mail e ativar o acesso, abra o link abaixo. Ele vale por 24 horas e só pode ser usado uma vez.\n\n${link}${rodape}`,
  }),
  redefinicaoDeSenha: (para: string, nome: string, link: string): Mensagem => ({
    tipo: 'REDEFINICAO_SENHA',
    para,
    assunto: 'Redefinição de senha — Gestão de Obras',
    texto: `Olá, ${nome}.\n\nRecebemos um pedido para redefinir a sua senha. Abra o link abaixo para escolher uma nova. Ele vale por 1 hora e só pode ser usado uma vez.\n\n${link}${rodape}`,
  }),
  convite: (para: string, empresa: string, convidadoPor: string, papel: string, link: string, horas: number): Mensagem => ({
    tipo: 'CONVITE',
    para,
    assunto: `Convite para a empresa ${empresa} — Gestão de Obras`,
    texto: `Olá.\n\n${convidadoPor} convidou você para participar da empresa "${empresa}" no Gestão de Obras, como ${papel}.\n\nPara aceitar, abra o link abaixo e entre (ou crie a sua conta) com este mesmo e-mail. O convite vale por ${horas} horas e só pode ser usado uma vez.\n\n${link}${rodape}`,
  }),
};
