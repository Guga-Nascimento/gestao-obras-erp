import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Parceiro } from '@gestao-obras/contracts';
import { useState, type FormEvent } from 'react';
import { api, camposDe, mensagemDe } from '../api';
import { useEmpresa } from '../App';

interface Valores {
  nome: string;
  contatoNome: string;
  telefone: string;
  email: string;
  observacoes: string;
  ativo: boolean;
  ehFornecedor: boolean;
  ehCliente: boolean;
}

const VAZIO: Valores = { nome: '', contatoNome: '', telefone: '', email: '', observacoes: '', ativo: true, ehFornecedor: true, ehCliente: false };

const valoresDe = (p: Parceiro): Valores => ({
  nome: p.nome,
  contatoNome: p.contatoNome ?? '',
  telefone: p.telefone ?? '',
  email: p.email ?? '',
  observacoes: p.observacoes ?? '',
  ativo: p.ativo,
  ehFornecedor: p.ehFornecedor,
  ehCliente: p.ehCliente,
});

const papeisDe = (p: Parceiro) => [p.ehFornecedor && 'Fornecedor', p.ehCliente && 'Cliente'].filter(Boolean) as string[];

function Formulario({ parceiro, aoConcluir }: { parceiro?: Parceiro; aoConcluir: () => void }) {
  const { empresa } = useEmpresa();
  const consultas = useQueryClient();
  const [valores, setValores] = useState<Valores>(parceiro ? valoresDe(parceiro) : VAZIO);
  const definir = <C extends keyof Valores>(campo: C, valor: Valores[C]) => setValores((atual) => ({ ...atual, [campo]: valor }));

  const salvar = useMutation({
    mutationFn: () =>
      parceiro ? api.atualizarParceiro(empresa.id, parceiro.id, { ...valores, versao: parceiro.versao }) : api.criarParceiro(empresa.id, valores),
    onSuccess: async () => {
      await Promise.all([
        consultas.invalidateQueries({ queryKey: ['parceiros', empresa.id] }),
        consultas.invalidateQueries({ queryKey: ['fornecedores', empresa.id] }),
      ]);
      aoConcluir();
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    salvar.mutate();
  }
  const erros = camposDe(salvar.error);

  return (
    <section className="cartao" aria-labelledby="titulo-form-parceiro">
      <h2 id="titulo-form-parceiro">{parceiro ? `Editar ${parceiro.nome}` : 'Novo parceiro'}</h2>
      <form className="formulario" onSubmit={enviar}>
        <fieldset className="opcoes-tipo">
          <legend>Papéis</legend>
          <label className="opcao-tipo">
            <input type="checkbox" checked={valores.ehFornecedor} onChange={(e) => definir('ehFornecedor', e.target.checked)} />
            <span>
              <strong>Fornecedor</strong>
              <span>Recebe cotações, pedidos e documentos a pagar.</span>
            </span>
          </label>
          <label className="opcao-tipo">
            <input type="checkbox" checked={valores.ehCliente} onChange={(e) => definir('ehCliente', e.target.checked)} />
            <span>
              <strong>Cliente</strong>
              <span>Pode ter documentos a receber.</span>
            </span>
          </label>
          {erros.ehFornecedor && <span className="erro-campo">{erros.ehFornecedor}</span>}
        </fieldset>
        <div className="grade-campos">
          <div className="campo campo-largo">
            <label htmlFor="f-nome">Nome do parceiro</label>
            <input id="f-nome" required minLength={2} maxLength={120} value={valores.nome} onChange={(e) => definir('nome', e.target.value)} />
            {erros.nome && <span className="erro-campo">{erros.nome}</span>}
          </div>
          <div className="campo">
            <label htmlFor="f-contato">Pessoa de contato (opcional)</label>
            <input id="f-contato" maxLength={120} value={valores.contatoNome} onChange={(e) => definir('contatoNome', e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="f-telefone">Telefone (opcional)</label>
            <input id="f-telefone" maxLength={40} value={valores.telefone} onChange={(e) => definir('telefone', e.target.value)} />
          </div>
          <div className="campo campo-largo">
            <label htmlFor="f-email">E-mail (opcional)</label>
            <input id="f-email" type="email" maxLength={160} value={valores.email} onChange={(e) => definir('email', e.target.value)} />
            {erros.email && <span className="erro-campo">{erros.email}</span>}
          </div>
          <div className="campo campo-largo">
            <label htmlFor="f-obs">Observações (opcional)</label>
            <textarea id="f-obs" maxLength={2000} value={valores.observacoes} onChange={(e) => definir('observacoes', e.target.value)} />
          </div>
          {parceiro && (
            <label className="opcao-linha campo-largo">
              <input type="checkbox" checked={valores.ativo} onChange={(e) => definir('ativo', e.target.checked)} />
              <span>
                <strong>Parceiro ativo</strong>
                <span className="ajuda"> Inativos continuam no histórico, mas não entram em novas cotações nem documentos.</span>
              </span>
            </label>
          )}
        </div>
        {salvar.isError && (
          <p className="aviso-erro" role="alert">
            {mensagemDe(salvar.error)}
          </p>
        )}
        <div className="acoes">
          <button className="botao" type="submit" disabled={salvar.isPending}>
            {salvar.isPending ? 'Salvando…' : parceiro ? 'Salvar parceiro' : 'Cadastrar parceiro'}
          </button>
          {parceiro && (
            <button className="botao botao-secundario" type="button" onClick={aoConcluir}>
              Cancelar edição
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

/** Cadastro de parceiros: fornecedores e clientes no mesmo lugar. */
export function ParceirosPagina() {
  const { empresa } = useEmpresa();
  const [emEdicao, setEmEdicao] = useState<Parceiro | null>(null);
  const [formulario, setFormulario] = useState(0);
  const consulta = useQuery({ queryKey: ['parceiros', empresa.id, 'todos'], queryFn: () => api.parceiros(empresa.id) });

  if (consulta.isPending) return <p className="carregando">Carregando parceiros…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </div>
    );
  }

  const { parceiros, papel } = consulta.data;
  const admin = papel === 'ADMIN';
  const concluir = () => {
    setEmEdicao(null);
    setFormulario((n) => n + 1);
  };

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>Parceiros</h1>
          <p className="suave">
            Fornecedores e clientes de {empresa.nome}: {parceiros.length === 1 ? '1 cadastro' : `${parceiros.length} cadastros`}
          </p>
        </div>
      </div>

      <section className="cartao" aria-labelledby="titulo-lista-parceiros">
        <h2 id="titulo-lista-parceiros">Cadastro</h2>
        {parceiros.length === 0 ? (
          <p className="suave">{admin ? 'Nenhum parceiro ainda. Cadastre o primeiro no formulário abaixo.' : 'Nenhum parceiro cadastrado.'}</p>
        ) : (
          <div className="tabela-rolagem">
            <table>
              <thead>
                <tr>
                  <th>Parceiro</th>
                  <th>Papéis</th>
                  <th>Contato</th>
                  <th>Telefone</th>
                  <th>E-mail</th>
                  <th>Situação</th>
                  {admin && <th />}
                </tr>
              </thead>
              <tbody>
                {parceiros.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.nome}</strong>
                      {p.observacoes && <div className="suave">{p.observacoes}</div>}
                    </td>
                    <td>{papeisDe(p).join(' e ')}</td>
                    <td>{p.contatoNome ?? '—'}</td>
                    <td>{p.telefone ?? '—'}</td>
                    <td>{p.email ?? '—'}</td>
                    <td>
                      <span className={`etiqueta ${p.ativo ? 'etiqueta-rascunho' : ''}`}>{p.ativo ? 'Ativo' : 'Inativo'}</span>
                    </td>
                    {admin && (
                      <td>
                        <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => setEmEdicao(p)} aria-label={`Editar ${p.nome}`}>
                          Editar
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {admin && <Formulario key={emEdicao ? `${emEdicao.id}:${emEdicao.versao}` : `novo:${formulario}`} parceiro={emEdicao ?? undefined} aoConcluir={concluir} />}
    </div>
  );
}
