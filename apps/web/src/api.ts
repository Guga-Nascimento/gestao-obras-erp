import type {
  AcessosDaEmpresa,
  ConviteCriar,
  ConviteParaAceitar,
  PapelMembro,
  BaixaCriar,
  AditivoAtualizar,
  AditivoCriar,
  ContaAtualizar,
  ContaCriar,
  ContaFinanceira,
  ContasDaEmpresa,
  ContratoAtualizar,
  ContratoCriar,
  ContratoDetalhe,
  ContratosDaObra,
  MedicaoAtualizar,
  MedicaoCobrar,
  MedicaoCriar,
  DocumentoDetalhe,
  DocumentosDaEmpresa,
  PainelFinanceiro,
  PapelParceiro,
  Parceiro,
  ParceiroAtualizar,
  ParceiroCriar,
  ParceirosDaEmpresa,
  CotacaoAtualizar,
  CotacaoCriar,
  EmpresaDoUsuario,
  ErroResposta,
  Fornecedor,
  FornecedorAtualizar,
  FornecedorCriar,
  FornecedoresDaEmpresa,
  SolicitacaoAtualizar,
  SolicitacaoCriar,
  SolicitacaoDetalhe,
  SolicitacoesDaEmpresa,
  Me,
  Obra,
  ObraAtualizar,
  ObraCriar,
  OrcamentoDetalhe,
  OrcamentoSalvar,
  OrcamentosDaObra,
  Painel,
  PedidoDetalhe,
  PedidosDaEmpresa,
  RecebimentoCriar,
  ReservaCriar,
  StatusPedido,
  UnidadeAtualizar,
  UnidadeCriar,
  UnidadeDetalhe,
  UnidadesDaObra,
  VendaAtualizar,
  VendaConfirmar,
  VendaCriar,
  VendaDetalhe,
} from '@gestao-obras/contracts';

/** Corpo de um documento financeiro, como a interface envia. */
export interface DocumentoEntrada {
  chaveIdempotencia: string;
  natureza: 'PAGAR' | 'RECEBER';
  parceiroId: string;
  obraId: string | null;
  descricao: string;
  dataEmissao: string;
  competencia: string;
  valorPrincipalCentavos: string;
  parcelas: { vencimento: string; valorCentavos: string }[];
}

const consulta = (pares: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [chave, valor] of Object.entries(pares)) if (valor) q.set(chave, valor);
  return q.size > 0 ? `?${q.toString()}` : '';
};

export class ErroApi extends Error {
  constructor(
    public readonly status: number,
    public readonly codigo: string,
    mensagem: string,
    public readonly campos: { campo: string; mensagem: string }[] = [],
  ) {
    super(mensagem);
  }
}

// As rotas de autenticação respondem em inglês; aqui ficam as mensagens em português.
const MENSAGENS_AUTH: [RegExp, string][] = [
  [/USER_ALREADY_EXISTS/, 'Já existe uma conta com este e-mail.'],
  [/INVALID_EMAIL_OR_PASSWORD/, 'E-mail ou senha incorretos.'],
  [/PASSWORD_TOO_SHORT/, 'A senha é curta demais.'],
  [/PASSWORD_TOO_LONG/, 'A senha é longa demais.'],
  [/INVALID_EMAIL/, 'Informe um e-mail válido.'],
  [/EMAIL_NOT_VERIFIED/, 'Confirme o seu e-mail antes de entrar. Enviamos um novo link de confirmação.'],
  [/INVALID_TOKEN/, 'Este link é inválido, expirou ou já foi utilizado.'],
];

function mensagemDoErro(status: number, corpo: unknown): { codigo: string; mensagem: string } {
  const dados = (corpo ?? {}) as Partial<ErroResposta> & { code?: string; message?: string };
  if (dados.codigo && dados.mensagem) return { codigo: dados.codigo, mensagem: dados.mensagem };
  const codigo = dados.code ?? 'ERRO';
  const traduzida = MENSAGENS_AUTH.find(([padrao]) => padrao.test(codigo))?.[1];
  if (traduzida) return { codigo, mensagem: traduzida };
  if (status === 429) return { codigo, mensagem: 'Muitas tentativas. Aguarde um pouco e tente de novo.' };
  return { codigo, mensagem: 'Não foi possível concluir. Tente novamente.' };
}

async function pedir<T>(caminho: string, metodo = 'GET', corpo?: unknown): Promise<T> {
  let resposta: Response;
  try {
    resposta = await fetch(`/api${caminho}`, {
      method: metodo,
      credentials: 'same-origin',
      headers: corpo === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
  } catch {
    throw new ErroApi(0, 'SEM_CONEXAO', 'Sem conexão com o servidor. Verifique se a API está em execução.');
  }
  const dados: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    const { codigo, mensagem } = mensagemDoErro(resposta.status, dados);
    throw new ErroApi(resposta.status, codigo, mensagem, (dados as Partial<ErroResposta> | null)?.campos ?? []);
  }
  return dados as T;
}

export const api = {
  /** Com a confirmação de e-mail obrigatória, o cadastro não abre sessão (token nulo). */
  cadastrar: async (nome: string, email: string, senha: string) => {
    const r = await pedir<{ token?: string | null }>('/auth/sign-up/email', 'POST', { name: nome, email, password: senha });
    return { entrou: Boolean(r.token) };
  },
  pedirRedefinicaoDeSenha: (email: string) =>
    pedir<unknown>('/auth/request-password-reset', 'POST', { email, redirectTo: '/redefinir-senha' }),
  redefinirSenha: (token: string, novaSenha: string) => pedir<unknown>('/auth/reset-password', 'POST', { token, newPassword: novaSenha }),
  confirmarEmail: (token: string) => pedir<{ ok: true }>('/conta/confirmar-email', 'POST', { token }),
  verConvite: (token: string) => pedir<ConviteParaAceitar>(`/convites/${encodeURIComponent(token)}`),
  aceitarConvite: (token: string) => pedir<{ empresaId: string; jaEraMembro: boolean }>(`/convites/${encodeURIComponent(token)}/aceitar`, 'POST', {}),
  acessos: (empresaId: string) => pedir<AcessosDaEmpresa>(`/empresas/${empresaId}/membros`),
  convidar: (empresaId: string, dados: ConviteCriar) => pedir<AcessosDaEmpresa>(`/empresas/${empresaId}/convites`, 'POST', dados),
  revogarConvite: (empresaId: string, id: string) => pedir<AcessosDaEmpresa>(`/empresas/${empresaId}/convites/${id}/revogar`, 'POST', {}),
  alterarPapel: (empresaId: string, usuarioId: string, papel: PapelMembro) =>
    pedir<AcessosDaEmpresa>(`/empresas/${empresaId}/membros/${encodeURIComponent(usuarioId)}`, 'PUT', { papel }),
  removerMembro: (empresaId: string, usuarioId: string) =>
    pedir<AcessosDaEmpresa | { saiu: true }>(`/empresas/${empresaId}/membros/${encodeURIComponent(usuarioId)}/remover`, 'POST', {}),
  entrar: (email: string, senha: string) => pedir<unknown>('/auth/sign-in/email', 'POST', { email, password: senha }),
  sair: () => pedir<unknown>('/auth/sign-out', 'POST', {}),

  me: () => pedir<Me>('/me'),
  criarEmpresa: (nome: string) => pedir<EmpresaDoUsuario>('/empresas', 'POST', { nome }),

  painel: (empresaId: string) => pedir<Painel>(`/empresas/${empresaId}/painel`),
  obras: (empresaId: string) => pedir<{ obras: Obra[] }>(`/empresas/${empresaId}/obras`),
  obra: (empresaId: string, obraId: string) => pedir<Obra>(`/empresas/${empresaId}/obras/${obraId}`),
  criarObra: (empresaId: string, dados: ObraCriar) => pedir<Obra>(`/empresas/${empresaId}/obras`, 'POST', dados),
  atualizarObra: (empresaId: string, obraId: string, dados: ObraAtualizar) =>
    pedir<Obra>(`/empresas/${empresaId}/obras/${obraId}`, 'PUT', dados),

  orcamentos: (empresaId: string, obraId: string) =>
    pedir<OrcamentosDaObra>(`/empresas/${empresaId}/obras/${obraId}/orcamentos`),
  criarOrcamento: (empresaId: string, obraId: string) =>
    pedir<OrcamentoDetalhe>(`/empresas/${empresaId}/obras/${obraId}/orcamentos`, 'POST', {}),
  orcamento: (empresaId: string, id: string) => pedir<OrcamentoDetalhe>(`/empresas/${empresaId}/orcamentos/${id}`),
  salvarOrcamento: (empresaId: string, id: string, dados: OrcamentoSalvar) =>
    pedir<OrcamentoDetalhe>(`/empresas/${empresaId}/orcamentos/${id}`, 'PUT', dados),
  aprovarOrcamento: (empresaId: string, id: string, versao: number) =>
    pedir<OrcamentoDetalhe>(`/empresas/${empresaId}/orcamentos/${id}/aprovar`, 'POST', { versao }),

  fornecedores: (empresaId: string) => pedir<FornecedoresDaEmpresa>(`/empresas/${empresaId}/fornecedores`),
  criarFornecedor: (empresaId: string, dados: FornecedorCriar) =>
    pedir<Fornecedor>(`/empresas/${empresaId}/fornecedores`, 'POST', dados),
  atualizarFornecedor: (empresaId: string, id: string, dados: FornecedorAtualizar) =>
    pedir<Fornecedor>(`/empresas/${empresaId}/fornecedores/${id}`, 'PUT', dados),

  solicitacoes: (empresaId: string) => pedir<SolicitacoesDaEmpresa>(`/empresas/${empresaId}/solicitacoes`),
  solicitacao: (empresaId: string, id: string) => pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/solicitacoes/${id}`),
  criarSolicitacao: (empresaId: string, obraId: string, dados: SolicitacaoCriar) =>
    pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/obras/${obraId}/solicitacoes`, 'POST', dados),
  atualizarSolicitacao: (empresaId: string, id: string, dados: SolicitacaoAtualizar) =>
    pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/solicitacoes/${id}`, 'PUT', dados),
  cancelarSolicitacao: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/solicitacoes/${id}/cancelar`, 'POST', { versao, motivo }),
  criarCotacao: (empresaId: string, solicitacaoId: string, dados: CotacaoCriar) =>
    pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/solicitacoes/${solicitacaoId}/cotacoes`, 'POST', dados),
  atualizarCotacao: (empresaId: string, id: string, dados: CotacaoAtualizar) =>
    pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/cotacoes/${id}`, 'PUT', dados),
  selecionarCotacao: (empresaId: string, id: string, versao: number, justificativa: string) =>
    pedir<SolicitacaoDetalhe>(`/empresas/${empresaId}/cotacoes/${id}/selecionar`, 'POST', { versao, justificativa }),

  pedidos: (empresaId: string, filtros: { obraId?: string; situacao?: StatusPedido }) => {
    const consulta = new URLSearchParams();
    if (filtros.obraId) consulta.set('obraId', filtros.obraId);
    if (filtros.situacao) consulta.set('situacao', filtros.situacao);
    const sufixo = consulta.size > 0 ? `?${consulta.toString()}` : '';
    return pedir<PedidosDaEmpresa>(`/empresas/${empresaId}/pedidos${sufixo}`);
  },
  pedido: (empresaId: string, id: string) => pedir<PedidoDetalhe>(`/empresas/${empresaId}/pedidos/${id}`),
  emitirPedido: (empresaId: string, cotacaoId: string) =>
    pedir<PedidoDetalhe>(`/empresas/${empresaId}/cotacoes/${cotacaoId}/pedido`, 'POST', {}),
  registrarRecebimento: (empresaId: string, pedidoId: string, dados: RecebimentoCriar) =>
    pedir<PedidoDetalhe>(`/empresas/${empresaId}/pedidos/${pedidoId}/recebimentos`, 'POST', dados),
  estornarRecebimento: (empresaId: string, recebimentoId: string, versao: number, motivo: string) =>
    pedir<PedidoDetalhe>(`/empresas/${empresaId}/recebimentos/${recebimentoId}/estornar`, 'POST', { versao, motivo }),
  cancelarPedido: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<PedidoDetalhe>(`/empresas/${empresaId}/pedidos/${id}/cancelar`, 'POST', { versao, motivo }),

  parceiros: (empresaId: string, papel?: PapelParceiro) => pedir<ParceirosDaEmpresa>(`/empresas/${empresaId}/parceiros${consulta({ papel })}`),
  criarParceiro: (empresaId: string, dados: ParceiroCriar) => pedir<Parceiro>(`/empresas/${empresaId}/parceiros`, 'POST', dados),
  atualizarParceiro: (empresaId: string, id: string, dados: ParceiroAtualizar) =>
    pedir<Parceiro>(`/empresas/${empresaId}/parceiros/${id}`, 'PUT', dados),

  contas: (empresaId: string) => pedir<ContasDaEmpresa>(`/empresas/${empresaId}/contas`),
  criarConta: (empresaId: string, dados: ContaCriar) => pedir<ContaFinanceira>(`/empresas/${empresaId}/contas`, 'POST', dados),
  atualizarConta: (empresaId: string, id: string, dados: ContaAtualizar) =>
    pedir<ContaFinanceira>(`/empresas/${empresaId}/contas/${id}`, 'PUT', dados),

  documentos: (empresaId: string, filtros: { natureza?: string; situacao?: string; obra?: string }) =>
    pedir<DocumentosDaEmpresa>(
      `/empresas/${empresaId}/documentos${consulta({
        natureza: filtros.natureza,
        situacao: filtros.situacao,
        semObra: filtros.obra === 'SEM_OBRA' ? 'true' : undefined,
        obraId: filtros.obra && filtros.obra !== 'SEM_OBRA' ? filtros.obra : undefined,
      })}`,
    ),
  documento: (empresaId: string, id: string) => pedir<DocumentoDetalhe>(`/empresas/${empresaId}/documentos/${id}`),
  criarDocumento: (empresaId: string, dados: DocumentoEntrada) => pedir<DocumentoDetalhe>(`/empresas/${empresaId}/documentos`, 'POST', dados),
  cobrarPedido: (empresaId: string, pedidoId: string, dados: Omit<DocumentoEntrada, 'natureza' | 'parceiroId' | 'obraId'>) =>
    pedir<DocumentoDetalhe>(`/empresas/${empresaId}/pedidos/${pedidoId}/documentos`, 'POST', dados),
  cancelarDocumento: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<DocumentoDetalhe>(`/empresas/${empresaId}/documentos/${id}/cancelar`, 'POST', { versao, motivo }),
  registrarBaixa: (empresaId: string, parcelaId: string, dados: BaixaCriar) =>
    pedir<DocumentoDetalhe>(`/empresas/${empresaId}/parcelas/${parcelaId}/baixas`, 'POST', dados),
  estornarBaixa: (empresaId: string, baixaId: string, versao: number, motivo: string) =>
    pedir<DocumentoDetalhe>(`/empresas/${empresaId}/baixas/${baixaId}/estornar`, 'POST', { versao, motivo }),
  contratosDaObra: (empresaId: string, obraId: string) => pedir<ContratosDaObra>(`/empresas/${empresaId}/obras/${obraId}/contratos`),
  contrato: (empresaId: string, id: string) => pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${id}`),
  criarContrato: (empresaId: string, obraId: string, dados: ContratoCriar) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/obras/${obraId}/contratos`, 'POST', dados),
  atualizarContrato: (empresaId: string, id: string, dados: ContratoAtualizar) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${id}`, 'PUT', dados),
  aprovarContrato: (empresaId: string, id: string, versao: number) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${id}/aprovar`, 'POST', { versao }),
  cancelarContrato: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${id}/cancelar`, 'POST', { versao, motivo }),
  encerrarContrato: (empresaId: string, id: string, versao: number) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${id}/encerrar`, 'POST', { versao }),
  criarAditivo: (empresaId: string, contratoId: string, dados: AditivoCriar) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${contratoId}/aditivos`, 'POST', dados),
  atualizarAditivo: (empresaId: string, id: string, dados: AditivoAtualizar) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/aditivos/${id}`, 'PUT', dados),
  aprovarAditivo: (empresaId: string, id: string, versao: number, versaoContrato: number) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/aditivos/${id}/aprovar`, 'POST', { versao, versaoContrato }),
  cancelarAditivo: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/aditivos/${id}/cancelar`, 'POST', { versao, motivo }),
  cancelarMedicao: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/medicoes/${id}/cancelar`, 'POST', { versao, motivo }),
  criarMedicao: (empresaId: string, contratoId: string, dados: MedicaoCriar) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/contratos/${contratoId}/medicoes`, 'POST', dados),
  atualizarMedicao: (empresaId: string, id: string, dados: MedicaoAtualizar) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/medicoes/${id}`, 'PUT', dados),
  aprovarMedicao: (empresaId: string, id: string, versao: number, versaoContrato: number) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/medicoes/${id}/aprovar`, 'POST', { versao, versaoContrato }),
  estornarMedicao: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<ContratoDetalhe>(`/empresas/${empresaId}/medicoes/${id}/estornar`, 'POST', { versao, motivo }),
  cobrarMedicao: (empresaId: string, medicaoId: string, dados: MedicaoCobrar) =>
    pedir<DocumentoDetalhe>(`/empresas/${empresaId}/medicoes/${medicaoId}/documento`, 'POST', dados),
  unidadesDaObra: (empresaId: string, obraId: string) => pedir<UnidadesDaObra>(`/empresas/${empresaId}/obras/${obraId}/unidades`),
  unidade: (empresaId: string, id: string) => pedir<UnidadeDetalhe>(`/empresas/${empresaId}/unidades/${id}`),
  criarUnidade: (empresaId: string, obraId: string, dados: UnidadeCriar) =>
    pedir<UnidadeDetalhe>(`/empresas/${empresaId}/obras/${obraId}/unidades`, 'POST', dados),
  atualizarUnidade: (empresaId: string, id: string, dados: UnidadeAtualizar) => pedir<UnidadeDetalhe>(`/empresas/${empresaId}/unidades/${id}`, 'PUT', dados),
  criarReserva: (empresaId: string, unidadeId: string, dados: ReservaCriar) =>
    pedir<UnidadeDetalhe>(`/empresas/${empresaId}/unidades/${unidadeId}/reservas`, 'POST', dados),
  cancelarReserva: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<UnidadeDetalhe>(`/empresas/${empresaId}/reservas/${id}/cancelar`, 'POST', { versao, motivo }),
  venda: (empresaId: string, id: string) => pedir<VendaDetalhe>(`/empresas/${empresaId}/vendas/${id}`),
  criarVenda: (empresaId: string, unidadeId: string, dados: VendaCriar) => pedir<VendaDetalhe>(`/empresas/${empresaId}/unidades/${unidadeId}/vendas`, 'POST', dados),
  atualizarVenda: (empresaId: string, id: string, dados: VendaAtualizar) => pedir<VendaDetalhe>(`/empresas/${empresaId}/vendas/${id}`, 'PUT', dados),
  confirmarVenda: (empresaId: string, id: string, dados: VendaConfirmar) => pedir<VendaDetalhe>(`/empresas/${empresaId}/vendas/${id}/confirmar`, 'POST', dados),
  cancelarVenda: (empresaId: string, id: string, versao: number, motivo: string) =>
    pedir<VendaDetalhe>(`/empresas/${empresaId}/vendas/${id}/cancelar`, 'POST', { versao, motivo }),
  painelFinanceiro: (empresaId: string, filtros: { obra?: string; inicio?: string; fim?: string }) =>
    pedir<PainelFinanceiro>(`/empresas/${empresaId}/financeiro/painel${consulta({ obraId: filtros.obra, inicio: filtros.inicio, fim: filtros.fim })}`),
};

export const mensagemDe = (erro: unknown) =>
  erro instanceof ErroApi ? erro.message : 'Não foi possível concluir. Tente novamente.';

export const camposDe = (erro: unknown): Record<string, string> =>
  erro instanceof ErroApi ? Object.fromEntries(erro.campos.map((c) => [c.campo, c.mensagem])) : {};
