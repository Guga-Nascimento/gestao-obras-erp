import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ROTULO_STATUS_OBRA,
  ROTULO_TIPO_OBRA,
  STATUS_OBRA,
  type Obra,
  type StatusObra,
  type TipoObra,
} from '@gestao-obras/contracts';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, camposDe, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';

interface Valores {
  nome: string;
  codigo: string;
  tipo: TipoObra | '';
  status: StatusObra;
  clienteNome: string;
  endereco: string;
  cidade: string;
  uf: string;
  dataInicio: string;
  dataPrevisaoTermino: string;
  descricao: string;
}

const VAZIO: Valores = {
  nome: '',
  codigo: '',
  tipo: '',
  status: 'PLANEJAMENTO',
  clienteNome: '',
  endereco: '',
  cidade: '',
  uf: '',
  dataInicio: '',
  dataPrevisaoTermino: '',
  descricao: '',
};

const valoresDe = (obra: Obra): Valores => ({
  nome: obra.nome,
  codigo: obra.codigo ?? '',
  tipo: obra.tipo,
  status: obra.status,
  clienteNome: obra.clienteNome ?? '',
  endereco: obra.endereco ?? '',
  cidade: obra.cidade ?? '',
  uf: obra.uf ?? '',
  dataInicio: obra.dataInicio ?? '',
  dataPrevisaoTermino: obra.dataPrevisaoTermino ?? '',
  descricao: obra.descricao ?? '',
});

const DESCRICAO_TIPO: Record<TipoObra, string> = {
  EXECUCAO_CLIENTE: 'A empresa executa a obra para um cliente, por contrato.',
  EMPREENDIMENTO: 'A empresa constrói para vender as unidades.',
};

/** Formulário único para criar e editar. Na edição, o tipo aparece só para leitura. */
function Formulario({ obra }: { obra?: Obra }) {
  const { empresa } = useEmpresa();
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const [valores, setValores] = useState<Valores>(obra ? valoresDe(obra) : VAZIO);
  const base = `/e/${empresa.id}/obras`;

  const definir = <C extends keyof Valores>(campo: C, valor: Valores[C]) =>
    setValores((atual) => ({ ...atual, [campo]: valor }));

  const salvar = useMutation({
    mutationFn: async () => {
      const { tipo, ...comuns } = valores;
      if (obra) return api.atualizarObra(empresa.id, obra.id, { ...comuns, versao: obra.versao });
      if (tipo === '') throw new ErroApi(400, 'DADOS_INVALIDOS', 'Selecione o tipo da obra.');
      return api.criarObra(empresa.id, { ...comuns, tipo });
    },
    onSuccess: async (salva) => {
      consultas.setQueryData(['obra', empresa.id, salva.id], salva);
      await Promise.all([
        consultas.invalidateQueries({ queryKey: ['obras', empresa.id] }),
        consultas.invalidateQueries({ queryKey: ['painel', empresa.id] }),
      ]);
      navegar(`${base}/${salva.id}`);
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    salvar.mutate();
  }

  const erros = camposDe(salvar.error);
  const tipoAtual = obra?.tipo ?? valores.tipo;

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={obra ? `${base}/${obra.id}` : base}>← {obra ? obra.nome : 'Obras'}</Link>
          </p>
          <h1>{obra ? 'Editar obra' : 'Nova obra'}</h1>
        </div>
      </div>

      <form className="cartao formulario" onSubmit={enviar} noValidate={false}>
        {obra ? (
          <div className="campo">
            <span className="rotulo">Tipo da obra</span>
            <p>
              <strong>{ROTULO_TIPO_OBRA[obra.tipo]}</strong>
            </p>
            <span className="ajuda">O tipo é definido no cadastro e não pode ser alterado.</span>
          </div>
        ) : (
          <fieldset className="opcoes-tipo">
            <legend>Tipo da obra</legend>
            {(Object.keys(ROTULO_TIPO_OBRA) as TipoObra[]).map((tipo) => (
              <label key={tipo} className="opcao-tipo">
                <input
                  type="radio"
                  name="tipo"
                  value={tipo}
                  required
                  checked={valores.tipo === tipo}
                  onChange={() => definir('tipo', tipo)}
                />
                <span>
                  <strong>{ROTULO_TIPO_OBRA[tipo]}</strong>
                  <span>{DESCRICAO_TIPO[tipo]}</span>
                </span>
              </label>
            ))}
            {erros.tipo && <span className="erro-campo">{erros.tipo}</span>}
          </fieldset>
        )}

        <div className="grade-campos">
          <div className="campo campo-largo">
            <label htmlFor="nome">Nome da obra</label>
            <input
              id="nome"
              required
              minLength={2}
              maxLength={120}
              value={valores.nome}
              onChange={(e) => definir('nome', e.target.value)}
            />
            {erros.nome && <span className="erro-campo">{erros.nome}</span>}
          </div>

          <div className="campo">
            <label htmlFor="codigo">Código interno (opcional)</label>
            <input id="codigo" maxLength={30} value={valores.codigo} onChange={(e) => definir('codigo', e.target.value)} />
            {erros.codigo && <span className="erro-campo">{erros.codigo}</span>}
          </div>

          <div className="campo">
            <label htmlFor="status">Status</label>
            <select id="status" value={valores.status} onChange={(e) => definir('status', e.target.value as StatusObra)}>
              {STATUS_OBRA.map((status) => (
                <option key={status} value={status}>
                  {ROTULO_STATUS_OBRA[status]}
                </option>
              ))}
            </select>
          </div>

          {tipoAtual === 'EXECUCAO_CLIENTE' && (
            <div className="campo campo-largo">
              <label htmlFor="cliente">Cliente (opcional)</label>
              <input
                id="cliente"
                maxLength={120}
                value={valores.clienteNome}
                onChange={(e) => definir('clienteNome', e.target.value)}
              />
              {erros.clienteNome && <span className="erro-campo">{erros.clienteNome}</span>}
            </div>
          )}

          <div className="campo campo-largo">
            <label htmlFor="endereco">Endereço (opcional)</label>
            <input
              id="endereco"
              maxLength={200}
              value={valores.endereco}
              onChange={(e) => definir('endereco', e.target.value)}
            />
          </div>

          <div className="campo">
            <label htmlFor="cidade">Cidade (opcional)</label>
            <input id="cidade" maxLength={80} value={valores.cidade} onChange={(e) => definir('cidade', e.target.value)} />
          </div>

          <div className="campo">
            <label htmlFor="uf">UF (opcional)</label>
            <input
              id="uf"
              maxLength={2}
              placeholder="SP"
              value={valores.uf}
              onChange={(e) => definir('uf', e.target.value.toUpperCase())}
            />
            {erros.uf && <span className="erro-campo">{erros.uf}</span>}
          </div>

          <div className="campo">
            <label htmlFor="inicio">Início (opcional)</label>
            <input
              id="inicio"
              type="date"
              value={valores.dataInicio}
              onChange={(e) => definir('dataInicio', e.target.value)}
            />
            {erros.dataInicio && <span className="erro-campo">{erros.dataInicio}</span>}
          </div>

          <div className="campo">
            <label htmlFor="termino">Previsão de término (opcional)</label>
            <input
              id="termino"
              type="date"
              value={valores.dataPrevisaoTermino}
              onChange={(e) => definir('dataPrevisaoTermino', e.target.value)}
            />
            {erros.dataPrevisaoTermino && <span className="erro-campo">{erros.dataPrevisaoTermino}</span>}
          </div>

          <div className="campo campo-largo">
            <label htmlFor="descricao">Descrição (opcional)</label>
            <textarea
              id="descricao"
              maxLength={2000}
              value={valores.descricao}
              onChange={(e) => definir('descricao', e.target.value)}
            />
          </div>
        </div>

        {salvar.isError && (
          <p className="aviso-erro" role="alert">
            {mensagemDe(salvar.error)}
          </p>
        )}

        <div className="acoes">
          <button className="botao" type="submit" disabled={salvar.isPending}>
            {salvar.isPending ? 'Salvando…' : obra ? 'Salvar alterações' : 'Cadastrar obra'}
          </button>
          <Link className="botao botao-secundario" to={obra ? `${base}/${obra.id}` : base}>
            Cancelar
          </Link>
        </div>
      </form>
    </div>
  );
}

function SomenteAdmin() {
  const { empresa } = useEmpresa();
  return (
    <div className="pagina">
      <section className="cartao vazio">
        <h1>Sem permissão para alterar obras</h1>
        <p className="suave">Somente administradores da empresa cadastram e editam obras.</p>
        <Link className="botao" to={`/e/${empresa.id}/obras`}>
          Voltar para obras
        </Link>
      </section>
    </div>
  );
}

export function ObraNova() {
  const { empresa } = useEmpresa();
  if (empresa.papel !== 'ADMIN') return <SomenteAdmin />;
  return <Formulario />;
}

export function ObraEditar() {
  const { empresa } = useEmpresa();
  if (empresa.papel !== 'ADMIN') return <SomenteAdmin />;
  return <ObraEditarAdmin />;
}

function ObraEditarAdmin() {
  const { empresa } = useEmpresa();
  const { obraId = '' } = useParams();
  const consulta = useQuery({
    queryKey: ['obra', empresa.id, obraId],
    queryFn: () => api.obra(empresa.id, obraId),
    staleTime: 0,
  });

  if (consulta.isPending) return <p className="carregando">Carregando obra…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <section className="cartao vazio">
          <h1>Não foi possível abrir a obra</h1>
          <p className="suave">{mensagemDe(consulta.error)}</p>
          <Link className="botao" to={`/e/${empresa.id}/obras`}>
            Voltar para obras
          </Link>
        </section>
      </div>
    );
  }

  // A chave recria o formulário quando a versão muda, sem sincronizar estado em efeito.
  return <Formulario key={`${consulta.data.id}:${consulta.data.versao}`} obra={consulta.data} />;
}
