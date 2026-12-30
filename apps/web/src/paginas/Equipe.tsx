import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROTULO_PAPEL, ROTULO_SITUACAO_CONVITE, type AcessosDaEmpresa, type MembroDaEmpresa, type PapelMembro, type SituacaoConvite } from '@gestao-obras/contracts';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, mensagemDe } from '../api';
import { CHAVE_ME, useEmpresa } from '../App';
import { formatarDataHora } from '../formato';

const CLASSE_CONVITE: Record<SituacaoConvite, string> = { PENDENTE: 'etiqueta-rascunho', ACEITO: 'etiqueta-vigente', EXPIRADO: '', REVOGADO: '' };

/** Membros da empresa, convites e histórico de acessos. ADMIN altera; MEMBRO consulta. */
export function EquipePagina() {
  const { empresa, me } = useEmpresa();
  const consultas = useQueryClient();
  const navegar = useNavigate();
  const chave = ['membros', empresa.id];
  const consulta = useQuery({ queryKey: chave, queryFn: () => api.acessos(empresa.id), staleTime: 0 });
  const [email, setEmail] = useState('');
  const [papel, setPapel] = useState<PapelMembro>('MEMBRO');
  const [remover, setRemover] = useState<MembroDaEmpresa | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // Mudança que atinge o próprio usuário (rebaixar-se ou sair) muda o que ele pode ver.
  const atualizar = (novo: AcessosDaEmpresa, mensagem: string) => {
    consultas.setQueryData(chave, novo);
    void consultas.invalidateQueries({ queryKey: CHAVE_ME });
    setAviso(mensagem);
    setRemover(null);
  };

  const convidar = useMutation({
    mutationFn: () => api.convidar(empresa.id, { email, papel }),
    onSuccess: (novo) => {
      atualizar(novo, `Convite enviado para ${email.trim().toLowerCase()}.`);
      setEmail('');
    },
  });
  const revogar = useMutation({ mutationFn: (id: string) => api.revogarConvite(empresa.id, id), onSuccess: (novo) => atualizar(novo, 'Convite revogado.') });
  const alterar = useMutation({
    mutationFn: (dados: { usuarioId: string; papel: PapelMembro }) => api.alterarPapel(empresa.id, dados.usuarioId, dados.papel),
    onSuccess: (novo) => atualizar(novo, 'Papel alterado.'),
  });
  const excluir = useMutation({
    mutationFn: (usuarioId: string) => api.removerMembro(empresa.id, usuarioId),
    onSuccess: async (resultado) => {
      if ('saiu' in resultado) {
        await consultas.invalidateQueries({ queryKey: CHAVE_ME });
        navegar('/empresas', { replace: true });
        return;
      }
      atualizar(resultado, 'Acesso revogado.');
    },
  });

  if (consulta.isPending) return <p className="carregando">Carregando equipe…</p>;
  if (consulta.isError) {
    return (
      <div className="pagina">
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      </div>
    );
  }

  const { membros, convites, eventos } = consulta.data;
  const admin = consulta.data.papel === 'ADMIN';
  const administradores = membros.filter((m) => m.papel === 'ADMIN').length;
  const falha = alterar.error ?? excluir.error ?? revogar.error;

  return (
    <div className="pagina">
      <div className="titulo-pagina">
        <div>
          <h1>Equipe</h1>
          <p className="suave">
            {empresa.nome} · você é {ROTULO_PAPEL[consulta.data.papel].toLowerCase()}
          </p>
        </div>
      </div>

      {aviso && !falha && (
        <p className="aviso-sucesso" role="status">
          {aviso}
        </p>
      )}
      {falha && (
        <p className="aviso-erro" role="alert">
          {mensagemDe(falha)}
        </p>
      )}

      <section className="cartao" aria-labelledby="titulo-membros" data-testid="membros">
        <h2 id="titulo-membros">Membros</h2>
        <div className="tabela-rolagem">
          <table>
            <thead>
              <tr>
                <th>Nome</th>
                {admin && <th>E-mail</th>}
                <th>Papel</th>
                <th>Desde</th>
                {admin && <th />}
              </tr>
            </thead>
            <tbody>
              {membros.map((m) => {
                const unicoAdmin = m.papel === 'ADMIN' && administradores === 1;
                return (
                  <tr key={m.usuarioId} data-testid={`membro-${m.nome}`}>
                    <td>
                      {m.nome}
                      {m.voce && <span className="suave"> (você)</span>}
                    </td>
                    {admin && <td>{m.email}</td>}
                    <td>
                      {admin ? (
                        <select
                          aria-label={`Papel de ${m.nome}`}
                          value={m.papel}
                          disabled={unicoAdmin || alterar.isPending}
                          onChange={(e) => alterar.mutate({ usuarioId: m.usuarioId, papel: e.target.value as PapelMembro })}
                        >
                          <option value="ADMIN">{ROTULO_PAPEL.ADMIN}</option>
                          <option value="MEMBRO">{ROTULO_PAPEL.MEMBRO}</option>
                        </select>
                      ) : (
                        <span className={`etiqueta ${m.papel === 'ADMIN' ? 'etiqueta-vigente' : ''}`}>{ROTULO_PAPEL[m.papel]}</span>
                      )}
                      {admin && unicoAdmin && <div className="suave">Único administrador</div>}
                    </td>
                    <td>{formatarDataHora(m.desde)}</td>
                    {admin && (
                      <td>
                        <button
                          className="botao botao-secundario botao-pequeno"
                          type="button"
                          disabled={unicoAdmin}
                          aria-label={m.voce ? 'Sair da empresa' : `Revogar acesso de ${m.nome}`}
                          onClick={() => setRemover(m)}
                        >
                          {m.voce ? 'Sair da empresa' : 'Revogar acesso'}
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="suave" style={{ marginTop: 12 }}>
          Administradores cadastram, alteram e aprovam. Membros consultam, sem alterar. A empresa sempre mantém pelo menos um administrador.
          {admin && ' Aqui não se altera a senha de ninguém: cada pessoa cuida da própria conta.'}
        </p>
      </section>

      {admin && remover && (
        <section className="cartao formulario destaque-selecao" aria-labelledby="titulo-remover">
          <h2 id="titulo-remover">{remover.voce ? 'Sair da empresa' : `Revogar o acesso de ${remover.nome}`}</h2>
          <p className="suave">
            {remover.voce
              ? 'Você deixará de ver esta empresa. Para voltar, será preciso um novo convite.'
              : 'A pessoa perde o acesso a esta empresa imediatamente. A conta dela e os acessos a outras empresas não mudam. Para voltar, será preciso um novo convite.'}
          </p>
          <div className="acoes">
            <button className="botao" type="button" disabled={excluir.isPending} onClick={() => excluir.mutate(remover.usuarioId)}>
              {excluir.isPending ? 'Aguarde…' : remover.voce ? 'Confirmar saída' : 'Confirmar revogação'}
            </button>
            <button className="botao botao-secundario" type="button" onClick={() => setRemover(null)}>
              Voltar
            </button>
          </div>
        </section>
      )}

      {admin && (
        <>
          <form
            className="cartao formulario"
            aria-labelledby="titulo-convidar"
            onSubmit={(evento) => {
              evento.preventDefault();
              setAviso(null);
              convidar.mutate();
            }}
          >
            <h2 id="titulo-convidar">Convidar pessoa</h2>
            <div className="grade-campos">
              <div className="campo">
                <label htmlFor="cv-email">E-mail do convidado</label>
                <input id="cv-email" type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="campo">
                <label htmlFor="cv-papel">Papel</label>
                <select id="cv-papel" value={papel} onChange={(e) => setPapel(e.target.value as PapelMembro)}>
                  <option value="MEMBRO">{ROTULO_PAPEL.MEMBRO} (consulta)</option>
                  <option value="ADMIN">{ROTULO_PAPEL.ADMIN} (altera)</option>
                </select>
              </div>
            </div>
            {convidar.isError && (
              <p className="aviso-erro" role="alert">
                {mensagemDe(convidar.error)}
              </p>
            )}
            <div className="acoes">
              <button className="botao" type="submit" disabled={convidar.isPending}>
                {convidar.isPending ? 'Enviando…' : 'Enviar convite'}
              </button>
            </div>
            <p className="suave">
              O convite vai por e-mail, vale por 72 horas e só pode ser usado uma vez, pela conta do e-mail convidado. Um novo convite para o mesmo e-mail invalida o anterior.
            </p>
          </form>

          <section className="cartao" aria-labelledby="titulo-convites" data-testid="convites">
            <h2 id="titulo-convites">Convites</h2>
            {convites.length === 0 ? (
              <p className="suave">Nenhum convite enviado.</p>
            ) : (
              <div className="tabela-rolagem">
                <table>
                  <thead>
                    <tr>
                      <th>E-mail</th>
                      <th>Papel</th>
                      <th>Situação</th>
                      <th>Validade</th>
                      <th>Enviado por</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {convites.map((c) => (
                      <tr key={c.id} className={c.situacao === 'PENDENTE' || c.situacao === 'ACEITO' ? undefined : 'linha-cancelada'}>
                        <td>{c.email}</td>
                        <td>{ROTULO_PAPEL[c.papel]}</td>
                        <td>
                          <span className={`etiqueta ${CLASSE_CONVITE[c.situacao]}`}>{ROTULO_SITUACAO_CONVITE[c.situacao]}</span>
                        </td>
                        <td>{formatarDataHora(c.expiraEm)}</td>
                        <td>
                          {c.criadoPorNome}, {formatarDataHora(c.criadoEm)}
                        </td>
                        <td>
                          {c.situacao === 'PENDENTE' && (
                            <button className="botao botao-secundario botao-pequeno" type="button" disabled={revogar.isPending} aria-label={`Revogar convite de ${c.email}`} onClick={() => revogar.mutate(c.id)}>
                              Revogar convite
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="cartao" aria-labelledby="titulo-historico-acessos">
            <h2 id="titulo-historico-acessos">Histórico de acessos</h2>
            {eventos.length === 0 ? (
              <p className="suave">Nenhuma alteração de acesso registrada.</p>
            ) : (
              <ol className="historico" data-testid="historico-acessos">
                {eventos.map((evento) => (
                  <li key={evento.id}>
                    <span className="suave">
                      {formatarDataHora(evento.criadoEm)} — {evento.usuarioNome}
                    </span>
                    <span>{evento.descricao}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
      {!admin && me.usuario && <p className="suave">Convites e alterações de acesso são feitos pelos administradores da empresa.</p>}
    </div>
  );
}
