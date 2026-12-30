import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// Confere as telas principais em celular, tablet e desktop, nos temas claro e escuro.
// As capturas ficam em test-results/telas, para revisão; não são versionadas.
const sufixo = randomUUID().slice(0, 8);
const usuario = { nome: 'Tânia Exemplo', email: `tania.${sufixo}@exemplo.test`, senha: `Teste-${randomUUID()}` };

const TAMANHOS = [
  { nome: 'celular', width: 375, height: 812 },
  { nome: 'tablet', width: 768, height: 1024 },
  { nome: 'desktop', width: 1280, height: 900 },
] as const;
const TEMAS = ['light', 'dark'] as const;

/** A página não pode rolar na horizontal; tabelas largas rolam dentro do próprio quadro. */
async function semRolagemHorizontal(page: Page, tela: string) {
  const medidas = await page.evaluate(() => ({ documento: document.documentElement.scrollWidth, janela: window.innerWidth }));
  expect(medidas.documento, `${tela}: largura ${medidas.documento} > ${medidas.janela}`).toBeLessThanOrEqual(medidas.janela);
}

test('telas principais em três tamanhos e dois temas', async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  // Dados fictícios preparados pela API.
  await page.goto('/cadastro');
  await page.getByLabel('Seu nome').fill(usuario.nome);
  await page.getByLabel('E-mail').fill(usuario.email);
  await page.getByLabel('Senha', { exact: true }).fill(usuario.senha);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('heading', { name: `Olá, ${usuario.nome}` })).toBeVisible();
  const chamar = async (url: string, data: unknown, metodo: 'post' | 'put' = 'post') => {
    const r = await page.request[metodo](`/api${url}`, { data, headers: { origin: baseURL ?? '' } });
    expect(r.ok(), `${url}: ${r.status()} ${await r.text()}`).toBeTruthy();
    return (await r.json()) as { id: string; versao: number; itens?: { id: string }[] };
  };
  const empresa = await chamar('/empresas', { nome: `Construtora Telas ${sufixo}` });
  const e = `/empresas/${empresa.id}`;
  const cliente = await chamar(`${e}/parceiros`, { nome: 'Cliente Exemplo Telas', ehFornecedor: false, ehCliente: true });
  await chamar(`${e}/contas`, { nome: 'Banco Exemplo', tipo: 'BANCO', saldoInicialCentavos: '1000000', dataAbertura: '2026-01-01' });
  const obraCliente = await chamar(`${e}/obras`, { nome: 'Edifício Exemplo com Nome Bem Comprido Para Testar Quebra', tipo: 'EXECUCAO_CLIENTE', cidade: 'Ribeirão Preto', uf: 'SP' });
  const contrato = await chamar(`${e}/obras/${obraCliente.id}/contratos`, {
    numero: 'CT-TELAS',
    clienteId: cliente.id,
    objeto: 'Execução de estrutura, alvenaria e acabamento.',
    itens: [
      { descricao: 'Concreto usinado bombeado com aditivo', unidade: 'm³', quantidade: '120.5', precoUnitarioCentavos: '48990' },
      { descricao: 'Alvenaria de vedação', unidade: 'm²', quantidade: '800', precoUnitarioCentavos: '9500' },
    ],
  });
  const ativo = await chamar(`${e}/contratos/${contrato.id}/aprovar`, { versao: contrato.versao });
  const comMedicao = (await chamar(`${e}/contratos/${contrato.id}/medicoes`, {
    periodoInicio: '2026-03-01',
    periodoFim: '2026-03-31',
    itens: [{ contratoItemId: ativo.itens?.[0]?.id, quantidade: '40' }],
  })) as unknown as { versao: number; medicoes: { id: string; versao: number }[] };
  const med = comMedicao.medicoes[0];
  await chamar(`${e}/medicoes/${med?.id}/aprovar`, { versao: med?.versao, versaoContrato: comMedicao.versao });
  const empreendimento = await chamar(`${e}/obras`, { nome: 'Residencial Exemplo Telas', tipo: 'EMPREENDIMENTO' });
  const unidade = await chamar(`${e}/obras/${empreendimento.id}/unidades`, { identificacao: 'Apto 1201', tipo: 'APARTAMENTO', bloco: 'Torre B', areaM2: '84.25', precoTabelaCentavos: '52000000' });
  const venda = await chamar(`${e}/unidades/${unidade.id}/vendas`, {
    clienteId: cliente.id,
    valorNegociadoCentavos: '50000000',
    parcelas: [
      { tipo: 'ENTRADA', vencimento: '2099-01-10', valorCentavos: '10000000' },
      { tipo: 'PARCELA', vencimento: '2099-02-10', valorCentavos: '40000000' },
    ],
  });
  await chamar(`${e}/vendas/${venda.id}/confirmar`, { versao: venda.versao, chaveIdempotencia: `telas-${sufixo}`, dataEmissao: '2026-04-01', competencia: '2026-04' });

  const base = `/e/${empresa.id}`;
  const telas: [string, string, string][] = [
    ['painel', base, 'Painel'],
    ['obras', `${base}/obras`, 'Obras'],
    ['contrato', `${base}/obras/${obraCliente.id}/contrato`, 'Contrato CT-TELAS'],
    ['unidades', `${base}/obras/${empreendimento.id}/unidades`, 'Unidades e vendas'],
    ['venda', `${base}/vendas/${venda.id}`, 'Venda nº 1'],
    ['financeiro', `${base}/financeiro`, 'Financeiro'],
    ['equipe', `${base}/equipe`, 'Equipe'],
  ];

  for (const tema of TEMAS) {
    await page.emulateMedia({ colorScheme: tema });
    for (const tamanho of TAMANHOS) {
      await page.setViewportSize({ width: tamanho.width, height: tamanho.height });
      for (const [nome, url, titulo] of telas) {
        await page.goto(url);
        await expect(page.getByRole('heading', { name: titulo, exact: true }).first()).toBeVisible();
        // O fundo segue o tema escolhido.
        const fundo = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        const [r = 0, g = 0, b = 0] = (fundo.match(/\d+/g) ?? []).map(Number);
        const claro = (r + g + b) / 3 > 128;
        expect(claro, `${nome} ${tamanho.nome} ${tema}: fundo ${fundo}`).toBe(tema === 'light');
        await semRolagemHorizontal(page, `${nome} ${tamanho.nome} ${tema}`);
        await page.screenshot({ path: `test-results/telas/${tema}-${tamanho.nome}-${nome}.png`, fullPage: true });
      }
    }
  }

  // Tela de entrada, sem sessão.
  await page.context().clearCookies();
  for (const tema of TEMAS) {
    await page.emulateMedia({ colorScheme: tema });
    for (const tamanho of TAMANHOS) {
      await page.setViewportSize({ width: tamanho.width, height: tamanho.height });
      await page.goto('/entrar');
      await expect(page.getByRole('heading', { name: 'Entrar' })).toBeVisible();
      await semRolagemHorizontal(page, `entrar ${tamanho.nome} ${tema}`);
      await page.screenshot({ path: `test-results/telas/${tema}-${tamanho.nome}-entrar.png`, fullPage: true });
    }
  }
});
