// Gera uma planilha 100% fictícia com o mesmo layout (40 colunas) do extrato real.
// Nomes, CPFs (prefixo 999, inválidos) e e-mails (.invalid) não correspondem a pessoas reais.
import XLSX from 'xlsx';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const CABECALHOS = ['Nome Unidade Base', 'Matrícula Id Consultada', 'Aluno Matricula', 'Aluno Nome', 'Situação da Matrícula', 'Curso', 'Matriz', 'Oferta do Polo', 'Polo', 'Plano', 'SCPC Negativado', 'E-mail', 'CPF', 'Ativo', 'Data da Matrícula', 'Devedor', 'Valor total pago pelo aluno', 'ID Lançamento', 'Link Detalhe Lançamento', 'Parcela', 'Nosso Numero/TID', 'Situação Lançamento', 'Tipo', 'Valor', 'Desconto', 'Acréscimo', 'Valor Liquido', 'Valor Pago', 'Data Vencimento', 'Data Pagamento', 'Data da Baixa', 'URL Consulta', 'Data Base', 'Ciclo Inscrição', 'Data Inscrição', 'Ciclo Matrícula', 'Matricula Origem', 'Canal de Descida', 'Supercanal', 'Modalidade'];

const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const brl = (n) => `R$ ${n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
const br = (d) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;

const POLOS = [
  ['Polo Exemplo Aurora', 'ANHANGUERA'], ['Polo Exemplo Boa Vista', 'UNOPAR'], ['Polo Exemplo Cerrado', 'UNOPAR'],
  ['Polo Exemplo Dunas', 'UNOPAR'], ['Polo Exemplo Estrela', 'ANHANGUERA'],
];
const CURSOS = ['Administração', 'Pedagogia', 'Ciências Contábeis', 'Enfermagem', 'Direito', 'Engenharia Civil', 'Psicologia'];
const NOMES = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Giovana', 'Heitor', 'Isabela', 'João', 'Karina', 'Lucas', 'Marina', 'Nelson', 'Olívia', 'Paulo', 'Quésia', 'Rafael', 'Sabrina', 'Tiago'];
const SOBRENOMES = ['Almeida', 'Barros', 'Cardoso', 'Duarte', 'Esteves', 'Farias', 'Gomes', 'Holanda', 'Ibiapina', 'Jardim', 'Lacerda', 'Moura', 'Nogueira', 'Oliveira', 'Prado', 'Queiroz'];
const SITS = ['Ativa', 'Ativa', 'Ativa', 'Pré-confirmada', 'Pré-confirmada', 'Formando', 'Concluída', 'Concluída', 'Concluída', 'Não concluída'];
const CICLOS = [20241, 20242, 20251, 20252, 20261, 20262];

export function gerarLinhas({ hoje = '2026-11-30', matriculas = 420, seed = 7 } = {}) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const base = new Date(`${hoje}T00:00:00Z`);
  const linhas = [];
  let lanc = 91000000;
  const mk = (i, over = {}) => {
    const [polo, marca] = over.polo ?? pick(POLOS);
    const id = 9000000 + i;
    const nome = over.nome ?? `${pick(NOMES)} ${pick(SOBRENOMES)} ${pick(SOBRENOMES)}`;
    return {
      id, nome, polo, marca, curso: over.curso ?? pick(CURSOS), sit: 'sit' in over ? over.sit : pick(SITS),
      ciclo: 'ciclo' in over ? over.ciclo : pick(CICLOS), cpf: over.cpf ?? String(99900000000 + i * 7),
      mod: pick(['EAD', 'INTENSIVO', 'SUPERINTENSIVO']),
    };
  };
  const debitos = (m, n, probAberto) => {
    const plano = 80 + Math.floor(r() * 12) * 15;
    for (let p = 1; p <= n; p++) {
      const venc = new Date(base); venc.setUTCMonth(venc.getUTCMonth() - n + p + Math.floor(r() * 4)); venc.setUTCDate(10);
      const aberto = r() < probAberto;
      const liquido = Math.round(plano * (0.8 + r() * 0.2) * 100) / 100;
      const futuro = venc > base;
      const situ = aberto ? (futuro || r() < 0.7 ? 'Pendente' : 'Em aberta') : 'Recebida';
      const pg = new Date(venc); pg.setUTCDate(venc.getUTCDate() - Math.floor(r() * 5));
      linhas.push({ m, lid: String(lanc++), parcela: p, situ, tipo: r() < 0.9 ? 'MENSALIDADE' : 'PARCELA_RENEGOCIACAO', valor: plano, liquido, venc, pago: aberto ? null : liquido, pg: aberto ? null : pg });
    }
  };
  for (let i = 1; i <= matriculas; i++) {
    const m = mk(i);
    debitos(m, 4 + Math.floor(r() * 9), m.sit === 'Concluída' ? 0.15 : 0.35);
  }
  let k = matriculas + 1;
  // Casos de borda propositais (a demo cobre o que a regra exige):
  const polo0 = POLOS[0];
  debitos(mk(k++, { polo: polo0, sit: 'Ativa', ciclo: 20251, nome: 'Caso Ativa Antiga' }), 6, 0.6); // Ativa 20251 antes de Pré-confirmada 20262
  debitos(mk(k++, { polo: polo0, sit: 'Pré-confirmada', ciclo: 20262, nome: 'Caso Pre Recente' }), 6, 0.6);
  debitos(mk(k++, { polo: polo0, sit: 'Ativa', ciclo: 20262, nome: 'Caso Ativa 2o Sem' }), 6, 0.6);
  debitos(mk(k++, { polo: polo0, sit: 'Ativa', ciclo: 20261, nome: 'Caso Ativa 1o Sem' }), 6, 0.6);
  debitos(mk(k++, { polo: polo0, sit: 'Cancelada', ciclo: 20252, nome: 'Caso Cancelada' }), 5, 0.6); // fora da lista
  debitos(mk(k++, { polo: polo0, sit: null, ciclo: 20262, nome: 'Caso Situacao Branca' }), 5, 0.6); // em branco
  debitos(mk(k++, { polo: polo0, sit: 'Ativa', ciclo: null, nome: 'Caso Ciclo Ausente' }), 5, 0.6); // fim do grupo
  debitos(mk(k++, { polo: polo0, sit: 'Ativa', ciclo: 'abc', nome: 'Caso Ciclo Invalido' }), 5, 0.6); // fim do grupo
  // mesmo aluno (CPF) em duas matrículas distintas: nunca se fundem
  debitos(mk(k++, { polo: polo0, sit: 'Ativa', ciclo: 20262, nome: 'Caso Dupla Matricula', cpf: '99999999901', curso: 'Pedagogia' }), 5, 0.6);
  debitos(mk(k++, { polo: polo0, sit: 'Concluída', ciclo: 20241, nome: 'Caso Dupla Matricula', cpf: '99999999901', curso: 'Administração' }), 5, 0.6);
  // lançamento duplicado: idêntico (some) e divergente (revisão)
  const dup = mk(k++, { polo: polo0, sit: 'Ativa', ciclo: 20262, nome: 'Caso Lancamento Duplicado' });
  debitos(dup, 4, 0.7);
  const mesmoIdentico = { ...linhas.at(-1) };
  const divergente = { ...linhas.at(-2), liquido: 999.99, valor: 999.99 };
  linhas.push(mesmoIdentico, divergente);
  return linhas;
}

export function montarPlanilha(linhas, { hoje = '2026-11-30' } = {}) {
  const base = new Date(`${hoje}T00:00:00Z`);
  const aoa = [CABECALHOS];
  for (const l of linhas) {
    const { m } = l;
    const dm = new Date(base); dm.setUTCMonth(dm.getUTCMonth() - 14);
    aoa.push([
      `[${m.marca}] - ${m.polo.toUpperCase()} - I(1000${m.id % 90})`, m.id, String(m.id), m.nome, m.sit, m.curso, '2024/1', `${m.curso} - ${m.marca}`, m.polo,
      `12x de ${brl(l.valor)}`, 'Não', `aluno${m.id}@exemplo.invalid`, m.cpf, 'Sim', br(dm), 'Não', brl(l.pago ?? 0), l.lid.padStart(8, '0') ? Number(l.lid) : null,
      `https://exemplo.invalid/extrato/${l.lid}`, String(l.parcela), l.pago ? `2000${l.lid}` : null, l.situ, l.tipo, brl(l.valor), brl(l.valor - l.liquido), '0,00', brl(l.liquido),
      l.pago ? brl(l.pago) : null, br(l.venc), l.pg ? br(l.pg) : null, l.pg ? br(l.pg) : null, `https://exemplo.invalid/consulta?matriculaId=${m.id}`, base, 20241, dm,
      m.ciclo, 'BALCAO', 'INDICACAO', 'HUNTER', m.mod,
    ]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Itens Extrato');
  return wb;
}

export function gerarBuffer(opts) {
  return XLSX.write(montarPlanilha(gerarLinhas(opts), opts), { type: 'buffer', bookType: 'xlsx' });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const saida = process.argv[2] ?? 'data/demo/extratos_demo.xlsx';
  mkdirSync(dirname(saida), { recursive: true });
  XLSX.writeFile(montarPlanilha(gerarLinhas()), saida);
  console.log(`Planilha fictícia gerada em ${saida}`);
}
