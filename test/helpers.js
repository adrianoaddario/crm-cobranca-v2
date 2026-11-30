import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { lerPlanilha, mapearAutomatico, aplicarImportacao } from '../src/importer.js';
import { gerarBuffer } from '../scripts/gen-demo-xlsx.js';

export const HOJE = '2026-11-30';
process.env.CRM_TODAY = HOJE;

export function bancoDemo() {
  const db = openDb(':memory:');
  const [aba] = lerPlanilha(gerarBuffer({ hoje: HOJE }));
  const r = aplicarImportacao(db, { sheet: aba, mapa: mapearAutomatico(aba.headers), arquivo: 't.xlsx', usuario: 't' });
  const polos = db.prepare('SELECT id FROM polos ORDER BY nome').all().map((p) => p.id);
  const ins = db.prepare('INSERT INTO users (login, nome, senha_hash, perfil, polos) VALUES (?,?,?,?,?)');
  ins.run('admin', 'Admin', hashPassword('senha-teste'), 'admin', '[]');
  ins.run('coord', 'Coord', hashPassword('senha-teste'), 'coordenador', JSON.stringify([polos[0]]));
  ins.run('atend', 'Atend', hashPassword('senha-teste'), 'atendente', JSON.stringify([polos[0]]));
  ins.run('outro', 'Outro', hashPassword('senha-teste'), 'atendente', JSON.stringify([polos[1]]));
  return { db, polos, aba, import: r };
}

export async function servidor(db) {
  const srv = createApp(db).listen(0);
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const cliente = (cookie = '') => async (metodo, caminho, corpo, extra = {}) => {
    const res = await fetch(base + caminho, {
      method: metodo,
      headers: { 'x-crm': '1', cookie, ...(corpo && !Buffer.isBuffer(corpo) ? { 'content-type': 'application/json' } : {}), ...extra },
      body: corpo === undefined ? undefined : Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo),
    });
    const texto = await res.text();
    let json = null;
    try { json = JSON.parse(texto); } catch { /* resposta não-JSON */ }
    return { status: res.status, json, headers: res.headers };
  };
  const anon = cliente();
  async function login(l) {
    const r = await anon('POST', '/api/auth/login', { login: l, senha: 'senha-teste' });
    return cliente(r.headers.get('set-cookie').split(';')[0]);
  }
  return { srv, anon, login, fechar: () => srv.close() };
}
