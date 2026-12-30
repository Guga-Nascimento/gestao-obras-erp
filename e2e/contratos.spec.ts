import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Dalva Exemplo', email: `dalva.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

test('contratos: contrato, aprovação, aditivo, medição parcial, documento a receber, baixa e saldos', async ({ page, baseURL }) => {
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('heading', { name: `Olá, ${usuario.nome}` })).toBeVisible();

  // Ponto de partida pela API: empresa e obra executada para cliente (já cobertas em outros fluxos).
  const chamar = async (url: string, data: unknown) => {
    const resposta = await page.request.post(`/api${url}`, { data, headers: { origin: baseURL ?? '' } });
    expect(resposta.ok(), `${url}: ${resposta.status()}`).toBeTruthy();
    return (await resposta.json()) as { id: string };
  };
  const empresa = await chamar('/empresas', { nome: `Construtora Contratos ${sufixo}` });
  const obra = await chamar(`/empresas/${empresa.id}/obras`, { nome: 'Residência Exemplo Ipê', tipo: 'EXECUCAO_CLIENTE' });
  const base = `/e/${empresa.id}`;

  // Cliente e conta financeira.
  await page.goto(`${base}/parceiros`);
  await page.getByRole('checkbox', { name: /Fornecedor/ }).uncheck();
  await page.getByRole('checkbox', { name: /Cliente/ }).check();
  await page.getByLabel('Nome do parceiro').fill('Cliente Exemplo');
  await page.getByRole('button', { name: 'Cadastrar parceiro' }).click();
  await expect(page.getByRole('row', { name: /Cliente Exemplo/ })).toContainText('Cliente');
  await page.goto(`${base}/financeiro/contas`);
  await page.getByLabel('Nome da conta').fill('Banco Exemplo');
  await page.getByLabel('Saldo inicial (R$)').fill('0,00');
  await page.getByLabel('Data de abertura').fill('2026-01-01');
  await page.getByRole('button', { name: 'Cadastrar conta' }).click();
  await expect(page.getByTestId('conta-Banco Exemplo')).toBeVisible();

  // 1. Contrato em rascunho, a partir da tela da obra.
  await page.goto(`${base}/obras/${obra.id}`);
  await page.getByRole('link', { name: 'Contrato e medições' }).click();
  await expect(page.getByRole('heading', { name: 'Novo contrato' })).toBeVisible();
  await page.getByLabel('Número do contrato').fill('CT-001');
  await page.getByLabel('Cliente', { exact: true }).selectOption({ label: 'Cliente Exemplo' });
  await page.getByLabel('Objeto do contrato').fill('Execução da estrutura e da alvenaria.');
  await page.getByLabel('Descrição do item 1').fill('Concreto usinado');
  await page.getByLabel('Unidade do item 1').fill('m³');
  await page.getByLabel('Quantidade do item 1').fill('1,5');
  await page.getByLabel('Preço de venda do item 1').fill('100,01');
  await page.getByRole('button', { name: 'Adicionar item' }).click();
  await page.getByLabel('Descrição do item 2').fill('Alvenaria');
  await page.getByLabel('Unidade do item 2').fill('m²');
  await page.getByLabel('Quantidade do item 2').fill('100');
  await page.getByLabel('Preço de venda do item 2').fill('50,00');
  // 1,5 × 100,01 = 150,015 → 150,02; mais 5.000,00.
  await expect(page.getByTestId('total-contrato')).toHaveText('R$ 5.150,02');
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('status')).toContainText('Rascunho salvo');
  await expect(page.getByTestId('situacao-contrato')).toHaveText('Rascunho');
  await page.screenshot({ path: 'test-results/capturas/contrato-rascunho.png', fullPage: true });

  // 2. Aprovação: congela a base.
  await page.getByRole('button', { name: 'Aprovar contrato' }).click();
  await expect(page.getByTestId('situacao-contrato')).toHaveText('Ativo');
  await expect(page.getByTestId('valor-vigente')).toHaveText('R$ 5.150,02');
  await expect(page.getByLabel('Número do contrato')).toHaveCount(0);
  await expect(page.getByRole('list').filter({ hasText: usuario.nome })).toContainText(/aprovad/i);

  // 3. Aditivo: redução abaixo de zero é avisada; aumento aprovado muda o vigente, não a base.
  await page.getByRole('button', { name: 'Novo aditivo' }).click();
  await page.getByLabel('Motivo do aditivo').fill('Cliente ampliou a área de alvenaria.');
  await page.getByLabel('Alteração de quantidade de Alvenaria').fill('20');
  await page.getByRole('button', { name: 'Aprovar aditivo' }).click();
  const aditivo = page.getByTestId('aditivo-1');
  await expect(aditivo).toContainText('Aprovado');
  await expect(aditivo).toContainText('Alvenaria: + 20 m²');
  await expect(aditivo).toContainText('R$ 1.000,00');
  await expect(page.getByTestId('valor-vigente')).toHaveText('R$ 6.150,02');
  await expect(page.getByTestId('valores-contrato')).toContainText('Base: R$ 5.150,02');
  const linhaAlvenaria = page.getByTestId('avanco').getByRole('row', { name: /Alvenaria/ });
  await expect(linhaAlvenaria).toContainText('100 m²');
  await expect(linhaAlvenaria).toContainText('120 m²');

  // 4. Medição parcial: acima do saldo é barrada; valor pelo método acumulado.
  await page.getByRole('button', { name: 'Nova medição' }).click();
  await page.getByLabel('Período: de').fill('2026-11-01');
  await page.getByLabel('até').fill('2026-11-15');
  await page.getByLabel('Medição atual de Concreto usinado').fill('0,5');
  await page.getByLabel('Medição atual de Alvenaria').fill('200');
  await page.getByRole('button', { name: 'Aprovar medição' }).click();
  await expect(page.getByRole('alert')).toContainText('passa do saldo a executar');
  await page.getByLabel('Medição atual de Alvenaria').fill('40');
  // 0,5 × 100,01 = 50,005 → 50,01; mais 40 × 50,00.
  await expect(page.getByTestId('previa-medicao')).toHaveText('R$ 2.050,01');
  await page.getByRole('button', { name: 'Aprovar medição' }).click();
  const medicao1 = page.getByTestId('medicao-1');
  await expect(medicao1).toContainText('Aprovada');
  await expect(medicao1).toContainText('R$ 2.050,01');
  await expect(medicao1).toContainText('Sem documento');
  await expect(page.getByTestId('valor-medido')).toHaveText('R$ 2.050,01');
  await expect(page.getByTestId('valor-documentado')).toHaveText('R$ 0,00');
  await expect(linhaAlvenaria).toContainText('80'); // saldo a executar: 120 − 40

  // 5. Documento a receber: ação explícita; valor vem da medição.
  await page.getByRole('button', { name: 'Gerar documento a receber da medição nº 1' }).click();
  await expect(page.getByLabel('Valor principal (R$)')).toHaveValue('2.050,01');
  await expect(page.getByLabel('Valor principal (R$)')).not.toBeEditable();
  await page.getByLabel('Número de parcelas').fill('2');
  await page.getByLabel('Primeiro vencimento').fill('2099-01-10');
  await page.getByRole('button', { name: 'Gerar parcelas' }).click();
  await expect(page.getByLabel('Valor da parcela 1')).toHaveValue('1.025,00');
  await expect(page.getByLabel('Valor da parcela 2')).toHaveValue('1.025,01');
  await page.getByRole('button', { name: 'Gerar documento', exact: true }).click();
  await expect(medicao1.getByRole('link', { name: 'Documento nº 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gerar documento a receber da medição nº 1' })).toHaveCount(0);
  await expect(page.getByTestId('valor-documentado')).toHaveText('R$ 2.050,01');
  await expect(page.getByTestId('valor-recebido')).toHaveText('R$ 0,00');
  await expect(page.getByTestId('saldo-a-receber')).toHaveText('R$ 2.050,01');

  // 6. Baixa no financeiro, com a origem visível no documento.
  await medicao1.getByRole('link', { name: 'Documento nº 1' }).click();
  await expect(page.getByRole('heading', { name: 'Documento nº 1 — a receber' })).toBeVisible();
  await expect(page.getByTestId('resumo-documento')).toContainText('Cliente Exemplo');
  await expect(page.getByTestId('resumo-documento')).toContainText('Residência Exemplo Ipê');
  await page.getByRole('button', { name: 'Receber parcela 1' }).click();
  await page.getByLabel('Conta', { exact: true }).selectOption({ label: 'Banco Exemplo' });
  await page.getByRole('button', { name: 'Confirmar recebimento' }).click();
  await expect(page.getByTestId('situacao-documento')).toHaveText('Parcialmente baixado');
  await expect(page.getByTestId('baixado-documento')).toHaveText('R$ 1.025,00');
  await page.screenshot({ path: 'test-results/capturas/documento-da-medicao.png', fullPage: true });

  // 7. Saldos atualizados no contrato: quatro medidas distintas.
  await page.getByRole('link', { name: 'Medição nº 1' }).click();
  await expect(page.getByTestId('valor-medido')).toHaveText('R$ 2.050,01');
  await expect(page.getByTestId('valor-documentado')).toHaveText('R$ 2.050,01');
  await expect(page.getByTestId('valor-recebido')).toHaveText('R$ 1.025,00');
  await expect(page.getByTestId('saldo-a-receber')).toHaveText('R$ 1.025,01');
  await expect(page.getByRole('button', { name: 'Cancelar contrato' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Encerrar contrato' })).toBeDisabled();

  // 8. Estorno de medição com recebimento é bloqueado e explicado; o pagamento não é desfeito.
  await page.getByRole('button', { name: 'Estornar medição nº 1' }).click();
  await page.getByLabel('Motivo do estorno').fill('Tentativa de estorno com recebimento.');
  await page.getByRole('button', { name: 'Confirmar estorno' }).click();
  await expect(page.getByRole('alert')).toContainText('Estorne a baixa no financeiro');
  await page.getByRole('button', { name: 'Voltar' }).click();
  await expect(medicao1).toContainText('Aprovada');

  // 9. Segunda medição completa o concreto: 0,5 + 1,0 = 1,5 → exatamente R$ 150,02 acumulados.
  await page.getByRole('button', { name: 'Nova medição' }).click();
  await page.getByLabel('Período: de').fill('2026-11-16');
  await page.getByLabel('até').fill('2026-11-30');
  await page.getByLabel('Medição atual de Concreto usinado').fill('1');
  await expect(page.getByTestId('previa-medicao')).toHaveText('R$ 100,01');
  await page.getByRole('button', { name: 'Aprovar medição' }).click();
  const medicao2 = page.getByTestId('medicao-2');
  await expect(medicao2).toContainText('Aprovada');
  const linhaConcreto = page.getByTestId('avanco').getByRole('row', { name: /Concreto usinado/ });
  await expect(linhaConcreto).toContainText('100%');
  await expect(linhaConcreto.getByRole('cell').last()).toHaveText('R$ 150,02');
  await expect(page.getByTestId('valor-medido')).toHaveText('R$ 2.150,02');

  // 10. Estorno integral da segunda medição (sem cobrança): original preservado, saldo recalculado.
  await page.getByRole('button', { name: 'Estornar medição nº 2' }).click();
  await page.getByLabel('Motivo do estorno').fill('Volume de concreto conferido de novo.');
  await page.getByRole('button', { name: 'Confirmar estorno' }).click();
  await expect(medicao2).toContainText('Estornada');
  await expect(medicao2).toContainText('Volume de concreto conferido de novo.');
  await expect(medicao2).toContainText('R$ 100,01');
  await expect(page.getByTestId('valor-medido')).toHaveText('R$ 2.050,01');
  await expect(linhaConcreto.getByRole('cell').last()).toHaveText('R$ 50,01');
  await page.screenshot({ path: 'test-results/capturas/contrato-acompanhamento.png', fullPage: true });

  // 11. Rascunho de aditivo cancelado: fica no histórico, não muda o vigente e libera outro aditivo.
  await page.getByRole('button', { name: 'Novo aditivo' }).click();
  await page.getByLabel('Motivo do aditivo').fill('Possível ampliação da alvenaria.');
  await page.getByLabel('Alteração de quantidade de Alvenaria').fill('5');
  await page.getByRole('button', { name: 'Salvar aditivo' }).click();
  const aditivo2 = page.getByTestId('aditivo-2');
  await expect(aditivo2).toContainText('Rascunho');
  await expect(aditivo2).toContainText('prévia');
  await page.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Cancelar rascunho do aditivo nº 2' }).click();
  await page.getByLabel('Motivo do cancelamento').fill('Cliente desistiu da ampliação.');
  await page.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(aditivo2).toContainText('Cancelado');
  await expect(aditivo2).toContainText('Cliente desistiu da ampliação.');
  await expect(aditivo2).toContainText('Alvenaria: + 5 m²');
  await expect(page.getByRole('button', { name: 'Cancelar rascunho do aditivo nº 2' })).toHaveCount(0);
  await expect(page.getByTestId('valor-vigente')).toHaveText('R$ 6.150,02');
  await expect(aditivo).toContainText('+ R$ 1.000,00'); // o efeito do aditivo aprovado não mudou
  await expect(page.getByRole('button', { name: 'Novo aditivo' })).toBeVisible();

  // 12. Rascunho de medição cancelado: medições aprovadas, cobrança e recebimento intactos.
  await page.getByRole('button', { name: 'Nova medição' }).click();
  await page.getByLabel('Período: de').fill('2026-12-01');
  await page.getByLabel('até').fill('2026-12-15');
  await page.getByLabel('Medição atual de Alvenaria').fill('5');
  await page.getByRole('button', { name: 'Salvar medição' }).click();
  const medicao3 = page.getByTestId('medicao-3');
  await expect(medicao3).toContainText('Rascunho');
  await page.getByRole('button', { name: 'Cancelar rascunho da medição nº 3' }).click();
  await page.getByLabel('Motivo do cancelamento').fill('Medição lançada em duplicidade.');
  await page.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(medicao3).toContainText('Cancelada');
  await expect(medicao3).toContainText('Medição lançada em duplicidade.');
  await expect(medicao3.getByRole('button')).toHaveCount(0);
  await expect(medicao1).toContainText('Aprovada');
  await expect(page.getByTestId('valor-medido')).toHaveText('R$ 2.050,01');
  await expect(page.getByTestId('valor-documentado')).toHaveText('R$ 2.050,01');
  await expect(page.getByTestId('valor-recebido')).toHaveText('R$ 1.025,00');
  await expect(page.getByTestId('saldo-a-receber')).toHaveText('R$ 1.025,01');
  await expect(page.getByRole('list').filter({ hasText: 'Contrato CT-001 criado' })).toContainText('Medição nº 3 cancelada ainda em rascunho');
  await page.screenshot({ path: 'test-results/capturas/contrato-rascunhos-cancelados.png', fullPage: true });
});
