import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatarCentavos,
  quantidadeDigitada,
  quantidadeParaTexto,
  ROTULO_STATUS_SOLICITACAO,
  type OrcamentoDetalhe,
  type SolicitacaoDetalhe,
  type StatusSolicitacao,
} from '@gestao-obras/contracts';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarDataHora } from '../formato';

export function EtiquetaSolicitacao({ status }: { status: StatusSolicitacao }) {
  const classe = status === 'ABERTA' ? 'etiqueta-rascunho' : status === 'COTACAO_SELECIONADA' ? 'etiqueta-vigente' : '';
  return <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_SOLICITACAO[status]}</span>;
}

export function ComprasLista() {
  const { empresa } = useEmpresa();
  const consulta = useQuery({ queryKey: ['solicitacoes', empresa.id], queryFn: () => api.solicitacoes(empresa.id) });
  const base = `/e/${empresa.id}/compras`;

  if (consulta.isPending) return <p className="carregando">Carregando solicitações…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </div>
    );
  }
  const { solicitacoes, papel } = consulta.data;
  const admin = papel === 'ADMIN';

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>Compras</h1>
          <p className="suave">Solicitações de compra e cotações de {empresa.nome}</p>
        </div>
        {admin && (
          <Link className="botao" to={`${base}/nova`}>
            Nova solicitação
          </Link>
        )}
      </div>

      {solicitacoes.length === 0 ? (
        <section className="cartao vazio">
          <h2>Nenhuma solicitação de compra</h2>
          <p className="suave">
            A solicitação parte do orçamento aprovado da obra e reúne as cotações dos fornecedores.
          </p>
          {admin && (
            <Link className="botao" to={`${base}/nova`}>
              Criar solicitação
            </Link>
          )}
        </section>
      ) : (
        <section className="cartao">
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Solicitação</th>
                  <th>Obra</th>
                  <th>Situação</th>
                  <th className="numero">Orçado</th>
                  <th className="numero">Cotações</th>
                  <th>Criada em</th>
                </tr>
              </thead>
              <tbody>
                {solicitacoes.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <strong>{s.numero}</strong>
                    </td>
                    <td>
                      <Link to={`${base}/${s.id}`}>{s.titulo}</Link>
                      <div className="suave">Orçamento, revisão {s.orcamentoRevisao}</div>
                    </td>
                    <td>{s.obraNome}</td>
                    <td>
                      <EtiquetaSolicitacao status={s.status} />
                    </td>
                    <td className="numero">{formatarCentavos(s.totalReferenciaCentavos)}</td>
                    <td className="numero">{s.quantidadeCotacoes}</td>
                    <td>{formatarDataHora(s.criadoEm)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Formulário da solicitação (criação e edição)
// ---------------------------------------------------------------------------

interface PropsFormulario {
  obraId: string;
  orcamento: OrcamentoDetalhe;
  /** Presente na edição. */
  solicitacao?: SolicitacaoDetalhe;
}

function FormularioSolicitacao({ obraId, orcamento, solicitacao }: PropsFormulario) {
  const { empresa } = useEmpresa();
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const itensOrcamento = orcamento.etapas.flatMap((etapa) => etapa.itens.map((item) => ({ ...item, etapaNome: etapa.nome })));
  const itensTravados = (solicitacao?.quantidadeCotacoes ?? 0) > 0;

  const [titulo, setTitulo] = useState(solicitacao?.titulo ?? '');
  const [dataNecessidade, setDataNecessidade] = useState(solicitacao?.dataNecessidade ?? '');
  const [observacoes, setObservacoes] = useState(solicitacao?.observacoes ?? '');
  const [quantidades, setQuantidades] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      itensOrcamento.map((item) => {
        const pedido = solicitacao?.itens.find((i) => i.orcamentoItemId === item.id);
        return [item.id, quantidadeParaTexto(pedido?.quantidade ?? item.quantidade)];
      }),
    ),
  );
  const [marcados, setMarcados] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(itensOrcamento.map((item) => [item.id, solicitacao ? solicitacao.itens.some((i) => i.orcamentoItemId === item.id) : false])),
  );
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  function montarItens() {
    const itens = [];
    for (const item of itensOrcamento) {
      if (!marcados[item.id]) continue;
      const quantidade = quantidadeDigitada(quantidades[item.id] ?? '');
      if (!quantidade) return { erro: `Quantidade inválida em "${item.descricao}". Use um número maior que zero, com até quatro casas.` };
      itens.push({ orcamentoItemId: item.id, quantidade });
    }
    if (itens.length === 0) return { erro: 'Marque pelo menos um item do orçamento.' };
    return { itens };
  }

  const salvar = useMutation({
    mutationFn: async () => {
      const montagem = montarItens();
      if (!montagem.itens) throw new Error(montagem.erro);
      const comuns = { titulo, dataNecessidade, observacoes, itens: montagem.itens };
      return solicitacao
        ? api.atualizarSolicitacao(empresa.id, solicitacao.id, { ...comuns, versao: solicitacao.versao })
        : api.criarSolicitacao(empresa.id, obraId, { ...comuns, orcamentoId: orcamento.id });
    },
    onSuccess: async (salva) => {
      consultas.setQueryData(['solicitacao', empresa.id, salva.id], salva);
      await consultas.invalidateQueries({ queryKey: ['solicitacoes', empresa.id] });
      navegar(`/e/${empresa.id}/compras/${salva.id}`);
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const montagem = montarItens();
    setErroLocal(montagem.erro ?? null);
    if (montagem.itens) salvar.mutate();
  }

  return (
    <form className="cartao formulario" onSubmit={enviar}>
      <div className="grade-campos">
        <div className="campo campo-largo">
          <label htmlFor="s-titulo">Título da solicitação</label>
          <input id="s-titulo" required maxLength={160} value={titulo} onChange={(e) => setTitulo(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="s-data">Necessário até (opcional)</label>
          <input id="s-data" type="date" value={dataNecessidade} onChange={(e) => setDataNecessidade(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="s-obs">Observações (opcional)</label>
          <textarea id="s-obs" maxLength={2000} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </div>
      </div>

      <div>
        <h2>Itens do orçamento — revisão {orcamento.revisao}</h2>
        <p className="suave" style={{ marginBottom: 12 }}>
          {itensTravados
            ? 'Esta solicitação já tem cotações: os itens e as quantidades não podem mais mudar.'
            : 'Marque os itens a comprar e ajuste a quantidade solicitada.'}
        </p>
        <div className="tabela-rolagem">
          <table className="orc-tabela">
            <thead>
              <tr>
                <th>Solicitar</th>
                <th>Item</th>
                <th>Etapa</th>
                <th className="numero">Orçado</th>
                <th className="numero">Preço de referência</th>
                <th className="numero">Quantidade solicitada</th>
              </tr>
            </thead>
            <tbody>
              {itensOrcamento.map((item) => (
                <tr key={item.id}>
                  <td>
                    <input
                      type="checkbox"
                      className="marcador"
                      aria-label={`Solicitar ${item.descricao}`}
                      disabled={itensTravados}
                      checked={marcados[item.id] ?? false}
                      onChange={(e) => setMarcados((atual) => ({ ...atual, [item.id]: e.target.checked }))}
                    />
                  </td>
                  <td>{item.descricao}</td>
                  <td>{item.etapaNome}</td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidade)} {item.unidade}
                  </td>
                  <td className="numero">{formatarCentavos(item.precoUnitarioCentavos)}</td>
                  <td>
                    <input
                      className="numero"
                      inputMode="decimal"
                      aria-label={`Quantidade solicitada de ${item.descricao}`}
                      disabled={itensTravados || !marcados[item.id]}
                      value={quantidades[item.id] ?? ''}
                      onChange={(e) => setQuantidades((atual) => ({ ...atual, [item.id]: e.target.value }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {(erroLocal ?? salvar.error) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? (salvar.error instanceof Error ? salvar.error.message : mensagemDe(salvar.error))}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending}>
          {salvar.isPending ? 'Salvando…' : solicitacao ? 'Salvar solicitação' : 'Criar solicitação'}
        </button>
        <Link className="botao botao-secundario" to={solicitacao ? `/e/${empresa.id}/compras/${solicitacao.id}` : `/e/${empresa.id}/compras`}>
          Cancelar
        </Link>
      </div>
    </form>
  );
}

/** Carrega a revisão vigente da obra escolhida e mostra o formulário. */
function NovaParaObra({ obraId }: { obraId: string }) {
  const { empresa } = useEmpresa();
  const revisoes = useQuery({ queryKey: ['orcamentos', empresa.id, obraId], queryFn: () => api.orcamentos(empresa.id, obraId) });
  const vigente = revisoes.data?.revisoes.find((r) => r.vigente);
  const detalhe = useQuery({
    queryKey: ['orcamento', empresa.id, vigente?.id],
    queryFn: () => api.orcamento(empresa.id, vigente?.id ?? ''),
    enabled: Boolean(vigente),
  });

  if (revisoes.isPending || (vigente && detalhe.isPending)) return <p className="carregando">Carregando orçamento da obra…</p>;
  if (revisoes.isError || detalhe.isError) {
    return (
      <p className="aviso-erro" role="alert">
        {mensagemDe(revisoes.error ?? detalhe.error)}
      </p>
    );
  }
  if (!vigente || !detalhe.data) {
    return (
      <section className="cartao vazio">
        <h2>Esta obra ainda não tem orçamento aprovado</h2>
        <p className="suave">A solicitação de compra parte de uma revisão aprovada do orçamento.</p>
        <Link className="botao" to={`/e/${empresa.id}/obras/${obraId}/orcamento`}>
          Abrir orçamento da obra
        </Link>
      </section>
    );
  }
  return <FormularioSolicitacao key={detalhe.data.id} obraId={obraId} orcamento={detalhe.data} />;
}

export function SolicitacaoNova() {
  const { empresa } = useEmpresa();
  const [parametros, setParametros] = useSearchParams();
  const obras = useQuery({ queryKey: ['obras', empresa.id], queryFn: () => api.obras(empresa.id) });
  const obraId = parametros.get('obra') ?? '';

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={`/e/${empresa.id}/compras`}>← Compras</Link>
          </p>
          <h1>Nova solicitação de compra</h1>
        </div>
      </div>

      <section className="cartao">
        <div className="campo">
          <label htmlFor="s-obra">Obra</label>
          <select id="s-obra" value={obraId} onChange={(e) => setParametros(e.target.value ? { obra: e.target.value } : {})}>
            <option value="">Selecione a obra…</option>
            {obras.data?.obras.map((o) => (
              <option key={o.id} value={o.id}>
                {o.nome}
              </option>
            ))}
          </select>
          {obras.isError && <span className="erro-campo">{mensagemDe(obras.error)}</span>}
        </div>
      </section>

      {obraId && <NovaParaObra key={obraId} obraId={obraId} />}
    </div>
  );
}

export function SolicitacaoEditar() {
  const { empresa } = useEmpresa();
  const { solicitacaoId = '' } = useParams();
  const solicitacao = useQuery({
    queryKey: ['solicitacao', empresa.id, solicitacaoId],
    queryFn: () => api.solicitacao(empresa.id, solicitacaoId),
    staleTime: 0,
  });
  const orcamentoId = solicitacao.data?.orcamento.id;
  // A edição usa sempre a revisão em que a solicitação se baseou, mesmo que não seja mais a vigente.
  const orcamento = useQuery({
    queryKey: ['orcamento', empresa.id, orcamentoId],
    queryFn: () => api.orcamento(empresa.id, orcamentoId ?? ''),
    enabled: Boolean(orcamentoId),
  });

  if (solicitacao.isPending || orcamento.isPending) return <p className="carregando">Carregando solicitação…</p>;
  if (solicitacao.isError || orcamento.isError) {
    return (
      <div className="pagina">
        <p className="aviso-erro" role="alert">
          {mensagemDe(solicitacao.error ?? orcamento.error)}
        </p>
      </div>
    );
  }
  const sol = solicitacao.data;

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={`/e/${empresa.id}/compras/${sol.id}`}>← Solicitação nº {sol.numero}</Link>
          </p>
          <h1>Editar solicitação</h1>
          <p className="suave">{sol.obraNome}</p>
        </div>
      </div>
      <FormularioSolicitacao key={`${sol.id}:${sol.versao}`} obraId={sol.obraId} orcamento={orcamento.data} solicitacao={sol} />
    </div>
  );
}
