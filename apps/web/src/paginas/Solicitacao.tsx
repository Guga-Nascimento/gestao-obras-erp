import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  centavosParaTexto,
  formatarCentavos,
  formatarDiferenca,
  quantidadeDigitada,
  quantidadeParaTexto,
  quantidadeParaDecimilesimos,
  reaisParaCentavos,
  ROTULO_PENDENCIA,
  ROTULO_STATUS_COTACAO,
  somar,
  totalDoItem,
  totalFinalDaCotacao,
  type Cotacao,
  type CotacaoCriar,
  type SolicitacaoDetalhe,
  type StatusCotacao,
} from '@gestao-obras/contracts';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarData, formatarDataHora } from '../formato';
import { EtiquetaSolicitacao } from './Compras';

const textoDoErro = (erro: unknown) => (erro instanceof ErroApi || !(erro instanceof Error) ? mensagemDe(erro) : erro.message);

function EtiquetaCotacao({ status }: { status: StatusCotacao }) {
  const classe = status === 'SELECIONADA' ? 'etiqueta-vigente' : status === 'ABERTA' ? 'etiqueta-rascunho' : '';
  return <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_COTACAO[status]}</span>;
}

/** Toda alteração devolve a solicitação completa: basta gravá-la no cache. */
function useAtualizar(sol: SolicitacaoDetalhe) {
  const { empresa } = useEmpresa();
  const consultas = useQueryClient();
  return (nova: SolicitacaoDetalhe) => {
    consultas.setQueryData(['solicitacao', empresa.id, sol.id], nova);
    void consultas.invalidateQueries({ queryKey: ['solicitacoes', empresa.id] });
  };
}

// ---------------------------------------------------------------------------
// Formulário da cotação
// ---------------------------------------------------------------------------

interface LinhaCotacao {
  quantidade: string;
  preco: string;
}

function FormularioCotacao({ sol, cotacao, aoFechar }: { sol: SolicitacaoDetalhe; cotacao?: Cotacao; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar(sol);
  const fornecedores = useQuery({
    queryKey: ['fornecedores', empresa.id],
    queryFn: () => api.fornecedores(empresa.id),
    enabled: !cotacao,
  });
  const jaCotaram = new Set(sol.cotacoes.map((c) => c.fornecedorId));
  const disponiveis = (fornecedores.data?.fornecedores ?? []).filter((f) => f.ativo && !jaCotaram.has(f.id));

  const [fornecedorId, setFornecedorId] = useState('');
  const [linhas, setLinhas] = useState<Record<string, LinhaCotacao>>(() =>
    Object.fromEntries(
      sol.itens.map((item) => {
        const cotado = cotacao?.itens.find((i) => i.solicitacaoItemId === item.id);
        return [
          item.id,
          {
            quantidade: quantidadeParaTexto(cotado?.quantidade ?? item.quantidade),
            preco: cotado ? centavosParaTexto(cotado.precoUnitarioCentavos) : '',
          },
        ];
      }),
    ),
  );
  const [prazo, setPrazo] = useState(cotacao?.prazoEntregaDias?.toString() ?? '');
  const [condicoes, setCondicoes] = useState(cotacao?.condicoesPagamento ?? '');
  const [frete, setFrete] = useState(cotacao ? centavosParaTexto(cotacao.freteCentavos) : '');
  const [desconto, setDesconto] = useState(cotacao ? centavosParaTexto(cotacao.descontoCentavos) : '');
  const [observacoes, setObservacoes] = useState(cotacao?.observacoes ?? '');
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  const definirLinha = (id: string, campo: keyof LinhaCotacao, valor: string) =>
    setLinhas((atual) => ({ ...atual, [id]: { ...(atual[id] ?? { quantidade: '', preco: '' }), [campo]: valor } }));

  type Montagem = { ok: true; dados: Omit<CotacaoCriar, 'fornecedorId'> } | { ok: false; mensagem: string };

  /** Itens sem preço ficam de fora: a proposta pode ser salva incompleta. */
  function montar(): Montagem {
    const itens: CotacaoCriar['itens'] = [];
    for (const item of sol.itens) {
      const linha = linhas[item.id];
      if (!linha || linha.preco.trim() === '') continue;
      const quantidade = quantidadeDigitada(linha.quantidade);
      if (!quantidade) return { ok: false, mensagem: `Quantidade inválida em "${item.descricao}".` };
      const preco = reaisParaCentavos(linha.preco);
      if (!preco) return { ok: false, mensagem: `Preço unitário inválido em "${item.descricao}". Exemplo: 100,01.` };
      itens.push({ solicitacaoItemId: item.id, quantidade, precoUnitarioCentavos: preco });
    }
    const freteCentavos = frete.trim() === '' ? '0' : reaisParaCentavos(frete);
    if (!freteCentavos) return { ok: false, mensagem: 'Frete inválido. Exemplo: 150,00.' };
    const descontoCentavos = desconto.trim() === '' ? '0' : reaisParaCentavos(desconto);
    if (!descontoCentavos) return { ok: false, mensagem: 'Desconto inválido. Exemplo: 50,00.' };
    let prazoEntregaDias: number | null = null;
    if (prazo.trim() !== '') {
      if (!/^\d{1,4}$/.test(prazo.trim())) return { ok: false, mensagem: 'Prazo de entrega inválido. Informe o número de dias.' };
      prazoEntregaDias = Number(prazo.trim());
    }
    return {
      ok: true,
      dados: { itens, freteCentavos, descontoCentavos, prazoEntregaDias, condicoesPagamento: condicoes, observacoes },
    };
  }

  const salvar = useMutation({
    mutationFn: async () => {
      const montagem = montar();
      if (!montagem.ok) throw new Error(montagem.mensagem);
      if (cotacao) return api.atualizarCotacao(empresa.id, cotacao.id, { ...montagem.dados, versao: cotacao.versao });
      return api.criarCotacao(empresa.id, sol.id, { ...montagem.dados, fornecedorId });
    },
    onSuccess: (nova) => {
      atualizar(nova);
      aoFechar();
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const montagem = montar();
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    if (montagem.ok) salvar.mutate();
  }

  // Prévia dos totais com o mesmo cálculo exato da API.
  const previa = montar();
  const materiais = previa.ok
    ? somar(previa.dados.itens.map((i) => totalDoItem(i.quantidade, i.precoUnitarioCentavos)))
    : null;
  const totalFinal = previa.ok && materiais !== null ? totalFinalDaCotacao(materiais, previa.dados.freteCentavos, previa.dados.descontoCentavos) : null;
  const semPreco = sol.itens.filter((item) => (linhas[item.id]?.preco ?? '').trim() === '').length;

  return (
    <form className="cartao formulario" onSubmit={enviar} aria-labelledby="titulo-form-cotacao">
      <h2 id="titulo-form-cotacao">{cotacao ? `Editar cotação de ${cotacao.fornecedorNome}` : 'Registrar cotação'}</h2>

      {!cotacao && (
        <div className="campo">
          <label htmlFor="c-fornecedor">Fornecedor</label>
          <select id="c-fornecedor" required value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)}>
            <option value="">Selecione o fornecedor…</option>
            {disponiveis.map((f) => (
              <option key={f.id} value={f.id}>
                {f.nome}
              </option>
            ))}
          </select>
          {fornecedores.isSuccess && disponiveis.length === 0 && (
            <span className="ajuda">
              Não há fornecedor ativo sem cotação nesta solicitação.{' '}
              <Link to={`/e/${empresa.id}/fornecedores`}>Cadastrar fornecedor</Link>
            </span>
          )}
        </div>
      )}

      <div className="tabela-rolagem">
        <table className="orc-tabela">
          <thead>
            <tr>
              <th>Item</th>
              <th className="numero">Solicitado</th>
              <th className="numero">Quantidade ofertada</th>
              <th className="numero">Preço unitário (R$)</th>
              <th className="numero">Total</th>
            </tr>
          </thead>
          <tbody>
            {sol.itens.map((item) => {
              const linha = linhas[item.id] ?? { quantidade: '', preco: '' };
              const quantidade = quantidadeDigitada(linha.quantidade);
              const preco = reaisParaCentavos(linha.preco);
              return (
                <tr key={item.id}>
                  <td>{item.descricao}</td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidade)} {item.unidade}
                  </td>
                  <td>
                    <input
                      className="numero"
                      inputMode="decimal"
                      aria-label={`Quantidade ofertada de ${item.descricao}`}
                      value={linha.quantidade}
                      onChange={(e) => definirLinha(item.id, 'quantidade', e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      className="numero"
                      inputMode="decimal"
                      placeholder="sem preço"
                      aria-label={`Preço unitário de ${item.descricao}`}
                      value={linha.preco}
                      onChange={(e) => definirLinha(item.id, 'preco', e.target.value)}
                    />
                  </td>
                  <td className="numero">
                    {quantidade && preco ? formatarCentavos(totalDoItem(quantidade, preco)) : '—'}
                    {/* Comparação com inteiros escalados: 10 e 10,0000 são a mesma quantidade. */}
                    {quantidade && preco && quantidadeParaDecimilesimos(quantidade) !== quantidadeParaDecimilesimos(item.quantidade) && (
                      <span className="comp-aviso">quantidade diferente da solicitada</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {semPreco > 0 && (
        <p className="suave">
          {semPreco === 1 ? 'Há 1 item sem preço.' : `Há ${semPreco} itens sem preço.`} A cotação pode ser salva assim, mas só
          poderá ser selecionada quando trouxer todos os itens nas quantidades solicitadas.
        </p>
      )}
      <p className="suave">
        A quantidade ofertada não é ajustada automaticamente: se for maior ou menor que a solicitada, a cotação fica com
        pendência até ser corrigida.
      </p>

      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="c-prazo">Prazo de entrega em dias (opcional)</label>
          <input id="c-prazo" inputMode="numeric" value={prazo} onChange={(e) => setPrazo(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="c-condicoes">Condições de pagamento (opcional)</label>
          <input id="c-condicoes" maxLength={300} value={condicoes} onChange={(e) => setCondicoes(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="c-frete">Frete em R$ (opcional)</label>
          <input id="c-frete" inputMode="decimal" placeholder="0,00" value={frete} onChange={(e) => setFrete(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="c-desconto">Desconto em R$ (opcional)</label>
          <input id="c-desconto" inputMode="decimal" placeholder="0,00" value={desconto} onChange={(e) => setDesconto(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="c-obs">Observações (opcional)</label>
          <textarea id="c-obs" maxLength={2000} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </div>
      </div>

      <p className="orc-total">
        Total final da proposta{' '}
        <strong data-testid="previa-total-cotacao">{totalFinal !== null && totalFinal >= 0n ? formatarCentavos(totalFinal) : '—'}</strong>
      </p>

      {(erroLocal ?? salvar.error) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(salvar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando…' : 'Salvar cotação'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Fechar
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Comparativo e seleção
// ---------------------------------------------------------------------------

function Selecao({ sol, cotacao, aoFechar }: { sol: SolicitacaoDetalhe; cotacao: Cotacao; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar(sol);
  const [justificativa, setJustificativa] = useState('');
  const selecionar = useMutation({
    mutationFn: () => api.selecionarCotacao(empresa.id, cotacao.id, cotacao.versao, justificativa),
    onSuccess: (nova) => {
      atualizar(nova);
      aoFechar();
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    selecionar.mutate();
  }

  return (
    <form className="cartao formulario destaque-selecao" onSubmit={enviar} aria-labelledby="titulo-selecao">
      <h2 id="titulo-selecao">Selecionar a cotação de {cotacao.fornecedorNome}</h2>
      <p>
        Total final de <strong>{formatarCentavos(cotacao.totalFinalCentavos)}</strong>. Depois da seleção, a solicitação e
        todas as cotações ficam encerradas e não podem mais ser alteradas.
      </p>
      <div className="campo">
        <label htmlFor="sel-justificativa">Justificativa da escolha</label>
        <textarea
          id="sel-justificativa"
          required
          minLength={10}
          maxLength={1000}
          value={justificativa}
          onChange={(e) => setJustificativa(e.target.value)}
        />
        <span className="ajuda">Obrigatória, com pelo menos 10 caracteres. Fica registrada no histórico.</span>
      </div>
      {selecionar.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(selecionar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={selecionar.isPending}>
          {selecionar.isPending ? 'Selecionando…' : 'Confirmar seleção'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Voltar
        </button>
      </div>
    </form>
  );
}

interface PropsComparativo {
  sol: SolicitacaoDetalhe;
  podeAlterar: boolean;
  editar: (cotacao: Cotacao) => void;
  selecionar: (cotacao: Cotacao) => void;
}

function Comparativo({ sol, podeAlterar, editar, selecionar }: PropsComparativo) {
  const completas = sol.cotacoes.filter((c) => c.completa);
  const menorFinal = completas.length > 1 ? completas.reduce((a, b) => (BigInt(b.totalFinalCentavos) < BigInt(a.totalFinalCentavos) ? b : a)) : null;

  const linhaResumo = (rotulo: string, referencia: string, valor: (c: Cotacao) => string, forte = false) => (
    <tr className={forte ? 'comp-forte' : undefined}>
      <th scope="row">{rotulo}</th>
      <td className="numero">{referencia}</td>
      {sol.cotacoes.map((c) => (
        <td key={c.id} className="numero">
          {valor(c)}
        </td>
      ))}
    </tr>
  );

  return (
    <section className="cartao" aria-labelledby="titulo-comparativo" data-testid="comparativo">
      <h2 id="titulo-comparativo">Comparativo de cotações</h2>
      <div className="tabela-rolagem">
        <table className="comparativo">
          <thead>
            <tr>
              <th>Item</th>
              <th className="numero">Orçamento (revisão {sol.orcamento.revisao})</th>
              {sol.cotacoes.map((c) => (
                <th key={c.id} className="numero" data-testid={`coluna-${c.fornecedorNome}`}>
                  <span className="comp-fornecedor">{c.fornecedorNome}</span>
                  <EtiquetaCotacao status={c.status} />
                  {menorFinal?.id === c.id && sol.status === 'ABERTA' && <span className="etiqueta etiqueta-execucao">Menor total</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sol.itens.map((item) => (
              <tr key={item.id}>
                <th scope="row">
                  {item.descricao}
                  <span className="suave comp-detalhe">
                    {quantidadeParaTexto(item.quantidade)} {item.unidade}
                  </span>
                </th>
                <td className="numero">
                  {formatarCentavos(item.precoReferenciaCentavos)}
                  <span className="suave comp-detalhe">{formatarCentavos(item.totalReferenciaCentavos)}</span>
                </td>
                {sol.cotacoes.map((c) => {
                  const cotado = c.itens.find((i) => i.solicitacaoItemId === item.id);
                  const pendencia = c.pendencias.find((p) => p.solicitacaoItemId === item.id);
                  return (
                    <td key={c.id} className={`numero ${pendencia ? 'comp-pendente' : ''}`}>
                      {cotado ? (
                        <>
                          {formatarCentavos(cotado.precoUnitarioCentavos)}
                          <span className="suave comp-detalhe">{formatarCentavos(cotado.totalCentavos)}</span>
                          {pendencia && (
                            <span className="comp-aviso">
                              ofertado {quantidadeParaTexto(cotado.quantidade)} {item.unidade}: {ROTULO_PENDENCIA[pendencia.motivo]}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="comp-aviso">sem preço</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            {linhaResumo('Total dos materiais', formatarCentavos(sol.totalReferenciaCentavos), (c) => formatarCentavos(c.totalMateriaisCentavos))}
            {linhaResumo('Frete', '—', (c) => formatarCentavos(c.freteCentavos))}
            {linhaResumo('Desconto', '—', (c) => (c.descontoCentavos === '0' ? formatarCentavos('0') : `− ${formatarCentavos(c.descontoCentavos)}`))}
            {linhaResumo('Total final', '—', (c) => formatarCentavos(c.totalFinalCentavos), true)}
            {linhaResumo('Diferença para o orçamento', '—', (c) =>
              c.diferencaOrcamentoCentavos === null ? 'incompleta' : formatarDiferenca(c.diferencaOrcamentoCentavos),
            )}
            {linhaResumo('Prazo de entrega', '—', (c) =>
              c.prazoEntregaDias === null ? '—' : c.prazoEntregaDias === 1 ? '1 dia' : `${c.prazoEntregaDias} dias`,
            )}
            {linhaResumo('Pagamento', '—', (c) => c.condicoesPagamento ?? '—')}
            <tr>
              <th scope="row">Cobertura</th>
              <td />
              {sol.cotacoes.map((c) => (
                <td key={c.id} className="numero">
                  {c.completa ? (
                    'Completa'
                  ) : (
                    <span className="comp-aviso">
                      Incompleta: {c.pendencias.length} {c.pendencias.length === 1 ? 'item pendente' : 'itens pendentes'}
                    </span>
                  )}
                </td>
              ))}
            </tr>
            {podeAlterar && (
              <tr>
                <th scope="row">Ações</th>
                <td />
                {sol.cotacoes.map((c) => (
                  <td key={c.id} className="numero">
                    <div className="acoes comp-acoes">
                      <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => editar(c)} aria-label={`Editar cotação de ${c.fornecedorNome}`}>
                        Editar
                      </button>
                      <button
                        className="botao botao-pequeno"
                        type="button"
                        disabled={!c.completa}
                        title={c.completa ? undefined : 'A proposta precisa trazer todos os itens nas quantidades solicitadas.'}
                        onClick={() => selecionar(c)}
                        aria-label={`Selecionar cotação de ${c.fornecedorNome}`}
                      >
                        Selecionar
                      </button>
                    </div>
                  </td>
                ))}
              </tr>
            )}
          </tfoot>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

type Painel = { tipo: 'nenhum' } | { tipo: 'cotacao'; cotacao?: Cotacao } | { tipo: 'selecao'; cotacao: Cotacao } | { tipo: 'cancelar' };

function Cancelamento({ sol, aoFechar }: { sol: SolicitacaoDetalhe; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar(sol);
  const [motivo, setMotivo] = useState('');
  const cancelar = useMutation({
    mutationFn: () => api.cancelarSolicitacao(empresa.id, sol.id, sol.versao, motivo),
    onSuccess: (nova) => {
      atualizar(nova);
      aoFechar();
    },
  });
  return (
    <form
      className="cartao formulario"
      onSubmit={(evento) => {
        evento.preventDefault();
        cancelar.mutate();
      }}
      aria-labelledby="titulo-cancelar"
    >
      <h2 id="titulo-cancelar">Cancelar a solicitação</h2>
      <p className="suave">A solicitação e as cotações recebidas continuam no histórico, mas não poderão mais ser alteradas.</p>
      <div className="campo">
        <label htmlFor="cancelar-motivo">Motivo do cancelamento</label>
        <textarea id="cancelar-motivo" required minLength={5} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      </div>
      {cancelar.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(cancelar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={cancelar.isPending}>
          {cancelar.isPending ? 'Cancelando…' : 'Confirmar cancelamento'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Voltar
        </button>
      </div>
    </form>
  );
}

/** Liga a cotação selecionada ao pedido: mostra o pedido emitido ou oferece a emissão. */
function PedidoDaCotacao({ sol, cotacaoId }: { sol: SolicitacaoDetalhe; cotacaoId: string }) {
  const { empresa } = useEmpresa();
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const emitir = useMutation({
    mutationFn: () => api.emitirPedido(empresa.id, cotacaoId),
    onSuccess: (pedido) => {
      consultas.setQueryData(['pedido', empresa.id, pedido.id], pedido);
      void consultas.invalidateQueries({ queryKey: ['solicitacao', empresa.id] });
      void consultas.invalidateQueries({ queryKey: ['pedidos', empresa.id] });
      navegar(`/e/${empresa.id}/pedidos/${pedido.id}`);
    },
  });

  if (sol.pedido) {
    return (
      <p className="acoes" style={{ marginTop: 16 }} data-testid="pedido-da-solicitacao">
        <Link className="botao" to={`/e/${empresa.id}/pedidos/${sol.pedido.id}`}>
          Abrir pedido nº {sol.pedido.numero}
        </Link>
        {sol.pedido.cancelado && <span className="etiqueta">Pedido cancelado</span>}
      </p>
    );
  }
  if (sol.papel !== 'ADMIN') return <p className="suave" style={{ marginTop: 16 }}>Ainda não há pedido de compra para esta cotação.</p>;
  return (
    <div style={{ marginTop: 16 }}>
      <div className="acoes">
        <button className="botao" type="button" disabled={emitir.isPending} onClick={() => emitir.mutate()}>
          {emitir.isPending ? 'Emitindo…' : 'Emitir pedido de compra'}
        </button>
        <span className="suave">O pedido copia itens, preços, frete, desconto e condições desta proposta.</span>
      </div>
      {emitir.isError && (
        <p className="aviso-erro" role="alert" style={{ marginTop: 12 }}>
          {textoDoErro(emitir.error)}
        </p>
      )}
    </div>
  );
}

export function SolicitacaoPagina() {
  const { empresa } = useEmpresa();
  const { solicitacaoId = '' } = useParams();
  const [painel, setPainel] = useState<Painel>({ tipo: 'nenhum' });
  const consulta = useQuery({
    queryKey: ['solicitacao', empresa.id, solicitacaoId],
    queryFn: () => api.solicitacao(empresa.id, solicitacaoId),
    // Sempre recarrega ao abrir: a situação do orçamento de referência pode ter mudado.
    staleTime: 0,
  });
  const base = `/e/${empresa.id}`;

  if (consulta.isPending) return <p className="carregando">Carregando solicitação…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <section className="cartao vazio">
          <h1>Não foi possível abrir a solicitação</h1>
          <p className="suave">{mensagemDe(consulta.error)}</p>
          <Link className="botao" to={`${base}/compras`}>
            Voltar para compras
          </Link>
        </section>
      </div>
    );
  }

  const sol = consulta.data;
  const podeAlterar = sol.papel === 'ADMIN' && sol.status === 'ABERTA';
  const fechar = () => setPainel({ tipo: 'nenhum' });
  const selecionada = sol.cotacoes.find((c) => c.status === 'SELECIONADA');

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={`${base}/compras`}>← Compras</Link>
          </p>
          <h1>
            Solicitação nº {sol.numero} — {sol.titulo}
          </h1>
          <p className="acoes" style={{ marginTop: 8 }}>
            <EtiquetaSolicitacao status={sol.status} />
            <Link to={`${base}/obras/${sol.obraId}`}>{sol.obraNome}</Link>
          </p>
        </div>
        {podeAlterar && (
          <div className="acoes">
            <Link className="botao botao-secundario" to={`${base}/compras/${sol.id}/editar`}>
              Editar solicitação
            </Link>
            <button className="botao botao-secundario" type="button" onClick={() => setPainel({ tipo: 'cancelar' })}>
              Cancelar solicitação
            </button>
          </div>
        )}
      </div>

      {!sol.orcamento.vigente && (
        <p className="aviso-atencao" role="note" data-testid="aviso-revisao">
          Esta solicitação foi feita com base na <strong>revisão {sol.orcamento.revisao}</strong> do orçamento.{' '}
          {sol.orcamento.revisaoVigente
            ? `A revisão vigente agora é a ${sol.orcamento.revisaoVigente}; os itens e preços de referência abaixo continuam sendo os da revisão ${sol.orcamento.revisao}.`
            : 'Essa revisão não é mais a vigente.'}{' '}
          <Link to={`${base}/obras/${sol.obraId}/orcamento?rev=${sol.orcamento.id}`}>Ver a revisão de referência</Link>
        </p>
      )}

      {sol.status === 'CANCELADA' && (
        <p className="aviso-erro" role="note">
          Cancelada por {sol.canceladoPorNome} em {sol.canceladoEm ? formatarDataHora(sol.canceladoEm) : '—'}. Motivo: {sol.motivoCancelamento}
        </p>
      )}

      {selecionada && (
        <section className="cartao destaque-selecao" aria-labelledby="titulo-vencedora" data-testid="vencedora">
          <h2 id="titulo-vencedora">Cotação selecionada: {selecionada.fornecedorNome}</h2>
          <dl className="detalhes">
            <div>
              <dt>Total final</dt>
              <dd>{formatarCentavos(selecionada.totalFinalCentavos)}</dd>
            </div>
            <div>
              <dt>Selecionada por</dt>
              <dd>
                {selecionada.selecionadoPorNome}
                {selecionada.selecionadoEm ? `, ${formatarDataHora(selecionada.selecionadoEm)}` : ''}
              </dd>
            </div>
            <div>
              <dt>Versão da proposta</dt>
              <dd>{selecionada.versao}</dd>
            </div>
            <div className="largo">
              <dt>Justificativa</dt>
              <dd>{selecionada.justificativaSelecao}</dd>
            </div>
          </dl>
          <PedidoDaCotacao sol={sol} cotacaoId={selecionada.id} />
        </section>
      )}

      {painel.tipo === 'cancelar' && <Cancelamento sol={sol} aoFechar={fechar} />}

      <section className="cartao" aria-labelledby="titulo-dados-sol">
        <h2 id="titulo-dados-sol">Dados da solicitação</h2>
        <dl className="detalhes">
          <div>
            <dt>Responsável</dt>
            <dd>
              {sol.criadoPorNome}, {formatarDataHora(sol.criadoEm)}
            </dd>
          </div>
          <div>
            <dt>Necessário até</dt>
            <dd>{formatarData(sol.dataNecessidade)}</dd>
          </div>
          <div>
            <dt>Orçamento de referência</dt>
            <dd>
              Revisão {sol.orcamento.revisao} {sol.orcamento.vigente ? '(vigente)' : '(substituída)'}
            </dd>
          </div>
          <div>
            <dt>Valor orçado dos itens</dt>
            <dd>{formatarCentavos(sol.totalReferenciaCentavos)}</dd>
          </div>
          {sol.observacoes && (
            <div className="largo">
              <dt>Observações</dt>
              <dd>{sol.observacoes}</dd>
            </div>
          )}
        </dl>

        <h3 style={{ margin: '20px 0 8px' }}>Itens solicitados</h3>
        <div className="tabela-rolagem">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Etapa</th>
                <th className="numero">Quantidade</th>
                <th className="numero">Preço de referência</th>
                <th className="numero">Total de referência</th>
              </tr>
            </thead>
            <tbody>
              {sol.itens.map((item) => (
                <tr key={item.id}>
                  <td>{item.descricao}</td>
                  <td>{item.etapaNome}</td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidade)} {item.unidade}
                  </td>
                  <td className="numero">{formatarCentavos(item.precoReferenciaCentavos)}</td>
                  <td className="numero">{formatarCentavos(item.totalReferenciaCentavos)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {sol.cotacoes.length === 0 ? (
        <section className="cartao vazio">
          <h2>Nenhuma cotação registrada</h2>
          <p className="suave">Registre as propostas dos fornecedores para comparar preços, prazo e condições.</p>
        </section>
      ) : (
        <Comparativo
          sol={sol}
          podeAlterar={podeAlterar}
          editar={(cotacao) => setPainel({ tipo: 'cotacao', cotacao })}
          selecionar={(cotacao) => setPainel({ tipo: 'selecao', cotacao })}
        />
      )}

      {podeAlterar && painel.tipo === 'nenhum' && (
        <div className="acoes">
          <button className="botao" type="button" onClick={() => setPainel({ tipo: 'cotacao' })}>
            Registrar cotação
          </button>
        </div>
      )}
      {podeAlterar && painel.tipo === 'cotacao' && (
        <FormularioCotacao key={painel.cotacao ? `${painel.cotacao.id}:${painel.cotacao.versao}` : 'nova'} sol={sol} cotacao={painel.cotacao} aoFechar={fechar} />
      )}
      {podeAlterar && painel.tipo === 'selecao' && <Selecao key={painel.cotacao.id} sol={sol} cotacao={painel.cotacao} aoFechar={fechar} />}

      <section className="cartao" aria-labelledby="titulo-historico-sol">
        <h2 id="titulo-historico-sol">Histórico</h2>
        <ol className="historico">
          {sol.eventos.map((evento) => (
            <li key={evento.id}>
              <span className="suave">
                {formatarDataHora(evento.criadoEm)} — {evento.usuarioNome}
              </span>
              <span>{evento.descricao}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
