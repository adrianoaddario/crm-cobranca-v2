// Funções puras: normalização de texto, ciclo, ordenação, dinheiro e datas.

export const SITUACOES = ['Ativa', 'Pré-confirmada', 'Formando', 'Concluída', 'Não concluída'];
export const STATUS_COBRANCA = ['A cobrar', 'Em contato', 'Retorno agendado', 'Em negociação', 'Quitado'];
export const CANAIS = ['Telefone', 'WhatsApp', 'E-mail', 'SMS', 'Presencial', 'Outro'];
export const RESULTADOS = [
  'Não atendeu', 'Caixa postal', 'Número inválido', 'Contato realizado',
  'Promessa de pagamento', 'Proposta de negociação', 'Pagamento confirmado', 'Recusou pagar',
];
export const RANK_FORA_DA_LISTA = 99;

/** minúsculas, sem acento, espaços colapsados. */
export const norm = (s) =>
  String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

const RANK = new Map(SITUACOES.map((s, i) => [norm(s), i + 1]));

/** Prioridade fixa da fila. Em branco ou fora da lista => 99 (fim da fila, com revisão). */
export function rankSituacao(raw) {
  const n = norm(raw);
  const rank = RANK.get(n);
  return { rank: rank ?? RANK_FORA_DA_LISTA, conhecida: rank !== undefined, vazia: n === '' };
}

/**
 * Lê o Ciclo Matrícula (ex.: 20262, "20262", "2026.2", "2026/2").
 * Devolve ano, semestre e o texto canônico AAAAS. Inválido nunca lança: marca valido=false.
 */
export function parseCiclo(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { valido: false, motivo: 'ausente', ano: null, semestre: null, ciclo: null };
  }
  let s = typeof raw === 'number' ? String(Math.trunc(raw)) : String(raw).trim();
  s = s.replace(/^(\d{5})\.0+$/, '$1');
  const m = /^(\d{4})\s*[.\-/]?\s*([12])$/.exec(s);
  const ano = m ? Number(m[1]) : NaN;
  if (!m || ano < 1990 || ano > 2100) {
    return { valido: false, motivo: 'inválido', ano: null, semestre: null, ciclo: null };
  }
  return { valido: true, ano, semestre: Number(m[2]), ciclo: `${ano}${m[2]}` };
}

/** Mesma regra do ORDER BY da fila: situação → ciclo válido primeiro → ano ↓ → semestre ↓. */
export function compararFila(a, b) {
  return (
    a.situacao_rank - b.situacao_rank ||
    (b.ciclo_valido ? 1 : 0) - (a.ciclo_valido ? 1 : 0) ||
    (b.ano ?? 0) - (a.ano ?? 0) ||
    (b.semestre ?? 0) - (a.semestre ?? 0)
  );
}

/** "R$ 1.234,56" | 107 | "107.5" -> número; vazio -> null. */
export function parseMoney(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).replace(/R\$|\s/g, '');
  if (s === '') return null;
  s = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const iso = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
};

/** dd/mm/aaaa | aaaa-mm-dd | Date | serial do Excel -> 'AAAA-MM-DD' (ou null). */
export function parseData(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const dt = new Date(v.getTime() + 12 * 3600 * 1000);
    return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null;
    return new Date(Math.round((v - 25569) * 86400 * 1000)).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? iso(+m[1], +m[2], +m[3]) : null;
}

/** Data de hoje em Brasília (CRM_TODAY permite fixar a data em testes/demos). */
export function hoje() {
  if (process.env.CRM_TODAY) return process.env.CRM_TODAY;
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

export const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sem-polo';

export const soDigitos = (s) => String(s ?? '').replace(/\D/g, '');
