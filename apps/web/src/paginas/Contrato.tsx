import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  centavosParaTexto,
  formatarCentavos,
  formatarDiferenca,
  quantidadeDigitada,
  quantidadeParaDecimilesimos,
  quantidadeParaTexto,
  reaisParaCentavos,
  ROTULO_STATUS_ADITIVO,
  ROTULO_STATUS_CONTRATO,
  ROTULO_STATUS_DOCUMENTO,
  ROTULO_STATUS_MEDICAO,
  valorAcumulado,
  valorDoItemNaMedicao,
  type Aditivo,
  type ContratoDetalhe,
  type ContratoItem,
  type Medicao,
  type StatusContrato,
} from '@gestao-obras/contracts';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { formatarData, formatarDataHora } from '../formato';
import { FormularioDocumento } from './Financeiro';

const textoDoErro = (erro: unknown) => (erro instanceof ErroApi || !(erro instanceof Error) ? mensagemDe(erro) : erro.message);
const novaChave = () => crypto.randomUUID();

function EtiquetaContrato({ status }: { status: StatusContrato }) {
  const classe = status === 'ATIVO' ? 'etiqueta-vigente' : status === 'RASCUNHO' ? 'etiqueta-rascunho' : status === 'ENCERRADO' ? 'etiqueta-execucao' : '';
  return <span className={`etiqueta ${classe}`}>{ROTULO_STATUS_CONTRATO[status]}</span>;
}

/** Alteração de quantidade digitada: "20", "+20" ou "-0,5". Vazio = sem alteração. */
function deltaDigitado(texto: string): string | null {
  const limpo = texto.trim().replace(',', '.').replace(/^\+/, '');
  if (!/^-?\d{1,10}(\.\d{1,4})?$/.test(limpo)) return null;
  const negativo = limpo.startsWith('-');
  const absoluto = quantidadeParaDecimilesimos(negativo ? limpo.slice(1) : limpo);
  if (absoluto === 0n) return null;
  return limpo;
}

/** Atualiza o contrato em memória e avisa as telas que dependem dele. */
function useAtualizar() {
  const { empresa } = useEmpresa();
  const consultas = useQueryClient();
  return (novo: ContratoDetalhe) => {
    consultas.setQueryData(['contrato', empresa.id, novo.id], novo);
    void consultas.invalidateQueries({ queryKey: ['contratos', empresa.id] });
  };
}

function Motivo(props: { titulo: string; explicacao: string; rotulo: string; botao: string; executar: (motivo: string) => Promise<ContratoDetalhe>; aoFechar: () => void }) {
  const atualizar = useAtualizar();
  const [motivo, setMotivo] = useState('');
  const acao = useMutation({
    mutationFn: () => props.executar(motivo),
    onSuccess: (novo) => {
      atualizar(novo);
      props.aoFechar();
    },
  });
  return (
    <form
      className="cartao formulario destaque-selecao"
      onSubmit={(evento) => {
        evento.preventDefault();
        acao.mutate();
      }}
      aria-labelledby="titulo-motivo-contrato"
    >
      <h2 id="titulo-motivo-contrato">{props.titulo}</h2>
      <p className="suave">{props.explicacao}</p>
      <div className="campo">
        <label htmlFor="motivo-contrato">{props.rotulo}</label>
        <textarea id="motivo-contrato" required minLength={5} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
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

// ---------------------------------------------------------------------------
// Rascunho do contrato
// ---------------------------------------------------------------------------

interface LinhaItem {
  chave: string;
  descricao: string;
  unidade: string;
  quantidade: string;
  preco: string;
}
const linhaVazia = (): LinhaItem => ({ chave: novaChave(), descricao: '', unidade: '', quantidade: '', preco: '' });

type ItensMontados = { ok: true; itens: { descricao: string; unidade: string; quantidade: string; precoUnitarioCentavos: string }[] } | { ok: false; mensagem: string };

function montarItens(linhas: LinhaItem[]): ItensMontados {
  const itens = [];
  for (const [i, linha] of linhas.entries()) {
    const onde = `item ${i + 1}`;
    if (!linha.descricao.trim()) return { ok: false, mensagem: `Informe a descrição do ${onde}.` };
    if (!linha.unidade.trim()) return { ok: false, mensagem: `Informe a unidade do ${onde}.` };
    const quantidade = quantidadeDigitada(linha.quantidade);
    if (!quantidade) return { ok: false, mensagem: `Quantidade inválida no ${onde}.` };
    const preco = reaisParaCentavos(linha.preco);
    if (!preco) return { ok: false, mensagem: `Preço de venda inválido no ${onde}. Exemplo: 50,00.` };
    itens.push({ descricao: linha.descricao, unidade: linha.unidade, quantidade, precoUnitarioCentavos: preco });
  }
  return { ok: true, itens };
}

function EditorDeItens({ linhas, definir, prefixo }: { linhas: LinhaItem[]; definir: (linhas: LinhaItem[]) => void; prefixo: string }) {
  const alterar = (indice: number, campo: keyof Omit<LinhaItem, 'chave'>, valor: string) =>
    definir(linhas.map((l, i) => (i === indice ? { ...l, [campo]: valor } : l)));
  return (
    <div className="tabela-rolagem">
      <table className="orc-tabela">
        <thead>
          <tr>
            <th>Descrição</th>
            <th>Unidade</th>
            <th className="numero">Quantidade</th>
            <th className="numero">Preço de venda (R$)</th>
            <th className="numero">Total</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {linhas.map((linha, i) => {
            const quantidade = quantidadeDigitada(linha.quantidade);
            const preco = reaisParaCentavos(linha.preco);
            const rotulo = `${prefixo} ${i + 1}`;
            return (
              <tr key={linha.chave}>
                <td>
                  <input aria-label={`Descrição do ${rotulo}`} maxLength={200} value={linha.descricao} onChange={(e) => alterar(i, 'descricao', e.target.value)} />
                </td>
                <td>
                  <input className="curto" aria-label={`Unidade do ${rotulo}`} maxLength={20} value={linha.unidade} onChange={(e) => alterar(i, 'unidade', e.target.value)} />
                </td>
                <td>
                  <input className="numero" inputMode="decimal" aria-label={`Quantidade do ${rotulo}`} value={linha.quantidade} onChange={(e) => alterar(i, 'quantidade', e.target.value)} />
                </td>
                <td>
                  <input className="numero" inputMode="decimal" aria-label={`Preço de venda do ${rotulo}`} value={linha.preco} onChange={(e) => alterar(i, 'preco', e.target.value)} />
                </td>
                <td className="numero">{quantidade && preco ? formatarCentavos(valorAcumulado(quantidadeParaDecimilesimos(quantidade), BigInt(preco))) : '—'}</td>
                <td>
                  <button className="botao botao-secundario botao-pequeno" type="button" aria-label={`Remover ${rotulo}`} onClick={() => definir(linhas.filter((_, k) => k !== i))}>
                    Remover
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FormularioContrato({ obraId, contrato }: { obraId: string; contrato?: ContratoDetalhe }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar();
  const clientes = useQuery({ queryKey: ['parceiros', empresa.id, 'CLIENTE'], queryFn: () => api.parceiros(empresa.id, 'CLIENTE') });
  const [numero, setNumero] = useState(contrato?.numero ?? '');
  const [clienteId, setClienteId] = useState(contrato?.clienteId ?? '');
  const [objeto, setObjeto] = useState(contrato?.objeto ?? '');
  const [assinatura, setAssinatura] = useState(contrato?.dataAssinatura ?? '');
  const [inicio, setInicio] = useState(contrato?.dataInicio ?? '');
  const [termino, setTermino] = useState(contrato?.dataTermino ?? '');
  const [linhas, setLinhas] = useState<LinhaItem[]>(() =>
    contrato
      ? contrato.itens.map((i) => ({
          chave: i.id,
          descricao: i.descricao,
          unidade: i.unidade,
          quantidade: quantidadeParaTexto(i.quantidadeBase),
          preco: centavosParaTexto(i.precoUnitarioCentavos),
        }))
      : [linhaVazia()],
  );
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [cancelando, setCancelando] = useState(false);

  const corpo = () => {
    const montagem = montarItens(linhas);
    if (!montagem.ok) throw new Error(montagem.mensagem);
    return { numero, clienteId, objeto, dataAssinatura: assinatura, dataInicio: inicio, dataTermino: termino, itens: montagem.itens };
  };
  const salvarNoServidor = () => (contrato ? api.atualizarContrato(empresa.id, contrato.id, { ...corpo(), versao: contrato.versao }) : api.criarContrato(empresa.id, obraId, corpo()));

  const salvar = useMutation({ mutationFn: salvarNoServidor, onSuccess: atualizar });
  // Aprovar grava antes o que está na tela, para que a base aprovada seja a que a pessoa vê.
  const aprovar = useMutation({
    mutationFn: async () => {
      const salvo = await salvarNoServidor();
      try {
        return await api.aprovarContrato(empresa.id, salvo.id, salvo.versao);
      } catch (erro) {
        atualizar(salvo);
        throw erro;
      }
    },
    onSuccess: atualizar,
  });

  function executar(evento: FormEvent | null, acao: () => void) {
    evento?.preventDefault();
    const montagem = montarItens(linhas);
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    salvar.reset();
    aprovar.reset();
    if (montagem.ok) acao();
  }

  const montagem = montarItens(linhas);
  const total = montagem.ok ? montagem.itens.reduce((soma, i) => soma + valorAcumulado(quantidadeParaDecimilesimos(i.quantidade), BigInt(i.precoUnitarioCentavos)), 0n) : null;
  const falha = salvar.error ?? aprovar.error;

  return (
    <>
      <form className="cartao formulario" onSubmit={(e) => executar(e, () => salvar.mutate())} aria-labelledby="titulo-form-contrato">
        <h2 id="titulo-form-contrato">{contrato ? 'Contrato em rascunho' : 'Novo contrato'}</h2>
        <p className="suave">
          Os preços informados aqui são os de venda combinados com o cliente. Eles não vêm do orçamento de custos da obra, que é
          uma referência separada.
        </p>
        <div className="grade-campos">
          <div className="campo">
            <label htmlFor="ct-numero">Número do contrato</label>
            <input id="ct-numero" required maxLength={40} value={numero} onChange={(e) => setNumero(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="ct-cliente">Cliente</label>
            <select id="ct-cliente" required value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
              <option value="">Selecione o cliente…</option>
              {clientes.data?.parceiros
                .filter((p) => p.ativo || p.id === contrato?.clienteId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nome}
                  </option>
                ))}
            </select>
            {clientes.isSuccess && clientes.data.parceiros.length === 0 && (
              <span className="ajuda">
                Nenhum parceiro com papel de cliente. <Link to={`/e/${empresa.id}/parceiros`}>Cadastrar cliente</Link>
              </span>
            )}
          </div>
          <div className="campo campo-largo">
            <label htmlFor="ct-objeto">Objeto do contrato</label>
            <textarea id="ct-objeto" required maxLength={500} value={objeto} onChange={(e) => setObjeto(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="ct-assinatura">Assinatura (opcional)</label>
            <input id="ct-assinatura" type="date" value={assinatura} onChange={(e) => setAssinatura(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="ct-inicio">Início (opcional)</label>
            <input id="ct-inicio" type="date" value={inicio} onChange={(e) => setInicio(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="ct-termino">Término (opcional)</label>
            <input id="ct-termino" type="date" value={termino} onChange={(e) => setTermino(e.target.value)} />
          </div>
        </div>

        <div>
          <h3 style={{ marginBottom: 8 }}>Itens contratados</h3>
          <EditorDeItens linhas={linhas} definir={setLinhas} prefixo="item" />
          <div className="orc-rodape">
            <button className="botao botao-secundario" type="button" onClick={() => setLinhas([...linhas, linhaVazia()])}>
              Adicionar item
            </button>
            <p className="orc-total">
              Valor do contrato <strong data-testid="total-contrato">{total === null ? '—' : formatarCentavos(total)}</strong>
            </p>
          </div>
        </div>

        {(erroLocal ?? falha) && (
          <p className="aviso-erro" role="alert">
            {erroLocal ?? textoDoErro(falha)}
          </p>
        )}
        {salvar.isSuccess && !erroLocal && (
          <p className="aviso-sucesso" role="status">
            Rascunho salvo.
          </p>
        )}
        <div className="acoes">
          <button className="botao" type="submit" disabled={salvar.isPending || aprovar.isPending}>
            {salvar.isPending ? 'Salvando…' : 'Salvar rascunho'}
          </button>
          <button className="botao botao-secundario" type="button" disabled={salvar.isPending || aprovar.isPending} onClick={() => executar(null, () => aprovar.mutate())}>
            {aprovar.isPending ? 'Aprovando…' : 'Aprovar contrato'}
          </button>
          {contrato && !cancelando && (
            <button className="botao botao-secundario" type="button" onClick={() => setCancelando(true)}>
              Cancelar contrato
            </button>
          )}
        </div>
        <p className="suave">A aprovação registra responsável e data e congela a base. Depois dela, mudanças só por aditivo.</p>
      </form>
      {contrato && cancelando && (
        <Motivo
          titulo="Cancelar o contrato"
          explicacao="O contrato permanece no histórico da obra. Depois de cancelado, a obra pode receber outro contrato."
          rotulo="Motivo do cancelamento"
          botao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarContrato(empresa.id, contrato.id, contrato.versao, motivo)}
          aoFechar={() => setCancelando(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Aditivo
// ---------------------------------------------------------------------------

function EditorDeAditivo({ contrato, aditivo, aoFechar }: { contrato: ContratoDetalhe; aditivo?: Aditivo; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar();
  const vigentes = contrato.itens.filter((i) => i.vigente);
  const [motivo, setMotivo] = useState(aditivo?.motivo ?? '');
  const [deltas, setDeltas] = useState<Record<string, string>>(() =>
    Object.fromEntries((aditivo?.alteracoes ?? []).map((a) => [a.contratoItemId, quantidadeParaTextoComSinal(a.deltaQuantidade)])),
  );
  const [novos, setNovos] = useState<LinhaItem[]>(() =>
    (aditivo?.novosItens ?? []).map((i) => ({
      chave: i.id,
      descricao: i.descricao,
      unidade: i.unidade,
      quantidade: quantidadeParaTexto(i.quantidade),
      preco: centavosParaTexto(i.precoUnitarioCentavos),
    })),
  );
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  function montar() {
    const alteracoes = [];
    for (const item of vigentes) {
      const digitado = (deltas[item.id] ?? '').trim();
      if (digitado === '') continue;
      const delta = deltaDigitado(digitado);
      if (!delta) return { ok: false as const, mensagem: `Alteração inválida em "${item.descricao}". Use, por exemplo, 20 para aumentar ou -5 para reduzir.` };
      alteracoes.push({ contratoItemId: item.id, deltaQuantidade: delta });
    }
    const itens = montarItens(novos);
    if (!itens.ok) return { ok: false as const, mensagem: `Itens novos: ${itens.mensagem}` };
    return { ok: true as const, dados: { motivo, alteracoes, novosItens: itens.itens } };
  }

  const salvarNoServidor = () => {
    const montagem = montar();
    if (!montagem.ok) throw new Error(montagem.mensagem);
    return aditivo ? api.atualizarAditivo(empresa.id, aditivo.id, { ...montagem.dados, versao: aditivo.versao }) : api.criarAditivo(empresa.id, contrato.id, montagem.dados);
  };
  const salvar = useMutation({ mutationFn: salvarNoServidor, onSuccess: atualizar });
  const aprovar = useMutation({
    mutationFn: async () => {
      const salvo = await salvarNoServidor();
      const rascunho = salvo.aditivos.find((a) => a.status === 'RASCUNHO');
      if (!rascunho) throw new Error('Aditivo não encontrado depois de salvar.');
      try {
        return await api.aprovarAditivo(empresa.id, rascunho.id, rascunho.versao, salvo.versao);
      } catch (erro) {
        atualizar(salvo);
        throw erro;
      }
    },
    onSuccess: (novo) => {
      atualizar(novo);
      aoFechar();
    },
  });

  function executar(evento: FormEvent | null, acao: () => void) {
    evento?.preventDefault();
    const montagem = montar();
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    salvar.reset();
    aprovar.reset();
    if (montagem.ok) acao();
  }
  const falha = salvar.error ?? aprovar.error;

  return (
    <form className="cartao formulario destaque-selecao" onSubmit={(e) => executar(e, () => salvar.mutate())} aria-labelledby="titulo-form-aditivo">
      <h2 id="titulo-form-aditivo">{aditivo ? `Aditivo nº ${aditivo.numero} — em rascunho` : 'Novo aditivo'}</h2>
      <p className="suave">
        O aditivo aumenta ou reduz quantidades e acrescenta itens. A base original e os preços já aprovados não mudam. Enquanto for
        rascunho, não altera o contrato.
      </p>
      <div className="campo">
        <label htmlFor="ad-motivo">Motivo do aditivo</label>
        <textarea id="ad-motivo" required minLength={5} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      </div>

      <div>
        <h3 style={{ marginBottom: 8 }}>Alterar quantidades</h3>
        <div className="tabela-rolagem">
          <table className="orc-tabela">
            <thead>
              <tr>
                <th>Item</th>
                <th className="numero">Contratado vigente</th>
                <th className="numero">Já medido</th>
                <th className="numero">Aumentar (+) ou reduzir (−)</th>
                <th className="numero">Ficará</th>
              </tr>
            </thead>
            <tbody>
              {vigentes.map((item) => {
                const delta = deltaDigitado(deltas[item.id] ?? '');
                const depois = delta
                  ? quantidadeParaDecimilesimos(item.quantidadeVigente) + (delta.startsWith('-') ? -quantidadeParaDecimilesimos(delta.slice(1)) : quantidadeParaDecimilesimos(delta))
                  : null;
                const abaixo = depois !== null && depois < quantidadeParaDecimilesimos(item.quantidadeMedida);
                return (
                  <tr key={item.id}>
                    <td>{item.descricao}</td>
                    <td className="numero">
                      {quantidadeParaTexto(item.quantidadeVigente)} {item.unidade}
                    </td>
                    <td className="numero">{quantidadeParaTexto(item.quantidadeMedida)}</td>
                    <td>
                      <input
                        className="numero"
                        inputMode="decimal"
                        placeholder="sem alteração"
                        aria-label={`Alteração de quantidade de ${item.descricao}`}
                        value={deltas[item.id] ?? ''}
                        onChange={(e) => setDeltas((atual) => ({ ...atual, [item.id]: e.target.value }))}
                      />
                    </td>
                    <td className="numero">
                      {depois === null ? '—' : `${quantidadeParaTexto(decimilesimosParaTexto(depois < 0n ? 0n : depois))} ${item.unidade}`}
                      {abaixo && <span className="comp-aviso">abaixo do já medido</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 style={{ marginBottom: 8 }}>Itens novos</h3>
        {novos.length > 0 && <EditorDeItens linhas={novos} definir={setNovos} prefixo="item novo" />}
        <div className="acoes" style={{ marginTop: 8 }}>
          <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setNovos([...novos, linhaVazia()])}>
            Adicionar item novo
          </button>
        </div>
      </div>

      {(erroLocal ?? falha) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(falha)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending || aprovar.isPending}>
          {salvar.isPending ? 'Salvando…' : 'Salvar aditivo'}
        </button>
        <button className="botao botao-secundario" type="button" disabled={salvar.isPending || aprovar.isPending} onClick={() => executar(null, () => aprovar.mutate())}>
          {aprovar.isPending ? 'Aprovando…' : 'Aprovar aditivo'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Fechar
        </button>
      </div>
    </form>
  );
}

const decimilesimosParaTexto = (valor: bigint) => {
  const inteiro = valor / 10000n;
  const fracao = (valor % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
  return fracao ? `${inteiro}.${fracao}` : inteiro.toString();
};

/** "-2.5" -> "-2,5"; "20" -> "20". */
const quantidadeParaTextoComSinal = (delta: string) => (delta.startsWith('-') ? `-${quantidadeParaTexto(delta.slice(1))}` : quantidadeParaTexto(delta));
const deltaFormatado = (delta: string) => (delta.startsWith('-') ? `− ${quantidadeParaTexto(delta.slice(1))}` : `+ ${quantidadeParaTexto(delta)}`);

// ---------------------------------------------------------------------------
// Medição
// ---------------------------------------------------------------------------

function EditorDeMedicao({ contrato, medicao, aoFechar }: { contrato: ContratoDetalhe; medicao?: Medicao; aoFechar: () => void }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar();
  const itens = contrato.itens.filter((i) => i.vigente);
  const [inicio, setInicio] = useState(medicao?.periodoInicio ?? '');
  const [fim, setFim] = useState(medicao?.periodoFim ?? '');
  const [observacoes, setObservacoes] = useState(medicao?.observacoes ?? '');
  // Medição nova que já foi gravada (aprovação recusada depois de salvar): passa a ser editada, não recriada.
  const [idCriado, setIdCriado] = useState<string | null>(null);
  const atual = medicao ?? contrato.medicoes.find((m) => m.id === idCriado);
  const [quantidades, setQuantidades] = useState<Record<string, string>>(() =>
    Object.fromEntries((medicao?.itens ?? []).map((i) => [i.contratoItemId, quantidadeParaTexto(i.quantidade)])),
  );
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  function montar() {
    const medidos = [];
    for (const item of itens) {
      const digitado = (quantidades[item.id] ?? '').trim();
      if (digitado === '') continue;
      const quantidade = quantidadeDigitada(digitado);
      if (!quantidade) return { ok: false as const, mensagem: `Quantidade inválida em "${item.descricao}".` };
      if (quantidadeParaDecimilesimos(quantidade) > quantidadeParaDecimilesimos(item.saldo)) {
        return { ok: false as const, mensagem: `A quantidade de "${item.descricao}" passa do saldo a executar (${quantidadeParaTexto(item.saldo)} ${item.unidade}).` };
      }
      medidos.push({ contratoItemId: item.id, quantidade });
    }
    if (!inicio || !fim) return { ok: false as const, mensagem: 'Informe o período da medição.' };
    return { ok: true as const, dados: { periodoInicio: inicio, periodoFim: fim, observacoes, itens: medidos } };
  }

  const salvarNoServidor = () => {
    const montagem = montar();
    if (!montagem.ok) throw new Error(montagem.mensagem);
    return atual ? api.atualizarMedicao(empresa.id, atual.id, { ...montagem.dados, versao: atual.versao }) : api.criarMedicao(empresa.id, contrato.id, montagem.dados);
  };
  const salvar = useMutation({
    mutationFn: salvarNoServidor,
    onSuccess: (novo) => {
      atualizar(novo);
      if (!atual) aoFechar();
    },
  });
  // A aprovação leva a versão do contrato lida agora: se ele mudar, o servidor pede recarga.
  const aprovar = useMutation({
    mutationFn: async () => {
      const salvo = await salvarNoServidor();
      const alvo = atual ? salvo.medicoes.find((m) => m.id === atual.id) : salvo.medicoes.filter((m) => m.status === 'RASCUNHO').at(-1);
      if (!alvo) throw new Error('Medição não encontrada depois de salvar.');
      if (!atual) setIdCriado(alvo.id);
      try {
        return await api.aprovarMedicao(empresa.id, alvo.id, alvo.versao, salvo.versao);
      } catch (erro) {
        atualizar(salvo);
        throw erro;
      }
    },
    onSuccess: (novo) => {
      atualizar(novo);
      aoFechar();
    },
  });

  function executar(evento: FormEvent | null, acao: () => void) {
    evento?.preventDefault();
    const montagem = montar();
    setErroLocal(montagem.ok ? null : montagem.mensagem);
    salvar.reset();
    aprovar.reset();
    if (montagem.ok) acao();
  }
  const falha = salvar.error ?? aprovar.error;

  // Prévia do valor pelo mesmo método acumulado da API.
  const previa = (item: ContratoItem): bigint | null => {
    const quantidade = quantidadeDigitada(quantidades[item.id] ?? '');
    if (!quantidade) return null;
    return valorDoItemNaMedicao(
      { quantidade: quantidadeParaDecimilesimos(item.quantidadeMedida), valor: BigInt(item.valorMedidoCentavos) },
      quantidadeParaDecimilesimos(quantidade),
      BigInt(item.precoUnitarioCentavos),
    );
  };
  const total = itens.reduce((soma, item) => soma + (previa(item) ?? 0n), 0n);

  return (
    <form className="cartao formulario destaque-selecao" onSubmit={(e) => executar(e, () => salvar.mutate())} aria-labelledby="titulo-form-medicao">
      <h2 id="titulo-form-medicao">{medicao ? `Medição nº ${medicao.numero} — em rascunho` : 'Nova medição'}</h2>
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="md-inicio">Período: de</label>
          <input id="md-inicio" type="date" required value={inicio} onChange={(e) => setInicio(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="md-fim">até</label>
          <input id="md-fim" type="date" required value={fim} onChange={(e) => setFim(e.target.value)} />
        </div>
        <div className="campo campo-largo">
          <label htmlFor="md-obs">Observações (opcional)</label>
          <textarea id="md-obs" maxLength={2000} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
        </div>
      </div>

      <div className="tabela-rolagem">
        <table className="orc-tabela">
          <thead>
            <tr>
              <th>Item</th>
              <th className="numero">Contratado vigente</th>
              <th className="numero">Medido antes</th>
              <th className="numero">Saldo a executar</th>
              <th className="numero">Medição atual</th>
              <th className="numero">Valor</th>
            </tr>
          </thead>
          <tbody>
            {itens.map((item) => {
              const valor = previa(item);
              return (
                <tr key={item.id}>
                  <td>{item.descricao}</td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidadeVigente)} {item.unidade}
                  </td>
                  <td className="numero">{quantidadeParaTexto(item.quantidadeMedida)}</td>
                  <td className="numero">{quantidadeParaTexto(item.saldo)}</td>
                  <td>
                    <input
                      className="numero"
                      inputMode="decimal"
                      placeholder="0"
                      aria-label={`Medição atual de ${item.descricao}`}
                      value={quantidades[item.id] ?? ''}
                      onChange={(e) => setQuantidades((atual) => ({ ...atual, [item.id]: e.target.value }))}
                    />
                  </td>
                  <td className="numero">{valor === null ? '—' : formatarCentavos(valor)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="orc-total">
        Valor da medição <strong data-testid="previa-medicao">{formatarCentavos(total)}</strong>
      </p>
      <p className="suave">
        O valor é calculado de forma acumulada: o total medido de cada item é arredondado uma vez só, sem somar arredondamentos de
        medições parciais.
      </p>

      {(erroLocal ?? falha) && (
        <p className="aviso-erro" role="alert">
          {erroLocal ?? textoDoErro(falha)}
        </p>
      )}
      <div className="acoes">
        <button className="botao" type="submit" disabled={salvar.isPending || aprovar.isPending}>
          {salvar.isPending ? 'Salvando…' : 'Salvar medição'}
        </button>
        <button className="botao botao-secundario" type="button" disabled={salvar.isPending || aprovar.isPending} onClick={() => executar(null, () => aprovar.mutate())}>
          {aprovar.isPending ? 'Aprovando…' : 'Aprovar medição'}
        </button>
        <button className="botao botao-secundario" type="button" onClick={aoFechar}>
          Fechar
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Contrato aprovado: acompanhamento
// ---------------------------------------------------------------------------

type Painel =
  | { tipo: 'nenhum' }
  | { tipo: 'aditivo' }
  | { tipo: 'medicao'; medicaoId?: string }
  | { tipo: 'cobrar'; medicao: Medicao }
  | { tipo: 'estornar'; medicao: Medicao }
  | { tipo: 'cancelar-aditivo'; aditivo: Aditivo }
  | { tipo: 'cancelar-medicao'; medicao: Medicao }
  | { tipo: 'cancelar' };

/** Percentual só para a barra de avanço; os números exibidos vêm dos inteiros exatos. */
const percentual = (medida: string, vigente: string) => {
  const total = quantidadeParaDecimilesimos(vigente);
  return total === 0n ? 0 : Math.min(100, Number((quantidadeParaDecimilesimos(medida) * 10000n) / total) / 100);
};

function Acompanhamento({ contrato }: { contrato: ContratoDetalhe }) {
  const { empresa } = useEmpresa();
  const atualizar = useAtualizar();
  const consultas = useQueryClient();
  const [painel, setPainel] = useState<Painel>({ tipo: 'nenhum' });
  const admin = contrato.papel === 'ADMIN';
  const ativo = contrato.status === 'ATIVO';
  const podeAlterar = admin && ativo;
  const fechar = () => setPainel({ tipo: 'nenhum' });
  const base = `/e/${empresa.id}`;
  const aditivoRascunho = contrato.aditivos.find((a) => a.status === 'RASCUNHO');

  const encerrar = useMutation({ mutationFn: () => api.encerrarContrato(empresa.id, contrato.id, contrato.versao), onSuccess: atualizar });
  const f = contrato.financeiro;

  return (
    <>
      {contrato.status === 'CANCELADO' && (
        <p className="aviso-erro" role="note">
          Cancelado por {contrato.canceladoPorNome} em {contrato.canceladoEm ? formatarDataHora(contrato.canceladoEm) : '—'}. Motivo: {contrato.motivoCancelamento}
        </p>
      )}
      {contrato.status === 'ENCERRADO' && (
        <p className="aviso-atencao" role="note">
          Encerrado por {contrato.encerradoPorNome} em {contrato.encerradoEm ? formatarDataHora(contrato.encerradoEm) : '—'}, com execução integral. As
          cobranças em aberto continuam no financeiro.
        </p>
      )}

      <section className="indicadores" aria-label="Valores do contrato" data-testid="valores-contrato">
        <div className="indicador indicador-destaque">
          <span className="indicador-valor menor" data-testid="valor-vigente">
            {formatarCentavos(contrato.valorVigenteCentavos)}
          </span>
          <span className="indicador-rotulo">Contratado vigente</span>
          <span className="suave">Base: {formatarCentavos(contrato.valorBaseCentavos)}</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="valor-medido">
            {formatarCentavos(f.medidoCentavos)}
          </span>
          <span className="indicador-rotulo">Medido</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="valor-documentado">
            {formatarCentavos(f.documentadoCentavos)}
          </span>
          <span className="indicador-rotulo">Documentado</span>
          <span className="suave">A documentar: {formatarCentavos(f.aDocumentarCentavos)}</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="valor-recebido">
            {formatarCentavos(f.recebidoCentavos)}
          </span>
          <span className="indicador-rotulo">Recebido</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor menor" data-testid="saldo-a-receber">
            {formatarCentavos(f.saldoAReceberCentavos)}
          </span>
          <span className="indicador-rotulo">Saldo a receber</span>
        </div>
      </section>
      <p className="suave">
        Medido, documentado, recebido e saldo a receber são medidas distintas e não são somadas: a medição vira documento por ação
        explícita, e o documento é quitado pelas baixas.
      </p>

      {painel.tipo === 'cancelar' && (
        <Motivo
          titulo="Cancelar o contrato"
          explicacao="Só é possível sem medição aprovada válida e sem documento financeiro ativo. O contrato permanece no histórico."
          rotulo="Motivo do cancelamento"
          botao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarContrato(empresa.id, contrato.id, contrato.versao, motivo)}
          aoFechar={fechar}
        />
      )}

      <section className="cartao" aria-labelledby="titulo-avanco" data-testid="avanco">
        <h2 id="titulo-avanco">Itens e avanço</h2>
        <div className="tabela-rolagem">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th className="numero">Base</th>
                <th className="numero">Contratado vigente</th>
                <th className="numero">Medido</th>
                <th className="numero">Saldo a executar</th>
                <th>Avanço</th>
                <th className="numero">Preço de venda</th>
                <th className="numero">Valor vigente</th>
                <th className="numero">Valor medido</th>
              </tr>
            </thead>
            <tbody>
              {contrato.itens.map((item) => (
                <tr key={item.id}>
                  <td>
                    {item.descricao}
                    {item.origem === 'ADITIVO' && (
                      <div className="suave">
                        Aditivo nº {item.aditivoNumero}
                        {item.vigente ? '' : ' (em rascunho)'}
                      </div>
                    )}
                  </td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidadeBase)} {item.unidade}
                  </td>
                  <td className="numero">
                    {quantidadeParaTexto(item.quantidadeVigente)} {item.unidade}
                  </td>
                  <td className="numero">{quantidadeParaTexto(item.quantidadeMedida)}</td>
                  <td className="numero forte">{quantidadeParaTexto(item.saldo)}</td>
                  <td>
                    <span className="barra barra-avanco" aria-hidden="true">
                      <span style={{ width: `${percentual(item.quantidadeMedida, item.quantidadeVigente)}%` }} />
                    </span>
                    <span className="suave">{percentual(item.quantidadeMedida, item.quantidadeVigente).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%</span>
                  </td>
                  <td className="numero">{formatarCentavos(item.precoUnitarioCentavos)}</td>
                  <td className="numero">{formatarCentavos(item.valorVigenteCentavos)}</td>
                  <td className="numero">{formatarCentavos(item.valorMedidoCentavos)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="suave" style={{ marginTop: 12 }}>
          Aditivos e medições cancelados não entram nestes números. As quantidades aparecem por item, cada uma na sua unidade. Só os valores em reais são totalizados.
        </p>
      </section>

      <section className="cartao" aria-labelledby="titulo-aditivos" data-testid="aditivos">
        <div className="titulo-pagina" style={{ marginBottom: 12 }}>
          <h2 id="titulo-aditivos">Aditivos</h2>
          {podeAlterar && painel.tipo === 'nenhum' && (
            <button className="botao botao-secundario" type="button" onClick={() => setPainel({ tipo: 'aditivo' })}>
              {aditivoRascunho ? `Editar aditivo nº ${aditivoRascunho.numero}` : 'Novo aditivo'}
            </button>
          )}
        </div>
        {contrato.aditivos.length === 0 ? (
          <p className="suave">Nenhum aditivo. A base aprovada é a que vale.</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Situação</th>
                  <th>Motivo</th>
                  <th>Alterações</th>
                  <th className="numero">Efeito no valor</th>
                  <th>Aprovação</th>
                  {podeAlterar && <th />}
                </tr>
              </thead>
              <tbody>
                {contrato.aditivos.map((a) => (
                  <tr key={a.id} data-testid={`aditivo-${a.numero}`} className={a.status === 'CANCELADO' ? 'linha-cancelada' : undefined}>
                    <td>
                      <strong>{a.numero}</strong>
                    </td>
                    <td>
                      <span className={`etiqueta ${a.status === 'APROVADO' ? 'etiqueta-vigente' : a.status === 'RASCUNHO' ? 'etiqueta-rascunho' : ''}`}>{ROTULO_STATUS_ADITIVO[a.status]}</span>
                      {a.status === 'CANCELADO' && (
                        <div className="suave">
                          {a.canceladoPorNome}, {a.canceladoEm ? formatarDataHora(a.canceladoEm) : '—'}. Motivo: {a.motivoCancelamento}
                        </div>
                      )}
                    </td>
                    <td>{a.motivo}</td>
                    <td>
                      {a.alteracoes.map((alt) => (
                        <div key={alt.contratoItemId}>
                          {alt.descricao}: {deltaFormatado(alt.deltaQuantidade)} {alt.unidade}
                        </div>
                      ))}
                      {a.novosItens.map((n) => (
                        <div key={n.id}>
                          Novo: {n.descricao}, {quantidadeParaTexto(n.quantidade)} {n.unidade} a {formatarCentavos(n.precoUnitarioCentavos)}
                        </div>
                      ))}
                      {a.alteracoes.length === 0 && a.novosItens.length === 0 && <span className="suave">Sem conteúdo ainda</span>}
                    </td>
                    <td className="numero">
                      {a.status === 'CANCELADO' ? '—' : formatarDiferenca(a.deltaValorCentavos)}
                      {a.status === 'RASCUNHO' && <div className="suave">prévia</div>}
                    </td>
                    <td>{a.aprovadoPorNome && a.aprovadoEm ? `${a.aprovadoPorNome}, ${formatarDataHora(a.aprovadoEm)}` : '—'}</td>
                    {podeAlterar && (
                      <td>
                        {a.status === 'RASCUNHO' && (
                          <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setPainel({ tipo: 'cancelar-aditivo', aditivo: a })} aria-label={`Cancelar rascunho do aditivo nº ${a.numero}`}>
                            Cancelar rascunho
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
      {podeAlterar && painel.tipo === 'cancelar-aditivo' && (
        <Motivo
          key={painel.aditivo.id}
          titulo={`Cancelar o rascunho do aditivo nº ${painel.aditivo.numero}`}
          explicacao="O rascunho fica no histórico, marcado como cancelado, e não pode mais ser editado nem aprovado. Ele nunca alterou o contrato, então nada vigente muda. Depois disso é possível abrir outro aditivo."
          rotulo="Motivo do cancelamento"
          botao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarAditivo(empresa.id, painel.aditivo.id, painel.aditivo.versao, motivo)}
          aoFechar={fechar}
        />
      )}
      {podeAlterar && painel.tipo === 'aditivo' && (
        <EditorDeAditivo contrato={contrato} aditivo={aditivoRascunho} aoFechar={fechar} />
      )}

      <section className="cartao" aria-labelledby="titulo-medicoes" data-testid="medicoes">
        <div className="titulo-pagina" style={{ marginBottom: 12 }}>
          <h2 id="titulo-medicoes">Medições</h2>
          {podeAlterar && painel.tipo === 'nenhum' && (
            <button className="botao" type="button" onClick={() => setPainel({ tipo: 'medicao' })}>
              Nova medição
            </button>
          )}
        </div>
        {contrato.medicoes.length === 0 ? (
          <p className="suave">Nenhuma medição registrada.</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Nº</th>
                  <th>Período</th>
                  <th>Itens medidos</th>
                  <th>Situação</th>
                  <th className="numero">Valor</th>
                  <th>Cobrança</th>
                  {podeAlterar && <th />}
                </tr>
              </thead>
              <tbody>
                {contrato.medicoes.map((m) => (
                  <tr key={m.id} data-testid={`medicao-${m.numero}`} className={m.status === 'ESTORNADA' || m.status === 'CANCELADA' ? 'linha-estornada' : undefined}>
                    <td>
                      <strong>{m.numero}</strong>
                    </td>
                    <td>
                      {formatarData(m.periodoInicio)} a {formatarData(m.periodoFim)}
                    </td>
                    <td>
                      {m.itens.map((i) => (
                        <div key={i.contratoItemId}>
                          {quantidadeParaTexto(i.quantidade)} {i.unidade} de {i.descricao}
                        </div>
                      ))}
                      {m.itens.length === 0 && <span className="suave">Sem itens ainda</span>}
                      {m.observacoes && <div className="suave">{m.observacoes}</div>}
                    </td>
                    <td>
                      <span className={`etiqueta ${m.status === 'APROVADA' ? 'etiqueta-vigente' : m.status === 'RASCUNHO' ? 'etiqueta-rascunho' : ''}`}>
                        {ROTULO_STATUS_MEDICAO[m.status]}
                      </span>
                      {m.aprovadoPorNome && m.aprovadoEm && (
                        <div className="suave">
                          {m.aprovadoPorNome}, {formatarDataHora(m.aprovadoEm)}
                        </div>
                      )}
                      {m.status === 'ESTORNADA' && <div className="suave">Motivo: {m.motivoEstorno}</div>}
                      {m.status === 'CANCELADA' && (
                        <div className="suave">
                          {m.canceladoPorNome}, {m.canceladoEm ? formatarDataHora(m.canceladoEm) : '—'}. Motivo: {m.motivoCancelamento}
                        </div>
                      )}
                    </td>
                    <td className="numero">
                      {m.status === 'CANCELADA' ? '—' : formatarCentavos(m.valorCentavos)}
                      {m.status === 'RASCUNHO' && <div className="suave">prévia</div>}
                    </td>
                    <td>
                      {m.documento ? (
                        <>
                          <Link to={`${base}/financeiro/documentos/${m.documento.id}`}>Documento nº {m.documento.numero}</Link>
                          <div className="suave">
                            {ROTULO_STATUS_DOCUMENTO[m.documento.status]}; recebido {formatarCentavos(m.documento.baixadoCentavos)}
                          </div>
                        </>
                      ) : m.status === 'APROVADA' ? (
                        <span className="suave">Sem documento</span>
                      ) : (
                        '—'
                      )}
                    </td>
                    {podeAlterar && (
                      <td>
                        <div className="acoes">
                          {m.status === 'RASCUNHO' && (
                            <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setPainel({ tipo: 'medicao', medicaoId: m.id })} aria-label={`Editar medição nº ${m.numero}`}>
                              Editar
                            </button>
                          )}
                          {m.status === 'RASCUNHO' && (
                            <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setPainel({ tipo: 'cancelar-medicao', medicao: m })} aria-label={`Cancelar rascunho da medição nº ${m.numero}`}>
                              Cancelar rascunho
                            </button>
                          )}
                          {m.status === 'APROVADA' && !m.documento && m.valorCentavos !== '0' && (
                            <button className="botao botao-pequeno" type="button" onClick={() => setPainel({ tipo: 'cobrar', medicao: m })} aria-label={`Gerar documento a receber da medição nº ${m.numero}`}>
                              Gerar documento
                            </button>
                          )}
                          {m.status === 'APROVADA' && (
                            <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setPainel({ tipo: 'estornar', medicao: m })} aria-label={`Estornar medição nº ${m.numero}`}>
                              Estornar
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {podeAlterar && painel.tipo === 'medicao' && (
        <EditorDeMedicao key={painel.medicaoId ?? 'nova'} contrato={contrato} medicao={contrato.medicoes.find((m) => m.id === painel.medicaoId)} aoFechar={fechar} />
      )}
      {podeAlterar && painel.tipo === 'cobrar' && (
        <FormularioDocumento
          key={painel.medicao.id}
          medicao={{ id: painel.medicao.id, numero: painel.medicao.numero, valorCentavos: painel.medicao.valorCentavos, clienteNome: contrato.clienteNome }}
          aoFechar={fechar}
          aoConcluir={() => {
            void consultas.invalidateQueries({ queryKey: ['contrato', empresa.id, contrato.id] });
            for (const chave of ['documentos', 'painel-financeiro']) void consultas.invalidateQueries({ queryKey: [chave, empresa.id] });
            fechar();
          }}
        />
      )}
      {podeAlterar && painel.tipo === 'cancelar-medicao' && (
        <Motivo
          key={painel.medicao.id}
          titulo={`Cancelar o rascunho da medição nº ${painel.medicao.numero}`}
          explicacao="O rascunho fica no histórico, marcado como cancelado, e não pode mais ser editado nem aprovado. Medições aprovadas, cobranças e recebimentos não são alterados. Rascunho cancelado não impede o encerramento do contrato."
          rotulo="Motivo do cancelamento"
          botao="Confirmar cancelamento"
          executar={(motivo) => api.cancelarMedicao(empresa.id, painel.medicao.id, painel.medicao.versao, motivo)}
          aoFechar={fechar}
        />
      )}
      {podeAlterar && painel.tipo === 'estornar' && (
        <Motivo
          key={painel.medicao.id}
          titulo={`Estornar a medição nº ${painel.medicao.numero}`}
          explicacao={
            painel.medicao.documento
              ? `O estorno vale para a medição inteira. O documento a receber nº ${painel.medicao.documento.numero} será cancelado junto, se não tiver recebimento. Com recebimento registrado, o estorno é bloqueado: estorne antes a baixa no financeiro.`
              : 'O estorno vale para a medição inteira. O registro original continua no histórico, marcado como estornado, e as quantidades voltam ao saldo a executar.'
          }
          rotulo="Motivo do estorno"
          botao="Confirmar estorno"
          executar={(motivo) => api.estornarMedicao(empresa.id, painel.medicao.id, painel.medicao.versao, motivo)}
          aoFechar={fechar}
        />
      )}

      {podeAlterar && painel.tipo === 'nenhum' && (
        <section className="cartao" aria-labelledby="titulo-ciclo">
          <h2 id="titulo-ciclo">Encerramento e cancelamento</h2>
          <p className="suave" style={{ marginBottom: 12 }}>
            O encerramento exige a execução integral das quantidades vigentes e nenhum rascunho em aberto (rascunho cancelado não conta). O cancelamento só é possível sem
            medição aprovada válida e sem documento financeiro ativo.
          </p>
          {encerrar.isError && (
            <p className="aviso-erro" role="alert" style={{ marginBottom: 12 }}>
              {textoDoErro(encerrar.error)}
            </p>
          )}
          <div className="acoes">
            <button className="botao" type="button" disabled={!contrato.podeEncerrar || encerrar.isPending} onClick={() => encerrar.mutate()}>
              {encerrar.isPending ? 'Encerrando…' : 'Encerrar contrato'}
            </button>
            <button className="botao botao-secundario" type="button" disabled={!contrato.podeCancelar} onClick={() => setPainel({ tipo: 'cancelar' })}>
              Cancelar contrato
            </button>
          </div>
        </section>
      )}

      <section className="cartao" aria-labelledby="titulo-historico-contrato">
        <h2 id="titulo-historico-contrato">Histórico</h2>
        <ol className="historico">
          {contrato.eventos.map((evento) => (
            <li key={evento.id}>
              <span className="suave">
                {formatarDataHora(evento.criadoEm)} — {evento.usuarioNome}
              </span>
              <span>{evento.descricao}</span>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

function Moldura({ titulo, subtitulo, voltar, children }: { titulo: string; subtitulo?: ReactNode; voltar: { para: string; rotulo: string }; children: ReactNode }) {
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
      </div>
      {children}
    </div>
  );
}

export function ContratoPagina() {
  const { empresa } = useEmpresa();
  const { obraId = '' } = useParams();
  const [parametros, setParametros] = useSearchParams();
  const lista = useQuery({ queryKey: ['contratos', empresa.id, obraId], queryFn: () => api.contratosDaObra(empresa.id, obraId), staleTime: 0 });

  const contratos = lista.data?.contratos ?? [];
  const escolhido = contratos.find((c) => c.id === parametros.get('c')) ?? contratos.find((c) => c.status === 'RASCUNHO' || c.status === 'ATIVO') ?? contratos[0];
  const detalhe = useQuery({
    queryKey: ['contrato', empresa.id, escolhido?.id],
    queryFn: () => api.contrato(empresa.id, escolhido?.id ?? ''),
    enabled: Boolean(escolhido),
    staleTime: 0,
  });
  const voltar = { para: `/e/${empresa.id}/obras/${obraId}`, rotulo: lista.data?.obra.nome ?? 'Obra' };

  if (lista.isPending || (escolhido && detalhe.isPending)) return <p className="carregando">Carregando contrato…</p>;
  if (lista.isError || detalhe.isError) {
    return (
      <Moldura titulo="Não foi possível abrir o contrato" voltar={voltar}>
        <p className="aviso-erro" role="alert">
          {mensagemDe(lista.error ?? detalhe.error)}
        </p>
      </Moldura>
    );
  }

  const { obra, papel } = lista.data;
  const admin = papel === 'ADMIN';
  const contrato = detalhe.data;
  const temAberto = contratos.some((c) => c.status === 'RASCUNHO' || c.status === 'ATIVO');

  if (obra.tipo !== 'EXECUCAO_CLIENTE') {
    return (
      <Moldura titulo="Contrato" voltar={voltar}>
        <section className="cartao vazio">
          <h2>Esta obra é um empreendimento próprio</h2>
          <p className="suave">Contratos de execução existem só em obras executadas para clientes.</p>
        </section>
      </Moldura>
    );
  }

  return (
    <Moldura
      titulo={contrato ? `Contrato ${contrato.numero}` : 'Contrato'}
      voltar={voltar}
      subtitulo={
        contrato && (
          <>
            <span data-testid="situacao-contrato">
              <EtiquetaContrato status={contrato.status} />
            </span>
            <span>{contrato.clienteNome}</span>
          </>
        )
      }
    >
      {contratos.length > 1 && (
        <section className="cartao">
          <div className="campo">
            <label htmlFor="escolha-contrato">Contratos desta obra</label>
            <select id="escolha-contrato" value={contrato?.id ?? ''} onChange={(e) => setParametros({ c: e.target.value })}>
              {contratos.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.numero} — {ROTULO_STATUS_CONTRATO[c.status]}
                </option>
              ))}
            </select>
          </div>
        </section>
      )}

      {!contrato ? (
        admin ? (
          <FormularioContrato key="editor" obraId={obraId} />
        ) : (
          <section className="cartao vazio">
            <h2>Esta obra ainda não tem contrato</h2>
            <p className="suave">Um administrador da empresa precisa cadastrar o contrato.</p>
          </section>
        )
      ) : contrato.status === 'RASCUNHO' && admin ? (
        <FormularioContrato key="editor" obraId={obraId} contrato={contrato} />
      ) : (
        <>
          <section className="cartao" aria-labelledby="titulo-dados-contrato">
            <h2 id="titulo-dados-contrato">Dados do contrato</h2>
            <dl className="detalhes">
              <div className="largo">
                <dt>Objeto</dt>
                <dd>{contrato.objeto}</dd>
              </div>
              <div>
                <dt>Assinatura</dt>
                <dd>{formatarData(contrato.dataAssinatura)}</dd>
              </div>
              <div>
                <dt>Início</dt>
                <dd>{formatarData(contrato.dataInicio)}</dd>
              </div>
              <div>
                <dt>Término</dt>
                <dd>{formatarData(contrato.dataTermino)}</dd>
              </div>
              <div>
                <dt>Responsável</dt>
                <dd>{contrato.criadoPorNome}</dd>
              </div>
              <div>
                <dt>Aprovação</dt>
                <dd>{contrato.aprovadoPorNome && contrato.aprovadoEm ? `${contrato.aprovadoPorNome}, ${formatarDataHora(contrato.aprovadoEm)}` : '—'}</dd>
              </div>
            </dl>
          </section>
          <Acompanhamento key={contrato.id} contrato={contrato} />
        </>
      )}

      {contrato && !temAberto && admin && (
        <section className="cartao">
          <h2>Novo contrato para esta obra</h2>
          <p className="suave" style={{ marginBottom: 12 }}>
            O contrato anterior está {ROTULO_STATUS_CONTRATO[contrato.status].toLowerCase()} e permanece no histórico. A obra pode receber outro.
          </p>
          <FormularioContrato key="outro" obraId={obraId} />
        </section>
      )}
    </Moldura>
  );
}
