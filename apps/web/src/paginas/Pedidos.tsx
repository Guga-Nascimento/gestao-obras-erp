import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatarCentavos,
  quantidadeDigitada,
  quantidadeParaDecimilesimos,
  quantidadeParaTexto,
  ROTULO_STATUS_DOCUMENTO,
  ROTULO_STATUS_PEDIDO,
  STATUS_PEDIDO,
  type PedidoDetalhe,
  type Recebimento,
  type RecebimentoCriar,
  type StatusPedido,
} from '@gestao-obras/contracts';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarData, formatarDataHora } from '../formato';
import { FormularioDocumento } from './Financeiro';

const textoDoErro = (erro: unknown) => (erro instanceof ErroApi || !(erro instanceof Error) ? mensagemDe(erro) : erro.message);

export function EtiquetaPedido({ status }: { status: StatusPedido }) {
  const classe =
    status === 'RECEBIDO' ? 'etiqueta-vigente' : status === 'CANCELADO' ? '' : status === 'EMITIDO' ? 'etiqueta-rascunho' : 'etiqueta-execucao';
  return <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_PEDIDO[status]}</span>;
}

const hoje = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ---------------------------------------------------------------------------
// Listagem
// ---------------------------------------------------------------------------

export function PedidosLista() {
  const { empresa } = useEmpresa();
  const [parametros, setParametros] = useSearchParams();
  const obraId = parametros.get('obra') ?? '';
  const situacao = (STATUS_PEDIDO as readonly string[]).includes(parametros.get('situacao') ?? '') ? (parametros.get('situacao') as StatusPedido) : '';

  const obras = useQuery({ queryKey: ['obras', empresa.id], queryFn: () => api.obras(empresa.id) });
  const consulta = useQuery({
    queryKey: ['pedidos', empresa.id, obraId, situacao],
    queryFn: () => api.pedidos(empresa.id, { obraId: obraId || undefined, situacao: situacao || undefined }),
  });

  function filtrar(campo: 'obra' | 'situacao', valor: string) {
    const novos = new URLSearchParams(parametros);
    if (valor) novos.set(campo, valor);
    else novos.delete(campo);
    setParametros(novos);
  }

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>Pedidos de compra</h1>
          <p className="suave">Compromissos de compra e entregas recebidas de {empresa.nome}</p>
        </div>
      </div>

      <section className="cartao">
        <div className="grade-campos" style={{ marginBottom: 16 }}>
          <div className="campo">
            <label htmlFor="filtro-obra">Obra</label>
            <select id="filtro-obra" value={obraId} onChange={(e) => filtrar('obra', e.target.value)}>
              <option value="">Todas as obras</option>
              {obras.data?.obras.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.nome}
                </option>
              ))}
            </select>
          </div>
          <div className="campo">
            <label htmlFor="filtro-situacao">Situação</label>
            <select id="filtro-situacao" value={situacao} onChange={(e) => filtrar('situacao', e.target.value)}>
              <option value="">Todas as situações</option>
              {STATUS_PEDIDO.map((s) => (
                <option key={s} value={s}>
                  {ROTULO_STATUS_PEDIDO[s]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {consulta.isPending ? (
          <p className="carregando">Carregando pedidos…</p>
        ) : consulta.isError ? (
          <p className="aviso-erro" role="alert">
            {mensagemDe(consulta.error)}
          </p>
        ) : consulta.data.pedidos.length === 0 ? (
          <p className="suave">
            {obraId || situacao
              ? 'Nenhum pedido com esses filtros.'
              : 'Nenhum pedido emitido. O pedido nasce da cotação selecionada em uma solicitação de compra.'}
          </p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Fornecedor</th>
                  <th>Obra</th>
                  <th>Situação</th>
                  <th className="numero">Total final</th>
                  <th>Solicitação</th>
                  <th>Emitido em</th>
                </tr>
              </thead>
              <tbody>
                {consulta.data.pedidos.map((p) => (
                  <tr key={p.id} data-testid={`pedido-${p.numero}`}>
                    <td>
                      <Link to={`/e/${empresa.id}/pedidos/${p.id}`}>Pedido nº {p.numero}</Link>
                    </td>
                    <td>{p.fornecedorNome}</td>
                    <td>{p.obraNome}</td>
                    <td>
                      <EtiquetaPedido status={p.status} />
                    </td>
                    <td className="numero">{formatarCentavos(p.totalFinalCentavos)}</td>
                    <td>
                      <Link to={`/e/${empresa.id}/compras/${p.solicitacaoId}`}>nº {p.solicitacaoNumero}</Link>
                    </td>
                    <td>{formatarDataHora(p.emitidoEm)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detalhe: recebimento, estorno e cancelamento
// ---------------------------------------------------------------------------

function useAtualizarPedido(pedido: PedidoDetalhe) {
  const { empresa } = useEmpresa();
  const consultas = useQueryClient();
  return (novo: PedidoDetalhe) => {
    consultas.setQueryData(['pedido', empresa.id, pedido.id], novo);
    void consultas.invalidateQueries({ queryKey: ['pedidos', empresa.id] });
    void consultas.invalidateQueries({ queryKey: ['solicitacao', empresa.id] });
  };
}

function FormularioRecebimento({ pedido, aoFechar }: { pedido: PedidoDetalhe; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizarPedido(pedido);
  // Uma chave por abertura do formulário: repetir o envio (clique duplo, nova tentativa após
  // falha de rede) usa a mesma chave e não cria outro recebimento.
  const [chave] = useState(() => crypto.randomUUID());
  const [data, setData] = useState(hoje);
  const [documento, setDocumento] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [quantidades, setQuantidades] = useState<Record<string, string>>({});
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const pendentes = pedido.itens.filter((item) => quantidadeParaDecimilesimos(item.saldo) > 0n);

  type Montagem = { ok: true; dados: RecebimentoCriar } | { ok: false; mensagem: string };
  function montar(): Montagem {
    const itens: RecebimentoCriar['itens'] = [];
    for (const item of pendentes) {
      const digitado = (quantidades[item.id] ?? '').trim();
      if (digitado === '') continue;
      const quantidade = quantidadeDigitada(digitado);
      if (!quantidade) return { ok: false, mensagem: `Quantidade inválida em "${item.descricao}". Use um número maior que zero, com até quatro casas.` };
      if (quantidadeParaDecimilesimos(quantidade) > quantidadeParaDecimilesimos(item.saldo)) {
        return {
          ok: false,
          mensagem: `A quantidade de "${item.descricao}" passa do saldo pendente (${quantidadeParaTexto(item.saldo)} ${item.unidade}).`,
        };
      }
      itens.push({ pedidoItemId: item.id, quantidade });
    }
    if (itens.length === 0) return { ok: false, mensagem: 'Informe a quantidade recebida de pelo menos um item.' };
    if (!data) return { ok: false, mensagem: 'Informe a data do recebimento.' };
    return { ok: true, dados: { chaveIdempotencia: chave, dataRecebimento: data, documentoReferencia: documento, observacoes, itens } };
  }

  const registrar = useMutation({
    mutationFn: async () => {
      const montagem = montar();
      if (!montagem.ok) throw new Error(montagem.mensagem);
      return api.registrarRecebimento(empresa.id, pedido.id, montagem.dados);
    },
    onSuccess: (novo) => {
      atualizar(novo);
      aoFechar();
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const montagem = montar();
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    if (montagem.ok) registrar.mutate();
  }

  return (
    <form className="cartao formulario" onSubmit={enviar} aria-labelledby="titulo-form-recebimento">
      <h2 id="titulo-form-recebimento">Registrar recebimento</h2>
      <p className="suave">Informe só o que chegou nesta entrega. Itens em branco ficam de fora.</p>

      <div className="tabela-rolagem">
        <table className="orc-tabela">
          <thead>
            <tr>
              <th>Item</th>
              <th className="numero">Pedido</th>
              <th className="numero">Já recebido</th>
              <th className="numero">Saldo pendente</th>
              <th className="numero">Recebido agora</th>
            </tr>
          </thead>
          <tbody>
            {pendentes.map((item) => (
              <tr key={item.id}>
                <td>{item.descricao}</td>
                <td className="numero">
                  {quantidadeParaTexto(item.quantidade)} {item.unidade}
                </td>
                <td className="numero">{quantidadeParaTexto(item.quantidadeRecebida)}</td>
                <td className="numero">{quantidadeParaTexto(item.saldo)}</td>
                <td>
                  <input
                    className="numero"
                    inputMode="decimal"
                    placeholder="0"
                    aria-label={`Quantidade recebida de ${item.descricao}`}
                    value={quantidades[item.id] ?? ''}
                    onChange={(e) => setQuantidades((atual) => ({ ...atual, [item.id]: e.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="acoes">
        <button
          className="botao botao-secundario botao-pequeno"
          type="button"
          onClick={() => setQuantidades(Object.fromEntries(pendentes.map((item) => [item.id, quantidadeParaTexto(item.saldo)])))}
        >
          Preencher com todo o saldo
        </button>
      </div>

      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="r-data">Data do recebimento</label>
          <input id="r-data" type="date" required value={data} onChange={(e) => setData(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="r-documento">Documento de entrega (opcional)</label>
          <input id="r-documento" maxLength={80} placeholder="Ex.: NF 1234" value={documento} onChange={(e) => setDocumento(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="r-obs">Observações (opcional)</label>
          <textarea id="r-obs" maxLength={2000} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </div>
      </div>

      {(erroLocal ?? registrar.error) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(registrar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={registrar.isPending}>
          {registrar.isPending ? 'Registrando…' : 'Confirmar recebimento'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Fechar
        </button>
      </div>
    </form>
  );
}

interface PropsMotivo {
  titulo: string;
  explicacao: string;
  rotuloCampo: string;
  rotuloBotao: string;
  executar: (motivo: string) => Promise<PedidoDetalhe>;
  pedido: PedidoDetalhe;
  aoFechar: () => void;
}

/** Formulário de motivo, usado no estorno e no cancelamento. */
function FormularioMotivo({ titulo, explicacao, rotuloCampo, rotuloBotao, executar, pedido, aoFechar }: PropsMotivo) {
  const atualizar = useAtualizarPedido(pedido);
  const [motivo, setMotivo] = useState('');
  const acao = useMutation({
    mutationFn: () => executar(motivo),
    onSuccess: (novo) => {
      atualizar(novo);
      aoFechar();
    },
  });
  return (
    <form
      className="cartao formulario destaque-selecao"
      onSubmit={(evento) => {
        evento.preventDefault();
        acao.mutate();
      }}
      aria-labelledby="titulo-motivo"
    >
      <h2 id="titulo-motivo">{titulo}</h2>
      <p className="suave">{explicacao}</p>
      <div className="campo">
        <label htmlFor="campo-motivo">{rotuloCampo}</label>
        <textarea id="campo-motivo" required minLength={5} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      </div>
      {acao.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(acao.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={acao.isPending}>
          {acao.isPending ? 'Aguarde…' : rotuloBotao}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Voltar
        </button>
      </div>
    </form>
  );
}

type Painel = { tipo: 'nenhum' } | { tipo: 'receber' } | { tipo: 'cancelar' } | { tipo: 'cobrar' } | { tipo: 'estornar'; recebimento: Recebimento };

export function PedidoPagina() {
  const { empresa } = useEmpresa();
  const { pedidoId = '' } = useParams();
  const [painel, setPainel] = useState<Painel>({ tipo: 'nenhum' });
  const consultas = useQueryClient();
  const navegar = useNavigate();
  const consulta = useQuery({
    queryKey: ['pedido', empresa.id, pedidoId],
    queryFn: () => api.pedido(empresa.id, pedidoId),
    staleTime: 0,
  });
  const base = `/e/${empresa.id}`;

  if (consulta.isPending) return <p className="carregando">Carregando pedido…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <section className="cartao vazio">
          <h1>Não foi possível abrir o pedido</h1>
          <p className="suave">{mensagemDe(consulta.error)}</p>
          <Link className="botao" to={`${base}/pedidos`}>
            Voltar para pedidos
          </Link>
        </section>
      </div>
    );
  }

  const pedido = consulta.data;
  const admin = pedido.papel === 'ADMIN';
  const ativo = pedido.status !== 'CANCELADO';
  const temSaldo = pedido.itens.some((item) => quantidadeParaDecimilesimos(item.saldo) > 0n);
  const fechar = () => setPainel({ tipo: 'nenhum' });
  const temSaldoAFaturar = BigInt(pedido.financeiro.saldoAFaturarCentavos) > 0n;

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={`${base}/pedidos`}>← Pedidos</Link>
          </p>
          <h1>
            Pedido nº {pedido.numero} — {pedido.fornecedorNome}
          </h1>
          <p className="acoes" style={{ marginTop: 8 }}>
            <span data-testid="situacao-pedido">
              <EtiquetaPedido status={pedido.status} />
            </span>
            <Link to={`${base}/obras/${pedido.obraId}`}>{pedido.obraNome}</Link>
          </p>
        </div>
        {admin && ativo && painel.tipo === 'nenhum' && (
          <div className="acoes">
            {temSaldo && (
              <button className="botao" type="button" onClick={() => setPainel({ tipo: 'receber' })}>
                Registrar recebimento
              </button>
            )}
            {pedido.podeCancelar && (
              <button className="botao botao-secundario" type="button" onClick={() => setPainel({ tipo: 'cancelar' })}>
                Cancelar pedido
              </button>
            )}
          </div>
        )}
      </div>

      {pedido.status === 'CANCELADO' && (
        <p className="aviso-erro" role="note">
          Cancelado por {pedido.canceladoPorNome} em {pedido.canceladoEm ? formatarDataHora(pedido.canceladoEm) : '—'}. Motivo:{' '}
          {pedido.motivoCancelamento} A cotação escolhida não muda: uma compra substituta começa em nova solicitação.
        </p>
      )}

      {admin && ativo && painel.tipo === 'receber' && <FormularioRecebimento pedido={pedido} aoFechar={fechar} />}
      {admin && ativo && painel.tipo === 'cancelar' && (
        <FormularioMotivo
          pedido={pedido}
          titulo="Cancelar o pedido"
          explicacao="O pedido e o histórico permanecem. A cotação escolhida não é alterada: para comprar de outra forma, abra uma nova solicitação."
          rotuloCampo="Motivo do cancelamento"
          rotuloBotao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarPedido(empresa.id, pedido.id, pedido.versao, motivo)}
          aoFechar={fechar}
        />
      )}
      {admin && ativo && painel.tipo === 'estornar' && (
        <FormularioMotivo
          key={painel.recebimento.id}
          pedido={pedido}
          titulo={`Estornar o recebimento nº ${painel.recebimento.numero}`}
          explicacao="O estorno vale para o registro inteiro. O recebimento original continua no histórico, marcado como estornado, e as quantidades voltam ao saldo pendente."
          rotuloCampo="Motivo do estorno"
          rotuloBotao="Confirmar estorno"
          executar={(motivo) => api.estornarRecebimento(empresa.id, painel.recebimento.id, pedido.versao, motivo)}
          aoFechar={fechar}
        />
      )}

      <section className="cartao" aria-labelledby="titulo-itens-pedido" data-testid="acompanhamento">
        <h2 id="titulo-itens-pedido">Itens e acompanhamento</h2>
        <div className="tabela-rolagem">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th className="numero">Pedido</th>
                <th className="numero">Recebido</th>
                <th className="numero">Saldo pendente</th>
                <th className="numero">Preço unitário</th>
                <th className="numero">Total</th>
              </tr>
            </thead>
            <tbody>
              {pedido.itens.map((item) => (
                <tr key={item.id}>
                  <td>{item.descricao}</td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidade)} {item.unidade}
                  </td>
                  <td className="numero">{quantidadeParaTexto(item.quantidadeRecebida)}</td>
                  <td className={`numero ${quantidadeParaDecimilesimos(item.saldo) > 0n ? 'forte' : ''}`}>{quantidadeParaTexto(item.saldo)}</td>
                  <td className="numero">{formatarCentavos(item.precoUnitarioCentavos)}</td>
                  <td className="numero">{formatarCentavos(item.totalCentavos)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={5} className="numero suave">
                  Total dos materiais
                </td>
                <td className="numero">{formatarCentavos(pedido.totalMateriaisCentavos)}</td>
              </tr>
              <tr>
                <td colSpan={5} className="numero suave">
                  Frete
                </td>
                <td className="numero">{formatarCentavos(pedido.freteCentavos)}</td>
              </tr>
              <tr>
                <td colSpan={5} className="numero suave">
                  Desconto
                </td>
                <td className="numero">{pedido.descontoCentavos === '0' ? formatarCentavos('0') : `− ${formatarCentavos(pedido.descontoCentavos)}`}</td>
              </tr>
              <tr className="comp-forte">
                <td colSpan={5} className="numero">
                  Total final do pedido
                </td>
                <td className="numero">{formatarCentavos(pedido.totalFinalCentavos)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="suave" style={{ marginTop: 12 }}>
          Os valores e as condições são os da proposta escolhida e não mudam depois da emissão. A situação do pedido é
          calculada a partir dos recebimentos registrados.
        </p>
      </section>

      <section className="cartao" aria-labelledby="titulo-financeiro-pedido" data-testid="financeiro-pedido">
        <h2 id="titulo-financeiro-pedido">Financeiro do pedido</h2>
        <dl className="detalhes">
          <div>
            <dt>Total contratado</dt>
            <dd data-testid="total-contratado">{formatarCentavos(pedido.financeiro.totalContratadoCentavos)}</dd>
          </div>
          <div>
            <dt>Documentado</dt>
            <dd data-testid="documentado">{formatarCentavos(pedido.financeiro.documentadoCentavos)}</dd>
          </div>
          <div>
            <dt>Saldo a faturar</dt>
            <dd data-testid="saldo-a-faturar">{formatarCentavos(pedido.financeiro.saldoAFaturarCentavos)}</dd>
          </div>
        </dl>
        <p className="suave" style={{ margin: '12px 0' }}>
          O pedido é o compromisso de compra. A cobrança só existe quando um documento a pagar é gerado aqui: registrar um
          recebimento físico não cria cobrança.
        </p>
        {pedido.financeiro.documentos.length > 0 && (
          <ul className="lista-empresas" style={{ marginBottom: 12 }}>
            {pedido.financeiro.documentos.map((d) => (
              <li key={d.id}>
                <Link to={`${base}/financeiro/documentos/${d.id}`}>
                  <span>
                    Documento nº {d.numero} — {formatarCentavos(d.valorPrincipalCentavos)}
                  </span>
                  <span className="etiqueta">{ROTULO_STATUS_DOCUMENTO[d.status]}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {admin && ativo && temSaldoAFaturar && painel.tipo === 'nenhum' && (
          <button className="botao" type="button" onClick={() => setPainel({ tipo: 'cobrar' })}>
            Gerar documento a pagar
          </button>
        )}
      </section>

      {admin && ativo && painel.tipo === 'cobrar' && (
        <FormularioDocumento
          pedido={pedido}
          aoFechar={fechar}
          aoConcluir={(doc) => {
            consultas.setQueryData(['documento', empresa.id, doc.id], doc);
            for (const chave of ['pedido', 'pedidos', 'documentos', 'painel-financeiro']) {
              void consultas.invalidateQueries({ queryKey: [chave, empresa.id] });
            }
            navegar(`${base}/financeiro/documentos/${doc.id}`);
          }}
        />
      )}

      <section className="cartao" aria-labelledby="titulo-origem">
        <h2 id="titulo-origem">Origem e condições</h2>
        <dl className="detalhes">
          <div>
            <dt>Solicitação</dt>
            <dd>
              <Link to={`${base}/compras/${pedido.solicitacaoId}`}>Solicitação nº {pedido.solicitacaoNumero}</Link>
            </dd>
          </div>
          <div>
            <dt>Orçamento de referência</dt>
            <dd>
              <Link to={`${base}/obras/${pedido.obraId}/orcamento?rev=${pedido.orcamento.id}`}>Revisão {pedido.orcamento.revisao}</Link>
            </dd>
          </div>
          <div>
            <dt>Emitido por</dt>
            <dd>
              {pedido.emitidoPorNome}, {formatarDataHora(pedido.emitidoEm)}
            </dd>
          </div>
          <div>
            <dt>Prazo de entrega</dt>
            <dd>{pedido.prazoEntregaDias === null ? '—' : pedido.prazoEntregaDias === 1 ? '1 dia' : `${pedido.prazoEntregaDias} dias`}</dd>
          </div>
          <div>
            <dt>Condições de pagamento</dt>
            <dd>{pedido.condicoesPagamento ?? '—'}</dd>
          </div>
          {pedido.observacoesCotacao && (
            <div className="largo">
              <dt>Observações da proposta</dt>
              <dd>{pedido.observacoesCotacao}</dd>
            </div>
          )}
        </dl>
      </section>

      <section className="cartao" aria-labelledby="titulo-recebimentos" data-testid="recebimentos">
        <h2 id="titulo-recebimentos">Recebimentos</h2>
        {pedido.recebimentos.length === 0 ? (
          <p className="suave">Nenhuma entrega registrada.</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Data</th>
                  <th>Itens recebidos</th>
                  <th>Documento</th>
                  <th>Responsável</th>
                  <th>Situação</th>
                  {admin && ativo && <th />}
                </tr>
              </thead>
              <tbody>
                {pedido.recebimentos.map((r) => (
                  <tr key={r.id} data-testid={`recebimento-${r.numero}`} className={r.estornado ? 'linha-estornada' : undefined}>
                    <td>
                      <strong>{r.numero}</strong>
                    </td>
                    <td>{formatarData(r.dataRecebimento)}</td>
                    <td>
                      {r.itens.map((item) => (
                        <div key={item.pedidoItemId}>
                          {quantidadeParaTexto(item.quantidade)} {item.unidade} de {item.descricao}
                        </div>
                      ))}
                      {r.observacoes && <div className="suave">{r.observacoes}</div>}
                    </td>
                    <td>{r.documentoReferencia ?? '—'}</td>
                    <td>
                      {r.registradoPorNome}
                      <div className="suave">{formatarDataHora(r.registradoEm)}</div>
                    </td>
                    <td>
                      {r.estornado ? (
                        <>
                          <span className="etiqueta">Estornado</span>
                          <div className="suave">
                            {r.estornadoPorNome}, {r.estornadoEm ? formatarDataHora(r.estornadoEm) : ''}
                          </div>
                          <div className="suave">Motivo: {r.motivoEstorno}</div>
                        </>
                      ) : (
                        <span className="etiqueta etiqueta-rascunho">Válido</span>
                      )}
                    </td>
                    {admin && ativo && (
                      <td>
                        {!r.estornado && (
                          <button
                            className="botao botao-secundario botao-pequeno"
                            type="button"
                            onClick={() => setPainel({ tipo: 'estornar', recebimento: r })}
                            aria-label={`Estornar recebimento nº ${r.numero}`}
                          >
                            Estornar
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="cartao" aria-labelledby="titulo-historico-pedido">
        <h2 id="titulo-historico-pedido">Histórico</h2>
        <ol className="historico">
          {pedido.eventos.map((evento) => (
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
