// Recria o banco de demonstração: usuários fictícios, planilha fictícia importada pelo
// mesmo pipeline da importação real e alguns atendimentos (inclusive retornos vencidos e de hoje).
import { rmSync } from 'node:fs';
import { openDb, setMeta } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { lerPlanilha, mapearAutomatico, aplicarImportacao } from '../src/importer.js';
import { gerarBuffer } from './gen-demo-xlsx.js';
import { hoje } from '../src/lib/util.js';

const caminho = process.env.CRM_DB ?? 'data/crm.db';
for (const s of ['', '-wal', '-shm']) rmSync(caminho + s, { force: true });
const db = openDb(caminho);
const h = hoje();

const [aba] = lerPlanilha(gerarBuffer({ hoje: h }));
const r = aplicarImportacao(db, { sheet: aba, mapa: mapearAutomatico(aba.headers), arquivo: 'extratos_demo.xlsx (fictício)', usuario: 'seed' });

const polos = db.prepare('SELECT id, nome FROM polos ORDER BY nome').all().map((p) => p.id);
const senha = 'demo1234';
const contas = [
  ['admin', 'Ana Admin', 'admin', []],
  ['coord.aurora', 'Carlos Coordenador (Aurora)', 'coordenador', [polos[0]]],
  ['atend.aurora', 'Aline Atendente (Aurora)', 'atendente', [polos[0]]],
  ['atend.duplo', 'Davi Atendente (Boa Vista + Cerrado)', 'atendente', [polos[1], polos[2]]],
];
const ins = db.prepare('INSERT INTO users (login, nome, senha_hash, perfil, polos) VALUES (?,?,?,?,?)');
for (const [login, nome, perfil, p] of contas) ins.run(login, nome, hashPassword(senha), perfil, JSON.stringify(p));
setMeta(db, 'demo', '1');
setMeta(db, 'demo_contas', JSON.stringify(contas.map(([login, nome, perfil, p]) => ({ login, senha, nome, perfil, polos: p }))));

// atendimentos fictícios com retornos vencidos, de hoje e futuros
const dia = (delta) => { const d = new Date(`${h}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
const alvo = db.prepare(`SELECT id, polo_id FROM matriculas WHERE polo_id = ? AND saldo_aberto > 0 ORDER BY situacao_rank, ano DESC, semestre DESC LIMIT 9`).all(polos[0]);
const planos = [
  [-5, -2, 'Retorno agendado', 'Não atendeu', 'Telefone'], [-3, -1, 'Retorno agendado', 'Promessa de pagamento', 'WhatsApp'],
  [-2, 0, 'Retorno agendado', 'Contato realizado', 'WhatsApp'], [-1, 0, 'Em negociação', 'Proposta de negociação', 'Telefone'],
  [0, 3, 'Retorno agendado', 'Caixa postal', 'Telefone'], [-4, null, 'Em contato', 'Contato realizado', 'E-mail'],
];
const insAt = db.prepare(`INSERT INTO atendimentos (matricula_id, tipo, responsavel, data_contato, canal, resultado, observacao, data_retorno, status_anterior, status_novo, criado_por, criado_em)
  VALUES (?, 'contato', ?,?,?,?,?,?, 'A cobrar', ?, ?, ?)`);
planos.forEach(([c, ret, status, resultado, canal], i) => {
  const m = alvo[i]; if (!m) return;
  insAt.run(m.id, 'Aline Atendente (Aurora)', dia(c), canal, resultado, 'Registro fictício de demonstração.', ret === null ? null : dia(ret), status, 'Aline Atendente (Aurora)', new Date().toISOString());
  db.prepare('UPDATE matriculas SET status_cobranca=?, responsavel=?, proximo_retorno=?, ultimo_contato=? WHERE id=?')
    .run(status, 'Aline Atendente (Aurora)', ret === null ? null : dia(ret), dia(c), m.id);
});

console.log(`Demo pronta em ${caminho}: ${r.matriculas} matrículas, ${r.debitos} débitos, ${r.comRevisao} para revisão.`);
console.log(`Usuários (senha ${senha}): ${contas.map((c) => c[0]).join(', ')}`);
