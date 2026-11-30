import test from 'node:test';
import assert from 'node:assert/strict';
import { bancoDemo, servidor } from './helpers.js';
import { gerarBuffer } from '../scripts/gen-demo-xlsx.js';

async function tudo(api, qs = '') {
  const out = [];
  for (let pagina = 1; ; pagina++) {
    const { json } = await api('GET', `/api/fila?saldo=todos&limite=200&pagina=${pagina}&${qs}`);
    out.push(...json.linhas);
    if (out.length >= json.total) return out;
  }
}

async function ambiente() {
  const ctx = bancoDemo();
  const s = await servidor(ctx.db);
  return { ...ctx, ...s };
}

test('exige login e cabeçalho anti-CSRF', async (t) => {
  const { anon, srv, fechar } = await ambiente(); t.after(fechar);
  assert.equal((await anon('GET', '/api/fila')).status, 401);
  const semHeader = await fetch(`http://127.0.0.1:${srv.address().port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(semHeader.status, 403);
  assert.equal((await anon('POST', '/api/auth/login', { login: 'admin', senha: 'errada' })).status, 401);
});

test('fila respeita a ordem do prompt via API', async (t) => {
  const { login, fechar } = await ambiente(); t.after(fechar);
  const api = await login('admin');
  const l = await tudo(api);
  const ord = l.map((x) => `${x.situacao_rank}`);
  assert.deepEqual([...ord].sort((a, b) => a - b), ord, 'situação nunca regride');
  const ativas = l.filter((x) => x.situacao === 'Ativa' && x.ciclo_valido);
  const chaves = ativas.map((x) => x.ano * 10 + x.semestre);
  assert.deepEqual([...chaves].sort((a, b) => b - a), chaves, 'ano ↓ depois semestre ↓');
  const pos = (n) => l.findIndex((x) => x.aluno === n);
  assert.ok(pos('Caso Ativa Antiga') < pos('Caso Pre Recente'), 'Ativa 20251 antes de Pré-confirmada 20262');
  assert.ok(pos('Caso Ativa 2o Sem') < pos('Caso Ativa 1o Sem'));
  const ultimaAtivaValida = Math.max(...l.map((x, i) => (x.situacao === 'Ativa' && x.ciclo_valido ? i : -1)));
  assert.ok(pos('Caso Ciclo Ausente') > ultimaAtivaValida, 'ciclo ausente no fim do grupo');
  assert.ok(pos('Caso Ciclo Invalido') > ultimaAtivaValida);
  assert.ok(pos('Caso Ciclo Ausente') < l.findIndex((x) => x.situacao === 'Pré-confirmada'), 'mas ainda dentro do grupo Ativa');
  const ultimaConhecida = l.findLastIndex((y) => !y.fora_da_lista);
  assert.ok(l.filter((x) => x.fora_da_lista).every((x) => l.indexOf(x) > ultimaConhecida), 'fora da lista só no fim');
  assert.ok(l.find((x) => x.aluno === 'Caso Cancelada').revisao.length > 0);
});

test('perfil e polo: ninguém vê ou altera fora do seu escopo', async (t) => {
  const { login, polos, db, fechar } = await ambiente(); t.after(fechar);
  const atend = await login('atend');
  const { json } = await atend('GET', '/api/fila?saldo=todos&limite=200');
  assert.ok(json.total > 0);
  assert.ok(json.linhas.every((x) => x.polo_id === polos[0]));
  assert.equal((await atend('GET', `/api/fila?polo=${polos[1]}&saldo=todos`)).json.total, 0, 'filtro de outro polo não vaza');
  const meta = (await atend('GET', '/api/meta')).json;
  assert.deepEqual(meta.polos.map((p) => p.id), [polos[0]]);
  const alheia = db.prepare('SELECT id FROM matriculas WHERE polo_id = ? LIMIT 1').get(polos[1]).id;
  assert.equal((await atend('GET', `/api/matriculas/${alheia}`)).status, 404);
  assert.equal((await atend('PATCH', `/api/matriculas/${alheia}`, { status_cobranca: 'Quitado' })).status, 404);
  assert.equal((await atend('POST', `/api/matriculas/${alheia}/atendimentos`, {})).status, 404);
  assert.equal((await atend('GET', '/api/importacoes')).status, 403);
  assert.equal((await atend('POST', '/api/import/upload', gerarBuffer({}), { 'content-type': 'application/octet-stream' })).status, 403);
  const admin = await login('admin');
  assert.ok((await admin('GET', '/api/fila?saldo=todos')).json.total > json.total);
  assert.equal((await admin('GET', '/api/meta')).json.polos.length, polos.length);
});

test('CPF é mascarado para atendente', async (t) => {
  const { login, fechar } = await ambiente(); t.after(fechar);
  const a = (await (await login('atend'))('GET', '/api/fila?saldo=todos&limite=5')).json.linhas[0].cpf;
  const c = (await (await login('coord'))('GET', '/api/fila?saldo=todos&limite=5')).json.linhas[0].cpf;
  assert.match(a, /^\*\*\*\.\*\*\*\.\d{3}-\d{2}$/);
  assert.match(c, /^\d{3}\.\d{3}\.\d{3}-\d{2}$/);
});

test('detalhe lista débitos e outras matrículas do mesmo aluno', async (t) => {
  const { login, db, fechar } = await ambiente(); t.after(fechar);
  const api = await login('admin');
  const id = db.prepare("SELECT id FROM matriculas WHERE aluno_nome='Caso Dupla Matricula' AND curso='Pedagogia'").get().id;
  const { json } = await api('GET', `/api/matriculas/${id}`);
  assert.equal(json.outras_matriculas.length, 1);
  assert.ok(json.debitos.length >= 5);
  const d = json.debitos[0];
  for (const k of ['vencimento', 'valor', 'situacao', 'valor_aberto', 'vencido']) assert.ok(k in d, k);
});

const corpo = (o = {}) => ({ responsavel: 'Atend', data_contato: '2026-11-30', canal: 'WhatsApp', resultado: 'Promessa de pagamento', observacao: 'ok', data_retorno: '2026-12-03', status_cobranca: 'Retorno agendado', ...o });

test('registrar atendimento: validações e efeitos', async (t) => {
  const { login, db, fechar } = await ambiente(); t.after(fechar);
  const api = await login('atend');
  const id = db.prepare("SELECT id FROM matriculas WHERE aluno_nome='Caso Ativa Antiga'").get().id;
  const url = `/api/matriculas/${id}/atendimentos`;
  assert.equal((await api('POST', url, corpo({ data_contato: '2026-12-15' }))).status, 400, 'contato futuro');
  assert.equal((await api('POST', url, corpo({ data_retorno: '2026-11-01' }))).status, 400, 'retorno antes do contato');
  assert.equal((await api('POST', url, corpo({ canal: 'Pombo' }))).status, 400);
  assert.equal((await api('POST', url, corpo({ status_cobranca: 'Inventado' }))).status, 400);
  assert.equal((await api('POST', url, corpo({ responsavel: ' ' }))).status, 400);
  assert.equal((await api('POST', url, corpo())).status, 201);
  const d = (await api('GET', `/api/matriculas/${id}`)).json;
  assert.equal(d.status, 'Retorno agendado');
  assert.equal(d.proximo_retorno, '2026-12-03');
  assert.equal(d.responsavel, 'Atend');
  assert.equal(d.atendimentos.filter((a) => a.tipo === 'contato').length, 1);
  assert.equal((await api('POST', url, corpo({ status_cobranca: 'Quitado', data_retorno: '2026-12-10' }))).status, 201);
  assert.equal((await api('GET', `/api/matriculas/${id}`)).json.proximo_retorno, null, 'quitado limpa o retorno');
  assert.equal((await api('PATCH', `/api/matriculas/${id}`, { status_cobranca: 'A cobrar' })).status, 200);
  assert.equal((await api('GET', `/api/matriculas/${id}`)).json.status, 'A cobrar');
});

test('retornos: vencidos e de hoje, na ordem da fila, só do escopo', async (t) => {
  const { login, db, fechar } = await ambiente(); t.after(fechar);
  const api = await login('atend');
  const ids = ['Caso Ativa Antiga', 'Caso Pre Recente', 'Caso Ativa 2o Sem', 'Caso Ativa 1o Sem'].map((n) => db.prepare('SELECT id FROM matriculas WHERE aluno_nome=?').get(n).id);
  const retornos = ['2026-11-25', '2026-11-30', '2026-11-30', '2026-12-02'];
  for (const [i, id] of ids.entries()) {
    assert.equal((await api('POST', `/api/matriculas/${id}/atendimentos`, corpo({ data_contato: '2026-11-20', data_retorno: retornos[i] }))).status, 201);
  }
  const { json } = await api('GET', '/api/retornos');
  assert.deepEqual(json.vencidos.map((x) => x.aluno), ['Caso Ativa Antiga']);
  assert.deepEqual(json.hoje_lista.map((x) => x.aluno), ['Caso Ativa 2o Sem', 'Caso Pre Recente'], 'ordem: situação/ciclo, não data');
  assert.ok(!JSON.stringify(json).includes('Caso Ativa 1o Sem'), 'futuro não aparece');
  const outro = await login('outro');
  const o = (await outro('GET', '/api/retornos')).json;
  assert.equal(o.vencidos.length + o.hoje_lista.length, 0);
  assert.equal((await api('GET', '/api/retornos?meus=1')).json.vencidos.length, 1);
});

test('filtros: situação, ano, semestre, status, busca', async (t) => {
  const { login, fechar } = await ambiente(); t.after(fechar);
  const api = await login('admin');
  const f = async (qs) => (await api('GET', `/api/fila?saldo=todos&limite=200&${qs}`)).json.linhas;
  assert.ok((await f('situacao=Ativa')).every((x) => x.situacao === 'Ativa'));
  assert.ok((await f('situacao=ativa')).length > 0, 'insensível a caixa');
  assert.ok((await f('ano=2026&semestre=2')).every((x) => x.ciclo === '20262'));
  assert.ok((await f('status=Quitado')).every((x) => x.status === 'Quitado'));
  assert.ok((await f('situacao=__outras')).every((x) => x.fora_da_lista));
  assert.equal((await f('q=Caso%20Dupla')).length, 2);
  assert.equal((await f("q=%25")).length, 0, 'curinga LIKE é escapado');
  assert.equal((await api('GET', '/api/fila?situacao=XYZ')).status, 400);
  assert.ok((await f('revisao=1')).every((x) => x.revisao.length > 0));
});

test('importação via API: upload → prévia → aplicar (só admin)', async (t) => {
  const { login, fechar } = await ambiente(); t.after(fechar);
  const api = await login('admin');
  const up = await api('POST', '/api/import/upload', gerarBuffer({ hoje: '2026-11-30', seed: 7 }), { 'content-type': 'application/octet-stream', 'x-filename': 'extrato.xlsx' });
  assert.equal(up.status, 200);
  const aba = up.json.abas[0];
  assert.equal(aba.cabecalhos.length, 40);
  assert.deepEqual(aba.faltantes, []);
  const pv = await api('POST', `/api/import/${up.json.id}/preview`, { aba: aba.nome, mapa: aba.mapa });
  assert.equal(pv.status, 200);
  assert.ok(pv.json.resumo.situacoes.length >= 5);
  const ruim = await api('POST', `/api/import/${up.json.id}/apply`, { aba: aba.nome, mapa: { ...aba.mapa, ciclo: null } });
  assert.equal(ruim.status, 400);
  assert.match(ruim.json.erro, /Ciclo Matrícula/);
  const ok = await api('POST', `/api/import/${up.json.id}/apply`, { aba: aba.nome, mapa: aba.mapa });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.novas, 0);
  assert.equal((await api('POST', '/api/import/upload', Buffer.from('lixo'), { 'content-type': 'application/octet-stream' })).status, 400);
});
