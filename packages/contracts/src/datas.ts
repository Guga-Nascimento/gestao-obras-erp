/**
 * Confere se "AAAA-MM-DD" é um dia que existe no calendário. O interpretador de datas do
 * JavaScript aceita 2026-02-31 e o converte em março; por isso a data é remontada e comparada
 * campo a campo (31 de fevereiro, 31 de abril e 29 de fevereiro fora de ano bissexto falham).
 */
export function dataExiste(valor: string): boolean {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!partes) return false;
  const ano = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  if (ano < 1900 || ano > 2200) return false;
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  return data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia;
}
