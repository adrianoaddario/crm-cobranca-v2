import test from 'node:test';
import assert from 'node:assert/strict';
import { bancoDemo, HOJE } from './helpers.js';
import { aplicarImportacao, mapearAutomatico, faltantes, resumir } from '../src/importer.js';

test('mapeamento identifica Situação da Matrícula e Ciclo Matrícula (e não Matricula Origem)', () => {
  const { aba } = bancoDemo();
  const mapa = mapearAutomatico(aba.headers);
  assert.equal(aba.headers[mapa.situacao], 'Situação da Matrícula');
  assert.equal(aba.headers[mapa.ciclo], 'Ciclo Matrícula');
  assert.equal(aba.headers[mapa.matricula_id], 'Matrícula Id Consultada');
  assert.deepEqual(faltantes(mapa), []);
  assert.equal(faltantes({ ...mapa, ciclo: null }).includes('Ciclo Matrícula'), true);
});

test('uma linha por matrícula; mesmo CPF com matrículas distintas não se funde', () => {
  const { db } = bancoDemo();
  const dup = db.prepare("SELECT * FROM matriculas WHERE cpf = '99999999901'").all();
  assert.equal(dup.length, 2);
  assert.notEqual(dup[0].id, dup[1].id);
  const ids = db.prepare('SELECT COUNT(*) n, COUNT(DISTINCT id) d FROM matriculas').get();
  assert.equal(ids.n, ids.d);
});

test('casos de borda viram revisão; saldo e ciclo corretos', () => {
  const { db } = bancoDemo();
  const rev = (nome) => JSON.parse(db.prepare('SELECT revisao FROM matriculas WHERE aluno_nome = ?').get(nome).revisao);
  assert.match(rev('Caso Cancelada')[0], /fora da lista/);
  assert.match(rev('Caso Situacao Branca')[0], /em branco/);
  assert.match(rev('Caso Ciclo Ausente')[0], /Ciclo ausente/);
  assert.match(rev('Caso Ciclo Invalido')[0], /Ciclo inválido: "abc"/);
  assert.ok(rev('Caso Lancamento Duplicado').some((m) => /duplicado com valores divergentes/.test(m)));
  assert.deepEqual(rev('Caso Ativa Antiga'), []);
  const c = db.prepare("SELECT ciclo, ciclo_original, ciclo_valido FROM matriculas WHERE aluno_nome='Caso Ciclo Invalido'").get();
  assert.deepEqual({ ...c }, { ciclo: null, ciclo_original: 'abc', ciclo_valido: 0 }, 'preserva o valor original');
});

test('lançamento duplicado idêntico é fundido', () => {
  const { import: r, db } = bancoDemo();
  assert.ok(r.lancamentosDuplicadosIdenticos >= 1);
  const n = db.prepare("SELECT COUNT(*) n FROM debitos d JOIN matriculas m ON m.id=d.matricula_id WHERE m.aluno_nome='Caso Lancamento Duplicado'").get().n;
  assert.equal(n, 4);
});

test('reimportar é idempotente e preserva atendimento, status, responsável e retorno', () => {
  const { db, aba } = bancoDemo();
  const m = db.prepare("SELECT id FROM matriculas WHERE aluno_nome='Caso Ativa Antiga'").get();
  db.prepare("INSERT INTO atendimentos (matricula_id,tipo,responsavel,data_contato,canal,resultado,criado_em) VALUES (?,'contato','Aline','2026-11-20','Telefone','Contato realizado','x')").run(m.id);
  db.prepare("UPDATE matriculas SET status_cobranca='Em negociação', responsavel='Aline', proximo_retorno='2026-12-05' WHERE id=?").run(m.id);
  const antes = db.prepare('SELECT COUNT(*) n FROM matriculas').get().n;
  const r = aplicarImportacao(db, { sheet: aba, mapa: mapearAutomatico(aba.headers), arquivo: 'again.xlsx', usuario: 't' });
  assert.equal(r.novas, 0);
  assert.equal(r.atualizadas, antes);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM matriculas').get().n, antes);
  const depois = db.prepare('SELECT status_cobranca, responsavel, proximo_retorno FROM matriculas WHERE id=?').get(m.id);
  assert.deepEqual({ ...depois }, { status_cobranca: 'Em negociação', responsavel: 'Aline', proximo_retorno: '2026-12-05' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM atendimentos WHERE matricula_id=? AND tipo='contato'").get(m.id).n, 1);
});

test('reimportação detecta mudança de situação e quitação', () => {
  const { db, aba } = bancoDemo();
  const mapa = mapearAutomatico(aba.headers);
  const m = db.prepare("SELECT id FROM matriculas WHERE aluno_nome='Caso Ativa Antiga'").get();
  const novo = { ...aba, rows: aba.rows.map((r) => {
    if (String(r[mapa.matricula_id]) !== m.id) return r;
    const c = [...r]; c[mapa.situacao] = 'Concluída';
    if (c[mapa.deb_situacao] !== 'Recebida') { c[mapa.deb_situacao] = 'Recebida'; c[mapa.deb_pago] = c[mapa.deb_liquido]; }
    return c;
  }) };
  const r = aplicarImportacao(db, { sheet: novo, mapa, arquivo: 'v2.xlsx', usuario: 't' });
  assert.equal(r.mudancasDeSituacao, 1);
  assert.equal(r.quitadasPorSaldoZero, 1);
  const row = db.prepare('SELECT situacao_original, status_cobranca, saldo_aberto, situacao_rank FROM matriculas WHERE id=?').get(m.id);
  assert.deepEqual({ ...row }, { situacao_original: 'Concluída', status_cobranca: 'Quitado', saldo_aberto: 0, situacao_rank: 4 });
  const ev = db.prepare("SELECT observacao FROM atendimentos WHERE matricula_id=? AND tipo='sistema'").all(m.id).map((e) => e.observacao).join('|');
  assert.match(ev, /Ativa.*→.*Concluída/);
});

test('matrícula que some da planilha é marcada, não apagada', () => {
  const { db, aba } = bancoDemo();
  const mapa = mapearAutomatico(aba.headers);
  const m = db.prepare("SELECT id FROM matriculas WHERE aluno_nome='Caso Ativa Antiga'").get();
  const sem = { ...aba, rows: aba.rows.filter((r) => String(r[mapa.matricula_id]) !== m.id) };
  const r = aplicarImportacao(db, { sheet: sem, mapa, arquivo: 'v3.xlsx', usuario: 't' });
  assert.equal(r.ausentesNaPlanilha, 1);
  assert.equal(db.prepare('SELECT na_ultima_importacao n FROM matriculas WHERE id=?').get(m.id).n, 0);
});

test('mapeamento sem coluna obrigatória é recusado', () => {
  const { db, aba } = bancoDemo();
  const mapa = { ...mapearAutomatico(aba.headers), ciclo: null };
  assert.throws(() => aplicarImportacao(db, { sheet: aba, mapa, arquivo: 'x', usuario: 't' }), /Ciclo Matrícula/);
});

test('prévia resume situações fora da lista e ciclos inválidos', () => {
  const { aba } = bancoDemo();
  const r = resumir(aba, mapearAutomatico(aba.headers));
  assert.ok(r.situacoes.some((s) => s.valor === 'Cancelada' && !s.naLista));
  assert.ok(r.situacoes.some((s) => s.valor === '' && !s.naLista));
  assert.ok(r.ciclos.some((c) => c.valor === 'abc' && !c.valido));
  assert.ok(r.lancamentosRepetidos >= 2);
  assert.equal(HOJE, '2026-11-30');
});
