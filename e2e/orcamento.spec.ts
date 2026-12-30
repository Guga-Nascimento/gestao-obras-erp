import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Helena Exemplo', email: `helena.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

async function preencherItem(
  page: Page,
  etapa: number,
  item: number,
  dados: { descricao: string; unidade: string; quantidade: string; preco: string },
) {
  const rotulo = `do item ${item} da etapa ${etapa}`;
  await page.getByLabel(`Descrição ${rotulo}`).fill(dados.descricao);
  await page.getByLabel(`Unidade ${rotulo}`).fill(dados.unidade);
  await page.getByLabel(`Quantidade ${rotulo}`).fill(dados.quantidade);
  await page.getByLabel(`Preço unitário ${rotulo}`).fill(dados.preco);
}

test('orçamento: criar, preencher, aprovar, revisar e preservar a versão anterior', async ({ page }) => {
  // Preparação: conta, empresa e obra.
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await page.getByLabel('Nome da empresa').fill(`Construtora Orçamento ${sufixo}`);
  await page.getByRole('button', { name: 'Criar empresa' }).click();
  await page.getByRole('link', { name: 'Nova obra' }).click();
  await page.getByRole('radio', { name: /Execução para cliente/ }).check();
  await page.getByLabel('Nome da obra').fill('Sobrado Exemplo Ipê');
  await page.getByRole('button', { name: 'Cadastrar obra' }).click();
  await expect(page.getByRole('heading', { name: 'Sobrado Exemplo Ipê', level: 1 })).toBeVisible();

  // 1. Criar o orçamento.
  await page.getByRole('link', { name: 'Orçamento', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Esta obra ainda não tem orçamento' })).toBeVisible();
  await page.getByRole('button', { name: 'Criar orçamento' }).click();
  await expect(page.getByRole('heading', { name: 'Revisão 1 — em edição' })).toBeVisible();

  // 2. Preencher etapas e itens. Caso de aceitação: 1,5 x R$ 100,01 = R$ 150,02.
  await page.getByRole('button', { name: 'Adicionar etapa' }).click();
  await page.getByLabel('Nome da etapa 1').fill('Fundação');
  await preencherItem(page, 1, 1, { descricao: 'Concreto usinado', unidade: 'm³', quantidade: '1,5', preco: '100,01' });
  await expect(page.getByTestId('total-item-1-1')).toHaveText('R$ 150,02');

  await page.getByRole('button', { name: 'Adicionar item na etapa 1' }).click();
  await preencherItem(page, 1, 2, { descricao: 'Aço CA-50', unidade: 'kg', quantidade: '120,75', preco: '8,99' });
  await expect(page.getByTestId('total-item-1-2')).toHaveText('R$ 1.085,54');
  await expect(page.getByTestId('subtotal-etapa-1')).toHaveText('R$ 1.235,56');

  await page.getByRole('button', { name: 'Adicionar etapa' }).click();
  await page.getByLabel('Nome da etapa 2').fill('Estrutura');
  await preencherItem(page, 2, 1, { descricao: 'Forma de madeira', unidade: 'm²', quantidade: '33,3333', preco: '45,67' });
  await expect(page.getByTestId('subtotal-etapa-2')).toHaveText('R$ 1.522,33');
  await expect(page.getByTestId('total-orcamento')).toHaveText('R$ 2.757,89');

  // Validação na tela: quantidade inválida não é enviada.
  await page.getByLabel('Quantidade do item 1 da etapa 2').fill('abc');
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('alert')).toContainText('Quantidade inválida no item 1 da etapa 2');
  await page.getByLabel('Quantidade do item 1 da etapa 2').fill('33,3333');

  // 3. Salvar o rascunho; depois de recarregar, o conteúdo vem do banco.
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('status')).toHaveText('Rascunho salvo.');
  await page.reload();
  await expect(page.getByLabel('Nome da etapa 2')).toHaveValue('Estrutura');
  await expect(page.getByLabel('Preço unitário do item 1 da etapa 1')).toHaveValue('100,01');
  await expect(page.getByTestId('total-orcamento')).toHaveText('R$ 2.757,89');
  await expect(page.getByTestId('revisao-1')).toContainText('Rascunho');

  // 4. Aprovar: registra responsável e data, e a revisão vira vigente e somente leitura.
  await page.getByRole('button', { name: 'Aprovar revisão' }).click();
  await expect(page.getByRole('heading', { name: 'Revisão 1', exact: true })).toBeVisible();
  await expect(page.getByText(`Aprovada por ${usuario.nome} em`)).toBeVisible();
  await expect(page.getByText('Vigente: revisão 1, R$ 2.757,89.')).toBeVisible();
  await expect(page.getByTestId('revisao-1')).toContainText('Vigente');
  await expect(page.getByTestId('revisao-1')).toContainText(usuario.nome);
  await expect(page.getByRole('button', { name: 'Salvar rascunho' })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);

  // 5. Nova revisão baseada na anterior: nasce com o mesmo conteúdo e não substitui a vigente.
  await page.getByRole('button', { name: 'Nova revisão' }).click();
  await expect(page.getByRole('heading', { name: 'Revisão 2 — em edição' })).toBeVisible();
  await expect(page.getByText('Baseada na revisão 1.')).toBeVisible();
  await expect(page.getByLabel('Descrição do item 1 da etapa 1')).toHaveValue('Concreto usinado');
  await expect(page.getByTestId('total-orcamento')).toHaveText('R$ 2.757,89');

  await page.getByLabel('Preço unitário do item 1 da etapa 1').fill('200,00');
  await page.getByRole('button', { name: 'Remover etapa 2' }).click();
  await expect(page.getByTestId('total-orcamento')).toHaveText('R$ 1.385,54');
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('status')).toHaveText('Rascunho salvo.');
  await expect(page.getByText('Vigente: revisão 1, R$ 2.757,89.')).toBeVisible();
  await expect(page.getByTestId('revisao-2')).toContainText('Rascunho');
  await expect(page.getByTestId('revisao-1')).toContainText('Vigente');

  // 6. Aprovar a revisão 2 substitui a vigente.
  await page.getByRole('button', { name: 'Aprovar revisão' }).click();
  await expect(page.getByText('Vigente: revisão 2, R$ 1.385,54.')).toBeVisible();
  await expect(page.getByTestId('revisao-2')).toContainText('Vigente');
  await expect(page.getByTestId('revisao-1')).toContainText('Substituída');
  await expect(page.getByTestId('revisao-1')).toContainText('R$ 2.757,89');
  await page.screenshot({ path: 'test-results/capturas/orcamento.png', fullPage: true });

  // 7. A versão anterior está preservada: etapas, itens e valores originais, sem edição.
  await page.getByRole('button', { name: 'Abrir revisão 1' }).click();
  await expect(page.getByRole('heading', { name: 'Revisão 1', exact: true })).toBeVisible();
  await expect(page.getByText('Esta revisão não pode ser alterada.')).toBeVisible();
  await expect(page.getByRole('heading', { name: '1. Fundação' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '2. Estrutura' })).toBeVisible();
  const linhaConcreto = page.getByRole('row', { name: /Concreto usinado/ });
  await expect(linhaConcreto).toContainText('1,5');
  await expect(linhaConcreto).toContainText('R$ 100,01');
  await expect(linhaConcreto).toContainText('R$ 150,02');
  await expect(page.getByRole('row', { name: /Forma de madeira/ })).toContainText('R$ 1.522,33');
  await expect(page.getByTestId('total-orcamento')).toHaveText('R$ 2.757,89');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Aprovar revisão' })).toHaveCount(0);
});
