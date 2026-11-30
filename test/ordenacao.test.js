import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCiclo, rankSituacao, compararFila, parseMoney, parseData } from '../src/lib/util.js';

const mat = (sit, ciclo) => {
  const c = parseCiclo(ciclo);
  return { sit, ciclo, situacao_rank: rankSituacao(sit).rank, ciclo_valido: c.valido, ano: c.ano, semestre: c.semestre };
};

test('prioridade fixa das situações', () => {
  assert.deepEqual(['Ativa', 'Pré-confirmada', 'Formando', 'Concluída', 'Não concluída'].map((s) => rankSituacao(s).rank), [1, 2, 3, 4, 5]);
  assert.equal(rankSituacao('ativa ').rank, 1, 'ignora caixa e espaços');
  assert.equal(rankSituacao('PRE-CONFIRMADA').rank, 2, 'ignora acento');
});

test('em branco ou fora da lista vai para 99 e é sinalizado', () => {
  assert.deepEqual(rankSituacao(''), { rank: 99, conhecida: false, vazia: true });
  assert.deepEqual(rankSituacao(null), { rank: 99, conhecida: false, vazia: true });
  assert.deepEqual(rankSituacao('Cancelada'), { rank: 99, conhecida: false, vazia: false });
});

test('ciclo AAAAS: ano e semestre vêm do Ciclo Matrícula', () => {
  assert.deepEqual(parseCiclo(20262), { valido: true, ano: 2026, semestre: 2, ciclo: '20262' });
  assert.equal(parseCiclo('2025.1').ciclo, '20251');
  assert.equal(parseCiclo('2025/2').ciclo, '20252');
  assert.equal(parseCiclo('20241.0').ciclo, '20241');
  for (const ruim of [null, '', 'abc', 20263, 2026, 18991, 99999]) assert.equal(parseCiclo(ruim).valido, false, String(ruim));
});

test('ordem: situação → ano ↓ → semestre ↓ (exemplos do prompt)', () => {
  const lista = [
    mat('Pré-confirmada', 20262), mat('Ativa', 20251), mat('Ativa', 20261), mat('Ativa', 20262),
    mat('Concluída', 20262), mat('Formando', 20252), mat('Ativa', 20252),
  ].sort(compararFila).map((m) => `${m.sit} ${m.ciclo}`);
  assert.deepEqual(lista, [
    'Ativa 20262', 'Ativa 20261', 'Ativa 20252', 'Ativa 20251',
    'Pré-confirmada 20262', 'Formando 20252', 'Concluída 20262',
  ]);
});

test('Ativa de 20251 antes de Pré-confirmada de 20262; 2º semestre antes do 1º', () => {
  assert.ok(compararFila(mat('Ativa', 20251), mat('Pré-confirmada', 20262)) < 0);
  assert.ok(compararFila(mat('Ativa', 20262), mat('Ativa', 20261)) < 0);
  assert.ok(compararFila(mat('Ativa', 20252), mat('Ativa', 20261)) > 0, 'ano pesa mais que semestre');
});

test('ciclo ausente/inválido fica no fim do grupo da situação, fora da lista no fim da fila', () => {
  const lista = [mat('Ativa', null), mat('Cancelada', 20262), mat('Ativa', 'xx'), mat('Ativa', 20241), mat('Não concluída', 20262), mat('', 20262)]
    .sort(compararFila).map((m) => `${m.sit || '(vazio)'} ${m.ciclo ?? '∅'}`);
  assert.equal(lista[0], 'Ativa 20241');
  assert.deepEqual(lista.slice(1, 3).sort(), ['Ativa xx', 'Ativa ∅']);
  assert.equal(lista[3], 'Não concluída 20262');
  assert.deepEqual(lista.slice(4).sort(), ['(vazio) 20262', 'Cancelada 20262']);
});

test('dinheiro e datas do extrato', () => {
  assert.equal(parseMoney('R$ 1.234,56'), 1234.56);
  assert.equal(parseMoney('R$ 86,45'), 86.45);
  assert.equal(parseMoney(null), null);
  assert.equal(parseMoney('0,00'), 0);
  assert.equal(parseData('02/01/2024'), '2024-01-02');
  assert.equal(parseData('31/02/2024'), null);
  assert.equal(parseData(new Date('2026-11-26T00:00:00Z')), '2026-11-26');
});
