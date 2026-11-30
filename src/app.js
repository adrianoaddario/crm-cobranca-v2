import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getMeta } from './db.js';
import {
  verifyPassword, segredo, criarToken, lerToken, lerCookie, escopoDe,
} from './auth.js';
import { lerPlanilha, mapearAutomatico, faltantes, resumir, aplicarImportacao, CAMPOS } from './importer.js';
import {
  SITUACOES, STATUS_COBRANCA, CANAIS, RESULTADOS, hoje, parseData, norm, soDigitos,
} from './lib/util.js';
import { randomUUID } from 'node:crypto';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const COOKIE = 'crm_sessao';

const ORDER_FILA = `m.situacao_rank ASC, m.ciclo_valido DESC, m.ano DESC, m.semestre DESC,
  saldo_vencido DESC, m.situacao_norm ASC, m.aluno_nome ASC, m.id ASC`;

const VENCIDO_SQL = `(SELECT COALESCE(SUM(d.valor_aberto),0) FROM debitos d
  WHERE d.matricula_id = m.id AND d.presente = 1 AND d.valor_aberto > 0 AND d.vencimento < ?)`;

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

export function createApp(db, { secure = false } = {}) {
  const app = express();
  const secret = segredo(db);
  const previas = new Map(); // id -> { abas, arquivo, expira }
  const tentativas = new Map(); // login -> { n, ate }
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
    });
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(express.raw({ type: 'application/octet-stream', limit: '150mb' }));

  // CSRF: toda escrita exige cabeçalho customizado (formulários cross-site não conseguem enviá-lo).
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.get('x-crm') !== '1') return res.status(403).json({ erro: 'Requisição inválida.' });
    next();
  });

  // sessão
  app.use('/api', (req, res, next) => {
    const p = lerToken(lerCookie(req.headers.cookie, COOKIE), secret);
    if (p) {
      const u = db.prepare('SELECT * FROM users WHERE id = ? AND ativo = 1').get(p.uid);
      if (u) req.user = u;
    }
    next();
  });
  const exigeLogin = (req, res, next) => (req.user ? next() : res.status(401).json({ erro: 'Sessão expirada. Entre novamente.' }));
  const exigeAdmin = (req, res, next) => (req.user?.perfil === 'admin' ? next() : res.status(403).json({ erro: 'Apenas administradores.' }));
  const publico = (u) => ({ id: u.id, login: u.login, nome: u.nome, perfil: u.perfil, polos: escopoDe(u) });

  /** Cláusula de escopo por polo: toda consulta de matrículas passa por aqui. */
  function escopo(user, alias = 'm') {
    const polos = escopoDe(user);
    if (polos === null) return { sql: '1=1', args: [] };
    if (!polos.length) return { sql: '1=0', args: [] };
    return { sql: `${alias}.polo_id IN (${polos.map(() => '?').join(',')})`, args: polos };
  }
  function matriculaVisivel(user, id) {
    const sc = escopo(user);
    const m = db.prepare(`SELECT m.* FROM matriculas m WHERE m.id = ? AND ${sc.sql}`).get(id, ...sc.args);
    if (!m) throw new HttpError(404, 'Matrícula não encontrada.');
    return m;
  }

  // ---------- autenticação ----------
  app.post('/api/auth/login', (req, res) => {
    const login = String(req.body?.login ?? '').trim().toLowerCase();
    const senha = String(req.body?.senha ?? '');
    const t = tentativas.get(login);
    if (t && t.n >= 5 && t.ate > Date.now()) return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos.' });
    const u = db.prepare('SELECT * FROM users WHERE login = ? AND ativo = 1').get(login);
    if (!u || !verifyPassword(senha, u.senha_hash)) {
      tentativas.set(login, { n: (t && t.ate > Date.now() ? t.n : 0) + 1, ate: Date.now() + 5 * 60 * 1000 });
      return res.status(401).json({ erro: 'Login ou senha incorretos.' });
    }
    tentativas.delete(login);
    res.cookie(COOKIE, criarToken(u.id, secret), { httpOnly: true, sameSite: 'strict', secure, maxAge: 12 * 3600 * 1000, path: '/' });
    res.json(publico(u));
  });
  app.post('/api/auth/logout', (req, res) => { res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true }); });
  app.get('/api/auth/me', exigeLogin, (req, res) => res.json(publico(req.user)));
  app.get('/api/auth/demo', (req, res) => {
    if (getMeta(db, 'demo') !== '1') return res.json({ demo: false });
    res.json({ demo: true, contas: JSON.parse(getMeta(db, 'demo_contas') ?? '[]') });
  });

  // ---------- metadados ----------
  app.get('/api/meta', exigeLogin, (req, res) => {
    const sc = escopo(req.user, 'm');
    const polos = db.prepare(`SELECT p.id, p.nome FROM polos p WHERE p.id IN (SELECT DISTINCT m.polo_id FROM matriculas m WHERE ${sc.sql}) ORDER BY p.nome`).all(...sc.args);
    const anos = db.prepare(`SELECT DISTINCT m.ano FROM matriculas m WHERE m.ano IS NOT NULL AND ${sc.sql} ORDER BY m.ano DESC`).all(...sc.args).map((r) => r.ano);
    res.json({
      hoje: hoje(), polos, anos, situacoes: SITUACOES, status: STATUS_COBRANCA, canais: CANAIS, resultados: RESULTADOS,
      ultimaImportacao: db.prepare('SELECT id, arquivo, criado_em FROM importacoes ORDER BY id DESC LIMIT 1').get() ?? null,
    });
  });

  // ---------- fila ----------
  function filtrosFila(req) {
    const q = req.query;
    const sc = escopo(req.user);
    const where = [sc.sql, 'm.na_ultima_importacao = 1'];
    const args = [...sc.args];
    if (q.polo) { where.push('m.polo_id = ?'); args.push(String(q.polo)); }
    if (q.situacao === '__outras') where.push('m.situacao_rank = 99');
    else if (q.situacao) {
      if (!SITUACOES.some((s) => norm(s) === norm(q.situacao))) throw new HttpError(400, 'Situação inválida.');
      where.push('m.situacao_norm = ?'); args.push(norm(q.situacao));
    }
    if (q.ano) { where.push('m.ano = ?'); args.push(Number(q.ano)); }
    if (q.semestre) { where.push('m.semestre = ?'); args.push(Number(q.semestre)); }
    if (q.status) {
      if (!STATUS_COBRANCA.includes(q.status)) throw new HttpError(400, 'Status inválido.');
      where.push('m.status_cobranca = ?'); args.push(q.status);
    }
    if (q.revisao === '1') where.push(`m.revisao != '[]' AND IFNULL(m.revisao_dispensada,'') != m.revisao`);
    if (q.q) {
      const t = String(q.q).trim();
      const d = soDigitos(t);
      const like = `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(`(m.aluno_nome LIKE ? ESCAPE '\\' OR m.id = ?${d.length >= 3 ? ` OR m.cpf LIKE ?` : ''})`);
      args.push(like, t);
      if (d.length >= 3) args.push(`%${d}%`);
    }
    const saldo = q.saldo ?? 'vencido';
    const h = hoje();
    if (saldo === 'vencido') {
      where.push(`EXISTS (SELECT 1 FROM debitos d WHERE d.matricula_id = m.id AND d.presente = 1 AND d.valor_aberto > 0 AND d.vencimento < ?)`);
      args.push(h);
    } else if (saldo === 'aberto') where.push('m.saldo_aberto > 0');
    return { where: where.join(' AND '), args, h };
  }

  const linhaFila = (r, polos, user) => ({
    id: r.id, aluno: r.aluno_nome, cpf: mascararCpf(r.cpf, user), polo: polos.get(r.polo_id) ?? r.polo_id, polo_id: r.polo_id,
    curso: r.curso, situacao: r.situacao_original || null, situacao_rank: r.situacao_rank, fora_da_lista: r.situacao_rank === 99,
    ciclo: r.ciclo, ciclo_original: r.ciclo_original, ciclo_valido: !!r.ciclo_valido, ano: r.ano, semestre: r.semestre,
    saldo_aberto: r.saldo_aberto, saldo_vencido: r.saldo_vencido, qtd_abertos: r.qtd_abertos,
    status: r.status_cobranca, responsavel: r.responsavel, proximo_retorno: r.proximo_retorno, ultimo_contato: r.ultimo_contato,
    revisao: revisaoAtiva(r),
  });
  const revisaoAtiva = (r) => (r.revisao_dispensada === r.revisao ? [] : JSON.parse(r.revisao));
  const mascararCpf = (cpf, user) => {
    const d = soDigitos(cpf);
    if (d.length !== 11) return cpf ?? null;
    return user.perfil === 'atendente' ? `***.***.${d.slice(6, 9)}-${d.slice(9)}` : `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  };
  const mapaPolos = () => new Map(db.prepare('SELECT id, nome FROM polos').all().map((p) => [p.id, p.nome]));

  app.get('/api/fila', exigeLogin, (req, res) => {
    const f = filtrosFila(req);
    const limite = Math.min(Math.max(Number(req.query.limite) || 50, 1), 200);
    const pagina = Math.max(Number(req.query.pagina) || 1, 1);
    const rows = db.prepare(`SELECT m.*, ${VENCIDO_SQL} AS saldo_vencido FROM matriculas m WHERE ${f.where}
      ORDER BY ${ORDER_FILA} LIMIT ? OFFSET ?`).all(f.h, ...f.args, limite, (pagina - 1) * limite);
    const tot = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(m.saldo_aberto),0) AS saldo FROM matriculas m WHERE ${f.where}`).get(...f.args);
    const polos = mapaPolos();
    res.json({
      total: tot.n, saldo_total: tot.saldo, pagina, limite, hoje: f.h,
      linhas: rows.map((r, i) => ({ posicao: (pagina - 1) * limite + i + 1, ...linhaFila(r, polos, req.user) })),
    });
  });

  // ---------- retornos ----------
  app.get('/api/retornos', exigeLogin, (req, res) => {
    const sc = escopo(req.user);
    const h = hoje();
    const where = [sc.sql, 'm.na_ultima_importacao = 1', `m.proximo_retorno IS NOT NULL`, `m.status_cobranca != 'Quitado'`, 'm.proximo_retorno <= ?'];
    const args = [...sc.args, h];
    if (req.query.meus === '1') { where.push('m.responsavel = ?'); args.push(req.user.nome); }
    const rows = db.prepare(`SELECT m.*, ${VENCIDO_SQL} AS saldo_vencido FROM matriculas m WHERE ${where.join(' AND ')} ORDER BY ${ORDER_FILA}`).all(h, ...args);
    const polos = mapaPolos();
    const todas = rows.map((r, i) => ({ posicao: i + 1, ...linhaFila(r, polos, req.user) }));
    res.json({
      hoje: h,
      vencidos: todas.filter((r) => r.proximo_retorno < h),
      hoje_lista: todas.filter((r) => r.proximo_retorno === h),
    });
  });

  // ---------- matrícula ----------
  app.get('/api/matriculas/:id', exigeLogin, (req, res) => {
    const m = matriculaVisivel(req.user, req.params.id);
    const h = hoje();
    const debitos = db.prepare(`SELECT * FROM debitos WHERE matricula_id = ? AND presente = 1 ORDER BY vencimento ASC, parcela ASC`).all(m.id)
      .map((d) => ({ ...d, vencido: d.valor_aberto > 0 && d.vencimento !== null && d.vencimento < h, em_aberto: d.valor_aberto > 0 }));
    const atendimentos = db.prepare('SELECT * FROM atendimentos WHERE matricula_id = ? ORDER BY COALESCE(data_contato, substr(criado_em,1,10)) DESC, id DESC').all(m.id);
    const outras = m.cpf ? db.prepare(`SELECT m.id, m.curso, m.situacao_original, m.ciclo FROM matriculas m WHERE m.cpf = ? AND m.id != ? AND ${escopo(req.user).sql}`)
      .all(m.cpf, m.id, ...escopo(req.user).args) : [];
    res.json({
      ...linhaFila({ ...m, saldo_vencido: debitos.reduce((s, d) => s + (d.vencido ? d.valor_aberto : 0), 0) }, mapaPolos(), req.user),
      email: m.email, modalidade: m.modalidade, unidade: m.unidade, outras_matriculas: outras,
      debitos, atendimentos,
      pode_dispensar_revisao: req.user.perfil !== 'atendente',
    });
  });

  function recalcularCobranca(id) {
    const ult = db.prepare(`SELECT data_contato, data_retorno FROM atendimentos WHERE matricula_id = ? AND tipo = 'contato'
      ORDER BY data_contato DESC, id DESC LIMIT 1`).get(id);
    db.prepare('UPDATE matriculas SET proximo_retorno = ?, ultimo_contato = ? WHERE id = ?').run(ult?.data_retorno ?? null, ult?.data_contato ?? null, id);
  }

  app.post('/api/matriculas/:id/atendimentos', exigeLogin, (req, res) => {
    const m = matriculaVisivel(req.user, req.params.id);
    const b = req.body ?? {};
    const responsavel = String(b.responsavel ?? '').trim();
    const contato = parseData(b.data_contato);
    const retorno = b.data_retorno ? parseData(b.data_retorno) : null;
    const h = hoje();
    if (!responsavel || responsavel.length > 80) throw new HttpError(400, 'Informe o responsável (até 80 caracteres).');
    if (!contato) throw new HttpError(400, 'Data do contato inválida.');
    if (contato > h) throw new HttpError(400, 'A data do contato não pode ser futura.');
    if (b.data_retorno && !retorno) throw new HttpError(400, 'Data de retorno inválida.');
    if (retorno && retorno < contato) throw new HttpError(400, 'O retorno não pode ser anterior ao contato.');
    if (!CANAIS.includes(b.canal)) throw new HttpError(400, 'Canal inválido.');
    if (!RESULTADOS.includes(b.resultado)) throw new HttpError(400, 'Resultado inválido.');
    const obs = String(b.observacao ?? '').trim();
    if (obs.length > 2000) throw new HttpError(400, 'Observação muito longa (máx. 2000).');
    const novo = b.status_cobranca ?? m.status_cobranca;
    if (!STATUS_COBRANCA.includes(novo)) throw new HttpError(400, 'Status inválido.');

    const agora = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT INTO atendimentos (matricula_id, tipo, responsavel, data_contato, canal, resultado, observacao, data_retorno,
        status_anterior, status_novo, criado_por, criado_em) VALUES (?, 'contato', ?,?,?,?,?,?,?,?,?,?)`)
        .run(m.id, responsavel, contato, b.canal, b.resultado, obs || null, retorno, m.status_cobranca, novo, req.user.nome, agora);
      db.prepare('UPDATE matriculas SET status_cobranca = ?, responsavel = ? WHERE id = ?').run(novo, responsavel, m.id);
      recalcularCobranca(m.id);
      if (novo === 'Quitado') db.prepare('UPDATE matriculas SET proximo_retorno = NULL WHERE id = ?').run(m.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.status(201).json({ ok: true });
  });

  app.patch('/api/matriculas/:id', exigeLogin, (req, res) => {
    const m = matriculaVisivel(req.user, req.params.id);
    const { status_cobranca: st, responsavel } = req.body ?? {};
    if (st !== undefined) {
      if (!STATUS_COBRANCA.includes(st)) throw new HttpError(400, 'Status inválido.');
      if (st !== m.status_cobranca) {
        db.prepare('UPDATE matriculas SET status_cobranca = ? WHERE id = ?').run(st, m.id);
        if (st === 'Quitado') db.prepare('UPDATE matriculas SET proximo_retorno = NULL WHERE id = ?').run(m.id);
        db.prepare(`INSERT INTO atendimentos (matricula_id, tipo, responsavel, observacao, status_anterior, status_novo, criado_por, criado_em)
          VALUES (?, 'sistema', ?, 'Status da cobrança alterado', ?, ?, ?, ?)`).run(m.id, req.user.nome, m.status_cobranca, st, req.user.nome, new Date().toISOString());
      }
    }
    if (responsavel !== undefined) {
      const r = String(responsavel).trim();
      if (r.length > 80) throw new HttpError(400, 'Responsável muito longo.');
      db.prepare('UPDATE matriculas SET responsavel = ? WHERE id = ?').run(r || null, m.id);
    }
    res.json({ ok: true });
  });

  app.post('/api/matriculas/:id/revisao/dispensar', exigeLogin, (req, res) => {
    if (req.user.perfil === 'atendente') throw new HttpError(403, 'Apenas coordenação e administração dispensam revisões.');
    const m = matriculaVisivel(req.user, req.params.id);
    db.prepare('UPDATE matriculas SET revisao_dispensada = revisao WHERE id = ?').run(m.id);
    res.json({ ok: true });
  });

  // ---------- importação (admin) ----------
  const limparPrevias = () => { for (const [k, v] of previas) if (v.expira < Date.now()) previas.delete(k); };

  const descreverAba = (a) => {
    const mapa = mapearAutomatico(a.headers);
    return { nome: a.name, linhaCabecalho: a.headerRow + 1, cabecalhos: a.headers, linhas: a.rows.length, mapa, faltantes: faltantes(mapa) };
  };

  app.post('/api/import/upload', exigeLogin, exigeAdmin, (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Envie o arquivo .xlsx.');
    const b = req.body;
    const ehXlsx = b[0] === 0x50 && b[1] === 0x4b; // zip (.xlsx)
    const ehXls = b[0] === 0xd0 && b[1] === 0xcf; // OLE (.xls)
    if (!ehXlsx && !ehXls) throw new HttpError(400, 'Arquivo inválido: envie uma planilha Excel (.xlsx).');
    let abas;
    try { abas = lerPlanilha(req.body); } catch { throw new HttpError(400, 'Não foi possível ler o arquivo. Ele é um .xlsx válido?'); }
    if (!abas.length) throw new HttpError(400, 'A planilha não tem abas.');
    limparPrevias();
    const id = randomUUID();
    const arquivo = decodeURIComponent(req.get('x-filename') ?? 'planilha.xlsx').slice(0, 200);
    previas.set(id, { abas, arquivo, expira: Date.now() + 30 * 60 * 1000 });
    const descricao = abas.map(descreverAba);
    const melhor = descricao.reduce((a, b) => (CAMPOS.length - b.faltantes.length > CAMPOS.length - a.faltantes.length || (b.faltantes.length === a.faltantes.length && b.linhas > a.linhas) ? b : a));
    res.json({
      id, arquivo, abas: descricao, abaSugerida: melhor.nome,
      campos: CAMPOS.map(({ key, label, obrigatorio, grupo }) => ({ key, label, obrigatorio: !!obrigatorio, grupo })),
    });
  });

  function previaOuErro(id, nomeAba, mapa) {
    const p = previas.get(id);
    if (!p || p.expira < Date.now()) throw new HttpError(410, 'A prévia expirou. Envie a planilha novamente.');
    const aba = p.abas.find((a) => a.name === nomeAba);
    if (!aba) throw new HttpError(400, 'Aba inexistente.');
    for (const [k, v] of Object.entries(mapa ?? {})) {
      if (!CAMPOS.some((c) => c.key === k)) throw new HttpError(400, `Campo desconhecido: ${k}`);
      if (v !== null && !(Number.isInteger(v) && v >= 0 && v < aba.headers.length)) throw new HttpError(400, `Coluna inválida para ${k}.`);
    }
    return { p, aba };
  }

  app.post('/api/import/:id/preview', exigeLogin, exigeAdmin, (req, res) => {
    const { aba, mapa } = { ...previaOuErro(req.params.id, req.body?.aba, req.body?.mapa), mapa: req.body?.mapa };
    res.json({ faltantes: faltantes(mapa), resumo: resumir(aba, mapa), amostra: aba.rows.slice(0, 3) });
  });

  app.post('/api/import/:id/apply', exigeLogin, exigeAdmin, (req, res) => {
    const { p, aba } = previaOuErro(req.params.id, req.body?.aba, req.body?.mapa);
    const falta = faltantes(req.body.mapa ?? {});
    if (falta.length) throw new HttpError(400, `Mapeamento incompleto: ${falta.join(', ')}.`);
    const r = aplicarImportacao(db, { sheet: aba, mapa: req.body.mapa, arquivo: p.arquivo, usuario: req.user.nome });
    previas.delete(req.params.id);
    res.json(r);
  });

  app.get('/api/importacoes', exigeLogin, exigeAdmin, (req, res) => {
    res.json(db.prepare('SELECT id, arquivo, aba, usuario, criado_em, resumo FROM importacoes ORDER BY id DESC LIMIT 20').all()
      .map((i) => ({ ...i, resumo: JSON.parse(i.resumo ?? '{}') })));
  });

  // ---------- estáticos e erros ----------
  app.use('/api', (req, res) => res.status(404).json({ erro: 'Rota inexistente.' }));
  app.use(express.static(PUBLIC, { extensions: ['html'] }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof HttpError) return res.status(err.status).json({ erro: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ erro: 'Arquivo grande demais.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.' });
    console.error(err);
    res.status(500).json({ erro: 'Erro interno.' });
  });
  return app;
}
