import { expect, type Page } from '@playwright/test';

type Id = { id: string };

/**
 * Preparação pela API, com a sessão do navegador: leva uma obra até o pedido de compra emitido
 * (total final R$ 2.080,00). Os passos anteriores já são cobertos pela interface nos outros
 * fluxos; aqui servem só de ponto de partida.
 */
export async function prepararPedidoEmitido(page: Page, origem: string, nomeEmpresa: string) {
  const chamar = async <T>(metodo: 'post' | 'put', url: string, data: unknown): Promise<T> => {
    const resposta = await page.request[metodo](`/api${url}`, { data, headers: { origin: origem } });
    expect(resposta.ok(), `${url}: ${resposta.status()} ${await resposta.text()}`).toBeTruthy();
    return (await resposta.json()) as T;
  };
  type Orc = Id & { versao: number; etapas: { itens: (Id & { quantidade: string })[] }[] };
  type Sol = Id & { itens: (Id & { quantidade: string })[]; cotacoes: (Id & { versao: number })[] };

  const empresa = await chamar<Id>('post', '/empresas', { nome: nomeEmpresa });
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
  const pedido = await chamar<Id>('post', `${e}/cotacoes/${cotacao?.id}/pedido`, {});
  return { empresaId: empresa.id, obraId: obra.id, pedidoId: pedido.id };
}
