// Preparação compartilhada: leva uma obra do orçamento até a cotação selecionada, pela API.
import type { Cotacao, Fornecedor, Obra, OrcamentoDetalhe, SolicitacaoDetalhe } from '@gestao-obras/contracts';
import type { FastifyInstance } from 'fastify';
import { pedir } from './apoio';

// Orçamento: 10 m³ a R$ 100,01 e 120,75 kg a R$ 8,99.
const ETAPAS = [
  {
    nome: 'Fundação',
    itens: [
      { descricao: 'Concreto usinado', unidade: 'm³', quantidade: '10', precoUnitarioCentavos: '10001' },
      { descricao: 'Aço CA-50', unidade: 'kg', quantidade: '120.75', precoUnitarioCentavos: '899' },
    ],
  },
];

export interface CenarioCompra {
  obraId: string;
  solicitacao: SolicitacaoDetalhe;
  /** Cotação vencedora: materiais 198067, frete 15000, desconto 5067, total final 208000. */
  selecionada: Cotacao;
  naoSelecionada: Cotacao;
}

export async function ateCotacaoSelecionada(
  app: FastifyInstance,
  cookie: string,
  empresaId: string,
  nome: string,
  opcoes: {
    selecionar?: boolean;
    /** Orçamento alternativo; por padrão, concreto e aço. */
    etapas?: unknown;
    /** Preços unitários (centavos) e condições da cotação vencedora. */
    precos?: string[];
    extras?: Record<string, unknown>;
  } = {},
): Promise<CenarioCompra> {
  const base = `/api/empresas/${empresaId}`;
  const post = async <T>(url: string, payload: unknown, esperado: number): Promise<T> => {
    const r = await pedir(app, 'POST', `${base}${url}`, { cookie, payload });
    if (r.statusCode !== esperado) throw new Error(`${url}: ${r.statusCode} ${r.body}`);
    return r.json() as T;
  };

  const obra = await post<Obra>('/obras', { nome, tipo: 'EXECUCAO_CLIENTE' }, 201);
  const rascunho = await post<OrcamentoDetalhe>(`/obras/${obra.id}/orcamentos`, {}, 201);
  const salvo = (
    await pedir(app, 'PUT', `${base}/orcamentos/${rascunho.id}`, { cookie, payload: { versao: rascunho.versao, etapas: opcoes.etapas ?? ETAPAS } })
  ).json() as OrcamentoDetalhe;
  const aprovado = await post<OrcamentoDetalhe>(`/orcamentos/${salvo.id}/aprovar`, { versao: salvo.versao }, 200);
  const itens = aprovado.etapas[0]?.itens ?? [];

  const criada = await post<SolicitacaoDetalhe>(
    `/obras/${obra.id}/solicitacoes`,
    {
      orcamentoId: aprovado.id,
      titulo: `Materiais — ${nome}`,
      itens: itens.map((i) => ({ orcamentoItemId: i.id, quantidade: i.quantidade })),
    },
    201,
  );

  const f1 = await post<Fornecedor>('/fornecedores', { nome: `${nome} — Fornecedor A` }, 201);
  const f2 = await post<Fornecedor>('/fornecedores', { nome: `${nome} — Fornecedor B` }, 201);
  const corpo = (precos: string[], extras: Record<string, unknown>) => ({
    ...extras,
    itens: criada.itens.map((item, i) => ({ solicitacaoItemId: item.id, quantidade: item.quantidade, precoUnitarioCentavos: precos[i] })),
  });
  await post<SolicitacaoDetalhe>(
    `/solicitacoes/${criada.id}/cotacoes`,
    {
      fornecedorId: f1.id,
      ...corpo(
        opcoes.precos ?? ['9555', '849'],
        opcoes.extras ?? {
          freteCentavos: '15000',
          descontoCentavos: '5067',
          prazoEntregaDias: 12,
          condicoesPagamento: '30/60 dias',
          observacoes: 'Validade de 10 dias.',
        },
      ),
    },
    201,
  );
  let sol = await post<SolicitacaoDetalhe>(
    `/solicitacoes/${criada.id}/cotacoes`,
    { fornecedorId: f2.id, ...corpo(criada.itens.map(() => '999999'), {}) },
    201,
  );

  if (opcoes.selecionar !== false) {
    const a = sol.cotacoes[0];
    sol = await post<SolicitacaoDetalhe>(
      `/cotacoes/${a?.id}/selecionar`,
      { versao: a?.versao, justificativa: 'Menor prazo de entrega para o cronograma.' },
      200,
    );
  }
  const [selecionada, naoSelecionada] = sol.cotacoes;
  if (!selecionada || !naoSelecionada) throw new Error('cotações não criadas');
  return { obraId: obra.id, solicitacao: sol, selecionada, naoSelecionada };
}
