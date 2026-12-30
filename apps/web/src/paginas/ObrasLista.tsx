import { useQuery } from '@tanstack/react-query';
import { ROTULO_STATUS_OBRA, ROTULO_TIPO_OBRA, TIPOS_OBRA, type TipoObra } from '@gestao-obras/contracts';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { EtiquetaTipo, formatarData } from '../formato';

export function ObrasLista() {
  const { empresa } = useEmpresa();
  const [filtro, setFiltro] = useState<TipoObra | 'TODAS'>('TODAS');
  const consulta = useQuery({ queryKey: ['obras', empresa.id], queryFn: () => api.obras(empresa.id) });
  const base = `/e/${empresa.id}/obras`;

  if (consulta.isPending) return <p className="carregando">Carregando obras…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </div>
    );
  }

  const todas = consulta.data.obras;
  const visiveis = filtro === 'TODAS' ? todas : todas.filter((o) => o.tipo === filtro);

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>Obras</h1>
          <p className="suave">
            {todas.length === 1 ? '1 obra cadastrada' : `${todas.length} obras cadastradas`} em {empresa.nome}
          </p>
        </div>
        {empresa.papel === 'ADMIN' && (
          <Link className="botao" to={`${base}/nova`}>
            Nova obra
          </Link>
        )}
      </div>

      {todas.length === 0 ? (
        <section className="cartao vazio">
          <h2>Nenhuma obra cadastrada</h2>
          <p className="suave">Cadastre obras executadas para clientes e empreendimentos próprios.</p>
          <Link className="botao" to={`${base}/nova`}>
            Cadastrar obra
          </Link>
        </section>
      ) : (
        <section className="cartao">
          <div className="filtros" role="group" aria-label="Filtrar por tipo" style={{ marginBottom: 16 }}>
            <button className="filtro" type="button" aria-pressed={filtro === 'TODAS'} onClick={() => setFiltro('TODAS')}>
              Todas
            </button>
            {TIPOS_OBRA.map((tipo) => (
              <button
                key={tipo}
                className="filtro"
                type="button"
                aria-pressed={filtro === tipo}
                onClick={() => setFiltro(tipo)}
              >
                {ROTULO_TIPO_OBRA[tipo]}
              </button>
            ))}
          </div>

          {visiveis.length === 0 ? (
            <p className="suave">Nenhuma obra deste tipo.</p>
          ) : (
            <div className="tabela-rolagem">
              <table>
                <thead>
                  <tr>
                    <th>Obra</th>
                    <th>Tipo</th>
                    <th>Status</th>
                    <th>Cidade</th>
                    <th>Previsão de término</th>
                    <th>
                      <span className="suave">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visiveis.map((obra) => (
                    <tr key={obra.id}>
                      <td>
                        <Link to={`${base}/${obra.id}`}>{obra.nome}</Link>
                        {obra.codigo && <div className="suave">{obra.codigo}</div>}
                      </td>
                      <td>
                        <EtiquetaTipo tipo={obra.tipo} />
                      </td>
                      <td>
                        <span className="etiqueta">{ROTULO_STATUS_OBRA[obra.status]}</span>
                      </td>
                      <td>{obra.cidade ? `${obra.cidade}${obra.uf ? `/${obra.uf}` : ''}` : '—'}</td>
                      <td>{formatarData(obra.dataPrevisaoTermino)}</td>
                      <td>
                        {empresa.papel === 'ADMIN' && (
                          <Link to={`${base}/${obra.id}/editar`} aria-label={`Editar ${obra.nome}`}>
                            Editar
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
