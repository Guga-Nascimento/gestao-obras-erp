import {
  aditivoAtualizarSchema,
  aditivoCriarSchema,
  aprovarComContratoSchema,
  contratoAprovarSchema,
  contratoAtualizarSchema,
  contratoCancelarSchema,
  contratoCriarSchema,
  contratoEncerrarSchema,
  decimilesimosParaQuantidade,
  deltaParaDecimilesimos,
  formatarCentavos,
  medicaoAtualizarSchema,
  medicaoCobrarSchema,
  medicaoCriarSchema,
  medicaoEstornarSchema,
  normalizarQuantidade,
  quantidadeParaDecimilesimos,
  quantidadeParaTexto,
  rascunhoCancelarSchema,
  situacaoDoDocumento,
  valorAcumulado,
  valorDoItemNaMedicao,
  type Aditivo,
  type AditivoCriar,
  type ContratoCriar,
  type ContratoDetalhe,
  type ContratoItem,
  type ContratoResumo,
  type ContratosDaObra,
  type DocumentoDaMedicao,
  type Medicao,
  type MedicaoCriar,
  type PapelMembro,
} from '@gestao-obras/contracts';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Transacao } from '../db/client';
import {
  aditivo,
  aditivoAlteracao,
  authUser,
  baixa,
  contrato,
  contratoEvento,
  contratoItem,
  documentoFinanceiro,
  medicao,
  medicaoItem,
  obra,
  parceiro,
} from '../db/schema';
import { ErroApp, obraNaoEncontrada } from '../erros';
import { comEmpresa, exigirAdmin } from '../seguranca';
import {
  carregarDocumento,
  documentoJaRegistrado,
  gravarDocumento,
  registrarEventoFinanceiro,
  travarChave,
  travarDocumento,
  type NovoDocumento,
} from './financeiro';

const uuid = z.uuid();

const contratoNaoEncontrado = () => new ErroApp(404, 'CONTRATO_NAO_ENCONTRADO', 'Contrato não encontrado.');
const aditivoNaoEncontrado = () => new ErroApp(404, 'ADITIVO_NAO_ENCONTRADO', 'Aditivo não encontrado.');
const medicaoNaoEncontrada = () => new ErroApp(404, 'MEDICAO_NAO_ENCONTRADA', 'Medição não encontrada.');
const conflitoVersao = (o: string) =>
  new ErroApp(409, 'VERSAO_DESATUALIZADA', `${o} foi alterado por outra pessoa. Recarregue e tente novamente.`);
const contratoMudou = () =>
  new ErroApp(409, 'CONTRATO_ALTERADO', 'O contrato mudou desde a sua leitura (aditivo ou medição aprovados). Recarregue para conferir os saldos.');
const contratoNaoAtivo = () => new ErroApp(409, 'CONTRATO_NAO_ATIVO', 'Esta operação exige um contrato ativo.');
const dadosInvalidos = (mensagem: string) => new ErroApp(400, 'DADOS_INVALIDOS', mensagem);

function idDaRota(params: unknown, campo: string, naoEncontrado: () => ErroApp): string {
  const id = uuid.safeParse((params as Record<string, unknown>)[campo]);
  if (!id.success) throw naoEncontrado();
  return id.data;
}

const nomeDoUsuario = (coluna: unknown) => sql<string | null>`(select u.name from auth_user u where u.id = ${coluna})`;
const qtd = (texto: string) => quantidadeParaDecimilesimos(normalizarQuantidade(texto));
const paraTexto = (valor: bigint) => decimilesimosParaQuantidade(valor);

async function registrarEvento(
  tx: Transacao,
  dados: { empresaId: string; contratoId: string; tipo: string; descricao: string; usuarioId: string },
): Promise<void> {
  await tx.insert(contratoEvento).values(dados);
}

/**
 * Trava a linha do contrato até o fim da transação. Editar, aprovar, cancelar, encerrar e tudo
 * o que mexe em aditivos e medições começa por aqui: duas operações sobre o mesmo contrato
 * nunca se intercalam, e os saldos são sempre conferidos sobre dados já confirmados.
 */
async function travarContrato(tx: Transacao, empresaId: string, contratoId: string) {
  const [linha] = await tx
    .select()
    .from(contrato)
    .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresaId)))
    .for('update');
  if (!linha) throw contratoNaoEncontrado();
  return linha;
}

const avancarContrato = (tx: Transacao, empresaId: string, contratoId: string, usuarioId: string) =>
  tx
    .update(contrato)
    .set({ versao: sql`${contrato.versao} + 1`, atualizadoPor: usuarioId, atualizadoEm: sql`now()` })
    .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresaId)));

// ---------------------------------------------------------------------------
// Cálculo do estado do contrato
// ---------------------------------------------------------------------------

interface ItemCalculado {
  id: string;
  ordem: number;
  descricao: string;
  unidade: string;
  aditivoId: string | null;
  aditivoNumero: number | null;
  /** Item da base, ou de aditivo já aprovado. */
  vigente: boolean;
  base: bigint;
  quantidadeVigente: bigint;
  quantidadeMedida: bigint;
  valorMedido: bigint;
  preco: bigint;
}

/**
 * Lê itens, aditivos e medições e calcula, por item, a quantidade vigente (base + aditivos
 * aprovados), a quantidade medida válida e o valor já medido. Tudo em inteiros escalados.
 */
async function calcular(tx: Transacao, empresaId: string, contratoId: string) {
  const doContrato = <T extends { empresaId: unknown; contratoId: unknown }>(tabela: T) =>
    and(eq(tabela.contratoId as never, contratoId), eq(tabela.empresaId as never, empresaId));

  const itensBanco = await tx.select().from(contratoItem).where(doContrato(contratoItem)).orderBy(asc(contratoItem.ordem), asc(contratoItem.id));
  const aditivos = await tx
    .select({
      adt: aditivo,
      criadoPorNome: nomeDoUsuario(aditivo.criadoPor),
      aprovadoPorNome: nomeDoUsuario(aditivo.aprovadoPor),
      canceladoPorNome: nomeDoUsuario(aditivo.canceladoPor),
    })
    .from(aditivo)
    .where(doContrato(aditivo))
    .orderBy(asc(aditivo.numero));
  const alteracoes = await tx.select().from(aditivoAlteracao).where(doContrato(aditivoAlteracao));
  const medicoes = await tx
    .select({
      med: medicao,
      criadoPorNome: nomeDoUsuario(medicao.criadoPor),
      aprovadoPorNome: nomeDoUsuario(medicao.aprovadoPor),
      estornadoPorNome: nomeDoUsuario(medicao.estornadoPor),
      canceladoPorNome: nomeDoUsuario(medicao.canceladoPor),
    })
    .from(medicao)
    .where(doContrato(medicao))
    .orderBy(asc(medicao.numero));
  const itensMedidos = await tx.select().from(medicaoItem).where(doContrato(medicaoItem));

  const aditivoPorId = new Map(aditivos.map((a) => [a.adt.id, a.adt]));
  const medicaoPorId = new Map(medicoes.map((m) => [m.med.id, m.med]));

  const itens: ItemCalculado[] = itensBanco.map((item) => {
    const origem = item.aditivoId ? aditivoPorId.get(item.aditivoId) : undefined;
    const vigente = !item.aditivoId || origem?.status === 'APROVADO';
    const base = qtd(item.quantidade);
    let quantidadeVigente = vigente ? base : 0n;
    for (const alt of alteracoes) {
      if (alt.contratoItemId === item.id && aditivoPorId.get(alt.aditivoId)?.status === 'APROVADO') {
        quantidadeVigente += deltaParaDecimilesimos(normalizarDelta(alt.deltaQuantidade));
      }
    }
    let quantidadeMedida = 0n;
    let valorMedido = 0n;
    for (const mi of itensMedidos) {
      if (mi.contratoItemId === item.id && medicaoPorId.get(mi.medicaoId)?.status === 'APROVADA') {
        quantidadeMedida += qtd(mi.quantidade);
        valorMedido += mi.valorCentavos ?? 0n;
      }
    }
    return {
      id: item.id,
      ordem: item.ordem,
      descricao: item.descricao,
      unidade: item.unidade,
      aditivoId: item.aditivoId,
      aditivoNumero: origem?.numero ?? null,
      vigente,
      base,
      quantidadeVigente,
      quantidadeMedida,
      valorMedido,
      preco: item.precoUnitarioCentavos,
    };
  });

  return { itens, porId: new Map(itens.map((i) => [i.id, i])), aditivos, alteracoes, medicoes, itensMedidos };
}

/** "5.0000" ou "-2.5000" (como o banco devolve) -> "5" ou "-2.5". */
function normalizarDelta(texto: string): string {
  const negativo = texto.startsWith('-');
  const absoluto = normalizarQuantidade(negativo ? texto.slice(1) : texto);
  return negativo ? `-${absoluto}` : absoluto;
}

async function carregarContrato(tx: Transacao, empresaId: string, contratoId: string, papel: PapelMembro): Promise<ContratoDetalhe> {
  const [linha] = await tx
    .select({
      ctr: contrato,
      obraNome: obra.nome,
      clienteNome: parceiro.nome,
      criadoPorNome: nomeDoUsuario(contrato.criadoPor),
      aprovadoPorNome: nomeDoUsuario(contrato.aprovadoPor),
      canceladoPorNome: nomeDoUsuario(contrato.canceladoPor),
      encerradoPorNome: nomeDoUsuario(contrato.encerradoPor),
    })
    .from(contrato)
    .innerJoin(obra, eq(obra.id, contrato.obraId))
    .innerJoin(parceiro, eq(parceiro.id, contrato.clienteId))
    .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresaId)));
  if (!linha) throw contratoNaoEncontrado();
  const { ctr } = linha;

  const estado = await calcular(tx, empresaId, contratoId);

  // Itens de aditivo cancelado não fazem parte do contrato: aparecem só no próprio aditivo.
  const cancelados = new Set(estado.aditivos.filter((a) => a.adt.status === 'CANCELADO').map((a) => a.adt.id));
  const itens: ContratoItem[] = estado.itens
    .filter((i) => !i.aditivoId || !cancelados.has(i.aditivoId))
    .map((i) => ({
    id: i.id,
    ordem: i.ordem,
    descricao: i.descricao,
    unidade: i.unidade,
    origem: i.aditivoId ? 'ADITIVO' : 'BASE',
    aditivoNumero: i.aditivoNumero,
    vigente: i.vigente,
    quantidadeBase: paraTexto(i.base),
    quantidadeVigente: paraTexto(i.quantidadeVigente),
    quantidadeMedida: paraTexto(i.quantidadeMedida),
    saldo: paraTexto(i.quantidadeVigente - i.quantidadeMedida),
    precoUnitarioCentavos: i.preco.toString(),
    valorVigenteCentavos: valorAcumulado(i.quantidadeVigente, i.preco).toString(),
    valorMedidoCentavos: i.valorMedido.toString(),
  }));

  const aditivos: Aditivo[] = estado.aditivos.map(({ adt, criadoPorNome, aprovadoPorNome, canceladoPorNome }) => {
    const alteracoes = estado.alteracoes.filter((a) => a.aditivoId === adt.id);
    const novos = estado.itens.filter((i) => i.aditivoId === adt.id);
    // Aprovado: o efeito é o gravado pelo banco na aprovação, calculado contra a quantidade
    // vigente daquele momento. Nunca é refeito a partir do saldo de hoje. Cancelado: zero.
    let deltaValor = adt.deltaValorCentavos ?? 0n;
    if (adt.status === 'RASCUNHO') {
      // Prévia: como se o aditivo fosse aprovado agora.
      deltaValor = novos.reduce((soma, i) => soma + valorAcumulado(i.base, i.preco), 0n);
      for (const alt of alteracoes) {
        const item = estado.porId.get(alt.contratoItemId);
        if (!item) continue;
        const delta = deltaParaDecimilesimos(normalizarDelta(alt.deltaQuantidade));
        deltaValor += valorAcumulado(item.quantidadeVigente + delta, item.preco) - valorAcumulado(item.quantidadeVigente, item.preco);
      }
    }
    return {
      id: adt.id,
      numero: adt.numero,
      status: adt.status,
      motivo: adt.motivo,
      versao: adt.versao,
      criadoPorNome: criadoPorNome ?? '',
      criadoEm: adt.criadoEm.toISOString(),
      aprovadoPorNome,
      aprovadoEm: adt.aprovadoEm?.toISOString() ?? null,
      canceladoPorNome,
      canceladoEm: adt.canceladoEm?.toISOString() ?? null,
      motivoCancelamento: adt.motivoCancelamento,
      alteracoes: estado.itens.flatMap((item) => {
        const alt = alteracoes.find((a) => a.contratoItemId === item.id);
        return alt
          ? [{ contratoItemId: item.id, descricao: item.descricao, unidade: item.unidade, deltaQuantidade: normalizarDelta(alt.deltaQuantidade) }]
          : [];
      }),
      novosItens: novos.map((i) => ({
        id: i.id,
        descricao: i.descricao,
        unidade: i.unidade,
        quantidade: paraTexto(i.base),
        precoUnitarioCentavos: i.preco.toString(),
      })),
      deltaValorCentavos: deltaValor.toString(),
    };
  });

  // Documentos a receber gerados das medições, com o total recebido (baixas válidas).
  const documentos = (
    await tx.execute(sql`
      select d.id, d.numero, d.medicao_id, d.valor_principal_centavos::text as principal, d.cancelado_em is not null as cancelado,
             coalesce((select sum(b.valor_centavos) from baixa b where b.documento_id = d.id and b.estornado_em is null), 0)::text as baixado
      from documento_financeiro d join medicao m on m.id = d.medicao_id
      where d.empresa_id = ${empresaId} and m.contrato_id = ${contratoId}`)
  ).rows as { id: string; numero: number; medicao_id: string; principal: string; cancelado: boolean; baixado: string }[];
  const ativos = documentos.filter((d) => !d.cancelado);

  const medicoes: Medicao[] = estado.medicoes.map(({ med, criadoPorNome, aprovadoPorNome, estornadoPorNome, canceladoPorNome }) => {
    const itensDaMedicao = estado.itensMedidos.filter((mi) => mi.medicaoId === med.id);
    const linhas = estado.itens.flatMap((item) => {
      const mi = itensDaMedicao.find((x) => x.contratoItemId === item.id);
      if (!mi) return [];
      const quantidade = qtd(mi.quantidade);
      // Rascunho: prévia do valor pelo método acumulado, como se fosse aprovada agora.
      // Cancelada: não vale nada.
      const valor =
        med.status === 'CANCELADA'
          ? 0n
          : (mi.valorCentavos ?? valorDoItemNaMedicao({ quantidade: item.quantidadeMedida, valor: item.valorMedido }, quantidade, item.preco));
      return [{ contratoItemId: item.id, descricao: item.descricao, unidade: item.unidade, quantidade: paraTexto(quantidade), valorCentavos: valor.toString() }];
    });
    const doc = ativos.find((d) => d.medicao_id === med.id);
    const documento: DocumentoDaMedicao | null = doc
      ? {
          id: doc.id,
          numero: doc.numero,
          status: situacaoDoDocumento(false, BigInt(doc.principal), BigInt(doc.baixado)),
          valorPrincipalCentavos: doc.principal,
          baixadoCentavos: doc.baixado,
          saldoCentavos: (BigInt(doc.principal) - BigInt(doc.baixado)).toString(),
        }
      : null;
    return {
      id: med.id,
      numero: med.numero,
      status: med.status,
      periodoInicio: med.periodoInicio,
      periodoFim: med.periodoFim,
      observacoes: med.observacoes,
      versao: med.versao,
      valorCentavos: (med.valorCentavos ?? linhas.reduce((soma, l) => soma + BigInt(l.valorCentavos), 0n)).toString(),
      criadoPorNome: criadoPorNome ?? '',
      criadoEm: med.criadoEm.toISOString(),
      aprovadoPorNome,
      aprovadoEm: med.aprovadoEm?.toISOString() ?? null,
      estornadoPorNome,
      estornadoEm: med.estornadoEm?.toISOString() ?? null,
      motivoEstorno: med.motivoEstorno,
      canceladoPorNome,
      canceladoEm: med.canceladoEm?.toISOString() ?? null,
      motivoCancelamento: med.motivoCancelamento,
      itens: linhas,
      documento,
    };
  });

  const eventos = await tx
    .select({ id: contratoEvento.id, tipo: contratoEvento.tipo, descricao: contratoEvento.descricao, usuarioNome: authUser.name, criadoEm: contratoEvento.criadoEm })
    .from(contratoEvento)
    .innerJoin(authUser, eq(authUser.id, contratoEvento.usuarioId))
    .where(and(eq(contratoEvento.contratoId, contratoId), eq(contratoEvento.empresaId, empresaId)))
    .orderBy(asc(contratoEvento.criadoEm), asc(contratoEvento.id));

  const vigentes = estado.itens.filter((i) => i.vigente);
  const medido = estado.itens.reduce((soma, i) => soma + i.valorMedido, 0n);
  const documentado = ativos.reduce((soma, d) => soma + BigInt(d.principal), 0n);
  const recebido = ativos.reduce((soma, d) => soma + BigInt(d.baixado), 0n);
  const temMedicaoAprovada = medicoes.some((m) => m.status === 'APROVADA');
  const temRascunho = medicoes.some((m) => m.status === 'RASCUNHO') || aditivos.some((a) => a.status === 'RASCUNHO');
  const executadoPorInteiro = vigentes.length > 0 && estado.itens.every((i) => i.quantidadeVigente === i.quantidadeMedida);

  return {
    id: ctr.id,
    numero: ctr.numero,
    status: ctr.status,
    obraId: ctr.obraId,
    obraNome: linha.obraNome,
    clienteId: ctr.clienteId,
    clienteNome: linha.clienteNome,
    objeto: ctr.objeto,
    valorVigenteCentavos: estado.itens.reduce((soma, i) => soma + valorAcumulado(i.quantidadeVigente, i.preco), 0n).toString(),
    valorMedidoCentavos: medido.toString(),
    criadoEm: ctr.criadoEm.toISOString(),
    papel,
    versao: ctr.versao,
    dataAssinatura: ctr.dataAssinatura,
    dataInicio: ctr.dataInicio,
    dataTermino: ctr.dataTermino,
    criadoPorNome: linha.criadoPorNome ?? '',
    aprovadoPorNome: linha.aprovadoPorNome,
    aprovadoEm: ctr.aprovadoEm?.toISOString() ?? null,
    canceladoPorNome: linha.canceladoPorNome,
    canceladoEm: ctr.canceladoEm?.toISOString() ?? null,
    motivoCancelamento: ctr.motivoCancelamento,
    encerradoPorNome: linha.encerradoPorNome,
    encerradoEm: ctr.encerradoEm?.toISOString() ?? null,
    valorBaseCentavos: estado.itens.filter((i) => !i.aditivoId).reduce((soma, i) => soma + valorAcumulado(i.base, i.preco), 0n).toString(),
    itens,
    aditivos,
    medicoes,
    financeiro: {
      medidoCentavos: medido.toString(),
      documentadoCentavos: documentado.toString(),
      recebidoCentavos: recebido.toString(),
      saldoAReceberCentavos: (documentado - recebido).toString(),
      aDocumentarCentavos: medicoes
        .filter((m) => m.status === 'APROVADA' && !m.documento)
        .reduce((soma, m) => soma + BigInt(m.valorCentavos), 0n)
        .toString(),
    },
    podeCancelar: (ctr.status === 'RASCUNHO' || ctr.status === 'ATIVO') && !temMedicaoAprovada && ativos.length === 0,
    podeEncerrar: ctr.status === 'ATIVO' && !temRascunho && executadoPorInteiro,
    eventos: eventos.map((e) => ({ ...e, criadoEm: e.criadoEm.toISOString() })),
  };
}

// ---------------------------------------------------------------------------
// Gravação de conteúdo dos rascunhos
// ---------------------------------------------------------------------------

async function gravarItensDaBase(tx: Transacao, empresaId: string, contratoId: string, itens: ContratoCriar['itens']): Promise<void> {
  await tx.delete(contratoItem).where(and(eq(contratoItem.contratoId, contratoId), eq(contratoItem.empresaId, empresaId), isNull(contratoItem.aditivoId)));
  if (itens.length === 0) return;
  await tx.insert(contratoItem).values(
    itens.map((item, indice) => ({
      empresaId,
      contratoId,
      ordem: indice + 1,
      descricao: item.descricao,
      unidade: item.unidade,
      quantidade: item.quantidade,
      precoUnitarioCentavos: BigInt(item.precoUnitarioCentavos),
    })),
  );
}

type ConteudoAditivo = Pick<AditivoCriar, 'alteracoes' | 'novosItens'>;

/**
 * Confere as alterações contra o estado atual do contrato: só item já vigente pode ser
 * alterado, e nenhuma redução pode levar a quantidade abaixo do que já foi medido.
 */
function conferirAlteracoes(estado: Awaited<ReturnType<typeof calcular>>, alteracoes: ConteudoAditivo['alteracoes']): void {
  const ids = alteracoes.map((a) => a.contratoItemId);
  if (new Set(ids).size !== ids.length) throw dadosInvalidos('O mesmo item aparece mais de uma vez no aditivo.');
  for (const alt of alteracoes) {
    const item = estado.porId.get(alt.contratoItemId);
    if (!item || !item.vigente) throw dadosInvalidos('Há alteração em item que não pertence à base vigente deste contrato.');
    const depois = item.quantidadeVigente + deltaParaDecimilesimos(alt.deltaQuantidade);
    if (depois < item.quantidadeMedida) {
      throw new ErroApp(
        409,
        'REDUCAO_ABAIXO_DO_MEDIDO',
        `A redução de "${item.descricao}" deixaria ${quantidadeParaTexto(paraTexto(depois < 0n ? 0n : depois))} ${item.unidade} contratados, abaixo dos ${quantidadeParaTexto(paraTexto(item.quantidadeMedida))} ${item.unidade} já medidos.`,
      );
    }
  }
}

async function gravarConteudoDoAditivo(tx: Transacao, empresaId: string, contratoId: string, aditivoId: string, conteudo: ConteudoAditivo): Promise<void> {
  const estado = await calcular(tx, empresaId, contratoId);
  conferirAlteracoes(estado, conteudo.alteracoes);

  await tx.delete(aditivoAlteracao).where(and(eq(aditivoAlteracao.aditivoId, aditivoId), eq(aditivoAlteracao.empresaId, empresaId)));
  await tx.delete(contratoItem).where(and(eq(contratoItem.aditivoId, aditivoId), eq(contratoItem.empresaId, empresaId)));

  if (conteudo.alteracoes.length > 0) {
    await tx.insert(aditivoAlteracao).values(
      conteudo.alteracoes.map((alt) => ({ empresaId, contratoId, aditivoId, contratoItemId: alt.contratoItemId, deltaQuantidade: alt.deltaQuantidade })),
    );
  }
  if (conteudo.novosItens.length > 0) {
    const ultimaOrdem = Math.max(0, ...estado.itens.filter((i) => i.aditivoId !== aditivoId).map((i) => i.ordem));
    await tx.insert(contratoItem).values(
      conteudo.novosItens.map((item, indice) => ({
        empresaId,
        contratoId,
        aditivoId,
        ordem: ultimaOrdem + indice + 1,
        descricao: item.descricao,
        unidade: item.unidade,
        quantidade: item.quantidade,
        precoUnitarioCentavos: BigInt(item.precoUnitarioCentavos),
      })),
    );
  }
}

type ItensDeMedicao = MedicaoCriar['itens'];

/** Confere os itens de uma medição contra o saldo a executar de cada item vigente. */
function conferirItensDaMedicao(estado: Awaited<ReturnType<typeof calcular>>, itens: { contratoItemId: string; quantidade: bigint }[]): void {
  const ids = itens.map((i) => i.contratoItemId);
  if (new Set(ids).size !== ids.length) throw dadosInvalidos('O mesmo item aparece mais de uma vez na medição.');
  for (const medido of itens) {
    const item = estado.porId.get(medido.contratoItemId);
    if (!item || !item.vigente) throw dadosInvalidos('Há item que não pertence à base vigente deste contrato.');
    const saldo = item.quantidadeVigente - item.quantidadeMedida;
    if (medido.quantidade > saldo) {
      throw new ErroApp(
        409,
        'QUANTIDADE_ACIMA_DO_SALDO',
        `A quantidade medida de "${item.descricao}" passa do saldo a executar (${quantidadeParaTexto(paraTexto(saldo < 0n ? 0n : saldo))} ${item.unidade}).`,
      );
    }
  }
}

async function gravarItensDaMedicao(tx: Transacao, empresaId: string, contratoId: string, medicaoId: string, itens: ItensDeMedicao): Promise<void> {
  const estado = await calcular(tx, empresaId, contratoId);
  conferirItensDaMedicao(
    estado,
    itens.map((i) => ({ contratoItemId: i.contratoItemId, quantidade: quantidadeParaDecimilesimos(i.quantidade) })),
  );
  await tx.delete(medicaoItem).where(and(eq(medicaoItem.medicaoId, medicaoId), eq(medicaoItem.empresaId, empresaId)));
  if (itens.length === 0) return;
  await tx.insert(medicaoItem).values(itens.map((i) => ({ empresaId, contratoId, medicaoId, contratoItemId: i.contratoItemId, quantidade: i.quantidade })));
}

async function buscarAditivo(tx: Transacao, empresaId: string, aditivoId: string) {
  const [linha] = await tx.select().from(aditivo).where(and(eq(aditivo.id, aditivoId), eq(aditivo.empresaId, empresaId)));
  if (!linha) throw aditivoNaoEncontrado();
  return linha;
}

async function buscarMedicao(tx: Transacao, empresaId: string, medicaoId: string) {
  const [linha] = await tx.select().from(medicao).where(and(eq(medicao.id, medicaoId), eq(medicao.empresaId, empresaId)));
  if (!linha) throw medicaoNaoEncontrada();
  return linha;
}

export async function rotasContratos(app: FastifyInstance): Promise<void> {
  // -------------------------------------------------------------------------
  // Contratos
  // -------------------------------------------------------------------------

  /** Contratos da obra, do mais novo para o mais antigo (inclui cancelados e encerrados). */
  app.get('/api/empresas/:empresaId/obras/:obraId/contratos', (request) =>
    comEmpresa(request, async ({ tx, empresa, papel }): Promise<ContratosDaObra> => {
      const obraId = idDaRota(request.params, 'obraId', obraNaoEncontrada);
      const [daObra] = await tx.select({ id: obra.id, nome: obra.nome, tipo: obra.tipo }).from(obra).where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id)));
      if (!daObra) throw obraNaoEncontrada();

      const linhas = await tx
        .select({ id: contrato.id })
        .from(contrato)
        .where(and(eq(contrato.obraId, obraId), eq(contrato.empresaId, empresa.id)))
        .orderBy(desc(contrato.criadoEm));
      const contratos: ContratoResumo[] = [];
      for (const { id } of linhas) {
        const d = await carregarContrato(tx, empresa.id, id, papel);
        contratos.push({
          id: d.id,
          numero: d.numero,
          status: d.status,
          obraId: d.obraId,
          obraNome: d.obraNome,
          clienteId: d.clienteId,
          clienteNome: d.clienteNome,
          objeto: d.objeto,
          valorVigenteCentavos: d.valorVigenteCentavos,
          valorMedidoCentavos: d.valorMedidoCentavos,
          criadoEm: d.criadoEm,
        });
      }
      return { papel, obra: daObra, contratos };
    }),
  );

  /**
   * Cria o contrato em rascunho. Só para obra executada para cliente e parceiro com papel de
   * cliente. Os preços são os de venda informados aqui: nada é copiado do orçamento de custos.
   */
  app.post('/api/empresas/:empresaId/obras/:obraId/contratos', async (request, reply) => {
    const criado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const obraId = idDaRota(request.params, 'obraId', obraNaoEncontrada);
      const dados = contratoCriarSchema.parse(request.body);

      // A trava na obra enfileira criações simultâneas de contrato para a mesma obra.
      const [daObra] = await tx.select({ tipo: obra.tipo }).from(obra).where(and(eq(obra.id, obraId), eq(obra.empresaId, empresa.id))).for('update');
      if (!daObra) throw obraNaoEncontrada();
      if (daObra.tipo !== 'EXECUCAO_CLIENTE') {
        throw new ErroApp(409, 'OBRA_NAO_E_DE_CLIENTE', 'Contratos de execução só existem em obras executadas para clientes.');
      }
      const [cliente] = await tx
        .select({ ativo: parceiro.ativo, ehCliente: parceiro.ehCliente })
        .from(parceiro)
        .where(and(eq(parceiro.id, dados.clienteId), eq(parceiro.empresaId, empresa.id)));
      if (!cliente) throw new ErroApp(404, 'PARCEIRO_NAO_ENCONTRADO', 'Cliente não encontrado.');
      if (!cliente.ehCliente) throw dadosInvalidos('O parceiro escolhido não tem o papel de cliente.');
      if (!cliente.ativo) throw new ErroApp(409, 'PARCEIRO_INATIVO', 'Este cliente está inativo.');

      const [aberto] = await tx
        .select({ id: contrato.id })
        .from(contrato)
        .where(and(eq(contrato.obraId, obraId), eq(contrato.empresaId, empresa.id), sql`${contrato.status} in ('RASCUNHO', 'ATIVO')`));
      if (aberto) {
        throw new ErroApp(409, 'CONTRATO_ABERTO_EXISTENTE', 'Esta obra já tem um contrato em rascunho ou ativo. Encerre ou cancele o atual antes de criar outro.');
      }

      const [novo] = await tx
        .insert(contrato)
        .values({
          empresaId: empresa.id,
          obraId,
          clienteId: dados.clienteId,
          numero: dados.numero,
          objeto: dados.objeto,
          dataAssinatura: dados.dataAssinatura,
          dataInicio: dados.dataInicio,
          dataTermino: dados.dataTermino,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: contrato.id });
      if (!novo) throw new Error('inclusão de contrato não retornou linha');
      await gravarItensDaBase(tx, empresa.id, novo.id, dados.itens);
      await registrarEvento(tx, { empresaId: empresa.id, contratoId: novo.id, tipo: 'CONTRATO_CRIADO', descricao: `Contrato ${dados.numero} criado em rascunho.`, usuarioId: usuario.id });
      return carregarContrato(tx, empresa.id, novo.id, papel);
    });
    reply.status(201);
    return criado;
  });

  app.get('/api/empresas/:empresaId/contratos/:contratoId', (request) =>
    comEmpresa(request, ({ tx, empresa, papel }) => carregarContrato(tx, empresa.id, idDaRota(request.params, 'contratoId', contratoNaoEncontrado), papel)),
  );

  /** Edita o rascunho: dados e itens da base. Depois da aprovação, só por aditivo. */
  app.put('/api/empresas/:empresaId/contratos/:contratoId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contratoId = idDaRota(request.params, 'contratoId', contratoNaoEncontrado);
      const dados = contratoAtualizarSchema.parse(request.body);

      const ctr = await travarContrato(tx, empresa.id, contratoId);
      if (ctr.status !== 'RASCUNHO') {
        throw new ErroApp(409, 'CONTRATO_NAO_EDITAVEL', 'A base aprovada não pode ser editada. Use um aditivo para alterar o contrato.');
      }
      if (ctr.versao !== dados.versao) throw conflitoVersao('O contrato');

      const [cliente] = await tx
        .select({ ativo: parceiro.ativo, ehCliente: parceiro.ehCliente })
        .from(parceiro)
        .where(and(eq(parceiro.id, dados.clienteId), eq(parceiro.empresaId, empresa.id)));
      if (!cliente) throw new ErroApp(404, 'PARCEIRO_NAO_ENCONTRADO', 'Cliente não encontrado.');
      if (!cliente.ehCliente) throw dadosInvalidos('O parceiro escolhido não tem o papel de cliente.');

      await tx
        .update(contrato)
        .set({
          clienteId: dados.clienteId,
          numero: dados.numero,
          objeto: dados.objeto,
          dataAssinatura: dados.dataAssinatura,
          dataInicio: dados.dataInicio,
          dataTermino: dados.dataTermino,
          versao: sql`${contrato.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresa.id)));
      await gravarItensDaBase(tx, empresa.id, contratoId, dados.itens);
      return carregarContrato(tx, empresa.id, contratoId, papel);
    }),
  );

  /** Aprova o contrato: registra responsável e data e congela a base. */
  app.post('/api/empresas/:empresaId/contratos/:contratoId/aprovar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contratoId = idDaRota(request.params, 'contratoId', contratoNaoEncontrado);
      const { versao } = contratoAprovarSchema.parse(request.body);

      const ctr = await travarContrato(tx, empresa.id, contratoId);
      if (ctr.status !== 'RASCUNHO') throw new ErroApp(409, 'CONTRATO_NAO_EDITAVEL', 'Este contrato já foi aprovado ou encerrado.');
      if (ctr.versao !== versao) throw conflitoVersao('O contrato');

      const estado = await calcular(tx, empresa.id, contratoId);
      if (estado.itens.length === 0) throw new ErroApp(409, 'CONTRATO_SEM_ITENS', 'Inclua pelo menos um item antes de aprovar o contrato.');

      await tx
        .update(contrato)
        .set({ status: 'ATIVO', aprovadoPor: usuario.id, aprovadoEm: sql`now()`, versao: sql`${contrato.versao} + 1`, atualizadoPor: usuario.id, atualizadoEm: sql`now()` })
        .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresa.id)));
      const valor = estado.itens.reduce((soma, i) => soma + valorAcumulado(i.base, i.preco), 0n);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId,
        tipo: 'CONTRATO_APROVADO',
        descricao: `Contrato aprovado com ${estado.itens.length} ${estado.itens.length === 1 ? 'item' : 'itens'}, valor de ${formatarCentavos(valor)}.`,
        usuarioId: usuario.id,
      });
      return carregarContrato(tx, empresa.id, contratoId, papel);
    }),
  );

  /** Cancela o contrato. Só sem medição aprovada válida e sem documento financeiro ativo. */
  app.post('/api/empresas/:empresaId/contratos/:contratoId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contratoId = idDaRota(request.params, 'contratoId', contratoNaoEncontrado);
      const dados = contratoCancelarSchema.parse(request.body);

      const ctr = await travarContrato(tx, empresa.id, contratoId);
      if (ctr.status !== 'RASCUNHO' && ctr.status !== 'ATIVO') throw new ErroApp(409, 'CONTRATO_ENCERRADO', 'Este contrato já está encerrado ou cancelado.');
      if (ctr.versao !== dados.versao) throw conflitoVersao('O contrato');

      const atual = await carregarContrato(tx, empresa.id, contratoId, papel);
      if (atual.medicoes.some((m) => m.status === 'APROVADA')) {
        throw new ErroApp(409, 'CONTRATO_COM_MEDICAO', 'O contrato tem medição aprovada e não pode ser cancelado. Estorne as medições antes, se for o caso.');
      }
      if (atual.medicoes.some((m) => m.documento)) {
        throw new ErroApp(409, 'CONTRATO_COM_DOCUMENTO', 'O contrato tem documento financeiro ativo e não pode ser cancelado.');
      }

      await tx
        .update(contrato)
        .set({
          status: 'CANCELADO',
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${contrato.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresa.id)));
      await registrarEvento(tx, { empresaId: empresa.id, contratoId, tipo: 'CONTRATO_CANCELADO', descricao: `Contrato cancelado. Motivo: ${dados.motivo}`, usuarioId: usuario.id });
      return carregarContrato(tx, empresa.id, contratoId, papel);
    }),
  );

  /**
   * Encerra o contrato. Exige que todas as quantidades vigentes tenham sido medidas e que não
   * haja medição nem aditivo em rascunho. Cobranças abertas seguem no financeiro.
   */
  app.post('/api/empresas/:empresaId/contratos/:contratoId/encerrar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contratoId = idDaRota(request.params, 'contratoId', contratoNaoEncontrado);
      const { versao } = contratoEncerrarSchema.parse(request.body);

      const ctr = await travarContrato(tx, empresa.id, contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();
      if (ctr.versao !== versao) throw conflitoVersao('O contrato');

      const atual = await carregarContrato(tx, empresa.id, contratoId, papel);
      if (atual.medicoes.some((m) => m.status === 'RASCUNHO') || atual.aditivos.some((a) => a.status === 'RASCUNHO')) {
        throw new ErroApp(409, 'CONTRATO_COM_RASCUNHO', 'Há medição ou aditivo em rascunho. Aprove ou ajuste antes de encerrar o contrato.');
      }
      const pendentes = atual.itens.filter((i) => i.vigente && i.saldo !== '0');
      if (pendentes.length > 0) {
        throw new ErroApp(
          409,
          'EXECUCAO_INCOMPLETA',
          `O encerramento exige a execução integral. Ainda há saldo em: ${pendentes.map((i) => `${i.descricao} (${quantidadeParaTexto(i.saldo)} ${i.unidade})`).join('; ')}.`,
        );
      }

      await tx
        .update(contrato)
        .set({ status: 'ENCERRADO', encerradoPor: usuario.id, encerradoEm: sql`now()`, versao: sql`${contrato.versao} + 1`, atualizadoPor: usuario.id, atualizadoEm: sql`now()` })
        .where(and(eq(contrato.id, contratoId), eq(contrato.empresaId, empresa.id)));
      await registrarEvento(tx, { empresaId: empresa.id, contratoId, tipo: 'CONTRATO_ENCERRADO', descricao: 'Contrato encerrado com execução integral.', usuarioId: usuario.id });
      return carregarContrato(tx, empresa.id, contratoId, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Aditivos
  // -------------------------------------------------------------------------

  app.post('/api/empresas/:empresaId/contratos/:contratoId/aditivos', async (request, reply) => {
    const criado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contratoId = idDaRota(request.params, 'contratoId', contratoNaoEncontrado);
      const dados = aditivoCriarSchema.parse(request.body);

      const ctr = await travarContrato(tx, empresa.id, contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();

      const existentes = await tx.select({ numero: aditivo.numero, status: aditivo.status }).from(aditivo).where(and(eq(aditivo.contratoId, contratoId), eq(aditivo.empresaId, empresa.id)));
      if (existentes.some((a) => a.status === 'RASCUNHO')) {
        throw new ErroApp(409, 'ADITIVO_RASCUNHO_EXISTENTE', 'Já existe um aditivo em rascunho para este contrato.');
      }
      const [novo] = await tx
        .insert(aditivo)
        .values({
          empresaId: empresa.id,
          contratoId,
          numero: Math.max(0, ...existentes.map((a) => a.numero)) + 1,
          motivo: dados.motivo,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: aditivo.id, numero: aditivo.numero });
      if (!novo) throw new Error('inclusão de aditivo não retornou linha');
      await gravarConteudoDoAditivo(tx, empresa.id, contratoId, novo.id, dados);
      await registrarEvento(tx, { empresaId: empresa.id, contratoId, tipo: 'ADITIVO_CRIADO', descricao: `Aditivo nº ${novo.numero} criado em rascunho.`, usuarioId: usuario.id });
      return carregarContrato(tx, empresa.id, contratoId, papel);
    });
    reply.status(201);
    return criado;
  });

  app.put('/api/empresas/:empresaId/aditivos/:aditivoId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const aditivoId = idDaRota(request.params, 'aditivoId', aditivoNaoEncontrado);
      const dados = aditivoAtualizarSchema.parse(request.body);

      const alvo = await buscarAditivo(tx, empresa.id, aditivoId);
      const ctr = await travarContrato(tx, empresa.id, alvo.contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();
      const atual = await buscarAditivo(tx, empresa.id, aditivoId);
      if (atual.status !== 'RASCUNHO') throw new ErroApp(409, 'ADITIVO_NAO_EDITAVEL', 'Aditivo aprovado ou cancelado é imutável. Corrija com outro aditivo.');
      if (atual.versao !== dados.versao) throw conflitoVersao('O aditivo');

      await tx
        .update(aditivo)
        .set({ motivo: dados.motivo, versao: sql`${aditivo.versao} + 1`, atualizadoPor: usuario.id, atualizadoEm: sql`now()` })
        .where(and(eq(aditivo.id, aditivoId), eq(aditivo.empresaId, empresa.id)));
      await gravarConteudoDoAditivo(tx, empresa.id, alvo.contratoId, aditivoId, dados);
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  /**
   * Aprova o aditivo. Com o contrato travado, confere de novo a versão do contrato e as
   * reduções contra o que já foi medido. Depois de aprovado, o aditivo não muda.
   */
  app.post('/api/empresas/:empresaId/aditivos/:aditivoId/aprovar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const aditivoId = idDaRota(request.params, 'aditivoId', aditivoNaoEncontrado);
      const dados = aprovarComContratoSchema.parse(request.body);

      const alvo = await buscarAditivo(tx, empresa.id, aditivoId);
      const ctr = await travarContrato(tx, empresa.id, alvo.contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();
      const atual = await buscarAditivo(tx, empresa.id, aditivoId);
      if (atual.status !== 'RASCUNHO') throw new ErroApp(409, 'ADITIVO_NAO_EDITAVEL', 'Este aditivo já foi aprovado ou cancelado.');
      if (atual.versao !== dados.versao) throw conflitoVersao('O aditivo');
      if (ctr.versao !== dados.versaoContrato) throw contratoMudou();

      const estado = await calcular(tx, empresa.id, alvo.contratoId);
      const alteracoes = estado.alteracoes.filter((a) => a.aditivoId === aditivoId);
      const novos = estado.itens.filter((i) => i.aditivoId === aditivoId);
      if (alteracoes.length === 0 && novos.length === 0) {
        throw new ErroApp(409, 'ADITIVO_VAZIO', 'Inclua pelo menos uma alteração ou um item novo antes de aprovar o aditivo.');
      }
      conferirAlteracoes(
        estado,
        alteracoes.map((a) => ({ contratoItemId: a.contratoItemId, deltaQuantidade: normalizarDelta(a.deltaQuantidade) })),
      );

      await tx
        .update(aditivo)
        .set({ status: 'APROVADO', aprovadoPor: usuario.id, aprovadoEm: sql`now()`, versao: sql`${aditivo.versao} + 1`, atualizadoPor: usuario.id, atualizadoEm: sql`now()` })
        .where(and(eq(aditivo.id, aditivoId), eq(aditivo.empresaId, empresa.id)));
      await avancarContrato(tx, empresa.id, alvo.contratoId, usuario.id);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId: alvo.contratoId,
        tipo: 'ADITIVO_APROVADO',
        descricao: `Aditivo nº ${atual.numero} aprovado: ${alteracoes.length} ${alteracoes.length === 1 ? 'alteração' : 'alterações'} de quantidade e ${novos.length} ${novos.length === 1 ? 'item novo' : 'itens novos'}. Motivo: ${atual.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  /**
   * Cancela um aditivo em rascunho. O registro e o seu conteúdo ficam no histórico, imutáveis.
   * Como o rascunho nunca entrou nos cálculos, nada vigente muda: a versão do contrato não
   * avança e aprovações em andamento não são invalidadas.
   */
  app.post('/api/empresas/:empresaId/aditivos/:aditivoId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const aditivoId = idDaRota(request.params, 'aditivoId', aditivoNaoEncontrado);
      const dados = rascunhoCancelarSchema.parse(request.body);

      const alvo = await buscarAditivo(tx, empresa.id, aditivoId);
      await travarContrato(tx, empresa.id, alvo.contratoId);
      const atual = await buscarAditivo(tx, empresa.id, aditivoId);
      if (atual.status !== 'RASCUNHO') {
        throw new ErroApp(409, 'ADITIVO_NAO_RASCUNHO', 'Só aditivo em rascunho pode ser cancelado. Aditivo aprovado se corrige com outro aditivo.');
      }
      if (atual.versao !== dados.versao) throw conflitoVersao('O aditivo');

      const cancelados = await tx
        .update(aditivo)
        .set({
          status: 'CANCELADO',
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${aditivo.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(aditivo.id, aditivoId), eq(aditivo.empresaId, empresa.id), eq(aditivo.status, 'RASCUNHO'), eq(aditivo.versao, dados.versao)))
        .returning({ id: aditivo.id });
      if (cancelados.length !== 1) throw conflitoVersao('O aditivo');
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId: alvo.contratoId,
        tipo: 'ADITIVO_CANCELADO',
        descricao: `Aditivo nº ${atual.numero} cancelado ainda em rascunho. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  // -------------------------------------------------------------------------
  // Medições
  // -------------------------------------------------------------------------

  app.post('/api/empresas/:empresaId/contratos/:contratoId/medicoes', async (request, reply) => {
    const criada = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const contratoId = idDaRota(request.params, 'contratoId', contratoNaoEncontrado);
      const dados = medicaoCriarSchema.parse(request.body);

      const ctr = await travarContrato(tx, empresa.id, contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();

      const [ultima] = await tx
        .select({ numero: sql<number>`coalesce(max(${medicao.numero}), 0)::int` })
        .from(medicao)
        .where(and(eq(medicao.contratoId, contratoId), eq(medicao.empresaId, empresa.id)));
      const [nova] = await tx
        .insert(medicao)
        .values({
          empresaId: empresa.id,
          contratoId,
          obraId: ctr.obraId,
          clienteId: ctr.clienteId,
          numero: (ultima?.numero ?? 0) + 1,
          periodoInicio: dados.periodoInicio,
          periodoFim: dados.periodoFim,
          observacoes: dados.observacoes,
          criadoPor: usuario.id,
          atualizadoPor: usuario.id,
        })
        .returning({ id: medicao.id, numero: medicao.numero });
      if (!nova) throw new Error('inclusão de medição não retornou linha');
      await gravarItensDaMedicao(tx, empresa.id, contratoId, nova.id, dados.itens);
      await registrarEvento(tx, { empresaId: empresa.id, contratoId, tipo: 'MEDICAO_CRIADA', descricao: `Medição nº ${nova.numero} criada em rascunho.`, usuarioId: usuario.id });
      return carregarContrato(tx, empresa.id, contratoId, papel);
    });
    reply.status(201);
    return criada;
  });

  app.put('/api/empresas/:empresaId/medicoes/:medicaoId', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const medicaoId = idDaRota(request.params, 'medicaoId', medicaoNaoEncontrada);
      const dados = medicaoAtualizarSchema.parse(request.body);

      const alvo = await buscarMedicao(tx, empresa.id, medicaoId);
      const ctr = await travarContrato(tx, empresa.id, alvo.contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();
      const atual = await buscarMedicao(tx, empresa.id, medicaoId);
      if (atual.status !== 'RASCUNHO') throw new ErroApp(409, 'MEDICAO_NAO_EDITAVEL', 'Só medição em rascunho pode ser editada. Medição aprovada se corrige por estorno e nova medição.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A medição');

      await tx
        .update(medicao)
        .set({
          periodoInicio: dados.periodoInicio,
          periodoFim: dados.periodoFim,
          observacoes: dados.observacoes,
          versao: sql`${medicao.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(medicao.id, medicaoId), eq(medicao.empresaId, empresa.id)));
      await gravarItensDaMedicao(tx, empresa.id, alvo.contratoId, medicaoId, dados.itens);
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  /**
   * Aprova a medição. Com o contrato travado: confere a versão do contrato lida (qualquer
   * aditivo ou medição aprovados depois da leitura exigem recarregar), confere de novo o saldo
   * de cada item e grava os valores pelo método acumulado.
   */
  app.post('/api/empresas/:empresaId/medicoes/:medicaoId/aprovar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const medicaoId = idDaRota(request.params, 'medicaoId', medicaoNaoEncontrada);
      const dados = aprovarComContratoSchema.parse(request.body);

      const alvo = await buscarMedicao(tx, empresa.id, medicaoId);
      const ctr = await travarContrato(tx, empresa.id, alvo.contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();
      // Relida depois da trava: reflete uma aprovação concorrente já confirmada.
      const atual = await buscarMedicao(tx, empresa.id, medicaoId);
      if (atual.status !== 'RASCUNHO') throw new ErroApp(409, 'MEDICAO_NAO_EDITAVEL', 'Esta medição já foi aprovada, estornada ou cancelada.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A medição');
      if (ctr.versao !== dados.versaoContrato) throw contratoMudou();

      const estado = await calcular(tx, empresa.id, alvo.contratoId);
      const itens = estado.itensMedidos.filter((mi) => mi.medicaoId === medicaoId);
      if (itens.length === 0) throw new ErroApp(409, 'MEDICAO_VAZIA', 'Inclua pelo menos um item antes de aprovar a medição.');
      conferirItensDaMedicao(
        estado,
        itens.map((mi) => ({ contratoItemId: mi.contratoItemId, quantidade: qtd(mi.quantidade) })),
      );

      // Valor de cada item: acumulado depois desta medição menos o que já foi medido.
      let total = 0n;
      for (const mi of itens) {
        const item = estado.porId.get(mi.contratoItemId);
        if (!item) throw new Error('item de medição sem item de contrato');
        const valor = valorDoItemNaMedicao({ quantidade: item.quantidadeMedida, valor: item.valorMedido }, qtd(mi.quantidade), item.preco);
        total += valor;
        await tx.update(medicaoItem).set({ valorCentavos: valor }).where(and(eq(medicaoItem.id, mi.id), eq(medicaoItem.empresaId, empresa.id)));
      }

      const aprovadas = await tx
        .update(medicao)
        .set({
          status: 'APROVADA',
          valorCentavos: total,
          aprovadoPor: usuario.id,
          aprovadoEm: sql`now()`,
          versao: sql`${medicao.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(medicao.id, medicaoId), eq(medicao.empresaId, empresa.id), eq(medicao.status, 'RASCUNHO'), eq(medicao.versao, dados.versao)))
        .returning({ id: medicao.id });
      if (aprovadas.length !== 1) throw conflitoVersao('A medição');

      await avancarContrato(tx, empresa.id, alvo.contratoId, usuario.id);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId: alvo.contratoId,
        tipo: 'MEDICAO_APROVADA',
        descricao: `Medição nº ${atual.numero} aprovada: ${formatarCentavos(total)}.`,
        usuarioId: usuario.id,
      });
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  /**
   * Cancela uma medição em rascunho. O registro fica no histórico, imutável. Rascunho não tem
   * valor, cobrança nem baixa, então medições aprovadas e o financeiro não são tocados.
   */
  app.post('/api/empresas/:empresaId/medicoes/:medicaoId/cancelar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const medicaoId = idDaRota(request.params, 'medicaoId', medicaoNaoEncontrada);
      const dados = rascunhoCancelarSchema.parse(request.body);

      const alvo = await buscarMedicao(tx, empresa.id, medicaoId);
      await travarContrato(tx, empresa.id, alvo.contratoId);
      const atual = await buscarMedicao(tx, empresa.id, medicaoId);
      if (atual.status !== 'RASCUNHO') {
        throw new ErroApp(409, 'MEDICAO_NAO_RASCUNHO', 'Só medição em rascunho pode ser cancelada. Medição aprovada se desfaz por estorno.');
      }
      if (atual.versao !== dados.versao) throw conflitoVersao('A medição');

      const canceladas = await tx
        .update(medicao)
        .set({
          status: 'CANCELADA',
          canceladoPor: usuario.id,
          canceladoEm: sql`now()`,
          motivoCancelamento: dados.motivo,
          versao: sql`${medicao.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(medicao.id, medicaoId), eq(medicao.empresaId, empresa.id), eq(medicao.status, 'RASCUNHO'), eq(medicao.versao, dados.versao)))
        .returning({ id: medicao.id });
      if (canceladas.length !== 1) throw conflitoVersao('A medição');
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId: alvo.contratoId,
        tipo: 'MEDICAO_CANCELADA',
        descricao: `Medição nº ${atual.numero} cancelada ainda em rascunho. Motivo: ${dados.motivo}`,
        usuarioId: usuario.id,
      });
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  /**
   * Estorno integral da medição. O original permanece, marcado como estornado, e os saldos
   * voltam. Cobrança sem baixa válida é cancelada na mesma transação; com baixa válida, o
   * estorno é bloqueado: pagamentos nunca são desfeitos automaticamente.
   */
  app.post('/api/empresas/:empresaId/medicoes/:medicaoId/estornar', (request) =>
    comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const medicaoId = idDaRota(request.params, 'medicaoId', medicaoNaoEncontrada);
      const dados = medicaoEstornarSchema.parse(request.body);

      const alvo = await buscarMedicao(tx, empresa.id, medicaoId);
      const ctr = await travarContrato(tx, empresa.id, alvo.contratoId);
      if (ctr.status !== 'ATIVO') throw contratoNaoAtivo();
      const atual = await buscarMedicao(tx, empresa.id, medicaoId);
      if (atual.status === 'ESTORNADA') throw new ErroApp(409, 'MEDICAO_JA_ESTORNADA', 'Esta medição já foi estornada.');
      if (atual.status !== 'APROVADA') throw new ErroApp(409, 'MEDICAO_NAO_APROVADA', 'Só medição aprovada pode ser estornada.');
      if (atual.versao !== dados.versao) throw conflitoVersao('A medição');

      // Cobrança ativa desta medição: contrato primeiro, documento depois.
      const [doc] = await tx
        .select({ id: documentoFinanceiro.id })
        .from(documentoFinanceiro)
        .where(and(eq(documentoFinanceiro.medicaoId, medicaoId), eq(documentoFinanceiro.empresaId, empresa.id), isNull(documentoFinanceiro.canceladoEm)));
      let cobranca = '';
      if (doc) {
        const travado = await travarDocumento(tx, empresa.id, doc.id);
        const [validas] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(baixa)
          .where(and(eq(baixa.documentoId, doc.id), eq(baixa.empresaId, empresa.id), isNull(baixa.estornadoEm)));
        if ((validas?.total ?? 0) > 0) {
          throw new ErroApp(
            409,
            'MEDICAO_COM_RECEBIMENTO',
            `A medição tem recebimento registrado no documento nº ${travado.numero}. Estorne a baixa no financeiro antes de estornar a medição: pagamentos não são desfeitos automaticamente.`,
          );
        }
        if (travado.canceladoEm === null) {
          await tx
            .update(documentoFinanceiro)
            .set({
              canceladoPor: usuario.id,
              canceladoEm: sql`now()`,
              motivoCancelamento: `Estorno da medição nº ${atual.numero}: ${dados.motivo}`.slice(0, 500),
              versao: sql`${documentoFinanceiro.versao} + 1`,
              atualizadoEm: sql`now()`,
            })
            .where(and(eq(documentoFinanceiro.id, doc.id), eq(documentoFinanceiro.empresaId, empresa.id)));
          await registrarEventoFinanceiro(tx, {
            empresaId: empresa.id,
            documentoId: doc.id,
            tipo: 'DOCUMENTO_CANCELADO',
            descricao: `Documento cancelado pelo estorno da medição nº ${atual.numero}. Motivo: ${dados.motivo}`,
            usuarioId: usuario.id,
          });
          cobranca = ` Documento a receber nº ${travado.numero} cancelado.`;
        }
      }

      const estornadas = await tx
        .update(medicao)
        .set({
          status: 'ESTORNADA',
          estornadoPor: usuario.id,
          estornadoEm: sql`now()`,
          motivoEstorno: dados.motivo,
          versao: sql`${medicao.versao} + 1`,
          atualizadoPor: usuario.id,
          atualizadoEm: sql`now()`,
        })
        .where(and(eq(medicao.id, medicaoId), eq(medicao.empresaId, empresa.id), eq(medicao.status, 'APROVADA')))
        .returning({ id: medicao.id });
      if (estornadas.length !== 1) throw new ErroApp(409, 'MEDICAO_JA_ESTORNADA', 'Esta medição já foi estornada.');

      await avancarContrato(tx, empresa.id, alvo.contratoId, usuario.id);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId: alvo.contratoId,
        tipo: 'MEDICAO_ESTORNADA',
        descricao: `Medição nº ${atual.numero} estornada. Motivo: ${dados.motivo}.${cobranca}`,
        usuarioId: usuario.id,
      });
      return carregarContrato(tx, empresa.id, alvo.contratoId, papel);
    }),
  );

  /**
   * Gera o documento a receber de uma medição aprovada. É sempre uma ação explícita. Cliente,
   * obra, origem e valor vêm da medição; aqui só se confirmam parcelas e vencimentos.
   * Ordem das travas: chave de idempotência, contrato, documento.
   */
  app.post('/api/empresas/:empresaId/medicoes/:medicaoId/documento', async (request, reply) => {
    const resultado = await comEmpresa(request, async ({ tx, empresa, usuario, papel }) => {
      exigirAdmin(papel);
      const medicaoId = idDaRota(request.params, 'medicaoId', medicaoNaoEncontrada);
      const dados = medicaoCobrarSchema.parse(request.body);

      await travarChave(tx, empresa.id, dados.chaveIdempotencia);
      const alvo = await buscarMedicao(tx, empresa.id, medicaoId);
      const ctr = await travarContrato(tx, empresa.id, alvo.contratoId);
      const med = await buscarMedicao(tx, empresa.id, medicaoId);

      const novo: NovoDocumento = {
        empresaId: empresa.id,
        usuarioId: usuario.id,
        natureza: 'RECEBER',
        parceiroId: med.clienteId,
        obraId: med.obraId,
        pedidoId: null,
        medicaoId,
        descricao: dados.descricao ?? `Medição nº ${med.numero} — contrato ${ctr.numero}`,
        chaveIdempotencia: dados.chaveIdempotencia,
        dataEmissao: dados.dataEmissao,
        competencia: dados.competencia,
        // O valor é o da medição; quem chama não escolhe outro.
        valorPrincipalCentavos: (med.valorCentavos ?? 0n).toString(),
        parcelas: dados.parcelas,
      };

      const existente = await documentoJaRegistrado(tx, novo);
      if (existente) return { novo: false, documento: await carregarDocumento(tx, empresa.id, existente, papel) };

      if (med.status !== 'APROVADA' || med.valorCentavos === null) {
        throw new ErroApp(409, 'MEDICAO_NAO_APROVADA', 'O documento a receber só pode ser gerado de uma medição aprovada.');
      }
      if (med.valorCentavos === 0n) {
        throw new ErroApp(409, 'MEDICAO_SEM_VALOR', 'Esta medição não tem valor faturável: nenhum documento é gerado.');
      }
      const [ativo] = await tx
        .select({ numero: documentoFinanceiro.numero })
        .from(documentoFinanceiro)
        .where(and(eq(documentoFinanceiro.medicaoId, medicaoId), eq(documentoFinanceiro.empresaId, empresa.id), isNull(documentoFinanceiro.canceladoEm)));
      if (ativo) {
        throw new ErroApp(409, 'MEDICAO_JA_DOCUMENTADA', `Esta medição já tem o documento a receber nº ${ativo.numero} ativo.`);
      }
      const soma = dados.parcelas.reduce((total, p) => total + BigInt(p.valorCentavos), 0n);
      if (soma !== med.valorCentavos) {
        throw dadosInvalidos(`A soma das parcelas deve ser exatamente o valor da medição (${formatarCentavos(med.valorCentavos)}).`);
      }

      const { id, numero } = await gravarDocumento(tx, novo);
      await registrarEvento(tx, {
        empresaId: empresa.id,
        contratoId: med.contratoId,
        tipo: 'DOCUMENTO_GERADO',
        descricao: `Documento a receber nº ${numero} gerado da medição nº ${med.numero}: ${formatarCentavos(med.valorCentavos)}.`,
        usuarioId: usuario.id,
      });
      return { novo: true, documento: await carregarDocumento(tx, empresa.id, id, papel) };
    });
    reply.status(resultado.novo ? 201 : 200);
    return resultado.documento;
  });
}

