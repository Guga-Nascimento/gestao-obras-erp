import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { prepararPedidoEmitido } from './apoio';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Otília Exemplo', email: `otilia.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

test('financeiro: pedido, documento a pagar, baixa parcial, quitação, estorno, a receber e painel', async ({ page, baseURL }) => {
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('heading', { name: `Olá, ${usuario.nome}` })).toBeVisible();
  const { empresaId, pedidoId } = await prepararPedidoEmitido(page, baseURL ?? '', `Construtora Financeiro ${sufixo}`);
  const base = `/e/${empresaId}`;

  // 1. Conta financeira com saldo inicial.
  await page.goto(`${base}/financeiro/contas`);
  await page.getByLabel('Nome da conta').fill('Banco Exemplo');
  await page.getByLabel('Saldo inicial (R$)').fill('10.000,00');
  await page.getByLabel('Data de abertura').fill('2026-01-01');
  await page.getByRole('button', { name: 'Cadastrar conta' }).click();
  const conta = page.getByTestId('conta-Banco Exemplo');
  await expect(conta).toContainText('R$ 10.000,00');
  await expect(conta).toContainText(usuario.nome);

  // 2. Do pedido ao documento a pagar: ação explícita, limitada ao saldo a faturar.
  await page.goto(`${base}/pedidos/${pedidoId}`);
  await expect(page.getByTestId('total-contratado')).toHaveText('R$ 2.080,00');
  await expect(page.getByTestId('documentado')).toHaveText('R$ 0,00');
  await expect(page.getByTestId('saldo-a-faturar')).toHaveText('R$ 2.080,00');
  await page.getByRole('button', { name: 'Gerar documento a pagar' }).click();
  await expect(page.getByLabel('Valor principal (R$)')).toHaveValue('2.080,00');
  await page.getByLabel('Número de parcelas').fill('2');
  await page.getByLabel('Primeiro vencimento').fill('2099-01-10');
  await page.getByRole('button', { name: 'Gerar parcelas' }).click();
  await expect(page.getByLabel('Valor da parcela 1')).toHaveValue('1.040,00');
  await expect(page.getByLabel('Vencimento da parcela 2')).toHaveValue('2099-02-10');
  await expect(page.getByTestId('soma-parcelas')).toHaveText('R$ 2.080,00');
  // Soma diferente do principal não é enviada.
  await page.getByLabel('Valor da parcela 2').fill('1.000,00');
  await page.getByRole('button', { name: 'Gerar documento', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('exatamente igual ao valor principal');
  await page.getByLabel('Valor da parcela 2').fill('1.040,00');
  await page.getByRole('button', { name: 'Gerar documento', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Documento nº 1 — a pagar' })).toBeVisible();
  const situacao = page.getByTestId('situacao-documento');
  await expect(situacao).toHaveText('Em aberto');
  await expect(page.getByTestId('saldo-documento')).toHaveText('R$ 2.080,00');
  await expect(page.getByTestId('resumo-documento')).toContainText('Concreteira Exemplo');
  await expect(page.getByTestId('resumo-documento')).toContainText('Edifício Exemplo Peroba');
  await expect(page.getByRole('link', { name: 'Pedido nº 1' })).toBeVisible();

  // 3. Baixa parcial.
  await page.getByRole('button', { name: 'Pagar parcela 1' }).click();
  await page.getByLabel('Conta', { exact: true }).selectOption({ label: 'Banco Exemplo' });
  await expect(page.getByLabel('Valor (R$)', { exact: true })).toHaveValue('1.040,00');
  // Acima do saldo da parcela é barrado antes de enviar.
  await page.getByLabel('Valor (R$)', { exact: true }).fill('2.000,00');
  await page.getByRole('button', { name: 'Confirmar pagamento' }).click();
  await expect(page.getByRole('alert')).toContainText('passa do saldo da parcela');
  await page.getByLabel('Valor (R$)', { exact: true }).fill('400,00');
  await page.getByLabel('Observação (opcional)').fill('Primeiro pagamento.');
  await page.getByRole('button', { name: 'Confirmar pagamento' }).click();

  await expect(situacao).toHaveText('Parcialmente baixado');
  await expect(page.getByTestId('parcela-1')).toContainText('R$ 400,00');
  await expect(page.getByTestId('parcela-1')).toContainText('R$ 640,00');
  await expect(page.getByTestId('baixado-documento')).toHaveText('R$ 400,00');
  await expect(page.getByTestId('saldo-documento')).toHaveText('R$ 1.680,00');
  await expect(page.getByTestId('baixa-1-1')).toContainText('Banco Exemplo');
  await expect(page.getByTestId('baixa-1-1')).toContainText('Válida');
  // Com baixa válida, o cancelamento deixa de ser oferecido.
  await expect(page.getByRole('button', { name: 'Cancelar documento' })).toHaveCount(0);

  // 4. Quitação: o restante da parcela 1 e a parcela 2 inteira.
  await page.getByRole('button', { name: 'Pagar parcela 1' }).click();
  await page.getByLabel('Conta', { exact: true }).selectOption({ label: 'Banco Exemplo' });
  await expect(page.getByLabel('Valor (R$)', { exact: true })).toHaveValue('640,00');
  await page.getByRole('button', { name: 'Confirmar pagamento' }).click();
  await expect(page.getByTestId('parcela-1')).toContainText('Quitada');
  await page.getByRole('button', { name: 'Pagar parcela 2' }).click();
  await page.getByLabel('Conta', { exact: true }).selectOption({ label: 'Banco Exemplo' });
  await page.getByRole('button', { name: 'Confirmar pagamento' }).click();
  await expect(situacao).toHaveText('Quitado');
  await expect(page.getByTestId('saldo-documento')).toHaveText('R$ 0,00');
  await expect(page.getByRole('button', { name: /^Pagar parcela/ })).toHaveCount(0);

  // 5. Estorno do pagamento da parcela 2: o registro fica, os saldos voltam.
  await page.getByRole('button', { name: 'Estornar baixa 1 da parcela 2' }).click();
  await page.getByLabel('Motivo do estorno').fill('Pagamento devolvido pelo banco.');
  await page.getByRole('button', { name: 'Confirmar estorno' }).click();
  await expect(situacao).toHaveText('Parcialmente baixado');
  await expect(page.getByTestId('saldo-documento')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('baixado-documento')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('parcela-2')).toContainText('Em aberto');
  const estornada = page.getByTestId('baixa-2-1');
  await expect(estornada).toContainText('Estornada');
  await expect(estornada).toContainText('Pagamento devolvido pelo banco.');
  await expect(estornada).toContainText('R$ 1.040,00'); // o original permanece
  await expect(estornada.getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('list').filter({ hasText: 'Documento a pagar registrado' })).toContainText('estornada');
  await page.screenshot({ path: 'test-results/capturas/documento-a-pagar.png', fullPage: true });

  // 6. Saldos atualizados: conta (10.000 − 400 − 640) e pedido (tudo documentado).
  await page.getByRole('link', { name: 'Contas', exact: true }).click();
  await expect(page.getByTestId('conta-Banco Exemplo')).toContainText('R$ 8.960,00');
  await expect(page.getByLabel('Saldo inicial (R$)')).toBeEnabled(); // formulário de conta nova
  await page.getByRole('button', { name: 'Editar Banco Exemplo' }).click();
  await expect(page.getByLabel('Saldo inicial (R$)')).toBeDisabled(); // conta movimentada
  await page.goto(`${base}/pedidos/${pedidoId}`);
  await expect(page.getByTestId('documentado')).toHaveText('R$ 2.080,00');
  await expect(page.getByTestId('saldo-a-faturar')).toHaveText('R$ 0,00');
  await expect(page.getByRole('button', { name: 'Gerar documento a pagar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0);
  await expect(page.getByTestId('financeiro-pedido').getByRole('link', { name: /Documento nº 1/ })).toBeVisible();

  // 7. Documento a receber: cliente, lançamento manual e baixa.
  await page.getByRole('link', { name: 'Parceiros', exact: true }).click();
  await page.getByRole('checkbox', { name: /Fornecedor/ }).uncheck();
  await page.getByRole('checkbox', { name: /Cliente/ }).check();
  await page.getByLabel('Nome do parceiro').fill('Cliente Exemplo');
  await page.getByRole('button', { name: 'Cadastrar parceiro' }).click();
  await expect(page.getByRole('row', { name: /Cliente Exemplo/ })).toContainText('Cliente');

  await page.getByRole('link', { name: 'Financeiro', exact: true }).click();
  await page.getByRole('link', { name: 'Documentos', exact: true }).click();
  await page.getByRole('link', { name: 'Novo documento' }).click();
  await page.getByRole('radio', { name: /A receber/ }).check();
  await page.getByLabel('Cliente', { exact: true }).selectOption({ label: 'Cliente Exemplo' });
  await page.getByLabel('Obra', { exact: true }).selectOption({ label: 'Edifício Exemplo Peroba' });
  await page.getByLabel('Descrição').fill('Medição 1');
  await page.getByLabel('Valor principal (R$)').fill('5.000,00');
  await page.getByLabel('Primeiro vencimento').fill('2099-03-15');
  await page.getByRole('button', { name: 'Gerar parcelas' }).click();
  await page.getByRole('button', { name: 'Registrar documento' }).click();
  await expect(page.getByRole('heading', { name: 'Documento nº 2 — a receber' })).toBeVisible();
  await expect(page.getByTestId('saldo-documento')).toHaveText('R$ 5.000,00');

  await page.getByRole('button', { name: 'Receber parcela 1' }).click();
  await page.getByLabel('Conta', { exact: true }).selectOption({ label: 'Banco Exemplo' });
  await page.getByRole('button', { name: 'Confirmar recebimento' }).click();
  await expect(page.getByTestId('situacao-documento')).toHaveText('Quitado');
  await expect(page.getByTestId('baixado-documento')).toHaveText('R$ 5.000,00');

  // 8. Listagem e painel: medidas separadas, sem somar estágios da mesma despesa.
  await page.getByRole('link', { name: 'Documentos', exact: true }).click();
  await expect(page.getByTestId('documento-1')).toContainText('Parcialmente baixado');
  await expect(page.getByTestId('documento-2')).toContainText('Quitado');
  await page.getByLabel('Natureza').selectOption({ label: 'A receber' });
  await expect(page.getByTestId('documento-1')).toHaveCount(0);

  await page.getByRole('link', { name: 'Painel', exact: true }).last().click();
  await expect(page.getByTestId('medida-orcamento')).toHaveText('R$ 2.085,64');
  await expect(page.getByTestId('medida-compras')).toHaveText('R$ 2.080,00');
  await expect(page.getByTestId('medida-documentadas')).toHaveText('R$ 2.080,00');
  await expect(page.getByTestId('medida-pagamentos')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('medida-saldo')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('pagar-aberto')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('pagar-realizado')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('receber-aberto')).toHaveText('R$ 0,00');
  await expect(page.getByTestId('receber-realizado')).toHaveText('R$ 5.000,00');
  // 10.000 − 1.040 + 5.000; o saldo inicial não aparece como recebimento.
  await expect(page.getByTestId('saldo-contas')).toHaveText('R$ 13.960,00');
  await expect(page.getByTestId('fluxo-previsto')).toContainText('02/2099');
  await expect(page.getByTestId('fluxo-previsto')).toContainText('R$ 1.040,00');
  await expect(page.getByTestId('fluxo-realizado')).toContainText('R$ 5.000,00');
  await page.screenshot({ path: 'test-results/capturas/painel-financeiro.png', fullPage: true });

  // Filtro por obra mantém os valores desta obra.
  await page.getByLabel('Obra', { exact: true }).selectOption({ label: 'Edifício Exemplo Peroba' });
  await expect(page.getByTestId('medida-saldo')).toHaveText('R$ 1.040,00');
  await expect(page.getByTestId('medidas')).toContainText('Edifício Exemplo Peroba');
});
