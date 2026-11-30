import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { getMeta, setMeta } from './db.js';

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${scryptSync(pw, salt, 64).toString('base64')}`;
}

export function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const esperado = Buffer.from(h, 'base64');
  const obtido = scryptSync(pw, Buffer.from(s, 'base64'), esperado.length);
  return timingSafeEqual(esperado, obtido);
}

/** Segredo de sessão persistido no banco para sobreviver a reinícios. */
export function segredo(db) {
  let s = getMeta(db, 'session_secret');
  if (!s) { s = randomBytes(32).toString('hex'); setMeta(db, 'session_secret', s); }
  return s;
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const mac = (body, secret) => createHmac('sha256', secret).update(body).digest('base64url');

export function criarToken(uid, secret, ttlMs = 12 * 3600 * 1000) {
  const body = b64({ uid, exp: Date.now() + ttlMs });
  return `${body}.${mac(body, secret)}`;
}

export function lerToken(token, secret) {
  const [body, sig] = String(token ?? '').split('.');
  if (!body || !sig) return null;
  const esperado = Buffer.from(mac(body, secret));
  const recebido = Buffer.from(sig);
  if (esperado.length !== recebido.length || !timingSafeEqual(esperado, recebido)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

export function lerCookie(header, nome) {
  for (const parte of String(header ?? '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return null;
}

/** null = todos os polos (admin); array = só estes polos. */
export const escopoDe = (user) => (user.perfil === 'admin' ? null : JSON.parse(user.polos || '[]'));
