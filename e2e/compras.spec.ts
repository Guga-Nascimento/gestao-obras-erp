import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Rafael Exemplo', email: `rafael.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

async function itemDoOrcamento(page: Page, item: number, dados: { descricao: string; unidade: string; quantidade: string; preco: string }) {
  const rotulo = `do item ${item} da etapa 1`;
  await page.getByLabel(`Descrição ${rotulo}`).fill(dados.descricao);
  await page.getByLabel(`Unidade ${rotulo}`).fill(dados.unidade);
  await page.getByLabel(`Quantidade ${rotulo}`).fill(dados.quantidade);
  await page.getByLabel(`Preço unitário ${rotulo}`).fill(dados.preco);
}

async function cadastrarFornecedor(page: Page, nome: string, contato: string) {
  await page.getByLabel('Nome do parceiro').fill(nome);
  await page.getByLabel('Pessoa de contato (opcional)').fill(contato);
  await page.getByLabel('Telefone (opcional)').fill('(16) 5550-0100');
  await page.getByRole('button', { name: 'Cadastrar parceiro' }).click();
  await expect(page.getByRole('row', { name: new RegExp(nome) })).toContainText('Ativo');
  await expect(page.getByLabel('Nome do parceiro')).toHaveValue('');
}

test('compras: fornecedor, solicitação, duas cotações, comparativo e seleção', async ({ page }) => {
  // Preparação: conta, empresa, obra e orçamento aprovado (R$ 2.085,64).
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await page.getByLabel('Nome da empresa').fill(`Construtora Compras ${sufixo}`);
  await page.getByRole('button', { name: 'Criar empresa' }).click();
  await page.getByRole('link', { name: 'Nova obra' }).click();
  await page.getByRole('radio', { name: /Execução para cliente/ }).check();
  await page.getByLabel('Nome da obra').fill('Galpão Exemplo Jatobá');
  await page.getByRole('button', { name: 'Cadastrar obra' }).click();
  await page.getByRole('link', { name: 'Orçamento', exact: true }).click();
  await page.getByRole('button', { name: 'Criar orçamento' }).click();
  await page.getByRole('button', { name: 'Adicionar etapa' }).click();
  await page.getByLabel('Nome da etapa 1').fill('Fundação');
  await itemDoOrcamento(page, 1, { descricao: 'Concreto usinado', unidade: 'm³', quantidade: '10', preco: '100,01' });
  await page.getByRole('button', { name: 'Adicionar item na etapa 1' }).click();
  await itemDoOrcamento(page, 2, { descricao: 'Aço CA-50', unidade: 'kg', quantidade: '120,75', preco: '8,99' });
  await page.getByRole('button', { name: 'Aprovar revisão' }).click();
  await expect(page.getByText('Vigente: revisão 1, R$ 2.085,64.')).toBeVisible();

  // 1. Fornecedores.
  await page.getByRole('link', { name: 'Parceiros', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Parceiros', level: 1 })).toBeVisible();
  await cadastrarFornecedor(page, 'Concreteira Exemplo', 'Paula Fictícia');
  await cadastrarFornecedor(page, 'Aços Exemplo', 'Diego Fictício');

  // 2. Solicitação de compra a partir do orçamento vigente.
  await page.getByRole('link', { name: 'Compras', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nenhuma solicitação de compra' })).toBeVisible();
  await page.getByRole('link', { name: 'Nova solicitação' }).click();
  await page.getByLabel('Obra', { exact: true }).selectOption({ label: 'Galpão Exemplo Jatobá' });
  await expect(page.getByRole('heading', { name: 'Itens do orçamento — revisão 1' })).toBeVisible();
  await page.getByLabel('Título da solicitação').fill('Materiais da fundação');
  await page.getByLabel('Solicitar Concreto usinado').check();
  await page.getByLabel('Solicitar Aço CA-50').check();
  await expect(page.getByLabel('Quantidade solicitada de Aço CA-50')).toHaveValue('120,75');
  await page.getByRole('button', { name: 'Criar solicitação' }).click();
  await expect(page.getByRole('heading', { name: 'Solicitação nº 1 — Materiais da fundação' })).toBeVisible();
  await expect(page.getByText('Revisão 1 (vigente)')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nenhuma cotação registrada' })).toBeVisible();

  // 3. Primeira cotação: completa, com frete e desconto.
  await page.getByRole('button', { name: 'Registrar cotação' }).click();
  await page.getByLabel('Fornecedor', { exact: true }).selectOption({ label: 'Concreteira Exemplo' });
  await page.getByLabel('Preço unitário de Concreto usinado').fill('95,55');
  await page.getByLabel('Preço unitário de Aço CA-50').fill('8,49');
  await page.getByLabel('Prazo de entrega em dias (opcional)').fill('12');
  await page.getByLabel('Condições de pagamento (opcional)').fill('30/60 dias');
  await page.getByLabel('Frete em R$ (opcional)').fill('150,00');
  await page.getByLabel('Desconto em R$ (opcional)').fill('50,67');
  // 955,50 + 1.025,17 + 150,00 − 50,67
  await expect(page.getByTestId('previa-total-cotacao')).toHaveText('R$ 2.080,00');
  await page.getByRole('button', { name: 'Salvar cotação' }).click();
  const comparativo = page.getByTestId('comparativo');
  await expect(comparativo).toContainText('Concreteira Exemplo');

  // 4. Segunda cotação: salva com pendências (sem o aço e com concreto a mais) e não pode ser selecionada.
  await page.getByRole('button', { name: 'Registrar cotação' }).click();
  await page.getByLabel('Fornecedor', { exact: true }).selectOption({ label: 'Aços Exemplo' });
  await page.getByLabel('Quantidade ofertada de Concreto usinado').fill('12');
  await page.getByLabel('Preço unitário de Concreto usinado').fill('90,00');
  await page.getByLabel('Prazo de entrega em dias (opcional)').fill('20');
  await expect(page.getByText('Há 1 item sem preço.')).toBeVisible();
  await expect(page.getByText('quantidade diferente da solicitada')).toBeVisible();
  await page.getByRole('button', { name: 'Salvar cotação' }).click();
  await expect(comparativo).toContainText('sem preço');
  // A quantidade ofertada fica como foi informada e aparece como pendência.
  await expect(comparativo).toContainText('ofertado 12 m³: quantidade maior que a solicitada');
  await expect(comparativo).toContainText('Incompleta: 2 itens pendentes');
  await expect(comparativo.getByRole('row', { name: /^Diferença para o orçamento/ })).toContainText('incompleta');
  await expect(page.getByRole('button', { name: 'Selecionar cotação de Aços Exemplo' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Selecionar cotação de Concreteira Exemplo' })).toBeEnabled();
  await comparativo.screenshot({ path: 'test-results/capturas/comparativo-pendencias.png' });

  // Corrige a segunda proposta. "10,0000" equivale à quantidade solicitada "10".
  await page.getByRole('button', { name: 'Editar cotação de Aços Exemplo' }).click();
  await expect(page.getByLabel('Quantidade ofertada de Concreto usinado')).toHaveValue('12');
  await expect(page.getByLabel('Preço unitário de Concreto usinado')).toHaveValue('90,00');
  await page.getByLabel('Quantidade ofertada de Concreto usinado').fill('10,0000');
  await page.getByLabel('Preço unitário de Aço CA-50').fill('9,10');
  await expect(page.getByText('quantidade diferente da solicitada')).toHaveCount(0);
  await page.getByRole('button', { name: 'Salvar cotação' }).click();
  await expect(comparativo).not.toContainText('sem preço');
  await expect(comparativo).not.toContainText('quantidade maior');

  // 5. Comparativo: preços por item, materiais, frete, desconto, total final, prazo e diferença.
  const linha = (nome: string) => comparativo.getByRole('row', { name: new RegExp(`^${nome}`) });
  await expect(linha('Concreto usinado')).toContainText('R$ 100,01');
  await expect(linha('Concreto usinado')).toContainText('R$ 95,55');
  await expect(linha('Concreto usinado')).toContainText('R$ 90,00');
  await expect(linha('Total dos materiais')).toContainText('R$ 2.085,64'); // orçamento
  await expect(linha('Total dos materiais')).toContainText('R$ 1.980,67'); // Concreteira
  await expect(linha('Total dos materiais')).toContainText('R$ 1.998,83'); // Aços
  await expect(linha('Frete')).toContainText('R$ 150,00');
  await expect(linha('Desconto')).toContainText('− R$ 50,67');
  await expect(linha('Total final')).toContainText('R$ 2.080,00');
  await expect(linha('Total final')).toContainText('R$ 1.998,83');
  // Diferença = total final − referência (R$ 2.085,64), com frete e desconto incluídos.
  await expect(linha('Diferença para o orçamento')).toContainText('− R$ 5,64'); // 2.080,00 − 2.085,64
  await expect(linha('Diferença para o orçamento')).toContainText('− R$ 86,81'); // 1.998,83 − 2.085,64
  await expect(linha('Prazo de entrega')).toContainText('12 dias');
  await expect(linha('Prazo de entrega')).toContainText('20 dias');
  await expect(linha('Cobertura')).not.toContainText('Incompleta');
  await expect(page.getByTestId('coluna-Aços Exemplo')).toContainText('Menor total');
  await comparativo.screenshot({ path: 'test-results/capturas/comparativo.png' });
  await page.screenshot({ path: 'test-results/capturas/solicitacao.png', fullPage: true });

  // 6. Seleção com justificativa obrigatória.
  await page.getByRole('button', { name: 'Selecionar cotação de Concreteira Exemplo' }).click();
  await expect(page.getByRole('heading', { name: 'Selecionar a cotação de Concreteira Exemplo' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar seleção' }).click();
  await expect(page.getByTestId('vencedora')).toHaveCount(0); // sem justificativa, nada acontece
  await page.getByLabel('Justificativa da escolha').fill('Prazo de entrega menor, necessário para o cronograma da fundação.');
  await page.getByRole('button', { name: 'Confirmar seleção' }).click();

  const vencedora = page.getByTestId('vencedora');
  await expect(vencedora).toContainText('Cotação selecionada: Concreteira Exemplo');
  await expect(vencedora).toContainText('R$ 2.080,00');
  await expect(vencedora).toContainText(usuario.nome);
  await expect(vencedora).toContainText('Prazo de entrega menor, necessário para o cronograma da fundação.');
  await expect(page.getByTestId('coluna-Concreteira Exemplo')).toContainText('Selecionada');
  await expect(page.getByTestId('coluna-Aços Exemplo')).toContainText('Não selecionada');

  // Depois da seleção, nenhuma ação de alteração é oferecida.
  for (const nome of ['Registrar cotação', 'Editar solicitação', 'Cancelar solicitação', /Editar cotação de/, /Selecionar cotação de/]) {
    await expect(page.getByRole('button', { name: nome })).toHaveCount(0);
    await expect(page.getByRole('link', { name: nome })).toHaveCount(0);
  }
  await expect(page.getByRole('list').filter({ hasText: 'Solicitação criada' })).toContainText('Cotação de Concreteira Exemplo selecionada');

  // 7. Outra revisão do orçamento passa a vigente: a solicitação mantém e mostra a referência original.
  await page.getByRole('link', { name: 'Galpão Exemplo Jatobá' }).click();
  await page.getByRole('link', { name: 'Orçamento', exact: true }).click();
  await page.getByRole('button', { name: 'Nova revisão' }).click();
  await page.getByLabel('Preço unitário do item 1 da etapa 1').fill('120,00');
  await page.getByRole('button', { name: 'Aprovar revisão' }).click();
  await expect(page.getByText(/Vigente: revisão 2/)).toBeVisible();

  await page.getByRole('link', { name: 'Compras', exact: true }).click();
  await expect(page.getByRole('row', { name: /Materiais da fundação/ })).toContainText('Cotação selecionada');
  await page.getByRole('link', { name: 'Materiais da fundação' }).click();
  const aviso = page.getByTestId('aviso-revisao');
  await expect(aviso).toContainText('revisão 1');
  await expect(aviso).toContainText('A revisão vigente agora é a 2');
  await expect(page.getByText('Revisão 1 (substituída)')).toBeVisible();
  // Os valores de referência e os escolhidos continuam os originais.
  await expect(page.getByTestId('comparativo').getByRole('row', { name: /^Concreto usinado/ })).toContainText('R$ 100,01');
  await expect(page.getByTestId('vencedora')).toContainText('R$ 2.080,00');
});
