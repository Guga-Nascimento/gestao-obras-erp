import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Dados fictícios, gerados a cada execução. Os e-mails ficam em test-results/emails.
const sufixo = randomUUID().slice(0, 8);
const admin = { nome: 'Renata Exemplo', email: `renata.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };
const membro = { nome: 'Sérgio Exemplo', email: `sergio.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };
const pastaEmails = resolve('test-results/emails');

/** Link do último e-mail capturado para o destinatário. */
function linkDoEmail(para: string, tipo: string): string {
  const mensagens = readdirSync(pastaEmails)
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((n) => JSON.parse(readFileSync(resolve(pastaEmails, n), 'utf8')) as { para: string; tipo: string; texto: string })
    .filter((m) => m.para === para && m.tipo === tipo);
  const link = /(https?:\/\/\S+)/.exec(mensagens.at(-1)?.texto ?? '')?.[1];
  if (!link) throw new Error(`e-mail ${tipo} para ${para} não capturado`);
  return new URL(link).pathname + new URL(link).search;
}

async function cadastrar(page: Page, pessoa: typeof admin, voltar = '') {
  await page.goto(`/cadastro${voltar}`);
  await page.getByLabel('Seu nome').fill(pessoa.nome);
  await page.getByLabel('E-mail').fill(pessoa.email);
  await page.getByLabel('Senha', { exact: true }).fill(pessoa.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
}

test('acessos: convite, aceite, MEMBRO só consulta, papel, revogação e recuperação de senha', async ({ browser }) => {
  // 1. Administradora cria a empresa e uma obra.
  const contextoAdmin = await browser.newContext();
  const a = await contextoAdmin.newPage();
  await cadastrar(a, admin);
  await expect(a.getByRole('heading', { name: `Olá, ${admin.nome}` })).toBeVisible();
  await a.getByLabel('Nome da empresa').fill(`Construtora Acessos ${sufixo}`);
  await a.getByRole('button', { name: 'Criar empresa' }).click();
  await expect(a.getByRole('heading', { name: 'Painel' })).toBeVisible();
  await a.getByRole('link', { name: 'Nova obra' }).click();
  await a.getByLabel('Nome da obra').fill('Obra Exemplo Equipe');
  await a.getByRole('radio', { name: /Empreendimento próprio/ }).check();
  await a.getByRole('button', { name: 'Cadastrar obra' }).click();
  await expect(a.getByRole('heading', { name: 'Obra Exemplo Equipe' })).toBeVisible();
  const urlObra = new URL(a.url()).pathname;

  // 2. Convite pela tela de equipe.
  await a.getByRole('link', { name: 'Equipe', exact: true }).click();
  await expect(a.getByTestId('membro-Renata Exemplo')).toContainText('(você)');
  await expect(a.getByLabel('Papel de Renata Exemplo')).toBeDisabled(); // única administradora
  await expect(a.getByTestId('membros')).toContainText('Único administrador');
  await a.getByLabel('E-mail do convidado').fill(membro.email.toUpperCase());
  await a.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(a.getByRole('status')).toContainText(`Convite enviado para ${membro.email}`);
  await expect(a.getByTestId('convites')).toContainText('Pendente');
  await a.screenshot({ path: 'test-results/capturas/equipe-admin.png', fullPage: true });

  // 3. O convidado abre o link, cria a conta com o mesmo e-mail e aceita.
  const linkConvite = linkDoEmail(membro.email, 'CONVITE');
  expect(linkConvite).toMatch(/^\/convite\/[A-Za-z0-9_-]{20,}$/);
  const contextoMembro = await browser.newContext();
  const m = await contextoMembro.newPage();
  await m.goto(linkConvite);
  await expect(m.getByText('entre com a conta do e-mail que recebeu a mensagem')).toBeVisible();
  await m.getByRole('link', { name: 'Criar conta' }).click();
  await m.getByLabel('Seu nome').fill(membro.nome);
  await m.getByLabel('E-mail').fill(membro.email);
  await m.getByLabel('Senha', { exact: true }).fill(membro.senha);
  await m.getByRole('button', { name: 'Criar conta' }).click();
  await expect(m.getByText(/Você foi convidado para participar da empresa/)).toBeVisible();
  await expect(m.getByText('membro', { exact: true })).toBeVisible();
  await m.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(m.getByRole('heading', { name: 'Painel' })).toBeVisible();

  // 4. MEMBRO consulta, sem controles de alteração.
  await expect(m.getByRole('link', { name: 'Nova obra' })).toHaveCount(0);
  await m.goto(urlObra);
  await expect(m.getByRole('heading', { name: 'Obra Exemplo Equipe' })).toBeVisible();
  await expect(m.getByRole('link', { name: 'Editar obra' })).toHaveCount(0);
  await m.getByRole('link', { name: 'Obras', exact: true }).click();
  await expect(m.getByRole('link', { name: 'Obra Exemplo Equipe', exact: true })).toBeVisible();
  await expect(m.getByRole('link', { name: 'Editar Obra Exemplo Equipe' })).toHaveCount(0);
  await expect(m.getByRole('link', { name: 'Nova obra' })).toHaveCount(0);
  // Endereço direto do formulário: aviso em vez do formulário.
  await m.goto(`${urlObra}/editar`);
  await expect(m.getByRole('heading', { name: 'Sem permissão para alterar obras' })).toBeVisible();
  await expect(m.getByLabel('Nome da obra')).toHaveCount(0);
  await m.getByRole('link', { name: 'Equipe', exact: true }).click();
  await expect(m.getByText('você é membro')).toBeVisible();
  await expect(m.getByTestId('membros')).not.toContainText(admin.email);
  await expect(m.getByRole('button', { name: 'Enviar convite' })).toHaveCount(0);
  await expect(m.getByRole('button', { name: /Revogar/ })).toHaveCount(0);
  await m.screenshot({ path: 'test-results/capturas/equipe-membro.png', fullPage: true });

  // O link do convite já foi usado.
  await m.goto(linkConvite);
  await expect(m.getByRole('alert')).toContainText('inválido, expirou ou já foi utilizado');

  // 5. Promoção a administrador; a interface do membro passa a oferecer edição.
  await a.reload();
  await expect(a.getByTestId('convites')).toContainText('Aceito');
  await a.getByLabel('Papel de Sérgio Exemplo').selectOption('ADMIN');
  await expect(a.getByRole('status')).toContainText('Papel alterado');
  await expect(a.getByLabel('Papel de Renata Exemplo')).toBeEnabled();
  await expect(a.getByTestId('historico-acessos')).toContainText('Papel de Sérgio Exemplo alterado de membro para administrador.');
  await m.goto(urlObra);
  await expect(m.getByRole('link', { name: 'Editar obra' })).toBeVisible();
  // E o rebaixamento de volta.
  await a.getByLabel('Papel de Sérgio Exemplo').selectOption('MEMBRO');
  await expect(a.getByTestId('historico-acessos')).toContainText('alterado de administrador para membro.');

  // 6. Revogação: o acesso termina na hora, inclusive na sessão já aberta.
  await a.getByRole('button', { name: 'Revogar acesso de Sérgio Exemplo' }).click();
  await a.getByRole('button', { name: 'Confirmar revogação' }).click();
  await expect(a.getByRole('status')).toContainText('Acesso revogado');
  await expect(a.getByTestId('membro-Sérgio Exemplo')).toHaveCount(0);
  await expect(a.getByTestId('historico-acessos')).toContainText('Acesso de Sérgio Exemplo à empresa revogado.');
  await m.goto(urlObra);
  await expect(m.getByRole('heading', { name: `Olá, ${membro.nome}` })).toBeVisible();
  await expect(m.getByText(`Construtora Acessos ${sufixo}`)).toHaveCount(0);

  // 7. Recuperação de senha do membro, pelo link do e-mail.
  const contextoSenha = await browser.newContext();
  const s = await contextoSenha.newPage();
  await s.goto('/entrar');
  await s.getByRole('link', { name: 'Esqueci minha senha' }).click();
  await s.getByLabel('E-mail').fill(membro.email);
  await s.getByRole('button', { name: 'Enviar link' }).click();
  await expect(s.getByRole('status')).toContainText('Se existir uma conta com esse e-mail');
  const linkSenha = linkDoEmail(membro.email, 'REDEFINICAO_SENHA');
  expect(linkSenha).toMatch(/^\/redefinir-senha\?token=/);
  const novaSenha = `Teste-${randomUUID()}`;
  await s.goto(linkSenha);
  await s.getByLabel('Nova senha', { exact: true }).fill(novaSenha);
  await s.getByLabel('Repita a nova senha').fill(novaSenha);
  await s.getByRole('button', { name: 'Alterar senha' }).click();
  await expect(s.getByRole('status')).toContainText('A sua senha foi alterada');
  // O mesmo link não serve de novo.
  await s.goto(linkSenha);
  await s.getByLabel('Nova senha', { exact: true }).fill(`Teste-${randomUUID()}`);
  await s.getByLabel('Repita a nova senha').fill('diferente-de-proposito');
  await s.getByRole('button', { name: 'Alterar senha' }).click();
  await expect(s.getByRole('alert')).toContainText('precisam ser iguais');
  await s.getByLabel('Repita a nova senha').fill(await s.getByLabel('Nova senha', { exact: true }).inputValue());
  await s.getByRole('button', { name: 'Alterar senha' }).click();
  await expect(s.getByRole('alert')).toContainText('inválido, expirou ou já foi utilizado');
  // A sessão aberta antes da troca foi encerrada; a nova senha entra.
  await m.goto('/');
  await expect(m.getByRole('heading', { name: 'Entrar' })).toBeVisible();
  await m.getByLabel('E-mail').fill(membro.email);
  await m.getByLabel('Senha', { exact: true }).fill(novaSenha);
  await m.getByRole('button', { name: 'Entrar' }).click();
  await expect(m.getByRole('heading', { name: `Olá, ${membro.nome}` })).toBeVisible();

  await Promise.all([contextoAdmin.close(), contextoMembro.close(), contextoSenha.close()]);
});
