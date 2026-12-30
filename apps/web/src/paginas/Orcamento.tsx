import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  centavosParaTexto,
  formatarCentavos,
  quantidadeDigitada,
  quantidadeParaTexto,
  reaisParaCentavos,
  ROTULO_STATUS_ORCAMENTO,
  somar,
  totalDoItem,
  type OrcamentoDetalhe,
  type OrcamentoResumo,
  type OrcamentoSalvar,
  type StatusOrcamento,
} from '@gestao-obras/contracts';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarDataHora } from '../formato';

const chaveLista = (empresaId: string, obraId: string) => ['orcamentos', empresaId, obraId] as const;
const chaveDetalhe = (empresaId: string, id: string) => ['orcamento', empresaId, id] as const;

function EtiquetaStatus({ status }: { status: StatusOrcamento }) {
  const classe = status === 'APROVADO' ? 'etiqueta-vigente' : status === 'RASCUNHO' ? 'etiqueta-rascunho' : '';
  return <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_ORCAMENTO[status]}</span>;
}

// ---------------------------------------------------------------------------
// Edição do rascunho
// ---------------------------------------------------------------------------

interface ItemEdicao {
  chave: string;
  descricao: string;
  unidade: string;
  quantidade: string;
  preco: string;
}

interface EtapaEdicao {
  chave: string;
  nome: string;
  itens: ItemEdicao[];
}

const novaChave = () => crypto.randomUUID();
const itemVazio = (): ItemEdicao => ({ chave: novaChave(), descricao: '', unidade: '', quantidade: '', preco: '' });
const etapaVazia = (): EtapaEdicao => ({ chave: novaChave(), nome: '', itens: [itemVazio()] });

const paraEdicao = (orc: OrcamentoDetalhe): EtapaEdicao[] =>
  orc.etapas.map((etapa) => ({
    chave: etapa.id,
    nome: etapa.nome,
    itens: etapa.itens.map((item) => ({
      chave: item.id,
      descricao: item.descricao,
      unidade: item.unidade,
      quantidade: quantidadeParaTexto(item.quantidade),
      preco: centavosParaTexto(item.precoUnitarioCentavos),
    })),
  }));

/** Total do item a partir do que está digitado; null enquanto quantidade ou preço não forem válidos. */
function totalDigitado(item: ItemEdicao): bigint | null {
  const quantidade = quantidadeDigitada(item.quantidade);
  const preco = reaisParaCentavos(item.preco);
  return quantidade && preco ? totalDoItem(quantidade, preco) : null;
}

const conteudo = (etapas: EtapaEdicao[]) =>
  JSON.stringify(etapas.map((e) => [e.nome, e.itens.map((i) => [i.descricao, i.unidade, i.quantidade, i.preco])]));

type Montagem = { ok: true; etapas: OrcamentoSalvar['etapas'] } | { ok: false; mensagem: string };

/** Converte o que foi digitado para o contrato da API, apontando o primeiro campo incorreto. */
function montar(etapas: EtapaEdicao[]): Montagem {
  const saida: OrcamentoSalvar['etapas'] = [];
  for (const [e, etapa] of etapas.entries()) {
    if (!etapa.nome.trim()) return { ok: false, mensagem: `Informe o nome da etapa ${e + 1}.` };
    const itens: OrcamentoSalvar['etapas'][number]['itens'] = [];
    for (const [i, item] of etapa.itens.entries()) {
      const onde = `item ${i + 1} da etapa ${e + 1}`;
      if (!item.descricao.trim()) return { ok: false, mensagem: `Informe a descrição do ${onde}.` };
      if (!item.unidade.trim()) return { ok: false, mensagem: `Informe a unidade do ${onde}.` };
      const quantidade = quantidadeDigitada(item.quantidade);
      if (!quantidade) {
        return { ok: false, mensagem: `Quantidade inválida no ${onde}. Use um número maior que zero, com até quatro casas.` };
      }
      const preco = reaisParaCentavos(item.preco);
      if (!preco) return { ok: false, mensagem: `Preço unitário inválido no ${onde}. Exemplo: 100,01.` };
      itens.push({ descricao: item.descricao, unidade: item.unidade, quantidade, precoUnitarioCentavos: preco });
    }
    saida.push({ nome: etapa.nome, itens });
  }
  return { ok: true, etapas: saida };
}

interface PropsEditor {
  orc: OrcamentoDetalhe;
  obraId: string;
  /** Verdadeiro logo após um salvamento: o editor é recriado a cada versão, então o aviso vem de fora. */
  recemSalvo: boolean;
  aoSalvar: (versao: number) => void;
}

function Editor({ orc, obraId, recemSalvo, aoSalvar }: PropsEditor) {
  const { empresa } = useEmpresa();
  const consultas = useQueryClient();
  const [etapas, setEtapas] = useState<EtapaEdicao[]>(() => paraEdicao(orc));
  const [original] = useState(() => conteudo(paraEdicao(orc)));
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const alterado = conteudo(etapas) !== original;

  const alterarEtapa = (indice: number, mudanca: (etapa: EtapaEdicao) => EtapaEdicao) =>
    setEtapas((atual) => atual.map((etapa, i) => (i === indice ? mudanca(etapa) : etapa)));

  const alterarItem = (e: number, i: number, campo: keyof Omit<ItemEdicao, 'chave'>, valor: string) =>
    alterarEtapa(e, (etapa) => ({
      ...etapa,
      itens: etapa.itens.map((item, indice) => (indice === i ? { ...item, [campo]: valor } : item)),
    }));

  const mover = (indice: number, passo: -1 | 1) =>
    setEtapas((atual) => {
      const destino = indice + passo;
      if (destino < 0 || destino >= atual.length) return atual;
      const copia = [...atual];
      const [etapa] = copia.splice(indice, 1);
      if (etapa) copia.splice(destino, 0, etapa);
      return copia;
    });

  function aoConcluir(salvo: OrcamentoDetalhe) {
    consultas.setQueryData(chaveDetalhe(empresa.id, salvo.id), salvo);
    void consultas.invalidateQueries({ queryKey: chaveLista(empresa.id, obraId) });
    // Solicitações de compra mostram se a revisão em que se basearam ainda é a vigente.
    void consultas.invalidateQueries({ queryKey: ['solicitacao', empresa.id] });
  }

  async function salvarNoServidor(): Promise<OrcamentoDetalhe> {
    const montagem = montar(etapas);
    if (!montagem.ok) throw new Error(montagem.mensagem);
    return api.salvarOrcamento(empresa.id, orc.id, { versao: orc.versao, etapas: montagem.etapas });
  }

  const salvar = useMutation({
    mutationFn: salvarNoServidor,
    onSuccess: (salvo) => {
      aoSalvar(salvo.versao);
      aoConcluir(salvo);
    },
  });

  // Aprovar grava antes as alterações pendentes, para que o aprovado seja o que está na tela.
  const aprovar = useMutation({
    mutationFn: async () => {
      const base = alterado ? await salvarNoServidor() : orc;
      try {
        return await api.aprovarOrcamento(empresa.id, base.id, base.versao);
      } catch (erro) {
        if (base !== orc) aoConcluir(base);
        throw erro;
      }
    },
    onSuccess: aoConcluir,
  });

  const ocupado = salvar.isPending || aprovar.isPending;
  const falha = salvar.error ?? aprovar.error;
  const totais = etapas.map((etapa) => etapa.itens.map(totalDigitado));
  const totalGeral = somar(totais.flat().filter((t): t is bigint => t !== null));

  function executar(acao: () => void) {
    const montagem = montar(etapas);
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    salvar.reset();
    aprovar.reset();
    if (montagem.ok) acao();
  }

  return (
    <section className="cartao" aria-labelledby="titulo-revisao">
      <div className="titulo-pagina" style={{ marginBottom: 16 }}>
        <div>
          <h2 id="titulo-revisao">Revisão {orc.revisao} — em edição</h2>
          <p className="suave">
            {orc.baseadoEmRevisao ? `Baseada na revisão ${orc.baseadoEmRevisao}. ` : ''}
            Enquanto for rascunho, não altera o orçamento vigente.
          </p>
        </div>
        <EtiquetaStatus status={orc.status} />
      </div>

      <div className="orc-etapas">
        {etapas.map((etapa, e) => {
          const subtotal = somar((totais[e] ?? []).filter((t): t is bigint => t !== null));
          return (
            <fieldset key={etapa.chave} className="orc-etapa">
              <legend>Etapa {e + 1}</legend>
              <div className="orc-etapa-topo">
                <div className="campo" style={{ flex: 1 }}>
                  <label htmlFor={`etapa-${etapa.chave}`}>Nome da etapa {e + 1}</label>
                  <input
                    id={`etapa-${etapa.chave}`}
                    maxLength={120}
                    value={etapa.nome}
                    onChange={(ev) => alterarEtapa(e, (atual) => ({ ...atual, nome: ev.target.value }))}
                  />
                </div>
                <div className="acoes">
                  <button
                    className="botao botao-secundario botao-pequeno"
                    type="button"
                    disabled={e === 0}
                    onClick={() => mover(e, -1)}
                    aria-label={`Subir etapa ${e + 1}`}
                  >
                    ↑
                  </button>
                  <button
                    className="botao botao-secundario botao-pequeno"
                    type="button"
                    disabled={e === etapas.length - 1}
                    onClick={() => mover(e, 1)}
                    aria-label={`Descer etapa ${e + 1}`}
                  >
                    ↓
                  </button>
                  <button
                    className="botao botao-secundario botao-pequeno"
                    type="button"
                    onClick={() => setEtapas((atual) => atual.filter((_, i) => i !== e))}
                    aria-label={`Remover etapa ${e + 1}`}
                  >
                    Remover etapa
                  </button>
                </div>
              </div>

              <div className="tabela-rolagem">
                <table className="orc-tabela">
                  <thead>
                    <tr>
                      <th>Descrição</th>
                      <th>Unidade</th>
                      <th className="numero">Quantidade</th>
                      <th className="numero">Preço unitário (R$)</th>
                      <th className="numero">Total</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {etapa.itens.map((item, i) => {
                      const rotulo = `do item ${i + 1} da etapa ${e + 1}`;
                      const total = totais[e]?.[i] ?? null;
                      return (
                        <tr key={item.chave}>
                          <td>
                            <input
                              aria-label={`Descrição ${rotulo}`}
                              maxLength={200}
                              value={item.descricao}
                              onChange={(ev) => alterarItem(e, i, 'descricao', ev.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              className="curto"
                              aria-label={`Unidade ${rotulo}`}
                              maxLength={20}
                              value={item.unidade}
                              onChange={(ev) => alterarItem(e, i, 'unidade', ev.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              className="numero"
                              inputMode="decimal"
                              placeholder="0,0000"
                              aria-label={`Quantidade ${rotulo}`}
                              value={item.quantidade}
                              onChange={(ev) => alterarItem(e, i, 'quantidade', ev.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              className="numero"
                              inputMode="decimal"
                              placeholder="0,00"
                              aria-label={`Preço unitário ${rotulo}`}
                              value={item.preco}
                              onChange={(ev) => alterarItem(e, i, 'preco', ev.target.value)}
                            />
                          </td>
                          <td className="numero" data-testid={`total-item-${e + 1}-${i + 1}`}>
                            {total === null ? '—' : formatarCentavos(total)}
                          </td>
                          <td>
                            <button
                              className="botao botao-secundario botao-pequeno"
                              type="button"
                              aria-label={`Remover item ${i + 1} da etapa ${e + 1}`}
                              onClick={() =>
                                alterarEtapa(e, (atual) => ({ ...atual, itens: atual.itens.filter((_, k) => k !== i) }))
                              }
                            >
                              Remover
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={4}>
                        <button
                          className="botao botao-secundario botao-pequeno"
                          type="button"
                          aria-label={`Adicionar item na etapa ${e + 1}`}
                          onClick={() => alterarEtapa(e, (atual) => ({ ...atual, itens: [...atual.itens, itemVazio()] }))}
                        >
                          Adicionar item
                        </button>
                        <span className="orc-subtotal-rotulo">Subtotal da etapa</span>
                      </td>
                      <td className="numero forte" data-testid={`subtotal-etapa-${e + 1}`}>
                        {formatarCentavos(subtotal)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </fieldset>
          );
        })}
      </div>

      <div className="orc-rodape">
        <button
          className="botao botao-secundario"
          type="button"
          onClick={() => setEtapas((atual) => [...atual, etapaVazia()])}
        >
          Adicionar etapa
        </button>
        <p className="orc-total">
          Total do orçamento <strong data-testid="total-orcamento">{formatarCentavos(totalGeral)}</strong>
        </p>
      </div>

      {(erroLocal ?? falha) && (
        <p className="aviso-erro" role="alert" style={{ marginTop: 16 }}>
          {erroLocal ?? (falha instanceof Error ? falha.message : mensagemDe(falha))}
        </p>
      )}
      {recemSalvo && !alterado && !erroLocal && !falha && (
        <p className="aviso-sucesso" role="status" style={{ marginTop: 16 }}>
          Rascunho salvo.
        </p>
      )}

      <div className="acoes" style={{ marginTop: 16 }}>
        <button className="botao" type="button" disabled={ocupado} onClick={() => executar(() => salvar.mutate())}>
          {salvar.isPending ? 'Salvando…' : 'Salvar rascunho'}
        </button>
        <button
          className="botao botao-secundario"
          type="button"
          disabled={ocupado}
          onClick={() => executar(() => aprovar.mutate())}
        >
          {aprovar.isPending ? 'Aprovando…' : 'Aprovar revisão'}
        </button>
        {alterado && <span className="suave">Há alterações não salvas.</span>}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Leitura de uma revisão
// ---------------------------------------------------------------------------

function Leitura({ orc }: { orc: OrcamentoDetalhe }) {
  return (
    <section className="cartao" aria-labelledby="titulo-revisao">
      <div className="titulo-pagina" style={{ marginBottom: 16 }}>
        <div>
          <h2 id="titulo-revisao">Revisão {orc.revisao}</h2>
          <p className="suave">
            {orc.aprovadoPorNome && orc.aprovadoEm
              ? `Aprovada por ${orc.aprovadoPorNome} em ${formatarDataHora(orc.aprovadoEm)}.`
              : 'Rascunho ainda não aprovado.'}
            {orc.substituidoEm ? ` Substituída em ${formatarDataHora(orc.substituidoEm)}.` : ''}
            {orc.status !== 'RASCUNHO' ? ' Esta revisão não pode ser alterada.' : ''}
          </p>
        </div>
        <EtiquetaStatus status={orc.status} />
      </div>

      {orc.etapas.length === 0 ? (
        <p className="suave">Esta revisão ainda não tem etapas.</p>
      ) : (
        <div className="orc-etapas">
          {orc.etapas.map((etapa) => (
            <div key={etapa.id} className="orc-etapa">
              <h3>
                {etapa.ordem}. {etapa.nome}
              </h3>
              <div className="tabela-rolagem">
                <table className="orc-tabela">
                  <thead>
                    <tr>
                      <th>Descrição</th>
                      <th>Unidade</th>
                      <th className="numero">Quantidade</th>
                      <th className="numero">Preço unitário</th>
                      <th className="numero">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {etapa.itens.map((item) => (
                      <tr key={item.id}>
                        <td>{item.descricao}</td>
                        <td>{item.unidade}</td>
                        <td className="numero">{quantidadeParaTexto(item.quantidade)}</td>
                        <td className="numero">{formatarCentavos(item.precoUnitarioCentavos)}</td>
                        <td className="numero">{formatarCentavos(item.totalCentavos)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={4}>
                        <span className="orc-subtotal-rotulo">Subtotal da etapa</span>
                      </td>
                      <td className="numero forte">{formatarCentavos(etapa.subtotalCentavos)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="orc-rodape">
        <span />
        <p className="orc-total">
          Total do orçamento <strong data-testid="total-orcamento">{formatarCentavos(orc.totalCentavos)}</strong>
        </p>
      </div>
    </section>
  );
}

function Revisao({ id, obraId, admin }: { id: string; obraId: string; admin: boolean }) {
  const { empresa } = useEmpresa();
  const consulta = useQuery({ queryKey: chaveDetalhe(empresa.id, id), queryFn: () => api.orcamento(empresa.id, id) });
  const [versaoSalva, setVersaoSalva] = useState<number | null>(null);

  if (consulta.isPending) return <p className="carregando">Carregando revisão…</p>;
  if (consulta.isError) {
    return (
      <p className="aviso-erro" role="alert">
        {mensagemDe(consulta.error)}
      </p>
    );
  }
  const orc = consulta.data;
  // A chave recria o editor quando o servidor devolve uma nova versão.
  return orc.status === 'RASCUNHO' && admin ? (
    <Editor
      key={`${orc.id}:${orc.versao}`}
      orc={orc}
      obraId={obraId}
      recemSalvo={versaoSalva === orc.versao}
      aoSalvar={setVersaoSalva}
    />
  ) : (
    <Leitura orc={orc} />
  );
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

function Historico({ revisoes, selecionada, abrir }: { revisoes: OrcamentoResumo[]; selecionada?: string; abrir: (id: string) => void }) {
  return (
    <section className="cartao" aria-labelledby="titulo-historico">
      <h2 id="titulo-historico">Histórico de revisões</h2>
      <div className="tabela-rolagem">
        <table>
          <thead>
            <tr>
              <th>Revisão</th>
              <th>Situação</th>
              <th className="numero">Total</th>
              <th>Aprovação</th>
              <th>Origem</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {revisoes.map((revisao) => (
              <tr key={revisao.id} data-testid={`revisao-${revisao.revisao}`}>
                <td>
                  <strong>Revisão {revisao.revisao}</strong>
                </td>
                <td>
                  <EtiquetaStatus status={revisao.status} />
                </td>
                <td className="numero">{formatarCentavos(revisao.totalCentavos)}</td>
                <td>
                  {revisao.aprovadoPorNome && revisao.aprovadoEm
                    ? `${revisao.aprovadoPorNome}, ${formatarDataHora(revisao.aprovadoEm)}`
                    : '—'}
                </td>
                <td>{revisao.baseadoEmRevisao ? `Revisão ${revisao.baseadoEmRevisao}` : '—'}</td>
                <td>
                  {revisao.id === selecionada ? (
                    <span className="suave">Aberta</span>
                  ) : (
                    <button
                      className="botao botao-secundario botao-pequeno"
                      type="button"
                      onClick={() => abrir(revisao.id)}
                      aria-label={`Abrir revisão ${revisao.revisao}`}
                    >
                      Abrir
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function OrcamentoPagina() {
  const { empresa } = useEmpresa();
  const { obraId = '' } = useParams();
  const [parametros, setParametros] = useSearchParams();
  const consultas = useQueryClient();
  const base = `/e/${empresa.id}/obras/${obraId}`;

  const lista = useQuery({ queryKey: chaveLista(empresa.id, obraId), queryFn: () => api.orcamentos(empresa.id, obraId) });

  const criar = useMutation({
    mutationFn: () => api.criarOrcamento(empresa.id, obraId),
    onSuccess: async (novo) => {
      consultas.setQueryData(chaveDetalhe(empresa.id, novo.id), novo);
      await consultas.invalidateQueries({ queryKey: chaveLista(empresa.id, obraId) });
      setParametros({ rev: novo.id });
    },
  });

  if (lista.isPending) return <p className="carregando">Carregando orçamento…</p>;
  if (lista.isError) {
    return (
      <div className="pagina">
        <section className="cartao vazio">
          <h1>Não foi possível abrir o orçamento</h1>
          <p className="suave">{mensagemDe(lista.error)}</p>
          <Link className="botao" to={`/e/${empresa.id}/obras`}>
            Voltar para obras
          </Link>
        </section>
      </div>
    );
  }

  const { obra, papel, revisoes } = lista.data;
  const admin = papel === 'ADMIN';
  const rascunho = revisoes.find((r) => r.status === 'RASCUNHO');
  const vigente = revisoes.find((r) => r.vigente);
  const pedida = revisoes.find((r) => r.id === parametros.get('rev'));
  const selecionada = pedida ?? (admin ? rascunho : undefined) ?? vigente ?? revisoes[0];

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={base}>← {obra.nome}</Link>
          </p>
          <h1>Orçamento</h1>
          <p className="suave">
            {vigente
              ? `Vigente: revisão ${vigente.revisao}, ${formatarCentavos(vigente.totalCentavos)}.`
              : 'Ainda não há orçamento aprovado para esta obra.'}
          </p>
        </div>
        {admin && revisoes.length > 0 && !rascunho && (
          <button className="botao" type="button" disabled={criar.isPending} onClick={() => criar.mutate()}>
            {criar.isPending ? 'Criando…' : 'Nova revisão'}
          </button>
        )}
      </div>

      {criar.isError && (
        <p className="aviso-erro" role="alert">
          {mensagemDe(criar.error)}
        </p>
      )}

      {revisoes.length === 0 ? (
        <section className="cartao vazio">
          <h2>Esta obra ainda não tem orçamento</h2>
          <p className="suave">
            {admin
              ? 'Crie o orçamento, organize as etapas e os itens e aprove quando estiver pronto.'
              : 'Um administrador da empresa precisa criar o orçamento.'}
          </p>
          {admin && (
            <button className="botao" type="button" disabled={criar.isPending} onClick={() => criar.mutate()}>
              {criar.isPending ? 'Criando…' : 'Criar orçamento'}
            </button>
          )}
        </section>
      ) : (
        <>
          {selecionada && <Revisao key={selecionada.id} id={selecionada.id} obraId={obraId} admin={admin} />}
          <Historico revisoes={revisoes} selecionada={selecionada?.id} abrir={(id) => setParametros({ rev: id })} />
        </>
      )}
    </div>
  );
}
