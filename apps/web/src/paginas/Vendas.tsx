import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  centavosParaTexto,
  dividirEmParcelas,
  formatarCentavos,
  formatarDiferenca,
  reaisParaCentavos,
  ROTULO_SITUACAO_UNIDADE,
  ROTULO_STATUS_DOCUMENTO,
  ROTULO_STATUS_PARCELA,
  ROTULO_STATUS_RESERVA,
  ROTULO_STATUS_VENDA,
  ROTULO_TIPO_PARCELA_VENDA,
  ROTULO_TIPO_UNIDADE,
  TIPOS_UNIDADE,
  type Reserva,
  type SituacaoUnidade,
  type StatusParcela,
  type StatusReserva,
  type StatusVenda,
  type TipoParcelaVenda,
  type TipoUnidade,
  type UnidadeDetalhe,
  type UnidadeEvento,
  type VendaDetalhe,
  type VendaResumo,
} from '@gestao-obras/contracts';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarData, formatarDataHora } from '../formato';

const textoDoErro = (erro: unknown) => (erro instanceof ErroApi || !(erro instanceof Error) ? mensagemDe(erro) : erro.message);

const hoje = () => {
  const agora = new Date();
  const dois = (n: number) => String(n).padStart(2, '0');
  return `${agora.getFullYear()}-${dois(agora.getMonth() + 1)}-${dois(agora.getDate())}`;
};

/** Soma meses a uma data "AAAA-MM-DD", mantendo o dia quando ele existe no mês de destino. */
function somarMeses(data: string, meses: number): string {
  const [ano = 0, mes = 1, dia = 1] = data.split('-').map(Number);
  const alvo = new Date(Date.UTC(ano, mes - 1 + meses, 1));
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  const dois = (n: number) => String(n).padStart(2, '0');
  return `${alvo.getUTCFullYear()}-${dois(alvo.getUTCMonth() + 1)}-${dois(Math.min(dia, ultimoDia))}`;
}

/** Valor para um campo datetime-local, no horário do navegador. */
function paraCampoDataHora(data: Date): string {
  const dois = (n: number) => String(n).padStart(2, '0');
  return `${data.getFullYear()}-${dois(data.getMonth() + 1)}-${dois(data.getDate())}T${dois(data.getHours())}:${dois(data.getMinutes())}`;
}

const CLASSE_SITUACAO: Record<SituacaoUnidade, string> = { DISPONIVEL: 'etiqueta-vigente', RESERVADA: 'etiqueta-rascunho', VENDIDA: 'etiqueta-execucao', INATIVA: '' };
const EtiquetaSituacao = ({ situacao }: { situacao: SituacaoUnidade }) => <span className={`etiqueta ${CLASSE_SITUACAO[situacao]}`}>{ROTULO_SITUACAO_UNIDADE[situacao]}</span>;

const CLASSE_VENDA: Record<StatusVenda, string> = { RASCUNHO: 'etiqueta-rascunho', CONFIRMADA: 'etiqueta-vigente', CANCELADA: '' };
const EtiquetaVenda = ({ status }: { status: StatusVenda }) => <span className={`etiqueta ${CLASSE_VENDA[status]}`}>{ROTULO_STATUS_VENDA[status]}</span>;

const CLASSE_RESERVA: Record<StatusReserva, string> = { VALIDA: 'etiqueta-vigente', EXPIRADA: '', CANCELADA: '', CONVERTIDA: 'etiqueta-execucao' };
const EtiquetaReserva = ({ status }: { status: StatusReserva }) => <span className={`etiqueta ${CLASSE_RESERVA[status]}`}>{ROTULO_STATUS_RESERVA[status]}</span>;

const EtiquetaParcela = ({ status }: { status: StatusParcela }) => (
  <span className={`etiqueta ${status === 'VENCIDA' ? 'etiqueta-atraso' : status === 'QUITADA' ? 'etiqueta-vigente' : ''}`}>{ROTULO_STATUS_PARCELA[status]}</span>
);

const descricaoDaUnidade = (u: { tipo: TipoUnidade; bloco: string | null; areaM2: string | null }) =>
  [ROTULO_TIPO_UNIDADE[u.tipo], u.bloco, u.areaM2 ? `${u.areaM2.replace('.', ',')} m²` : null].filter(Boolean).join(' · ');

function Moldura({ titulo, subtitulo, voltar, acao, children }: { titulo: string; subtitulo?: ReactNode; voltar: { para: string; rotulo: string }; acao?: ReactNode; children: ReactNode }) {
  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={voltar.para}>← {voltar.rotulo}</Link>
          </p>
          <h1>{titulo}</h1>
          {subtitulo && (
            <p className="acoes" style={{ marginTop: 8 }}>
              {subtitulo}
            </p>
          )}
        </div>
        {acao && <div className="acoes">{acao}</div>}
      </div>
      {children}
    </div>
  );
}

function Historico({ eventos }: { eventos: UnidadeEvento[] }) {
  return (
    <section className="cartao" aria-labelledby="titulo-historico-vendas">
      <h2 id="titulo-historico-vendas">Histórico</h2>
      <ol className="historico" data-testid="historico">
        {eventos.map((evento) => (
          <li key={evento.id}>
            <span className="suave">
              {formatarDataHora(evento.criadoEm)} — {evento.usuarioNome}
            </span>
            <span>{evento.descricao}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Motivo<T>(props: { titulo: string; explicacao: string; botao: string; executar: (motivo: string) => Promise<T>; aoConcluir: (resultado: T) => void; aoFechar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const acao = useMutation({ mutationFn: () => props.executar(motivo), onSuccess: props.aoConcluir });
  return (
    <form
      className="cartao formulario destaque-selecao"
      onSubmit={(evento) => {
        evento.preventDefault();
        acao.mutate();
      }}
      aria-labelledby="titulo-motivo-venda"
    >
      <h2 id="titulo-motivo-venda">{props.titulo}</h2>
      <p className="suave">{props.explicacao}</p>
      <div className="campo">
        <label htmlFor="motivo-venda">Motivo do cancelamento</label>
        <textarea id="motivo-venda" required minLength={5} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      </div>
      {acao.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(acao.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={acao.isPending}>
          {acao.isPending ? 'Aguarde…' : props.botao}
        </button>
        <button className="botao botao-secundario" type="button" onClick={props.aoFechar}>
          Voltar
        </button>
      </div>
    </form>
  );
}

function TabelaVendas({ vendas, comUnidade }: { vendas: VendaResumo[]; comUnidade: boolean }) {
  const { empresa } = useEmpresa();
  if (vendas.length === 0) return <p className="suave">Nenhuma venda registrada.</p>;
  return (
    <div className="tabela-rolagem">
      <table>
        <thead>
          <tr>
            <th>Venda</th>
            {comUnidade && <th>Unidade</th>}
            <th>Comprador</th>
            <th>Situação</th>
            <th className="numero">Valor negociado</th>
            <th className="numero">Recebido</th>
            <th className="numero">Saldo a receber</th>
          </tr>
        </thead>
        <tbody>
          {vendas.map((v) => (
            <tr key={v.id} data-testid={`venda-${v.numero}`} className={v.status === 'CANCELADA' ? 'linha-cancelada' : undefined}>
              <td>
                <Link to={`/e/${empresa.id}/vendas/${v.id}`}>Venda nº {v.numero}</Link>
              </td>
              {comUnidade && <td>{v.unidadeIdentificacao}</td>}
              <td>{v.clienteNome}</td>
              <td>
                <EtiquetaVenda status={v.status} />
              </td>
              <td className="numero">{formatarCentavos(v.valorNegociadoCentavos)}</td>
              <td className="numero">{v.status === 'CONFIRMADA' ? formatarCentavos(v.recebidoCentavos) : '—'}</td>
              <td className="numero">{v.status === 'CONFIRMADA' ? formatarCentavos(v.saldoAReceberCentavos) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unidades do empreendimento
// ---------------------------------------------------------------------------

function FormularioUnidade({ obraId, unidade, aoConcluir, aoFechar }: { obraId: string; unidade?: UnidadeDetalhe; aoConcluir: (u: UnidadeDetalhe) => void; aoFechar?: () => void }) {
  const { empresa } = useEmpresa();
  const [identificacao, setIdentificacao] = useState(unidade?.identificacao ?? '');
  const [tipo, setTipo] = useState<TipoUnidade>(unidade?.tipo ?? 'APARTAMENTO');
  const [bloco, setBloco] = useState(unidade?.bloco ?? '');
  const [area, setArea] = useState(unidade?.areaM2?.replace('.', ',') ?? '');
  const [preco, setPreco] = useState(unidade ? centavosParaTexto(unidade.precoTabelaCentavos) : '');
  const [ativo, setAtivo] = useState(unidade?.ativo ?? true);
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  const salvar = useMutation({
    mutationFn: () => {
      const centavos = reaisParaCentavos(preco);
      if (!centavos || centavos === '0') throw new Error('Preço de tabela inválido. Exemplo: 300.000,00.');
      const dados = { identificacao, tipo, bloco, areaM2: area.trim().replace(',', '.'), precoTabelaCentavos: centavos };
      return unidade ? api.atualizarUnidade(empresa.id, unidade.id, { ...dados, ativo, versao: unidade.versao }) : api.criarUnidade(empresa.id, obraId, dados);
    },
    onSuccess: (resultado) => {
      if (!unidade) {
        setIdentificacao('');
        setArea('');
      }
      aoConcluir(resultado);
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const centavos = reaisParaCentavos(preco);
    setErroLocal(!centavos || centavos === '0' ? 'Preço de tabela inválido. Exemplo: 300.000,00.' : null);
    if (centavos && centavos !== '0') salvar.mutate();
  }

  return (
    <form className="cartao formulario" onSubmit={enviar} aria-labelledby="titulo-form-unidade">
      <h2 id="titulo-form-unidade">{unidade ? 'Editar unidade' : 'Nova unidade'}</h2>
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="un-identificacao">Identificação</label>
          <input id="un-identificacao" required maxLength={40} placeholder="Ex.: Apto 101" value={identificacao} onChange={(e) => setIdentificacao(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="un-tipo">Tipo</label>
          <select id="un-tipo" value={tipo} onChange={(e) => setTipo(e.target.value as TipoUnidade)}>
            {TIPOS_UNIDADE.map((t) => (
              <option key={t} value={t}>
                {ROTULO_TIPO_UNIDADE[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="un-bloco">Bloco ou quadra (opcional)</label>
          <input id="un-bloco" maxLength={40} value={bloco} onChange={(e) => setBloco(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="un-area">Área em m² (opcional)</label>
          <input id="un-area" inputMode="decimal" value={area} onChange={(e) => setArea(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="un-preco">Preço de tabela (R$)</label>
          <input id="un-preco" inputMode="decimal" required placeholder="0,00" value={preco} onChange={(e) => setPreco(e.target.value)} />
        </div>
        {unidade && (
          <div className="campo">
            <label htmlFor="un-ativo">Situação do cadastro</label>
            <select id="un-ativo" value={ativo ? 'sim' : 'nao'} onChange={(e) => setAtivo(e.target.value === 'sim')}>
              <option value="sim">Ativa (em comercialização)</option>
              <option value="nao">Inativa</option>
            </select>
          </div>
        )}
      </div>
      {(erroLocal ?? salvar.error) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(salvar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando…' : unidade ? 'Salvar unidade' : 'Cadastrar unidade'}
        </button>
        {aoFechar && (
          <button className="botao botao-secundario" type="button" onClick={aoFechar}>
            Fechar
          </button>
        )}
      </div>
    </form>
  );
}

export function UnidadesPagina() {
  const { empresa } = useEmpresa();
  const { obraId = '' } = useParams();
  const consultas = useQueryClient();
  const chave = ['unidades', empresa.id, obraId];
  const consulta = useQuery({ queryKey: chave, queryFn: () => api.unidadesDaObra(empresa.id, obraId), staleTime: 0 });
  const voltar = { para: `/e/${empresa.id}/obras/${obraId}`, rotulo: consulta.data?.obra.nome ?? 'Obra' };

  if (consulta.isPending) return <p className="carregando">Carregando unidades…</p>;
  if (consulta.isError) {
    return (
      <Moldura titulo="Não foi possível abrir as unidades" voltar={voltar}>
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </Moldura>
    );
  }

  const { obra, papel, acompanhamento: a, unidades, vendas } = consulta.data;
  const admin = papel === 'ADMIN';
  if (obra.tipo !== 'EMPREENDIMENTO') {
    return (
      <Moldura titulo="Unidades e vendas" voltar={voltar}>
        <section className="cartao vazio">
          <h2>Esta obra é executada para um cliente</h2>
          <p className="suave">Unidades, reservas e vendas existem só em empreendimentos próprios.</p>
        </section>
      </Moldura>
    );
  }

  return (
    <Moldura titulo="Unidades e vendas" voltar={voltar}>
      <section className="indicadores" aria-label="Disponibilidade das unidades" data-testid="disponibilidade">
        <div className="indicador indicador-destaque">
          <span className="indicador-valor" data-testid="qtd-disponiveis">
            {a.disponiveis}
          </span>
          <span className="indicador-rotulo">Disponíveis</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor" data-testid="qtd-reservadas">
            {a.reservadas}
          </span>
          <span className="indicador-rotulo">Reservadas</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor" data-testid="qtd-vendidas">
            {a.vendidas}
          </span>
          <span className="indicador-rotulo">Vendidas</span>
        </div>
        {a.inativas > 0 && (
          <div className="indicador">
            <span className="indicador-valor">{a.inativas}</span>
            <span className="indicador-rotulo">Inativas</span>
          </div>
        )}
      </section>

      <section className="indicadores" aria-label="Valores do empreendimento" data-testid="valores-vendas">
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="valor-tabela">
            {formatarCentavos(a.tabelaCentavos)}
          </span>
          <span className="indicador-rotulo">Preço de tabela (unidades ativas)</span>
          <span className="suave">Ainda não vendido: {formatarCentavos(a.tabelaAVenderCentavos)}</span>
        </div>
        <div className="indicador indicador-destaque">
          <span className="indicador-valor menor" data-testid="valor-vendas">
            {formatarCentavos(a.vendasConfirmadasCentavos)}
          </span>
          <span className="indicador-rotulo">Vendas confirmadas</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="valor-documentado">
            {formatarCentavos(a.documentadoCentavos)}
          </span>
          <span className="indicador-rotulo">Documentado</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="valor-recebido">
            {formatarCentavos(a.recebidoCentavos)}
          </span>
          <span className="indicador-rotulo">Recebido</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="saldo-a-receber">
            {formatarCentavos(a.saldoAReceberCentavos)}
          </span>
          <span className="indicador-rotulo">Saldo a receber</span>
          <span className="suave" data-testid="parcelas-abertas">
            {a.parcelasAbertas.quantidade} em aberto: {formatarCentavos(a.parcelasAbertas.valorCentavos)}
          </span>
          <span className={a.parcelasVencidas.quantidade > 0 ? 'comp-aviso' : 'suave'} data-testid="parcelas-vencidas">
            {a.parcelasVencidas.quantidade} vencidas: {formatarCentavos(a.parcelasVencidas.valorCentavos)}
          </span>
        </div>
      </section>
      <p className="suave">
        Preço de tabela, venda confirmada, documento e recebimento são estágios da mesma receita, não receitas diferentes: aparecem
        lado a lado e não são somados. Rascunhos e vendas canceladas ficam fora dos totais.
      </p>

      <section className="cartao" aria-labelledby="titulo-unidades" data-testid="unidades">
        <h2 id="titulo-unidades">Unidades</h2>
        {unidades.length === 0 ? (
          <p className="suave">Nenhuma unidade cadastrada neste empreendimento.</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Unidade</th>
                  <th>Descrição</th>
                  <th>Disponibilidade</th>
                  <th>Reserva ou venda</th>
                  <th className="numero">Preço de tabela</th>
                </tr>
              </thead>
              <tbody>
                {unidades.map((u) => (
                  <tr key={u.id} data-testid={`unidade-${u.identificacao}`} className={u.ativo ? undefined : 'linha-cancelada'}>
                    <td>
                      <Link to={`/e/${empresa.id}/unidades/${u.id}`}>{u.identificacao}</Link>
                    </td>
                    <td>{descricaoDaUnidade(u)}</td>
                    <td>
                      <EtiquetaSituacao situacao={u.situacao} />
                    </td>
                    <td>
                      {u.venda ? (
                        <>
                          <Link to={`/e/${empresa.id}/vendas/${u.venda.id}`}>Venda nº {u.venda.numero}</Link>
                          <div className="suave">
                            {u.venda.clienteNome}, {formatarCentavos(u.venda.valorNegociadoCentavos)}
                          </div>
                        </>
                      ) : u.reserva ? (
                        <>
                          {u.reserva.clienteNome}
                          <div className="suave">até {formatarDataHora(u.reserva.validaAte)}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="numero">{formatarCentavos(u.precoTabelaCentavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {admin && <FormularioUnidade obraId={obraId} aoConcluir={() => void consultas.invalidateQueries({ queryKey: chave })} />}

      <section className="cartao" aria-labelledby="titulo-vendas-obra" data-testid="vendas">
        <h2 id="titulo-vendas-obra">Vendas</h2>
        <TabelaVendas vendas={vendas} comUnidade />
      </section>
    </Moldura>
  );
}

// ---------------------------------------------------------------------------
// Unidade: reservas e vendas
// ---------------------------------------------------------------------------

function FormularioReserva({ unidade, aoConcluir }: { unidade: UnidadeDetalhe; aoConcluir: (u: UnidadeDetalhe) => void }) {
  const { empresa } = useEmpresa();
  const clientes = useQuery({ queryKey: ['parceiros', empresa.id, 'CLIENTE'], queryFn: () => api.parceiros(empresa.id, 'CLIENTE') });
  const [clienteId, setClienteId] = useState('');
  const [validade, setValidade] = useState(() => paraCampoDataHora(new Date(Date.now() + 7 * 86_400_000)));
  const [observacoes, setObservacoes] = useState('');
  const reservar = useMutation({
    mutationFn: () => {
      const ate = new Date(validade);
      if (Number.isNaN(ate.getTime())) throw new Error('Informe a validade da reserva.');
      return api.criarReserva(empresa.id, unidade.id, { clienteId, validaAte: ate.toISOString(), observacoes });
    },
    onSuccess: aoConcluir,
  });
  return (
    <form
      className="formulario"
      onSubmit={(evento) => {
        evento.preventDefault();
        reservar.mutate();
      }}
      aria-label="Reservar unidade"
    >
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="rs-cliente">Interessado</label>
          <select id="rs-cliente" required value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
            <option value="">Selecione o cliente…</option>
            {clientes.data?.parceiros
              .filter((p) => p.ativo)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nome}
                </option>
              ))}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="rs-validade">Válida até</label>
          <input id="rs-validade" type="datetime-local" required value={validade} onChange={(e) => setValidade(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="rs-obs">Observações (opcional)</label>
          <input id="rs-obs" maxLength={500} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </div>
      </div>
      {reservar.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(reservar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={reservar.isPending}>
          {reservar.isPending ? 'Reservando…' : 'Reservar unidade'}
        </button>
      </div>
      <p className="suave">A reserva segura a unidade até a validade e não gera cobrança. Vencida a validade, a unidade volta a ficar disponível sozinha.</p>
    </form>
  );
}

interface LinhaParcela {
  chave: string;
  tipo: TipoParcelaVenda;
  vencimento: string;
  valor: string;
}

/** Editor do rascunho de venda: comprador, valor negociado, entrada e parcelas. */
function FormularioVenda({ unidade, venda, aoConcluir }: { unidade: { id: string; precoTabelaCentavos: string }; venda?: VendaDetalhe; aoConcluir: (v: VendaDetalhe) => void }) {
  const { empresa } = useEmpresa();
  const clientes = useQuery({ queryKey: ['parceiros', empresa.id, 'CLIENTE'], queryFn: () => api.parceiros(empresa.id, 'CLIENTE') });
  const [clienteId, setClienteId] = useState(venda?.clienteId ?? '');
  const [valor, setValor] = useState(centavosParaTexto(venda?.valorNegociadoCentavos ?? unidade.precoTabelaCentavos));
  const [observacoes, setObservacoes] = useState(venda?.observacoes ?? '');
  const [parcelas, setParcelas] = useState<LinhaParcela[]>(() =>
    (venda?.parcelas ?? []).map((p) => ({ chave: crypto.randomUUID(), tipo: p.tipo, vencimento: p.vencimento, valor: centavosParaTexto(p.valorCentavos) })),
  );
  const [entrada, setEntrada] = useState('');
  const [vencimentoEntrada, setVencimentoEntrada] = useState(hoje);
  const [quantidade, setQuantidade] = useState('12');
  const [primeiroVencimento, setPrimeiroVencimento] = useState(() => somarMeses(hoje(), 1));
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  const negociado = reaisParaCentavos(valor);
  const somaParcelas = parcelas.reduce<bigint | null>((soma, p) => {
    const centavos = reaisParaCentavos(p.valor);
    return soma === null || centavos === null ? null : soma + BigInt(centavos);
  }, 0n);
  const diferenca = negociado && somaParcelas !== null ? somaParcelas - BigInt(negociado) : null;

  function gerarParcelas() {
    const n = Number(quantidade);
    const centavosEntrada = entrada.trim() === '' ? '0' : reaisParaCentavos(entrada);
    if (!negociado || negociado === '0') return setErroLocal('Informe o valor negociado antes de gerar as parcelas.');
    if (centavosEntrada === null) return setErroLocal('Entrada inválida. Exemplo: 50.000,00.');
    if (BigInt(centavosEntrada) > BigInt(negociado)) return setErroLocal('A entrada não pode ser maior que o valor negociado.');
    const restante = BigInt(negociado) - BigInt(centavosEntrada);
    if (restante > 0n && (!Number.isInteger(n) || n < 1 || n > 119)) return setErroLocal('Informe de 1 a 119 parcelas.');
    if (!vencimentoEntrada || !primeiroVencimento) return setErroLocal('Informe os vencimentos.');
    setErroLocal(null);
    // Divisão exata em centavos: o resto vai para a última parcela.
    const linhas: LinhaParcela[] = [];
    if (BigInt(centavosEntrada) > 0n) linhas.push({ chave: crypto.randomUUID(), tipo: 'ENTRADA', vencimento: vencimentoEntrada, valor: centavosParaTexto(centavosEntrada) });
    if (restante > 0n) {
      for (const [i, centavos] of dividirEmParcelas(restante, n).entries()) {
        linhas.push({ chave: crypto.randomUUID(), tipo: 'PARCELA', vencimento: somarMeses(primeiroVencimento, i), valor: centavosParaTexto(centavos) });
      }
    }
    setParcelas(linhas);
  }

  function montar() {
    if (!clienteId) return { ok: false as const, mensagem: 'Selecione o comprador.' };
    if (!negociado || negociado === '0') return { ok: false as const, mensagem: 'Valor negociado inválido. Exemplo: 285.000,00.' };
    const itens = [];
    for (const [i, p] of parcelas.entries()) {
      const centavos = reaisParaCentavos(p.valor);
      if (!centavos || centavos === '0') return { ok: false as const, mensagem: `Valor inválido na linha ${i + 1}.` };
      if (!p.vencimento) return { ok: false as const, mensagem: `Informe o vencimento da linha ${i + 1}.` };
      itens.push({ tipo: p.tipo, vencimento: p.vencimento, valorCentavos: centavos });
    }
    return { ok: true as const, dados: { clienteId, valorNegociadoCentavos: negociado, observacoes, parcelas: itens } };
  }

  const salvar = useMutation({
    mutationFn: () => {
      const montagem = montar();
      if (!montagem.ok) throw new Error(montagem.mensagem);
      return venda ? api.atualizarVenda(empresa.id, venda.id, { ...montagem.dados, versao: venda.versao }) : api.criarVenda(empresa.id, unidade.id, montagem.dados);
    },
    onSuccess: aoConcluir,
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const montagem = montar();
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    if (montagem.ok) salvar.mutate();
  }

  const alterar = (indice: number, campo: 'vencimento' | 'valor', novo: string) => setParcelas((atual) => atual.map((p, i) => (i === indice ? { ...p, [campo]: novo } : p)));

  return (
    <form className="cartao formulario" onSubmit={enviar} aria-labelledby="titulo-form-venda">
      <h2 id="titulo-form-venda">{venda ? `Venda nº ${venda.numero} — em rascunho` : 'Nova venda'}</h2>
      <p className="suave">
        O rascunho não segura a unidade: quem segura é a reserva ou a confirmação. Preço de tabela:{' '}
        <strong>{formatarCentavos(unidade.precoTabelaCentavos)}</strong>.
      </p>
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="vd-cliente">Comprador</label>
          <select id="vd-cliente" required value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
            <option value="">Selecione o cliente…</option>
            {clientes.data?.parceiros
              .filter((p) => p.ativo || p.id === venda?.clienteId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nome}
                </option>
              ))}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="vd-valor">Valor negociado (R$)</label>
          <input id="vd-valor" inputMode="decimal" required value={valor} onChange={(e) => setValor(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="vd-obs">Observações (opcional)</label>
          <input id="vd-obs" maxLength={1000} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </div>
      </div>

      <div>
        <h3 style={{ marginBottom: 8 }}>Entrada e parcelas</h3>
        <div className="grade-campos">
          <div className="campo">
            <label htmlFor="vd-entrada">Entrada (R$)</label>
            <input id="vd-entrada" inputMode="decimal" placeholder="0,00" value={entrada} onChange={(e) => setEntrada(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="vd-venc-entrada">Vencimento da entrada</label>
            <input id="vd-venc-entrada" type="date" value={vencimentoEntrada} onChange={(e) => setVencimentoEntrada(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="vd-quantidade">Número de parcelas</label>
            <input id="vd-quantidade" inputMode="numeric" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="vd-primeiro">Primeiro vencimento</label>
            <input id="vd-primeiro" type="date" value={primeiroVencimento} onChange={(e) => setPrimeiroVencimento(e.target.value)} />
          </div>
          <div className="campo" style={{ alignSelf: 'end' }}>
            <button className="botao botao-secundario" type="button" onClick={gerarParcelas}>
              Gerar parcelas
            </button>
          </div>
        </div>

        {parcelas.length > 0 && (
          <div className="tabela-rolagem" style={{ marginTop: 12 }}>
            <table className="orc-tabela">
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Tipo</th>
                  <th>Vencimento</th>
                  <th className="numero">Valor (R$)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {parcelas.map((p, i) => (
                  <tr key={p.chave}>
                    <td>{i + 1}</td>
                    <td>{ROTULO_TIPO_PARCELA_VENDA[p.tipo]}</td>
                    <td>
                      <input type="date" aria-label={`Vencimento da linha ${i + 1}`} value={p.vencimento} onChange={(e) => alterar(i, 'vencimento', e.target.value)} />
                    </td>
                    <td>
                      <input className="numero" inputMode="decimal" aria-label={`Valor da linha ${i + 1}`} value={p.valor} onChange={(e) => alterar(i, 'valor', e.target.value)} />
                    </td>
                    <td>
                      <button className="botao botao-secundario botao-pequeno" type="button" aria-label={`Remover linha ${i + 1}`} onClick={() => setParcelas((atual) => atual.filter((_, k) => k !== i))}>
                        Remover
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>
                    <span className="orc-subtotal-rotulo">Entrada mais parcelas</span>
                  </td>
                  <td className="numero forte" data-testid="soma-venda">
                    {somaParcelas === null ? '—' : formatarCentavos(somaParcelas)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {diferenca !== null && diferenca !== 0n && parcelas.length > 0 && (
          <p className="comp-aviso" role="status">
            Entrada e parcelas diferem do valor negociado em {formatarDiferenca(diferenca)}. O rascunho pode ser salvo assim, mas a
            confirmação exige a soma exata.
          </p>
        )}
      </div>

      {(erroLocal ?? salvar.error) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(salvar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando…' : venda ? 'Salvar rascunho' : 'Criar rascunho de venda'}
        </button>
      </div>
    </form>
  );
}

type PainelUnidade = { tipo: 'nenhum' } | { tipo: 'editar' } | { tipo: 'vender' } | { tipo: 'cancelar-reserva'; reserva: Reserva };

export function UnidadePagina() {
  const { empresa } = useEmpresa();
  const { unidadeId = '' } = useParams();
  const consultas = useQueryClient();
  const navegar = useNavigate();
  const [painel, setPainel] = useState<PainelUnidade>({ tipo: 'nenhum' });
  const consulta = useQuery({ queryKey: ['unidade', empresa.id, unidadeId], queryFn: () => api.unidade(empresa.id, unidadeId), staleTime: 0 });
  const base = `/e/${empresa.id}`;

  if (consulta.isPending) return <p className="carregando">Carregando unidade…</p>;
  if (consulta.isError) {
    return (
      <Moldura titulo="Não foi possível abrir a unidade" voltar={{ para: `${base}/obras`, rotulo: 'Obras' }}>
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </Moldura>
    );
  }

  const u = consulta.data;
  const admin = u.papel === 'ADMIN';
  const atualizar = (nova: UnidadeDetalhe) => {
    consultas.setQueryData(['unidade', empresa.id, unidadeId], nova);
    void consultas.invalidateQueries({ queryKey: ['unidades', empresa.id, u.obraId] });
    setPainel({ tipo: 'nenhum' });
  };

  return (
    <Moldura
      titulo={`Unidade ${u.identificacao}`}
      voltar={{ para: `${base}/obras/${u.obraId}/unidades`, rotulo: `Unidades de ${u.obraNome}` }}
      subtitulo={
        <>
          <span data-testid="situacao-unidade">
            <EtiquetaSituacao situacao={u.situacao} />
          </span>
          <span>{descricaoDaUnidade(u)}</span>
        </>
      }
      acao={
        admin &&
        painel.tipo === 'nenhum' && (
          <button className="botao botao-secundario" type="button" onClick={() => setPainel({ tipo: 'editar' })}>
            Editar unidade
          </button>
        )
      }
    >
      <section className="indicadores" aria-label="Valores da unidade">
        <div className="indicador indicador-destaque">
          <span className="indicador-valor menor" data-testid="preco-tabela">
            {formatarCentavos(u.precoTabelaCentavos)}
          </span>
          <span className="indicador-rotulo">Preço de tabela</span>
        </div>
        {u.venda && (
          <div className="indicador">
            <span className="indicador-valor menor">{formatarCentavos(u.venda.valorNegociadoCentavos)}</span>
            <span className="indicador-rotulo">
              <Link to={`${base}/vendas/${u.venda.id}`}>Venda nº {u.venda.numero}</Link>, para {u.venda.clienteNome}
            </span>
          </div>
        )}
        {u.reserva && (
          <div className="indicador">
            <span className="indicador-valor menor">{u.reserva.clienteNome}</span>
            <span className="indicador-rotulo">Reservada até {formatarDataHora(u.reserva.validaAte)}</span>
          </div>
        )}
      </section>

      {admin && painel.tipo === 'editar' && <FormularioUnidade obraId={u.obraId} unidade={u} aoConcluir={atualizar} aoFechar={() => setPainel({ tipo: 'nenhum' })} />}

      <section className="cartao" aria-labelledby="titulo-reservas" data-testid="reservas">
        <h2 id="titulo-reservas">Reservas</h2>
        {u.reservas.length === 0 ? (
          <p className="suave" style={{ marginBottom: 12 }}>
            Nenhuma reserva registrada.
          </p>
        ) : (
          <div className="tabela-rolagem" style={{ marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Interessado</th>
                  <th>Situação</th>
                  <th>Válida até</th>
                  <th>Responsável</th>
                  {admin && <th />}
                </tr>
              </thead>
              <tbody>
                {u.reservas.map((r) => (
                  <tr key={r.id} className={r.status === 'VALIDA' || r.status === 'CONVERTIDA' ? undefined : 'linha-cancelada'}>
                    <td>
                      {r.clienteNome}
                      {r.observacoes && <div className="suave">{r.observacoes}</div>}
                    </td>
                    <td>
                      <EtiquetaReserva status={r.status} />
                      {r.status === 'CANCELADA' && (
                        <div className="suave">
                          {r.canceladoPorNome}, {r.canceladoEm ? formatarDataHora(r.canceladoEm) : '—'}. Motivo: {r.motivoCancelamento}
                        </div>
                      )}
                      {r.status === 'CONVERTIDA' && r.vendaId && (
                        <div className="suave">
                          <Link to={`${base}/vendas/${r.vendaId}`}>Venda nº {r.vendaNumero}</Link>
                        </div>
                      )}
                    </td>
                    <td>{formatarDataHora(r.validaAte)}</td>
                    <td>
                      {r.criadoPorNome}, {formatarDataHora(r.criadoEm)}
                    </td>
                    {admin && (
                      <td>
                        {r.status === 'VALIDA' && (
                          <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setPainel({ tipo: 'cancelar-reserva', reserva: r })}>
                            Cancelar reserva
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
        {admin && u.situacao === 'DISPONIVEL' && painel.tipo === 'nenhum' && <FormularioReserva key={u.versao + u.reservas.length} unidade={u} aoConcluir={atualizar} />}
        {u.situacao === 'VENDIDA' && <p className="suave">Unidade vendida não pode ser reservada.</p>}
        {u.situacao === 'INATIVA' && <p className="suave">Unidade inativa: fora de comercialização.</p>}
      </section>
      {admin && painel.tipo === 'cancelar-reserva' && (
        <Motivo
          key={painel.reserva.id}
          titulo={`Cancelar a reserva de ${painel.reserva.clienteNome}`}
          explicacao="A reserva fica no histórico, marcada como cancelada, e a unidade volta a ficar disponível."
          botao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarReserva(empresa.id, painel.reserva.id, painel.reserva.versao, motivo)}
          aoConcluir={atualizar}
          aoFechar={() => setPainel({ tipo: 'nenhum' })}
        />
      )}

      <section className="cartao" aria-labelledby="titulo-vendas-unidade" data-testid="vendas">
        <div className="titulo-pagina" style={{ marginBottom: 12 }}>
          <h2 id="titulo-vendas-unidade">Vendas</h2>
          {admin && u.ativo && u.situacao !== 'VENDIDA' && painel.tipo === 'nenhum' && (
            <button className="botao" type="button" onClick={() => setPainel({ tipo: 'vender' })}>
              Nova venda
            </button>
          )}
        </div>
        <TabelaVendas vendas={u.vendas} comUnidade={false} />
      </section>
      {admin && painel.tipo === 'vender' && <FormularioVenda unidade={u} aoConcluir={(venda) => navegar(`${base}/vendas/${venda.id}`)} />}

      <Historico eventos={u.eventos} />
    </Moldura>
  );
}

// ---------------------------------------------------------------------------
// Venda
// ---------------------------------------------------------------------------

function FormularioConfirmar({ venda, aoConcluir }: { venda: VendaDetalhe; aoConcluir: (v: VendaDetalhe) => void }) {
  const { empresa } = useEmpresa();
  // Uma chave por abertura do formulário: repetir o envio não cria outra cobrança.
  const [chave] = useState(() => crypto.randomUUID());
  const [emissao, setEmissao] = useState(hoje);
  const [competencia, setCompetencia] = useState(() => hoje().slice(0, 7));
  const soma = venda.parcelas.reduce((total, p) => total + BigInt(p.valorCentavos), 0n);
  const fecha = venda.parcelas.length > 0 && soma === BigInt(venda.valorNegociadoCentavos);
  const outroComprador = venda.reservaDaUnidade && venda.reservaDaUnidade.clienteId !== venda.clienteId ? venda.reservaDaUnidade : null;
  const confirmar = useMutation({
    mutationFn: () => api.confirmarVenda(empresa.id, venda.id, { versao: venda.versao, chaveIdempotencia: chave, dataEmissao: emissao, competencia }),
    onSuccess: aoConcluir,
  });

  return (
    <form
      className="cartao formulario destaque-selecao"
      onSubmit={(evento) => {
        evento.preventDefault();
        confirmar.mutate();
      }}
      aria-labelledby="titulo-confirmar-venda"
    >
      <h2 id="titulo-confirmar-venda">Confirmar a venda</h2>
      <p className="suave">
        A confirmação marca a unidade como vendida e gera, na mesma operação, o documento a receber com a entrada e as parcelas
        acima. Depois dela, os dados comerciais não mudam mais.
      </p>
      {!fecha && (
        <p className="comp-aviso" role="status">
          Entrada e parcelas somam {formatarCentavos(soma)} e o valor negociado é {formatarCentavos(venda.valorNegociadoCentavos)}. Ajuste e salve o rascunho antes de confirmar.
        </p>
      )}
      {outroComprador && (
        <p className="comp-aviso" role="status">
          A unidade está reservada para {outroComprador.clienteNome} até {formatarDataHora(outroComprador.validaAte)}. Para vender a outro comprador, cancele a reserva antes.
        </p>
      )}
      {venda.reservaDaUnidade && !outroComprador && <p className="suave">A reserva deste comprador será convertida nesta venda.</p>}
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="cf-emissao">Emissão do documento</label>
          <input id="cf-emissao" type="date" required value={emissao} onChange={(e) => setEmissao(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="cf-competencia">Competência</label>
          <input id="cf-competencia" type="month" required value={competencia} onChange={(e) => setCompetencia(e.target.value)} />
        </div>
      </div>
      {confirmar.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(confirmar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={confirmar.isPending || !fecha}>
          {confirmar.isPending ? 'Confirmando…' : 'Confirmar venda'}
        </button>
      </div>
    </form>
  );
}

export function VendaPagina() {
  const { empresa } = useEmpresa();
  const { vendaId = '' } = useParams();
  const consultas = useQueryClient();
  const [cancelando, setCancelando] = useState(false);
  const consulta = useQuery({ queryKey: ['venda', empresa.id, vendaId], queryFn: () => api.venda(empresa.id, vendaId), staleTime: 0 });
  const base = `/e/${empresa.id}`;

  if (consulta.isPending) return <p className="carregando">Carregando venda…</p>;
  if (consulta.isError) {
    return (
      <Moldura titulo="Não foi possível abrir a venda" voltar={{ para: `${base}/obras`, rotulo: 'Obras' }}>
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </Moldura>
    );
  }

  const v = consulta.data;
  const admin = v.papel === 'ADMIN';
  const atualizar = (nova: VendaDetalhe) => {
    consultas.setQueryData(['venda', empresa.id, vendaId], nova);
    for (const chave of ['unidade', 'unidades', 'documentos', 'documento', 'painel-financeiro']) void consultas.invalidateQueries({ queryKey: [chave, empresa.id] });
    setCancelando(false);
  };
  const doc = v.documento;
  const diferencaTabela = BigInt(v.valorNegociadoCentavos) - BigInt(v.precoTabelaCentavos);

  return (
    <Moldura
      titulo={`Venda nº ${v.numero}`}
      voltar={{ para: `${base}/unidades/${v.unidadeId}`, rotulo: `Unidade ${v.unidadeIdentificacao}` }}
      subtitulo={
        <>
          <span data-testid="situacao-venda">
            <EtiquetaVenda status={v.status} />
          </span>
          <span>
            {v.clienteNome} · {v.obraNome}
          </span>
        </>
      }
    >
      {v.status === 'CANCELADA' && (
        <p className="aviso-erro" role="note">
          Cancelada por {v.canceladoPorNome} em {v.canceladoEm ? formatarDataHora(v.canceladoEm) : '—'}. Motivo: {v.motivoCancelamento}
        </p>
      )}

      <section className="indicadores" aria-label="Valores da venda" data-testid="valores-venda">
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="venda-tabela">
            {formatarCentavos(v.precoTabelaCentavos)}
          </span>
          <span className="indicador-rotulo">Preço de tabela{v.status === 'RASCUNHO' ? ' (atual)' : ' na confirmação'}</span>
        </div>
        <div className="indicador indicador-destaque">
          <span className="indicador-valor menor" data-testid="venda-negociado">
            {formatarCentavos(v.valorNegociadoCentavos)}
          </span>
          <span className="indicador-rotulo">Valor negociado</span>
          <span className="suave">{diferencaTabela === 0n ? 'Igual à tabela' : `${formatarDiferenca(diferencaTabela)} em relação à tabela`}</span>
        </div>
        {v.status === 'CONFIRMADA' && doc && (
          <>
            <div className="indicador">
              <span className="indicador-valor menor" data-testid="venda-documentado">
                {formatarCentavos(doc.valorPrincipalCentavos)}
              </span>
              <span className="indicador-rotulo">Documentado</span>
            </div>
            <div className="indicador">
              <span className="indicador-valor menor" data-testid="venda-recebido">
                {formatarCentavos(v.recebidoCentavos)}
              </span>
              <span className="indicador-rotulo">Recebido</span>
            </div>
            <div className="indicador">
              <span className="indicador-valor menor" data-testid="venda-saldo">
                {formatarCentavos(v.saldoAReceberCentavos)}
              </span>
              <span className="indicador-rotulo">Saldo a receber</span>
            </div>
          </>
        )}
      </section>

      {v.status === 'RASCUNHO' && admin ? (
        <>
          <FormularioVenda key={v.versao} unidade={{ id: v.unidadeId, precoTabelaCentavos: v.precoTabelaCentavos }} venda={v} aoConcluir={atualizar} />
          {!cancelando && <FormularioConfirmar key={`confirmar:${v.versao}`} venda={v} aoConcluir={atualizar} />}
        </>
      ) : (
        <section className="cartao" aria-labelledby="titulo-condicoes">
          <h2 id="titulo-condicoes">Dados comerciais</h2>
          <dl className="detalhes">
            <div>
              <dt>Comprador</dt>
              <dd>{v.clienteNome}</dd>
            </div>
            <div>
              <dt>Unidade</dt>
              <dd>
                <Link to={`${base}/unidades/${v.unidadeId}`}>{v.unidadeIdentificacao}</Link>
              </dd>
            </div>
            <div>
              <dt>Responsável</dt>
              <dd>{v.criadoPorNome}</dd>
            </div>
            <div>
              <dt>Confirmação</dt>
              <dd>{v.confirmadoPorNome && v.confirmadoEm ? `${v.confirmadoPorNome}, ${formatarDataHora(v.confirmadoEm)}` : '—'}</dd>
            </div>
            {v.observacoes && (
              <div className="largo">
                <dt>Observações</dt>
                <dd>{v.observacoes}</dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {v.status !== 'RASCUNHO' && (
        <section className="cartao" aria-labelledby="titulo-cobranca" data-testid="cobranca">
          <h2 id="titulo-cobranca">Entrada, parcelas e recebimentos</h2>
          {doc ? (
            <>
              <p style={{ marginBottom: 12 }}>
                <Link to={`${base}/financeiro/documentos/${doc.id}`}>Documento a receber nº {doc.numero}</Link>{' '}
                <span className={`etiqueta ${doc.atrasado ? 'etiqueta-atraso' : ''}`}>{doc.atrasado ? 'Com parcela vencida' : ROTULO_STATUS_DOCUMENTO[doc.status]}</span>
              </p>
              <div className="tabela-rolagem">
                <table>
                  <thead>
                    <tr>
                      <th>Nº</th>
                      <th>Tipo</th>
                      <th>Vencimento</th>
                      <th>Situação</th>
                      <th className="numero">Valor</th>
                      <th className="numero">Recebido</th>
                      <th className="numero">Saldo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.parcelas.map((p) => (
                      <tr key={p.id} data-testid={`parcela-venda-${p.numero}`}>
                        <td>{p.numero}</td>
                        <td>{ROTULO_TIPO_PARCELA_VENDA[v.parcelas.find((x) => x.numero === p.numero)?.tipo ?? 'PARCELA']}</td>
                        <td>{formatarData(p.vencimento)}</td>
                        <td>
                          <EtiquetaParcela status={p.status} />
                        </td>
                        <td className="numero">{formatarCentavos(p.valorCentavos)}</td>
                        <td className="numero">{formatarCentavos(p.baixadoCentavos)}</td>
                        <td className="numero forte">{formatarCentavos(p.saldoCentavos)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="suave" style={{ marginTop: 12 }}>
                Recebimentos e estornos são registrados no documento, pelo financeiro. Aqui eles só são acompanhados.
              </p>
            </>
          ) : (
            <p className="suave">Esta venda foi cancelada ainda em rascunho e não chegou a gerar cobrança.</p>
          )}
        </section>
      )}

      {admin && v.status !== 'CANCELADA' && !cancelando && (
        <section className="cartao" aria-labelledby="titulo-cancelar-venda">
          <h2 id="titulo-cancelar-venda">Cancelamento</h2>
          <p className="suave" style={{ marginBottom: 12 }}>
            {v.status === 'RASCUNHO'
              ? 'O rascunho cancelado fica no histórico e não pode mais ser editado.'
              : 'A venda confirmada só pode ser cancelada sem recebimento válido. A cobrança é cancelada junto e a unidade volta a ficar disponível. Distrato com retenção ou reembolso ainda não é atendido.'}
          </p>
          <div className="acoes">
            <button className="botao botao-secundario" type="button" disabled={!v.podeCancelar} onClick={() => setCancelando(true)}>
              Cancelar venda
            </button>
          </div>
          {!v.podeCancelar && (
            <p className="suave" style={{ marginTop: 8 }}>
              Há recebimento registrado. Recebimentos não são desfeitos automaticamente.
            </p>
          )}
        </section>
      )}
      {admin && cancelando && (
        <Motivo
          titulo={`Cancelar a venda nº ${v.numero}`}
          explicacao={
            v.status === 'CONFIRMADA' && doc
              ? `O documento a receber nº ${doc.numero} será cancelado junto e a unidade ${v.unidadeIdentificacao} será liberada. Venda, parcelas e documento permanecem no histórico. Nenhuma reserva antiga é reativada.`
              : 'O rascunho fica no histórico, marcado como cancelado.'
          }
          botao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarVenda(empresa.id, v.id, v.versao, motivo)}
          aoConcluir={atualizar}
          aoFechar={() => setCancelando(false)}
        />
      )}

      <Historico eventos={v.eventos} />
    </Moldura>
  );
}
