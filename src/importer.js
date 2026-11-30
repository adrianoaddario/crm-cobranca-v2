import XLSX from 'xlsx';
import { createHash } from 'node:crypto';
import { tx } from './db.js';
import {
  norm, parseCiclo, rankSituacao, parseMoney, parseData, slug, SITUACOES, RANK_FORA_DA_LISTA,
} from './lib/util.js';

/**
 * Campos do CRM e os cabeçalhos aceitos (comparação exata após normalização,
 * para "Matricula Origem" nunca ser confundida com "Matrícula Id Consultada").
 */
export const CAMPOS = [
  { key: 'matricula_id', label: 'Matrícula (identificador estável)', obrigatorio: true, grupo: 'matricula',
    aliases: ['matricula id consultada', 'aluno matricula', 'matricula id'] },
  { key: 'situacao', label: 'Situação da Matrícula', obrigatorio: true, grupo: 'ordenacao',
    aliases: ['situacao da matricula', 'situacao matricula'] },
  { key: 'ciclo', label: 'Ciclo Matrícula', obrigatorio: true, grupo: 'ordenacao', aliases: ['ciclo matricula'] },
  { key: 'polo', label: 'Polo', obrigatorio: true, grupo: 'matricula', aliases: ['polo'] },
  { key: 'aluno_nome', label: 'Aluno', obrigatorio: true, grupo: 'matricula', aliases: ['aluno nome', 'nome do aluno'] },
  { key: 'curso', label: 'Curso', grupo: 'matricula', aliases: ['curso'] },
  { key: 'unidade', label: 'Unidade', grupo: 'matricula', aliases: ['nome unidade base'] },
  { key: 'modalidade', label: 'Modalidade', grupo: 'matricula', aliases: ['modalidade'] },
  { key: 'cpf', label: 'CPF', grupo: 'matricula', aliases: ['cpf'] },
  { key: 'email', label: 'E-mail', grupo: 'matricula', aliases: ['e-mail', 'email'] },
  { key: 'deb_id', label: 'ID Lançamento', grupo: 'debito', aliases: ['id lancamento'] },
  { key: 'deb_parcela', label: 'Parcela', grupo: 'debito', aliases: ['parcela'] },
  { key: 'deb_tipo', label: 'Tipo', grupo: 'debito', aliases: ['tipo'] },
  { key: 'deb_situacao', label: 'Situação Lançamento', grupo: 'debito', aliases: ['situacao lancamento'] },
  { key: 'deb_venc', label: 'Data Vencimento', grupo: 'debito', aliases: ['data vencimento'] },
  { key: 'deb_valor', label: 'Valor', grupo: 'debito', aliases: ['valor'] },
  { key: 'deb_desconto', label: 'Desconto', grupo: 'debito', aliases: ['desconto'] },
  { key: 'deb_acrescimo', label: 'Acréscimo', grupo: 'debito', aliases: ['acrescimo'] },
  { key: 'deb_liquido', label: 'Valor Líquido', grupo: 'debito', aliases: ['valor liquido'] },
  { key: 'deb_pago', label: 'Valor Pago', grupo: 'debito', aliases: ['valor pago'] },
  { key: 'deb_data_pag', label: 'Data Pagamento', grupo: 'debito', aliases: ['data pagamento'] },
  { key: 'deb_link', label: 'Link Detalhe Lançamento', grupo: 'debito', aliases: ['link detalhe lancamento'] },
];

const SITUACOES_ABERTAS = new Set(['pendente', 'em aberta']);

/** Lê o arquivo e devolve as abas como matrizes (sem interpretar nada ainda). */
export function lerPlanilha(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, dense: true });
  return wb.SheetNames.map((name) => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, raw: true, blankrows: false });
    const headerRow = detectarCabecalho(rows);
    const headers = (rows[headerRow] ?? []).map((h) => (h === null ? '' : String(h).trim()));
    return { name, headerRow, headers, rows: rows.slice(headerRow + 1) };
  });
}

function detectarCabecalho(rows) {
  const conhecidos = new Set(CAMPOS.flatMap((c) => c.aliases));
  let melhor = 0;
  let melhorScore = -1;
  rows.slice(0, 15).forEach((r, i) => {
    const score = r.filter((c) => typeof c === 'string' && conhecidos.has(norm(c))).length;
    if (score > melhorScore) { melhorScore = score; melhor = i; }
  });
  return melhor;
}

/** Mapeamento automático campo -> índice da coluna (ou null). */
export function mapearAutomatico(headers) {
  const idx = new Map();
  headers.forEach((h, i) => { const n = norm(h); if (!idx.has(n)) idx.set(n, i); });
  const mapa = {};
  for (const c of CAMPOS) {
    const hit = c.aliases.find((a) => idx.has(a));
    mapa[c.key] = hit ? idx.get(hit) : null;
  }
  return mapa;
}

export const faltantes = (mapa) => CAMPOS.filter((c) => c.obrigatorio && (mapa?.[c.key] ?? null) === null).map((c) => c.label);

const cel = (row, mapa, key) => {
  const i = mapa[key];
  if (i === null || i === undefined) return null;
  const v = row[i];
  if (v === null || v === undefined) return null;
  return typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v;
};
const txt = (v) => (v === null || v === undefined ? null : String(v).trim());
const idTxt = (v) => (v === null ? null : typeof v === 'number' ? String(Math.trunc(v)) : String(v).trim());

/** Resumo exibido na prévia: o que existe nas colunas que governam a fila e o que exigirá revisão. */
export function resumir(sheet, mapa) {
  const contSit = new Map();
  const contCiclo = new Map();
  const matriculas = new Set();
  const polos = new Set();
  let semMatricula = 0;
  const vistos = new Map();
  let idsRepetidos = 0;
  for (const row of sheet.rows) {
    const mid = idTxt(cel(row, mapa, 'matricula_id'));
    if (!mid) { semMatricula++; continue; }
    matriculas.add(mid);
    const sit = txt(cel(row, mapa, 'situacao')) ?? '';
    contSit.set(sit, (contSit.get(sit) ?? 0) + 1);
    const cic = cel(row, mapa, 'ciclo');
    const k = cic === null ? '' : String(cic);
    contCiclo.set(k, (contCiclo.get(k) ?? 0) + 1);
    polos.add(txt(cel(row, mapa, 'polo')) ?? '');
    const did = idTxt(cel(row, mapa, 'deb_id'));
    if (did) { const key = `${mid}|${did}`; if (vistos.has(key)) idsRepetidos++; vistos.set(key, 1); }
  }
  return {
    linhas: sheet.rows.length,
    matriculas: matriculas.size,
    polos: polos.size,
    linhasSemMatricula: semMatricula,
    lancamentosRepetidos: idsRepetidos,
    situacoes: [...contSit].map(([valor, linhas]) => ({ valor, linhas, naLista: rankSituacao(valor).conhecida }))
      .sort((a, b) => b.linhas - a.linhas),
    ciclos: [...contCiclo].map(([valor, linhas]) => ({ valor, linhas, valido: parseCiclo(valor === '' ? null : valor).valido }))
      .sort((a, b) => String(b.valor).localeCompare(String(a.valor))),
  };
}

const hashCurto = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

function valorAberto(situacao, liquido, valor, pago) {
  const n = norm(situacao);
  const base = liquido ?? valor ?? 0;
  if (SITUACOES_ABERTAS.has(n)) return Math.max(base, 0);
  if (n === 'recebida a menor' && liquido !== null && pago !== null) return Math.max(liquido - pago, 0) > 0.005 ? liquido - pago : 0;
  return 0;
}

/**
 * Aplica a importação. Chaves estáveis: matrícula = "Matrícula Id Consultada";
 * débito = matrícula|ID Lançamento. Reimportar atualiza dados e débitos, mas nunca
 * apaga atendimentos nem o status/responsável/retorno da cobrança.
 */
export function aplicarImportacao(db, { sheet, mapa, arquivo, usuario, agora = new Date().toISOString() }) {
  const ausentes = faltantes(mapa);
  if (ausentes.length) throw new Error(`Mapeamento incompleto: ${ausentes.join(', ')}`);

  // 1) agrupa linhas por matrícula
  const grupos = new Map();
  let semMatricula = 0;
  for (const row of sheet.rows) {
    const mid = idTxt(cel(row, mapa, 'matricula_id'));
    if (!mid) { semMatricula++; continue; }
    if (!grupos.has(mid)) grupos.set(mid, []);
    grupos.get(mid).push(row);
  }

  const resumo = {
    linhas: sheet.rows.length, matriculas: grupos.size, novas: 0, atualizadas: 0, debitos: 0,
    linhasSemMatricula: semMatricula, lancamentosDuplicadosIdenticos: 0, comRevisao: 0,
    mudancasDeSituacao: 0, quitadasPorSaldoZero: 0, reabertas: 0, ausentesNaPlanilha: 0,
  };

  // 2) quais IDs de lançamento aparecem em mais de uma matrícula (ambiguidade)
  const donos = new Map();
  for (const [mid, rows] of grupos) {
    for (const r of rows) {
      const d = idTxt(cel(r, mapa, 'deb_id'));
      if (!d) continue;
      if (!donos.has(d)) donos.set(d, new Set());
      donos.get(d).add(mid);
    }
  }

  return tx(db, () => {
    const imp = db.prepare('INSERT INTO importacoes (arquivo, aba, usuario, criado_em, mapeamento) VALUES (?,?,?,?,?)')
      .run(arquivo ?? null, sheet.name, usuario ?? null, agora, JSON.stringify(mapa));
    const impId = Number(imp.lastInsertRowid);

    db.exec('UPDATE matriculas SET na_ultima_importacao = 0');
    db.exec('UPDATE debitos SET presente = 0');

    const getMat = db.prepare('SELECT * FROM matriculas WHERE id = ?');
    const upPolo = db.prepare('INSERT INTO polos (id, nome) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET nome = excluded.nome');
    const insMat = db.prepare(`INSERT INTO matriculas
      (id, aluno_nome, cpf, email, curso, unidade, modalidade, polo_id, situacao_original, situacao_norm, situacao_rank,
       ciclo_original, ciclo, ano, semestre, ciclo_valido, saldo_aberto, qtd_abertos, status_cobranca, revisao,
       na_ultima_importacao, ultima_importacao_id, atualizado_em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`);
    const updMat = db.prepare(`UPDATE matriculas SET aluno_nome=?, cpf=?, email=?, curso=?, unidade=?, modalidade=?, polo_id=?,
       situacao_original=?, situacao_norm=?, situacao_rank=?, ciclo_original=?, ciclo=?, ano=?, semestre=?, ciclo_valido=?,
       saldo_aberto=?, qtd_abertos=?, revisao=?, na_ultima_importacao=1, ultima_importacao_id=?, atualizado_em=? WHERE id=?`);
    const setStatus = db.prepare('UPDATE matriculas SET status_cobranca=?, proximo_retorno=CASE WHEN ?=\'Quitado\' THEN NULL ELSE proximo_retorno END WHERE id=?');
    const insDeb = db.prepare(`INSERT INTO debitos
      (id, matricula_id, id_lancamento, sintetico, parcela, tipo, situacao, vencimento, valor, desconto, acrescimo,
       valor_liquido, valor_pago, data_pagamento, link, valor_aberto, presente)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)
      ON CONFLICT(id) DO UPDATE SET parcela=excluded.parcela, tipo=excluded.tipo, situacao=excluded.situacao,
        vencimento=excluded.vencimento, valor=excluded.valor, desconto=excluded.desconto, acrescimo=excluded.acrescimo,
        valor_liquido=excluded.valor_liquido, valor_pago=excluded.valor_pago, data_pagamento=excluded.data_pagamento,
        link=excluded.link, valor_aberto=excluded.valor_aberto, sintetico=excluded.sintetico, presente=1`);
    const evento = db.prepare(`INSERT INTO atendimentos (matricula_id, tipo, observacao, status_anterior, status_novo, criado_por, criado_em)
      VALUES (?, 'sistema', ?, ?, ?, 'importação', ?)`);

    for (const [mid, rows] of grupos) {
      const motivos = [];
      const r0 = rows[0];

      // atributos da matrícula: divergência entre linhas => revisão
      const distintos = (key) => new Set(rows.map((r) => String(cel(r, mapa, key) ?? ''))).size;
      if (['situacao', 'ciclo', 'polo', 'aluno_nome'].some((k) => distintos(k) > 1)) {
        motivos.push('Linhas da matrícula com situação, ciclo, polo ou nome divergentes');
      }

      const situacaoOriginal = txt(cel(r0, mapa, 'situacao')) ?? '';
      const rk = rankSituacao(situacaoOriginal);
      if (rk.vazia) motivos.push('Situação da matrícula em branco');
      else if (!rk.conhecida) motivos.push(`Situação fora da lista: "${situacaoOriginal}"`);

      const cicloBruto = cel(r0, mapa, 'ciclo');
      const cic = parseCiclo(cicloBruto);
      if (!cic.valido) motivos.push(cic.motivo === 'ausente' ? 'Ciclo ausente' : `Ciclo inválido: "${cicloBruto}"`);

      const poloNome = txt(cel(r0, mapa, 'polo'));
      if (!poloNome) motivos.push('Polo em branco');
      const poloId = slug(poloNome ?? '');
      upPolo.run(poloId, poloNome ?? '(Sem polo)');

      // débitos: deduplica por ID; idênticos somem, divergentes sinalizam
      const debitos = new Map();
      for (const r of rows) {
        const lid = idTxt(cel(r, mapa, 'deb_id'));
        const venc = parseData(cel(r, mapa, 'deb_venc'));
        const liquido = parseMoney(cel(r, mapa, 'deb_liquido'));
        const valor = parseMoney(cel(r, mapa, 'deb_valor'));
        const pago = parseMoney(cel(r, mapa, 'deb_pago'));
        const dsit = txt(cel(r, mapa, 'deb_situacao'));
        const parcela = txt(cel(r, mapa, 'deb_parcela'));
        const tipo = txt(cel(r, mapa, 'deb_tipo'));
        if (lid === null && venc === null && valor === null && liquido === null && dsit === null) continue; // linha sem débito
        const sintetico = lid === null;
        const chave = sintetico ? `S:${hashCurto([parcela, venc, tipo, liquido ?? valor].join('|'))}` : lid;
        const d = {
          id: `${mid}|${chave}`, lid, sintetico, parcela, tipo, situacao: dsit, venc, valor, liquido, pago,
          desconto: parseMoney(cel(r, mapa, 'deb_desconto')), acrescimo: parseMoney(cel(r, mapa, 'deb_acrescimo')),
          dataPag: parseData(cel(r, mapa, 'deb_data_pag')), link: txt(cel(r, mapa, 'deb_link')),
        };
        d.aberto = valorAberto(dsit, liquido, valor, pago);
        if (debitos.has(d.id)) {
          const a = debitos.get(d.id);
          const igual = ['situacao', 'venc', 'valor', 'liquido', 'pago', 'parcela'].every((k) => a[k] === d[k]);
          if (igual) resumo.lancamentosDuplicadosIdenticos++;
          else motivos.push(`Lançamento ${lid} duplicado com valores divergentes`);
        }
        debitos.set(d.id, d);
        if (sintetico) motivos.push('Lançamento sem ID (chave sintética): conferir duplicidade');
        if (lid && donos.get(lid).size > 1) motivos.push(`ID de lançamento ${lid} repetido em outra matrícula`);
      }

      const lista = [...debitos.values()];
      const saldo = lista.reduce((s, d) => s + d.aberto, 0);
      const qtd = lista.filter((d) => d.aberto > 0).length;
      const revisao = [...new Set(motivos)];
      if (revisao.length) resumo.comRevisao++;

      const atual = getMat.get(mid);
      const vals = [
        txt(cel(r0, mapa, 'aluno_nome')), txt(cel(r0, mapa, 'cpf')), txt(cel(r0, mapa, 'email')),
        txt(cel(r0, mapa, 'curso')), txt(cel(r0, mapa, 'unidade')), txt(cel(r0, mapa, 'modalidade')), poloId,
        situacaoOriginal, rk.vazia ? '' : norm(situacaoOriginal), rk.rank,
        cicloBruto === null ? null : String(cicloBruto), cic.ciclo, cic.ano, cic.semestre, cic.valido ? 1 : 0,
      ];
      if (!atual) {
        insMat.run(mid, ...vals, saldo, qtd, saldo > 0 ? 'A cobrar' : 'Quitado', JSON.stringify(revisao), impId, agora);
        resumo.novas++;
      } else {
        updMat.run(...vals, saldo, qtd, JSON.stringify(revisao), impId, agora, mid);
        resumo.atualizadas++;
        if (atual.situacao_original !== situacaoOriginal || atual.ciclo_original !== (cicloBruto === null ? null : String(cicloBruto))) {
          resumo.mudancasDeSituacao++;
          evento.run(mid, `Importação: situação "${atual.situacao_original}" (${atual.ciclo_original}) → "${situacaoOriginal}" (${cicloBruto ?? '—'})`, null, null, agora);
        }
        if (saldo === 0 && atual.status_cobranca !== 'Quitado') {
          setStatus.run('Quitado', 'Quitado', mid);
          evento.run(mid, 'Importação: sem saldo em aberto', atual.status_cobranca, 'Quitado', agora);
          resumo.quitadasPorSaldoZero++;
        } else if (saldo > 0 && atual.status_cobranca === 'Quitado') {
          setStatus.run('A cobrar', 'A cobrar', mid);
          evento.run(mid, 'Importação: novo saldo em aberto, cobrança reaberta', 'Quitado', 'A cobrar', agora);
          resumo.reabertas++;
        }
      }
      for (const d of lista) {
        insDeb.run(d.id, mid, d.lid, d.sintetico ? 1 : 0, d.parcela, d.tipo, d.situacao, d.venc, d.valor, d.desconto,
          d.acrescimo, d.liquido, d.pago, d.dataPag, d.link, d.aberto);
      }
      resumo.debitos += lista.length;
    }

    resumo.ausentesNaPlanilha = db.prepare('SELECT COUNT(*) AS n FROM matriculas WHERE na_ultima_importacao = 0').get().n;
    db.prepare('UPDATE importacoes SET resumo = ? WHERE id = ?').run(JSON.stringify(resumo), impId);
    return { id: impId, ...resumo };
  });
}

export { SITUACOES, RANK_FORA_DA_LISTA };
