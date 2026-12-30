import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// Dados fictícios, gerados a cada execução.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Lívia Exemplo', email: `livia.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

/**
 * Preparação pela API, com a sessão do navegador: leva a obra até a cotação selecionada.
 * Esse trecho já é coberto pela interface em compras.spec.ts; aqui o foco é o pedido.
 */
async function prepararCotacaoSelecionada(page: Page, origem: string) {
  const chamar = async <T>(metodo: 'post' | 'put', url: string, data: unknown): Promise<T> => {
    const resposta = await page.request[metodo](`/api${url}`, { data, headers: { origin: origem } });
    expect(resposta.ok(), `${url}: ${resposta.status()} ${await resposta.text()}`).toBeTruthy();
    return (await resposta.json()) as T;
  };
  type Id = { id: string };
  type Orc = Id & { versao: number; etapas: { itens: (Id & { quantidade: string })[] }[] };
  type Sol = Id & { itens: (Id & { quantidade: string })[]; cotacoes: (Id & { versao: number })[] };

  const empresa = await chamar<Id>('post', '/empresas', { nome: `Construtora Pedidos ${sufixo}` });
  const e = `/empresas/${empresa.id}`;
  const obra = await chamar<Id>('post', `${e}/obras`, { nome: 'Edifício Exemplo Peroba', tipo: 'EXECUCAO_CLIENTE' });
  const rascunho = await chamar<Orc>('post', `${e}/obras/${obra.id}/orcamentos`, {});
  const salvo = await chamar<Orc>('put', `${e}/orcamentos/${rascunho.id}`, {
    versao: rascunho.versao,
    etapas: [
      {
        nome: 'Fundação',
        itens: [
          { descricao: 'Concreto usinado', unidade: 'm³', quantidade: '10', precoUnitarioCentavos: '10001' },
          { descricao: 'Aço CA-50', unidade: 'kg', quantidade: '120.75', precoUnitarioCentavos: '899' },
        ],
      },
    ],
  });
  const aprovado = await chamar<Orc>('post', `${e}/orcamentos/${salvo.id}/aprovar`, { versao: salvo.versao });
  const itens = aprovado.etapas[0]?.itens ?? [];
  const solicitacao = await chamar<Sol>('post', `${e}/obras/${obra.id}/solicitacoes`, {
    orcamentoId: aprovado.id,
    titulo: 'Materiais da fundação',
    itens: itens.map((i) => ({ orcamentoItemId: i.id, quantidade: i.quantidade })),
  });
  const fornecedor = await chamar<Id>('post', `${e}/fornecedores`, { nome: 'Concreteira Exemplo' });
  const comCotacao = await chamar<Sol>('post', `${e}/solicitacoes/${solicitacao.id}/cotacoes`, {
    fornecedorId: fornecedor.id,
    prazoEntregaDias: 12,
    condicoesPagamento: '30/60 dias',
    freteCentavos: '15000',
    descontoCentavos: '5067',
    itens: solicitacao.itens.map((item, i) => ({
      solicitacaoItemId: item.id,
      quantidade: item.quantidade,
      precoUnitarioCentavos: ['9555', '849'][i],
    })),
  });
  const cotacao = comCotacao.cotacoes[0];
  await chamar<Sol>('post', `${e}/cotacoes/${cotacao?.id}/selecionar`, {
    versao: cotacao?.versao,
    justificativa: 'Única proposta completa dentro do prazo.',
  });
  return { empresaId: empresa.id, solicitacaoId: solicitacao.id };
}

test('pedidos: cotação selecionada, pedido, recebimento parcial, recebimento completo, estorno e saldo', async ({ page, baseURL }) => {
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('heading', { name: `Olá, ${usuario.nome}` })).toBeVisible();
  const { empresaId, solicitacaoId } = await prepararCotacaoSelecionada(page, baseURL ?? '');

  // 1. Da cotação selecionada ao pedido.
  await page.goto(`/e/${empresaId}/compras/${solicitacaoId}`);
  await expect(page.getByTestId('vencedora')).toContainText('Cotação selecionada: Concreteira Exemplo');
  await page.getByRole('button', { name: 'Emitir pedido de compra' }).click();
  await expect(page.getByRole('heading', { name: 'Pedido nº 1 — Concreteira Exemplo' })).toBeVisible();
  const situacao = page.getByTestId('situacao-pedido');
  await expect(situacao).toHaveText('Emitido');

  // O pedido preserva itens, preços, frete, desconto, total e condições da proposta.
  const acompanhamento = page.getByTestId('acompanhamento');
  const linha = (nome: string) => acompanhamento.getByRole('row', { name: new RegExp(`^${nome}`) });
  await expect(linha('Concreto usinado')).toContainText('R$ 95,55');
  await expect(linha('Aço CA-50')).toContainText('R$ 1.025,17');
  await expect(linha('Frete')).toContainText('R$ 150,00');
  await expect(linha('Desconto')).toContainText('− R$ 50,67');
  await expect(linha('Total final do pedido')).toContainText('R$ 2.080,00');
  await expect(page.getByText('30/60 dias')).toBeVisible();
  await expect(page.getByText('12 dias')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Solicitação nº 1' })).toBeVisible();
  // Quantidade pedida, recebida e saldo por item.
  await expect(linha('Concreto usinado')).toHaveText(/10 m³\s*0\s*10/);
  await expect(linha('Aço CA-50')).toHaveText(/120,75 kg\s*0\s*120,75/);

  // 2. Recebimento parcial: 4 m³ de concreto.
  await page.getByRole('button', { name: 'Registrar recebimento' }).click();
  // Acima do saldo é barrado antes de enviar.
  await page.getByLabel('Quantidade recebida de Concreto usinado').fill('10,5');
  await page.getByRole('button', { name: 'Confirmar recebimento' }).click();
  await expect(page.getByRole('alert')).toContainText('passa do saldo pendente');
  await page.getByLabel('Quantidade recebida de Concreto usinado').fill('4');
  await page.getByLabel('Documento de entrega (opcional)').fill('NF 1001');
  await page.getByLabel('Observações (opcional)').fill('Primeira entrega.');
  await page.getByRole('button', { name: 'Confirmar recebimento' }).click();

  await expect(situacao).toHaveText('Parcialmente recebido');
  await expect(linha('Concreto usinado')).toHaveText(/10 m³\s*4\s*6/);
  await expect(linha('Aço CA-50')).toHaveText(/120,75 kg\s*0\s*120,75/);
  await expect(page.getByTestId('recebimento-1')).toContainText('4 m³ de Concreto usinado');
  await expect(page.getByTestId('recebimento-1')).toContainText('NF 1001');
  await expect(page.getByTestId('recebimento-1')).toContainText('Válido');
  // Com recebimento válido, o cancelamento deixa de ser oferecido.
  await expect(page.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0);

  // 3. Recebimento completo: todo o saldo restante.
  await page.getByRole('button', { name: 'Registrar recebimento' }).click();
  await page.getByRole('button', { name: 'Preencher com todo o saldo' }).click();
  await expect(page.getByLabel('Quantidade recebida de Concreto usinado')).toHaveValue('6');
  await expect(page.getByLabel('Quantidade recebida de Aço CA-50')).toHaveValue('120,75');
  await page.getByLabel('Documento de entrega (opcional)').fill('NF 1002');
  await page.getByRole('button', { name: 'Confirmar recebimento' }).click();

  await expect(situacao).toHaveText('Recebido');
  await expect(linha('Concreto usinado')).toHaveText(/10 m³\s*10\s*0/);
  await expect(linha('Aço CA-50')).toHaveText(/120,75 kg\s*120,75\s*0/);
  await expect(page.getByRole('button', { name: 'Registrar recebimento' })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/capturas/pedido-recebido.png', fullPage: true });

  // 4. Estorno do segundo recebimento: o registro fica, o saldo volta.
  await page.getByRole('button', { name: 'Estornar recebimento nº 2' }).click();
  await page.getByRole('button', { name: 'Confirmar estorno' }).click();
  await expect(situacao).toHaveText('Recebido'); // sem motivo, nada acontece
  await page.getByLabel('Motivo do estorno').fill('Aço entregue fora da especificação.');
  await page.getByRole('button', { name: 'Confirmar estorno' }).click();

  // 5. Saldo atualizado e situação recalculada.
  await expect(situacao).toHaveText('Parcialmente recebido');
  await expect(linha('Concreto usinado')).toHaveText(/10 m³\s*4\s*6/);
  await expect(linha('Aço CA-50')).toHaveText(/120,75 kg\s*0\s*120,75/);
  const estornado = page.getByTestId('recebimento-2');
  await expect(estornado).toContainText('Estornado');
  await expect(estornado).toContainText('Aço entregue fora da especificação.');
  await expect(estornado).toContainText('120,75 kg de Aço CA-50'); // o original permanece
  await expect(estornado.getByRole('button', { name: /Estornar/ })).toHaveCount(0);
  await expect(page.getByTestId('recebimento-1')).toContainText('Válido');
  await expect(page.getByRole('button', { name: 'Registrar recebimento' })).toBeVisible();
  await expect(linha('Total final do pedido')).toContainText('R$ 2.080,00');
  await expect(page.getByRole('list').filter({ hasText: 'Pedido emitido' })).toContainText('Recebimento nº 2 estornado');
  await page.screenshot({ path: 'test-results/capturas/pedido-estorno.png', fullPage: true });

  // 6. Listagem com filtros e ligação com a solicitação.
  await page.getByRole('link', { name: 'Pedidos', exact: true }).click();
  await expect(page.getByTestId('pedido-1')).toContainText('Parcialmente recebido');
  await page.getByLabel('Situação', { exact: true }).selectOption({ label: 'Recebido' });
  await expect(page.getByText('Nenhum pedido com esses filtros.')).toBeVisible();
  await page.getByLabel('Situação', { exact: true }).selectOption({ label: 'Parcialmente recebido' });
  await page.getByLabel('Obra', { exact: true }).selectOption({ label: 'Edifício Exemplo Peroba' });
  await expect(page.getByTestId('pedido-1')).toContainText('Concreteira Exemplo');
  await page.screenshot({ path: 'test-results/capturas/pedidos-lista.png', fullPage: true });

  await page.getByTestId('pedido-1').getByRole('link', { name: 'nº 1', exact: true }).click();
  await expect(page.getByTestId('pedido-da-solicitacao')).toContainText('Abrir pedido nº 1');
  await expect(page.getByRole('button', { name: 'Emitir pedido de compra' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Abrir pedido nº 1' }).click();
  await expect(page.getByRole('heading', { name: 'Pedido nº 1 — Concreteira Exemplo' })).toBeVisible();
});
