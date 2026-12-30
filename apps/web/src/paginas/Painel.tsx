import { useQuery } from '@tanstack/react-query';
import { ROTULO_STATUS_OBRA, STATUS_OBRA } from '@gestao-obras/contracts';
import { Link } from 'react-router-dom';
import { api, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { EtiquetaTipo, formatarDataHora } from '../formato';

export function PainelPagina() {
  const { empresa } = useEmpresa();
  const consulta = useQuery({ queryKey: ['painel', empresa.id], queryFn: () => api.painel(empresa.id) });

  if (consulta.isPending) return <p className="carregando">Carregando painel…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </div>
    );
  }

  const painel = consulta.data;
  const base = `/e/${empresa.id}`;

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>Painel</h1>
          <p className="suave">{painel.empresa.nome}</p>
        </div>
        {empresa.papel === 'ADMIN' && (
          <Link className="botao" to={`${base}/obras/nova`}>
            Nova obra
          </Link>
        )}
      </div>

      <section className="indicadores" aria-label="Indicadores">
        <div className="indicador indicador-destaque">
          <span className="indicador-valor" data-testid="total-obras">
            {painel.totalObras}
          </span>
          <span className="indicador-rotulo">Obras cadastradas</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor" data-testid="total-execucao">
            {painel.porTipo.EXECUCAO_CLIENTE}
          </span>
          <span className="indicador-rotulo">Execução para cliente</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor" data-testid="total-empreendimento">
            {painel.porTipo.EMPREENDIMENTO}
          </span>
          <span className="indicador-rotulo">Empreendimentos próprios</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor">{painel.porStatus.EM_ANDAMENTO}</span>
          <span className="indicador-rotulo">Em andamento</span>
        </div>
        <div className="indicador">
          <span className="indicador-valor">{painel.membros}</span>
          <span className="indicador-rotulo">{painel.membros === 1 ? 'Pessoa na empresa' : 'Pessoas na empresa'}</span>
        </div>
      </section>

      {painel.totalObras === 0 ? (
        <section className="cartao vazio">
          <h2>Nenhuma obra cadastrada</h2>
          <p className="suave">Cadastre a primeira obra para acompanhar os números desta empresa.</p>
          <Link className="botao" to={`${base}/obras/nova`}>
            Cadastrar obra
          </Link>
        </section>
      ) : (
        <div className="duas-colunas">
          <section className="cartao" aria-labelledby="titulo-status">
            <h2 id="titulo-status">Obras por status</h2>
            <ul className="lista-status">
              {STATUS_OBRA.map((status) => {
                const quantidade = painel.porStatus[status];
                const largura = painel.totalObras > 0 ? (quantidade / painel.totalObras) * 100 : 0;
                return (
                  <li key={status}>
                    <span>{ROTULO_STATUS_OBRA[status]}</span>
                    <span className="barra" aria-hidden="true">
                      <span style={{ width: `${largura}%` }} />
                    </span>
                    <span className="quantidade">{quantidade}</span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="cartao" aria-labelledby="titulo-recentes">
            <h2 id="titulo-recentes">Atualizadas recentemente</h2>
            <div className="tabela-rolagem">
              <table>
                <thead>
                  <tr>
                    <th>Obra</th>
                    <th>Tipo</th>
                    <th>Atualizada em</th>
                  </tr>
                </thead>
                <tbody>
                  {painel.recentes.map((obra) => (
                    <tr key={obra.id}>
                      <td>
                        <Link to={`${base}/obras/${obra.id}`}>{obra.nome}</Link>
                      </td>
                      <td>
                        <EtiquetaTipo tipo={obra.tipo} />
                      </td>
                      <td>{formatarDataHora(obra.atualizadoEm)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
