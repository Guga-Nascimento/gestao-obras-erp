import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, camposDe, mensagemDe } from '../api';
import { CHAVE_ME, lembrarEmpresa, useSessao } from '../App';

export function Empresas() {
  const { me } = useSessao();
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const [nome, setNome] = useState('');

  const criar = useMutation({
    mutationFn: () => api.criarEmpresa(nome.trim()),
    onSuccess: async (empresa) => {
      await consultas.invalidateQueries({ queryKey: CHAVE_ME });
      lembrarEmpresa(empresa.id);
      navegar(`/e/${empresa.id}`);
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    criar.mutate();
  }

  const primeira = me.empresas.length === 0;

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>{primeira ? `Olá, ${me.usuario.nome}` : 'Suas empresas'}</h1>
          <p className="suave">
            {primeira
              ? 'Para começar, crie a empresa em que você vai trabalhar.'
              : 'Escolha a empresa em que deseja trabalhar agora.'}
          </p>
        </div>
      </div>

      <div className="duas-colunas">
        {!primeira && (
          <section className="cartao" aria-labelledby="titulo-lista">
            <h2 id="titulo-lista">Empresas às quais você pertence</h2>
            <ul className="lista-empresas">
              {me.empresas.map((empresa) => (
                <li key={empresa.id}>
                  <Link to={`/e/${empresa.id}`} onClick={() => lembrarEmpresa(empresa.id)}>
                    <span>{empresa.nome}</span>
                    <span className="etiqueta">{empresa.papel === 'ADMIN' ? 'Administrador' : 'Membro'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="cartao" aria-labelledby="titulo-nova">
          <h2 id="titulo-nova">{primeira ? 'Criar empresa' : 'Criar outra empresa'}</h2>
          <form className="formulario" onSubmit={enviar}>
            <div className="campo">
              <label htmlFor="nome-empresa">Nome da empresa</label>
              <input
                id="nome-empresa"
                required
                minLength={2}
                maxLength={120}
                value={nome}
                onChange={(e) => setNome(e.target.value)}
              />
              {camposDe(criar.error).nome && <span className="erro-campo">{camposDe(criar.error).nome}</span>}
              <span className="ajuda">Você será o administrador desta empresa.</span>
            </div>
            {criar.isError && (
              <p className="aviso-erro" role="alert">
                {mensagemDe(criar.error)}
              </p>
            )}
            <div className="acoes">
              <button className="botao" type="submit" disabled={criar.isPending}>
                {criar.isPending ? 'Criando…' : 'Criar empresa'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
