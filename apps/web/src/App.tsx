import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EmpresaDoUsuario, Me } from '@gestao-obras/contracts';
import { useEffect } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { api, ErroApi } from './api';
import { Cadastro, ConfirmarEmail, ConvitePagina, Entrar, EsqueciSenha, RedefinirSenha } from './paginas/Acesso';
import { EquipePagina } from './paginas/Equipe';
import { ComprasLista, SolicitacaoEditar, SolicitacaoNova } from './paginas/Compras';
import { ContratoPagina } from './paginas/Contrato';
import { Empresas } from './paginas/Empresas';
import { ContasPagina, DocumentoNovo, DocumentoPagina, DocumentosLista, FinanceiroPainel } from './paginas/Financeiro';
import { ParceirosPagina } from './paginas/Fornecedores';
import { SolicitacaoPagina } from './paginas/Solicitacao';
import { ObraDetalhe } from './paginas/ObraDetalhe';
import { ObraEditar, ObraNova } from './paginas/ObraFormulario';
import { ObrasLista } from './paginas/ObrasLista';
import { OrcamentoPagina } from './paginas/Orcamento';
import { PainelPagina } from './paginas/Painel';
import { PedidoPagina, PedidosLista } from './paginas/Pedidos';
import { UnidadePagina, UnidadesPagina, VendaPagina } from './paginas/Vendas';

export const CHAVE_ME = ['me'] as const;
const CHAVE_ULTIMA_EMPRESA = 'gestao-obras:ultima-empresa';

export function lembrarEmpresa(id: string): void {
  try {
    localStorage.setItem(CHAVE_ULTIMA_EMPRESA, id);
  } catch {
    // Armazenamento indisponível: a seleção simplesmente não é lembrada.
  }
}

function ultimaEmpresa(): string | null {
  try {
    return localStorage.getItem(CHAVE_ULTIMA_EMPRESA);
  } catch {
    return null;
  }
}

export function Logo({ altura }: { altura?: number }) {
  const estilo = altura ? { height: altura } : undefined;
  return (
    <>
      <img className="logo-claro" src="/marca/logo-cabecalho-claro.svg" alt="CasaDigitalRP" style={estilo} />
      <img className="logo-escuro" src="/marca/logo-cabecalho-escuro.svg" alt="CasaDigitalRP" style={estilo} />
    </>
  );
}

export interface ContextoSessao {
  me: Me;
}

export interface ContextoEmpresa extends ContextoSessao {
  empresa: EmpresaDoUsuario;
}

export const useSessao = () => useOutletContext<ContextoSessao>();
export const useEmpresa = () => useOutletContext<ContextoEmpresa>();

/** Exige sessão: sem ela, leva ao login. */
function Protegido() {
  const consulta = useQuery({ queryKey: CHAVE_ME, queryFn: api.me });

  if (consulta.isPending) return <p className="carregando">Carregando…</p>;
  if (consulta.isError) {
    if (consulta.error instanceof ErroApi && consulta.error.status === 401) return <Navigate to="/entrar" replace />;
    return (
      <div className="pagina-estreita">
        <p className="aviso-erro" role="alert">
          {consulta.error.message}
        </p>
        <button className="botao" type="button" onClick={() => void consulta.refetch()}>
          Tentar novamente
        </button>
      </div>
    );
  }
  return <Outlet context={{ me: consulta.data } satisfies ContextoSessao} />;
}

function Cabecalho({ me, empresa }: { me: Me; empresa?: EmpresaDoUsuario }) {
  const navegar = useNavigate();
  const consultas = useQueryClient();

  async function sair() {
    try {
      await api.sair();
    } finally {
      consultas.clear();
      navegar('/entrar', { replace: true });
    }
  }

  return (
    <header className="cabecalho">
      <div className="cabecalho-linha">
        <Link className="marca" to={empresa ? `/e/${empresa.id}` : '/empresas'} aria-label="Gestão de Obras — início">
          <Logo />
          <span className="marca-produto">Gestão de Obras</span>
        </Link>

        {empresa && (
          <nav className="navegacao" aria-label="Principal">
            <NavLink to={`/e/${empresa.id}`} end>
              Painel
            </NavLink>
            <NavLink to={`/e/${empresa.id}/obras`}>Obras</NavLink>
            <NavLink to={`/e/${empresa.id}/compras`}>Compras</NavLink>
            <NavLink to={`/e/${empresa.id}/pedidos`}>Pedidos</NavLink>
            <NavLink to={`/e/${empresa.id}/financeiro`}>Financeiro</NavLink>
            <NavLink to={`/e/${empresa.id}/parceiros`}>Parceiros</NavLink>
            <NavLink to={`/e/${empresa.id}/equipe`}>Equipe</NavLink>
          </nav>
        )}

        <div className="conta">
          {empresa && (
            <>
              <label className="rotulo suave" htmlFor="seletor-empresa">
                Empresa
              </label>
              <select
                id="seletor-empresa"
                className="seletor-empresa"
                value={empresa.id}
                onChange={(evento) => {
                  const valor = evento.target.value;
                  navegar(valor === '__todas__' ? '/empresas' : `/e/${valor}`);
                }}
              >
                {me.empresas.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nome}
                  </option>
                ))}
                <option value="__todas__">Gerenciar empresas…</option>
              </select>
            </>
          )}
          <span className="conta-nome">{me.usuario.nome}</span>
          <button className="botao botao-secundario botao-pequeno" type="button" onClick={() => void sair()}>
            Sair
          </button>
        </div>
      </div>
      <div className="fluxo" aria-hidden="true" />
    </header>
  );
}

function AreaSessao() {
  const { me } = useSessao();
  return (
    <>
      <Cabecalho me={me} />
      <main>
        <Outlet context={{ me } satisfies ContextoSessao} />
      </main>
    </>
  );
}

/** Só renderiza a área da empresa se ela estiver entre as empresas do usuário. */
function AreaEmpresa() {
  const { me } = useSessao();
  const { empresaId } = useParams();
  const empresa = me.empresas.find((e) => e.id === empresaId);
  const idValido = empresa?.id;

  useEffect(() => {
    if (idValido) lembrarEmpresa(idValido);
  }, [idValido]);

  if (!empresa) return <Navigate to="/empresas" replace />;
  return (
    <>
      <Cabecalho me={me} empresa={empresa} />
      <main>
        <Outlet context={{ me, empresa } satisfies ContextoEmpresa} />
      </main>
    </>
  );
}

function Inicio() {
  const { me } = useSessao();
  const lembrada = ultimaEmpresa();
  const destino = me.empresas.find((e) => e.id === lembrada) ?? (me.empresas.length === 1 ? me.empresas[0] : undefined);
  return <Navigate to={destino ? `/e/${destino.id}` : '/empresas'} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/entrar" element={<Entrar />} />
      <Route path="/cadastro" element={<Cadastro />} />
      <Route path="/esqueci-senha" element={<EsqueciSenha />} />
      <Route path="/redefinir-senha" element={<RedefinirSenha />} />
      <Route path="/confirmar-email" element={<ConfirmarEmail />} />
      <Route path="/convite/:token" element={<ConvitePagina />} />
      <Route element={<Protegido />}>
        <Route index element={<Inicio />} />
        <Route element={<AreaSessao />}>
          <Route path="/empresas" element={<Empresas />} />
        </Route>
        <Route path="/e/:empresaId" element={<AreaEmpresa />}>
          <Route index element={<PainelPagina />} />
          <Route path="obras" element={<ObrasLista />} />
          <Route path="obras/nova" element={<ObraNova />} />
          <Route path="obras/:obraId" element={<ObraDetalhe />} />
          <Route path="obras/:obraId/editar" element={<ObraEditar />} />
          <Route path="obras/:obraId/orcamento" element={<OrcamentoPagina />} />
          <Route path="obras/:obraId/contrato" element={<ContratoPagina />} />
          <Route path="obras/:obraId/unidades" element={<UnidadesPagina />} />
          <Route path="unidades/:unidadeId" element={<UnidadePagina />} />
          <Route path="vendas/:vendaId" element={<VendaPagina />} />
          <Route path="parceiros" element={<ParceirosPagina />} />
          <Route path="equipe" element={<EquipePagina />} />
          <Route path="fornecedores" element={<ParceirosPagina />} />
          <Route path="financeiro" element={<FinanceiroPainel />} />
          <Route path="financeiro/documentos" element={<DocumentosLista />} />
          <Route path="financeiro/documentos/novo" element={<DocumentoNovo />} />
          <Route path="financeiro/documentos/:documentoId" element={<DocumentoPagina />} />
          <Route path="financeiro/contas" element={<ContasPagina />} />
          <Route path="compras" element={<ComprasLista />} />
          <Route path="compras/nova" element={<SolicitacaoNova />} />
          <Route path="compras/:solicitacaoId" element={<SolicitacaoPagina />} />
          <Route path="compras/:solicitacaoId/editar" element={<SolicitacaoEditar />} />
          <Route path="pedidos" element={<PedidosLista />} />
          <Route path="pedidos/:pedidoId" element={<PedidoPagina />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
