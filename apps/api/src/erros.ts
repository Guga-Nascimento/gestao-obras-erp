export class ErroApp extends Error {
  constructor(
    public readonly status: number,
    public readonly codigo: string,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

export const naoAutenticado = () => new ErroApp(401, 'NAO_AUTENTICADO', 'Faça login para continuar.');

// Mesma resposta para "não existe" e "não é sua": não revela a existência de dados de terceiros.
export const empresaNaoEncontrada = () => new ErroApp(404, 'EMPRESA_NAO_ENCONTRADA', 'Empresa não encontrada.');
export const obraNaoEncontrada = () => new ErroApp(404, 'OBRA_NAO_ENCONTRADA', 'Obra não encontrada.');
export const orcamentoNaoEncontrado = () =>
  new ErroApp(404, 'ORCAMENTO_NAO_ENCONTRADO', 'Orçamento não encontrado.');
