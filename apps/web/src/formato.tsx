import { ROTULO_TIPO_OBRA, type TipoObra } from '@gestao-obras/contracts';

/** Data "AAAA-MM-DD" em formato brasileiro, sem conversão de fuso. */
export function formatarData(data: string | null): string {
  if (!data) return '—';
  const [ano, mes, dia] = data.split('-');
  return `${dia}/${mes}/${ano}`;
}

const formatoDataHora = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export function formatarDataHora(iso: string): string {
  return formatoDataHora.format(new Date(iso));
}

export function EtiquetaTipo({ tipo }: { tipo: TipoObra }) {
  const classe = tipo === 'EXECUCAO_CLIENTE' ? 'etiqueta-execucao' : 'etiqueta-empreendimento';
  return <span className={`etiqueta ${classe}`}>{ROTULO_TIPO_OBRA[tipo]}</span>;
}
