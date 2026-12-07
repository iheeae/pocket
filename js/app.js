import * as C from './core.js';
import { Repo, ApiError } from './gh.js';
import * as V from './vault.js';
import { $, $$, esc, toast, download, parseAmount, openSheet, closeSheet } from './ui.js';
import { barsHTML, applyWidths, columnsSVG, attachTooltip } from './charts.js';

const APP_VERSION = '0.2.0';
const LOCK_AFTER_MS = 5 * 60 * 1000;

// Защита от встраивания в чужие страницы.
if (window.top !== window.self) {
  document.documentElement.innerHTML = '';
  throw new Error('framed');
}

const S = {
  repo: null,
  config: null,
  months: {},
  view: 'home',
  filter: {},
  range: 'period',
  custom: {},
  lastAcc: localStorage.getItem('pocket.lastAcc') || 'card',
  busy: false,
  hiddenAt: 0,
};

const fmt = (v) => C.fmtMoney(v);
const allTx = () => Object.values(S.months).flatMap((m) => m.tx);
const ix = () => C.index(S.config);

// ---------- запуск ----------

applyTheme();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
document.addEventListener('click', onClick);
document.addEventListener('submit', onSubmit);
document.addEventListener('change', onChange);
document.addEventListener('input', (e) => {
  if (!e.target.matches('.amount')) return;
  const v = e.target.value;
  const n = parseAmount(v);
  const c = $('#calc');
  if (c) c.textContent = /\d[+-]/.test(v) && Number.isFinite(n) ? `= ${fmt(n)}` : '';
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) S.hiddenAt = Date.now();
  else if (S.repo && S.hiddenAt && Date.now() - S.hiddenAt > LOCK_AFTER_MS) lock('Заблокировано после простоя');
});

const vault = V.load();
vault ? showLock() : showSetup();

// ---------- вход ----------

function shell(on) {
  $('#nav').hidden = !on;
  $('#hdr-actions').hidden = !on;
}

function showSetup(err = '') {
  shell(false);
  $('#title').textContent = 'Подключение';
  $('#main').innerHTML = `
  <form class="card auth" data-form="setup" autocomplete="off">
    <p class="muted">Данные лежат в вашем приватном репозитории GitHub. Нужен fine-grained токен только на этот репозиторий с правом <b>Contents: Read and write</b>.</p>
    <div class="row2">
      <label>Владелец<input name="owner" value="iheeae" required></label>
      <label>Репозиторий<input name="repo" value="finance" required></label>
    </div>
    <label>Ветка<input name="branch" value="master" required></label>
    <label>Токен<input name="token" type="password" required placeholder="github_pat_…" autocomplete="off"></label>
    <label>PIN или пароль<input name="pin" type="password" required minlength="6" inputmode="numeric" autocomplete="new-password"></label>
    <label>Ещё раз<input name="pin2" type="password" required minlength="6" inputmode="numeric" autocomplete="new-password"></label>
    <p class="muted small">Токен хранится только в этом браузере, зашифрованным вашим PIN. Минимум 6 символов; длиннее — надёжнее.</p>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button class="btn primary" type="submit">Подключить</button>
  </form>`;
}

function showLock(msg = '') {
  shell(false);
  $('#title').textContent = 'Карман';
  $('#main').innerHTML = `
  <form class="card auth lock" data-form="unlock" autocomplete="off">
    <div class="lock-ico" aria-hidden="true">₽</div>
    <label>PIN<input name="pin" type="password" inputmode="numeric" required autofocus autocomplete="current-password"></label>
    ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
    <button class="btn primary" type="submit">Открыть</button>
    <button class="btn link" type="button" data-act="reset">Сбросить подключение</button>
  </form>`;
  setTimeout(() => $('input[name=pin]')?.focus(), 50);
}

function lock(msg) {
  S.repo = null;
  S.months = {};
  S.config = null;
  closeSheet();
  showLock(msg);
}

async function start(repo) {
  S.repo = repo;
  shell(true);
  $('#main').innerHTML = '<div class="loading">Загружаю…</div>';
  try {
    await loadAll();
    go(S.view);
  } catch (e) {
    fail(e);
  }
}

async function loadAll() {
  const cfg = await S.repo.getJSON('data/config.json');
  if (!cfg) throw new Error('В репозитории нет data/config.json');
  S.config = cfg.data;
  const files = (await S.repo.list('data/tx')).filter((f) => /^\d{4}-\d{2}\.json$/.test(f.name));
  const parts = await Promise.all(files.map((f) => S.repo.getJSON(f.path)));
  S.months = {};
  parts.forEach((p, i) => {
    if (p) S.months[files[i].name.slice(0, 7)] = { sha: p.sha, tx: p.data.tx || [] };
  });
}

function fail(e) {
  console.error(e);
  if (e instanceof ApiError && e.status === 401) return lock('Токен не принят GitHub — возможно, истёк. Сбросьте подключение и введите новый.');
  toast(e.message || String(e), 'err');
}

// ---------- навигация ----------

const TITLES = { home: 'Обзор', ops: 'Операции', env: 'Конверты', rep: 'Отчёты', q: 'Вопросы', set: 'Настройки', 'cfg-cat': 'Категории', 'cfg-env': 'Конверты и цели', 'cfg-acc': 'Счета', 'cfg-open': 'Входящие остатки', 'cfg-gen': 'Общие' };

function go(view) {
  if (!S.repo) return;
  S.view = view;
  $('#title').textContent = TITLES[view];
  $$('#nav [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  const r = { home: renderHome, ops: renderOps, env: renderEnv, rep: renderReports, q: renderQuestions, set: renderSettings, 'cfg-cat': renderCfgCat, 'cfg-env': renderCfgEnv, 'cfg-acc': renderCfgAcc, 'cfg-open': renderCfgOpen, 'cfg-gen': renderCfgGen }[view];
  $('#main').innerHTML = r();
  applyWidths($('#main'));
  if (view === 'rep') mountColumns();
  window.scrollTo(0, 0);
}

function rerender() {
  const y = window.scrollY;
  go(S.view);
  window.scrollTo(0, y);
}

// ---------- общие куски ----------

function txTitle(t) {
  const x = ix();
  if (t.type === 'transfer') return `${x.acc.get(t.account)?.name || t.account} → ${x.acc.get(t.to)?.name || t.to}`;
  if (t.type === 'alloc') return `${x.env.get(t.envelope)?.name || t.envelope} → ${x.env.get(t.to_envelope)?.name || t.to_envelope}`;
  if (t.type === 'adjust') return 'Корректировка';
  return x.cat.get(t.category)?.name || (t.type === 'income' ? 'Доход' : 'Без категории');
}

function txAmount(t) {
  if (t.type === 'expense') return `<span class="amt">${fmt(-t.amount)}</span>`;
  if (t.type === 'income') return `<span class="amt pos">${fmt(t.amount, { sign: true })}</span>`;
  if (t.type === 'adjust') return `<span class="amt ${t.delta > 0 ? 'pos' : ''}">${C.fmtMoney(t.delta, { sign: true })}</span>`;
  return `<span class="amt neutral">${fmt(t.amount)}</span>`;
}

const KIND_ICON = { expense: '−', income: '+', transfer: '⇄', alloc: '↦', adjust: '±' };

function txRow(t, { date = false } = {}) {
  const x = ix();
  const sub = [t.note, t.type === 'expense' || t.type === 'income' ? x.acc.get(t.account)?.name : '', date ? C.fmtDate(t.date) : '', t.budget === false ? 'без конвертов' : '']
    .filter(Boolean)
    .map(esc)
    .join(' · ');
  const q = t.q && !t.a ? '<span class="badge warn" title="Есть вопрос">?</span>' : '';
  const src = t.src && t.src !== 'app' ? `<span class="src">${esc({ claude: 'внесено помощником', dot: 'от дота', statement: 'из выписки' }[t.src] || t.src)}</span>` : '';
  return `<button class="tx" data-act="edit" data-id="${esc(t.id)}">
    <span class="tx-ico k-${t.type}" aria-hidden="true">${KIND_ICON[t.type]}</span>
    <span class="tx-main"><span class="tx-title">${esc(txTitle(t))} ${q}</span><span class="tx-sub">${sub}${src}</span></span>
    ${txAmount(t)}
  </button>`;
}

function envRows(envs, R) {
  return envs
    .map((e) => {
      const v = R.budget[e.id] || 0;
      const g = C.goalStatus(e, v);
      return `<button class="env" data-act="env" data-id="${esc(e.id)}">
        <span class="env-name">${esc(e.name)}</span>
        <span class="env-val ${v < 0 ? 'neg' : ''}">${fmt(v)}</span>
        ${g ? `<span class="prog"><span class="prog-fill" data-w="${(g.pct * 100).toFixed(1)}"></span></span>
               <span class="env-sub">цель ${fmt(g.target)}${g.left ? ` · осталось ${fmt(g.left)}` : ' · собрано'}${g.perPeriod ? ` · по ${fmt(g.perPeriod)} за период` : ''}</span>` : ''}
      </button>`;
    })
    .join('');
}

// ---------- экраны ----------

function renderHome() {
  const tx = allTx();
  const R = C.compute(S.config, tx);
  const x = ix();
  const ps = C.periodStart(S.config, tx);
  const t = C.totals(tx, ps, C.today());
  const qs = tx.filter((t) => t.q && !t.a);
  const nz = (e) => Math.abs(R.budget[e.id] || 0) >= 1;
  const spend = [...x.env.values()].filter((e) => (e.type === 'period' && (!e.archived || nz(e))) || (e.type === 'unalloc' && nz(e)));
  const recent = C.sortTx(tx).reverse().slice(0, 6);

  return `
  <section class="hero">
    <div class="label">Всего денег</div>
    <div class="big">${fmt(R.total)}</div>
    <div class="sub">Период с ${C.fmtDate(ps)}: потрачено <b>${fmt(t.expense)}</b>${t.income ? ` · пришло <b>${fmt(t.income)}</b>` : ''}</div>
  </section>

  ${qs.length ? `<button class="card alert" data-act="nav" data-view="q"><span class="badge warn">?</span> Есть вопросы по операциям: <b>${qs.length}</b></button>` : ''}

  ${R.settle.length ? `<section class="card">
    <h3>Нужно перевести между счетами</h3>
    <p class="muted small">Трата прошла с одного счёта, а конверт — на другом. Переведите, чтобы деньги совпали с конвертами.</p>
    ${R.settle.map((s, i) => `<div class="settle"><span>${esc(x.acc.get(s.from)?.name)} → ${esc(x.acc.get(s.to)?.name)}</span><b>${fmt(s.amount)}</b><button class="btn small" data-act="settle" data-i="${i}">Перевёл</button></div>`).join('')}
  </section>` : ''}


  <section class="card">
    <h3>Можно тратить</h3>
    ${envRows(spend, R)}
  </section>

  <section class="card">
    <h3>Траты периода</h3>
    ${barsHTML(C.spendByCategory(S.config, tx, ps, C.today()), fmt)}
  </section>

  <section class="card">
    <div class="h3row"><h3>Последние операции</h3><button class="btn link" data-act="nav" data-view="ops">Все</button></div>
    ${recent.length ? recent.map((t) => txRow(t, { date: true })).join('') : '<p class="muted">Операций пока нет. Нажмите «+».</p>'}
  </section>`;
}

function renderOps() {
  const x = ix();
  const f = S.filter;
  const list = C.filterTx(S.config, allTx(), f);
  const chips = [
    ['', 'Все'],
    ['expense', 'Расходы'],
    ['income', 'Доходы'],
    ['transfer', 'Переводы'],
    ['alloc', 'Конверты'],
  ];
  const active = [];
  if (f.category) active.push(`Категория: ${x.cat.get(f.category)?.name || f.category}`);
  if (f.envelope) active.push(`Конверт: ${x.env.get(f.envelope)?.name || f.envelope}`);
  if (f.account) active.push(`Счёт: ${x.acc.get(f.account)?.name || f.account}`);
  if (f.from || f.to) active.push(`${f.from ? C.fmtDate(f.from) : '…'} — ${f.to ? C.fmtDate(f.to) : '…'}`);

  const byDay = new Map();
  for (const t of list) {
    if (!byDay.has(t.date)) byDay.set(t.date, []);
    byDay.get(t.date).push(t);
  }
  const groups = [...byDay.entries()]
    .map(([d, ts]) => {
      const spent = ts.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
      return `<div class="day"><div class="day-h"><span>${C.fmtDate(d, { weekday: true })}</span>${spent ? `<span>${fmt(-spent)}</span>` : ''}</div>${ts.map((t) => txRow(t)).join('')}</div>`;
    })
    .join('');

  return `
  <form class="search" data-form="search"><input name="q" type="search" placeholder="Поиск по комментарию или сумме" value="${esc(f.q || '')}"></form>
  <div class="chips">${chips.map(([k, n]) => `<button class="chip ${(f.type || '') === k && !f.questions ? 'on' : ''}" data-act="ftype" data-k="${k}">${n}</button>`).join('')}
    <button class="chip ${f.questions ? 'on' : ''}" data-act="fq">Вопросы</button></div>
  ${active.length ? `<div class="active-f">${active.map(esc).join(' · ')} <button class="btn link" data-act="fclear">Сбросить</button></div>` : ''}
  ${groups || '<p class="muted center">Ничего не найдено.</p>'}`;
}

function renderEnv() {
  const R = C.compute(S.config, allTx());
  const x = ix();
  const cards = S.config.accounts
    .map((a) => {
      const nz = (e) => Math.abs(R.budget[e.id] || 0) >= 0.01;
      const real = [...x.env.values()].filter((e) => e.account === a.id && e.type !== 'unalloc' && (!e.archived || nz(e)));
      const envs = [...x.env.values()].filter((e) => e.account === a.id && (e.type !== 'unalloc' ? (!e.archived || nz(e)) : nz(e) || real.length > 1));
      if (a.archived && !R.money[a.id]) return '';
      const gap = R.gaps.find((g) => g.account === a.id);
      if (a.kind === 'cash' && !R.money[a.id] && !gap) return '';
      const single = envs.length === 1 && envs[0].id === C.defaultEnvelope(S.config, a.id);
      const g = single ? C.goalStatus(envs[0], R.budget[envs[0].id] || 0) : null;
      return `<section class="card">
        <div class="acc-h"><h3>${esc(a.name)}</h3><span class="acc-v">${fmt(R.money[a.id] || 0)}</span></div>
        ${single ? (g ? `<button class="env solo" data-act="env" data-id="${esc(envs[0].id)}"><span class="prog"><span class="prog-fill" data-w="${(g.pct * 100).toFixed(1)}"></span></span>
            <span class="env-sub">цель ${fmt(g.target)}${g.left ? ` · осталось ${fmt(g.left)}` : ' · собрано'}${g.perPeriod ? ` · по ${fmt(g.perPeriod)} за период` : ''}</span></button>` : '')
          : envRows(envs, R)}
      </section>`;
    })
    .join('');
  return `
  <div class="toolbar">
    <button class="btn" data-act="add" data-type="alloc">Распределить</button>
    <button class="btn" data-act="add" data-type="transfer">Перевести</button>
  </div>
  ${cards}`;
}

function rangeOf(k) {
  const td = C.today();
  const tx = allTx();
  if (k === 'period') return [C.periodStart(S.config, tx), td];
  if (k === 'month') return [td.slice(0, 8) + '01', td];
  if (k === 'prev') {
    const d = new Date(td.slice(0, 8) + '01T00:00:00Z');
    d.setUTCDate(0);
    const end = d.toISOString().slice(0, 10);
    return [end.slice(0, 8) + '01', end];
  }
  if (k === '3m') return [C.addDays(td, -90), td];
  if (k === 'year') return [td.slice(0, 4) + '-01-01', td];
  return [S.custom.from || C.addDays(td, -30), S.custom.to || td];
}

function renderReports() {
  const [from, to] = rangeOf(S.range);
  const tx = allTx();
  const t = C.totals(tx, from, to);
  const cats = C.spendByCategory(S.config, tx, from, to);
  const x = ix();
  const byEnv = new Map();
  for (const tr of tx) {
    if (tr.type !== 'expense' || !C.inRange(tr, from, to)) continue;
    const e = C.envelopeForExpense(S.config, tr);
    byEnv.set(e, (byEnv.get(e) || 0) + tr.amount);
  }
  const envList = [...byEnv.entries()].map(([id, v]) => ({ id, name: x.env.get(id)?.name || id, value: v })).sort((a, b) => b.value - a.value);
  const ranges = [['period', 'Период'], ['month', 'Месяц'], ['prev', 'Прошлый месяц'], ['3m', '3 месяца'], ['year', 'Год'], ['custom', 'Свои даты']];
  return `
  <div class="chips">${ranges.map(([k, n]) => `<button class="chip ${S.range === k ? 'on' : ''}" data-act="range" data-k="${k}">${n}</button>`).join('')}</div>
  ${S.range === 'custom' ? `<form class="row2 dates" data-form="range"><label>С<input type="date" name="from" value="${from}"></label><label>По<input type="date" name="to" value="${to}"></label></form>` : ''}
  <div class="print-only"><h2>Отчёт: ${C.fmtDate(from)} — ${C.fmtDate(to)}</h2></div>
  <div class="tiles">
    <div class="tile"><span>Пришло</span><b>${fmt(t.income)}</b></div>
    <div class="tile"><span>Потрачено</span><b>${fmt(t.expense)}</b></div>
    <div class="tile"><span>Итог</span><b class="${t.net < 0 ? 'neg' : 'pos'}">${C.fmtMoney(t.net, { sign: true })}</b></div>
  </div>
  <section class="card"><h3>Траты по дням</h3><div class="colbox" id="cols" data-from="${from}" data-to="${to}"></div></section>
  <section class="card"><h3>По категориям</h3>${barsHTML(cats, fmt, { limit: 10 })}</section>
  <section class="card"><h3>По конвертам</h3>${barsHTML(envList, fmt, { limit: 10, onClick: 'env' })}</section>
  <details class="card"><summary>Таблица категорий</summary>
    <table class="tbl"><thead><tr><th>Категория</th><th>Сумма</th><th>Доля</th></tr></thead><tbody>
    ${cats.map((c) => `<tr><td>${esc(c.name)}</td><td>${fmt(c.value)}</td><td>${t.expense ? Math.round((c.value / t.expense) * 100) : 0}%</td></tr>`).join('')}
    </tbody></table></details>
  <div class="toolbar no-print">
    <button class="btn" data-act="csv">Выгрузить CSV</button>
    <button class="btn" data-act="print">PDF / печать</button>
  </div>`;
}

function mountColumns() {
  const box = $('#cols');
  if (!box) return;
  const data = C.spendByDay(allTx(), box.dataset.from, box.dataset.to);
  const draw = () => {
    box.innerHTML = columnsSVG(data, box.clientWidth || 320);
  };
  draw();
  attachTooltip(box, (i) => `<b>${fmt(data[i].value)}</b><span>${C.fmtDate(data[i].date, { weekday: true })}</span>`);
  new ResizeObserver(() => {
    const tip = box.querySelector('.tip');
    draw();
    if (tip) box.appendChild(tip);
  }).observe(box);
}

function renderQuestions() {
  const list = C.sortTx(allTx()).reverse().filter((t) => t.q);
  const open = list.filter((t) => !t.a);
  const done = list.filter((t) => t.a).slice(0, 10);
  const item = (t) => `<section class="card q">
    ${txRow(t, { date: true })}
    <p class="q-text">${esc(t.q)}</p>
    ${t.a ? `<p class="q-ans">Ответ: ${esc(t.a)}</p>` : `<form data-form="answer" data-id="${esc(t.id)}"><textarea name="a" rows="2" required placeholder="Что это было?"></textarea><button class="btn primary small" type="submit">Ответить</button></form>`}
  </section>`;
  return `${open.length ? open.map(item).join('') : '<p class="muted center">Открытых вопросов нет.</p>'}
  ${done.length ? `<h3 class="sec">Отвеченные</h3>${done.map(item).join('')}` : ''}`;
}

function renderSettings() {
  const th = localStorage.getItem('pocket.theme') || 'auto';
  const ref = (v, n, sub) => `<button class="cfg-link" data-act="nav" data-view="${v}"><span>${n}</span><span class="muted small">${sub}</span><span class="chev">›</span></button>`;
  const cnt = (l) => l.filter((x) => !x.archived).length;
  return `
  <section class="card">
    <h3>Справочники</h3>
    ${ref('cfg-cat', 'Категории', cnt(S.config.categories))}
    ${ref('cfg-env', 'Конверты и цели', cnt(S.config.envelopes))}
    ${ref('cfg-acc', 'Счета', cnt(S.config.accounts))}
    ${ref('cfg-open', 'Входящие остатки', S.config.opening?.date ? 'с ' + C.fmtDate(S.config.opening.date) : '')}
    ${ref('cfg-gen', 'Общие', '')}
  </section>
  <section class="card">
    <h3>Репозиторий</h3>
    <p>${esc(S.repo.owner)}/${esc(S.repo.repo)} · ветка ${esc(S.repo.branch)}</p>
    <p class="muted small">Операций: ${allTx().length} · файлов по месяцам: ${Object.keys(S.months).length}</p>
    <button class="btn" data-act="refresh">Обновить данные</button>
  </section>
  <section class="card">
    <h3>Тема</h3>
    <div class="chips">${[['auto', 'Как в системе'], ['dark', 'Тёмная'], ['light', 'Светлая']].map(([k, n]) => `<button class="chip ${th === k ? 'on' : ''}" data-act="theme" data-k="${k}">${n}</button>`).join('')}</div>
  </section>
  <section class="card">
    <h3>Безопасность</h3>
    <p class="muted small">Приложение блокируется после 5 минут в фоне. Если телефон потерян — отзовите токен на GitHub: Settings → Developer settings → Personal access tokens.</p>
    <button class="btn" data-act="lock">Заблокировать</button>
    <button class="btn danger" data-act="reset">Выйти и стереть токен</button>
  </section>
  <p class="muted small center">Карман ${APP_VERSION}</p>`;
}

// ---------- лист операции ----------

let sheetState = null;

function txSheet(t = null, preset = {}) {
  const base = t ? structuredClone(t) : { type: preset.type || 'expense', date: C.today(), account: S.lastAcc, ...preset };
  sheetState = { orig: t, cur: base };
  drawSheet();
}

function accOptions(sel, exclude) {
  return S.config.accounts.filter((a) => a.id !== exclude && (!a.archived || a.id === sel)).map((a) => `<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
}

function envOptions(sel, accId) {
  const x = ix();
  const groups = S.config.accounts
    .filter((a) => (!accId || a.id === accId) && (!a.archived || a.id === accId))
    .map((a) => {
      const envs = [...x.env.values()].filter((e) => e.account === a.id && (!e.archived || e.id === sel));
      return `<optgroup label="${esc(a.name)}">${envs.map((e) => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</optgroup>`;
    });
  return groups.join('');
}

function drawSheet() {
  const { orig, cur: t } = sheetState;
  const types = [['expense', 'Расход'], ['income', 'Доход'], ['transfer', 'Перевод'], ['alloc', 'Конверт']];
  const kind = t.type === 'income' ? 'in' : 'out';
  const cats = S.config.categories.filter((c) => c.kind === kind && (!c.archived || c.id === t.category));
  const isAdjust = t.type === 'adjust';
  const amountVal = t._raw ?? (isAdjust ? t.delta : t.amount) ?? '';

  let fields = '';
  if (t.type === 'expense' || t.type === 'income') {
    fields = `
    <div class="catgrid">${cats.map((c) => `<label class="chip"><input type="radio" name="category" value="${c.id}" ${t.category === c.id ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('')}</div>
    <label>Счёт<select name="account">${accOptions(t.account)}</select></label>`;
  } else if (t.type === 'transfer') {
    const from = t.account || 'card';
    const to = t.to && t.to !== from ? t.to : S.config.accounts.find((a) => a.id !== from && !a.archived).id;
    fields = `
    <div class="row2">
      <label>Откуда<select name="account" data-redraw>${accOptions(from)}</select></label>
      <label>Куда<select name="to" data-redraw>${accOptions(to, from)}</select></label>
    </div>
    <div class="row2">
      <label>Из конверта<select name="envelope">${envOptions(t.envelope || C.defaultEnvelope(S.config, from), from)}</select></label>
      <label>В конверт<select name="to_envelope">${envOptions(t.to_envelope || C.defaultEnvelope(S.config, to), to)}</select></label>
    </div>
    <label class="check"><input type="checkbox" name="nobudget" ${t.budget === false ? 'checked' : ''}> Возврат за трату (конверты не трогать)</label>`;
  } else if (t.type === 'alloc') {
    fields = `
    <label>Из конверта<select name="envelope">${envOptions(t.envelope || C.defaultEnvelope(S.config, S.config.accounts[0].id))}</select></label>
    <label>В конверт<select name="to_envelope">${envOptions(t.to_envelope)}</select></label>
    <p class="muted small">Деньги не двигаются — меняется только разметка бюджета.</p>`;
  } else if (isAdjust) {
    fields = `<label>Счёт<select name="account">${accOptions(t.account)}</select></label><p class="muted small">Корректировка: плюс или минус к остатку счёта.</p>`;
  }

  openSheet(`
  <form data-form="tx" class="txform" autocomplete="off">
    <div class="sheet-h"><b>${orig ? 'Операция' : 'Новая операция'}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${isAdjust ? '' : `<div class="seg">${types.map(([k, n]) => `<button type="button" class="${t.type === k ? 'on' : ''}" data-act="ttype" data-k="${k}">${n}</button>`).join('')}</div>`}
    <input class="amount" name="amount" inputmode="decimal" placeholder="0 ₽" value="${esc(amountVal)}" required ${orig ? '' : 'autofocus'}>
    <div class="amount-calc muted small center" id="calc"></div>
    ${fields}
    <div class="row2">
      <label>Дата<input type="date" name="date" value="${esc(t.date)}" required></label>
      <label>Комментарий<input name="note" value="${esc(t.note || '')}" maxlength="200"></label>
    </div>
    ${t.q ? `<div class="qbox"><p><b>Вопрос:</b> ${esc(t.q)}</p><label>Ответ<textarea name="a" rows="2">${esc(t.a || '')}</textarea></label></div>` : ''}
    ${orig?.src && orig.src !== 'app' ? `<p class="muted small">Источник: ${esc(orig.src)}</p>` : ''}
    <div class="sheet-actions">
      ${orig ? '<button type="button" class="btn danger" data-act="del">Удалить</button>' : ''}
      <button class="btn primary grow" type="submit">${orig ? 'Сохранить' : 'Добавить'}</button>
    </div>
  </form>`);
  if (!orig) setTimeout(() => $('.amount')?.focus(), 250);
}

function readSheet() {
  const f = $('form.txform');
  const fd = new FormData(f);
  const t = sheetState.cur;
  t.date = fd.get('date');
  t.note = (fd.get('note') || '').trim() || undefined;
  const raw = (fd.get('amount') || '').trim();
  const amt = raw ? parseAmount(raw) : undefined;
  if (t.type === 'adjust') t.delta = amt;
  else t.amount = amt === undefined || Number.isNaN(amt) ? (raw ? NaN : undefined) : Math.abs(amt);
  t._raw = raw;
  for (const k of ['account', 'to', 'envelope', 'to_envelope', 'category']) {
    if (fd.has(k)) t[k] = fd.get(k);
  }
  if (t.type === 'transfer') {
    if (fd.get('nobudget')) t.budget = false;
    else delete t.budget;
  }
  if (fd.has('a')) t.a = (fd.get('a') || '').trim() || undefined;
  return t;
}

function cleanTx(t) {
  const keep = {
    expense: ['account', 'category', 'envelope'],
    income: ['account', 'category', 'envelope'],
    transfer: ['account', 'to', 'envelope', 'to_envelope', 'budget'],
    alloc: ['envelope', 'to_envelope'],
    adjust: ['account', 'delta', 'envelope'],
  }[t.type];
  delete t._raw;
  const out = { id: t.id, date: t.date, type: t.type };
  if (t.type !== 'adjust') out.amount = t.amount;
  for (const k of keep) if (t[k] !== undefined && t[k] !== '') out[k] = t[k];
  // конверт расхода берём из категории; явный оставляем только если его поставил помощник
  if ((t.type === 'expense' || t.type === 'income') && sheetState?.orig?.envelope === undefined) delete out.envelope;
  if (t.type === 'transfer' && t.budget === false) {
    delete out.envelope;
    delete out.to_envelope;
  }
  if (t.type === 'transfer' && out.envelope === C.defaultEnvelope(S.config, t.account)) delete out.envelope;
  if (t.type === 'transfer' && out.to_envelope === C.defaultEnvelope(S.config, t.to)) delete out.to_envelope;
  for (const k of ['note', 'src', 'q', 'a', 'ts', 'ext']) if (t[k] !== undefined) out[k] = t[k];
  return out;
}

function checkTx(t) {
  if (t.type === 'adjust' ? !Number.isFinite(t.delta) || t.delta === 0 : !(t.amount > 0)) return 'Введите сумму';
  if ((t.type === 'expense' || t.type === 'income') && !t.category) return 'Выберите категорию';
  if (t.type === 'transfer' && t.account === t.to) return 'Счета должны отличаться';
  if (t.type === 'alloc' && t.envelope === t.to_envelope) return 'Конверты должны отличаться';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) return 'Неверная дата';
  return '';
}

async function saveTx(t, old) {
  const ym = C.monthOf(t.date);
  const label = `${t.type} ${t.amount ?? t.delta} ${txTitle(t)}`;
  if (old && C.monthOf(old.date) !== ym) await removeTx(old, true);
  const r = await S.repo.mutateJSON(
    `data/tx/${ym}.json`,
    (d) => {
      d.tx = d.tx || [];
      const i = d.tx.findIndex((x) => x.id === t.id);
      if (i >= 0) d.tx[i] = t;
      else d.tx.push(t);
      d.tx = C.sortTx(d.tx);
      return d;
    },
    `app: ${old ? 'изменение' : 'новая'} — ${label}`,
    { month: ym, tx: [] },
  );
  S.months[ym] = { sha: r.sha, tx: r.data.tx };
}

async function removeTx(t, moving = false) {
  const ym = C.monthOf(t.date);
  const r = await S.repo.mutateJSON(
    `data/tx/${ym}.json`,
    (d) => ({ ...d, tx: (d.tx || []).filter((x) => x.id !== t.id) }),
    `app: ${moving ? 'перенос' : 'удаление'} — ${t.type} ${t.amount ?? t.delta} ${txTitle(t)}`,
    { month: ym, tx: [] },
  );
  S.months[ym] = { sha: r.sha, tx: r.data.tx };
}

async function busy(fn) {
  if (S.busy) return;
  S.busy = true;
  document.body.classList.add('busy');
  try {
    await fn();
  } catch (e) {
    fail(e);
  } finally {
    S.busy = false;
    document.body.classList.remove('busy');
  }
}

// ---------- события ----------

function findTx(id) {
  return allTx().find((t) => t.id === id);
}

function onClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) {
    if (e.target.id === 'sheet') closeSheet();
    return;
  }
  const act = b.dataset.act;
  if (act.startsWith('cfg-')) return cfgAction(act, b);
  switch (act) {
    case 'nav':
      if (b.dataset.view === 'q') S.filter = {};
      go(b.dataset.view);
      break;
    case 'add':
      txSheet(null, b.dataset.type ? { type: b.dataset.type } : {});
      break;
    case 'edit': {
      const t = findTx(b.dataset.id);
      if (t) txSheet(t);
      break;
    }
    case 'ttype':
      readSheetSafe();
      sheetState.cur.type = b.dataset.k;
      if (b.dataset.k !== 'expense' && b.dataset.k !== 'income') delete sheetState.cur.category;
      else if (sheetState.cur.category && !S.config.categories.find((c) => c.id === sheetState.cur.category && c.kind === (b.dataset.k === 'income' ? 'in' : 'out'))) delete sheetState.cur.category;
      drawSheet();
      break;
    case 'sheet-close':
      closeSheet();
      break;
    case 'del':
      if (!confirmDel(b)) break;
      busy(async () => {
        await removeTx(sheetState.orig);
        closeSheet();
        toast('Удалено');
        rerender();
      });
      break;
    case 'cat':
      S.filter = { category: b.dataset.id, ...(S.view === 'rep' ? rangeFilter() : {}) };
      go('ops');
      break;
    case 'env':
      S.filter = { envelope: b.dataset.id, ...(S.view === 'rep' ? rangeFilter() : {}) };
      go('ops');
      break;
    case 'ftype':
      S.filter = { ...S.filter, type: b.dataset.k || undefined, questions: undefined };
      rerender();
      break;
    case 'fq':
      S.filter = { ...S.filter, questions: !S.filter.questions, type: undefined };
      rerender();
      break;
    case 'fclear':
      S.filter = {};
      rerender();
      break;
    case 'settle': {
      const R = C.compute(S.config, allTx());
      const s = R.settle[+b.dataset.i];
      if (!s) break;
      busy(async () => {
        await saveTx({ id: C.newId(), date: C.today(), type: 'transfer', amount: s.amount, account: s.from, to: s.to, budget: false, note: 'выравнивание', src: 'app', ts: new Date().toISOString() });
        toast('Записал перевод');
        rerender();
      });
      break;
    }
    case 'range':
      S.range = b.dataset.k;
      rerender();
      break;
    case 'csv': {
      const [from, to] = rangeOf(S.range);
      download(`finance_${from}_${to}.csv`, C.toCSV(S.config, allTx().filter((t) => C.inRange(t, from, to))));
      break;
    }
    case 'print':
      window.print();
      break;
    case 'theme':
      localStorage.setItem('pocket.theme', b.dataset.k);
      applyTheme();
      rerender();
      break;
    case 'refresh':
      busy(async () => {
        await loadAll();
        toast('Обновлено');
        rerender();
      });
      break;
    case 'lock':
      lock();
      break;
    case 'reset':
      if (b.dataset.sure !== '1') {
        b.dataset.sure = '1';
        b.textContent = 'Точно? Нажмите ещё раз';
        break;
      }
      V.wipe();
      lock();
      showSetup();
      break;
  }
}

function confirmDel(b) {
  if (b.dataset.sure === '1') return true;
  b.dataset.sure = '1';
  b.textContent = 'Точно удалить?';
  return false;
}

function rangeFilter() {
  const [from, to] = rangeOf(S.range);
  return { from, to };
}

function readSheetSafe() {
  try {
    readSheet();
  } catch {
    /* пустая форма */
  }
}

function onChange(e) {
  if (e.target.matches('[data-cfg-redraw]')) {
    const f = e.target.form;
    const fd = new FormData(f);
    const id = f.dataset.id || null;
    const base = S.config.categories.find((c) => c.id === id) || {};
    cfgSheet('cat', id, null, { ...base, name: fd.get('name'), kind: e.target.value, envelope: base.envelope || S.config.envelopes.find((x) => !x.archived)?.id });
    return;
  }
  if (e.target.matches('[data-redraw]')) {
    readSheetSafe();
    const t = sheetState.cur;
    if (t.to === t.account) t.to = undefined;
    t.envelope = undefined;
    t.to_envelope = undefined;
    drawSheet();
  }
  if (e.target.closest('form[data-form="range"]')) {
    const fd = new FormData(e.target.form);
    S.custom = { from: fd.get('from'), to: fd.get('to') };
    rerender();
  }
}

async function onSubmit(e) {
  const f = e.target;
  const kind = f.dataset.form;
  if (!kind) return;
  e.preventDefault();
  const fd = new FormData(f);

  if (kind === 'setup') {
    if (fd.get('pin') !== fd.get('pin2')) return showSetup('PIN не совпадает');
    const meta = { owner: fd.get('owner').trim(), repo: fd.get('repo').trim(), branch: fd.get('branch').trim() };
    const repo = new Repo({ ...meta, token: fd.get('token').trim() });
    try {
      f.querySelector('button[type=submit]').disabled = true;
      const info = await repo.check();
      if (!info) return showSetup('Репозиторий не найден или токен не даёт к нему доступа');
      if (!info.private) return showSetup('Репозиторий публичный! Данные должны лежать только в приватном.');
      await V.seal(fd.get('token').trim(), fd.get('pin'), meta);
      start(repo);
    } catch (err) {
      showSetup(err.status === 401 ? 'GitHub не принял токен' : err.message);
    }
    return;
  }

  if (kind === 'unlock') {
    const v = V.load();
    try {
      f.querySelector('button[type=submit]').disabled = true;
      const token = await V.open(v, fd.get('pin'));
      start(new Repo({ ...v.meta, token }));
    } catch (err) {
      showLock(err.message);
    }
    return;
  }

  if (kind === 'search') {
    S.filter = { ...S.filter, q: fd.get('q') };
    rerender();
    return;
  }

  if (kind === 'tx') {
    const t = readSheet();
    const err = checkTx(t);
    if (err) return toast(err, 'err');
    const orig = sheetState.orig;
    if (!orig) {
      t.id = C.newId();
      t.src = 'app';
      t.ts = new Date().toISOString();
    }
    if (t.a && !orig?.a) t.a_ts = new Date().toISOString();
    if (t.account && (t.type === 'expense' || t.type === 'income')) {
      S.lastAcc = t.account;
      localStorage.setItem('pocket.lastAcc', t.account);
    }
    const clean = cleanTx(t);
    if (t.a_ts) clean.a_ts = t.a_ts;
    busy(async () => {
      await saveTx(clean, orig);
      closeSheet();
      toast(orig ? 'Сохранено' : 'Добавлено');
      rerender();
    });
    return;
  }

  if (kind === 'cfg') return submitCfg(f);
  if (kind === 'cfg-open') {
    const date = fd.get('date');
    const balances = {};
    for (const a of S.config.accounts) {
      const v = num(fd.get(`b_${a.id}`));
      if (v) balances[a.id] = v;
    }
    busy(async () => {
      await saveConfig((d) => ({ ...d, opening: { date, balances } }), 'входящие остатки');
      toast('Сохранено');
      go('home');
    });
    return;
  }
  if (kind === 'cfg-gen') {
    const v = num(fd.get('pim'));
    busy(async () => {
      await saveConfig((d) => ({ ...d, period_income_min: v ?? 20000 }), 'общие');
      toast('Сохранено');
      rerender();
    });
    return;
  }
  if (kind === 'answer') {
    const t = findTx(f.dataset.id);
    if (!t) return;
    const next = { ...t, a: fd.get('a').trim(), a_ts: new Date().toISOString() };
    busy(async () => {
      await saveTx(next, t);
      toast('Ответ сохранён');
      rerender();
    });
  }
}

// ---------- тема ----------

function applyTheme() {
  const th = localStorage.getItem('pocket.theme') || 'auto';
  if (th === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = th;
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// ================= Справочники: редактирование config =================

const TYPE_NAMES = { period: 'на период', fixed: 'обязательные', reserve: 'подушка', goal: 'цель' };
const KIND_NAMES = { card: 'карта', savings: 'накопительный', cash: 'наличные', other: 'другое' };
const ACCRUAL_NAMES = { '': 'без процентов', daily: 'на ежедневный остаток', min: 'на минимальный остаток' };

const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
function slug(name, taken) {
  let b = name.toLowerCase().split('').map((c) => TR[c] ?? c).join('').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'x';
  let id = b, i = 2;
  while (taken.has(id)) id = `${b}_${i++}`;
  return id;
}

function usage() {
  const tx = allTx();
  const u = { cat: new Map(), env: new Map(), acc: new Map() };
  const inc = (m, k) => k && m.set(k, (m.get(k) || 0) + 1);
  for (const t of tx) {
    inc(u.cat, t.category);
    inc(u.env, t.envelope);
    inc(u.env, t.to_envelope);
    inc(u.acc, t.account);
    inc(u.acc, t.to);
  }
  return u;
}

async function saveConfig(fn, msg) {
  const r = await S.repo.mutateJSON('data/config.json', fn, `app: настройки — ${msg}`);
  S.config = r.data;
}

const back = '<button class="btn link back" data-act="nav" data-view="set">← Настройки</button>';
const moveBtns = (kind, id) => `<span class="mv"><button class="icon-btn sm" data-act="cfg-move" data-kind="${kind}" data-id="${esc(id)}" data-dir="-1" aria-label="Выше">↑</button><button class="icon-btn sm" data-act="cfg-move" data-kind="${kind}" data-id="${esc(id)}" data-dir="1" aria-label="Ниже">↓</button></span>`;

function cfgRow(kind, item, sub) {
  return `<div class="cfg-row ${item.archived ? 'arch' : ''}">
    <button class="cfg-main" data-act="cfg-edit" data-kind="${kind}" data-id="${esc(item.id)}"><span>${esc(item.name)}</span><span class="muted small">${sub}</span></button>
    ${item.archived ? '' : moveBtns(kind, item.id)}
  </div>`;
}

function renderCfgCat() {
  const x = ix();
  const part = (kind, title) => {
    const list = S.config.categories.filter((c) => c.kind === kind);
    const act = list.filter((c) => !c.archived), arch = list.filter((c) => c.archived);
    return `<section class="card"><div class="h3row"><h3>${title}</h3><button class="btn link" data-act="cfg-new" data-kind="cat" data-sub="${kind}">+ Добавить</button></div>
      ${act.map((c) => cfgRow('cat', c, kind === 'out' ? esc(x.env.get(c.envelope)?.name || 'без конверта') : '')).join('')}
      ${arch.length ? `<details><summary class="muted small">Архив (${arch.length})</summary>${arch.map((c) => cfgRow('cat', c, 'в архиве')).join('')}</details>` : ''}
    </section>`;
  };
  return `${back}${part('out', 'Расходы')}${part('in', 'Доходы')}`;
}

function renderCfgEnv() {
  const R = C.compute(S.config, allTx());
  return `${back}<p class="muted small">Конверт — это бюджет внутри счёта. Цели: сумма и срок, приложение посчитает, сколько откладывать за период.</p>
  ${S.config.accounts.filter((a) => !a.archived).map((a) => {
    const list = S.config.envelopes.filter((e) => e.account === a.id);
    return `<section class="card"><div class="h3row"><h3>${esc(a.name)}</h3><button class="btn link" data-act="cfg-new" data-kind="env" data-sub="${a.id}">+ Конверт</button></div>
      ${list.filter((e) => !e.archived).map((e) => cfgRow('env', e, `${TYPE_NAMES[e.type] || e.type}${e.target ? ` · цель ${fmt(e.target)}` : ''}${e.deadline ? ` до ${C.fmtDate(e.deadline)}` : ''} · ${fmt(R.budget[e.id] || 0)}`)).join('') || '<p class="muted small">Конвертов нет — все деньги счёта в «Нераспределено».</p>'}
      ${list.some((e) => e.archived) ? `<details><summary class="muted small">Архив</summary>${list.filter((e) => e.archived).map((e) => cfgRow('env', e, 'в архиве')).join('')}</details>` : ''}
    </section>`;
  }).join('')}`;
}

function renderCfgAcc() {
  const R = C.compute(S.config, allTx());
  const act = S.config.accounts.filter((a) => !a.archived), arch = S.config.accounts.filter((a) => a.archived);
  return `${back}<section class="card"><div class="h3row"><h3>Счета</h3><button class="btn link" data-act="cfg-new" data-kind="acc">+ Счёт</button></div>
    ${act.map((a) => cfgRow('acc', a, `${KIND_NAMES[a.kind] || a.kind}${a.rate ? ` · ${a.rate}%` : ''} · ${fmt(R.money[a.id] || 0)}`)).join('')}
    ${arch.length ? `<details><summary class="muted small">Архив (${arch.length})</summary>${arch.map((a) => cfgRow('acc', a, 'в архиве')).join('')}</details>` : ''}
  </section>`;
}

function renderCfgOpen() {
  const op = S.config.opening || { date: C.today(), balances: {} };
  return `${back}<form class="card" data-form="cfg-open">
    <p class="muted small">Сколько было на каждом счёте в день старта учёта. Операции раньше этой даты в расчёте не участвуют.</p>
    <label>Дата старта<input type="date" name="date" value="${esc(op.date)}" required></label>
    ${S.config.accounts.filter((a) => !a.archived || op.balances?.[a.id]).map((a) => `<label>${esc(a.name)}<input name="b_${a.id}" inputmode="decimal" value="${op.balances?.[a.id] ?? ''}" placeholder="0"></label>`).join('')}
    <button class="btn primary" type="submit">Сохранить</button>
  </form>`;
}

function renderCfgGen() {
  return `${back}<form class="card" data-form="cfg-gen">
    <label>Доход, с которого начинается новый период, ₽<input name="pim" inputmode="numeric" value="${S.config.period_income_min ?? 20000}"></label>
    <p class="muted small">Период на обзоре и в отчётах считается с последнего дохода не меньше этой суммы.</p>
    <button class="btn primary" type="submit">Сохранить</button>
  </form>`;
}

function cfgSheet(kind, id, sub, override) {
  const isNew = !id;
  const x = ix();
  const u = usage();
  let item, body;
  if (kind === 'cat') {
    item = override || (isNew ? { kind: sub || 'out', envelope: S.config.envelopes.find((e) => !e.archived)?.id } : S.config.categories.find((c) => c.id === id));
    body = `
      <label>Название<input name="name" value="${esc(item.name || '')}" required maxlength="40"></label>
      <label>Тип<select name="kind" data-cfg-redraw><option value="out" ${item.kind === 'out' ? 'selected' : ''}>Расход</option><option value="in" ${item.kind === 'in' ? 'selected' : ''}>Доход</option></select></label>
      ${item.kind === 'out' ? `<label>Конверт<select name="envelope">${envOptions(item.envelope)}</select></label>
      ${!isNew && u.cat.get(id) ? `<label class="check"><input type="checkbox" name="keep_old"> Старые операции оставить в прежнем конверте</label><p class="muted small">Без галки прошлые траты этой категории тоже переедут в новый конверт, и остатки пересчитаются.</p>` : ''}` : ''}
      ${!isNew ? `<p class="muted small">Операций с этой категорией: ${u.cat.get(id) || 0}</p>` : ''}`;
  } else if (kind === 'env') {
    item = isNew ? { account: sub, type: 'period' } : S.config.envelopes.find((e) => e.id === id);
    body = `
      <label>Название<input name="name" value="${esc(item.name || '')}" required maxlength="40"></label>
      <div class="row2">
        <label>Счёт<select name="account">${accOptions(item.account)}</select></label>
        <label>Тип<select name="type">${Object.entries(TYPE_NAMES).map(([k, n]) => `<option value="${k}" ${item.type === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      </div>
      <div class="row2">
        <label>Цель, ₽<input name="target" inputmode="decimal" value="${item.target ?? ''}" placeholder="нет"></label>
        <label>Срок<input type="date" name="deadline" value="${esc(item.deadline || '')}"></label>
      </div>
      <label>Лимит на период, ₽<input name="limit" inputmode="decimal" value="${item.limit ?? ''}" placeholder="нет"></label>
      ${item.type === 'reserve' ? `<label>Цель подушки, месяцев расходов<input name="target_months" inputmode="numeric" value="${item.target_months ?? ''}"></label>` : ''}
      <label>Заметка<input name="note" value="${esc(item.note || '')}" maxlength="200"></label>`;
  } else {
    item = isNew ? { kind: 'savings', accrual: 'min' } : S.config.accounts.find((a) => a.id === id);
    const envs = S.config.envelopes.filter((e) => e.account === item.id && !e.archived);
    body = `
      <label>Название<input name="name" value="${esc(item.name || '')}" required maxlength="40"></label>
      <div class="row2">
        <label>Вид<select name="kind">${Object.entries(KIND_NAMES).map(([k, n]) => `<option value="${k}" ${item.kind === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label>Ставка, % годовых<input name="rate" inputmode="decimal" value="${item.rate ?? ''}" placeholder="нет"></label>
      </div>
      <label>Проценты<select name="accrual">${Object.entries(ACCRUAL_NAMES).map(([k, n]) => `<option value="${k}" ${(item.accrual || '') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      ${!isNew ? `<label>Куда падают деньги по умолчанию<select name="default_envelope"><option value="">Нераспределено</option>${envs.map((e) => `<option value="${e.id}" ${item.default_envelope === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>` : `<label class="check"><input type="checkbox" name="mk_env" checked> Сразу создать одноимённый конверт-цель</label>`}
      <label>Заметка<input name="note" value="${esc(item.note || '')}" maxlength="200"></label>`;
  }
  const used = !isNew && ((kind === 'cat' && u.cat.get(id)) || (kind === 'env' && (u.env.get(id) || S.config.categories.some((c) => c.envelope === id) || S.config.accounts.some((a) => a.default_envelope === id))) || (kind === 'acc' && (u.acc.get(id) || S.config.envelopes.some((e) => e.account === id) || S.config.opening?.balances?.[id])));
  const title = { cat: 'Категория', env: 'Конверт', acc: 'Счёт' }[kind];
  openSheet(`<form data-form="cfg" data-kind="${kind}" data-id="${esc(id || '')}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>${isNew ? `Новый: ${title.toLowerCase()}` : title}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${body}
    <div class="sheet-actions">
      ${!isNew ? (item.archived ? `<button type="button" class="btn" data-act="cfg-arch" data-kind="${kind}" data-id="${esc(id)}" data-v="0">Вернуть из архива</button>`
        : used ? `<button type="button" class="btn danger" data-act="cfg-arch" data-kind="${kind}" data-id="${esc(id)}" data-v="1">В архив</button>`
        : `<button type="button" class="btn danger" data-act="cfg-del" data-kind="${kind}" data-id="${esc(id)}">Удалить</button>`) : ''}
      <button class="btn primary grow" type="submit">${isNew ? 'Добавить' : 'Сохранить'}</button>
    </div>
  </form>`);
}

const LIST = { cat: 'categories', env: 'envelopes', acc: 'accounts' };
const num = (v) => {
  const n = parseAmount(v);
  return v && String(v).trim() && Number.isFinite(n) ? n : undefined;
};

async function submitCfg(f) {
  const kind = f.dataset.kind, id = f.dataset.id;
  const fd = new FormData(f);
  const name = (fd.get('name') || '').trim();
  if (!name) return toast('Введите название', 'err');
  const taken = new Set([...S.config.categories, ...S.config.envelopes, ...S.config.accounts].map((x) => x.id));
  const newId = id || slug(name, taken);
  const patch = { name };
  const opt = (k, v) => (patch[k] = v === '' || v === undefined || v === null ? undefined : v);
  let oldEnv = null, keepOld = false, mkEnv = false;
  if (kind === 'cat') {
    patch.kind = fd.get('kind');
    if (patch.kind === 'out') opt('envelope', fd.get('envelope'));
    else patch.envelope = undefined;
    oldEnv = S.config.categories.find((c) => c.id === id)?.envelope;
    keepOld = !!fd.get('keep_old') && oldEnv && oldEnv !== patch.envelope;
  } else if (kind === 'env') {
    patch.account = fd.get('account');
    patch.type = fd.get('type');
    opt('target', num(fd.get('target')));
    opt('deadline', fd.get('deadline'));
    opt('limit', num(fd.get('limit')));
    if (fd.has('target_months')) opt('target_months', num(fd.get('target_months')));
    opt('note', (fd.get('note') || '').trim());
  } else {
    patch.kind = fd.get('kind');
    opt('rate', num(fd.get('rate')));
    opt('accrual', fd.get('accrual'));
    if (fd.has('default_envelope')) opt('default_envelope', fd.get('default_envelope'));
    opt('note', (fd.get('note') || '').trim());
    mkEnv = !id && !!fd.get('mk_env');
  }
  busy(async () => {
    if (keepOld) await stampEnvelope(id, oldEnv);
    await saveConfig((d) => {
      const list = d[LIST[kind]];
      let it = list.find((x) => x.id === newId);
      if (!it) {
        it = { id: newId };
        list.push(it);
      }
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete it[k];
        else it[k] = v;
      }
      if (mkEnv) {
        const eid = taken.has(newId) ? slug(name, new Set([...taken, newId])) : newId;
        d.envelopes.push({ id: eid, name, account: newId, type: 'goal' });
        it.default_envelope = eid;
      }
      return d;
    }, `${id ? 'изменение' : 'новое'}: ${name}`);
    closeSheet();
    toast('Сохранено');
    rerender();
  });
}

// Проставить старый конверт явно во всех прошлых операциях категории.
async function stampEnvelope(catId, env) {
  for (const ym of Object.keys(S.months)) {
    if (!S.months[ym].tx.some((t) => t.category === catId && !t.envelope)) continue;
    const r = await S.repo.mutateJSON(`data/tx/${ym}.json`, (d) => {
      for (const t of d.tx) if (t.category === catId && !t.envelope && t.type === 'expense') t.envelope = env;
      return d;
    }, `app: закрепить конверт ${env} за прошлыми операциями ${catId}`, { month: ym, tx: [] });
    S.months[ym] = { sha: r.sha, tx: r.data.tx };
  }
}

function cfgAction(act, b) {
  const kind = b.dataset.kind, id = b.dataset.id;
  if (act === 'cfg-new') return cfgSheet(kind, null, b.dataset.sub);
  if (act === 'cfg-edit') return cfgSheet(kind, id);
  if (act === 'cfg-move') {
    const dir = +b.dataset.dir;
    return busy(async () => {
      await saveConfig((d) => {
        const list = d[LIST[kind]];
        const i = list.findIndex((x) => x.id === id);
        const it = list[i];
        // ищем соседа той же группы (вид категории / счёт конверта), пропуская архив
        let j = i + dir;
        const same = (x) => !x.archived && (kind !== 'cat' || x.kind === it.kind) && (kind !== 'env' || x.account === it.account);
        while (j >= 0 && j < list.length && !same(list[j])) j += dir;
        if (j < 0 || j >= list.length) return d;
        [list[i], list[j]] = [list[j], list[i]];
        return d;
      }, `порядок: ${id}`);
      rerender();
    });
  }
  if (act === 'cfg-arch') {
    const v = b.dataset.v === '1';
    if (v && kind !== 'cat') {
      const R = C.compute(S.config, allTx());
      const bal = kind === 'acc' ? R.money[id] : R.budget[id];
      if (Math.abs(bal || 0) >= 0.01) return toast(`Сначала переведите остаток ${fmt(bal)}`, 'err');
    }
    return busy(async () => {
      await saveConfig((d) => {
        const it = d[LIST[kind]].find((x) => x.id === id);
        if (v) it.archived = true;
        else delete it.archived;
        return d;
      }, `${v ? 'в архив' : 'из архива'}: ${id}`);
      closeSheet();
      rerender();
    });
  }
  if (act === 'cfg-del') {
    if (!confirmDel(b)) return;
    return busy(async () => {
      await saveConfig((d) => {
        d[LIST[kind]] = d[LIST[kind]].filter((x) => x.id !== id);
        if (d.opening?.balances) delete d.opening.balances[id];
        return d;
      }, `удаление: ${id}`);
      closeSheet();
      rerender();
    });
  }
}
