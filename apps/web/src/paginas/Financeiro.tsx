import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  centavosParaTexto,
  dividirEmParcelas,
  formatarCentavos,
  formatarDiferenca,
  reaisParaCentavos,
  ROTULO_NATUREZA,
  ROTULO_STATUS_DOCUMENTO,
  ROTULO_STATUS_PARCELA,
  ROTULO_TIPO_CONTA,
  STATUS_DOCUMENTO,
  TIPOS_CONTA,
  type Baixa,
  type ContaFinanceira,
  type DocumentoDetalhe,
  type FluxoDoMes,
  type Natureza,
  type Parcela,
  type PedidoDetalhe,
  type StatusDocumento,
  type StatusParcela,
  type TipoConta,
} from '@gestao-obras/contracts';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarData, formatarDataHora } from '../formato';

const textoDoErro = (erro: unknown) => (erro instanceof ErroApi || !(erro instanceof Error) ? mensagemDe(erro) : erro.message);

const hoje = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** "2026-03" -> "03/2026". */
const formatarMes = (mes: string) => `${mes.slice(5, 7)}/${mes.slice(0, 4)}`;

/** Soma meses a "AAAA-MM-DD", mantendo o dia quando existe no mês de destino. */
function somarMeses(data: string, meses: number): string {
  const [ano = 0, mes = 1, dia = 1] = data.split('-').map(Number);
  const indice = ano * 12 + (mes - 1) + meses;
  const novoAno = Math.floor(indice / 12);
  const novoMes = (indice % 12) + 1;
  const ultimoDia = new Date(Date.UTC(novoAno, novoMes, 0)).getUTCDate();
  return `${novoAno}-${String(novoMes).padStart(2, '0')}-${String(Math.min(dia, ultimoDia)).padStart(2, '0')}`;
}

/** Valor em reais com sinal opcional: "-25,00" -> "-2500". */
function reaisComSinal(texto: string): string | null {
  const limpo = texto.trim();
  const negativo = limpo.startsWith('-');
  const centavos = reaisParaCentavos(negativo ? limpo.slice(1) : limpo);
  if (centavos === null) return null;
  return negativo && centavos !== '0' ? `-${centavos}` : centavos;
}

function EtiquetaDocumento({ status, atrasado }: { status: StatusDocumento; atrasado?: boolean }) {
  const classe = status === 'QUITADO' ? 'etiqueta-vigente' : status === 'CANCELADO' ? '' : status === 'PARCIAL' ? 'etiqueta-execucao' : 'etiqueta-rascunho';
  return (
    <>
      <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_DOCUMENTO[status]}</span>
      {atrasado && <span className="etiqueta etiqueta-atraso">Em atraso</span>}
    </>
  );
}

function EtiquetaParcela({ status }: { status: StatusParcela }) {
  const classe = status === 'QUITADA' ? 'etiqueta-vigente' : status === 'VENCIDA' ? 'etiqueta-atraso' : status === 'CANCELADA' ? '' : 'etiqueta-rascunho';
  return <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_PARCELA[status]}</span>;
}

export function AbasFinanceiro() {
  const { empresa } = useEmpresa();
  const base = `/e/${empresa.id}/financeiro`;
  return (
    <nav className="abas" aria-label="Financeiro">
      <NavLink to={base} end>
        Painel
      </NavLink>
      <NavLink to={`${base}/documentos`}>Documentos</NavLink>
      <NavLink to={`${base}/contas`}>Contas</NavLink>
    </nav>
  );
}

function Moldura({ titulo, subtitulo, acao, children }: { titulo: string; subtitulo?: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>{titulo}</h1>
          {subtitulo && <p className="suave">{subtitulo}</p>}
        </div>
        {acao}
      </div>
      <AbasFinanceiro />
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Formulário de documento (lançamento manual e cobrança de pedido)
// ---------------------------------------------------------------------------

interface LinhaParcela {
  chave: string;
  vencimento: string;
  valor: string;
}

interface PropsFormularioDocumento {
  /** Presente quando a cobrança nasce de um pedido: fornecedor e obra vêm dele. */
  pedido?: PedidoDetalhe;
  /** Presente quando a cobrança nasce de uma medição aprovada: cliente, obra e valor vêm dela. */
  medicao?: { id: string; numero: number; valorCentavos: string; clienteNome: string };
  aoConcluir: (documento: DocumentoDetalhe) => void;
  aoFechar?: () => void;
}

export function FormularioDocumento({ pedido, medicao, aoConcluir, aoFechar }: PropsFormularioDocumento) {
  const comOrigem = Boolean(pedido ?? medicao);
  const { empresa } = useEmpresa();
  // Uma chave por abertura do formulário: repetir o envio não cria outro documento.
  const [chave] = useState(() => crypto.randomUUID());
  const [natureza, setNatureza] = useState<Natureza>('PAGAR');
  const [parceiroId, setParceiroId] = useState('');
  const [obraId, setObraId] = useState('');
  const [descricao, setDescricao] = useState('');
  const [emissao, setEmissao] = useState(hoje);
  const [competencia, setCompetencia] = useState(() => hoje().slice(0, 7));
  const [valor, setValor] = useState(medicao ? centavosParaTexto(medicao.valorCentavos) : pedido ? centavosParaTexto(pedido.financeiro.saldoAFaturarCentavos) : '');
  const [quantidade, setQuantidade] = useState('1');
  const [primeiroVencimento, setPrimeiroVencimento] = useState(() => somarMeses(hoje(), 1));
  const [parcelas, setParcelas] = useState<LinhaParcela[]>([]);
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  const parceiros = useQuery({
    queryKey: ['parceiros', empresa.id, natureza],
    queryFn: () => api.parceiros(empresa.id, natureza === 'PAGAR' ? 'FORNECEDOR' : 'CLIENTE'),
    enabled: !comOrigem,
  });
  const obras = useQuery({ queryKey: ['obras', empresa.id], queryFn: () => api.obras(empresa.id), enabled: !comOrigem });

  const principal = reaisParaCentavos(valor);

  function gerarParcelas() {
    const n = Number(quantidade);
    if (!principal || principal === '0') return setErroLocal('Informe o valor principal antes de gerar as parcelas.');
    if (!Number.isInteger(n) || n < 1 || n > 120) return setErroLocal('Informe de 1 a 120 parcelas.');
    if (!primeiroVencimento) return setErroLocal('Informe o primeiro vencimento.');
    setErroLocal(null);
    // Divisão exata em centavos: o resto vai para a última parcela.
    setParcelas(
      dividirEmParcelas(BigInt(principal), n).map((centavos, i) => ({
        chave: crypto.randomUUID(),
        vencimento: somarMeses(primeiroVencimento, i),
        valor: centavosParaTexto(centavos),
      })),
    );
  }

  const somaParcelas = parcelas.reduce<bigint | null>((soma, p) => {
    const centavos = reaisParaCentavos(p.valor);
    return soma === null || centavos === null ? null : soma + BigInt(centavos);
  }, 0n);
  const diferenca = principal && somaParcelas !== null ? somaParcelas - BigInt(principal) : null;

  type Corpo = Parameters<typeof api.criarDocumento>[1];
  function montar(): { ok: true; dados: Corpo } | { ok: false; mensagem: string } {
    if (!principal || principal === '0') return { ok: false, mensagem: 'Valor principal inválido. Exemplo: 1.500,00.' };
    if (parcelas.length === 0) return { ok: false, mensagem: 'Gere ou informe pelo menos uma parcela.' };
    const itens = [];
    for (const [i, p] of parcelas.entries()) {
      const centavos = reaisParaCentavos(p.valor);
      if (!centavos || centavos === '0') return { ok: false, mensagem: `Valor inválido na parcela ${i + 1}.` };
      if (!p.vencimento) return { ok: false, mensagem: `Informe o vencimento da parcela ${i + 1}.` };
      itens.push({ vencimento: p.vencimento, valorCentavos: centavos });
    }
    if (diferenca !== 0n) return { ok: false, mensagem: 'A soma das parcelas deve ser exatamente igual ao valor principal.' };
    if (!comOrigem && !parceiroId) return { ok: false, mensagem: 'Selecione o parceiro.' };
    if (!comOrigem && !descricao.trim()) return { ok: false, mensagem: 'Informe a descrição do documento.' };
    return {
      ok: true,
      dados: {
        chaveIdempotencia: chave,
        natureza,
        parceiroId,
        obraId: obraId || null,
        descricao,
        dataEmissao: emissao,
        competencia,
        valorPrincipalCentavos: principal,
        parcelas: itens,
      },
    };
  }

  const salvar = useMutation({
    mutationFn: async () => {
      const montagem = montar();
      if (!montagem.ok) throw new Error(montagem.mensagem);
      const d = montagem.dados;
      // Na cobrança de medição, cliente, obra e valor não são enviados: vêm da própria medição.
      if (medicao) {
        return api.cobrarMedicao(empresa.id, medicao.id, {
          chaveIdempotencia: d.chaveIdempotencia,
          descricao: d.descricao,
          dataEmissao: d.dataEmissao,
          competencia: d.competencia,
          parcelas: d.parcelas,
        });
      }
      if (!pedido) return api.criarDocumento(empresa.id, d);
      // Na cobrança de pedido, fornecedor e obra não são enviados: vêm do próprio pedido.
      return api.cobrarPedido(empresa.id, pedido.id, {
        chaveIdempotencia: d.chaveIdempotencia,
        descricao: d.descricao,
        dataEmissao: d.dataEmissao,
        competencia: d.competencia,
        valorPrincipalCentavos: d.valorPrincipalCentavos,
        parcelas: d.parcelas,
      });
    },
    onSuccess: aoConcluir,
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const montagem = montar();
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    if (montagem.ok) salvar.mutate();
  }

  const alterarParcela = (indice: number, campo: 'vencimento' | 'valor', novo: string) =>
    setParcelas((atual) => atual.map((p, i) => (i === indice ? { ...p, [campo]: novo } : p)));

  return (
    <form className="cartao formulario" onSubmit={enviar} aria-labelledby="titulo-form-documento">
      <h2 id="titulo-form-documento">{medicao ? `Gerar documento a receber da medição nº ${medicao.numero}` : pedido ? 'Gerar documento a pagar' : 'Novo documento'}</h2>
      {medicao ? (
        <p className="suave">
          Cliente ({medicao.clienteNome}), obra e valor vêm da medição aprovada: <strong>{formatarCentavos(medicao.valorCentavos)}</strong>.
          Aqui você confirma só as parcelas e os vencimentos. Cada medição tem no máximo um documento ativo.
        </p>
      ) : pedido ? (
        <p className="suave">
          Fornecedor e obra vêm do pedido. O valor é limitado ao saldo a faturar de{' '}
          <strong>{formatarCentavos(pedido.financeiro.saldoAFaturarCentavos)}</strong>. Frete e desconto já estão no total do
          pedido e não são aplicados de novo.
        </p>
      ) : (
        <>
          <fieldset className="opcoes-tipo">
            <legend>Natureza</legend>
            {(['PAGAR', 'RECEBER'] as const).map((n) => (
              <label key={n} className="opcao-tipo">
                <input
                  type="radio"
                  name="natureza"
                  checked={natureza === n}
                  onChange={() => {
                    setNatureza(n);
                    setParceiroId('');
                  }}
                />
                <span>
                  <strong>{ROTULO_NATUREZA[n]}</strong>
                  <span>{n === 'PAGAR' ? 'Obrigação com um fornecedor.' : 'Valor a receber de um cliente.'}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="grade-campos">
            <div className="campo">
              <label htmlFor="d-parceiro">{natureza === 'PAGAR' ? 'Fornecedor' : 'Cliente'}</label>
              <select id="d-parceiro" required value={parceiroId} onChange={(e) => setParceiroId(e.target.value)}>
                <option value="">Selecione…</option>
                {parceiros.data?.parceiros
                  .filter((p) => p.ativo)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nome}
                    </option>
                  ))}
              </select>
            </div>
            <div className="campo">
              <label htmlFor="d-obra">Obra</label>
              <select id="d-obra" value={obraId} onChange={(e) => setObraId(e.target.value)}>
                <option value="">Sem obra (documento da empresa)</option>
                {obras.data?.obras.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.nome}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </>
      )}

      <div className="grade-campos">
        <div className="campo campo-largo">
          <label htmlFor="d-descricao">Descrição{comOrigem ? ' (opcional)' : ''}</label>
          <input id="d-descricao" maxLength={200} value={descricao} onChange={(e) => setDescricao(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="d-emissao">Emissão</label>
          <input id="d-emissao" type="date" required value={emissao} onChange={(e) => setEmissao(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="d-competencia">Competência</label>
          <input id="d-competencia" type="month" required value={competencia} onChange={(e) => setCompetencia(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="d-valor">Valor principal (R$)</label>
          <input id="d-valor" inputMode="decimal" placeholder="0,00" readOnly={Boolean(medicao)} value={valor} onChange={(e) => setValor(e.target.value)} />
        </div>
      </div>

      <div>
        <h3 style={{ marginBottom: 8 }}>Parcelas</h3>
        <div className="grade-campos">
          <div className="campo">
            <label htmlFor="d-quantidade">Número de parcelas</label>
            <input id="d-quantidade" inputMode="numeric" value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="d-primeiro">Primeiro vencimento</label>
            <input id="d-primeiro" type="date" value={primeiroVencimento} onChange={(e) => setPrimeiroVencimento(e.target.value)} />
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
                  <th>Parcela</th>
                  <th>Vencimento</th>
                  <th className="numero">Valor (R$)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {parcelas.map((p, i) => (
                  <tr key={p.chave}>
                    <td>{i + 1}</td>
                    <td>
                      <input type="date" aria-label={`Vencimento da parcela ${i + 1}`} value={p.vencimento} onChange={(e) => alterarParcela(i, 'vencimento', e.target.value)} />
                    </td>
                    <td>
                      <input className="numero" inputMode="decimal" aria-label={`Valor da parcela ${i + 1}`} value={p.valor} onChange={(e) => alterarParcela(i, 'valor', e.target.value)} />
                    </td>
                    <td>
                      <button
                        className="botao botao-secundario botao-pequeno"
                        type="button"
                        aria-label={`Remover parcela ${i + 1}`}
                        onClick={() => setParcelas((atual) => atual.filter((_, k) => k !== i))}
                      >
                        Remover
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>
                    <span className="orc-subtotal-rotulo">Soma das parcelas</span>
                  </td>
                  <td className="numero forte" data-testid="soma-parcelas">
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
            A soma das parcelas difere do valor principal em {formatarDiferenca(diferenca)}. Elas precisam ser exatamente iguais.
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
          {salvar.isPending ? 'Registrando…' : comOrigem ? 'Gerar documento' : 'Registrar documento'}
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

// ---------------------------------------------------------------------------
// Documentos: lista, novo e detalhe
// ---------------------------------------------------------------------------

export function DocumentosLista() {
  const { empresa } = useEmpresa();
  const [parametros, setParametros] = useSearchParams();
  const natureza = parametros.get('natureza') ?? '';
  const situacao = parametros.get('situacao') ?? '';
  const obra = parametros.get('obra') ?? '';
  const obras = useQuery({ queryKey: ['obras', empresa.id], queryFn: () => api.obras(empresa.id) });
  const consulta = useQuery({
    queryKey: ['documentos', empresa.id, natureza, situacao, obra],
    queryFn: () => api.documentos(empresa.id, { natureza, situacao, obra }),
  });
  const base = `/e/${empresa.id}/financeiro/documentos`;
  const admin = consulta.data?.papel === 'ADMIN';

  function filtrar(campo: string, valor: string) {
    const novos = new URLSearchParams(parametros);
    if (valor) novos.set(campo, valor);
    else novos.delete(campo);
    setParametros(novos);
  }

  return (
    <Moldura
      titulo="Documentos financeiros"
      subtitulo={`Contas a pagar e a receber de ${empresa.nome}`}
      acao={
        admin && (
          <Link className="botao" to={`${base}/novo`}>
            Novo documento
          </Link>
        )
      }
    >
      <section className="cartao">
        <div className="grade-campos" style={{ marginBottom: 16 }}>
          <div className="campo">
            <label htmlFor="f-natureza">Natureza</label>
            <select id="f-natureza" value={natureza} onChange={(e) => filtrar('natureza', e.target.value)}>
              <option value="">A pagar e a receber</option>
              <option value="PAGAR">A pagar</option>
              <option value="RECEBER">A receber</option>
            </select>
          </div>
          <div className="campo">
            <label htmlFor="f-situacao-doc">Situação</label>
            <select id="f-situacao-doc" value={situacao} onChange={(e) => filtrar('situacao', e.target.value)}>
              <option value="">Todas as situações</option>
              {STATUS_DOCUMENTO.map((s) => (
                <option key={s} value={s}>
                  {ROTULO_STATUS_DOCUMENTO[s]}
                </option>
              ))}
              <option value="ATRASADO">Em atraso</option>
            </select>
          </div>
          <div className="campo">
            <label htmlFor="f-obra-doc">Obra</label>
            <select id="f-obra-doc" value={obra} onChange={(e) => filtrar('obra', e.target.value)}>
              <option value="">Todas</option>
              <option value="SEM_OBRA">Sem obra (da empresa)</option>
              {obras.data?.obras.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.nome}
                </option>
              ))}
            </select>
          </div>
        </div>

        {consulta.isPending ? (
          <p className="carregando">Carregando documentos…</p>
        ) : consulta.isError ? (
          <p className="aviso-erro" role="alert">
            {mensagemDe(consulta.error)}
          </p>
        ) : consulta.data.documentos.length === 0 ? (
          <p className="suave">Nenhum documento com esses filtros.</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Natureza</th>
                  <th>Parceiro</th>
                  <th>Obra</th>
                  <th>Situação</th>
                  <th className="numero">Principal</th>
                  <th className="numero">Saldo</th>
                  <th>Próx. vencimento</th>
                </tr>
              </thead>
              <tbody>
                {consulta.data.documentos.map((d) => (
                  <tr key={d.id} data-testid={`documento-${d.numero}`}>
                    <td>
                      <Link to={`${base}/${d.id}`}>Documento nº {d.numero}</Link>
                      <div className="suave">{d.descricao}</div>
                    </td>
                    <td>{ROTULO_NATUREZA[d.natureza]}</td>
                    <td>{d.parceiroNome}</td>
                    <td>{d.obraNome ?? <span className="etiqueta">Sem obra</span>}</td>
                    <td>
                      <EtiquetaDocumento status={d.status} atrasado={d.atrasado} />
                    </td>
                    <td className="numero">{formatarCentavos(d.valorPrincipalCentavos)}</td>
                    <td className="numero">{formatarCentavos(d.saldoCentavos)}</td>
                    <td>{d.proximoVencimento ? formatarData(d.proximoVencimento) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </Moldura>
  );
}

export function DocumentoNovo() {
  const { empresa } = useEmpresa();
  const navegar = useNavigate();
  const consultas = useQueryClient();
  return (
    <Moldura titulo="Novo documento financeiro" subtitulo="Lançamento manual, a pagar ou a receber">
      <FormularioDocumento
        aoConcluir={(doc) => {
          consultas.setQueryData(['documento', empresa.id, doc.id], doc);
          void consultas.invalidateQueries({ queryKey: ['documentos', empresa.id] });
          navegar(`/e/${empresa.id}/financeiro/documentos/${doc.id}`);
        }}
      />
    </Moldura>
  );
}

function FormularioMotivo(props: {
  titulo: string;
  explicacao: string;
  rotuloCampo: string;
  rotuloBotao: string;
  executar: (motivo: string) => Promise<DocumentoDetalhe>;
  aoConcluir: (doc: DocumentoDetalhe) => void;
  aoFechar: () => void;
}) {
  const [motivo, setMotivo] = useState('');
  const acao = useMutation({ mutationFn: () => props.executar(motivo), onSuccess: props.aoConcluir });
  return (
    <form
      className="cartao formulario destaque-selecao"
      onSubmit={(evento) => {
        evento.preventDefault();
        acao.mutate();
      }}
      aria-labelledby="titulo-motivo-fin"
    >
      <h2 id="titulo-motivo-fin">{props.titulo}</h2>
      <p className="suave">{props.explicacao}</p>
      <div className="campo">
        <label htmlFor="motivo-fin">{props.rotuloCampo}</label>
        <textarea id="motivo-fin" required minLength={5} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      </div>
      {acao.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(acao.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={acao.isPending}>
          {acao.isPending ? 'Aguarde…' : props.rotuloBotao}
        </button>
        <button className="botao botao-secundario" type="button" onClick={props.aoFechar}>
          Voltar
        </button>
      </div>
    </form>
  );
}

function FormularioBaixa({ doc, parcela, aoConcluir, aoFechar }: { doc: DocumentoDetalhe; parcela: Parcela; aoConcluir: (d: DocumentoDetalhe) => void; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  // Uma chave por abertura: repetir o envio não movimenta a conta de novo.
  const [chave] = useState(() => crypto.randomUUID());
  const contas = useQuery({ queryKey: ['contas', empresa.id], queryFn: () => api.contas(empresa.id) });
  const [contaId, setContaId] = useState('');
  const [data, setData] = useState(hoje);
  const [valor, setValor] = useState(centavosParaTexto(parcela.saldoCentavos));
  const [observacao, setObservacao] = useState('');
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const pagar = doc.natureza === 'PAGAR';

  const registrar = useMutation({
    mutationFn: () => {
      const centavos = reaisParaCentavos(valor);
      if (!centavos || centavos === '0') throw new Error('Valor inválido. Exemplo: 500,00.');
      return api.registrarBaixa(empresa.id, parcela.id, { chaveIdempotencia: chave, contaId, dataBaixa: data, valorCentavos: centavos, observacao });
    },
    onSuccess: aoConcluir,
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const centavos = reaisParaCentavos(valor);
    if (!centavos || centavos === '0') return setErroLocal('Valor inválido. Exemplo: 500,00.');
    if (BigInt(centavos) > BigInt(parcela.saldoCentavos)) return setErroLocal(`O valor passa do saldo da parcela (${formatarCentavos(parcela.saldoCentavos)}).`);
    if (data > hoje()) return setErroLocal('A baixa registra algo já realizado: a data não pode ser futura.');
    setErroLocal(null);
    registrar.mutate();
  }

  return (
    <form className="cartao formulario" onSubmit={enviar} aria-labelledby="titulo-form-baixa">
      <h2 id="titulo-form-baixa">
        {pagar ? 'Registrar pagamento' : 'Registrar recebimento'} — parcela {parcela.numero}
      </h2>
      <p className="suave">
        Saldo da parcela: <strong>{formatarCentavos(parcela.saldoCentavos)}</strong>. É um registro manual: nenhuma operação
        bancária é executada.
      </p>
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="b-conta">Conta</label>
          <select id="b-conta" required value={contaId} onChange={(e) => setContaId(e.target.value)}>
            <option value="">Selecione a conta…</option>
            {contas.data?.contas
              .filter((c) => c.ativo)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nome}
                </option>
              ))}
          </select>
          {contas.isSuccess && contas.data.contas.filter((c) => c.ativo).length === 0 && (
            <span className="ajuda">
              Nenhuma conta ativa. <Link to={`/e/${empresa.id}/financeiro/contas`}>Cadastrar conta</Link>
            </span>
          )}
        </div>
        <div className="campo">
          <label htmlFor="b-data">Data {pagar ? 'do pagamento' : 'do recebimento'}</label>
          <input id="b-data" type="date" required max={hoje()} value={data} onChange={(e) => setData(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="b-valor">Valor (R$)</label>
          <input id="b-valor" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="b-obs">Observação (opcional)</label>
          <input id="b-obs" maxLength={500} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
        </div>
      </div>
      {(erroLocal ?? registrar.error) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(registrar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={registrar.isPending}>
          {registrar.isPending ? 'Registrando…' : pagar ? 'Confirmar pagamento' : 'Confirmar recebimento'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Fechar
        </button>
      </div>
    </form>
  );
}

type PainelDocumento = { tipo: 'nenhum' } | { tipo: 'baixar'; parcela: Parcela } | { tipo: 'estornar'; baixa: Baixa } | { tipo: 'cancelar' };

export function DocumentoPagina() {
  const { empresa } = useEmpresa();
  const { documentoId = '' } = useParams();
  const consultas = useQueryClient();
  const [painel, setPainel] = useState<PainelDocumento>({ tipo: 'nenhum' });
  const consulta = useQuery({
    queryKey: ['documento', empresa.id, documentoId],
    queryFn: () => api.documento(empresa.id, documentoId),
    staleTime: 0,
  });
  const base = `/e/${empresa.id}`;

  if (consulta.isPending) return <p className="carregando">Carregando documento…</p>;
  if (consulta.isError) {
    return (
      <Moldura titulo="Não foi possível abrir o documento">
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </Moldura>
    );
  }

  const doc = consulta.data;
  const admin = doc.papel === 'ADMIN';
  const ativo = doc.status !== 'CANCELADO';
  const pagar = doc.natureza === 'PAGAR';
  const concluir = (novo: DocumentoDetalhe) => {
    consultas.setQueryData(['documento', empresa.id, novo.id], novo);
    for (const chave of ['documentos', 'contas', 'painel-financeiro', 'pedido', 'pedidos', 'contrato', 'contratos', 'venda', 'unidade', 'unidades']) {
      void consultas.invalidateQueries({ queryKey: [chave, empresa.id] });
    }
    setPainel({ tipo: 'nenhum' });
  };
  const fechar = () => setPainel({ tipo: 'nenhum' });

  return (
    <Moldura
      titulo={`Documento nº ${doc.numero} — ${ROTULO_NATUREZA[doc.natureza].toLowerCase()}`}
      subtitulo={doc.descricao}
      acao={
        admin &&
        doc.podeCancelar &&
        painel.tipo === 'nenhum' && (
          <button className="botao botao-secundario" type="button" onClick={() => setPainel({ tipo: 'cancelar' })}>
            Cancelar documento
          </button>
        )
      }
    >
      <p className="acoes" data-testid="situacao-documento">
        <EtiquetaDocumento status={doc.status} atrasado={doc.atrasado} />
      </p>

      {doc.status === 'CANCELADO' && (
        <p className="aviso-erro" role="note">
          Cancelado por {doc.canceladoPorNome} em {doc.canceladoEm ? formatarDataHora(doc.canceladoEm) : '—'}. Motivo: {doc.motivoCancelamento}
        </p>
      )}

      {admin && ativo && painel.tipo === 'baixar' && <FormularioBaixa key={painel.parcela.id} doc={doc} parcela={painel.parcela} aoConcluir={concluir} aoFechar={fechar} />}
      {admin && ativo && painel.tipo === 'estornar' && (
        <FormularioMotivo
          key={painel.baixa.id}
          titulo={`Estornar ${pagar ? 'pagamento' : 'recebimento'} de ${formatarCentavos(painel.baixa.valorCentavos)}`}
          explicacao="O estorno vale para a baixa inteira. O registro original continua no histórico, marcado como estornado, e o valor volta ao saldo da parcela e sai do saldo da conta."
          rotuloCampo="Motivo do estorno"
          rotuloBotao="Confirmar estorno"
          executar={(motivo) => api.estornarBaixa(empresa.id, painel.baixa.id, doc.versao, motivo)}
          aoConcluir={concluir}
          aoFechar={fechar}
        />
      )}
      {admin && ativo && painel.tipo === 'cancelar' && (
        <FormularioMotivo
          titulo="Cancelar o documento"
          explicacao="O documento e o histórico permanecem. Valores confirmados não são alterados: a correção é cancelar e fazer um novo lançamento."
          rotuloCampo="Motivo do cancelamento"
          rotuloBotao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarDocumento(empresa.id, doc.id, doc.versao, motivo)}
          aoConcluir={concluir}
          aoFechar={fechar}
        />
      )}

      <section className="cartao" aria-labelledby="titulo-dados-doc" data-testid="resumo-documento">
        <h2 id="titulo-dados-doc">Dados do documento</h2>
        <dl className="detalhes">
          <div>
            <dt>{pagar ? 'Fornecedor' : 'Cliente'}</dt>
            <dd>{doc.parceiroNome}</dd>
          </div>
          <div>
            <dt>Obra</dt>
            <dd>{doc.obraId ? <Link to={`${base}/obras/${doc.obraId}`}>{doc.obraNome}</Link> : 'Sem obra (documento da empresa)'}</dd>
          </div>
          {doc.medicaoId && doc.obraId && (
            <div>
              <dt>Origem</dt>
              <dd>
                <Link to={`${base}/obras/${doc.obraId}/contrato?c=${doc.contratoId ?? ''}`}>Medição nº {doc.medicaoNumero}</Link>
              </dd>
            </div>
          )}
          {doc.vendaId && (
            <div>
              <dt>Origem</dt>
              <dd>
                <Link to={`${base}/vendas/${doc.vendaId}`}>
                  Venda nº {doc.vendaNumero}, unidade {doc.unidadeIdentificacao}
                </Link>
              </dd>
            </div>
          )}
          {doc.pedidoId && (
            <div>
              <dt>Origem</dt>
              <dd>
                <Link to={`${base}/pedidos/${doc.pedidoId}`}>Pedido nº {doc.pedidoNumero}</Link>
              </dd>
            </div>
          )}
          <div>
            <dt>Emissão</dt>
            <dd>{formatarData(doc.dataEmissao)}</dd>
          </div>
          <div>
            <dt>Competência</dt>
            <dd>{formatarMes(doc.competencia)}</dd>
          </div>
          <div>
            <dt>Valor principal</dt>
            <dd>{formatarCentavos(doc.valorPrincipalCentavos)}</dd>
          </div>
          <div>
            <dt>{pagar ? 'Pago' : 'Recebido'}</dt>
            <dd data-testid="baixado-documento">{formatarCentavos(doc.baixadoCentavos)}</dd>
          </div>
          <div>
            <dt>{pagar ? 'Saldo a pagar' : 'Saldo a receber'}</dt>
            <dd data-testid="saldo-documento">{formatarCentavos(doc.saldoCentavos)}</dd>
          </div>
          <div>
            <dt>Registrado por</dt>
            <dd>
              {doc.criadoPorNome}, {formatarDataHora(doc.criadoEm)}
            </dd>
          </div>
        </dl>
      </section>

      <section className="cartao" aria-labelledby="titulo-parcelas" data-testid="parcelas">
        <h2 id="titulo-parcelas">Parcelas e baixas</h2>
        <div className="tabela-rolagem">
          <table>
            <thead>
              <tr>
                <th>Parcela</th>
                <th>Vencimento</th>
                <th className="numero">Valor</th>
                <th className="numero">{pagar ? 'Pago' : 'Recebido'}</th>
                <th className="numero">Saldo</th>
                <th>Situação</th>
                {admin && ativo && <th />}
              </tr>
            </thead>
            <tbody>
              {doc.parcelas.map((p) => (
                <tr key={p.id} data-testid={`parcela-${p.numero}`}>
                  <td>
                    <strong>{p.numero}</strong>
                  </td>
                  <td>{formatarData(p.vencimento)}</td>
                  <td className="numero">{formatarCentavos(p.valorCentavos)}</td>
                  <td className="numero">{formatarCentavos(p.baixadoCentavos)}</td>
                  <td className="numero forte">{formatarCentavos(p.saldoCentavos)}</td>
                  <td>
                    <EtiquetaParcela status={p.status} />
                  </td>
                  {admin && ativo && (
                    <td>
                      {p.saldoCentavos !== '0' && (
                        <button
                          className="botao botao-pequeno"
                          type="button"
                          onClick={() => setPainel({ tipo: 'baixar', parcela: p })}
                          aria-label={`${pagar ? 'Pagar' : 'Receber'} parcela ${p.numero}`}
                        >
                          {pagar ? 'Pagar' : 'Receber'}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 style={{ margin: '20px 0 8px' }}>{pagar ? 'Pagamentos registrados' : 'Recebimentos registrados'}</h3>
        {doc.parcelas.every((p) => p.baixas.length === 0) ? (
          <p className="suave">Nenhuma baixa registrada.</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Parcela</th>
                  <th>Data</th>
                  <th>Conta</th>
                  <th className="numero">Valor</th>
                  <th>Responsável</th>
                  <th>Situação</th>
                  {admin && ativo && <th />}
                </tr>
              </thead>
              <tbody>
                {doc.parcelas.flatMap((p) =>
                  p.baixas.map((b, i) => (
                    <tr key={b.id} data-testid={`baixa-${p.numero}-${i + 1}`} className={b.estornada ? 'linha-estornada' : undefined}>
                      <td>{p.numero}</td>
                      <td>{formatarData(b.dataBaixa)}</td>
                      <td>
                        {b.contaNome}
                        {b.observacao && <div className="suave">{b.observacao}</div>}
                      </td>
                      <td className="numero">{formatarCentavos(b.valorCentavos)}</td>
                      <td>
                        {b.registradoPorNome}
                        <div className="suave">{formatarDataHora(b.registradoEm)}</div>
                      </td>
                      <td>
                        {b.estornada ? (
                          <>
                            <span className="etiqueta">Estornada</span>
                            <div className="suave">
                              {b.estornadoPorNome}, {b.estornadoEm ? formatarDataHora(b.estornadoEm) : ''}
                            </div>
                            <div className="suave">Motivo: {b.motivoEstorno}</div>
                          </>
                        ) : (
                          <span className="etiqueta etiqueta-rascunho">Válida</span>
                        )}
                      </td>
                      {admin && ativo && (
                        <td>
                          {!b.estornada && (
                            <button
                              className="botao botao-secundario botao-pequeno"
                              type="button"
                              onClick={() => setPainel({ tipo: 'estornar', baixa: b })}
                              aria-label={`Estornar baixa ${i + 1} da parcela ${p.numero}`}
                            >
                              Estornar
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="cartao" aria-labelledby="titulo-historico-doc">
        <h2 id="titulo-historico-doc">Histórico</h2>
        <ol className="historico">
          {doc.eventos.map((evento) => (
            <li key={evento.id}>
              <span className="suave">
                {formatarDataHora(evento.criadoEm)} — {evento.usuarioNome}
              </span>
              <span>{evento.descricao}</span>
            </li>
          ))}
        </ol>
      </section>
    </Moldura>
  );
}

// ---------------------------------------------------------------------------
// Contas
// ---------------------------------------------------------------------------

function FormularioConta({ conta, aoConcluir }: { conta?: ContaFinanceira; aoConcluir: () => void }) {
  const { empresa } = useEmpresa();
  const consultas = useQueryClient();
  const [nome, setNome] = useState(conta?.nome ?? '');
  const [tipo, setTipo] = useState<TipoConta>(conta?.tipo ?? 'BANCO');
  const [saldo, setSaldo] = useState(conta ? centavosParaTexto(conta.saldoInicialCentavos) : '0,00');
  const [abertura, setAbertura] = useState(conta?.dataAbertura ?? hoje());
  const [ativo, setAtivo] = useState(conta?.ativo ?? true);
  const travada = conta?.movimentada ?? false;

  const salvar = useMutation({
    mutationFn: () => {
      const saldoInicialCentavos = reaisComSinal(saldo);
      if (saldoInicialCentavos === null) throw new Error('Saldo inicial inválido. Exemplo: 1.500,00 ou -250,00.');
      const dados = { nome, tipo, saldoInicialCentavos, dataAbertura: abertura };
      return conta ? api.atualizarConta(empresa.id, conta.id, { ...dados, ativo, versao: conta.versao }) : api.criarConta(empresa.id, dados);
    },
    onSuccess: async () => {
      await consultas.invalidateQueries({ queryKey: ['contas', empresa.id] });
      void consultas.invalidateQueries({ queryKey: ['painel-financeiro', empresa.id] });
      aoConcluir();
    },
  });

  return (
    <form
      className="cartao formulario"
      onSubmit={(evento) => {
        evento.preventDefault();
        salvar.mutate();
      }}
      aria-labelledby="titulo-form-conta"
    >
      <h2 id="titulo-form-conta">{conta ? `Editar ${conta.nome}` : 'Nova conta'}</h2>
      <div className="grade-campos">
        <div className="campo campo-largo">
          <label htmlFor="c-nome">Nome da conta</label>
          <input id="c-nome" required minLength={2} maxLength={80} value={nome} onChange={(e) => setNome(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="c-tipo">Tipo</label>
          <select id="c-tipo" value={tipo} onChange={(e) => setTipo(e.target.value as TipoConta)}>
            {TIPOS_CONTA.map((t) => (
              <option key={t} value={t}>
                {ROTULO_TIPO_CONTA[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="c-saldo">Saldo inicial (R$)</label>
          <input id="c-saldo" inputMode="decimal" disabled={travada} value={saldo} onChange={(e) => setSaldo(e.target.value)} />
          <span className="ajuda">Ponto de partida do saldo. Não é receita.</span>
        </div>
        <div className="campo">
          <label htmlFor="c-abertura">Data de abertura</label>
          <input id="c-abertura" type="date" required disabled={travada} value={abertura} onChange={(e) => setAbertura(e.target.value)} />
        </div>
        {conta && (
          <label className="opcao-linha campo-largo">
            <input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} />
            <span>
              <strong>Conta ativa</strong>
              <span className="ajuda"> Contas inativas continuam no histórico, mas não recebem novas baixas.</span>
            </span>
          </label>
        )}
      </div>
      {travada && <p className="suave">Esta conta já tem movimentos: o saldo inicial e a data de abertura não podem mais ser alterados.</p>}
      {salvar.isError && (
        <p className="aviso-erro" role="alert">
          {textoDoErro(salvar.error)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando…' : conta ? 'Salvar conta' : 'Cadastrar conta'}
        </button>
        {conta && (
          <button className="botao botao-secundario" type="button" onClick={aoConcluir}>
            Cancelar edição
          </button>
        )}
      </div>
    </form>
  );
}

function TabelaContas({ contas, editar }: { contas: ContaFinanceira[]; editar?: (conta: ContaFinanceira) => void }) {
  return (
    <div className="tabela-rolagem">
      <table>
        <thead>
          <tr>
            <th>Conta</th>
            <th>Tipo</th>
            <th>Abertura</th>
            <th className="numero">Saldo inicial</th>
            <th className="numero">Saldo atual</th>
            <th>Situação</th>
            {editar && <th />}
          </tr>
        </thead>
        <tbody>
          {contas.map((c) => (
            <tr key={c.id} data-testid={`conta-${c.nome}`}>
              <td>
                <strong>{c.nome}</strong>
                <div className="suave">Responsável: {c.responsavelNome}</div>
              </td>
              <td>{ROTULO_TIPO_CONTA[c.tipo]}</td>
              <td>{formatarData(c.dataAbertura)}</td>
              <td className="numero">{formatarCentavos(c.saldoInicialCentavos)}</td>
              <td className="numero forte">{formatarCentavos(c.saldoAtualCentavos)}</td>
              <td>
                <span className={`etiqueta ${c.ativo ? 'etiqueta-rascunho' : ''}`}>{c.ativo ? 'Ativa' : 'Inativa'}</span>
              </td>
              {editar && (
                <td>
                  <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => editar(c)} aria-label={`Editar ${c.nome}`}>
                    Editar
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ContasPagina() {
  const { empresa } = useEmpresa();
  const [emEdicao, setEmEdicao] = useState<ContaFinanceira | null>(null);
  const [formulario, setFormulario] = useState(0);
  const consulta = useQuery({ queryKey: ['contas', empresa.id], queryFn: () => api.contas(empresa.id), staleTime: 0 });
  const admin = consulta.data?.papel === 'ADMIN';
  const concluir = () => {
    setEmEdicao(null);
    setFormulario((n) => n + 1);
  };

  return (
    <Moldura titulo="Contas financeiras" subtitulo="Bancos e caixas; o saldo atual sai dos movimentos válidos">
      <section className="cartao">
        {consulta.isPending ? (
          <p className="carregando">Carregando contas…</p>
        ) : consulta.isError ? (
          <p className="aviso-erro" role="alert">
            {mensagemDe(consulta.error)}
          </p>
        ) : consulta.data.contas.length === 0 ? (
          <p className="suave">{admin ? 'Nenhuma conta ainda. Cadastre a primeira no formulário abaixo.' : 'Nenhuma conta cadastrada.'}</p>
        ) : (
          <TabelaContas contas={consulta.data.contas} editar={admin ? setEmEdicao : undefined} />
        )}
      </section>
      {admin && <FormularioConta key={emEdicao ? `${emEdicao.id}:${emEdicao.versao}` : `nova:${formulario}`} conta={emEdicao ?? undefined} aoConcluir={concluir} />}
    </Moldura>
  );
}

// ---------------------------------------------------------------------------
// Painel financeiro
// ---------------------------------------------------------------------------

function TabelaFluxo({ titulo, explicacao, fluxo, teste }: { titulo: string; explicacao: string; fluxo: FluxoDoMes[]; teste: string }) {
  return (
    <section className="cartao" aria-labelledby={`titulo-${teste}`} data-testid={teste}>
      <h2 id={`titulo-${teste}`}>{titulo}</h2>
      <p className="suave" style={{ marginBottom: 12 }}>
        {explicacao}
      </p>
      {fluxo.length === 0 ? (
        <p className="suave">Nada no período.</p>
      ) : (
        <div className="tabela-rolagem">
          <table>
            <thead>
              <tr>
                <th>Mês</th>
                <th className="numero">A receber</th>
                <th className="numero">A pagar</th>
                <th className="numero">Líquido</th>
              </tr>
            </thead>
            <tbody>
              {fluxo.map((f) => (
                <tr key={f.mes}>
                  <td>{formatarMes(f.mes)}</td>
                  <td className="numero">{formatarCentavos(f.receberCentavos)}</td>
                  <td className="numero">{formatarCentavos(f.pagarCentavos)}</td>
                  <td className="numero forte">{formatarDiferenca(BigInt(f.receberCentavos) - BigInt(f.pagarCentavos))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function FinanceiroPainel() {
  const { empresa } = useEmpresa();
  const [parametros, setParametros] = useSearchParams();
  const obra = parametros.get('obra') ?? '';
  const inicio = parametros.get('inicio') ?? '';
  const fim = parametros.get('fim') ?? '';
  const obras = useQuery({ queryKey: ['obras', empresa.id], queryFn: () => api.obras(empresa.id) });
  const consulta = useQuery({
    queryKey: ['painel-financeiro', empresa.id, obra, inicio, fim],
    queryFn: () => api.painelFinanceiro(empresa.id, { obra, inicio, fim }),
    staleTime: 0,
  });

  function filtrar(campo: string, valor: string) {
    const novos = new URLSearchParams(parametros);
    if (valor) novos.set(campo, valor);
    else novos.delete(campo);
    setParametros(novos);
  }
  const p = consulta.data;

  return (
    <Moldura titulo="Financeiro" subtitulo={`Contas a pagar, a receber e caixa de ${empresa.nome}`}>
      <section className="cartao">
        <div className="grade-campos">
          <div className="campo">
            <label htmlFor="pf-obra">Obra</label>
            <select id="pf-obra" value={obra} onChange={(e) => filtrar('obra', e.target.value)}>
              <option value="">Toda a empresa</option>
              {obras.data?.obras.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.nome}
                </option>
              ))}
            </select>
          </div>
          <div className="campo">
            <label htmlFor="pf-inicio">Período: de</label>
            <input id="pf-inicio" type="date" value={inicio} onChange={(e) => filtrar('inicio', e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="pf-fim">até</label>
            <input id="pf-fim" type="date" value={fim} onChange={(e) => filtrar('fim', e.target.value)} />
          </div>
        </div>
        <p className="suave" style={{ marginTop: 12 }}>
          O período filtra os vencimentos (previsto) e as datas das baixas (realizado). Saldos das contas e medidas acumuladas não dependem dele.
        </p>
      </section>

      {consulta.isPending ? (
        <p className="carregando">Carregando painel…</p>
      ) : consulta.isError || !p ? (
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      ) : (
        <>
          <section className="indicadores" aria-label="Contas a pagar e a receber">
            <div className="indicador indicador-destaque">
              <span className="indicador-valor menor" data-testid="pagar-aberto">
                {formatarCentavos(p.pagar.abertoCentavos)}
              </span>
              <span className="indicador-rotulo">A pagar em aberto</span>
              <span className="suave" data-testid="pagar-vencido">
                Vencido: {formatarCentavos(p.pagar.vencidoCentavos)}
              </span>
            </div>
            <div className="indicador">
              <span className="indicador-valor menor" data-testid="pagar-realizado">
                {formatarCentavos(p.pagar.realizadoCentavos)}
              </span>
              <span className="indicador-rotulo">Pagamentos realizados</span>
            </div>
            <div className="indicador indicador-destaque">
              <span className="indicador-valor menor" data-testid="receber-aberto">
                {formatarCentavos(p.receber.abertoCentavos)}
              </span>
              <span className="indicador-rotulo">A receber em aberto</span>
              <span className="suave" data-testid="receber-vencido">
                Vencido: {formatarCentavos(p.receber.vencidoCentavos)}
              </span>
            </div>
            <div className="indicador">
              <span className="indicador-valor menor" data-testid="receber-realizado">
                {formatarCentavos(p.receber.realizadoCentavos)}
              </span>
              <span className="indicador-rotulo">Recebimentos realizados</span>
            </div>
            <div className="indicador">
              <span className="indicador-valor menor" data-testid="saldo-contas">
                {formatarCentavos(p.saldoTotalContasCentavos)}
              </span>
              <span className="indicador-rotulo">Saldo das contas</span>
            </div>
          </section>

          <section className="cartao" aria-labelledby="titulo-medidas" data-testid="medidas">
            <h2 id="titulo-medidas">Da previsão ao pagamento{p.filtros.obraNome ? ` — ${p.filtros.obraNome}` : ''}</h2>
            <p className="suave" style={{ marginBottom: 12 }}>
              São quatro estágios da mesma despesa, não quatro despesas: o pedido realiza parte do orçamento, o documento
              formaliza o pedido e o pagamento quita o documento. Por isso os valores não são somados.
            </p>
            <div className="tabela-rolagem">
              <table>
                <thead>
                  <tr>
                    <th>Estágio</th>
                    <th>O que mede</th>
                    <th className="numero">Valor acumulado</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <strong>Orçamento</strong>
                    </td>
                    <td>Revisões vigentes dos orçamentos</td>
                    <td className="numero" data-testid="medida-orcamento">
                      {formatarCentavos(p.medidas.orcamentoCentavos)}
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <strong>Compras contratadas</strong>
                    </td>
                    <td>Pedidos de compra não cancelados</td>
                    <td className="numero" data-testid="medida-compras">
                      {formatarCentavos(p.medidas.comprasContratadasCentavos)}
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <strong>Despesas documentadas</strong>
                    </td>
                    <td>Documentos a pagar não cancelados</td>
                    <td className="numero" data-testid="medida-documentadas">
                      {formatarCentavos(p.medidas.despesasDocumentadasCentavos)}
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <strong>Pagamentos</strong>
                    </td>
                    <td>Baixas válidas de documentos a pagar</td>
                    <td className="numero" data-testid="medida-pagamentos">
                      {formatarCentavos(p.medidas.pagamentosCentavos)}
                    </td>
                  </tr>
                  <tr className="comp-forte">
                    <td>Saldo a pagar</td>
                    <td>Despesas documentadas menos pagamentos</td>
                    <td className="numero" data-testid="medida-saldo">
                      {formatarCentavos(p.medidas.saldoAPagarCentavos)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <div className="duas-colunas">
            <TabelaFluxo
              titulo="Fluxo previsto"
              explicacao="Saldo pendente das parcelas, pelo mês de vencimento."
              fluxo={p.fluxoPrevisto}
              teste="fluxo-previsto"
            />
            <TabelaFluxo
              titulo="Fluxo realizado"
              explicacao="Baixas válidas, pelo mês em que aconteceram. Saldo inicial de conta não entra."
              fluxo={p.fluxoRealizado}
              teste="fluxo-realizado"
            />
          </div>

          <section className="cartao" aria-labelledby="titulo-contas-painel">
            <h2 id="titulo-contas-painel">Saldos das contas</h2>
            {p.contas.length === 0 ? <p className="suave">Nenhuma conta cadastrada.</p> : <TabelaContas contas={p.contas} />}
          </section>
        </>
      )}
    </Moldura>
  );
}
