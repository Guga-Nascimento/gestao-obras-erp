import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROTULO_PAPEL, SENHA_TAMANHO_MINIMO } from '@gestao-obras/contracts';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi, mensagemDe } from '../api';
import { CHAVE_ME, Logo } from '../App';

function Moldura({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <main className="pagina-estreita">
      <div className="entrada-marca">
        <Logo altura={64} />
        <p className="suave">Gestão de Obras para construtoras e incorporadoras</p>
      </div>
      <section className="cartao">
        <h1 style={{ marginBottom: 16 }}>{titulo}</h1>
        {children}
      </section>
    </main>
  );
}

/** Destino depois de entrar: só caminhos internos (nunca outro site). */
function useDestino(): { destino: string | null; sufixo: string } {
  const [parametros] = useSearchParams();
  const voltar = parametros.get('voltar');
  const destino = voltar && /^\/(?!\/)[A-Za-z0-9/_-]*$/.test(voltar) ? voltar : null;
  return { destino, sufixo: destino ? `?voltar=${encodeURIComponent(destino)}` : '' };
}

export function Entrar() {
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const { destino, sufixo } = useDestino();
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');

  const login = useMutation({
    mutationFn: () => api.entrar(email.trim(), senha),
    onSuccess: () => {
      consultas.clear();
      navegar(destino ?? '/', { replace: true });
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    login.mutate();
  }

  return (
    <Moldura titulo="Entrar">
      <form className="formulario" onSubmit={enviar}>
        <div className="campo">
          <label htmlFor="email">E-mail</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="senha">Senha</label>
          <input id="senha" type="password" autoComplete="current-password" required value={senha} onChange={(e) => setSenha(e.target.value)} />
        </div>
        {login.isError && (
          <p className="aviso-erro" role="alert">
            {mensagemDe(login.error)}
          </p>
        )}
        <button className="botao" type="submit" disabled={login.isPending}>
          {login.isPending ? 'Entrando…' : 'Entrar'}
        </button>
        <p className="suave">
          <Link to="/esqueci-senha">Esqueci minha senha</Link>
        </p>
        <p className="suave">
          Ainda não tem conta? <Link to={`/cadastro${sufixo}`}>Criar conta</Link>
        </p>
      </form>
    </Moldura>
  );
}

export function Cadastro() {
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const { destino, sufixo } = useDestino();
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');

  const cadastro = useMutation({
    mutationFn: () => api.cadastrar(nome.trim(), email.trim(), senha),
    onSuccess: (resultado) => {
      consultas.clear();
      // Com a confirmação de e-mail obrigatória, o cadastro não abre sessão.
      if (resultado.entrou) navegar(destino ?? '/empresas', { replace: true });
    },
  });

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    cadastro.mutate();
  }

  if (cadastro.isSuccess && !cadastro.data.entrou) {
    return (
      <Moldura titulo="Confira o seu e-mail">
        <p className="aviso-sucesso" role="status">
          Se o cadastro for válido, enviamos um link de confirmação para <strong>{email.trim()}</strong>. Abra o link para ativar o acesso.
        </p>
        <p className="suave" style={{ marginTop: 12 }}>
          O link vale por 24 horas e só pode ser usado uma vez. Depois de confirmar, <Link to={`/entrar${sufixo}`}>entre com a sua senha</Link>.
        </p>
      </Moldura>
    );
  }

  return (
    <Moldura titulo="Criar conta">
      <form className="formulario" onSubmit={enviar}>
        <div className="campo">
          <label htmlFor="nome">Seu nome</label>
          <input id="nome" autoComplete="name" required minLength={2} maxLength={120} value={nome} onChange={(e) => setNome(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="email">E-mail</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="senha">Senha</label>
          <input
            id="senha"
            type="password"
            autoComplete="new-password"
            required
            minLength={SENHA_TAMANHO_MINIMO}
            maxLength={128}
            aria-describedby="senha-ajuda"
            value={senha}
            onChange={(e) => setSenha(e.target.value)}
          />
          <span id="senha-ajuda" className="ajuda">
            Use pelo menos {SENHA_TAMANHO_MINIMO} caracteres.
          </span>
        </div>
        {cadastro.isError && (
          <p className="aviso-erro" role="alert">
            {mensagemDe(cadastro.error)}
          </p>
        )}
        <button className="botao" type="submit" disabled={cadastro.isPending}>
          {cadastro.isPending ? 'Criando…' : 'Criar conta'}
        </button>
        <p className="suave">
          Já tem conta? <Link to={`/entrar${sufixo}`}>Entrar</Link>
        </p>
      </form>
    </Moldura>
  );
}

/** Pedido de redefinição: a resposta é a mesma, exista ou não a conta. */
export function EsqueciSenha() {
  const [email, setEmail] = useState('');
  const pedido = useMutation({ mutationFn: () => api.pedirRedefinicaoDeSenha(email.trim()) });

  if (pedido.isSuccess) {
    return (
      <Moldura titulo="Confira o seu e-mail">
        <p className="aviso-sucesso" role="status">
          Se existir uma conta com esse e-mail, enviamos um link para redefinir a senha.
        </p>
        <p className="suave" style={{ marginTop: 12 }}>
          O link vale por 1 hora e só pode ser usado uma vez. <Link to="/entrar">Voltar para a entrada</Link>
        </p>
      </Moldura>
    );
  }
  return (
    <Moldura titulo="Redefinir a senha">
      <form
        className="formulario"
        onSubmit={(evento) => {
          evento.preventDefault();
          pedido.mutate();
        }}
      >
        <p className="suave">Informe o e-mail da sua conta. Você receberá um link para escolher uma nova senha.</p>
        <div className="campo">
          <label htmlFor="email">E-mail</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {pedido.isError && (
          <p className="aviso-erro" role="alert">
            {mensagemDe(pedido.error)}
          </p>
        )}
        <button className="botao" type="submit" disabled={pedido.isPending}>
          {pedido.isPending ? 'Enviando…' : 'Enviar link'}
        </button>
        <p className="suave">
          <Link to="/entrar">Voltar para a entrada</Link>
        </p>
      </form>
    </Moldura>
  );
}

export function RedefinirSenha() {
  const [parametros] = useSearchParams();
  const token = parametros.get('token') ?? '';
  const [senha, setSenha] = useState('');
  const [repetida, setRepetida] = useState('');
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const troca = useMutation({ mutationFn: () => api.redefinirSenha(token, senha) });

  if (troca.isSuccess) {
    return (
      <Moldura titulo="Senha alterada">
        <p className="aviso-sucesso" role="status">
          A sua senha foi alterada e as sessões abertas foram encerradas.
        </p>
        <p style={{ marginTop: 12 }}>
          <Link className="botao" to="/entrar">
            Entrar com a nova senha
          </Link>
        </p>
      </Moldura>
    );
  }
  return (
    <Moldura titulo="Escolher nova senha">
      <form
        className="formulario"
        onSubmit={(evento) => {
          evento.preventDefault();
          if (senha !== repetida) return setErroLocal('As duas senhas precisam ser iguais.');
          setErroLocal(null);
          troca.mutate();
        }}
      >
        <div className="campo">
          <label htmlFor="nova-senha">Nova senha</label>
          <input id="nova-senha" type="password" autoComplete="new-password" required minLength={SENHA_TAMANHO_MINIMO} maxLength={128} value={senha} onChange={(e) => setSenha(e.target.value)} />
          <span className="ajuda">Use pelo menos {SENHA_TAMANHO_MINIMO} caracteres.</span>
        </div>
        <div className="campo">
          <label htmlFor="repetir-senha">Repita a nova senha</label>
          <input id="repetir-senha" type="password" autoComplete="new-password" required value={repetida} onChange={(e) => setRepetida(e.target.value)} />
        </div>
        {(erroLocal ?? troca.error) && (
          <p className="aviso-erro" role="alert">
            {erroLocal ?? 'Este link é inválido, expirou ou já foi utilizado. Peça um novo link de redefinição.'}
          </p>
        )}
        <button className="botao" type="submit" disabled={troca.isPending || !token}>
          {troca.isPending ? 'Alterando…' : 'Alterar senha'}
        </button>
        <p className="suave">
          <Link to="/esqueci-senha">Pedir um novo link</Link>
        </p>
      </form>
    </Moldura>
  );
}

/** Confirma o e-mail com o token do link, uma única vez. */
export function ConfirmarEmail() {
  const [parametros] = useSearchParams();
  const token = parametros.get('token') ?? '';
  const confirmacao = useMutation({ mutationFn: () => api.confirmarEmail(token) });
  // O link é de uso único: a confirmação é disparada uma vez só por abertura da página.
  const disparado = useRef(false);
  const { mutate } = confirmacao;
  useEffect(() => {
    if (disparado.current || !token) return;
    disparado.current = true;
    mutate();
  }, [mutate, token]);

  return (
    <Moldura titulo="Confirmação de e-mail">
      {confirmacao.isSuccess ? (
        <>
          <p className="aviso-sucesso" role="status">
            E-mail confirmado. O seu acesso está ativo.
          </p>
          <p style={{ marginTop: 12 }}>
            <Link className="botao" to="/entrar">
              Entrar
            </Link>
          </p>
        </>
      ) : confirmacao.isError || !token ? (
        <>
          <p className="aviso-erro" role="alert">
            Este link é inválido, expirou ou já foi utilizado.
          </p>
          <p className="suave" style={{ marginTop: 12 }}>
            Se o seu e-mail já foi confirmado, basta <Link to="/entrar">entrar</Link>. Caso contrário, tente entrar para receber um novo link.
          </p>
        </>
      ) : (
        <p className="carregando">Confirmando…</p>
      )}
    </Moldura>
  );
}

/** Aceite de convite para uma empresa. Exige estar na conta do e-mail convidado. */
export function ConvitePagina() {
  const { token = '' } = useParams();
  const navegar = useNavigate();
  const consultas = useQueryClient();
  const voltar = `?voltar=${encodeURIComponent(`/convite/${token}`)}`;
  const consulta = useQuery({ queryKey: ['convite', token], queryFn: () => api.verConvite(token), retry: false, staleTime: 0 });
  const aceite = useMutation({
    mutationFn: () => api.aceitarConvite(token),
    onSuccess: async (resultado) => {
      await consultas.invalidateQueries({ queryKey: CHAVE_ME });
      navegar(`/e/${resultado.empresaId}`, { replace: true });
    },
  });
  const sair = useMutation({
    mutationFn: api.sair,
    onSettled: () => {
      consultas.clear();
      navegar(`/entrar${voltar}`, { replace: true });
    },
  });

  const semSessao = consulta.error instanceof ErroApi && consulta.error.status === 401;
  return (
    <Moldura titulo="Convite para uma empresa">
      {consulta.isPending ? (
        <p className="carregando">Carregando convite…</p>
      ) : semSessao ? (
        <>
          <p>Para aceitar o convite, entre com a conta do e-mail que recebeu a mensagem. Se ainda não tem conta, crie uma com esse mesmo e-mail.</p>
          <div className="acoes" style={{ marginTop: 16 }}>
            <Link className="botao" to={`/entrar${voltar}`}>
              Entrar
            </Link>
            <Link className="botao botao-secundario" to={`/cadastro${voltar}`}>
              Criar conta
            </Link>
          </div>
        </>
      ) : consulta.isError ? (
        <p className="aviso-erro" role="alert">
          {mensagemDe(consulta.error)}
        </p>
      ) : !consulta.data.emailConfere ? (
        <>
          <p className="aviso-atencao" role="alert">
            Este convite para a empresa <strong>{consulta.data.empresaNome}</strong> foi enviado para outro e-mail. Entre com a conta do e-mail convidado para aceitar.
          </p>
          <div className="acoes" style={{ marginTop: 16 }}>
            <button className="botao botao-secundario" type="button" onClick={() => sair.mutate()}>
              Sair e entrar com outra conta
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Você foi convidado para participar da empresa <strong>{consulta.data.empresaNome}</strong> como <strong>{ROTULO_PAPEL[consulta.data.papel].toLowerCase()}</strong>.
          </p>
          <p className="suave" style={{ marginTop: 8 }}>
            {consulta.data.papel === 'ADMIN' ? 'Administradores cadastram, alteram e aprovam. ' : 'Membros consultam as informações da empresa, sem alterar. '}
            O convite só pode ser usado uma vez.
          </p>
          {aceite.isError && (
            <p className="aviso-erro" role="alert" style={{ marginTop: 12 }}>
              {mensagemDe(aceite.error)}
            </p>
          )}
          <div className="acoes" style={{ marginTop: 16 }}>
            <button className="botao" type="button" disabled={aceite.isPending} onClick={() => aceite.mutate()}>
              {aceite.isPending ? 'Aceitando…' : 'Aceitar convite'}
            </button>
          </div>
        </>
      )}
    </Moldura>
  );
}
