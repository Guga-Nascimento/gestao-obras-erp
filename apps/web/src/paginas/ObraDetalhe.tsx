import { useQuery } from '@tanstack/react-query';
import { ROTULO_STATUS_OBRA } from '@gestao-obras/contracts';
import { Link, useParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { useEmpresa } from '../App';
import { EtiquetaTipo, formatarData, formatarDataHora } from '../formato';

export function ObraDetalhe() {
  const { empresa } = useEmpresa();
  const { obraId = '' } = useParams();
  const base = `/e/${empresa.id}/obras`;
  const consulta = useQuery({ queryKey: ['obra', empresa.id, obraId], queryFn: () => api.obra(empresa.id, obraId) });

  if (consulta.isPending) return <p className="carregando">Carregando obra…</p>;
  if (consulta.isError) {
    const naoEncontrada = consulta.error instanceof ErroApi && consulta.error.status === 404;
    return (
      <div className="pagina">
        <section className="cartao vazio">
          <h1>{naoEncontrada ? 'Obra não encontrada' : 'Não foi possível abrir a obra'}</h1>
          <p className="suave">
            {naoEncontrada ? 'Ela não existe nesta empresa.' : mensagemDe(consulta.error)}
          </p>
          <Link className="botao" to={base}>
            Voltar para obras
          </Link>
        </section>
      </div>
    );
  }

  const obra = consulta.data;
  const local = [obra.endereco, obra.cidade && `${obra.cidade}${obra.uf ? `/${obra.uf}` : ''}`].filter(Boolean).join(' — ');

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <p>
            <Link to={base}>← Obras</Link>
          </p>
          <h1>{obra.nome}</h1>
          <p className="acoes" style={{ marginTop: 8 }}>
            <EtiquetaTipo tipo={obra.tipo} />
            <span className="etiqueta">{ROTULO_STATUS_OBRA[obra.status]}</span>
          </p>
        </div>
        <div className="acoes">
          <Link className="botao" to={`${base}/${obra.id}/orcamento`}>
            Orçamento
          </Link>
          {obra.tipo === 'EXECUCAO_CLIENTE' && (
            <Link className="botao" to={`${base}/${obra.id}/contrato`}>
              Contrato e medições
            </Link>
          )}
          {obra.tipo === 'EMPREENDIMENTO' && (
            <Link className="botao" to={`${base}/${obra.id}/unidades`}>
              Unidades e vendas
            </Link>
          )}
          {empresa.papel === 'ADMIN' && (
            <Link className="botao botao-secundario" to={`${base}/${obra.id}/editar`}>
              Editar obra
            </Link>
          )}
        </div>
      </div>

      <section className="cartao" aria-labelledby="titulo-dados">
        <h2 id="titulo-dados">Dados da obra</h2>
        <dl className="detalhes">
          <div>
            <dt>Código</dt>
            <dd>{obra.codigo ?? '—'}</dd>
          </div>
          {obra.tipo === 'EXECUCAO_CLIENTE' && (
            <div>
              <dt>Cliente</dt>
              <dd>{obra.clienteNome ?? '—'}</dd>
            </div>
          )}
          <div>
            <dt>Início</dt>
            <dd>{formatarData(obra.dataInicio)}</dd>
          </div>
          <div>
            <dt>Previsão de término</dt>
            <dd>{formatarData(obra.dataPrevisaoTermino)}</dd>
          </div>
          <div>
            <dt>Local</dt>
            <dd>{local || '—'}</dd>
          </div>
          <div>
            <dt>Última atualização</dt>
            <dd>{formatarDataHora(obra.atualizadoEm)}</dd>
          </div>
          <div className="largo">
            <dt>Descrição</dt>
            <dd>{obra.descricao ?? '—'}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
