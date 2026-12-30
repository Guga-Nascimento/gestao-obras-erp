// Cálculo monetário exato, compartilhado entre API e interface.
//
// Nada aqui usa ponto flutuante. Dinheiro é sempre um inteiro de centavos (BigInt) e
// quantidade é um inteiro de décimos de milésimo (4 casas decimais). No JSON, os dois
// trafegam como texto: centavos "15002" e quantidade "1.5".

const QUANTIDADE = /^\d{1,10}(\.\d{1,4})?$/;
const CENTAVOS = /^\d{1,13}$/;

/** Teto de um total (item ou orçamento): R$ 10 trilhões, muito abaixo do limite do bigint. */
export const TOTAL_MAXIMO_CENTAVOS = 10n ** 15n;

export const quantidadeValida = (texto: string) => QUANTIDADE.test(texto);
export const centavosValidos = (texto: string) => CENTAVOS.test(texto);

/** "1.5" -> 15000n (unidades de 0,0001). Lança erro se o texto não for uma quantidade válida. */
export function quantidadeParaDecimilesimos(texto: string): bigint {
  if (!QUANTIDADE.test(texto)) throw new Error('quantidade inválida');
  const [inteiro = '0', fracao = ''] = texto.split('.');
  return BigInt(inteiro) * 10000n + BigInt(fracao.padEnd(4, '0'));
}

/** 15000n -> "1.5" (sem zeros à direita). */
export function decimilesimosParaQuantidade(valor: bigint): string {
  const inteiro = valor / 10000n;
  const fracao = (valor % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
  return fracao ? `${inteiro}.${fracao}` : inteiro.toString();
}

/** Normaliza a quantidade vinda do banco ("1.5000") para o formato do contrato ("1.5"). */
export const normalizarQuantidade = (texto: string) => decimilesimosParaQuantidade(quantidadeParaDecimilesimos(texto));

/**
 * Total do item em centavos: quantidade x preço unitário, arredondado ao centavo com HALF_UP.
 * Exemplo de aceitação: 1,5 x R$ 100,01 = 150,015 -> R$ 150,02.
 */
export function totalDoItem(quantidade: string, precoUnitarioCentavos: string): bigint {
  if (!CENTAVOS.test(precoUnitarioCentavos)) throw new Error('preço inválido');
  const produto = quantidadeParaDecimilesimos(quantidade) * BigInt(precoUnitarioCentavos);
  // Valores nunca são negativos, então somar meia unidade e truncar equivale a HALF_UP.
  return (produto + 5000n) / 10000n;
}

export const somar = (valores: Iterable<bigint>): bigint => {
  let total = 0n;
  for (const valor of valores) total += valor;
  return total;
};

// ---------------------------------------------------------------------------
// Conversão entre o que a pessoa digita/lê (padrão brasileiro) e o contrato.
// ---------------------------------------------------------------------------

/** "1.234,56", "100,01", "100.01" ou "100" -> "123456" centavos. Retorna null se inválido. */
export function reaisParaCentavos(texto: string): string | null {
  let limpo = texto.trim().replace(/^R\$\s*/, '');
  if (limpo.includes(',')) limpo = limpo.replace(/\./g, '').replace(',', '.');
  const partes = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(limpo);
  if (!partes) return null;
  return (BigInt(partes[1] ?? '0') * 100n + BigInt((partes[2] ?? '').padEnd(2, '0'))).toString();
}

/** "1,5" ou "1.5" -> "1.5". Retorna null se inválido. */
export function quantidadeDigitada(texto: string): string | null {
  const limpo = texto.trim().replace(',', '.');
  if (!QUANTIDADE.test(limpo)) return null;
  const valor = quantidadeParaDecimilesimos(limpo);
  return valor > 0n ? decimilesimosParaQuantidade(valor) : null;
}

function agruparMilhares(inteiro: string): string {
  return inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** "15002" -> "150,02" (para campos de edição). Aceita valor negativo: "-15002" -> "-150,02". */
export function centavosParaTexto(centavos: string | bigint): string {
  const bruto = BigInt(centavos);
  const valor = bruto < 0n ? -bruto : bruto;
  const texto = `${agruparMilhares((valor / 100n).toString())},${(valor % 100n).toString().padStart(2, '0')}`;
  return bruto < 0n ? `-${texto}` : texto;
}

/** Diferença com sinal explícito: "1500" -> "+ R$ 15,00"; "-1500" -> "− R$ 15,00"; "0" -> "R$ 0,00". */
export function formatarDiferenca(centavos: string | bigint): string {
  const valor = BigInt(centavos);
  if (valor === 0n) return 'R$ 0,00';
  return `${valor > 0n ? '+' : '−'} R$ ${centavosParaTexto(valor < 0n ? -valor : valor)}`;
}

/** Total final de uma proposta: materiais + frete − desconto. */
export const totalFinalDaCotacao = (materiais: bigint, freteCentavos: string, descontoCentavos: string): bigint =>
  materiais + BigInt(freteCentavos) - BigInt(descontoCentavos);

/** "15002" -> "R$ 150,02". */
export const formatarCentavos = (centavos: string | bigint) => `R$ ${centavosParaTexto(centavos)}`;

/** "1.5" -> "1,5" (para exibição e campos de edição). */
export const quantidadeParaTexto = (quantidade: string) => normalizarQuantidade(quantidade).replace('.', ',');
