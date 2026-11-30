// CRM de cobrança: SPA sem dependências. Todo texto vindo da planilha passa por esc().
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => (n ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dia = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
const slugCls = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]+/g, '-');

const S = {
  user: null, meta: null, view: 'fila', pendentes: 0,
  fila: { f: { q: '', polo: '', situacao: '', ano: '', semestre: '', status: '', saldo: 'vencido', revisao: '' }, pagina: 1 },
  retornos: { meus: false }, importacao: null, aberta: null,
};

async function api(metodo, caminho, corpo, extra = {}) {
  const bin = corpo instanceof ArrayBuffer || corpo instanceof Blob;
  const res = await fetch(caminho, {
    method: metodo,
    headers: { 'X-CRM': '1', ...(corpo !== undefined && !bin ? { 'Content-Type': 'application/json' } : {}), ...extra },
    body: corpo === undefined ? undefined : bin ? corpo : JSON.stringify(corpo),
    credentials: 'same-origin',
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && caminho !== '/api/auth/login') { S.user = null; render(); throw new Error(json.erro || 'Sessão expirada.'); }
  if (!res.ok) throw new Error(json.erro || `Erro ${res.status}`);
  return json;
}

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3500);
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------------------------------------------------------------- shell
async function render() {
  const app = $('#app');
  if (!S.user) return renderLogin(app);
  if (!S.meta) S.meta = await api('GET', '/api/meta');
  const admin = S.user.perfil === 'admin';
  const aba = (v, rotulo, extra = '') => `<a href="#/${v}" ${S.view === v ? 'aria-current="page"' : ''}>${rotulo}${extra}</a>`;
  app.innerHTML = `
    <div class="topbar">
      <div class="brand">CRM <span>Cobrança</span></div>
      <nav class="nav" aria-label="Principal">
        ${aba('fila', 'Fila de cobrança')}
        ${aba('retornos', 'Retornos', S.pendentes ? `<span class="pill" title="Vencidos e de hoje">${S.pendentes}</span>` : '')}
        ${admin ? aba('importar', 'Importar planilha') : ''}
      </nav>
      <div class="user"><span class="nm">${esc(S.user.nome)} · <span class="muted">${esc(S.user.perfil)}</span></span>
        <button class="btn sm" id="sair">Sair</button></div>
    </div>
    <main class="main" id="view"></main>`;
  $('#sair').onclick = async () => { await api('POST', '/api/auth/logout'); S.user = null; S.meta = null; closeDrawer(); render(); };
  const v = $('#view');
  if (S.view === 'retornos') await viewRetornos(v);
  else if (S.view === 'importar' && admin) await viewImportar(v);
  else await viewFila(v);
  atualizarPendentes();
}

async function atualizarPendentes() {
  try {
    const r = await api('GET', '/api/retornos');
    const n = r.vencidos.length + r.hoje_lista.length;
    if (n !== S.pendentes) { S.pendentes = n; const pill = $('.nav .pill'); if (pill) pill.textContent = n; else if (n) $('.nav a[href="#/retornos"]')?.insertAdjacentHTML('beforeend', `<span class="pill">${n}</span>`); }
  } catch { /* ignorado: badge é auxiliar */ }
}

function route() {
  const v = (location.hash.replace(/^#\//, '') || 'fila').split('?')[0];
  S.view = ['fila', 'retornos', 'importar'].includes(v) ? v : 'fila';
  render();
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- login
async function renderLogin(app) {
  const demo = await fetch('/api/auth/demo').then((r) => r.json()).catch(() => ({ demo: false }));
  app.innerHTML = `
    <div class="card login">
      <h1>CRM de Cobrança</h1><div class="muted">Acesso restrito por perfil e polo.</div>
      <form id="lf">
        <label class="f">Login<input name="login" autocomplete="username" required autofocus></label>
        <label class="f">Senha<input name="senha" type="password" autocomplete="current-password" required></label>
        <div class="alert err" id="le" hidden></div>
        <button class="btn primary" type="submit">Entrar</button>
      </form>
      ${demo.demo ? `<div class="demo"><b>Ambiente de demonstração</b> (dados fictícios). Contas, senha <code>${esc(demo.contas[0]?.senha)}</code>:
        <table>${demo.contas.map((c) => `<tr><td><code>${esc(c.login)}</code></td><td>${esc(c.perfil)}</td></tr>`).join('')}</table></div>` : ''}
    </div>`;
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try { S.user = await api('POST', '/api/auth/login', d); S.meta = null; route(); }
    catch (err) { const el = $('#le'); el.hidden = false; el.textContent = err.message; }
  };
}

// ---------------------------------------------------------------- fila
const SIT_CLS = (r) => (r.fora_da_lista ? 'b-fora' : { 1: 'b-ativa', 2: 'b-pre', 3: 'b-formando', 4: 'b-concluida', 5: 'b-nao' }[r.situacao_rank]);

function cicloHtml(r) {
  if (r.ciclo_valido) return `<span class="ciclo" title="Valor original: ${esc(r.ciclo_original)}">${esc(r.ciclo)}</span>`;
  return `<span class="ciclo inv" title="Ciclo ${r.ciclo_original ? 'inválido' : 'ausente'}: ${esc(r.ciclo_original ?? '—')}">${esc(r.ciclo_original ?? '—')}</span>`;
}
const retornoHtml = (r, hoje) => {
  if (!r.proximo_retorno) return '<span class="muted">—</span>';
  const c = r.proximo_retorno < hoje ? 'late' : r.proximo_retorno === hoje ? 'today' : '';
  return `<span class="${c} num">${dia(r.proximo_retorno)}</span>`;
};
const revisaoFlag = (r) => (r.revisao.length ? `<span class="warnflag" title="${esc(r.revisao.join(' • '))}">⚠ revisar</span>` : '');

function linhaHtml(r, hoje, colunas) {
  const c = {
    pos: `<td class="num muted">${r.posicao}</td>`,
    aluno: `<td><b>${esc(r.aluno)}</b> ${revisaoFlag(r)}<span class="sub num">${esc(r.cpf ?? '')}</span></td>`,
    mat: `<td class="num">${esc(r.id)}</td>`,
    polo: `<td>${esc(r.polo)}</td>`,
    curso: `<td>${esc(r.curso)}</td>`,
    sit: `<td><span class="badge ${SIT_CLS(r)}">${esc(r.situacao || '(em branco)')}</span></td>`,
    ciclo: `<td>${cicloHtml(r)}</td>`,
    saldo: `<td class="r num">${r.saldo_aberto > 0 ? brl(r.saldo_aberto) : '<span class="muted">—</span>'}</td>`,
    venc: `<td class="r num ${r.saldo_vencido > 0 ? 'late' : ''}">${r.saldo_vencido > 0 ? brl(r.saldo_vencido) : '<span class="muted">—</span>'}</td>`,
    status: `<td><span class="badge s-${slugCls(r.status)}">${esc(r.status)}</span></td>`,
    resp: `<td>${esc(r.responsavel ?? '—')}</td>`,
    ret: `<td>${retornoHtml(r, hoje)}</td>`,
  };
  return `<tr class="row ${S.aberta === r.id ? 'sel' : ''}" data-id="${esc(r.id)}" tabindex="0">${colunas.map((k) => c[k]).join('')}</tr>`;
}

const COLS_FILA = [['pos', '#'], ['aluno', 'Aluno'], ['mat', 'Matrícula'], ['polo', 'Polo'], ['curso', 'Curso'], ['sit', 'Situação'], ['ciclo', 'Ciclo'], ['saldo', 'Em aberto', 'r'], ['venc', 'Vencido', 'r'], ['status', 'Cobrança'], ['ret', 'Retorno']];
const thead = (cols) => `<thead><tr>${cols.map(([, t, c]) => `<th class="${c ?? ''}">${t}</th>`).join('')}</tr></thead>`;

function tabelaComGrupos(linhas, hoje, cols) {
  let ult = null; let out = '';
  for (const r of linhas) {
    const g = r.fora_da_lista ? `Fora da lista / revisar — ${r.situacao || '(em branco)'}` : r.situacao;
    if (g !== ult) { out += `<tr class="grupo"><td colspan="${cols.length}">${esc(g)}</td></tr>`; ult = g; }
    out += linhaHtml(r, hoje, cols.map((c) => c[0]));
  }
  return out;
}

function bindLinhas(root) {
  const abrir = (tr) => tr && openDrawer(tr.dataset.id);
  root.addEventListener('click', (e) => abrir(e.target.closest('tr.row')));
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter') abrir(e.target.closest('tr.row')); });
}

async function viewFila(v) {
  const m = S.meta; const f = S.fila.f;
  const opt = (arr, sel, vazio) => `<option value="">${vazio}</option>` + arr.map(([val, txt]) => `<option value="${esc(val)}" ${String(sel) === String(val) ? 'selected' : ''}>${esc(txt)}</option>`).join('');
  v.innerHTML = `
    <div class="page-head"><h1>Fila de cobrança</h1>
      <span class="muted">Ordem: situação da matrícula → ano do ciclo (recente primeiro) → 2º semestre antes do 1º${m.ultimaImportacao ? ` · base: ${esc(m.ultimaImportacao.arquivo ?? '')}` : ''}</span></div>
    <form class="filters" id="ff" role="search">
      <label class="f grow">Buscar<input name="q" value="${esc(f.q)}" placeholder="Nome, CPF ou matrícula" type="search"></label>
      <label class="f">Polo<select name="polo">${opt(m.polos.map((p) => [p.id, p.nome]), f.polo, 'Todos')}</select></label>
      <label class="f">Situação<select name="situacao">${opt([...m.situacoes.map((s) => [s, s]), ['__outras', 'Fora da lista / em branco']], f.situacao, 'Todas')}</select></label>
      <label class="f">Ano<select name="ano">${opt(m.anos.map((a) => [a, a]), f.ano, 'Todos')}</select></label>
      <label class="f">Semestre<select name="semestre">${opt([[1, '1º'], [2, '2º']], f.semestre, 'Ambos')}</select></label>
      <label class="f">Status da cobrança<select name="status">${opt(m.status.map((s) => [s, s]), f.status, 'Todos')}</select></label>
      <label class="f">Saldo<select name="saldo">${opt([['aberto', 'Qualquer saldo em aberto'], ['todos', 'Todas as matrículas']], f.saldo, 'Com débito vencido')}</select></label>
      <label class="check"><input type="checkbox" name="revisao" ${f.revisao ? 'checked' : ''}> Só para revisar</label>
      <button class="btn" type="button" id="limpar">Limpar</button>
    </form>
    <div class="summary" id="sum" aria-live="polite"></div>
    <div class="card"><div class="tablewrap" id="tw"></div><div class="pager" id="pg"></div></div>`;
  const form = $('#ff');
  const ler = () => { const d = new FormData(form); for (const k of Object.keys(f)) f[k] = k === 'revisao' ? (d.get(k) ? '1' : '') : (d.get(k) ?? ''); S.fila.pagina = 1; carregar(); };
  form.addEventListener('change', ler);
  form.addEventListener('input', debounce((e) => { if (e.target.name === 'q') ler(); }, 300));
  form.addEventListener('submit', (e) => e.preventDefault());
  $('#limpar').onclick = () => { Object.assign(f, { q: '', polo: '', situacao: '', ano: '', semestre: '', status: '', saldo: 'vencido', revisao: '' }); S.fila.pagina = 1; viewFila(v); };
  bindLinhas($('#tw'));
  await carregar();

  async function carregar() {
    const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, x]) => x !== '')), pagina: S.fila.pagina, limite: 50 });
    try {
      const r = await api('GET', `/api/fila?${qs}`);
      const paginas = Math.max(1, Math.ceil(r.total / r.limite));
      $('#sum').innerHTML = `<span><b class="num">${r.total.toLocaleString('pt-BR')}</b> matrículas</span><span>Saldo em aberto: <b class="num">${brl(r.saldo_total)}</b></span><span>Hoje: <b>${dia(r.hoje)}</b></span>`;
      $('#tw').innerHTML = r.linhas.length
        ? `<table>${thead(COLS_FILA)}<tbody>${tabelaComGrupos(r.linhas, r.hoje, COLS_FILA)}</tbody></table>`
        : '<div class="empty">Nenhuma matrícula com esses filtros.</div>';
      $('#pg').innerHTML = `<span class="muted">Página ${r.pagina} de ${paginas}</span>
        <span><button class="btn sm" id="pa" ${r.pagina <= 1 ? 'disabled' : ''}>← Anterior</button> <button class="btn sm" id="pp" ${r.pagina >= paginas ? 'disabled' : ''}>Próxima →</button></span>`;
      $('#pa').onclick = () => { S.fila.pagina--; carregar(); $('#tw').scrollTop = 0; };
      $('#pp').onclick = () => { S.fila.pagina++; carregar(); $('#tw').scrollTop = 0; };
    } catch (e) { $('#tw').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
}

// ---------------------------------------------------------------- retornos
const COLS_RET = [['pos', '#'], ['aluno', 'Aluno'], ['mat', 'Matrícula'], ['polo', 'Polo'], ['sit', 'Situação'], ['ciclo', 'Ciclo'], ['venc', 'Vencido', 'r'], ['status', 'Cobrança'], ['resp', 'Responsável'], ['ret', 'Retorno']];

async function viewRetornos(v) {
  v.innerHTML = `<div class="page-head"><h1>Retornos</h1><span class="muted">Dentro de cada bloco, a ordem é a mesma da fila (situação → ano → semestre).</span></div>
    <div class="filters"><label class="check"><input type="checkbox" id="meus" ${S.retornos.meus ? 'checked' : ''}> Só os meus (responsável: ${esc(S.user.nome)})</label></div>
    <div id="rb"></div>`;
  $('#meus').onchange = (e) => { S.retornos.meus = e.target.checked; viewRetornos(v); };
  const r = await api('GET', `/api/retornos${S.retornos.meus ? '?meus=1' : ''}`);
  const bloco = (titulo, lista, vazio, cls) => `<section class="card bloco"><h3 class="${cls}">${titulo} <span class="muted">(${lista.length})</span></h3>
    ${lista.length ? `<div class="tablewrap flat"><table>${thead(COLS_RET)}<tbody>${lista.map((x) => linhaHtml(x, r.hoje, COLS_RET.map((c) => c[0]))).join('')}</tbody></table></div>` : `<div class="empty">${vazio}</div>`}</section>`;
  $('#rb').innerHTML = bloco('Retornos vencidos', r.vencidos, 'Nenhum retorno vencido.', 'late') + bloco(`Agendados para hoje (${dia(r.hoje)})`, r.hoje_lista, 'Nenhum retorno para hoje.', 'today');
  bindLinhas($('#rb'));
  S.pendentes = r.vencidos.length + r.hoje_lista.length;
}

// ---------------------------------------------------------------- detalhe
let ultimoFoco = null;
function closeDrawer() {
  $('#dr-root')?.remove(); S.aberta = null;
  document.querySelectorAll('tr.row.sel').forEach((r) => r.classList.remove('sel'));
  ultimoFoco?.focus?.();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.aberta) closeDrawer(); });

async function openDrawer(id) {
  ultimoFoco = document.activeElement;
  S.aberta = id;
  document.querySelectorAll('tr.row').forEach((r) => r.classList.toggle('sel', r.dataset.id === id));
  $('#dr-root')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<div id="dr-root"><div class="backdrop"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Detalhe da matrícula" tabindex="-1"><div class="empty">Carregando…</div></aside></div>`);
  $('#dr-root .backdrop').onclick = closeDrawer;
  try { drawerHtml(await api('GET', `/api/matriculas/${encodeURIComponent(id)}`)); }
  catch (e) { $('#dr-root .drawer').innerHTML = `<div class="empty">${esc(e.message)}<br><br><button class="btn" id="fx">Fechar</button></div>`; $('#fx').onclick = closeDrawer; }
}

function drawerHtml(d) {
  const meta = S.meta; const hoje = meta.hoje;
  const dr = $('#dr-root .drawer');
  const abertos = d.debitos.filter((x) => x.em_aberto);
  let soAbertos = true;
  const debRows = () => {
    const lista = soAbertos ? abertos : d.debitos;
    if (!lista.length) return `<tr><td colspan="7" class="muted cell-empty">${soAbertos ? 'Nenhum débito em aberto.' : 'Sem débitos.'}</td></tr>`;
    return lista.map((x) => `<tr class="${x.vencido ? 'venc' : x.em_aberto ? '' : 'pago'}">
      <td class="num">${dia(x.vencimento)}${x.vencido ? ' <span class="late">vencido</span>' : ''}</td><td>${esc(x.parcela ?? '—')}</td><td>${esc(x.tipo ?? '—')}</td>
      <td class="r num">${x.valor_liquido !== null ? brl(x.valor_liquido) : x.valor !== null ? brl(x.valor) : '—'}</td>
      <td class="r num">${x.valor_pago !== null ? brl(x.valor_pago) : '—'}</td><td>${esc(x.situacao ?? '—')}${x.sintetico ? ' <span class="warnflag" title="Sem ID de lançamento">⚠</span>' : ''}</td>
      <td>${x.link && /^https?:\/\//.test(x.link) ? `<a href="${esc(x.link)}" target="_blank" rel="noopener noreferrer">abrir</a>` : ''}</td></tr>`).join('');
  };
  dr.innerHTML = `
    <header>
      <div class="t"><h2>${esc(d.aluno)}</h2>
        <div class="kv"><span>Matrícula <b class="num">${esc(d.id)}</b></span><span>${esc(d.polo)}</span><span>${esc(d.curso ?? '')}</span>${d.modalidade ? `<span>${esc(d.modalidade)}</span>` : ''}</div>
        <div class="kv"><span class="badge ${SIT_CLS(d)}">${esc(d.situacao || '(em branco)')}</span><span>Ciclo ${cicloHtml(d)}${d.ciclo_valido && String(d.ciclo_original) !== d.ciclo ? ` <span class="muted">(original: ${esc(d.ciclo_original)})</span>` : ''}</span>
          ${d.cpf ? `<span class="num">CPF ${esc(d.cpf)}</span>` : ''}${d.email ? `<span>${esc(d.email)}</span>` : ''}</div></div>
      <button class="btn sm" id="fx" aria-label="Fechar">Fechar ✕</button>
    </header>
    <div class="body">
      ${d.revisao.length ? `<div class="alert"><span>⚠</span><ul>${d.revisao.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${d.pode_dispensar_revisao ? '<button class="btn sm" id="disp">Marcar como revisado</button>' : ''}</div>` : ''}
      ${d.outras_matriculas.length ? `<div class="alert info"><span>ℹ</span><span>Mesmo CPF com outra(s) matrícula(s), tratadas separadamente: ${d.outras_matriculas.map((o) => `<a href="#" data-goto="${esc(o.id)}">${esc(o.id)} (${esc(o.curso ?? '')}, ${esc(o.situacao_original ?? '')} ${esc(o.ciclo ?? '')})</a>`).join('; ')}</span></div>` : ''}
      <div class="stats">
        <div class="card stat"><div class="l">Em aberto</div><div class="v num">${brl(d.saldo_aberto)}</div></div>
        <div class="card stat"><div class="l">Vencido</div><div class="v num ${d.saldo_vencido > 0 ? 'bad' : ''}">${brl(d.saldo_vencido)}</div></div>
        <div class="card stat"><div class="l">Parcelas em aberto</div><div class="v num">${d.qtd_abertos}</div></div>
      </div>
      <section class="card section"><h3>Débitos vinculados
        <label class="check nopad"><input type="checkbox" id="so" checked> Só em aberto (${abertos.length} de ${d.debitos.length})</label></h3>
        <div class="scroll-deb"><table class="tbl-deb"><thead><tr><th>Vencimento</th><th>Parcela</th><th>Tipo</th><th class="r">Valor</th><th class="r">Pago</th><th>Situação</th><th></th></tr></thead><tbody id="deb">${debRows()}</tbody></table></div></section>
      <section class="card section"><h3>Registrar atendimento</h3>
        <form id="af" class="grid2">
          <label class="f">Responsável<input name="responsavel" required maxlength="80" value="${esc(d.responsavel || S.user.nome)}"></label>
          <label class="f">Data do contato<input name="data_contato" type="date" required max="${hoje}" value="${hoje}"></label>
          <label class="f">Canal<select name="canal">${meta.canais.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
          <label class="f">Resultado<select name="resultado">${meta.resultados.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
          <label class="f">Data de retorno<input name="data_retorno" type="date" min="${hoje}"></label>
          <label class="f">Status da cobrança<select name="status_cobranca">${meta.status.map((s) => `<option ${s === d.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
          <label class="f span2">Observação<textarea name="observacao" rows="3" maxlength="2000"></textarea></label>
          <div class="span2"><div class="alert err" id="ae" hidden></div><button class="btn primary" type="submit">Salvar atendimento</button></div>
        </form>
        <ul class="timeline">${d.atendimentos.length ? d.atendimentos.map((a) => a.tipo === 'contato' ? `
          <li class="contato"><b>${esc(a.canal)} — ${esc(a.resultado)}</b> <span class="badge s-${slugCls(a.status_novo)}">${esc(a.status_novo)}</span>
            ${a.observacao ? `<div>${esc(a.observacao)}</div>` : ''}
            <div class="meta">${dia(a.data_contato)} · ${esc(a.responsavel)}${a.data_retorno ? ` · retorno em ${dia(a.data_retorno)}` : ''}</div></li>`
          : `<li><span class="muted">${esc(a.observacao)}${a.status_novo ? ` (${esc(a.status_anterior ?? '—')} → ${esc(a.status_novo)})` : ''}</span><div class="meta">${dia(a.criado_em.slice(0, 10))} · ${esc(a.criado_por ?? 'sistema')}</div></li>`).join('')
          : '<li class="muted">Nenhum atendimento registrado.</li>'}</ul></section>
    </div>`;
  dr.focus();
  $('#fx').onclick = closeDrawer;
  $('#so').onchange = (e) => { soAbertos = e.target.checked; $('#deb').innerHTML = debRows(); };
  $('#disp')?.addEventListener('click', async () => { await api('POST', `/api/matriculas/${encodeURIComponent(d.id)}/revisao/dispensar`); toast('Revisão dispensada.'); openDrawer(d.id); recarregarLista(); });
  dr.querySelectorAll('[data-goto]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openDrawer(a.dataset.goto); }));

  const af = $('#af');
  af.data_retorno.addEventListener('change', () => {
    if (af.status_cobranca.dataset.manual) return;
    if (af.data_retorno.value && ['A cobrar', 'Em contato'].includes(af.status_cobranca.value)) af.status_cobranca.value = 'Retorno agendado';
  });
  af.status_cobranca.addEventListener('change', () => { af.status_cobranca.dataset.manual = '1'; });
  af.onsubmit = async (e) => {
    e.preventDefault();
    const dados = Object.fromEntries(new FormData(af));
    if (!dados.data_retorno) delete dados.data_retorno;
    const btn = af.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      await api('POST', `/api/matriculas/${encodeURIComponent(d.id)}/atendimentos`, dados);
      toast('Atendimento registrado.');
      await openDrawer(d.id); recarregarLista(); atualizarPendentes();
    } catch (err) {
      btn.disabled = false;
      const ae = $('#ae');
      if (ae && af.isConnected) { ae.hidden = false; ae.textContent = err.message; } else toast(err.message);
    }
  };
}

function recarregarLista() {
  const y = $('#tw')?.scrollTop ?? 0;
  if (S.view === 'fila') viewFila($('#view')).then(() => { const tw = $('#tw'); if (tw) tw.scrollTop = y; });
  else if (S.view === 'retornos') viewRetornos($('#view'));
}

// ---------------------------------------------------------------- importação
async function viewImportar(v) {
  const hist = await api('GET', '/api/importacoes');
  v.innerHTML = `<div class="page-head"><h1>Importar planilha</h1>
    <span class="muted">Envie o extrato (.xlsx). Você confere abas, cabeçalhos e mapeamento antes de gravar. Reimportar atualiza os dados e preserva todo o histórico de atendimento.</span></div>
    <div id="imp"><label class="drop" id="drop"><div><b>Escolha a planilha</b> ou arraste aqui</div><input type="file" id="arq" accept=".xlsx,.xls" class="sr"><div class="muted mt6">Planilhas grandes (≈35 mil linhas) levam alguns segundos para ler.</div></label></div>
    <section class="card section mt20"><h3>Importações anteriores</h3>
      ${hist.length ? `<table><thead><tr><th>Quando</th><th>Arquivo</th><th>Usuário</th><th class="r">Matrículas</th><th class="r">Novas</th><th class="r">Atualizadas</th><th class="r">Para revisar</th><th class="r">Fora da planilha</th></tr></thead><tbody>${hist.map((h) => `<tr><td class="num">${esc(new Date(h.criado_em).toLocaleString('pt-BR'))}</td><td>${esc(h.arquivo)}</td><td>${esc(h.usuario)}</td><td class="r num">${h.resumo.matriculas ?? '—'}</td><td class="r num">${h.resumo.novas ?? '—'}</td><td class="r num">${h.resumo.atualizadas ?? '—'}</td><td class="r num">${h.resumo.comRevisao ?? '—'}</td><td class="r num">${h.resumo.ausentesNaPlanilha ?? '—'}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">Nenhuma ainda.</div>'}</section>`;
  const enviar = async (file) => {
    if (!file) return;
    $('#imp').innerHTML = `<div class="card section">Lendo <b>${esc(file.name)}</b>…</div>`;
    try {
      const up = await api('POST', '/api/import/upload', await file.arrayBuffer(), { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) });
      S.importacao = { up, aba: up.abaSugerida, mapa: null };
      const a = up.abas.find((x) => x.nome === up.abaSugerida); S.importacao.mapa = { ...a.mapa };
      await prever();
    } catch (e) { $('#imp').innerHTML = `<div class="alert err">${esc(e.message)}</div><p><button class="btn" id="again">Tentar outro arquivo</button></p>`; $('#again').onclick = () => viewImportar(v); }
  };
  $('#arq').onchange = (e) => enviar(e.target.files[0]);
  const drop = $('#drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); enviar(e.dataTransfer.files[0]); };

  async function prever() {
    const { up, aba, mapa } = S.importacao;
    const a = up.abas.find((x) => x.nome === aba);
    const pv = await api('POST', `/api/import/${up.id}/preview`, { aba, mapa });
    const sel = (key) => `<select data-campo="${key}"><option value="">— não mapeado —</option>${a.cabecalhos.map((h, i) => `<option value="${i}" ${mapa[key] === i ? 'selected' : ''}>${esc(h || `(coluna ${i + 1})`)}</option>`).join('')}</select>`;
    const linhas = up.campos.map((c) => {
      const crit = c.grupo === 'ordenacao'; const falta = c.obrigatorio && mapa[c.key] === null;
      const ex = mapa[c.key] === null ? '' : pv.amostra[0]?.[mapa[c.key]];
      return `<tr class="map-row ${falta ? 'miss' : crit ? 'crit' : ''}"><td>${esc(c.label)}${crit ? '<span class="tag">critério da fila</span>' : ''}${c.obrigatorio ? ' <span class="late">*</span>' : ''}</td><td>${sel(c.key)}</td><td class="muted">${esc(ex instanceof Object ? String(ex).slice(0, 40) : (ex ?? '').toString().slice(0, 40))}</td></tr>`;
    }).join('');
    const r = pv.resumo;
    $('#imp').innerHTML = `
      <div class="card section"><h3>1. Arquivo e aba <span class="muted lite">${esc(up.arquivo)}</span></h3>
        <div class="grid2"><label class="f">Aba<select id="aba">${up.abas.map((x) => `<option ${x.nome === aba ? 'selected' : ''} value="${esc(x.nome)}">${esc(x.nome)} — ${x.linhas.toLocaleString('pt-BR')} linhas, ${x.cabecalhos.length} colunas</option>`).join('')}</select></label>
        <div class="muted">Cabeçalho na linha ${a.linhaCabecalho}. ${a.cabecalhos.length} cabeçalhos encontrados.</div></div></div>
      <div class="card section mt16"><h3>2. Mapeamento de colunas</h3>
        ${pv.faltantes.length ? `<div class="alert err mb10">Falta mapear: ${pv.faltantes.map(esc).join(', ')}. A importação fica bloqueada.</div>` : ''}
        <div class="scroll"><table><thead><tr><th>Campo do CRM</th><th>Coluna da planilha</th><th>Exemplo (1ª linha)</th></tr></thead><tbody id="mp">${linhas}</tbody></table></div></div>
      <div class="cols2 mt16">
        <div class="card section"><h3>Situação da Matrícula (encontrada)</h3><div class="chips">${r.situacoes.map((s) => `<span class="chip ${s.naLista ? '' : 'bad'}" title="${s.naLista ? '' : 'Fora da lista: irá ao fim da fila para revisão'}">${esc(s.valor || '(em branco)')} · ${s.linhas.toLocaleString('pt-BR')}</span>`).join('')}</div></div>
        <div class="card section"><h3>Ciclo Matrícula (encontrado)</h3><div class="chips">${r.ciclos.map((c) => `<span class="chip ${c.valido ? '' : 'bad'}">${esc(c.valor || '(ausente)')} · ${c.linhas.toLocaleString('pt-BR')}</span>`).join('')}</div></div></div>
      <div class="card section mt16"><h3>3. Conferência</h3>
        <div class="kv"><span><b class="num">${r.linhas.toLocaleString('pt-BR')}</b> linhas</span><span><b class="num">${r.matriculas.toLocaleString('pt-BR')}</b> matrículas</span><span><b>${r.polos}</b> polos</span>
        <span class="${r.lancamentosRepetidos ? 'late' : ''}"><b>${r.lancamentosRepetidos}</b> lançamentos repetidos (idênticos são fundidos; divergentes vão para revisão)</span>
        <span class="${r.linhasSemMatricula ? 'late' : ''}"><b>${r.linhasSemMatricula}</b> linhas sem matrícula (ignoradas)</span></div>
        <p class="mt14"><button class="btn primary" id="go" ${pv.faltantes.length ? 'disabled' : ''}>Importar ${r.matriculas.toLocaleString('pt-BR')} matrículas</button> <button class="btn" id="cancel">Cancelar</button></p></div>`;
    $('#aba').onchange = (e) => { S.importacao.aba = e.target.value; S.importacao.mapa = { ...up.abas.find((x) => x.nome === e.target.value).mapa }; prever(); };
    $('#mp').addEventListener('change', (e) => { const k = e.target.dataset.campo; if (!k) return; S.importacao.mapa[k] = e.target.value === '' ? null : Number(e.target.value); prever(); });
    $('#cancel').onclick = () => viewImportar(v);
    $('#go').onclick = async (e) => {
      e.target.disabled = true; e.target.textContent = 'Importando…';
      try {
        const res = await api('POST', `/api/import/${up.id}/apply`, { aba, mapa: S.importacao.mapa });
        S.meta = await api('GET', '/api/meta');
        $('#imp').innerHTML = `<div class="alert ok"><div><b>Importação concluída.</b><ul><li>${res.novas.toLocaleString('pt-BR')} matrículas novas, ${res.atualizadas.toLocaleString('pt-BR')} atualizadas, ${res.debitos.toLocaleString('pt-BR')} débitos.</li>
          <li>${res.comRevisao} sinalizadas para revisão; ${res.mudancasDeSituacao} mudaram de situação/ciclo; ${res.quitadasPorSaldoZero} quitadas; ${res.reabertas} reabertas; ${res.ausentesNaPlanilha} fora da planilha.</li></ul></div></div>
          <p><a class="btn primary linkbtn" href="#/fila">Ir para a fila</a></p>`;
      } catch (err) { toast(err.message); e.target.disabled = false; e.target.textContent = 'Importar'; }
    };
  }
}

// ---------------------------------------------------------------- boot
(async () => {
  try { S.user = await api('GET', '/api/auth/me'); } catch { S.user = null; }
  route();
})();
