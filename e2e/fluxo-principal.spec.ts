import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Marina Exemplo', email: `marina.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };
const intruso = { nome: 'Otávio Exemplo', email: `otavio.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };
const empresaA = `Construtora Exemplo ${sufixo}`;
const empresaB = `Incorporadora Exemplo ${sufixo}`;

async function criarConta(page: Page, dados: typeof usuario) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/entrar$/);
  await page.getByRole('link', { name: 'Criar conta' }).click();
  await page.getByLabel('Seu nome').fill(dados.nome);
  await page.getByLabel('E-mail').fill(dados.email);
  await page.getByLabel('Senha', { exact: true }).fill(dados.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('heading', { name: `Olá, ${dados.nome}` })).toBeVisible();
}

async function criarEmpresa(page: Page, nome: string) {
  await page.getByLabel('Nome da empresa').fill(nome);
  await page.getByRole('button', { name: 'Criar empresa' }).click();
  await expect(page.getByRole('heading', { name: 'Painel', level: 1 })).toBeVisible();
  await expect(page.getByRole('main').getByText(nome)).toBeVisible();
}

test('fluxo principal: conta, empresa, obras dos dois tipos, painel, troca de empresa e isolamento', async ({
  page,
  browser,
}) => {
  // 1. Cadastro de usuário e criação da empresa.
  await criarConta(page, usuario);
  await criarEmpresa(page, empresaA);
  const urlEmpresaA = page.url();
  await expect(page.getByTestId('total-obras')).toHaveText('0');
  await expect(page.getByRole('heading', { name: 'Nenhuma obra cadastrada' })).toBeVisible();

  // 2. Obra executada para cliente.
  await page.getByRole('link', { name: 'Nova obra' }).click();
  await page.getByRole('radio', { name: /Execução para cliente/ }).check();
  await page.getByLabel('Nome da obra').fill('Residência Jardim das Acácias');
  await page.getByLabel('Código interno (opcional)').fill('OB-001');
  await page.getByLabel('Cliente (opcional)').fill('Cliente Fictício Ltda');
  await page.getByLabel('Cidade (opcional)').fill('Ribeirão Preto');
  await page.getByLabel('UF (opcional)').fill('sp');
  await page.getByLabel('Início (opcional)').fill('2027-01-10');
  await page.getByLabel('Previsão de término (opcional)').fill('2027-09-30');
  await page.getByRole('button', { name: 'Cadastrar obra' }).click();

  await expect(page.getByRole('heading', { name: 'Residência Jardim das Acácias', level: 1 })).toBeVisible();
  await expect(page.getByText('Execução para cliente')).toBeVisible();
  await expect(page.getByText('Cliente Fictício Ltda')).toBeVisible();
  await expect(page.getByText('30/09/2027')).toBeVisible();
  await expect(page.getByText('Ribeirão Preto/SP')).toBeVisible();

  // 3. Edição: o tipo não muda; status e nome mudam.
  await page.getByRole('link', { name: 'Editar obra' }).click();
  await expect(page.getByText('O tipo é definido no cadastro e não pode ser alterado.')).toBeVisible();
  await page.getByLabel('Nome da obra').fill('Residência Jardim das Acácias — Fase 1');
  await page.getByLabel('Status').selectOption({ label: 'Em andamento' });
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByRole('heading', { name: 'Residência Jardim das Acácias — Fase 1', level: 1 })).toBeVisible();
  await expect(page.getByText('Em andamento')).toBeVisible();

  // 4. Empreendimento próprio: não há campo de cliente.
  await page.getByRole('link', { name: 'Obras', exact: true }).click();
  await page.getByRole('link', { name: 'Nova obra' }).click();
  await page.getByRole('radio', { name: /Empreendimento próprio/ }).check();
  await expect(page.getByLabel('Cliente (opcional)')).toHaveCount(0);
  await page.getByLabel('Nome da obra').fill('Edifício Exemplo Aurora');
  await page.getByLabel('Descrição (opcional)').fill('Torre única com 48 unidades.');
  await page.getByRole('button', { name: 'Cadastrar obra' }).click();
  await expect(page.getByRole('heading', { name: 'Edifício Exemplo Aurora', level: 1 })).toBeVisible();
  await expect(page.getByText('Empreendimento próprio')).toBeVisible();

  // 5. Listagem e filtro por tipo.
  await page.getByRole('link', { name: 'Obras', exact: true }).click();
  await expect(page.getByRole('row')).toHaveCount(3); // cabeçalho + 2 obras
  await page.getByRole('button', { name: 'Empreendimento próprio' }).click();
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Edifício Exemplo Aurora', exact: true })).toBeVisible();

  // 6. Painel com os números reais do banco.
  await page.getByRole('link', { name: 'Painel', exact: true }).click();
  await expect(page.getByTestId('total-obras')).toHaveText('2');
  await expect(page.getByTestId('total-execucao')).toHaveText('1');
  await expect(page.getByTestId('total-empreendimento')).toHaveText('1');
  await expect(page.getByRole('link', { name: 'Edifício Exemplo Aurora', exact: true })).toBeVisible();
  // Identidade visual: um único logo visível por tema.
  await expect(page.getByRole('banner').getByRole('img', { name: 'CasaDigitalRP' })).toHaveCount(1);
  await page.screenshot({ path: 'test-results/capturas/painel.png', fullPage: true });

  // 7. Segunda empresa e seleção de empresa: cada uma mostra só os próprios dados.
  await page.getByLabel('Empresa', { exact: true }).selectOption({ label: 'Gerenciar empresas…' });
  await expect(page.getByRole('heading', { name: 'Suas empresas' })).toBeVisible();
  await criarEmpresa(page, empresaB);
  await expect(page.getByTestId('total-obras')).toHaveText('0');
  await page.getByLabel('Empresa', { exact: true }).selectOption({ label: empresaA });
  await expect(page.getByTestId('total-obras')).toHaveText('2');

  // 8. Logout encerra o acesso; login devolve à última empresa usada.
  await page.getByRole('button', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto(urlEmpresaA);
  await expect(page).toHaveURL(/\/entrar$/);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Painel', level: 1 })).toBeVisible();
  await expect(page.getByTestId('total-obras')).toHaveText('2');

  // 9. Outro usuário não alcança a empresa nem os dados dela.
  const outroContexto = await browser.newContext();
  const outraPagina = await outroContexto.newPage();
  await criarConta(outraPagina, intruso);
  await outraPagina.goto(urlEmpresaA);
  await expect(outraPagina).toHaveURL(/\/empresas$/);
  await expect(outraPagina.getByText(empresaA)).toHaveCount(0);
  const idEmpresaA = new URL(urlEmpresaA).pathname.split('/')[2];
  const tentativa = await outraPagina.request.get(`/api/empresas/${idEmpresaA}/obras`);
  expect(tentativa.status()).toBe(404);
  expect(await tentativa.text()).not.toContain('Aurora');
  await outroContexto.close();
});
