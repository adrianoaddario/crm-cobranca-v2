import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  senha_hash TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('admin','coordenador','atendente')),
  polos TEXT NOT NULL DEFAULT '[]',
  ativo INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS polos (id TEXT PRIMARY KEY, nome TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS importacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  arquivo TEXT, aba TEXT, usuario TEXT, criado_em TEXT NOT NULL,
  mapeamento TEXT, resumo TEXT
);
CREATE TABLE IF NOT EXISTS matriculas (
  id TEXT PRIMARY KEY,                -- Matrícula Id Consultada (identificador estável)
  aluno_nome TEXT, cpf TEXT, email TEXT, curso TEXT, unidade TEXT, modalidade TEXT,
  polo_id TEXT NOT NULL,
  situacao_original TEXT, situacao_norm TEXT, situacao_rank INTEGER NOT NULL,
  ciclo_original TEXT, ciclo TEXT, ano INTEGER, semestre INTEGER, ciclo_valido INTEGER NOT NULL,
  saldo_aberto REAL NOT NULL DEFAULT 0, qtd_abertos INTEGER NOT NULL DEFAULT 0,
  status_cobranca TEXT NOT NULL DEFAULT 'A cobrar',
  responsavel TEXT, proximo_retorno TEXT, ultimo_contato TEXT,
  revisao TEXT NOT NULL DEFAULT '[]', revisao_dispensada TEXT,
  na_ultima_importacao INTEGER NOT NULL DEFAULT 1,
  ultima_importacao_id INTEGER, atualizado_em TEXT
);
CREATE INDEX IF NOT EXISTS ix_mat_fila ON matriculas (situacao_rank, ciclo_valido DESC, ano DESC, semestre DESC);
CREATE INDEX IF NOT EXISTS ix_mat_polo ON matriculas (polo_id);
CREATE INDEX IF NOT EXISTS ix_mat_retorno ON matriculas (proximo_retorno);
CREATE TABLE IF NOT EXISTS debitos (
  id TEXT PRIMARY KEY,                -- matrícula|ID Lançamento
  matricula_id TEXT NOT NULL REFERENCES matriculas(id),
  id_lancamento TEXT, sintetico INTEGER NOT NULL DEFAULT 0,
  parcela TEXT, tipo TEXT, situacao TEXT,
  vencimento TEXT, valor REAL, desconto REAL, acrescimo REAL, valor_liquido REAL, valor_pago REAL,
  data_pagamento TEXT, link TEXT,
  valor_aberto REAL NOT NULL DEFAULT 0,
  presente INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ix_deb_mat ON debitos (matricula_id);
CREATE TABLE IF NOT EXISTS atendimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  matricula_id TEXT NOT NULL REFERENCES matriculas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('contato','sistema')),
  responsavel TEXT, data_contato TEXT, canal TEXT, resultado TEXT, observacao TEXT,
  data_retorno TEXT, status_anterior TEXT, status_novo TEXT,
  criado_por TEXT, criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_at_mat ON atendimentos (matricula_id);
`;

export function openDb(path = ':memory:') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const getMeta = (db, k) => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null;
export const setMeta = (db, k, v) =>
  db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
