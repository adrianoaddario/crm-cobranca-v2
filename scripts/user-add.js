// Uso: npm run user:add -- <login> "<Nome>" <admin|coordenador|atendente> "<polo-id,polo-id>"
// A senha é lida de CRM_SENHA (evita deixar a senha no histórico do shell).
import { openDb } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

const [login, nome, perfil, polos = ''] = process.argv.slice(2);
const senha = process.env.CRM_SENHA;
if (!login || !nome || !['admin', 'coordenador', 'atendente'].includes(perfil) || !senha || senha.length < 8) {
  console.error('Uso: CRM_SENHA=<mín. 8 caracteres> npm run user:add -- <login> "<Nome>" <admin|coordenador|atendente> "<polo-id,polo-id>"');
  process.exit(1);
}
const db = openDb(process.env.CRM_DB ?? 'data/crm.db');
db.prepare(`INSERT INTO users (login, nome, senha_hash, perfil, polos) VALUES (?,?,?,?,?)
  ON CONFLICT(login) DO UPDATE SET nome=excluded.nome, senha_hash=excluded.senha_hash, perfil=excluded.perfil, polos=excluded.polos, ativo=1`)
  .run(login.toLowerCase(), nome, hashPassword(senha), perfil, JSON.stringify(polos.split(',').map((s) => s.trim()).filter(Boolean)));
console.log(`Usuário ${login} (${perfil}) salvo.`);
