import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Helena Exemplo', email: `helena.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

test('vendas: unidade, reserva, venda, documento a receber, baixa parcial, saldo e cancelamentos', async ({ page, baseURL }) => {
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('heading', { name: `Olá, ${usuario.nome}` })).toBeVisible();

  // Ponto de partida pela API: empresa e empreendimento (já cobertos em outros fluxos).
  const chamar = async (url: string, data: unknown) => {
    const resposta = await page.request.post(`/api${url}`, { data, headers: { origin: baseURL ?? '' } });
    expect(resposta.ok(), `${url}: ${resposta.status()}`).toBeTruthy();
    return (await resposta.json()) as { id: string };
  };
  const empresa = await chamar('/empresas', { nome: `Incorporadora Vendas ${sufixo}` });
  const obra = await chamar(`/empresas/${empresa.id}/obras`, { nome: 'Residencial Exemplo Aroeira', tipo: 'EMPREENDIMENTO' });
  const base = `/e/${empresa.id}`;

  // Compradores (parceiros com papel de cliente) e conta financeira.
  await page.goto(`${base}/parceiros`);
  for (const nome of ['Carla Compradora', 'Diego Comprador']) {
    await page.getByRole('checkbox', { name: /Fornecedor/ }).uncheck();
    await page.getByRole('checkbox', { name: /Cliente/ }).check();
    await page.getByLabel('Nome do parceiro').fill(nome);
    await page.getByRole('button', { name: 'Cadastrar parceiro' }).click();
    await expect(page.getByRole('row', { name: new RegExp(nome) })).toContainText('Cliente');
  }
  await page.goto(`${base}/financeiro/contas`);
  await page.getByLabel('Nome da conta').fill('Banco Exemplo');
  await page.getByLabel('Saldo inicial (R$)').fill('0,00');
  await page.getByLabel('Data de abertura').fill('2026-01-01');
  await page.getByRole('button', { name: 'Cadastrar conta' }).click();
  await expect(page.getByTestId('conta-Banco Exemplo')).toBeVisible();

  // 1. Unidades, a partir da tela da obra.
  await page.goto(`${base}/obras/${obra.id}`);
  await page.getByRole('link', { name: 'Unidades e vendas' }).click();
  await expect(page.getByText('Nenhuma unidade cadastrada neste empreendimento.')).toBeVisible();
  for (const [identificacao, preco] of [
    ['Apto 101', '300.000,00'],
    ['Apto 102', '250.000,00'],
  ]) {
    await page.getByLabel('Identificação').fill(identificacao ?? '');
    await page.getByLabel('Bloco ou quadra (opcional)').fill('Torre A');
    await page.getByLabel('Área em m² (opcional)').fill('68,5');
    await page.getByLabel('Preço de tabela (R$)').fill(preco ?? '');
    await page.getByRole('button', { name: 'Cadastrar unidade' }).click();
    await expect(page.getByTestId(`unidade-${identificacao}`)).toContainText('Disponível');
  }
  await expect(page.getByTestId('unidade-Apto 101')).toContainText('Apartamento · Torre A · 68,5 m²');
  await expect(page.getByTestId('qtd-disponiveis')).toHaveText('2');
  await expect(page.getByTestId('valor-tabela')).toHaveText('R$ 550.000,00');
  // Identificação repetida é recusada.
  await page.getByLabel('Identificação').fill('apto 101');
  await page.getByRole('button', { name: 'Cadastrar unidade' }).click();
  await expect(page.getByRole('alert')).toContainText('Já existe uma unidade com esta identificação');

  // 2. Reserva para a Carla: a unidade fica reservada e nada vai para o financeiro.
  await page.getByRole('link', { name: 'Apto 101' }).click();
  await expect(page.getByTestId('situacao-unidade')).toHaveText('Disponível');
  await page.getByLabel('Interessado').selectOption({ label: 'Carla Compradora' });
  await page.getByRole('button', { name: 'Reservar unidade' }).click();
  await expect(page.getByTestId('situacao-unidade')).toHaveText('Reservada');
  await expect(page.getByTestId('reservas')).toContainText('Válida');
  await expect(page.getByRole('button', { name: 'Reservar unidade' })).toHaveCount(0);

  // 3. Venda em rascunho para a própria Carla: entrada mais parcelas fecham o valor negociado.
  await page.getByRole('button', { name: 'Nova venda' }).click();
  await page.getByLabel('Comprador').selectOption({ label: 'Carla Compradora' });
  await expect(page.getByLabel('Valor negociado (R$)')).toHaveValue('300.000,00');
  await page.getByLabel('Valor negociado (R$)').fill('285.000,01');
  await page.getByLabel('Entrada (R$)').fill('85.000,01');
  await page.getByLabel('Vencimento da entrada').fill('2099-01-10');
  await page.getByLabel('Número de parcelas').fill('2');
  await page.getByLabel('Primeiro vencimento').fill('2099-02-10');
  await page.getByRole('button', { name: 'Gerar parcelas' }).click();
  await expect(page.getByLabel('Valor da linha 1')).toHaveValue('85.000,01');
  await expect(page.getByLabel('Valor da linha 3')).toHaveValue('100.000,00');
  await expect(page.getByTestId('soma-venda')).toHaveText('R$ 285.000,01');
  await page.getByRole('button', { name: 'Criar rascunho de venda' }).click();

  await expect(page.getByRole('heading', { name: 'Venda nº 1', exact: true })).toBeVisible();
  await expect(page.getByTestId('situacao-venda')).toHaveText('Rascunho');
  await expect(page.getByTestId('venda-tabela')).toHaveText('R$ 300.000,00');
  await expect(page.getByTestId('venda-negociado')).toHaveText('R$ 285.000,01');
  await expect(page.getByText('A reserva deste comprador será convertida nesta venda.')).toBeVisible();
  // Soma que não fecha: o rascunho é salvo, mas a confirmação fica bloqueada.
  await page.getByLabel('Valor da linha 3').fill('90.000,00');
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar venda' })).toBeDisabled();
  await expect(page.getByText('Ajuste e salve o rascunho antes de confirmar.')).toBeVisible();
  await page.getByLabel('Valor da linha 3').fill('100.000,00');
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar venda' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/capturas/venda-rascunho.png', fullPage: true });

  // 4. Confirmação: venda e documento a receber nascem juntos.
  await page.getByRole('button', { name: 'Confirmar venda' }).click();
  await expect(page.getByTestId('situacao-venda')).toHaveText('Confirmada');
  await expect(page.getByLabel('Valor negociado (R$)')).toHaveCount(0);
  await expect(page.getByTestId('venda-documentado')).toHaveText('R$ 285.000,01');
  await expect(page.getByTestId('venda-recebido')).toHaveText('R$ 0,00');
  await expect(page.getByTestId('venda-saldo')).toHaveText('R$ 285.000,01');
  await expect(page.getByTestId('parcela-venda-1')).toContainText('Entrada');
  await expect(page.getByTestId('parcela-venda-1')).toContainText('R$ 85.000,01');
  await expect(page.getByTestId('parcela-venda-3')).toContainText('10/03/2099');
  await expect(page.getByTestId('historico')).toContainText('Reserva de Carla Compradora convertida na venda nº 1');
  await expect(page.getByTestId('historico')).toContainText('Documento a receber nº 1 gerado com 3 parcelas');

  // 5. No financeiro: origem visível, sem cancelamento isolado, baixa parcial da entrada.
  await page.getByRole('link', { name: 'Documento a receber nº 1' }).click();
  await expect(page.getByRole('heading', { name: 'Documento nº 1 — a receber' })).toBeVisible();
  await expect(page.getByTestId('resumo-documento')).toContainText('Carla Compradora');
  await expect(page.getByTestId('resumo-documento')).toContainText('Residencial Exemplo Aroeira');
  await expect(page.getByRole('link', { name: 'Venda nº 1, unidade Apto 101' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancelar documento' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Receber parcela 1' }).click();
  await page.getByLabel('Conta', { exact: true }).selectOption({ label: 'Banco Exemplo' });
  await page.getByLabel('Valor (R$)', { exact: true }).fill('50.000,00');
  await page.getByRole('button', { name: 'Confirmar recebimento' }).click();
  await expect(page.getByTestId('situacao-documento')).toHaveText('Parcialmente baixado');
  await expect(page.getByTestId('baixado-documento')).toHaveText('R$ 50.000,00');

  // 6. Saldo atualizado na venda; com recebimento, o cancelamento fica bloqueado.
  await page.getByRole('link', { name: 'Venda nº 1, unidade Apto 101' }).click();
  await expect(page.getByTestId('venda-recebido')).toHaveText('R$ 50.000,00');
  await expect(page.getByTestId('venda-saldo')).toHaveText('R$ 235.000,01');
  await expect(page.getByTestId('parcela-venda-1')).toContainText('Parcialmente baixada');
  await expect(page.getByTestId('parcela-venda-1')).toContainText('R$ 35.000,01');
  await expect(page.getByRole('button', { name: 'Cancelar venda' })).toBeDisabled();
  await expect(page.getByText('Recebimentos não são desfeitos automaticamente.')).toBeVisible();
  await page.screenshot({ path: 'test-results/capturas/venda-confirmada.png', fullPage: true });

  // 7. Reserva e cancelamento de reserva na outra unidade.
  await page.getByRole('link', { name: '← Unidade Apto 101' }).click();
  await expect(page.getByTestId('situacao-unidade')).toHaveText('Vendida');
  await expect(page.getByTestId('reservas')).toContainText('Convertida em venda');
  await expect(page.getByText('Unidade vendida não pode ser reservada.')).toBeVisible();
  await page.getByRole('link', { name: /← Unidades de/ }).click();
  await page.getByRole('link', { name: 'Apto 102' }).click();
  await page.getByLabel('Interessado').selectOption({ label: 'Diego Comprador' });
  await page.getByRole('button', { name: 'Reservar unidade' }).click();
  await expect(page.getByTestId('situacao-unidade')).toHaveText('Reservada');
  await page.getByRole('button', { name: 'Cancelar reserva' }).click();
  await page.getByLabel('Motivo do cancelamento').fill('Cliente pediu para liberar a unidade.');
  await page.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(page.getByTestId('situacao-unidade')).toHaveText('Disponível');
  await expect(page.getByTestId('reservas')).toContainText('Cliente pediu para liberar a unidade.');

  // 8. Venda confirmada sem recebimento, cancelada: cobrança cancelada e unidade liberada.
  await page.getByRole('button', { name: 'Nova venda' }).click();
  await page.getByLabel('Comprador').selectOption({ label: 'Diego Comprador' });
  await page.getByLabel('Número de parcelas').fill('1');
  await page.getByLabel('Primeiro vencimento').fill('2099-05-10');
  await page.getByRole('button', { name: 'Gerar parcelas' }).click();
  await expect(page.getByTestId('soma-venda')).toHaveText('R$ 250.000,00');
  await page.getByRole('button', { name: 'Criar rascunho de venda' }).click();
  await expect(page.getByRole('heading', { name: 'Venda nº 2', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar venda' }).click();
  await expect(page.getByTestId('situacao-venda')).toHaveText('Confirmada');
  await page.getByRole('button', { name: 'Cancelar venda' }).click();
  await page.getByLabel('Motivo do cancelamento').fill('Comprador desistiu antes de pagar.');
  await page.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(page.getByTestId('situacao-venda')).toHaveText('Cancelada');
  await expect(page.getByTestId('cobranca')).toContainText('Documento a receber nº 2');
  await expect(page.getByTestId('cobranca')).toContainText('Cancelado');
  await expect(page.getByTestId('historico')).toContainText('Unidade liberada');
  await page.getByRole('link', { name: '← Unidade Apto 102' }).click();
  await expect(page.getByTestId('situacao-unidade')).toHaveText('Disponível');
  await expect(page.getByTestId('venda-2')).toContainText('Cancelada');
  await expect(page.getByRole('button', { name: 'Nova venda' })).toBeVisible();
  await page.screenshot({ path: 'test-results/capturas/unidade-liberada.png', fullPage: true });

  // 9. Acompanhamento do empreendimento: a venda cancelada fica fora dos totais.
  await page.getByRole('link', { name: /← Unidades de/ }).click();
  await expect(page.getByTestId('qtd-disponiveis')).toHaveText('1');
  await expect(page.getByTestId('qtd-reservadas')).toHaveText('0');
  await expect(page.getByTestId('qtd-vendidas')).toHaveText('1');
  await expect(page.getByTestId('valor-tabela')).toHaveText('R$ 550.000,00');
  await expect(page.getByTestId('valor-vendas')).toHaveText('R$ 285.000,01');
  await expect(page.getByTestId('valor-documentado')).toHaveText('R$ 285.000,01');
  await expect(page.getByTestId('valor-recebido')).toHaveText('R$ 50.000,00');
  await expect(page.getByTestId('saldo-a-receber')).toHaveText('R$ 235.000,01');
  await expect(page.getByTestId('parcelas-abertas')).toHaveText('3 em aberto: R$ 235.000,01');
  await expect(page.getByTestId('parcelas-vencidas')).toHaveText('0 vencidas: R$ 0,00');
  await expect(page.getByTestId('unidade-Apto 101')).toContainText('Vendida');
  await expect(page.getByTestId('unidade-Apto 102')).toContainText('Disponível');
  await expect(page.getByTestId('venda-1')).toContainText('R$ 235.000,01');
  await page.screenshot({ path: 'test-results/capturas/unidades-acompanhamento.png', fullPage: true });
});
