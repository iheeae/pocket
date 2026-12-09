import * as C from './core.js';
import { Repo, ApiError } from './gh.js';
import * as V from './vault.js';
import { $, $$, esc, toast, download, parseAmount, openSheet, closeSheet } from './ui.js';
import { makeXlsx } from './xlsx.js';
import './dropdown.js';
import * as O from './offline.js';
import * as Q from './qr.js';
import * as B from './mascot.js';
import { barsHTML, applyWidths, columnsSVG, attachTooltip, lineSVG, attachLineTooltip, barsSVG, legendHTML, calendarHTML } from './charts.js';

const APP_VERSION = '1.17.2';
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
  lastAcc: localStorage.getItem('pocket.lastAcc') || '',
  busy: false,
  hiddenAt: 0,
};

const fmt = (v, o) => C.fmtMoney(v, o);
// сумма в валюте счёта
const fmtA = (v, acc, o = {}) => C.fmtMoney(v, { ...o, cur: C.accCur(S.config, acc) });
const isForeign = (acc) => C.accCur(S.config, acc) !== C.baseCur(S.config);
// иконка из спрайта в index.html
const I = (n, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
// значок «i» с подсказкой по наведению/тапу
const H = (text) => `<span class="hint" role="button" tabindex="0" data-tip="${esc(text)}" aria-label="Подсказка">${I('info')}</span>`;
const busya = (state = 'wait', cls = '') => (B.enabled() ? `<span class="busya-slot ${cls}" data-busya="${state}" aria-hidden="true"></span>` : '');
const empty = (text, state = 'wait') => `<div class="empty-st">${busya(state)}<p class="muted">${text}</p></div>`;
const fmtS = (d) => `${+d.slice(8)} ${M_SHORT[+d.slice(5, 7) - 1]}`;
// счёт по умолчанию и счёт для обязательных платежей — из настроек, без зашитых id
const actAcc = () => S.config.accounts.filter((a) => !a.archived);
const defAcc = () => (actAcc().some((a) => a.id === S.config.defaults?.account) ? S.config.defaults.account : (actAcc().find((a) => a.kind === 'card') || actAcc()[0])?.id);
const payAcc = () => {
  const d = S.config.defaults?.payments;
  if (actAcc().some((a) => a.id === d)) return d;
  const fixed = S.config.envelopes.find((e) => e.type === 'fixed' && !e.archived);
  return fixed ? fixed.account : defAcc();
};
const lastAcc = () => (actAcc().some((a) => a.id === S.lastAcc) ? S.lastAcc : defAcc());
// иконка: первый графемный кластер
const ico = (x) => (x?.icon ? [...new Intl.Segmenter('ru', { granularity: 'grapheme' }).segment(x.icon)][0]?.segment || '' : '');
const withIco = (x) => (ico(x) ? `${ico(x)} ${x.name}` : x.name);
const allTx = () => Object.values(S.months).flatMap((m) => m.tx);
const ix = () => C.index(S.config);

// ---------- подсказки ----------
const tipEl = document.createElement('div');
tipEl.className = 'tipg';
tipEl.hidden = true;
document.body.appendChild(tipEl);
let tipFor = null;
function showTip(el) {
  tipFor = el;
  tipEl.textContent = el.dataset.tip;
  tipEl.hidden = false;
  const r = el.getBoundingClientRect();
  const w = Math.min(300, innerWidth - 24);
  tipEl.style.maxWidth = `${w}px`;
  const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
  const left = Math.max(12, Math.min(innerWidth - tw - 12, r.left + r.width / 2 - tw / 2));
  const below = r.bottom + 8 + th < innerHeight - 90;
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${below ? r.bottom + 8 : r.top - th - 8}px`;
  tipEl.classList.add('show');
}
function hideTip() {
  tipFor = null;
  tipEl.hidden = true;
  tipEl.classList.remove('show');
}
const canHover = matchMedia('(hover: hover)').matches;
document.addEventListener('mouseover', (e) => {
  if (!canHover) return;
  const h = e.target.closest('.hint');
  if (h) showTip(h);
  else if (tipFor) hideTip();
});
document.addEventListener('click', (e) => {
  const h = e.target.closest('.hint');
  if (h) {
    e.preventDefault();
    e.stopPropagation();
    if (tipFor === h && !canHover) hideTip();
    else showTip(h);
    return;
  }
  if (tipFor) hideTip();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideTip();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('hint')) {
    e.preventDefault();
    showTip(e.target);
  }
});
addEventListener('scroll', () => tipFor && hideTip(), { passive: true });

// ---------- запуск ----------

applyTheme();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
document.addEventListener('click', onClick);
document.addEventListener('submit', onSubmit);
document.addEventListener('change', onChange);
document.addEventListener('input', (e) => {
  if (e.target.matches('[data-autocat]')) return autoCat(e.target.value);
  if (e.target.matches('[name=split_amt], .amount') && sheetState?.cur.split) updateSplitLeft();
  if (e.target.matches('.txform .amount') && $('#xenv')?.innerHTML) updateXenv();
  if (!e.target.matches('.amount')) return;
  const v = e.target.value;
  const n = parseAmount(v);
  const c = $('#calc');
  if (c) c.textContent = /\d[+-]/.test(v) && Number.isFinite(n) ? `= ${fmt(n)}` : '';
});
document.addEventListener('change', async (e) => {
  if (e.target.name !== 'qrfile' || !e.target.files?.[0]) return;
  try {
    const code = await Q.fromImage(e.target.files[0]);
    if (code) applyQr(code);
    else qrSheet('На фото не нашёлся QR — снимите ближе и ровнее');
  } catch (err) {
    qrSheet(`Не получилось прочитать фото: ${err.message}`);
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) Q.stop();
  if (document.hidden) S.hiddenAt = Date.now();
  else if (S.repo && S.hiddenAt && Date.now() - S.hiddenAt > LOCK_AFTER_MS) lock('Заблокировано после простоя');
});

const vault = V.load();
vault ? showLock() : showSetup();

// ---------- вход ----------

function shell(on) {
  $('#nav').hidden = !on;
  $('#fab').hidden = !on;
  $('#hdr-actions').hidden = !on;
}

function showSetup(err = '', fresh = false) {
  shell(false);
  $('#title').textContent = 'Подключение';
  $('#main').innerHTML = `
  <form class="card auth" data-form="setup" autocomplete="off">
    <p class="muted">Приватный репозиторий GitHub ${H('Нужен fine-grained токен с доступом только к этому репозиторию и правом Contents: Read and write. Пошаговая инструкция — в README проекта.')}</p>
    <div class="row2">
      <label>Владелец<input name="owner" value="${esc(fresh ? '' : localStorage.getItem('pocket.owner') || '')}" placeholder="логин GitHub" required autocapitalize="off"></label>
      <label>Репозиторий<input name="repo" value="${esc(fresh ? '' : localStorage.getItem('pocket.repo') || '')}" placeholder="finance" required autocapitalize="off"></label>
    </div>
    <details class="adv"><summary class="muted small">Дополнительно</summary>
      <label>Ветка<input name="branch" value="" placeholder="основная ветка репозитория" autocapitalize="off"></label>
      <label><span class="lt">Название ${H('Как подписать это хранилище в списке, если их несколько: «Личное», «Семья», «Работа».')}</span><input name="label" maxlength="30" placeholder="Личное"></label>
    </details>
    <label>Токен<input name="token" type="password" required placeholder="github_pat_…" autocomplete="off"></label>
    <label><span class="lt">PIN или пароль ${H('Токен хранится только в этом браузере, зашифрованный PIN. Минимум 6 символов.')}</span><input name="pin" type="password" required minlength="6" inputmode="numeric" autocomplete="new-password"></label>
    <label>Ещё раз<input name="pin2" type="password" required minlength="6" inputmode="numeric" autocomplete="new-password"></label>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button class="btn primary" type="submit">Подключить</button>
    ${V.extras().length && !V.load() ? '<button class="btn link" type="button" data-act="vault-cancel">Отмена</button>' : ''}
  </form>`;
}

function showLock(msg = '') {
  shell(false);
  $('#title').textContent = 'Карман';
  $('#main').innerHTML = `
  <form class="card auth lock" data-form="unlock" autocomplete="off">
    ${B.enabled() ? `<div class="lock-busya" data-busya="${msg ? 'fail' : 'hello'}" data-busya-then="idle"></div>` : `<div class="lock-ico" aria-hidden="true">${I('pocket')}</div>`}
    ${V.extras().length ? `<p class="center small"><b>${esc(V.label(V.load()))}</b></p><div class="chips center">${V.extras().map((x, i) => `<button type="button" class="chip" data-act="vault-use" data-i="${i}">${esc(V.label(x))}</button>`).join('')}</div>` : ''}
    <label>PIN<input name="pin" type="password" inputmode="numeric" required autofocus autocomplete="current-password"></label>
    ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
    <button class="btn primary" type="submit">Открыть</button>
    <button class="btn link" type="button" data-act="reset">Сбросить подключение</button>
  </form>`;
  setTimeout(() => $('input[name=pin]')?.focus(), 50);
}

function lock(msg) {
  S.repo = null;
  S.ckey = null;
  S.offline = false;
  $('#offbar')?.remove();
  S.months = {};
  S.config = null;
  closeSheet();
  showLock(msg);
}

const repoId = () => `${S.repo.owner}/${S.repo.repo}`;

async function start(repo) {
  S.repo = repo;
  S.offline = false;
  try {
    S.ckey = await O.keyFrom(repo._token, `${repo.owner}/${repo.repo}`);
  } catch {
    S.ckey = null;
  }
  shell(true);
  $('#main').innerHTML = `${busya('work', 'load')}<div class="skel" aria-label="Загрузка"><i></i><i></i><i></i><i></i></div>`;
  try {
    if (!(await repo.branchExists(repo.branch))) {
      const info = await repo.check();
      if (info?.default_branch && info.default_branch !== repo.branch) {
        repo.branch = info.default_branch;
        const v = V.load();
        if (v) {
          v.meta = { ...v.meta, branch: repo.branch };
          localStorage.setItem('pocket.vault.v1', JSON.stringify(v));
        }
      }
    }
    await loadAll();
    go(S.view);
  } catch (e) {
    if (O.isNet(e) && (await startOffline())) return;
    if (e.empty) {
      const hasData = (await S.repo.list('data').catch(() => [])).length || (await S.repo.list('data/tx').catch(() => [])).length;
      if (hasData) return fail(new Error('В репозитории есть данные, но нет data/config.json — что-то не так, первый запуск не предлагаю'));
      return showInit();
    }
    fail(e);
  }
}

// ---------- офлайн ----------
async function startOffline() {
  if (!S.ckey) return false;
  const c = await O.loadCache(repoId(), S.ckey);
  if (!c?.config) return false;
  S.config = c.config;
  S.months = c.months || {};
  S.plans = c.plans || {};
  const q = await O.loadQueue(repoId(), S.ckey);
  applyQueueLocal(q);
  S.offline = true;
  S.cacheTs = c.ts;
  offlineBar();
  go(S.view);
  return true;
}

function applyQueueLocal(q) {
  const byM = {};
  for (const o of q) (byM[o.month] ||= []).push(o);
  for (const [ym, ops] of Object.entries(byM)) S.months[ym] = { sha: S.months[ym]?.sha, tx: C.sortTx(O.applyOps(S.months[ym]?.tx, ops)) };
}

let cacheTimer;
function saveCacheSoon() {
  if (!S.ckey || !S.config) return;
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => O.saveCache(repoId(), S.ckey, { config: S.config, months: S.months, plans: S.plans }), 400);
}

async function queueOps(ops) {
  const q = await O.loadQueue(repoId(), S.ckey);
  q.push(...ops);
  await O.saveQueue(repoId(), S.ckey, q);
  applyQueueLocal(ops);
  saveCacheSoon();
  S.offline = true;
  offlineBar(q.length);
}

async function flushQueue() {
  if (!S.ckey) return 0;
  const q = await O.loadQueue(repoId(), S.ckey);
  if (!q.length) return 0;
  const byM = {};
  for (const o of q) (byM[o.month] ||= []).push(o);
  for (const [ym, ops] of Object.entries(byM)) {
    const r = await S.repo.mutateJSON(`data/tx/${ym}.json`, (d) => ({ ...d, tx: C.sortTx(O.applyOps(d.tx, ops)) }), `app: записано без сети (${ops.length})`, { month: ym, tx: [] });
    S.months[ym] = { sha: r.sha, tx: r.data.tx };
  }
  await O.saveQueue(repoId(), S.ckey, []);
  return q.length;
}

async function offlineBar(n) {
  if (n === undefined && S.ckey && S.repo) n = (await O.loadQueue(repoId(), S.ckey)).length;
  let bar = $('#offbar');
  if (!S.offline && !n) return bar?.remove();
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'offbar';
    bar.className = 'offbar';
    document.body.appendChild(bar);
  }
  bar.innerHTML = `${S.offline ? 'Нет сети' : 'Сеть есть'}${n ? ` · не отправлено: <b>${n}</b>` : ''}${S.offline && S.cacheTs ? ` · данные на ${new Date(S.cacheTs).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}${!S.offline && n ? ' <button class="btn link small" data-act="flush">Отправить</button>' : ''}`;
}

async function goOnline() {
  if (!S.repo || S.busy) return;
  try {
    const n = await flushQueue();
    await loadAll();
    S.offline = false;
    offlineBar(0);
    rerender();
    if (n) toast(`Отправлено записей, сделанных без сети: ${n}`);
  } catch (e) {
    if (!O.isNet(e)) fail(e);
  }
}
addEventListener('online', () => setTimeout(goOnline, 800));
addEventListener('offline', () => {
  if (!S.repo) return;
  S.offline = true;
  offlineBar();
});

async function autoInterest() {
  const list = C.pendingInterest(S.config, allTx()).filter((p) => p.auto);
  if (!list.length) return;
  const cat = C.interestCategory(S.config);
  const ts = new Date().toISOString();
  await addMany(list.map((p) => ({ id: C.newId(), date: p.date, type: 'income', amount: p.amount, account: p.account, category: cat, note: `проценты ${C.fmtDate(p.from)} — ${C.fmtDate(p.to)} (расчёт)`, src: 'auto', ts })), `проценты по расчёту (${list.length})`);
  toast(`Проценты записаны: +${fmt(list.reduce((s, p) => s + p.amount, 0))}`);
}

async function loadAll() {
  await flushQueue();
  const cfg = await S.repo.getJSON('data/config.json');
  if (!cfg) throw Object.assign(new Error('empty'), { empty: true });
  S.config = cfg.data;
  const files = (await S.repo.list('data/tx')).filter((f) => /^\d{4}-\d{2}\.json$/.test(f.name));
  const parts = await Promise.all(files.map((f) => S.repo.getJSON(f.path)));
  S.months = {};
  parts.forEach((p, i) => {
    if (p) S.months[files[i].name.slice(0, 7)] = { sha: p.sha, tx: p.data.tx || [] };
  });
  await loadPlans();
  saveCacheSoon();
  await loadRates();
  try {
    await autoInterest();
  } catch (e) {
    console.warn('проценты', e);
  }
}

function fail(e) {
  console.error(e);
  if (O.isNet(e)) return toast('Нет сети. Без сети сохраняются только операции — настройки и планы подождут.', 'err');
  if (e instanceof ApiError && e.status === 401) return lock('Токен не принят GitHub — возможно, истёк. Сбросьте подключение и введите новый.');
  toast(e.message || String(e), 'err');
}

// ---------- навигация ----------

const TITLES = { home: 'Обзор', ops: 'Операции', env: 'Деньги', rep: 'Отчёты', q: 'Вопросы', set: 'Настройки', 'cfg-cat': 'Категории', 'cfg-env': 'Конверты и цели', 'cfg-acc': 'Счета', 'cfg-open': 'Входящие остатки', 'cfg-gen': 'Период и счета по умолчанию', loans: 'Обязательства', loan: 'Кредит', cat: 'Категория', plans: 'Планы', plan: 'План', 'cfg-rec': 'Регулярные платежи', 'lst-rules': 'Правила категорий', 'lst-tpl': 'Шаблоны', log: 'Журнал изменений', 'cfg-home': 'Главный экран' };

function go(view) {
  if (!S.repo) return;
  if (view !== 'ops') {
    S.selMode = false;
    S.sel = new Set();
  }
  S.view = view;
  $('#title').textContent = TITLES[view];
  $$('#nav [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  const r = { home: renderHome, ops: renderOps, env: renderEnv, rep: renderReports, q: renderQuestions, set: renderSettings, 'cfg-cat': renderCfgCat, 'cfg-env': renderCfgEnv, 'cfg-acc': renderCfgAcc, 'cfg-open': renderCfgOpen, 'cfg-gen': renderCfgGen, loans: renderLoans, loan: renderLoan, cat: renderCat, plans: renderPlans, plan: renderPlan, 'cfg-rec': renderCfgRec, 'lst-rules': () => renderLst('rules'), 'lst-tpl': () => renderLst('templates'), log: renderLog, 'cfg-home': renderCfgHome }[view];
  const main = $('#main');
  main.classList.remove('enter');
  main.innerHTML = r();
  if (!S._noAnim) {
    void main.offsetWidth;
    main.classList.add('enter');
  }
  applyWidths(main);
  countUp(main);
  if (view === 'rep') mountReports();
  if (view === 'cat') mountCat();
  if (view === 'loan') mountLoan();
  if (view === 'log') mountLog();
  dueDot();
  window.scrollTo(0, 0);
}

function rerender() {
  const y = window.scrollY;
  S._noAnim = true;
  go(S.view);
  S._noAnim = false;
  window.scrollTo(0, y);
}

// «Набегающие» суммы: <span data-count="1234.5">
function countUp(root) {
  if (!motionOn() || S._noAnim) return;
  root.querySelectorAll('[data-count]').forEach((el) => {
    const to = +el.dataset.count;
    if (!Number.isFinite(to) || Math.abs(to) < 10) return;
    const t0 = performance.now(), dur = 650;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - (1 - k) ** 3;
      el.textContent = fmt(to * e);
      if (k < 1) requestAnimationFrame(step);
      else el.textContent = fmt(to);
    };
    requestAnimationFrame(step);
  });
}

// ---------- общие куски ----------

function txTitle(t) {
  const x = ix();
  if (t.type === 'transfer') return `${x.acc.get(t.account)?.name || t.account} → ${x.acc.get(t.to)?.name || t.to}`;
  if (t.type === 'alloc') return `${x.env.get(t.envelope)?.name || t.envelope} → ${x.env.get(t.to_envelope)?.name || t.to_envelope}`;
  if (t.type === 'adjust') return 'Корректировка';
  if (t.type === 'debt') {
    const d = (S.config.debts || []).find((y) => y.id === t.debt);
    return `${t.dir === 'give' ? 'Отдал' : 'Получил'} · ${d?.name || t.debt}`;
  }
  return x.cat.get(t.category)?.name || (t.type === 'income' ? 'Доход' : 'Без категории');
}

function txAmount(t) {
  const f = (v, o) => (t.account ? fmtA(v, t.account, o) : fmt(v, o));
  if (t.type === 'expense') return `<span class="amt">${f(-t.amount)}</span>`;
  if (t.type === 'income') return `<span class="amt pos">${f(t.amount, { sign: true })}</span>`;
  if (t.type === 'adjust') return `<span class="amt ${t.delta > 0 ? 'pos' : ''}">${f(t.delta, { sign: true })}</span>`;
  if (t.type === 'debt') return `<span class="amt ${t.dir === 'take' ? 'pos' : ''} neutral">${f(t.dir === 'give' ? -t.amount : t.amount, { sign: true })}</span>`;
  return `<span class="amt neutral">${f(t.amount)}</span>`;
}

// откуда запись: вручную в приложении — без пометки, остальное подписываем
const SRC_NAMES = { claude: 'внесено ассистентом', assistant: 'внесено ассистентом', dot: 'голосовой ввод', agent: 'голосовой ввод', statement: 'из выписки', auto: 'расчёт процентов', plan: 'по плану', project: 'заказ', app: 'вручную' };
const srcName = (s) => SRC_NAMES[s] || s;

const KIND_ICON = { expense: I('out'), income: I('in'), transfer: I('transfer'), alloc: I('alloc'), adjust: I('adjust'), debt: I('debt') };

function txRow(t, { date = false } = {}) {
  const x = ix();
  const sub = [t.note, t.type === 'expense' || t.type === 'income' ? x.acc.get(t.account)?.name : '', date ? C.fmtDate(t.date) : '', t.budget === false ? 'без конвертов' : '']
    .filter(Boolean)
    .map(esc)
    .join(' · ') + (t.tags?.length ? ` <span class="tags">${t.tags.map((g) => '#' + esc(g)).join(' ')}</span>` : '');
  const selm = S.selMode && S.view === 'ops';
  const q = t.q && !t.a ? '<span class="badge warn" title="Есть вопрос">?</span>' : '';
  const src = t.src && t.src !== 'app' ? `<span class="src">${esc(srcName(t.src))}</span>` : '';
  const ci = (t.type === 'expense' || t.type === 'income') && ico(x.cat.get(t.category));
  return `<button class="tx ${selm && S.sel.has(t.id) ? 'sel' : ''}" data-act="${selm ? 'sel' : 'edit'}" data-id="${esc(t.id)}">
    <span class="tick" aria-hidden="true">${selm && S.sel.has(t.id) ? I('check') : ''}</span>
    <span class="tx-ico k-${t.type} ${ci ? 'emo' : ''}" aria-hidden="true">${ci || KIND_ICON[t.type]}</span>
    <span class="tx-main"><span class="tx-title">${esc(txTitle(t))} ${q}</span><span class="tx-sub">${sub}${src}</span></span>
    ${txAmount(t)}
  </button>`;
}

// конверты на период: сначала те, из которых тратишь чаще (по числу трат за 60 дней), «Свободные» и «Нераспределено» — внизу
function sortSpend(envs, tx) {
  const from = C.addDays(C.today(), -60);
  const cnt = new Map();
  for (const t of tx) if (t.type === 'expense' && t.date >= from) { const e = C.envelopeForExpense(S.config, t); cnt.set(e, (cnt.get(e) || 0) + 1); }
  const order = new Map(S.config.envelopes.map((e, i) => [e.id, i]));
  const tail = (e) => (e.type === 'unalloc' ? 2 : e.id === 'free' || /свобод/i.test(e.name) ? 1 : 0);
  return [...envs].sort((a, b) => tail(a) - tail(b) || (cnt.get(b.id) || 0) - (cnt.get(a.id) || 0) || (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
}

function envRows(envs, R, st, editable = false) {
  return envs
    .map((e) => {
      const v = R.budget[e.id] || 0;
      const g = C.goalStatus(e, v);
      const extra = st ? statusLine(e, st.env[e.id]) : '';
      const eta = st && (e.type === 'goal' || e.type === 'reserve') && e.target ? goalLine(e) : '';
      const row = `<button class="env" data-act="env" data-id="${esc(e.id)}">
        <span class="env-name">${esc(withIco(e))}</span>
        <span class="env-val ${v < 0 ? 'neg' : ''}">${fmtA(v, e.account)}</span>
        ${g ? `<span class="prog"><span class="prog-fill" data-w="${(g.pct * 100).toFixed(1)}"></span></span>
               <span class="env-sub">из ${fmtA(g.target, e.account)}${g.perPeriod ? ` · ${fmtA(g.perPeriod, e.account)} в период` : ''}</span>` : ''}
        ${extra}${eta}
      </button>`;
      const pr = e.type === 'project' && (S.config.projects || []).find((p) => p.envelope === e.id);
      const edit = pr ? `<button class="icon-btn sm" data-act="prj-open" data-id="${esc(pr.id)}" aria-label="Открыть заказ">${I('edit')}</button>` : `<button class="icon-btn sm" data-act="cfg-edit" data-kind="env" data-id="${esc(e.id)}" aria-label="Изменить конверт">${I('edit')}</button>`;
      return editable && e.type !== 'unalloc' ? `<div class="env-wrap">${row}${edit}</div>` : row;
    })
    .join('');
}

// ---------- экраны ----------

function renderHome() {
  const tx = allTx();
  const bt = C.toBase(S.config, tx, S.rates);
  const R = C.compute(S.config, tx, { rates: S.rates });
  const x = ix();
  const ps = C.periodStart(S.config, tx);
  const rt = C.recognizeProjects(S.config, bt);
  const t = C.totals(rt, ps, C.today());
  const ds = C.debtStatus(S.config, bt);
  const owedBy = C.projectStatus(S.config, tx).filter((p) => p.status !== 'done').reduce((s, p) => s + (p.owed || 0), 0);
  // деньги заказов, которые не считаем своими
  const hidden = Math.max(0, (S.config.projects || []).filter((p) => p.status !== 'done' && p.hide_total).reduce((s, p) => s + (R.budget[p.envelope] || 0), 0));
  const total = Math.round((R.total - hidden) * 100) / 100;
  const qs = tx.filter((t) => t.q && !t.a);
  const nz = (e) => Math.abs(R.budget[e.id] || 0) >= 1;

  const block = {
    notice: () => anomalyCard(3),
    settle: () => (R.settle.length ? `<section class="card">
    <h3>Перевести между счетами ${H('Трата прошла с одного счёта, а её конверт — на другом. Перевод выровняет деньги и конверты.')}</h3>
    ${R.settle.map((s, i) => `<div class="settle"><span>${esc(x.acc.get(s.from)?.name)} → ${esc(x.acc.get(s.to)?.name)}</span><b>${fmt(s.amount)}</b><button class="btn small" data-act="settle" data-i="${i}">Готово</button></div>`).join('')}
  </section>` : ''),
    interest: () => interestCard(),
    plan: () => planCard(),
    envs: () => {
      const spend = sortSpend([...x.env.values()].filter((e) => (e.type === 'period' && (!e.archived || nz(e))) || (e.type === 'unalloc' && nz(e))), tx);
      return spend.length ? `<section class="card"><h3>Сколько можно тратить</h3>${envRows(spend, R, C.envelopeStatus(S.config, tx))}</section>` : '';
    },
    upcoming: () => upcomingCard(),
    spend: () => `<section class="card"><h3>Траты по категориям</h3>${barsHTML(C.spendByCategory(S.config, rt, ps, C.today()), fmt)}</section>`,
    recent: () => {
      const recent = C.sortTx(tx).reverse().slice(0, 6);
      return `<section class="card"><div class="h3row"><h3>Последние операции</h3><button class="btn link" data-act="nav" data-view="ops">Все</button></div>
    ${recent.length ? recent.map((t) => txRow(t, { date: true })).join('') : empty('Операций пока нет. Нажмите «+».')}</section>`;
    },
    goals: () => {
      const gs = [...x.env.values()].filter((e) => (e.type === 'goal' || e.type === 'reserve') && e.target && !e.archived);
      return gs.length ? `<section class="card"><div class="h3row"><h3>Цели и подушка</h3><button class="btn link" data-act="nav" data-view="env">Деньги</button></div>${envRows(gs, R, C.envelopeStatus(S.config, tx))}</section>` : '';
    },
    debts: () => ((S.config.debts || []).length ? peopleCard(tx, 'Долги людей') : ''),
    projects: () => ((S.config.projects || []).some((p) => p.status !== 'done') ? projectsCard(tx) : ''),
    forecast: () => forecastCard(),
    accounts: () => `<section class="card"><div class="h3row"><h3>Остатки на счетах</h3><button class="btn link" data-act="nav" data-view="env">Деньги</button></div>
      ${S.config.accounts.filter((a) => !a.archived || R.money[a.id]).map((a) => `<div class="settle"><span>${esc(withIco(a))}</span><b>${fmtA(R.money[a.id] || 0, a.id)}</b></div>`).join('')}</section>`,
  };

  return `
  ${dueBanner()}
  <section class="hero">
    <div class="label">Всего денег</div>
    <div class="big"><span data-count="${total}">${fmt(total)}</span></div>
    ${hidden ? `<div class="sub muted">без ${fmt(hidden)} на заказах ${H('Деньги заказов с галкой «Не учитывать во „Всего денег“» лежат на счетах, но в итог не входят, чтобы случайно их не потратить. Настраивается в карточке заказа.')}</div>` : ''}
    ${periodLine(tx, ps, t)}
    ${ds.owedToMe || ds.iOwe || owedBy ? `<button class="sub link-sub" data-act="nav" data-view="loans">${[ds.owedToMe ? `мне должны <b>${fmt(ds.owedToMe)}</b>` : '', owedBy ? `по заказам ждать <b>${fmt(owedBy)}</b>` : '', ds.iOwe ? `я должен <b>${fmt(ds.iOwe)}</b>` : ''].filter(Boolean).join(' · ')}</button>` : ''}
  </section>
  ${qs.length ? `<button class="card alert" data-act="nav" data-view="q"><span class="badge warn">?</span> Есть вопросы по операциям: <b>${qs.length}</b></button>` : ''}
  ${homeOrder().filter((b) => b.on).map((b) => block[b.id]?.() || '').join('')}
  <div class="center no-print"><button class="btn link small" data-act="nav" data-view="cfg-home">Настроить экран</button></div>`;
}

// ---------- главный экран: блоки ----------
const HOME_BLOCKS = [
  ['notice', 'Подсказки', 'Необычные траты, новые подписки, возможные дубли', true],
  ['settle', 'Перевести между счетами', 'Когда трата прошла не с того счёта, где лежит её конверт', true],
  ['interest', 'Проценты по накопительным', 'Сколько набежало по расчёту и что записать', true],
  ['plan', 'План на доход', 'Как идёт распределение последней зарплаты', true],
  ['envs', 'Сколько можно тратить', 'Остатки конвертов на текущий период', true],
  ['upcoming', 'Ближайшие платежи', 'Кредит и регулярные платежи на 2 недели вперёд', true],
  ['spend', 'Траты по категориям', 'Куда ушли деньги в текущем периоде', true],
  ['recent', 'Последние операции', '6 последних записей', true],
  ['goals', 'Цели и подушка', 'Сколько накоплено и когда соберётся', false],
  ['projects', 'Заказы', 'Сколько получено и сколько ещё ждать от заказчиков', false],
  ['debts', 'Долги людей', 'Кто кому сколько должен', false],
  ['forecast', 'Прогноз денег', 'Сколько будет на счетах в ближайшие месяцы', false],
  ['accounts', 'Остатки на счетах', 'Сколько денег на каждом счёте', false],
];
const HOME_INFO = Object.fromEntries(HOME_BLOCKS.map(([id, name, desc]) => [id, { name, desc }]));

// строка периода на обзоре: с какого дохода период, сколько потрачено (нажатие — список трат)
function periodLine(tx, ps, t) {
  const min = S.config.period_income_min ?? 20000;
  const start = C.sortTx(tx).filter((x) => x.type === 'income' && x.amount >= min && x.date === ps).pop();
  const cat = start && ix().cat.get(start.category);
  const head = start ? `С ${C.fmtDate(ps)}: ${esc((cat?.name || 'доход').toLowerCase())} <b>${fmt(start.amount)}</b>` : `С ${C.fmtDate(ps)} (начало учёта)`;
  const more = C.round2(t.income - (start?.amount || 0));
  const debts = tx.filter((x) => x.type === 'debt' && x.date >= ps && x.date <= C.today());
  const gave = C.round2(debts.filter((x) => x.dir === 'give').reduce((a, x) => a + x.amount, 0));
  const took = C.round2(debts.filter((x) => x.dir === 'take').reduce((a, x) => a + x.amount, 0));
  const parts = [
    head,
    more > 0 ? `ещё пришло <b>${fmt(more)}</b>` : '',
    `<button class="link-in" data-act="period-exp" data-d="${ps}">потрачено <b>${fmt(t.expense)}</b></button>`,
    gave ? `<button class="link-in" data-act="nav" data-view="loans">в долги <b>${fmt(gave)}</b></button>` : '',
    took ? `<button class="link-in" data-act="nav" data-view="loans">в долг взято <b>${fmt(took)}</b></button>` : '',
  ].filter(Boolean);
  return `<div class="sub">${parts.join(' · ')}</div>`;
}

function homeOrder() {
  const saved = S.config.ui?.home || [];
  const known = new Map(HOME_BLOCKS.map(([id, , , on]) => [id, { id, on }]));
  const out = saved.filter((b) => known.has(b.id)).map((b) => ({ id: b.id, on: !!b.on }));
  for (const [id] of HOME_BLOCKS) if (!out.some((b) => b.id === id)) out.push({ ...known.get(id) });
  return out;
}

function renderCfgHome() {
  S.homeDraft = homeOrder();
  return `${back}<section class="card home-cfg">
    <div class="h3row"><h3>Блоки обзора</h3><span class="muted small" id="home-status"></span></div>
    <p class="muted small">Плашка об оплате, «Всего денег» и вопросы по операциям всегда наверху. Порядок — перетаскиванием за ⠿.</p>
    <div id="home-list">${homeListHTML()}</div>
    <div class="toolbar"><button class="btn link" data-act="home-reset">Вернуть как было</button></div>
  </section>
  <section class="card home-cfg">
    <div class="hb"><span class="hb-t"><b>Кнопка «Оплатить»</b><span class="muted small">В плашке об оплате: ссылка на сайт или приложение для платежа</span></span>
    <button type="button" class="sw ${payButtonsOn() ? 'on' : ''}" data-act="pay-btn" role="switch" aria-checked="${payButtonsOn()}" aria-label="${payButtonsOn() ? 'Скрыть' : 'Показать'}"><i></i></button></div>
  </section>`;
}

const payButtonsOn = () => S.config.ui?.pay_buttons !== false;

function homeListHTML() {
  const on = S.homeDraft.filter((b) => b.on), off = S.homeDraft.filter((b) => !b.on);
  const row = (b) => `<div class="hb ${b.on ? '' : 'off'}" data-home-id="${b.id}">
    ${b.on ? `<span class="drag" role="button" tabindex="0" aria-label="Перетащить: ${esc(HOME_INFO[b.id].name)}">⠿</span>` : ''}
    <span class="hb-t"><b>${esc(HOME_INFO[b.id].name)}</b><span class="muted small">${esc(HOME_INFO[b.id].desc)}</span></span>
    <button type="button" class="sw ${b.on ? 'on' : ''}" data-act="home-on" data-id="${b.id}" role="switch" aria-checked="${b.on}" aria-label="${b.on ? 'Скрыть' : 'Показать'}"><i></i></button>
  </div>`;
  return `<div class="hb-group" data-group="on">${on.map(row).join('') || '<p class="muted small">Все блоки скрыты — на обзоре будет только итог.</p>'}</div>
    ${off.length ? `<div class="hb-sub">Скрыто</div><div class="hb-group">${off.map(row).join('')}</div>` : ''}`;
}

// сохранение: изменения видны сразу, в репозиторий уходит одна запись через секунду тишины
let homeTimer = null, homeSaving = Promise.resolve();
function homeChanged() {
  const list = $('#home-list');
  if (list) list.innerHTML = homeListHTML();
  const st = $('#home-status');
  if (st) st.textContent = 'изменено';
  clearTimeout(homeTimer);
  homeTimer = setTimeout(() => {
    const draft = S.homeDraft.map((b) => ({ id: b.id, on: !!b.on }));
    homeSaving = homeSaving.then(async () => {
      if ($('#home-status')) $('#home-status').textContent = 'сохраняю…';
      try {
        await saveConfig((d) => ({ ...d, ui: { ...(d.ui || {}), home: draft } }), 'главный экран');
        if ($('#home-status')) $('#home-status').textContent = 'сохранено';
      } catch (e) {
        if ($('#home-status')) $('#home-status').textContent = '';
        fail(e);
      }
    });
  }, 900);
}

// перетаскивание за ручку: мышь, палец, клавиши ↑↓
let homeDrag = null;
document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.home-cfg .drag');
  if (!h) return;
  e.preventDefault();
  const row = h.closest('.hb');
  homeDrag = { row, group: row.parentElement };
  row.classList.add('dragging');
});
document.addEventListener('pointermove', (e) => {
  if (!homeDrag) return;
  e.preventDefault();
  const { row, group } = homeDrag;
  // у края экрана — прокрутка
  const edge = 90;
  if (e.clientY < edge) window.scrollBy(0, -12);
  else if (e.clientY > innerHeight - edge - 70) window.scrollBy(0, 12);
  const rows = [...group.querySelectorAll('.hb')].filter((r) => r !== row);
  const after = rows.find((r) => {
    const b = r.getBoundingClientRect();
    return e.clientY < b.top + b.height / 2;
  });
  if (after) {
    if (after !== row.nextElementSibling) group.insertBefore(row, after);
  } else if (group.lastElementChild !== row) group.appendChild(row);
}, { passive: false });
const endDrag = () => {
  if (!homeDrag) return;
  const { row, group } = homeDrag;
  row.classList.remove('dragging');
  homeDrag = null;
  const order = [...group.querySelectorAll('.hb')].map((r) => r.dataset.homeId);
  const before = S.homeDraft.filter((b) => b.on).map((b) => b.id);
  if (order.join() === before.join()) return;
  S.homeDraft = [...order.map((id) => S.homeDraft.find((b) => b.id === id)), ...S.homeDraft.filter((b) => !b.on)];
  homeChanged();
};
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);
document.addEventListener('keydown', (e) => {
  const h = e.target.closest?.('.home-cfg .drag');
  if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const id = h.closest('.hb').dataset.homeId;
  const on = S.homeDraft.filter((b) => b.on);
  const i = on.findIndex((b) => b.id === id), j = i + (e.key === 'ArrowUp' ? -1 : 1);
  if (j < 0 || j >= on.length) return;
  [on[i], on[j]] = [on[j], on[i]];
  S.homeDraft = [...on, ...S.homeDraft.filter((b) => !b.on)];
  homeChanged();
  $(`.hb[data-home-id="${id}"] .drag`)?.focus();
});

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
    ...((S.config.debts || []).length ? [['debt', 'Долги']] : []),
  ];
  const active = [];
  if (f.category) active.push(`Категория: ${x.cat.get(f.category)?.name || f.category}`);
  if (f.envelope) active.push(`Конверт: ${x.env.get(f.envelope)?.name || f.envelope}`);
  if (f.account) active.push(`Счёт: ${x.acc.get(f.account)?.name || f.account}`);
  if (f.from || f.to) active.push(`${f.from ? C.fmtDate(f.from) : '…'} — ${f.to ? C.fmtDate(f.to) : '…'}`);
  if (f.src) active.push(`Источник: ${{ agent: 'голосовой ввод', assistant: 'ассистент' }[f.src] || srcName(f.src)}`);
  if (f.tag) active.push(`#${f.tag}`);
  if (f.min || f.max) active.push(`Сумма ${f.min || 0}–${f.max || '∞'}`);
  if (f.q) active.push(`«${f.q}»`);
  const sumOut = list.filter((t) => t.type === 'expense').reduce((a, t) => a + t.amount, 0);
  const sumIn = list.filter((t) => t.type === 'income').reduce((a, t) => a + t.amount, 0);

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
  <div class="searchrow"><form class="search" data-form="search"><input name="q" type="search" placeholder="Поиск: комментарий, сумма, #тег" value="${esc(f.q || '')}"></form><button class="btn" data-act="ofilter">Фильтр</button></div>
  <div class="chips">${chips.map(([k, n]) => `<button class="chip ${(f.type || '') === k && !f.questions ? 'on' : ''}" data-act="ftype" data-k="${k}">${n}</button>`).join('')}
    <button class="chip ${f.questions ? 'on' : ''}" data-act="fq">Вопросы</button>
    <button class="chip ${S.selMode ? 'on' : ''}" data-act="sel-mode">${S.selMode ? 'Готово' : 'Выбрать'}</button></div>
  ${S.selMode ? `<div class="sel-bar"><b>Выбрано: ${S.sel.size}</b>
    <button class="btn small" data-act="sel-all">Все</button>
    <button class="btn small" data-act="bulk-cat" ${S.sel.size ? '' : 'disabled'}>Категория</button>
    <button class="btn small" data-act="bulk-tag" ${S.sel.size ? '' : 'disabled'}>Тег</button>
    <button class="btn small danger" data-act="bulk-del" ${S.sel.size ? '' : 'disabled'}>Удалить</button></div>` : ''}
  ${active.length ? `<div class="active-f">${active.map(esc).join(' · ')} <button class="btn link" data-act="fclear">Сбросить</button></div>` : ''}
  ${list.length ? `<p class="muted small sumline">${list.length} опер. · расход ${fmt(sumOut)}${sumIn ? ` · доход ${fmt(sumIn)}` : ''}</p>` : ''}
  <div class="${S.selMode ? 'selmode' : ''}">${groups || '<p class="muted center">Ничего не найдено.</p>'}</div>`;
}

function renderEnv() {
  const tx = allTx();
  const R = C.compute(S.config, tx);
  const st = C.envelopeStatus(S.config, tx);
  const x = ix();
  const nz = (e) => Math.abs(R.budget[e.id] || 0) >= 0.01;
  const live = (e) => !e.archived || nz(e);
  const all = [...x.env.values()];
  const sec = (title, hint, envs) => (envs.length ? `<section class="card"><h3>${title} ${H(hint)}</h3>${envRows(envs, R, st, true)}</section>` : '');
  const unalloc = all.filter((e) => e.type === 'unalloc' && nz(e));
  const period = sortSpend(all.filter((e) => e.type === 'period' && live(e)), tx);
  const fixed = all.filter((e) => e.type === 'fixed' && live(e));
  const saving = all.filter((e) => (e.type === 'reserve' || e.type === 'goal') && live(e));
  const accs = S.config.accounts.filter((a) => !a.archived || Math.abs(R.money[a.id] || 0) >= 0.01);
  const accCard = `<section class="card"><h3>Счета ${H('Сколько денег лежит на каждом счёте в банке. Конверты выше — на что эти деньги отложены.')}</h3>
    ${accs.map((a) => {
      const ic = C.interestCalc(S.config, tx, a);
      return `<div class="acc-row"><div class="acc-h"><span>${esc(withIco(a))}</span><span class="acc-v">${fmtA(R.money[a.id] || 0, a.id)}${isForeign(a.id) && S.rates?.[C.accCur(S.config, a.id)] ? `<small class="muted"> ≈ ${fmt((R.money[a.id] || 0) * S.rates[C.accCur(S.config, a.id)])}</small>` : ''}</span>
        <span class="acc-tools"><button class="icon-btn sm" data-act="cfg-edit" data-kind="acc" data-id="${esc(a.id)}" aria-label="Изменить счёт" title="Изменить счёт">${I('edit')}</button></span></div>
        ${gapRow(a, R)}${ic ? interestLine(a, ic) : ''}</div>`;
    }).join('')}
  </section>`;
  return `
  <div class="toolbar">
    <button class="btn" data-act="add" data-type="alloc">Распределить</button>
    <button class="btn" data-act="add" data-type="transfer">Перевести</button>
    <button class="btn" data-act="nav" data-view="plans">Все планы</button>
    <button class="btn" data-act="cfg-new" data-kind="env" data-sub="${esc(period[0]?.account || S.config.defaults?.account || '')}">+ Конверт</button>
  </div>
  ${planCard()}
  ${sec('Не распределено', 'Деньги на счёте, которые ещё не разложены по конвертам. Нажмите «Распределить».', unalloc)}
  ${sec('На период', 'Деньги на жизнь до следующего дохода. Сверху — то, на что тратите чаще всего.', period)}
  ${sec('Обязательные платежи', 'Отложено на кредит, связь, подписки. Сами платежи и их даты — во вкладке «Обязательства».', fixed)}
  ${sec('Подушка и цели', 'Накопления: сколько собрано и сколько осталось до цели.', saving)}
  ${accCard}
  ${forecastCard()}`;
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
  if (k === 'week') return [C.addDays(td, -6), td];
  if (k === '3m') return [C.addDays(td, -90), td];
  if (k === '6m') return [C.addDays(td, -182), td];
  if (k === 'year') return [td.slice(0, 4) + '-01-01', td];
  if (k === 'all') return [S.config.opening?.date || C.sortTx(tx)[0]?.date || td, td];
  return [S.custom.from || C.addDays(td, -30), S.custom.to || td];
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
  return `${open.length ? open.map(item).join('') : empty('Открытых вопросов нет.', 'idle')}
  ${done.length ? `<h3 class="sec">Отвеченные</h3>${done.map(item).join('')}` : ''}`;
}

function renderSettings() {
  const th = localStorage.getItem('pocket.theme') || 'auto';
  const ref = (v, n, sub) => `<button class="cfg-link" data-act="nav" data-view="${v}"><span class="cfg-st"><span>${n}</span><span class="muted small">${sub}</span></span><span></span><span class="chev">›</span></button>`;
  const cnt = (l) => l.filter((x) => !x.archived).length;
  const d = (n, txt) => `${n ? n + ' · ' : ''}${txt}`;
  return `
  <section class="card">
    <h3>Учёт</h3>
    ${ref('cfg-cat', 'Категории', d(cnt(S.config.categories), 'на что тратите и откуда приходит: продукты, такси, зарплата'))}
    ${ref('cfg-env', 'Конверты и цели', d(cnt(S.config.envelopes), 'на что отложены деньги: еда, платежи, подушка'))}
    ${ref('cfg-acc', 'Счета', d(cnt(S.config.accounts), 'карты, накопительные счета, наличные'))}
    ${ref('cfg-gen', 'Период и счета по умолчанию', 'с какого дохода начинается период, куда по умолчанию пишутся траты')}
  </section>
  <section class="card">
    <h3>Автоматизация</h3>
    ${ref('lst-rules', 'Правила категорий', d((S.config.rules || []).length, 'категория ставится сама по слову в комментарии'))}
    ${ref('lst-tpl', 'Шаблоны', d((S.config.templates || []).length, 'частые операции в одно нажатие'))}
    <p class="muted small">Регулярные платежи — во вкладке «Обязательства».</p>
  </section>
  <section class="card">
    <h3>Данные и хранилища ${H('Можно подключить несколько хранилищ (личное, семейное, рабочее) — у каждого свой токен и свой PIN. Переключение — здесь или на экране входа.')}</h3>
    <p>${V.load()?.meta?.label ? `<b>${esc(V.load().meta.label)}</b> · ` : ''}${esc(S.repo.owner)}/${esc(S.repo.repo)} · ветка ${esc(S.repo.branch)}</p>
    ${V.extras().map((x, i) => `<div class="cfg-link"><span>${esc(V.label(x))}</span><span class="row-btns"><button class="btn small" data-act="vault-use" data-i="${i}">Открыть</button><button class="btn small danger" data-act="vault-drop" data-i="${i}">Убрать</button></span></div>`).join('')}
    ${ref('cfg-open', 'Входящие остатки', 'сколько было на счетах в день старта учёта' + (S.config.opening?.date ? ' · ' + C.fmtDate(S.config.opening.date) : ''))}
    <p class="muted small">Операций: ${allTx().length} · файлов по месяцам: ${Object.keys(S.months).length}</p>
    <button class="btn" data-act="refresh">Обновить данные</button>
    <button class="btn" data-act="backup">Резервная копия (JSON)</button>
    <button class="btn" data-act="paste-tx">Вставить операции</button>
    <button class="btn" data-act="nav" data-view="log">Журнал изменений</button>
    <button class="btn" data-act="vault-add">+ Ещё хранилище</button>
  </section>
  <section class="card">
    <h3>Вид</h3>
    ${ref('cfg-home', 'Главный экран', 'какие блоки показывать на обзоре и в каком порядке')}
    <h4>Тема</h4>
    <div class="chips">${[['auto', 'Как в системе'], ['dark', 'Тёмная'], ['light', 'Светлая']].map(([k, n]) => `<button class="chip ${th === k ? 'on' : ''}" data-act="theme" data-k="${k}">${n}</button>`).join('')}</div>
    <h4>Буся ${H('Маскот: встречает на входе, реагирует на сохранение и ошибки, ждёт на пустых экранах. Настройка этого браузера.')}</h4>
    <div class="chips">${[['on', 'Показывать'], ['off', 'Скрыть']].map(([k, n]) => `<button class="chip ${(B.enabled() ? 'on' : 'off') === k ? 'on' : ''}" data-act="busya" data-k="${k}">${n}</button>`).join('')}</div>
    <h4>Анимации ${matchMedia('(prefers-reduced-motion: reduce)').matches ? H('Система просит уменьшить движение, поэтому «Как в системе» = без анимаций.') : ''}</h4>
    <div class="chips">${[['auto', 'Как в системе'], ['on', 'Всегда'], ['off', 'Выключены']].map(([k, n]) => `<button class="chip ${(localStorage.getItem('pocket.motion') || 'auto') === k ? 'on' : ''}" data-act="motion" data-k="${k}">${n}</button>`).join('')}</div>
  </section>
  <section class="card">
    <h3>Безопасность ${H('Блокировка после 5 минут в фоне. При потере устройства — отзыв токена на GitHub: Settings → Developer settings → Personal access tokens.')}</h3>
    <button class="btn" data-act="lock">Заблокировать</button>
    <button class="btn danger" data-act="reset">Выйти и стереть токен</button>
  </section>
  <p class="muted small center">Карман ${APP_VERSION}</p>`;
}

// ---------- лист операции ----------

let sheetState = null;

function txSheet(t = null, preset = {}) {
  const base = t ? structuredClone(t) : { type: preset.type || 'expense', date: C.today(), account: lastAcc(), ...preset };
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
  const types = [['expense', 'Расход'], ['income', 'Доход'], ['transfer', 'Перевод'], ['alloc', 'Конверт'], ['debt', 'Долг']];
  const kind = t.type === 'income' ? 'in' : 'out';
  const cats = S.config.categories.filter((c) => c.kind === kind && (!c.archived || c.id === t.category));
  const isAdjust = t.type === 'adjust';
  const amountVal = t._raw ?? (isAdjust ? t.delta : t.amount) ?? '';

  let fields = '';
  if (t.type === 'expense' || t.type === 'income') {
    fields = `
    ${t.split ? '' : `<div class="catgrid">${cats.map((c) => `<label class="chip"><input type="radio" name="category" value="${c.id}" ${t.category === c.id ? 'checked' : ''} ${isLoanCat(c.id) ? 'data-redraw-cat' : ''}><span>${esc(withIco(c))}</span></label>`).join('')}<button type="button" class="chip addchip" data-act="cat-quick" data-kind="${kind}">+ Категория</button></div>`}
    ${t.type === 'expense' && !t.split ? `<div id="xenv">${xenvHTML(t)}</div>` : ''}
    ${t.type === 'expense' && isLoanCat(t.category) && activeLoans().length ? `<div class="row2">
      <label>Кредит<select name="loan">${activeLoans().map((l) => `<option value="${l.id}" ${t.loan === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
      <label>Платёж<select name="prepay"><option value="">по графику</option><option value="term" ${t.prepay === 'term' ? 'selected' : ''}>досрочно: срок</option><option value="payment" ${t.prepay === 'payment' ? 'selected' : ''}>досрочно: платёж</option></select></label>
    </div>` : ''}
    <label>Счёт<select name="account" ${C.isMulti(S.config) ? 'data-redraw' : ''}>${accOptions(t.account)}</select></label>
    ${(() => {
      const ps = (S.config.projects || []).filter((p) => p.status !== 'done' || p.id === t.project);
      return ps.length ? `<label><span class="lt">Заказ ${H('Оплата заказчика или трата на заказ: деньги идут через конверт заказа и не попадают в отчёты, пока заказ не завершён.')}</span><select name="project"><option value="">— не по заказу —</option>${ps.map((p) => `<option value="${p.id}" ${t.project === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : '';
    })()}`;
  } else if (t.type === 'transfer') {
    const from = t.account || defAcc();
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
    <label><span class="lt">В конверт ${H('Деньги не двигаются — меняется только разметка бюджета.')}</span><select name="to_envelope">${envOptions(t.to_envelope)}</select></label>`;
  } else if (t.type === 'debt') {
    const debts = (S.config.debts || []).filter((d) => !d.archived || d.id === t.debt);
    const dir = t.dir || 'give';
    fields = `
    <div class="seg seg2">
      <button type="button" class="${dir === 'give' ? 'on' : ''}" data-act="tdir" data-k="give">Отдал</button>
      <button type="button" class="${dir === 'take' ? 'on' : ''}" data-act="tdir" data-k="take">Получил</button>
    </div>
    <p class="muted small center">${dir === 'give' ? 'Дал в долг или вернул свой долг' : 'Взял в долг или мне вернули'} ${H('Долг — не трата и не доход: деньги уходят со счёта или приходят на него, но в отчёты по тратам и доходам не попадают.')}</p>
    <div class="row2">
      <label>Кто<select name="debt" data-redraw>${debts.map((d) => `<option value="${d.id}" ${t.debt === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}<option value="+" ${!debts.length || t.debt === '+' ? 'selected' : ''}>+ новый человек</option></select></label>
      <label>Счёт<select name="account" ${C.isMulti(S.config) ? 'data-redraw' : ''}>${accOptions(t.account)}</select></label>
    </div>
    ${!debts.length || t.debt === '+' ? `<label>Имя<input name="debt_new" value="${esc(t.debt_new || '')}" maxlength="40" placeholder="Петя"></label>` : ''}`;
  } else if (isAdjust) {
    fields = `<label><span class="lt">Счёт ${H('Корректировка: плюс или минус к остатку счёта.')}</span><select name="account">${accOptions(t.account)}</select></label>`;
  }
  // валютный счёт: курс; перевод между валютами: сколько пришло
  const accX = t.type === 'alloc' ? null : t.account || defAcc();
  if (accX && isForeign(accX) && t.type !== 'transfer') {
    fields += `<label><span class="lt">Курс, ₽ за 1 ${C.accCur(S.config, accX)} ${H('Курс ЦБ на дату подставляется сам, можно поправить.')}</span><input name="rate" inputmode="decimal" value="${esc(t.rate ?? '')}" placeholder="${esc(S.rates?.[C.accCur(S.config, accX)] ?? '')}" data-rate-for="${esc(C.accCur(S.config, accX))}"></label>`;
  }
  if (t.type === 'transfer') {
    const from = t.account || defAcc();
    const to = t.to && t.to !== from ? t.to : S.config.accounts.find((a) => a.id !== from && !a.archived)?.id;
    if (C.accCur(S.config, from) !== C.accCur(S.config, to)) {
      fields += `<label><span class="lt">Пришло, ${C.CUR_SYM[C.accCur(S.config, to)] || C.accCur(S.config, to)} ${H('Перевод между счетами в разных валютах: сумма выше — в валюте счёта «Откуда», здесь — сколько пришло на счёт «Куда».')}</span><input name="to_amount" inputmode="decimal" value="${esc(t.to_amount ?? '')}" required></label>`;
      if (isForeign(from) || isForeign(to)) {
        const fc = isForeign(from) ? C.accCur(S.config, from) : C.accCur(S.config, to);
        fields += `<input type="hidden" name="rate" value="${esc(t.rate ?? '')}" data-rate-for="${esc(fc)}">`;
      }
    }
  }

  openSheet(`
  <form data-form="tx" class="txform" autocomplete="off">
    <div class="sheet-h"><b>${orig ? 'Операция' : 'Новая операция'}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${isAdjust ? '' : `<div class="seg">${types.map(([k, n]) => `<button type="button" class="${t.type === k ? 'on' : ''}" data-act="ttype" data-k="${k}">${n}</button>`).join('')}</div>`}
    ${!orig && (t.type === 'expense' || t.type === 'income') && tplList(t.type).length ? `<div class="tplrow">${tplList(t.type).map((tp) => `<button type="button" class="tpl" data-act="tpl-use" data-id="${esc(tp.id)}">${esc(tp.name)}${tp.amount ? `<b>${fmt(tp.amount)}</b>` : ''}</button>`).join('')}</div>` : ''}
    <div class="amount-row"><input class="amount" name="amount" inputmode="decimal" placeholder="0 ₽" value="${esc(amountVal)}" required ${orig ? '' : 'autofocus'}>${!orig && (t.type === 'expense' || t.type === 'income') ? `<button type="button" class="icon-btn qr-btn" data-act="qr" aria-label="QR с чека" title="QR с чека">${I('qr')}</button>` : ''}</div>
    <div class="amount-calc muted small center" id="calc"></div>
    ${fields}
    ${t.split ? splitHTML(t) : ''}
    <div class="row2">
      <label>Дата<input type="date" name="date" value="${esc(t.date)}" required></label>
      <label>Комментарий<input name="note" value="${esc(t.note || '')}" maxlength="200" data-autocat></label>
    </div>
    <div class="auto-hint" id="autohint">${sheetState.hint || ''}</div>
    ${t.type !== 'alloc' && !isAdjust ? `<label>Теги<input name="tags" value="${esc((t.tags || []).map((g) => '#' + g).join(' '))}" placeholder="#отпуск2027 #подарок"></label>` : ''}
    ${!orig && (t.type === 'expense' || t.type === 'income') ? `<div class="toolbar">${t.type === 'expense' && !t.split ? '<button type="button" class="btn small" data-act="split-on">Разделить на категории</button>' : ''}<button type="button" class="btn small" data-act="tpl-save">☆ В шаблоны</button></div>` : ''}
    ${t.q ? `<div class="qbox"><p><b>Вопрос:</b> ${esc(t.q)}</p><label>Ответ<textarea name="a" rows="2">${esc(t.a || '')}</textarea></label></div>` : ''}
    ${orig?.src && orig.src !== 'app' ? `<p class="muted small">Источник: ${esc(srcName(orig.src))}${orig.ts ? `, ${new Date(orig.ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</p>` : ''}
    <div class="sheet-actions">
      ${orig ? '<button type="button" class="btn danger" data-act="del">Удалить</button>' : ''}
      <button class="btn primary grow" type="submit">${orig ? 'Сохранить' : 'Добавить'}</button>
    </div>
  </form>`);
  if (!orig) setTimeout(() => $('.amount')?.focus(), 250);
  fillRate();
}

// ---------- курсы ЦБ ----------
// Источник — зеркало официальных курсов ЦБ РФ с разрешённым доступом из браузера (cbr-xml-daily.ru).
// Туда уходит только дата запроса; данные учёта никуда не отправляются.
const RATE_URL = 'https://www.cbr-xml-daily.ru';
const rateCache = new Map();
async function cbrRates(date) {
  const key = date || 'latest';
  if (rateCache.has(key)) return rateCache.get(key);
  const get = async (url) => {
    const r = await fetch(url, { cache: 'force-cache', referrerPolicy: 'no-referrer', credentials: 'omit' });
    return r.ok ? r.json() : null;
  };
  let j = null;
  if (!date || date >= C.today()) j = await get(`${RATE_URL}/daily_json.js`);
  else {
    // в выходные и праздники файла нет — берём ближайший рабочий день раньше
    for (let i = 0; i < 8 && !j; i++) {
      const d = C.addDays(date, -i);
      j = await get(`${RATE_URL}/archive/${d.slice(0, 4)}/${d.slice(5, 7)}/${d.slice(8, 10)}/daily_json.js`);
    }
  }
  const out = j ? Object.fromEntries(Object.entries(j.Valute || {}).map(([k, v]) => [k, Math.round((v.Value / v.Nominal) * 10000) / 10000])) : null;
  rateCache.set(key, out);
  return out;
}

async function loadRates() {
  if (!C.isMulti(S.config)) return;
  try {
    const cached = JSON.parse(localStorage.getItem('pocket.rates') || 'null');
    if (cached) S.rates = cached.rates;
    if (!cached || cached.date !== C.today()) {
      const r = await cbrRates();
      if (r) {
        S.rates = r;
        localStorage.setItem('pocket.rates', JSON.stringify({ date: C.today(), rates: r }));
      }
    }
  } catch (e) {
    console.warn('курсы', e);
  }
}

async function fillRate() {
  const inp = $('form.txform [data-rate-for]');
  if (!inp || inp.value) return;
  const cur = inp.dataset.rateFor;
  const date = $('form.txform [name=date]')?.value || C.today();
  try {
    const r = await cbrRates(date);
    if (r?.[cur] && !inp.value && document.body.contains(inp)) inp.value = String(r[cur]);
  } catch {
    /* нет сети — курс введут руками */
  }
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
  for (const k of ['account', 'to', 'envelope', 'to_envelope', 'category', 'loan', 'prepay', 'debt', 'debt_new', 'project']) {
    if (fd.has(k)) t[k] = fd.get(k) || undefined;
  }
  if (t.type === 'debt') t.dir ||= 'give';
  for (const k of ['rate', 'to_amount']) {
    if (!fd.has(k)) delete t[k];
    else {
      const v = parseAmount(fd.get(k));
      t[k] = Number.isFinite(v) && v > 0 ? v : undefined;
    }
  }
  if (!isLoanCat(t.category)) {
    delete t.loan;
    delete t.prepay;
  }
  if (t.type === 'transfer') {
    if (fd.get('nobudget')) t.budget = false;
    else delete t.budget;
  }
  if (fd.has('a')) t.a = (fd.get('a') || '').trim() || undefined;
  if (fd.has('tags')) {
    const tg = C.parseTags(fd.get('tags'));
    t.tags = tg.length ? tg : undefined;
  }
  if (t.split) {
    const cats = fd.getAll('split_cat'), amts = fd.getAll('split_amt');
    t.split = cats.map((c, i) => ({ category: c, amount: amts[i] }));
  }
  return t;
}

function cleanTx(t) {
  const keep = {
    expense: ['account', 'category', 'envelope', 'loan', 'prepay', 'tags', 'group', 'project'],
    income: ['account', 'category', 'envelope', 'tags', 'project'],
    transfer: ['account', 'to', 'envelope', 'to_envelope', 'budget', 'tags'],
    alloc: ['envelope', 'to_envelope'],
    adjust: ['account', 'delta', 'envelope'],
    debt: ['account', 'debt', 'dir', 'envelope', 'tags'],
  }[t.type];
  delete t._raw;
  const out = { id: t.id, date: t.date, type: t.type };
  if (t.type !== 'adjust') out.amount = t.amount;
  for (const k of keep) if (t[k] !== undefined && t[k] !== '') out[k] = t[k];
  if (t.rate && t.type !== 'alloc') out.rate = t.rate;
  if (t.type === 'transfer' && t.to_amount) out.to_amount = t.to_amount;
  // конверт расхода берём из категории; явный оставляем, если его поставил помощник или выбрано «из свободных денег счёта»
  const freeChosen = t.type === 'expense' && out.envelope && out.envelope === C.defaultEnvelope(S.config, t.account) && xenvInfo({ ...t, envelope: undefined });
  if ((t.type === 'expense' || t.type === 'income') && sheetState?.orig?.envelope === undefined && !freeChosen) delete out.envelope;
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
  if (t.type === 'debt' && (!t.debt || (t.debt === '+' && !(t.debt_new || '').trim()))) return 'Укажите, кто';
  if (t.type === 'transfer' && C.accCur(S.config, t.account) !== C.accCur(S.config, t.to) && !(t.to_amount > 0)) return 'Укажите, сколько пришло';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) return 'Неверная дата';
  return '';
}

async function saveTx(t, old) {
  if (S.offline) return queueTx(t, old);
  try {
    await saveTxNet(t, old);
  } catch (e) {
    if (!O.isNet(e)) throw e;
    await queueTx(t, old);
  }
  saveCacheSoon();
}

async function queueTx(t, old) {
  const ym = C.monthOf(t.date);
  const ops = [];
  if (old && C.monthOf(old.date) !== ym) ops.push({ op: 'del', id: old.id, month: C.monthOf(old.date) });
  ops.push({ op: 'put', tx: t, month: ym });
  await queueOps(ops);
  S.queued = true;
}

async function saveTxNet(t, old) {
  const ym = C.monthOf(t.date);
  const label = `${t.type} ${t.amount ?? t.delta} ${txTitle(t)}`;
  if (old && C.monthOf(old.date) !== ym) await removeTxNet(old, true);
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
  if (S.offline) return queueOps([{ op: 'del', id: t.id, month: C.monthOf(t.date) }]);
  try {
    await removeTxNet(t, moving);
  } catch (e) {
    if (!O.isNet(e)) throw e;
    await queueOps([{ op: 'del', id: t.id, month: C.monthOf(t.date) }]);
  }
  saveCacheSoon();
}

async function removeTxNet(t, moving = false) {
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
    if (e.target.id === 'sheet') {
      Q.stop();
      S.returnTx = null;
      closeSheet();
    }
    return;
  }
  const act = b.dataset.act;
  if (act === 'sheet-close') Q.stop();
  if (act === 'cat-quick') {
    readSheetSafe();
    S.returnTx = { ...sheetState };
    return cfgSheet('cat', null, b.dataset.kind);
  }
  if (act === 'sheet-close' && S.returnTx) {
    sheetState = S.returnTx;
    S.returnTx = null;
    return drawSheet();
  }
  if (act === 'tier-add' || act === 'tier-del') {
    const f = b.closest('form');
    const over = readAccForm(f);
    if (act === 'tier-add') {
      const last = over.tiers[over.tiers.length - 1] || { from: 0, rate: 0 };
      over.tiers.push({ from: (last.from || 0) + 20000, rate: last.rate || 0 });
    } else over.tiers.splice(+b.dataset.i, 1);
    over._keepTiers = true;
    return cfgSheet('acc', f.dataset.id || null, null, over);
  }
  if (act.startsWith('cfg-')) return cfgAction(act, b);
  if (act === 'loan' || act.startsWith('loan-')) return loanAction(act, b);
  if (act === 'debt-open') return debtSheet(b.dataset.id);
  if (act === 'debt-close') {
    const id = b.dataset.id, close = b.dataset.k === 'close';
    return busy(async () => {
      await saveConfig((d) => ({ ...d, debts: (d.debts || []).map((x) => (x.id === id ? { ...x, archived: close || undefined } : x)) }), close ? 'долг закрыт' : 'долг открыт снова');
      closeSheet();
      toast(close ? 'Долг закрыт' : 'Долг снова открыт');
      rerender();
    });
  }
  if (act === 'xenv') {
    readSheetSafe();
    const t = sheetState.cur;
    t.envelope = b.dataset.k === 'free' ? C.defaultEnvelope(S.config, t.account || defAcc()) : undefined;
    $('#xenv').innerHTML = xenvHTML(t);
    return;
  }
  if (act === 'prj-new') return prjSheet(null);
  if (act === 'prj-open') return prjSheet(b.dataset.id);
  if (act === 'prj-op') {
    const p = (S.config.projects || []).find((x) => x.id === b.dataset.id);
    const outCat = S.config.categories.find((c) => c.kind === 'out' && /операц/i.test(c.name) && !c.archived)?.id;
    return txSheet(null, b.dataset.k === 'income' ? { type: 'income', project: p.id, account: p.account, category: p.category } : { type: 'expense', project: p.id, account: p.account, category: outCat });
  }
  if (act === 'prj-done') {
    if (!confirmDel(b)) return;
    return prjDone(b.dataset.id);
  }
  if (act === 'prj-reopen') {
    return busy(async () => {
      const p = S.config.projects.find((x) => x.id === b.dataset.id);
      await saveConfig((d) => ({ ...d, projects: d.projects.map((x) => (x.id === p.id ? { ...x, status: 'active', done: undefined } : x)), envelopes: d.envelopes.map((e) => (e.id === p.envelope ? { ...e, archived: undefined } : e)) }), `заказ «${p.name}» снова в работе`);
      closeSheet();
      rerender();
      toast('Заказ снова в работе. Остаток, перенесённый при завершении, верни в конверт заказа через «Распределить», если нужно.');
    });
  }
  if (act === 'busya') {
    B.setEnabled(b.dataset.k === 'on');
    if (b.dataset.k === 'on') setTimeout(() => B.react('hello'), 100);
    return rerender();
  }
  if (act === 'qr') {
    readSheetSafe();
    S.returnTx = { ...sheetState };
    return qrSheet();
  }
  if (act === 'qr-text') return applyQr($('textarea[name=qrtext]')?.value || '');
  if (act === 'flush') return goOnline();
  if (act === 'vault-add') {
    V.park();
    lock();
    return showSetup('', true);
  }
  if (act === 'vault-cancel') {
    V.unpark();
    return showLock();
  }
  if (act === 'vault-use') {
    V.activate(+b.dataset.i);
    return lock();
  }
  if (act === 'vault-drop') {
    if (!confirmDel(b)) return;
    V.dropExtra(+b.dataset.i);
    return rerender();
  }
  if (act === 'home-on') {
    const it = S.homeDraft.find((x) => x.id === b.dataset.id);
    if (!it) return;
    it.on = !it.on;
    // включённый блок встаёт в конец показываемых
    S.homeDraft = [...S.homeDraft.filter((x) => x.on && x !== it), ...(it.on ? [it] : []), ...S.homeDraft.filter((x) => !x.on)];
    return homeChanged();
  }
  if (act === 'pay-btn') {
    const on = !payButtonsOn();
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
    return saveConfig((d) => ({ ...d, ui: { ...(d.ui || {}), pay_buttons: on } }), on ? 'кнопка «Оплатить» включена' : 'кнопка «Оплатить» выключена').catch(fail);
  }
  if (act === 'home-reset') {
    S.homeDraft = HOME_BLOCKS.map(([id, , , on]) => ({ id, on }));
    return homeChanged();
  }
  if (act === 'reptab') { S.repTab = b.dataset.k; return go('rep'); }
  if (act === 'pv-by') { S.pvBy = b.dataset.k; return rerender(); }
  if (act === 'pv-kind') { S.pvKind = b.dataset.k; return rerender(); }
  if (act === 'cal-m') { S.calMonth = b.dataset.k; return rerender(); }
  if (act === 'cal-day') return calDaySheet(b.dataset.d);
  if (act === 'go-cal') { S.repTab = 'cal'; return go('rep'); }
  if (act === 'cal-add') { closeSheet(); return txSheet(null, { date: b.dataset.d }); }
  if (act === 'anom-x') {
    const d = dismissed();
    d.add(b.dataset.id);
    localStorage.setItem('pocket.dismiss', JSON.stringify([...d].slice(-300)));
    return rerender();
  }
  if (act === 'anom-all') { S.repTab = 'charts'; return go('rep'); }
  if (act === 'anom') {
    const k = b.dataset.kind;
    if ((k === 'big' || k === 'dup') && b.dataset.tx) { const t = findTx(b.dataset.tx); if (t) return txSheet(t); }
    if (k === 'grow' && b.dataset.cat) { S.catId = b.dataset.cat; return go('cat'); }
    if (k === 'rec' || k === 'price') return go('cfg-rec');
    return;
  }
  if (act === 'rep-save') return repSaveSheet();
  if (act === 'rep-load') return repLoad(b.dataset.id);
  if (act === 'rep-del') {
    if (!confirmDel(b)) return;
    return busy(async () => {
      await saveConfig((d) => ({ ...d, saved_reports: (d.saved_reports || []).filter((r) => r.id !== b.dataset.id) }), 'отчёт удалён');
      closeSheet();
      rerender();
    });
  }
  if (act === 'log-open') return logSheet(b.dataset.sha);
  if (act === 'log-more') return mountLog(true);
  if (act === 'log-revert') return logRevert(b);
  if (act === 'debt-op') return txSheet(null, { type: 'debt', debt: b.dataset.id, dir: b.dataset.k });
  if (act === 'plan' || act.startsWith('plan-')) return planAction(act, b);
  if (act.startsWith('rec-') || act === 'upc-pay') return recAction(act, b);
  if (['sel', 'sel-mode', 'sel-all', 'bulk-cat', 'bulk-tag', 'bulk-del'].includes(act)) return selAction(act, b);
  if (['tpl-use', 'tpl-save', 'split-on', 'split-add', 'split-del', 'backup', 'xlsx', 'paste-tx'].includes(act) || act.startsWith('lst-')) return inputAction(act, b);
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
    case 'tdir':
      readSheetSafe();
      sheetState.cur.dir = b.dataset.k;
      drawSheet();
      break;
    case 'sheet-close':
      closeSheet();
      break;
    case 'del':
      if (!confirmDel(b)) break;
      busy(async () => {
        const gone = sheetState.orig;
        await removeTx(gone);
        closeSheet();
        rerender();
        toast('Удалено', '', { label: 'Отменить', run: () => busy(async () => { await saveTx(gone); toast('Восстановлено'); rerender(); }) });
      });
      break;
    case 'cat':
      S.catId = b.dataset.id;
      go('cat');
      break;
    case 'cat-ops':
      S.filter = { category: S.catId, ...rangeFilter() };
      go('ops');
      break;
    case 'place':
      S.filter = { q: b.dataset.q, ...(S.view === 'rep' || S.view === 'cat' ? rangeFilter() : {}) };
      go('ops');
      break;
    case 'repcat':
      S.repCat = b.dataset.k || '';
      rerender();
      break;
    case 'prepay-toggle':
      S.withPrepay = !S.withPrepay;
      rerender();
      break;
    case 'ofilter':
      filterSheet();
      break;
    case 'fclear-sheet':
      S.filter = {};
      closeSheet();
      rerender();
      break;
    case 'int-rec': {
      const list = C.pendingInterest(S.config, allTx()).filter((p) => !p.auto);
      const cat = C.interestCategory(S.config);
      const ts = new Date().toISOString();
      busy(async () => {
        await addMany(list.map((p) => ({ id: C.newId(), date: p.date, type: 'income', amount: p.amount, account: p.account, category: cat, note: `проценты ${C.fmtDate(p.from)} — ${C.fmtDate(p.to)} (расчёт)`, src: 'auto', ts })), `проценты по расчёту (${list.length})`);
        toast('Проценты записаны');
        rerender();
      });
      break;
    }
    case 'tagf':
      S.filter = { tag: b.dataset.id, ...rangeFilter() };
      go('ops');
      break;
    case 'period-exp':
      S.filter = { type: 'expense', from: b.dataset.d };
      go('ops');
      break;
    case 'day':
      S.filter = { from: b.dataset.d, to: b.dataset.d };
      go('ops');
      break;
    case 'env': {
      const pr = (S.config.projects || []).find((p) => p.envelope === b.dataset.id);
      if (pr && S.view === 'env') {
        prjSheet(pr.id);
        break;
      }
      S.filter = { envelope: b.dataset.id, ...(S.view === 'rep' || S.view === 'cat' ? rangeFilter() : {}) };
      go('ops');
      break;
    }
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
        toast('Перевод записан');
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
    case 'motion':
      localStorage.setItem('pocket.motion', b.dataset.k);
      applyTheme();
      go(S.view);
      break;
    case 'theme':
      localStorage.setItem('pocket.theme', b.dataset.k);
      applyTheme();
      rerender();
      break;
    case 'refresh':
      if (S.offline) {
        goOnline();
        break;
      }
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
      if (V.unpark()) showLock();
      else showSetup();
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
  if (e.target.matches('[data-acc-redraw]')) {
    const f = e.target.form;
    cfgSheet('acc', f.dataset.id || null, null, readAccForm(f));
    return;
  }
  if (e.target.matches('[data-plan-kind]')) {
    $('#pi-fields').innerHTML = planFields(e.target.value);
    return;
  }
  if (e.target.matches('[data-repf]')) {
    if (e.target.dataset.repf === 'env') S.repEnv = e.target.value;
    else S.repAcc = e.target.value;
    rerender();
    return;
  }
  if (e.target.matches('.txform input[name=category]')) {
    if (sheetState) {
      sheetState.manualCat = true;
      sheetState.hint = '';
    }
    const was = isLoanCat(sheetState.cur.category);
    readSheetSafe();
    if (was !== isLoanCat(sheetState.cur.category)) drawSheet();
    else updateXenv();
    return;
  }
  if (e.target.matches('.txform select[name=account], .txform select[name=project]') && !e.target.matches('[data-redraw]')) {
    updateXenv();
    return;
  }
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

  if (kind === 'paste') return pasteSubmit(f, fd);
  if (kind === 'sched') return schedSubmit(f, fd);
  if (kind === 'prj') return prjSubmit(f, fd);
  if (kind === 'rep-save') {
    const name = (fd.get('name') || '').trim();
    if (!name) return;
    const [from, to] = rangeOf(S.range);
    const r = { id: 'r' + Math.random().toString(36).slice(2, 8), name, tab: S.repTab || 'charts', range: S.range, ...(S.range === 'custom' ? { from, to } : {}), env: S.repEnv || undefined, acc: S.repAcc || undefined, prepay: S.withPrepay || undefined, pv_by: S.repTab === 'tables' ? S.pvBy : undefined, pv_kind: S.repTab === 'tables' ? S.pvKind : undefined };
    return busy(async () => {
      await saveConfig((d) => ({ ...d, saved_reports: [...(d.saved_reports || []), r] }), `отчёт «${name}»`);
      closeSheet();
      toast('Вид отчёта сохранён');
      rerender();
    });
  }
  if (kind === 'debt') {
    const id = f.dataset.id;
    const start = parseAmount(fd.get('start') || '0');
    return busy(async () => {
      await saveConfig((d) => ({ ...d, debts: (d.debts || []).map((x) => (x.id === id ? { ...x, name: fd.get('name').trim(), start: Number.isFinite(start) && start ? start : undefined, note: (fd.get('note') || '').trim() || undefined, archived: fd.get('archived') ? true : undefined } : x)) }), `долги: ${fd.get('name')}`);
      closeSheet();
      rerender();
    });
  }

  if (kind === 'setup') {
    if (fd.get('pin') !== fd.get('pin2')) return showSetup('PIN не совпадает');
    const meta = { owner: fd.get('owner').trim(), repo: fd.get('repo').trim(), branch: (fd.get('branch') || '').trim(), ...((fd.get('label') || '').trim() ? { label: fd.get('label').trim() } : {}) };
    const repo = new Repo({ ...meta, token: fd.get('token').trim() });
    try {
      f.querySelector('button[type=submit]').disabled = true;
      const info = await repo.check();
      if (!info) return showSetup('Репозиторий не найден или токен не даёт к нему доступа');
      if (!info.private) return showSetup('Репозиторий публичный! Данные должны лежать только в приватном.');
      // ветку берём основную из настроек репозитория, если не указана явно
      meta.branch = meta.branch || info.default_branch;
      repo.branch = meta.branch;
      if (!(await repo.branchExists(meta.branch))) return showSetup(`В репозитории нет ветки «${meta.branch}»`);
      await V.seal(fd.get('token').trim(), fd.get('pin'), meta);
      localStorage.setItem('pocket.owner', meta.owner);
      localStorage.setItem('pocket.repo', meta.repo);
      localStorage.setItem('pocket.branch', meta.branch);
      start(repo);
    } catch (err) {
      showSetup(err.status === 401 ? 'GitHub не принял токен' : err.message);
    }
    return;
  }

  if (kind === 'init') {
    f.querySelector('button[type=submit]').disabled = true;
    try {
      await initRepo(fd);
      shell(true);
      await loadAll();
      go('set');
      toast('Готово. Осталось указать входящие остатки');
    } catch (err) {
      showInit(err.message);
    }
    return;
  }
  if (kind === 'unlock') {
    const v = V.load();
    try {
      f.querySelector('button[type=submit]').disabled = true;
      $('.lock-busya')?._busya?.play('work');
      const token = await V.open(v, fd.get('pin'));
      start(new Repo({ ...v.meta, token }));
    } catch (err) {
      showLock(err.message);
    }
    return;
  }

  if (kind === 'ofilter') {
    const nf = { q: S.filter.q };
    for (const k of ['from', 'to', 'category', 'envelope', 'account', 'src', 'tag']) if (fd.get(k)) nf[k] = fd.get(k);
    for (const k of ['min', 'max']) if (num(fd.get(k))) nf[k] = num(fd.get(k));
    S.filter = nf;
    closeSheet();
    go('ops');
    return;
  }
  if (kind === 'search') {
    S.filter = { ...S.filter, q: fd.get('q') };
    rerender();
    return;
  }

  if (kind === 'tx' && sheetState?.cur.split) {
    const t = readSheet();
    const parts = t.split.map((p) => ({ category: p.category, amount: parseAmount(p.amount) }));
    const sum = Math.round(parts.reduce((s, p) => s + (p.amount || 0), 0) * 100) / 100;
    if (!(t.amount > 0)) return toast('Введите общую сумму', 'err');
    if (parts.some((p) => !(p.amount > 0) || !p.category)) return toast('Заполните все строки разбивки', 'err');
    if (Math.abs(sum - t.amount) >= 0.01) return toast(`Строки дают ${fmt(sum)}, а сумма покупки ${fmt(t.amount)}`, 'err');
    const group = 'g' + Math.random().toString(36).slice(2, 9);
    const ts = new Date().toISOString();
    const list = parts.map((p) => ({ id: C.newId(), date: t.date, type: 'expense', amount: p.amount, account: t.account, category: p.category, note: t.note, tags: t.tags, group, src: 'app', ts }));
    busy(async () => {
      await addMany(list, `разбивка ${fmt(t.amount)} на ${list.length}`);
      closeSheet();
      toast(`Добавлено ${list.length} операции`);
      rerender();
    });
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
      if (clean.type === 'debt' && clean.debt === '+') {
        const name = t.debt_new.trim();
        const id = slug(name, new Set((S.config.debts || []).map((d) => d.id)));
        await saveConfig((d) => ({ ...d, debts: [...(d.debts || []), { id, name }] }), `долги: ${name}`);
        clean.debt = id;
      }
      S.queued = false;
      await saveTx(clean, orig);
      if (!orig && clean.type === 'income' && clean.amount >= (S.config.period_income_min || 20000)) setTimeout(B.runAcross, 400);
      closeSheet();
      toast(S.offline ? 'Сохранено на устройстве — отправлю, когда появится сеть' : orig ? 'Сохранено' : 'Добавлено');
      rerender();
    });
    return;
  }

  if (kind === 'cfg') return submitCfg(f);
  if (kind === 'loan') return submitLoan(f);
  if (kind === 'rec') return submitRec(f);
  if (kind === 'lst') return submitLst(f);
  if (kind === 'bulk-cat' || kind === 'bulk-tag') return submitBulk(kind, fd);
  if (kind === 'plan-new') {
    const date = fd.get('date');
    busy(async () => {
      await savePlan(date, (p) => ({ ...p, date, title: fd.get('title') || 'План распределения', income: num(fd.get('income')) }), 'создан');
      closeSheet();
      S.planDate = date;
      go('plan');
    });
    return;
  }
  if (kind === 'plan-item') {
    const amount = num(fd.get('amount'));
    if (!amount) return toast('Введите сумму', 'err');
    const it = { id: 'p' + Math.random().toString(36).slice(2, 8), kind: fd.get('kind'), amount, note: fd.get('note').trim() || undefined };
    for (const k of ['account', 'to', 'envelope', 'to_envelope', 'category']) if (fd.get(k)) it[k] = fd.get(k);
    busy(async () => {
      await savePlan(S.planDate, (p) => ({ ...p, items: [...(p.items || []), it] }), `пункт: ${planItemText(it)}`);
      closeSheet();
      rerender();
    });
    return;
  }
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
      await saveConfig((d) => ({ ...d, period_income_min: v ?? 20000, period_days: num(fd.get('pdays')) || 15, defaults: { ...(d.defaults || {}), account: fd.get('def_acc'), payments: fd.get('pay_acc') } }), 'общие');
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
  const mo = localStorage.getItem('pocket.motion') || 'auto';
  if (mo === 'auto') document.documentElement.removeAttribute('data-motion');
  else document.documentElement.dataset.motion = mo;
}

function motionOn() {
  const mo = localStorage.getItem('pocket.motion') || 'auto';
  if (mo === 'on') return true;
  if (mo === 'off') return false;
  return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// ================= Справочники: редактирование config =================

const TYPE_NAMES = { period: 'на период', fixed: 'обязательные', reserve: 'подушка', goal: 'цель', project: 'заказ' };
const KIND_NAMES = { card: 'карта', savings: 'накопительный', cash: 'наличные', other: 'другое' };
const ACCRUAL_NAMES = { '': 'нет', daily: 'на ежедневный остаток', min: 'на минимальный остаток' };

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
const moveBtns = (kind, id) => `<span class="mv"><button class="icon-btn sm" data-act="cfg-move" data-kind="${kind}" data-id="${esc(id)}" data-dir="-1" aria-label="Выше">${I('up')}</button><button class="icon-btn sm" data-act="cfg-move" data-kind="${kind}" data-id="${esc(id)}" data-dir="1" aria-label="Ниже">${I('down')}</button></span>`;

function cfgRow(kind, item, sub) {
  return `<div class="cfg-row ${item.archived ? 'arch' : ''}">
    <button class="cfg-main" data-act="cfg-edit" data-kind="${kind}" data-id="${esc(item.id)}"><span>${esc(withIco(item))}</span><span class="muted small">${sub}</span></button>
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
  return `${back}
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
    ${act.map((a) => cfgRow('acc', a, `${KIND_NAMES[a.kind] || a.kind}${a.currency && a.currency !== C.baseCur(S.config) ? ` · ${a.currency}` : ''}${a.rate ? ` · ${a.rate}%` : ''} · ${fmtA(R.money[a.id] || 0, a.id)}`)).join('')}
    ${arch.length ? `<details><summary class="muted small">Архив (${arch.length})</summary>${arch.map((a) => cfgRow('acc', a, 'в архиве')).join('')}</details>` : ''}
  </section>`;
}

function renderCfgOpen() {
  const op = S.config.opening || { date: C.today(), balances: {} };
  return `${back}<form class="card" data-form="cfg-open">
    <label><span class="lt">Дата старта ${H('Остатки на каждом счёте в день старта учёта. Операции раньше этой даты в расчёте не участвуют.')}</span><input type="date" name="date" value="${esc(op.date)}" required></label>
    ${S.config.accounts.filter((a) => !a.archived || op.balances?.[a.id]).map((a) => `<label>${esc(a.name)}<input name="b_${a.id}" inputmode="decimal" value="${op.balances?.[a.id] ?? ''}" placeholder="0"></label>`).join('')}
    <button class="btn primary" type="submit">Сохранить</button>
  </form>`;
}

function renderCfgGen() {
  return `${back}<form class="card" data-form="cfg-gen">
    <label><span class="lt">Доход, с которого начинается период, ₽ ${H('Период на обзоре и в отчётах считается с последнего дохода не меньше этой суммы.')}</span><input name="pim" inputmode="numeric" value="${S.config.period_income_min ?? 20000}"></label>
    <label><span class="lt">Длина периода, дней ${H('Для подсказки «хватит до»: если деньги конверта кончатся раньше конца периода, строка подсветится.')}</span><input name="pdays" inputmode="numeric" value="${S.config.period_days ?? 15}"></label>
    <div class="row2">
      <label>Счёт по умолчанию<select name="def_acc">${accOptions(defAcc())}</select></label>
      <label>Счёт для платежей<select name="pay_acc">${accOptions(payAcc())}</select></label>
    </div>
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
      <div class="row-ico"><label>Иконка<input name="icon" value="${esc(item.icon || '')}" maxlength="8" placeholder="🙂"></label>
      <label>Название<input name="name" value="${esc(item.name || '')}" required maxlength="40"></label></div>
      <label>Тип<select name="kind" data-cfg-redraw><option value="out" ${item.kind === 'out' ? 'selected' : ''}>Расход</option><option value="in" ${item.kind === 'in' ? 'selected' : ''}>Доход</option></select></label>
      ${item.kind === 'out' ? `<label>Конверт<select name="envelope">${envOptions(item.envelope)}</select></label>
      ${!isNew && u.cat.get(id) ? `<label class="check"><input type="checkbox" name="keep_old"> Прошлые операции — в прежнем конверте ${H('Без галки прошлые траты категории тоже переедут в новый конверт, и остатки пересчитаются.')}</label>` : ''}` : ''}
      ${!isNew && u.cat.get(id) ? `<p class="muted small">Операций: ${u.cat.get(id)}</p>` : ''}`;
  } else if (kind === 'env') {
    item = isNew ? { account: sub, type: 'period' } : S.config.envelopes.find((e) => e.id === id);
    body = `
      <div class="row-ico"><label>Иконка<input name="icon" value="${esc(item.icon || '')}" maxlength="8" placeholder="🙂"></label>
      <label>Название<input name="name" value="${esc(item.name || '')}" required maxlength="40"></label></div>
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
    item = override || (isNew ? { kind: 'savings', accrual: 'min', payout: 'monthly' } : S.config.accounts.find((a) => a.id === id));
    const envs = S.config.envelopes.filter((e) => e.account === item.id && !e.archived);
    body = `
      <div class="row-ico"><label>Иконка<input name="icon" value="${esc(item.icon || '')}" maxlength="8" placeholder="🙂"></label>
      <label>Название<input name="name" value="${esc(item.name || '')}" required maxlength="40"></label></div>
      <div class="row2">
        <label>Вид<select name="kind">${Object.entries(KIND_NAMES).map(([k, n]) => `<option value="${k}" ${item.kind === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label><span class="lt">Валюта ${H('Суммы операций счёта — в его валюте. Для отчётов и итога переводятся в рубли по курсу ЦБ на дату операции. Курс подставляется сам.')}</span><select name="currency">${Object.keys(C.CUR_SYM).map((k) => `<option value="${k}" ${(item.currency || C.baseCur(S.config)) === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      </div>
      <fieldset class="intr ${item.accrual ? 'open' : ''}"><legend>Проценты</legend>
        <label><span class="lt">Начисление ${H('Ежедневный остаток — процент на остаток каждого дня. Минимальный — на наименьший остаток за период между выплатами: снятие уменьшает базу на весь период.')}</span><select name="accrual" data-acc-redraw>${Object.entries(ACCRUAL_NAMES).map(([k, n]) => `<option value="${k}" ${(item.accrual || '') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        ${item.accrual ? `<div class="intr-body">
          <div class="row2">
            ${item.tiered ? '<label>Ставка<input disabled value="по ступеням"></label>' : `<label>Ставка, %<input name="rate" inputmode="decimal" value="${item.rate ?? ''}"></label>`}
            <label>Выплата<select name="payout" data-acc-redraw><option value="monthly" ${item.payout !== 'daily' ? 'selected' : ''}>раз в месяц</option><option value="daily" ${item.payout === 'daily' ? 'selected' : ''}>каждый день</option></select></label>
          </div>
          <label class="check"><input type="checkbox" name="tiered" data-acc-redraw ${item.tiered ? 'checked' : ''}> Ставка зависит от трат ${H('Ступени: чем больше покупок за месяц, тем выше ставка. Набор ступеней настраивается.')}</label>
          ${item.tiered ? tiersHTML(item) : ''}
          <div class="row2">
            ${item.payout === 'daily' ? '' : `<label>Число выплаты<input name="payout_day" inputmode="numeric" value="${item.payout_day ?? ''}" placeholder="1–31"></label>`}
            <label>Считать с даты<input type="date" name="interest_from" value="${esc(item.interest_from || '')}"></label>
          </div>
          <label><span class="lt">Учёт ${H('Оценка — только показ расчёта, фактические проценты вносятся из выписки. Предлагать — кнопка «Записать» на обзоре. Сами — запись по расчёту без подтверждения.')}</span><select name="interest_mode">${[['statement', 'только оценка'], ['ask', 'предлагать запись'], ['auto', 'записывать сами']].map(([k, n]) => `<option value="${k}" ${C.interestMode(item) === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>` : ''}
      </fieldset>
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
  const patch = { name, icon: (fd.get('icon') || '').trim() || undefined };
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
    if (fd.has('currency')) opt('currency', fd.get('currency') === C.baseCur(S.config) ? undefined : fd.get('currency'));
    if (fd.has('rate')) opt('rate', num(fd.get('rate')));
    opt('accrual', fd.get('accrual'));
    opt('payout', fd.get('accrual') ? fd.get('payout') : undefined);
    opt('payout_day', fd.get('payout') === 'monthly' && fd.get('accrual') ? Math.max(1, Math.min(31, parseInt(fd.get('payout_day'), 10) || 0)) || undefined : undefined);
    opt('interest_from', fd.get('interest_from'));
    patch.interest_mode = fd.get('interest_mode') || undefined;
    patch.interest_auto = undefined;
    const af = readAccForm(f);
    patch.tiered = af.tiered ? true : undefined;
    patch.tiers = af.tiered ? af.tiers : undefined;
    patch.tier_basis = af.tiered && af.tier_basis === 'prev' ? 'prev' : undefined;
    const defCards = S.config.accounts.filter((a) => a.kind === 'card').map((a) => a.id).sort().join();
    patch.tier_accounts = af.tiered && af.tier_accounts.slice().sort().join() !== defCards ? af.tier_accounts : undefined;
    if (af.tiered && !af.tiers.length) return toast('Добавьте хотя бы одну ступень', 'err');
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
    if (S.returnTx && kind === 'cat') {
      sheetState = S.returnTx;
      S.returnTx = null;
      if (patch.kind === (sheetState.cur.type === 'income' ? 'in' : 'out')) sheetState.cur.category = newId;
      toast('Категория добавлена');
      return drawSheet();
    }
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

// ================= Кредиты =================

const activeLoans = () => (S.config.loans || []).filter((l) => !l.archived);
function isLoanCat(id) {
  const c = S.config.categories.find((x) => x.id === id);
  return !!c && (c.loan || c.id === 'loan');
}
const loanCatId = () => (S.config.categories.find((c) => c.loan && !c.archived) || S.config.categories.find((c) => c.id === 'loan'))?.id;
S.calc = {};

function renderLoans() {
  const tx = allTx();
  const loans = S.config.loans || [];
  const act = loans.filter((l) => !l.archived);
  const calcs = act.map((l) => [l, C.loanCalc(S.config, l, tx)]);
  const owe = (l, c) => (c.balance > 0 && l.rate ? C.loanToday(S.config, l, tx).payoff : c.balance);
  const debt = calcs.reduce((s, [l, c]) => s + owe(l, c), 0);
  const monthly = calcs.reduce((s, [, c]) => s + (c.balance > 0 ? c.payment : 0), 0);
  return `
  <h2 class="sect">Кредиты</h2>
  ${act.length > 1 ? `<div class="tiles two"><div class="tile"><span>Всего долгов</span><b>${fmt(debt)}</b></div><div class="tile"><span>Платежи в месяц</span><b>${fmt(monthly)}</b></div></div>` : ''}
  ${calcs.map(([l, c]) => {
    const start = l.principal || l.anchor.balance;
    const pct = Math.max(0, Math.min(1, 1 - c.balance / start));
    return `<button class="card loan" data-act="loan" data-id="${esc(l.id)}">
      <div class="loan-h"><b>${esc(l.name)}</b><span class="muted small">${esc(l.bank || '')}</span></div>
      <div class="loan-bal"><span data-count="${owe(l, c)}">${fmt(owe(l, c))}</span></div>
      ${c.balance > 0 && l.rate ? `<div class="muted small">долг ${fmt(c.balance)} + проценты на сегодня ${fmt(C.round2(owe(l, c) - c.balance))} — как в банке</div>` : ''}
      <span class="prog"><span class="prog-fill" data-w="${(pct * 100).toFixed(1)}"></span></span>
      <div class="loan-grid">
        <span>Ставка<b>${l.rate}%</b></span>
        <span>Платёж<b>${fmt(c.payment)}</b></span>
        <span>Следующий<b>${c.next ? C.fmtDate(c.next.date) : '—'}</b></span>
        <span>Закроется<b>${c.balance > 0 ? monthYear(c.payoff) : 'закрыт'}</b></span>
      </div>
      ${c.balance > 0 ? `<div class="muted small">Ещё переплата процентами: <b class="neg">${fmt(c.interestFuture)}</b> · осталось платежей: ${c.monthsLeft}</div>` : ''}
      ${c.balance > 0 && l.rate ? (() => { const d = C.loanToday(S.config, l, tx); return `<div class="muted small">Проценты растут на +${fmt(d.daily)} в день</div>`; })() : ''}
    </button>`;
  }).join('') || empty('Кредитов нет.', 'idle')}
  <div class="toolbar"><button class="btn" data-act="loan-new">+ Добавить кредит</button></div>
  ${loans.some((l) => l.archived) ? `<details class="card"><summary>Архив кредитов</summary>${loans.filter((l) => l.archived).map((l) => `<button class="cfg-link" data-act="loan" data-id="${esc(l.id)}"><span>${esc(l.name)}</span><span class="muted small">${esc(l.bank || '')}</span><span class="chev">›</span></button>`).join('')}</details>` : ''}
  ${peopleCard(tx, 'Долги')}
  ${recurringCard()}
  ${projectsCard(tx)}`;
}

function recurringCard() {
  const x = ix();
  const list = (S.config.recurring || []).filter((r) => !r.archived).sort((a, b) => a.day - b.day);
  return `<section class="card"><div class="h3row"><h3>Регулярные платежи ${H('Ежемесячные платежи: подписки, связь, хостинг. Кредиты сюда не входят — они выше. Напоминание появляется на обзоре за 3 дня.')}</h3><button class="btn link" data-act="nav" data-view="cfg-rec">Изменить</button></div>
    ${list.map((r) => `<div class="settle"><span>${esc(r.name)} <span class="muted small">· ${r.day}-го · ${esc(x.acc.get(r.account)?.name || '')}</span></span><b>${fmt(r.amount)}</b></div>`).join('') || '<p class="muted small">Пока нет. Нажмите «Изменить», чтобы добавить.</p>'}
    ${list.length ? `<div class="settle muted small"><span>Всего в месяц</span><b>${fmt(list.reduce((a, r) => a + r.amount, 0))}</b></div>` : ''}
  </section>`;
}

// ---------- заказы ----------
function projectsCard(tx) {
  const ps = C.projectStatus(S.config, tx);
  const act = ps.filter((p) => p.status !== 'done'), done = ps.filter((p) => p.status === 'done');
  const owed = act.reduce((s, p) => s + (p.owed || 0), 0);
  return `<section class="card">
    <h3>Заказы ${H('Деньги заказа лежат в своём конверте и тратятся только на него. Пока заказ не завершён, в отчётах они не считаются доходом. «Завершить» — остаток переходит в свободные деньги, а прибыль заказа одной суммой попадает в доходы.')}</h3>
    ${owed ? `<div class="tiles two"><div class="tile"><span>Ждать оплат</span><b class="pos">${fmt(owed)}</b></div><div class="tile"><span>На конвертах заказов</span><b>${fmt(act.reduce((s, p) => s + p.balance, 0))}</b></div></div>` : ''}
    ${act.map((p) => `<button class="prj" data-act="prj-open" data-id="${esc(p.id)}">
      <span class="prj-h"><b>${esc(p.name)}</b><span class="muted small">${p.price ? `цена ${fmt(p.price)}` : 'цена не указана'}${p.hide_total ? ' · не в итоге' : ''}</span></span>
      ${p.price ? `<span class="prog"><span class="prog-fill" data-w="${Math.min(100, (p.received / p.price) * 100).toFixed(1)}"></span></span>` : ''}
      <span class="prj-g"><span>получено <b>${fmt(p.received)}</b></span><span>потрачено <b>${fmt(p.spent)}</b></span><span>осталось <b>${fmt(p.balance)}</b></span>${p.owed ? `<span>ждать <b class="pos">${fmt(p.owed)}</b></span>` : ''}</span>
    </button>`).join('') || '<p class="muted small">Активных заказов нет.</p>'}
    <div class="toolbar"><button class="btn" data-act="prj-new">+ Заказ</button></div>
    ${done.length ? `<details><summary class="muted small">Завершённые (${done.length})</summary>${done.map((p) => `<button class="cfg-link" data-act="prj-open" data-id="${esc(p.id)}"><span>${esc(p.name)}</span><span class="${p.profit >= 0 ? 'pos' : 'neg'}">${C.fmtMoney(p.profit, { sign: true })}</span><span class="chev">›</span></button>`).join('')}</details>` : ''}
  </section>`;
}

function prjSheet(id) {
  const p = id ? C.projectStatus(S.config, allTx()).find((x) => x.id === id) : null;
  const inCats = S.config.categories.filter((c) => c.kind === 'in' && !c.archived);
  const defCat = inCats.find((c) => c.id === 'side' || /подработ/i.test(c.name))?.id || inCats[0]?.id;
  openSheet(`<form data-form="prj" data-id="${esc(id || '')}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>${p ? esc(p.name) : 'Новый заказ'}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${p ? `<div class="tiles">
      <div class="tile"><span>Получено</span><b>${fmt(p.received)}</b></div>
      <div class="tile"><span>Потрачено</span><b>${fmt(p.spent)}</b></div>
      <div class="tile"><span>${p.status === 'done' ? 'Прибыль' : 'На конверте'}</span><b class="${p.status === 'done' ? (p.profit >= 0 ? 'pos' : 'neg') : ''}">${fmt(p.status === 'done' ? p.profit : p.balance)}</b></div>
    </div>
    ${p.status !== 'done' ? `<p class="muted small">${p.owed ? `Заказчик ещё должен <b>${fmt(p.owed)}</b>. ` : ''}При завершении в свободные деньги перейдёт <b>${fmt(p.balance)}</b>.</p>
    <div class="toolbar">
      <button type="button" class="btn" data-act="prj-op" data-id="${esc(id)}" data-k="income">+ Оплата</button>
      <button type="button" class="btn" data-act="prj-op" data-id="${esc(id)}" data-k="expense">+ Трата</button>
      <button type="button" class="btn primary" data-act="prj-done" data-id="${esc(id)}">Завершить</button>
    </div>` : `<p class="muted small">Завершён ${C.fmtDate(p.done)}.</p>`}
    ${p.ops.length ? `<div class="list">${[...p.ops].reverse().map((t) => txRow(t, { date: true })).join('')}</div>` : ''}
    <details><summary class="muted small">Изменить</summary>` : ''}
      <label>Название<input name="name" value="${esc(p?.name || '')}" maxlength="60" required placeholder="Инфра для Миши"></label>
      <div class="row2">
        <label>Заказчик<input name="client" value="${esc(p?.client || '')}" maxlength="40"></label>
        <label><span class="lt">Цена, ₽ ${H('Сколько всего должен заплатить заказчик. Можно поменять, если договорились о доплате. Пусто — цена не указана.')}</span><input name="price" inputmode="decimal" value="${esc(p?.price ?? '')}"></label>
      </div>
      <label class="check"><input type="checkbox" name="hide_total" ${p ? (p.hide_total ? 'checked' : '') : 'checked'}> Не учитывать во «Всего денег» ${H('Пока заказ идёт, его деньги не входят в итог на обзоре — чтобы не начать их тратить. На счёте и в конверте заказа они видны как обычно.')}</label>
      ${p ? '' : `<div class="row2">
        <label>Счёт<select name="account">${accOptions(defAcc())}</select></label>
        <label>Категория дохода<select name="category">${inCats.map((c) => `<option value="${c.id}" ${c.id === defCat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      </div>`}
      <div class="sheet-actions">${p?.status === 'done' ? `<button type="button" class="btn" data-act="prj-reopen" data-id="${esc(id)}">Вернуть в работу</button>` : ''}<button class="btn primary grow" type="submit">${p ? 'Сохранить' : 'Создать'}</button></div>
    ${p ? '</details>' : ''}
  </form>`);
}

async function prjSubmit(f, fd) {
  const id = f.dataset.id;
  const name = fd.get('name').trim();
  const price = parseAmount(fd.get('price') || '');
  const base = { name, client: (fd.get('client') || '').trim() || undefined, price: Number.isFinite(price) && price > 0 ? price : undefined, hide_total: fd.get('hide_total') ? true : undefined };
  await busy(async () => {
    if (id) {
      await saveConfig((d) => ({ ...d, projects: d.projects.map((p) => (p.id === id ? { ...p, ...base } : p)), envelopes: d.envelopes.map((e) => (e.id === d.projects.find((p) => p.id === id).envelope ? { ...e, name: `Заказ: ${name}` } : e)) }), `заказ «${name}»`);
    } else {
      const pid = slug(name, new Set((S.config.projects || []).map((p) => p.id)));
      const eid = slug(`prj_${pid}`, new Set(S.config.envelopes.map((e) => e.id)));
      const account = fd.get('account');
      await saveConfig((d) => ({ ...d, envelopes: [...d.envelopes, { id: eid, name: `Заказ: ${name}`, account, type: 'project', icon: '🧰' }], projects: [...(d.projects || []), { id: pid, ...base, envelope: eid, account, category: fd.get('category'), status: 'active' }] }), `новый заказ «${name}»`);
    }
    closeSheet();
    rerender();
  });
}

async function prjDone(id) {
  const p = C.projectStatus(S.config, allTx()).find((x) => x.id === id);
  if (!p) return;
  await busy(async () => {
    const free = C.defaultEnvelope(S.config, p.account);
    // остаток конверта заказа — в свободные деньги счёта
    if (Math.abs(p.balance) >= 0.01) {
      const t = { id: C.newId(), date: C.today(), type: 'alloc', amount: Math.abs(p.balance), envelope: p.balance > 0 ? p.envelope : free, to_envelope: p.balance > 0 ? free : p.envelope, note: `заказ «${p.name}» завершён`, src: 'app', ts: new Date().toISOString() };
      await saveTx(t);
    }
    await saveConfig((d) => ({ ...d, projects: d.projects.map((x) => (x.id === id ? { ...x, status: 'done', done: C.today() } : x)), envelopes: d.envelopes.map((e) => (e.id === p.envelope ? { ...e, archived: true } : e)) }), `заказ «${p.name}» завершён`);
    closeSheet();
    rerender();
    toast(`Заказ завершён: ${p.profit >= 0 ? 'прибыль' : 'убыток'} ${fmt(Math.abs(p.profit))}`);
    if (p.profit > 0) setTimeout(B.runAcross, 300);
  });
}

// ---------- долги людей ----------
function peopleCard(tx, title = 'Люди') {
  const ds = C.debtStatus(S.config, C.toBase(S.config, tx, S.rates));
  const list = ds.list.filter((d) => !d.archived || Math.abs(d.balance) >= 0.01);
  const closed = ds.list.filter((d) => d.archived && Math.abs(d.balance) < 0.01);
  return `<section class="card">
    <h3>${title} ${H('Кто кому сколько должен. Долги не попадают в траты и доходы. «Отдал» — дал в долг или вернул свой, «Получил» — взял в долг или вернули мне.')}</h3>
    ${ds.owedToMe || ds.iOwe ? `<div class="tiles two"><div class="tile"><span>Мне должны</span><b class="${ds.owedToMe ? 'pos' : ''}">${fmt(ds.owedToMe)}</b></div><div class="tile"><span>Я должен</span><b class="${ds.iOwe ? 'neg' : ''}">${fmt(ds.iOwe)}</b></div></div>` : ''}
    ${list.map((d) => `<button class="cfg-link" data-act="debt-open" data-id="${esc(d.id)}"><span>${esc(d.name)}</span><span class="${d.balance > 0 ? 'pos' : d.balance < 0 ? 'neg' : 'muted'}">${Math.abs(d.balance) < 0.01 ? 'в расчёте' : d.balance > 0 ? `должен мне ${fmt(d.balance)}` : `я должен ${fmt(-d.balance)}`}</span><span class="chev">›</span></button>`).join('') || '<p class="muted small">Долгов нет.</p>'}
    <div class="toolbar"><button class="btn" data-act="add" data-type="debt">+ Долг</button></div>
    ${closed.length ? `<details><summary class="muted small">Закрытые: ${closed.length}</summary>${closed.map((d) => `<button class="cfg-link" data-act="debt-open" data-id="${esc(d.id)}"><span>${esc(d.name)}</span><span class="muted">закрыт</span><span class="chev">›</span></button>`).join('')}</details>` : ''}
  </section>`;
}

function debtSheet(id) {
  const ds = C.debtStatus(S.config, C.toBase(S.config, allTx(), S.rates));
  const d = ds.list.find((x) => x.id === id);
  if (!d) return;
  openSheet(`<form data-form="debt" data-id="${esc(id)}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>${esc(d.name)}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <p class="big-line ${d.balance > 0 ? 'pos' : d.balance < 0 ? 'neg' : ''}">${Math.abs(d.balance) < 0.01 ? 'В расчёте' : d.balance > 0 ? `Должен мне ${fmt(d.balance)}` : `Я должен ${fmt(-d.balance)}`}</p>
    ${d.archived ? `<p class="muted small">Долг закрыт.</p><div class="toolbar"><button type="button" class="btn" data-act="debt-close" data-id="${esc(id)}" data-k="open">Открыть снова</button></div>` : `<div class="toolbar">
      <button type="button" class="btn" data-act="debt-op" data-id="${esc(id)}" data-k="give">Отдал</button>
      <button type="button" class="btn" data-act="debt-op" data-id="${esc(id)}" data-k="take">Получил</button>
      ${Math.abs(d.balance) < 0.01 ? `<button type="button" class="btn primary" data-act="debt-close" data-id="${esc(id)}" data-k="close">Закрыть долг</button>` : ''}
    </div>
    ${Math.abs(d.balance) >= 0.01 ? '<p class="muted small">Закрыть долг можно, когда он погашен полностью.</p>' : ''}`}
    ${d.ops.length ? `<div class="list">${[...d.ops].reverse().map((t) => txRow(t, { date: true })).join('')}</div>` : ''}
    <details><summary class="muted small">Изменить</summary>
      <label>Имя<input name="name" value="${esc(d.name)}" maxlength="40" required></label>
      <label><span class="lt">Долг до начала учёта, ₽ ${H('Плюс — мне должны, минус — я должен. Если долг возник уже в учёте, оставьте 0.')}</span><input name="start" inputmode="decimal" value="${esc(d.start ?? '')}" placeholder="0"></label>
      <label>Заметка<input name="note" value="${esc(d.note || '')}" maxlength="200"></label>
      <label class="check"><input type="checkbox" name="archived" ${d.archived ? 'checked' : ''}> Закрыт</label>
      <div class="sheet-actions"><button class="btn primary grow" type="submit">Сохранить</button></div>
    </details>
  </form>`);
}

const M_IN = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
const M_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const monthYear = (d) => `${M_SHORT[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const monthYearIn = (d) => `${M_IN[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;

function renderLoan() {
  const l = (S.config.loans || []).find((x) => x.id === S.loanId);
  if (!l) return '<p class="muted">Кредит не найден.</p>';
  const tx = allTx();
  const sv = C.loanSavings(S.config, l, tx);
  const c = sv.real;
  const pays = C.loanTx(S.config, l, tx).reverse();
  const cs = S.calc[l.id] || { extra: '', amount: '', date: C.addDays(C.today(), 1), mode: l.prepay_mode || 'term' };
  S.calc[l.id] = cs;
  return `
  <button class="btn link back" data-act="nav" data-view="loans">← Обязательства</button>
  <section class="hero">
    ${(() => { const d = c.balance > 0 && l.rate ? C.loanToday(S.config, l, tx) : null; const v = d ? d.payoff : c.balance; return `<div class="label">${esc(l.name)}${l.bank ? ` · ${esc(l.bank)}` : ''} · задолженность на сегодня</div>
    <div class="big"><span data-count="${v}">${fmt(v)}</span></div>
    ${d ? `<div class="sub">долг ${fmt(c.balance)} + проценты ${fmt(d.accrued)}</div>` : ''}`; })()}
    <div class="sub">Ставка <b>${l.rate}%</b> · платёж <b>${fmt(c.payment)}</b> ${l.pay_day ? `${l.pay_day}-го` : ''} · закроется в <b>${monthYearIn(c.payoff)}</b></div>
  </section>
  ${(() => {
    const d = C.loanToday(S.config, l, tx);
    if (!(c.balance > 0) || !l.rate) return '';
    return `<section class="card today-int">
      <div class="ti-row"><span>Набежало процентов с ${C.fmtDate(d.since)}</span><b class="neg">${fmt(d.accrued)}</b></div>
      <div class="ti-row"><span>Каждый день прибавляется ${H(`Остаток ${fmt(d.balance)} × ${l.rate}% / ${+C.today().slice(0, 4) % 4 === 0 ? 366 : 365} дней. Проценты начисляются ежедневно и списываются из ближайшего платежа, остальное платежа идёт в тело.`)}</span><b>+${fmt(d.daily)}</b></div>
      <div class="ti-row"><span>Закрыть целиком сегодня ${H('Остаток долга плюс проценты, набежавшие на сегодня. Точную сумму полного досрочного погашения называет банк.')}</span><b>${fmt(d.payoff)}</b></div>
      ${d.next ? `<p class="muted small">Платёж ${C.fmtDate(d.next.date)}: проценты ${fmt(d.next.interest)}, в тело ${fmt(d.next.principal)}${d.assumed ? ' · прошлые платежи считаются внесёнными по графику' : ''}</p>` : ''}
    </section>`;
  })()}
  <div class="tiles">
    <div class="tile"><span>Переплата впереди</span><b class="neg">${fmt(c.interestFuture)}</b></div>
    <div class="tile"><span>Уплачено процентов</span><b>${fmt(c.factInterest)}</b></div>
    <div class="tile"><span>Сэкономлено досрочками</span><b class="pos">${fmt(Math.max(0, sv.saved))}</b></div>
  </div>
  ${sv.monthsSaved > 0 ? `<p class="muted small center">Досрочки сократили срок на ${sv.monthsSaved} мес.</p>` : ''}
  <div class="toolbar">
    <button class="btn primary" data-act="loan-pay" data-id="${esc(l.id)}">Записать платёж</button>
    <button class="btn" data-act="loan-prepay" data-id="${esc(l.id)}">Досрочка</button>
    <button class="btn" data-act="loan-edit" data-id="${esc(l.id)}">Изменить</button>
  </div>

  <section class="card">
    <h3>Калькулятор досрочки</h3>
    <form id="calcform" class="calc" autocomplete="off" data-id="${esc(l.id)}">
      <div class="row2">
        <label>Доплата каждый месяц, ₽<input name="extra" inputmode="decimal" value="${esc(cs.extra)}" placeholder="0"></label>
        <label>Разово, ₽<input name="amount" inputmode="decimal" value="${esc(cs.amount)}" placeholder="0"></label>
      </div>
      <div class="row2">
        <label>Дата разовой<input type="date" name="date" value="${esc(cs.date)}"></label>
        <label>Что уменьшать<select name="mode"><option value="term" ${cs.mode === 'term' ? 'selected' : ''}>срок</option><option value="payment" ${cs.mode === 'payment' ? 'selected' : ''}>платёж</option></select></label>
      </div>
    </form>
    <div id="calc-res"></div>
  </section>

  <section class="card"><h3>Остаток долга</h3><div id="loan-legend"></div><div class="colbox" id="loan-line"></div></section>
  <section class="card"><h3>Из чего состоят платежи (ближайшие 12)</h3>${legendHTML([['s1', 'в погашение долга'], ['s2', 'проценты банку']])}<div class="colbox" id="loan-stack"></div></section>

  ${(() => {
    const ch = C.scheduleCheck(S.config, l);
    return `<section class="card">
      <h3>График банка ${H('Таблица платежей из приложения банка. По её датам проценты и тело берутся из банка, а не из расчёта, пока остаток долга совпадает. После досрочки — вставить новый график.')}</h3>
      ${ch ? `<p class="small">Платежей: ${ch.rows} · ${fmtS(ch.from)} ${ch.from.slice(0, 4)} — ${fmtS(ch.to)} ${ch.to.slice(0, 4)}</p>
        <p class="muted small">${ch.maxDiff < 0.01 ? 'Расчёт совпадает с банком до копейки' : `Свой расчёт расходится с банком до ${fmt(ch.maxDiff)} в платеже ${C.fmtDate(ch.at)}`}</p>` : '<p class="muted small">Не загружен — проценты по расчёту.</p>'}
      <div class="toolbar"><button class="btn" data-act="loan-sched" data-id="${esc(l.id)}">${ch ? 'Заменить' : 'Вставить график'}</button>${ch ? `<button class="btn danger" data-act="loan-sched-del" data-id="${esc(l.id)}">Убрать</button>` : ''}</div>
    </section>`;
  })()}

  <details class="card"><summary>График платежей (${c.rows.length}) ${H('✓ — записанный платёж, ⚡ — досрочка, ⚠ — дата прошла, платёж не записан, б — цифры из графика банка.')}</summary>
    <table class="tbl"><thead><tr><th>Дата</th><th>Платёж</th><th>%</th><th>Долг</th><th>Остаток</th></tr></thead><tbody>
    ${c.rows.map((r) => `<tr class="k-${r.kind}"><td>${r.date.slice(8)}.${r.date.slice(5, 7)}.${r.date.slice(2, 4)}${r.kind === 'prepay' ? ' ⚡' : r.kind === 'due' ? ' ⚠' : r.kind === 'fact' ? ' ✓' : ''}${r.bank ? ' <small class="muted">б</small>' : ''}</td><td>${fmt(r.payment)}</td><td>${fmt(r.interest)}</td><td>${fmt(r.principal)}</td><td>${fmt(r.balance)}</td></tr>`).join('')}
    </tbody></table>
  </details>

  <section class="card"><h3>Платежи по кредиту</h3>${pays.length ? pays.map((t) => txRow(t, { date: true })).join('') : '<p class="muted small">Платежей пока нет.</p>'}</section>
  ${l.note ? `<p class="muted small">${esc(l.note)}</p>` : ''}`;
}

function calcOpts(cs) {
  const extra = parseAmount(cs.extra) || 0;
  const amount = parseAmount(cs.amount) || 0;
  return { extraMonthly: extra > 0 ? extra : 0, oneTime: amount > 0 ? { date: cs.date || C.today(), amount } : null, mode: cs.mode };
}

function mountLoan() {
  S._loanDrawn = false;
  const l = (S.config.loans || []).find((x) => x.id === S.loanId);
  if (!l) return;
  const tx = allTx();
  const base = C.loanCalc(S.config, l, tx);
  const draw = () => {
    const cs = S.calc[l.id];
    const o = calcOpts(cs);
    const active = o.extraMonthly || o.oneTime;
    const alt = active ? C.loanCalc(S.config, l, tx, o) : null;
    const res = $('#calc-res');
    if (res) {
      res.innerHTML = !active ? '<p class="muted small">Доплата покажет новую дату закрытия и экономию.</p>' : `
        <div class="tiles">
          <div class="tile"><span>Закроется</span><b>${monthYear(alt.payoff)}</b></div>
          <div class="tile"><span>Короче на</span><b>${Math.max(0, C.monthsBetween(alt.payoff, base.payoff))} мес.</b></div>
          <div class="tile"><span>Экономия</span><b class="pos">${fmt(Math.max(0, base.interestTotal - alt.interestTotal))}</b></div>
        </div>
        ${o.mode === 'payment' && o.oneTime ? `<p class="muted small">Новый платёж после разовой досрочки: <b>${fmt(alt.rows.find((r) => r.date > o.oneTime.date && r.kind === 'plan')?.payment || 0)}</b></p>` : ''}`;
    }
    const pts = (c) => [{ x: l.anchor.date, y: l.anchor.balance }, ...c.rows.map((r) => ({ x: r.date, y: r.balance }))];
    const series = [{ name: 'сейчас', cls: 's1', points: pts(base) }];
    if (alt) series.push({ name: 'с досрочкой', cls: 's2', dashed: true, points: pts(alt) });
    $('#loan-legend').innerHTML = alt ? legendHTML([['s1', 'по текущему графику'], ['s2', 'с досрочкой', true]]) : '';
    const box = $('#loan-line');
    const tip = box.querySelector('.tip');
    const svg = lineSVG(series, box.clientWidth || 320, 180, { marker: C.today() });
    box.innerHTML = S._loanDrawn ? quiet(svg) : svg;
    S._loanDrawn = true;
    if (tip) box.appendChild(tip);
    S._lineSeries = series;
    if (!tip) attachLineTooltip(box, () => S._lineSeries, fmt, (d) => `${C.fmtDate(d)} ${d.slice(0, 4)}`);
  };
  draw();
  const stackBox = $('#loan-stack');
  const next = base.rows.filter((r) => r.kind === 'plan' || r.kind === 'due').slice(0, 12);
  const rows = next.map((r) => ({ label: `${r.date.slice(5, 7)}.${r.date.slice(2, 4)}`, values: [r.principal, r.interest] }));
  stackBox.innerHTML = barsSVG(rows, stackBox.clientWidth || 320, 170, { stacked: true });
  attachTooltip(stackBox, (i) => `<b>${fmt(next[i].payment)}</b><span>${C.fmtDate(next[i].date)}</span><span><i class="sw"></i>долг ${fmt(next[i].principal)}</span><span><i class="sw s2"></i>проценты ${fmt(next[i].interest)}</span>`);
  $('#calcform').addEventListener('input', (e) => {
    const fd = new FormData(e.currentTarget);
    S.calc[l.id] = { extra: fd.get('extra'), amount: fd.get('amount'), date: fd.get('date'), mode: fd.get('mode') };
    draw();
  });
  $('#calcform').addEventListener('change', (e) => e.currentTarget.dispatchEvent(new Event('input')));
}

function loanSheet(id) {
  const l = id ? S.config.loans.find((x) => x.id === id) : { rate: '', payment: '', pay_day: '', anchor: { date: C.today(), balance: '' }, prepay_mode: 'term' };
  openSheet(`<form data-form="loan" data-id="${esc(id || '')}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>${id ? 'Кредит' : 'Новый кредит'}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <div class="row2">
      <label>Название<input name="name" value="${esc(l.name || '')}" required maxlength="40"></label>
      <label>Банк<input name="bank" value="${esc(l.bank || '')}" maxlength="40"></label>
    </div>
    <div class="row2">
      <label>Ставка, % годовых<input name="rate" inputmode="decimal" value="${l.rate ?? ''}" required></label>
      <label>Платёж в месяц, ₽<input name="payment" inputmode="decimal" value="${l.payment ?? ''}" required></label>
    </div>
    <div class="row2">
      <label>День платежа<input name="pay_day" inputmode="numeric" value="${l.pay_day ?? ''}" required></label>
      <label>Досрочки уменьшают<select name="prepay_mode"><option value="term" ${l.prepay_mode !== 'payment' ? 'selected' : ''}>срок</option><option value="payment" ${l.prepay_mode === 'payment' ? 'selected' : ''}>платёж</option></select></label>
    </div>
    <div class="row2">
      <label><span class="lt">Дата остатка ${H('Опорная точка: остаток долга на дату из приложения банка, лучше сразу после очередного платежа. От неё считается всё остальное.')}</span><input type="date" name="anchor_date" value="${esc(l.anchor?.date || '')}" required></label>
      <label>Остаток долга, ₽<input name="anchor_balance" inputmode="decimal" value="${l.anchor?.balance ?? ''}" required></label>
    </div>
    <label>Сумма кредита изначально, ₽ (для прогресса)<input name="principal" inputmode="decimal" value="${l.principal ?? ''}" placeholder="необязательно"></label>
    <label><span class="lt">Ссылка на оплату ${H('Куда ведёт кнопка «Оплатить» в напоминании. Пусто — сайт банка из поля «Банк», если банк известен.')}</span><input name="pay_url" type="url" value="${esc(l.pay_url || '')}" placeholder="${esc(bankUrl(l.bank) || 'https://…')}"></label>
    <label>Заметка<input name="note" value="${esc(l.note || '')}" maxlength="300"></label>
    <div class="sheet-actions">
      ${id ? (l.archived ? `<button type="button" class="btn" data-act="loan-arch" data-id="${esc(id)}" data-v="0">Вернуть</button>` : `<button type="button" class="btn danger" data-act="loan-arch" data-id="${esc(id)}" data-v="1">В архив</button>`) : ''}
      <button class="btn primary grow" type="submit">${id ? 'Сохранить' : 'Добавить'}</button>
    </div>
  </form>`);
}

function submitLoan(f) {
  const fd = new FormData(f);
  const id = f.dataset.id;
  const vals = {
    name: fd.get('name').trim(),
    bank: fd.get('bank').trim() || undefined,
    pay_url: safeUrl(fd.get('pay_url')) || undefined,
    rate: parseAmount(fd.get('rate')),
    payment: parseAmount(fd.get('payment')),
    pay_day: Math.max(1, Math.min(31, parseInt(fd.get('pay_day'), 10) || 1)),
    prepay_mode: fd.get('prepay_mode'),
    anchor: { date: fd.get('anchor_date'), balance: parseAmount(fd.get('anchor_balance')) },
    principal: num(fd.get('principal')),
    note: fd.get('note').trim() || undefined,
  };
  if (![vals.rate, vals.payment, vals.anchor.balance].every(Number.isFinite)) return toast('Проверьте ставку, платёж и остаток', 'err');
  busy(async () => {
    await saveConfig((d) => {
      d.loans = d.loans || [];
      let it = d.loans.find((x) => x.id === id);
      if (!it) {
        it = { id: slug(vals.name, new Set(d.loans.map((x) => x.id))) };
        d.loans.push(it);
        S.loanId = it.id;
      }
      for (const [k, v] of Object.entries(vals)) {
        if (v === undefined) delete it[k];
        else it[k] = v;
      }
      return d;
    }, `кредит: ${vals.name}`);
    closeSheet();
    toast('Сохранено');
    go(id ? S.view : 'loan');
  });
}

function loanAction(act, b) {
  const id = b.dataset.id;
  const l = (S.config.loans || []).find((x) => x.id === id);
  if (act === 'loan') {
    S.loanId = id;
    return go('loan');
  }
  if (act === 'loan-new') return loanSheet(null);
  if (act === 'loan-edit') return loanSheet(id);
  if (act === 'loan-sched') return schedSheet(id);
  if (act === 'loan-sched-del') {
    if (!confirmDel(b)) return;
    return busy(async () => {
      await saveConfig((d) => ({ ...d, loans: d.loans.map((x) => (x.id === id ? (({ schedule, ...rest }) => rest)(x) : x)) }), `кредит ${l.name}: график банка убран`);
      rerender();
    });
  }
  if (act === 'loan-pay' || act === 'loan-prepay') {
    const c = C.loanCalc(S.config, l, allTx());
    return txSheet(null, {
      type: 'expense',
      category: loanCatId(),
      loan: id,
      account: payAcc(),
      amount: act === 'loan-pay' ? c.next?.amount || l.payment : undefined,
      prepay: act === 'loan-prepay' ? l.prepay_mode || 'term' : undefined,
      date: act === 'loan-pay' && c.next && c.next.date <= C.today() ? c.next.date : C.today(),
    });
  }
  if (act === 'loan-arch') {
    return busy(async () => {
      await saveConfig((d) => {
        const it = d.loans.find((x) => x.id === id);
        if (b.dataset.v === '1') it.archived = true;
        else delete it.archived;
        return d;
      }, `кредит в архив: ${id}`);
      closeSheet();
      go('loans');
    });
  }
}

// ================= Аналитика =================

function anTx() {
  return C.recognizeProjects(S.config, C.toBase(S.config, allTx(), S.rates)).filter((t) => {
    if (t.prepay && !S.withPrepay) return false;
    if (S.repAcc && t.account !== S.repAcc) return false;
    if (S.repEnv && (t.type !== 'expense' || C.envelopeForExpense(S.config, t) !== S.repEnv)) return false;
    return true;
  });
}

// сравнивать можно, только если прошлый период целиком после старта учёта
const prevOk = (pf) => !S.config.opening?.date || pf >= S.config.opening.date;

function dlt(cur, prev, upIsGood = false) {
  if (prev == null) return '';
  const d = C.pctDelta(cur, prev);
  if (d == null || d === 0) return '';
  const good = upIsGood ? d > 0 : d < 0;
  return `<small class="dl ${good ? 'good' : 'bad'}">${d > 0 ? '▲' : '▼'}${Math.abs(d)}%</small>`;
}

const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const ymLabel = (ym) => `${M_SHORT[+ym.slice(5, 7) - 1]}${ym.slice(0, 4) !== C.today().slice(0, 4) ? ' ' + ym.slice(2, 4) : ''}`;

const REP_TABS = [['charts', 'Графики'], ['tables', 'Таблицы'], ['cal', 'Календарь'], ['whatif', 'Что если']];

function repHead() {
  const saved = S.config.saved_reports || [];
  return `<div class="seg reptabs no-print">${REP_TABS.map(([k, n]) => `<button type="button" class="${(S.repTab || 'charts') === k ? 'on' : ''}" data-act="reptab" data-k="${k}">${n}</button>`).join('')}</div>
  ${saved.length || S.repTab !== 'cal' && S.repTab !== 'whatif' ? `<div class="chips saved no-print">${saved.map((r) => `<button class="chip" data-act="rep-load" data-id="${esc(r.id)}">★ ${esc(r.name)}</button>`).join('')}${S.repTab !== 'cal' && S.repTab !== 'whatif' ? '<button class="chip ghost" data-act="rep-save">☆ Сохранить вид</button>' : ''}</div>` : ''}`;
}

function renderReports() {
  const tab = S.repTab || 'charts';
  if (tab === 'tables') return repHead() + renderTables();
  if (tab === 'cal') return repHead() + renderCalendar();
  if (tab === 'whatif') return repHead() + renderWhatIf();
  return repHead() + renderCharts();
}

function rangeBar(from, to) {
  const ranges = [['period', 'Период'], ['week', '7 дней'], ['month', 'Месяц'], ['prev', 'Прошлый месяц'], ['3m', '3 месяца'], ['6m', 'Полгода'], ['year', 'Год'], ['all', 'Всё время'], ['custom', 'Свои даты']];
  return `<div class="chips">${ranges.map(([k, n]) => `<button class="chip ${S.range === k ? 'on' : ''}" data-act="range" data-k="${k}">${n}</button>`).join('')}</div>
  ${S.range === 'custom' ? `<form class="row2 dates" data-form="range"><label>С<input type="date" name="from" value="${from}"></label><label>По<input type="date" name="to" value="${to}"></label></form>` : ''}`;
}

function renderCharts() {
  const [from, to] = rangeOf(S.range);
  const [pf, pt] = C.prevRange(from, to);
  const tx = anTx();
  const ok = prevOk(pf);
  const t = C.totals(tx, from, to), tp = ok ? C.totals(tx, pf, pt) : { income: null, expense: null };
  const days = C.daysBetween(from, to).length, pdays = C.daysBetween(pf, pt).length;
  const save = t.income ? Math.round((t.net / t.income) * 100) : null;
  const dtx = tx.filter((r) => r.type === 'debt' && C.inRange(r, from, to));
  const gave = C.round2(dtx.filter((r) => r.dir === 'give').reduce((a, r) => a + r.amount, 0));
  const took = C.round2(dtx.filter((r) => r.dir === 'take').reduce((a, r) => a + r.amount, 0));
  const debtNet = C.round2(took - gave);
  const net = C.round2(t.net + debtNet);
  const curMonth = to === C.today() && from >= C.today().slice(0, 8) + '01';
  const fc = curMonth ? C.monthForecast(tx) : null;
  const x = ix();
  const cats = C.categoryCompare(S.config, tx, from, to).map((c) => (ok ? c : { ...c, delta: null }));
  const byEnv = new Map();
  for (const tr of tx) {
    if (tr.type !== 'expense' || !C.inRange(tr, from, to)) continue;
    const e = C.envelopeForExpense(S.config, tr);
    byEnv.set(e, (byEnv.get(e) || 0) + tr.amount);
  }
  const envList = [...byEnv.entries()].map(([id, v]) => ({ id, name: x.env.get(id)?.name || id, value: v })).sort((a, b) => b.value - a.value);
  const ranges = [['period', 'Период'], ['week', '7 дней'], ['month', 'Месяц'], ['prev', 'Прошлый месяц'], ['3m', '3 месяца'], ['6m', 'Полгода'], ['year', 'Год'], ['all', 'Всё время'], ['custom', 'Свои даты']];
  const top = C.topTx(tx, from, to, 10);
  const places = C.topPlaces(tx, from, to, 10);
  const maxDay = C.spendByDay(tx, from, to).reduce((m, d) => (d.value > m.value ? d : m), { value: 0 });
  const catChips = [['', 'Все траты'], ...cats.slice(0, 6).map((c) => [c.id, c.name])];
  return `
  <div class="chips">${ranges.map(([k, n]) => `<button class="chip ${S.range === k ? 'on' : ''}" data-act="range" data-k="${k}">${n}</button>`).join('')}</div>
  ${S.range === 'custom' ? `<form class="row2 dates" data-form="range"><label>С<input type="date" name="from" value="${from}"></label><label>По<input type="date" name="to" value="${to}"></label></form>` : ''}
  <div class="repf no-print">
    <select data-repf="env" aria-label="Конверт"><option value="">Все конверты</option>${[...x.env.values()].filter((e) => e.type !== 'unalloc').map((e) => `<option value="${e.id}" ${S.repEnv === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select>
    <select data-repf="acc" aria-label="Счёт"><option value="">Все счета</option>${S.config.accounts.map((a) => `<option value="${a.id}" ${S.repAcc === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
    <button class="chip ${S.withPrepay ? 'on' : ''}" data-act="prepay-toggle">С досрочками</button>
  </div>
  <p class="muted small rng">${fmtS(from)} — ${fmtS(to)} · ${days} дн. ${H(ok ? `Сравнение с периодом ${C.fmtDate(pf)} — ${C.fmtDate(pt)}` : 'Сравнения нет: учёт начат позже прошлого периода')}</p>
  <div class="print-only"><h2>Отчёт: ${C.fmtDate(from)} — ${C.fmtDate(to)}</h2></div>
  ${anomalyCard(0)}
  <div class="tiles">
    <div class="tile"><span>Пришло</span><b>${fmt(t.income)}</b>${dlt(t.income, tp.income, true)}</div>
    <div class="tile"><span>Потрачено</span><b>${fmt(t.expense)}</b>${dlt(t.expense, tp.expense)}</div>
    <div class="tile"><span>Итог ${H('Пришло − потрачено ± долги. Возврат долга не трата, но деньги ушли — поэтому в итоге он учтён.')}</span><b class="${net < 0 ? 'neg' : 'pos'}">${C.fmtMoney(net, { sign: true })}</b>${debtNet ? `<small class="muted">в т. ч. долги ${C.fmtMoney(debtNet, { sign: true })}</small>` : ''}</div>
    <div class="tile"><span>Сбережения</span><b>${save == null ? '—' : save + '%'}</b><small class="muted">от дохода</small></div>
    <div class="tile"><span>В среднем в день</span><b>${fmt(t.expense / days)}</b>${dlt(t.expense / days, ok ? tp.expense / pdays : null)}</div>
    ${fc ? `<div class="tile"><span>Прогноз на месяц</span><b>${fmt(fc.projected)}</b><small class="muted">при таком темпе</small></div>`
      : `<div class="tile"><span>Самый дорогой день</span><b>${fmt(maxDay.value)}</b><small class="muted">${maxDay.date ? C.fmtDate(maxDay.date) : ''}</small></div>`}
  </div>

  <section class="card"><h3>Траты по дням</h3><div class="colbox" id="cols"></div>
    ${days <= 62 ? `<details class="cal-wrap" ${days <= 35 ? 'open' : ''}><summary class="muted small">Календарь</summary>${calendarHTML(C.spendByDay(tx, from, to), fmt)}</details>` : ''}
  </section>
  <section class="card"><h3>По категориям ${H('Стрелка — изменение к прошлому такому же периоду. Тап по строке — подробности.')}</h3>${barsHTML(cats, fmt, { limit: 12 })}</section>
  <section class="card"><h3>По конвертам</h3>${barsHTML(envList, fmt, { limit: 12, onClick: 'env' })}</section>
  ${(() => { const tg = C.spendByTag(tx, from, to); return tg.length ? `<section class="card"><h3>По тегам</h3>${barsHTML(tg, fmt, { limit: 12, onClick: 'tagf' })}</section>` : ''; })()}
  <section class="card"><h3>По месяцам</h3>
    <div class="chips">${catChips.map(([k, n]) => `<button class="chip ${(S.repCat || '') === k ? 'on' : ''}" data-act="repcat" data-k="${k}">${esc(n)}</button>`).join('')}</div>
    <div class="colbox" id="rep-month"></div><p class="muted small" id="rep-month-avg"></p></section>
  <section class="card"><h3>Доходы и расходы по месяцам</h3>${legendHTML([['s1', 'доходы'], ['s2', 'расходы']])}<div class="colbox" id="rep-ie"></div></section>
  <section class="card"><h3>Деньги на счетах</h3><div class="colbox" id="rep-nw"></div></section>
  <section class="card"><h3>По дням недели ${H('Средняя сумма трат в этот день недели.')}</h3><div class="colbox" id="rep-wd"></div></section>
  <section class="card"><h3>Самые крупные траты</h3>${top.length ? top.map((t) => txRow(t, { date: true })).join('') : '<p class="muted small">Нет трат.</p>'}</section>
  <section class="card"><h3>Места ${H('Группировка по комментариям к операциям.')}</h3>
    ${places.length ? places.map((p) => `<button class="place" data-act="place" data-q="${esc(p.key)}"><span>${esc(p.name)}</span><span class="muted small">${p.count} раз · ср. ${fmt(p.total / p.count)}</span><b>${fmt(p.total)}</b></button>`).join('') : '<p class="muted small">Появятся по комментариям к тратам.</p>'}
  </section>
  <details class="card"><summary>Таблица категорий</summary>
    <table class="tbl"><thead><tr><th>Категория</th><th>Сумма</th><th>Доля</th><th>Было</th></tr></thead><tbody>
    ${cats.map((c) => `<tr><td>${esc(c.name)}</td><td>${fmt(c.value)}</td><td>${t.expense ? Math.round((c.value / t.expense) * 100) : 0}%</td><td>${fmt(c.prev)}</td></tr>`).join('')}
    </tbody></table></details>
  <div class="toolbar no-print">
    <button class="btn" data-act="csv">CSV</button>
    <button class="btn" data-act="xlsx">Excel</button>
    <button class="btn" data-act="print">PDF / печать</button>
  </div>`;
}

// Рисует график в контейнере и перерисовывает при изменении ширины.
const quiet = (svg) => svg.replace('class="cols"', 'class="cols static"').replace('class="lines"', 'class="lines static"');

function mountChart(box, render, draws) {
  if (!box) return;
  let first = true;
  const draw = () => {
    const tip = box.querySelector('.tip');
    box.innerHTML = first ? render(box.clientWidth || 320) : quiet(render(box.clientWidth || 320));
    first = false;
    if (tip) box.appendChild(tip);
  };
  draw();
  draws.push(draw);
}

function watchResize(draws) {
  S._ro?.disconnect();
  let rq, lastW = $('#main').clientWidth;
  S._ro = new ResizeObserver(() => {
    const w = $('#main').clientWidth;
    if (w === lastW) return;
    lastW = w;
    cancelAnimationFrame(rq);
    rq = requestAnimationFrame(() => draws.forEach((d) => d()));
  });
  S._ro.observe($('#main'));
}

function mountReports() {
  if (S.repTab === 'whatif') return mountWhatIf();
  if (S.repTab && S.repTab !== 'charts') return;
  const [from, to] = rangeOf(S.range);
  const tx = anTx();
  const draws = [];
  const daily = C.spendByDay(tx, from, to);
  mountChart($('#cols'), (w) => columnsSVG(daily, w), draws);
  attachTooltip($('#cols'), (i) => `<b>${fmt(daily[i].value)}</b><span>${C.fmtDate(daily[i].date, { weekday: true })}</span>`);

  const startM = (S.config.opening?.date || '0000').slice(0, 7);
  let months = C.monthsBack(12, to).filter((m) => m >= startM);
  if (!months.length) months = [to.slice(0, 7)];
  const bm = C.byMonth(tx, months, (t) => t.type === 'expense' && (!S.repCat || t.category === S.repCat));
  const nz = bm.filter((m) => m.value > 0);
  $('#rep-month-avg').textContent = nz.length ? `В среднем ${fmt(nz.reduce((s, m) => s + m.value, 0) / nz.length)} в месяц (по месяцам с тратами)` : '';
  mountChart($('#rep-month'), (w) => barsSVG(bm.map((m) => ({ label: ymLabel(m.month), values: [m.value] })), w), draws);
  attachTooltip($('#rep-month'), (i) => `<b>${fmt(bm[i].value)}</b><span>${monthYear(bm[i].month + '-01')}</span>`);

  const inc = C.byMonth(tx, months, (t) => t.type === 'income');
  const exp = C.byMonth(tx, months);
  mountChart($('#rep-ie'), (w) => barsSVG(months.map((m, i) => ({ label: ymLabel(m), values: [inc[i].value, exp[i].value] })), w), draws);
  attachTooltip($('#rep-ie'), (i) => {
    const n = inc[i].value, e = exp[i].value;
    return `<span>${monthYear(months[i] + '-01')}</span><span><i class="sw"></i>доходы ${fmt(n)}</span><span><i class="sw s2"></i>расходы ${fmt(e)}</span><b>${C.fmtMoney(n - e, { sign: true })}${n ? ` · ${Math.round(((n - e) / n) * 100)}%` : ''}</b>`;
  });

  const nwFrom = C.daysBetween(from, to).length < 14 ? C.addDays(to, -90) : from;
  const nwSeries = [{ name: 'деньги', cls: 's1', points: C.netWorthSeries(S.config, C.toBase(S.config, allTx(), S.rates), nwFrom, to).map((d) => ({ x: d.date, y: d.value })) }];
  mountChart($('#rep-nw'), (w) => lineSVG(nwSeries, w), draws);
  attachLineTooltip($('#rep-nw'), nwSeries, fmt, (d) => C.fmtDate(d, { weekday: true }));

  const wd = C.byWeekday(tx, from, to);
  mountChart($('#rep-wd'), (w) => barsSVG(wd.map((d) => ({ label: WD[d.wd], values: [d.avg] })), w, 150), draws);
  attachTooltip($('#rep-wd'), (i) => `<b>${fmt(wd[i].avg)}</b><span>в среднем по ${['понедельникам', 'вторникам', 'средам', 'четвергам', 'пятницам', 'субботам', 'воскресеньям'][i]}</span><span>всего ${fmt(wd[i].total)}</span>`);
  watchResize(draws);
}

function renderCat() {
  const c = S.config.categories.find((x) => x.id === S.catId);
  if (!c) return '<p class="muted">Категория не найдена.</p>';
  const [from, to] = rangeOf(S.range);
  const [pf, pt] = C.prevRange(from, to);
  const kind = c.kind === 'in' ? 'income' : 'expense';
  const all = anTx();
  const mine = all.filter((t) => t.type === kind && t.category === c.id);
  const inR = mine.filter((t) => C.inRange(t, from, to));
  const sum = inR.reduce((s, t) => s + t.amount, 0);
  const prev = mine.filter((t) => C.inRange(t, pf, pt)).reduce((s, t) => s + t.amount, 0);
  const tot = C.totals(all, from, to)[kind];
  const places = C.topPlaces(inR, from, to, 8);
  return `
  <div class="h3row"><button class="btn link back" data-act="nav" data-view="rep">← Отчёты</button><button class="btn link" data-act="cfg-edit" data-kind="cat" data-id="${esc(c.id)}">${I('edit')} Изменить</button></div>
  <section class="hero">
    <div class="label">${esc(withIco(c))} · ${C.fmtDate(from)} — ${C.fmtDate(to)}</div>
    <div class="big"><span data-count="${sum}">${fmt(sum)}</span> ${dlt(sum, prevOk(pf) ? prev : null, kind === 'income')}</div>
    <div class="sub">${tot ? `${Math.round((sum / tot) * 100)}% всех ${kind === 'income' ? 'доходов' : 'трат'} · ` : ''}${inR.length} опер. · средний чек ${fmt(inR.length ? sum / inR.length : 0)}${prevOk(pf) ? ` · было ${fmt(prev)}` : ''}</div>
  </section>
  <section class="card"><h3>По месяцам</h3><div class="colbox" id="cat-month"></div><p class="muted small" id="cat-avg"></p></section>
  ${places.length ? `<section class="card"><h3>Где</h3>${places.map((p) => `<button class="place" data-act="place" data-q="${esc(p.key)}"><span>${esc(p.name)}</span><span class="muted small">${p.count} раз</span><b>${fmt(p.total)}</b></button>`).join('')}</section>` : ''}
  <section class="card"><div class="h3row"><h3>Операции</h3><button class="btn link" data-act="cat-ops">Все</button></div>
    ${inR.length ? C.sortTx(inR).reverse().slice(0, 30).map((t) => txRow(t, { date: true })).join('') : empty('За период операций нет.')}</section>`;
}

function mountCat() {
  const c = S.config.categories.find((x) => x.id === S.catId);
  if (!c) return;
  const [, to] = rangeOf(S.range);
  const startM = (S.config.opening?.date || '0000').slice(0, 7);
  let months = C.monthsBack(12, to).filter((m) => m >= startM);
  if (!months.length) months = [to.slice(0, 7)];
  const kind = c.kind === 'in' ? 'income' : 'expense';
  const bm = C.byMonth(anTx(), months, (t) => t.type === kind && t.category === c.id);
  const nz = bm.filter((m) => m.value > 0);
  $('#cat-avg').textContent = nz.length ? `В среднем ${fmt(nz.reduce((s, m) => s + m.value, 0) / nz.length)} в месяц` : '';
  const draws = [];
  mountChart($('#cat-month'), (w) => barsSVG(bm.map((m) => ({ label: ymLabel(m.month), values: [m.value] })), w), draws);
  attachTooltip($('#cat-month'), (i) => `<b>${fmt(bm[i].value)}</b><span>${monthYear(bm[i].month + '-01')}</span>`);
  watchResize(draws);
}

function filterSheet() {
  const f = S.filter;
  const x = ix();
  const opt = (list, sel, label) => `<option value="">${label}</option>` + list.map(([v, n]) => `<option value="${esc(v)}" ${sel === v ? 'selected' : ''}>${esc(n)}</option>`).join('');
  const tags = [...new Set(allTx().flatMap((t) => t.tags || []))].sort();
  openSheet(`<form data-form="ofilter" autocomplete="off">
    <div class="sheet-h"><b>Фильтр</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <div class="row2">
      <label>С<input type="date" name="from" value="${esc(f.from || '')}"></label>
      <label>По<input type="date" name="to" value="${esc(f.to || '')}"></label>
    </div>
    <label>Категория<select name="category">${opt(S.config.categories.map((c) => [c.id, c.name + (c.archived ? ' (архив)' : '')]), f.category, 'Любая')}</select></label>
    <div class="row2">
      <label>Конверт<select name="envelope">${opt([...x.env.values()].map((e) => [e.id, e.name]), f.envelope, 'Любой')}</select></label>
      <label>Счёт<select name="account">${opt(S.config.accounts.map((a) => [a.id, a.name]), f.account, 'Любой')}</select></label>
    </div>
    <div class="row2">
      <label>Кто внёс<select name="src">${opt([['app', 'приложение'], ['agent', 'голосовой ввод'], ['assistant', 'ассистент'], ['statement', 'выписка'], ['auto', 'расчёт']], f.src, 'Все')}</select></label>
      <label>Тег<select name="tag">${opt(tags.map((t) => [t, '#' + t]), f.tag, 'Любой')}</select></label>
    </div>
    <div class="row2">
      <label>Сумма от<input name="min" inputmode="decimal" value="${f.min ?? ''}"></label>
      <label>до<input name="max" inputmode="decimal" value="${f.max ?? ''}"></label>
    </div>
    <div class="sheet-actions"><button type="button" class="btn" data-act="fclear-sheet">Сбросить</button><button class="btn primary grow" type="submit">Показать</button></div>
  </form>`);
}

// ================= Бюджет, планы, регулярные платежи =================

function statusLine(e, st) {
  if (!st || e.type !== 'period') return '';
  const parts = [];
  if (st.limit) parts.push(`${fmt(st.spent)} из ${fmt(st.limit)}`);
  else if (st.spent) parts.push(`${fmt(st.spent)} за период`);
  if (st.until) parts.push(`<span class="${st.short ? 'warn-t' : ''}">до ${fmtS(st.until)}</span>`);
  else if (st.balance <= 0 && st.spent) parts.push('<span class="neg">закончились</span>');
  const bar = st.limit ? `<span class="prog ${st.over ? 'over' : ''}"><span class="prog-fill" data-w="${Math.min(100, (st.spent / st.limit) * 100).toFixed(1)}"></span></span>` : '';
  return `${bar}${parts.length ? `<span class="env-sub">${parts.join(' · ')}</span>` : ''}`;
}

// ---------- трата с одного счёта из конверта на другом счёте ----------
// Категория тратит конверт, который лежит на другом счёте, — спросить, из чего тратить.
function xenvInfo(t) {
  if (t.type !== 'expense' || !t.category || t.project) return null;
  const acc = t.account || defAcc();
  const catEnv = C.envelopeForExpense(S.config, { ...t, envelope: undefined });
  const x = ix();
  const env = x.env.get(catEnv);
  if (!env || env.account === acc) return null;
  const free = C.defaultEnvelope(S.config, acc);
  return { env, envAcc: x.acc.get(env.account), acc: x.acc.get(acc), free, freeEnv: x.env.get(free), useFree: t.envelope === free };
}

function xenvHTML(t) {
  const i = xenvInfo(t);
  if (!i) return '';
  const amt = t.amount > 0 ? fmt(t.amount) : 'сумму';
  const freeName = i.freeEnv?.type === 'unalloc' ? `свободных денег «${i.acc.name}»` : `конверта «${i.freeEnv?.name}»`;
  const freeAcc = i.freeEnv?.type === 'unalloc' ? `свободные деньги счёта «${i.acc.name}»` : `конверт «${i.freeEnv?.name}»`;
  return `<div class="xenv">
    <p class="small">Конверт ${esc(withIco(i.env))} лежит на счёте «${esc(i.envAcc.name)}», а оплата идёт со счёта «${esc(i.acc.name)}».</p>
    <div class="seg seg2">
      <button type="button" class="${i.useFree ? '' : 'on'}" data-act="xenv" data-k="cat">Из конверта «${esc(i.env.name)}»</button>
      <button type="button" class="${i.useFree ? 'on' : ''}" data-act="xenv" data-k="free">Из ${esc(freeName)}</button>
    </div>
    <p class="muted small">${i.useFree ? `Конверт «${esc(i.env.name)}» не тронется — трата уменьшит ${esc(freeAcc)}.` : `Потом перевести ${amt} со счёта «${esc(i.envAcc.name)}» на счёт «${esc(i.acc.name)}» — на обзоре будет напоминание.`}</p>
  </div>`;
}

function updateXenv() {
  const box = $('#xenv');
  if (!box || !sheetState) return;
  readSheetSafe();
  // выбор «из свободных» действует только пока конверт категории на другом счёте
  const t = sheetState.cur;
  const i = xenvInfo({ ...t, envelope: undefined });
  if (!i && t.envelope && t.envelope === C.defaultEnvelope(S.config, t.account || defAcc())) t.envelope = undefined;
  const was = !!box.innerHTML;
  box.innerHTML = xenvHTML(t);
  if (!was && box.innerHTML) setTimeout(() => box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50);
}

function gapRow(a, R) {
  const g = R.gaps.find((x) => x.account === a.id);
  if (!g) return '';
  const x = ix();
  const inc = R.settle.filter((m) => m.to === a.id).map((m) => `«${x.acc.get(m.from)?.name}»`);
  const out = R.settle.filter((m) => m.from === a.id).map((m) => `«${x.acc.get(m.to)?.name}»`);
  const label = g.diff < 0 ? `Ждёт перевода${inc.length ? ` из ${inc.join(', ')}` : ''}` : `Перевести${out.length ? ` на ${out.join(', ')}` : ' на другие счета'}`;
  const tip = g.diff < 0
    ? 'С этого счёта оплачено то, что относится к конвертам других счетов. Конверты здесь целы, но денег на счёте пока меньше на эту сумму — до перевода.'
    : 'С других счетов оплачено то, что относится к конвертам этого счёта. Деньги здесь пока лежат лишние — их нужно перевести туда, откуда платили.';
  return `<div class="env gap"><span class="env-name">⇄ ${label} ${H(tip)}</span><span class="env-val ${g.diff < 0 ? 'neg' : ''}">${fmtA(g.diff, a.id, { sign: true })}</span></div>`;
}

// ---------- напоминания о платежах ----------
// Сайты банков по названию (как люди их называют). Своя ссылка у платежа важнее.
const BANKS = [
  [/сбер|sber/i, 'https://online.sberbank.ru/'],
  [/втб|vtb/i, 'https://online.vtb.ru/'],
  [/т-?банк|тинькоф|tinkoff|tbank/i, 'https://www.tbank.ru/mybank/'],
  [/альфа|alfa/i, 'https://web.alfabank.ru/'],
  [/райф|raif/i, 'https://online.raiffeisen.ru/'],
];
const bankUrl = (name) => (name ? BANKS.find(([re]) => re.test(name))?.[1] : null) || null;
// https:// — сайт; intent://…#Intent;package=…;end — приложение на Android (S.browser_fallback_url — сайт для ПК и iPhone)
const safeUrl = (u) => {
  const v = String(u || '').trim();
  return /^https:\/\/[^\s]+$/i.test(v) || /^intent:\/\/[^\s]*#Intent;[^\s]*end;?$/i.test(v) ? v : '';
};
const payHref = (u) => {
  if (!/^intent:/i.test(u) || /Android/i.test(navigator.userAgent)) return u;
  const m = u.match(/;S\.browser_fallback_url=([^;]+)/);
  let f = '';
  try { f = m ? decodeURIComponent(m[1]) : ''; } catch { f = ''; }
  return /^https:\/\/[^\s]+$/i.test(f) ? f : '';
};

// что напомнить: просрочено, сегодня, завтра, в ближайшие 3 дня — пока не отмечено «Оплачено»
function dueList() {
  const td = C.today();
  return C.upcoming(S.config, allTx(), 3)
    .filter((u) => !u.paid)
    .map((u) => {
      const src = u.kind === 'loan' ? (S.config.loans || []).find((l) => l.id === u.id) : (S.config.recurring || []).find((r) => r.id === u.id);
      const days = Math.round((Date.parse(u.date) - Date.parse(td)) / 86400000);
      return { ...u, days, url: payHref(safeUrl(src?.pay_url)) || bankUrl(src?.bank) || '' };
    })
    .sort((a, b) => a.days - b.days);
}

function dueBanner() {
  const list = dueList();
  if (!list.length) return '';
  const when = (d) => (d < 0 ? `просрочен на ${-d} ${plural(-d, 'день', 'дня', 'дней')}` : d === 0 ? 'сегодня' : d === 1 ? 'завтра' : `через ${d} ${plural(d, 'день', 'дня', 'дней')}`);
  const urgent = list[0].days <= 0;
  return `<section class="card due ${urgent ? 'urgent' : ''}">
    <h3>${urgent ? (list[0].days < 0 ? 'Просрочен платёж' : 'Оплатить сегодня') : 'Скоро платёж'}</h3>
    ${list.map((u) => `<div class="due-row ${u.days < 0 ? 'od' : u.days === 0 ? 'today' : ''}">
      <span class="due-t"><b>${esc(u.name)}</b><span class="small">${fmt(u.amount)} · ${when(u.days)}</span></span>
      <span class="due-b">${u.url && payButtonsOn() ? `<a class="btn small primary" href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">Оплатить</a>` : ''}<button class="btn small" data-act="upc-pay" data-kind="${u.kind}" data-id="${esc(u.id)}" data-date="${u.date}">Оплачено</button></span>
    </div>`).join('')}
  </section>`;
}

// красная точка на «Обзоре», если что-то нужно оплатить сегодня или просрочено
function dueDot() {
  const btn = $('#nav [data-view=home]');
  if (!btn || !S.config) return;
  btn.classList.toggle('due-dot', dueList().some((u) => u.days <= 0));
}

function upcomingCard() {
  const list = C.upcoming(S.config, allTx(), 14);
  if (!list.length) return '';
  return `<section class="card"><div class="h3row"><h3>Ближайшие платежи</h3><button class="btn link" data-act="go-cal">Календарь</button></div>
    ${list.map((u) => `<div class="upc ${u.overdue ? 'od' : ''}">
      <span class="upc-n">${esc(u.name)}${u.overdue ? ' <span class="badge warn">просрочен?</span>' : ''}<span class="upc-d">${C.fmtDate(u.date)}</span></span><b>${fmt(u.amount)}</b>
      ${u.paid ? '<span class="muted small">оплачено</span>' : `<button class="btn small" data-act="upc-pay" data-kind="${u.kind}" data-id="${esc(u.id)}" data-date="${u.date}">Оплачено</button>`}
    </div>`).join('')}
  </section>`;
}

function planCard() {
  const p = latestPlan();
  if (!p) return '';
  const items = p.data.items || [];
  const done = items.filter((i) => i.done).length;
  if (done === items.length && p.date < C.addDays(C.today(), -3)) return '';
  return `<button class="card plan-card" data-act="plan" data-date="${p.date}">
    <div class="h3row"><h3>${esc(p.data.title || 'План распределения')}</h3><span class="muted small">${done} из ${items.length}</span></div>
    <span class="prog"><span class="prog-fill" data-w="${items.length ? ((done / items.length) * 100).toFixed(1) : 0}"></span></span>
  </button>`;
}

function forecastCard() {
  const f = C.forecast(S.config, C.recognizeProjects(S.config, C.toBase(S.config, allTx(), S.rates)), 3);
  if (f.insufficient) return `<section class="card"><h3>Прогноз денег</h3><p class="muted small">Появится через ${f.daysLeft} ${plural(f.daysLeft, 'день', 'дня', 'дней')} учёта — пока данных слишком мало.</p></section>`;
  return `<section class="card"><h3>Прогноз денег ${H(`По средним (${f.basis}): +${fmt(f.income)} / −${fmt(f.expense)} в месяц${f.interest ? `, в т. ч. проценты ≈ ${fmt(f.interest)}` : ''}.`)}</h3>
    ${f.rows.map((r) => `<div class="fc"><span>конец ${M_GEN[+r.month.slice(5) - 1]}</span><b class="${r.balance < 0 ? 'neg' : ''}">${fmt(r.balance)}</b></div>`).join('')}
  </section>`;
}
const M_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function goalLine(e) {
  const g = C.goalEta(S.config, allTx(), e);
  if (!g) return '';
  if (g.done) return '<span class="env-sub pos">цель собрана</span>';
  if (!g.perMonth) return '';
  const late = e.deadline && g.eta > e.deadline;
  return `<span class="env-sub ${late ? 'warn-t' : ''}">+${fmt(g.perMonth)}/мес · до ${M_GEN[+g.eta.slice(5, 7) - 1]} ${g.eta.slice(0, 4)}${late ? ' · позже срока' : ''}</span>`;
}

// ---------- планы ----------

function latestPlan() {
  const ds = Object.keys(S.plans || {}).sort();
  const d = ds[ds.length - 1];
  return d ? { date: d, ...S.plans[d] } : null;
}

async function loadPlans() {
  const files = (await S.repo.list('plans')).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(-12);
  const parts = await Promise.all(files.map((f) => S.repo.getJSON(f.path)));
  S.plans = {};
  parts.forEach((p, i) => {
    if (p) S.plans[files[i].name.slice(0, 10)] = { sha: p.sha, data: p.data };
  });
}

function planItemText(i) {
  const x = ix();
  if (i.kind === 'transfer') return `${x.acc.get(i.account)?.name || i.account} → ${x.acc.get(i.to)?.name || i.to}`;
  if (i.kind === 'alloc') return `${x.env.get(i.envelope)?.name || i.envelope} → ${x.env.get(i.to_envelope)?.name || i.to_envelope}`;
  return `${x.cat.get(i.category)?.name || 'Платёж'}${i.prepay ? ' (досрочно)' : ''} с «${x.acc.get(i.account)?.name || i.account}»`;
}

function renderPlans() {
  const ds = Object.keys(S.plans || {}).sort().reverse();
  return `<button class="btn link back" data-act="nav" data-view="env">← Деньги</button>
  <div class="toolbar"><button class="btn" data-act="plan-new">+ Новый план</button></div>
  ${ds.length ? ds.map((d) => {
    const p = S.plans[d].data, items = p.items || [];
    const done = items.filter((i) => i.done).length;
    return `<button class="card plan-card" data-act="plan" data-date="${d}"><div class="h3row"><h3>${esc(p.title || 'План')} · ${C.fmtDate(d)}</h3><span class="muted small">${done}/${items.length}</span></div>
      <span class="muted small">${p.income ? `доход ${fmt(p.income)} · ` : ''}распределено ${fmt(items.reduce((s, i) => s + i.amount, 0))}</span></button>`;
  }).join('') : empty('Планов пока нет. План появится, когда его составит ассистент на доход, или нажмите «Новый план».')}`;
}

function renderPlan() {
  const pl = S.plans?.[S.planDate];
  if (!pl) return '<p class="muted">План не найден.</p>';
  const p = pl.data, items = p.items || [];
  const total = items.reduce((s, i) => s + i.amount, 0);
  const done = items.filter((i) => i.done).reduce((s, i) => s + i.amount, 0);
  return `<button class="btn link back" data-act="nav" data-view="plans">← Планы</button>
  <section class="hero"><div class="label">${esc(p.title || 'План')} · ${C.fmtDate(S.planDate)} ${H('Галка записывает операцию, снятая галка удаляет её.')}</div>
    <div class="big">${fmt(done)} <span class="muted">из ${fmt(total)}</span></div>
    <div class="sub">${p.income ? `Доход ${fmt(p.income)} · ` : ''}${p.income ? `остаётся нераспределённым ${fmt(p.income - total)}` : ''}</div></section>
  ${p.note ? `<section class="card info">${esc(p.note)}</section>` : ''}
  <section class="card">
    ${items.map((i) => `<div class="pli ${i.done ? 'done' : ''}">
      <button class="chk" data-act="plan-toggle" data-id="${esc(i.id)}" aria-label="${i.done ? 'Снять отметку' : 'Сделано'}">${i.done ? I('check') : ''}</button>
      <span class="pli-t"><b>${esc(planItemText(i))}</b>${i.note ? `<span class="muted small">${esc(i.note)}</span>` : ''}</span>
      <b>${fmt(i.amount)}</b>
      <button class="icon-btn sm" data-act="plan-del" data-id="${esc(i.id)}" aria-label="Убрать">${I('x')}</button>
    </div>`).join('') || '<p class="muted small">Пунктов нет.</p>'}
    <div class="toolbar"><button class="btn" data-act="plan-add">+ Пункт</button></div>
  </section>
  <div class="toolbar"><button class="btn danger" data-act="plan-remove">Удалить план</button>${items.some((i) => i.done && i.tx) ? H('Записанные по плану операции останутся в учёте — их можно удалить отдельно в «Операциях».') : ''}</div>
  `;
}

async function savePlan(date, fn, msg) {
  const r = await S.repo.mutateJSON(`plans/${date}.json`, fn, `app: план ${date} — ${msg}`, { date, title: 'План распределения', items: [] });
  S.plans[date] = { sha: r.sha, data: r.data };
}

function planItemSheet() {
  openSheet(`<form data-form="plan-item" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>Пункт плана</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <label>Что<select name="kind" data-plan-kind><option value="transfer">Перевод между счетами</option><option value="alloc">Распределить в конверт</option><option value="expense">Платёж</option></select></label>
    <div id="pi-fields">${planFields('transfer')}</div>
    <label>Сумма<input name="amount" inputmode="decimal" required></label>
    <label>Комментарий<input name="note" maxlength="200"></label>
    <button class="btn primary" type="submit">Добавить</button>
  </form>`);
}

function planFields(kind) {
  if (kind === 'transfer') return `<div class="row2"><label>Откуда<select name="account">${accOptions(defAcc())}</select></label><label>Куда<select name="to">${accOptions(actAcc().find((a) => a.id !== defAcc())?.id)}</select></label></div>`;
  if (kind === 'alloc') return `<div class="row2"><label>Из конверта<select name="envelope">${envOptions(C.defaultEnvelope(S.config, defAcc()))}</select></label><label>В конверт<select name="to_envelope">${envOptions()}</select></label></div>`;
  return `<div class="row2"><label>Категория<select name="category">${S.config.categories.filter((c) => c.kind === 'out' && !c.archived).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label><label>Со счёта<select name="account">${accOptions(payAcc())}</select></label></div>`;
}

function planItemToTx(i, date) {
  const base = { id: C.newId(), date: C.today(), type: i.kind === 'expense' ? 'expense' : i.kind, amount: i.amount, note: i.note || 'по плану', src: 'app', ts: new Date().toISOString() };
  for (const k of ['account', 'to', 'envelope', 'to_envelope', 'category', 'loan', 'prepay', 'budget']) if (i[k] !== undefined) base[k] = i[k];
  return base;
}

function planAction(act, b) {
  if (act === 'plan') {
    S.planDate = b.dataset.date;
    return go('plan');
  }
  if (act === 'plan-new') {
    return openSheet(`<form data-form="plan-new" class="cfgform"><div class="sheet-h"><b>Новый план</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
      <label>Дата дохода<input type="date" name="date" value="${C.today()}" required></label>
      <label>Сумма дохода<input name="income" inputmode="decimal"></label>
      <label>Название<input name="title" value="План распределения"></label>
      <button class="btn primary" type="submit">Создать</button></form>`);
  }
  if (act === 'plan-add') return planItemSheet();
  const d = S.planDate;
  if (act === 'plan-remove') {
    if (!confirmDel(b)) return;
    return busy(async () => {
      await S.repo.deleteFile(`plans/${d}.json`, `app: план ${d} удалён`);
      delete S.plans[d];
      saveCacheSoon();
      toast('План удалён');
      go('plans');
    });
  }
  const item = S.plans[d]?.data.items.find((x) => x.id === b.dataset.id);
  if (act === 'plan-del') {
    if (!confirmDel(b)) return;
    return busy(async () => {
      if (item?.done && item.tx) {
        const t = findTx(item.tx);
        if (t) await removeTx(t);
      }
      await savePlan(d, (p) => ({ ...p, items: p.items.filter((x) => x.id !== b.dataset.id) }), 'убран пункт');
      rerender();
    });
  }
  if (act === 'plan-toggle' && item) {
    return busy(async () => {
      if (!item.done) {
        const t = planItemToTx(item, d);
        await saveTx(t);
        await savePlan(d, (p) => {
          const it = p.items.find((x) => x.id === item.id);
          it.done = true;
          it.tx = t.id;
          return p;
        }, `сделано: ${planItemText(item)}`);
        toast('Операция записана');
      } else {
        const t = item.tx && findTx(item.tx);
        if (t) await removeTx(t);
        await savePlan(d, (p) => {
          const it = p.items.find((x) => x.id === item.id);
          it.done = false;
          delete it.tx;
          return p;
        }, `отменено: ${planItemText(item)}`);
        toast('Отметка снята, операция удалена');
      }
      rerender();
    });
  }
}

// ---------- регулярные платежи ----------

function renderCfgRec() {
  const x = ix();
  const list = S.config.recurring || [];
  const sugg = C.detectRecurring(S.config, allTx());
  return `<button class="btn link back" data-act="nav" data-view="loans">← Обязательства</button><section class="card"><div class="h3row"><h3>Регулярные платежи ${H('Показываются в «Ближайших платежах» на обзоре. Кредиты добавляются автоматически.')}</h3><button class="btn link" data-act="rec-new">+ Добавить</button></div>
    ${list.map((r) => `<div class="cfg-row ${r.archived ? 'arch' : ''}"><button class="cfg-main" data-act="rec-edit" data-id="${esc(r.id)}"><span>${esc(r.name)}</span><span class="muted small">${fmt(r.amount)} · ${r.day}-го · ${esc(x.cat.get(r.category)?.name || '')}</span></button></div>`).join('') || '<p class="muted small">Пока пусто.</p>'}
  </section>
  ${sugg.length ? `<section class="card"><h3>Похоже на регулярные ${H('Одинаковая сумма примерно в одно число разных месяцев.')}</h3>
    ${sugg.map((g, i) => `<div class="cfg-row"><span class="cfg-main"><span>${esc(g.name)}</span><span class="muted small">${fmt(g.amount)} · ~${g.day}-го · ${g.months} мес. подряд</span></span><button class="btn small" data-act="rec-add-sugg" data-i="${i}">Добавить</button></div>`).join('')}
  </section>` : ''}`;
}

function recSheet(r) {
  const it = r || { day: 1 };
  openSheet(`<form data-form="rec" data-id="${esc(it.id || '')}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>Регулярный платёж</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <label>Название<input name="name" value="${esc(it.name || '')}" required></label>
    <div class="row2"><label>Сумма<input name="amount" inputmode="decimal" value="${it.amount ?? ''}" required></label><label>Число месяца<input name="day" inputmode="numeric" value="${it.day ?? ''}" required></label></div>
    <div class="row2"><label>Категория<select name="category">${S.config.categories.filter((c) => c.kind === 'out' && (!c.archived || c.id === it.category)).map((c) => `<option value="${c.id}" ${c.id === it.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>Со счёта<select name="account">${accOptions(it.account || payAcc())}</select></label></div>
    <label>Узнавать по комментарию (необязательно)<input name="match" value="${esc(it.match || '')}"></label>
    <div class="row2"><label>Банк<input name="bank" value="${esc(it.bank || '')}" maxlength="40" placeholder="Сбер, ВТБ, Тинькофф…"></label>
    <label><span class="lt">Ссылка на оплату ${H('Куда ведёт кнопка «Оплатить» в напоминании: https://… — сайт, intent://#Intent;package=…;end — приложение на Android. Пусто — сайт банка, если банк указан.')}</span><input name="pay_url" type="url" value="${esc(it.pay_url || '')}" placeholder="https://… или intent://…"></label></div>
    <div class="sheet-actions">${it.id ? `<button type="button" class="btn danger" data-act="rec-del" data-id="${esc(it.id)}">Удалить</button>` : ''}<button class="btn primary grow" type="submit">Сохранить</button></div>
  </form>`);
}

function recAction(act, b) {
  if (act === 'rec-new') return recSheet(null);
  if (act === 'rec-edit') return recSheet((S.config.recurring || []).find((r) => r.id === b.dataset.id));
  if (act === 'rec-add-sugg') {
    const g = C.detectRecurring(S.config, allTx())[+b.dataset.i];
    return recSheet({ name: g.name, amount: g.amount, day: g.day, category: g.category, match: g.match });
  }
  if (act === 'rec-del') {
    if (!confirmDel(b)) return;
    return busy(async () => {
      await saveConfig((d) => ({ ...d, recurring: (d.recurring || []).filter((r) => r.id !== b.dataset.id) }), 'регулярный платёж удалён');
      closeSheet();
      rerender();
    });
  }
  if (act === 'upc-pay') {
    if (b.dataset.kind === 'loan') return loanAction('loan-pay', b);
    const r = (S.config.recurring || []).find((x) => x.id === b.dataset.id);
    return txSheet(null, { type: 'expense', category: r.category, account: r.account || payAcc(), amount: r.amount, note: r.match || r.name, date: b.dataset.date <= C.today() ? b.dataset.date : C.today() });
  }
}

function submitRec(f) {
  const fd = new FormData(f);
  const id = f.dataset.id;
  const v = { name: fd.get('name').trim(), amount: parseAmount(fd.get('amount')), day: Math.max(1, Math.min(31, parseInt(fd.get('day'), 10) || 1)), category: fd.get('category'), account: fd.get('account'), match: fd.get('match').trim() || undefined, bank: (fd.get('bank') || '').trim() || undefined, pay_url: safeUrl(fd.get('pay_url')) || undefined };
  if (!Number.isFinite(v.amount) || v.amount <= 0) return toast('Введите сумму', 'err');
  busy(async () => {
    await saveConfig((d) => {
      d.recurring = d.recurring || [];
      let it = d.recurring.find((r) => r.id === id);
      if (!it) {
        it = { id: slug(v.name, new Set(d.recurring.map((r) => r.id))) };
        d.recurring.push(it);
      }
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined) delete it[k];
        else it[k] = x;
      }
      return d;
    }, `регулярный платёж: ${v.name}`);
    closeSheet();
    toast('Сохранено');
    rerender();
  });
}

// ================= Удобство ввода =================

const tplList = (type) => (S.config.templates || []).filter((t) => (t.type || 'expense') === type);

function splitHTML(t) {
  const cats = S.config.categories.filter((c) => c.kind === 'out' && !c.archived);
  const rows = t.split.length ? t.split : [{ category: t.category, amount: '' }, { category: '', amount: '' }];
  return `<div class="split"><div class="h3row"><b>Разбивка покупки</b><button type="button" class="btn link" data-act="split-add">+ строка</button></div>
    ${rows.map((r, i) => `<div class="split-row"><select name="split_cat"><option value="">категория</option>${cats.map((c) => `<option value="${c.id}" ${c.id === r.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <input name="split_amt" inputmode="decimal" value="${esc(r.amount ?? '')}" placeholder="сумма"><button type="button" class="icon-btn sm" data-act="split-del" data-i="${i}" aria-label="Убрать">${I('x')}</button></div>`).join('')}
    <div class="split-left" id="splitleft"></div></div>`;
}

function updateSplitLeft() {
  const el = $('#splitleft');
  if (!el) return;
  const total = parseAmount($('.amount').value) || 0;
  const sum = $$('[name=split_amt]').reduce((s, i) => s + (parseAmount(i.value) || 0), 0);
  const left = Math.round((total - sum) * 100) / 100;
  el.textContent = left === 0 ? 'Сходится ✓' : left > 0 ? `Осталось разнести: ${fmt(left)}` : `Лишнее: ${fmt(-left)}`;
  el.classList.toggle('bad', left !== 0);
}

function autoCat(note) {
  if (!sheetState || sheetState.orig || sheetState.manualCat) return;
  const t = sheetState.cur;
  if (t.type !== 'expense' && t.type !== 'income') return;
  const g = C.guessCategory(S.config, allTx(), note, t.type === 'income' ? 'in' : 'out');
  const hint = $('#autohint');
  if (!g) {
    if (hint) hint.textContent = '';
    return;
  }
  const r = $(`.txform input[name=category][value="${CSS.escape(g.category)}"]`);
  if (r && !r.checked) {
    r.checked = true;
    const was = isLoanCat(t.category);
    t.category = g.category;
    if (g.account && $('.txform select[name=account]')) $('.txform select[name=account]').value = g.account;
    if (was !== isLoanCat(g.category)) {
      readSheetSafe();
      drawSheet();
    }
  }
  const msg = `Категория подобрана ${g.how === 'rule' ? 'по правилу' : 'по прошлым операциям'}: ${ix().cat.get(g.category)?.name}`;
  sheetState.hint = msg;
  if ($('#autohint')) $('#autohint').textContent = msg;
}

async function addMany(list, msg) {
  if (S.offline) return queueOps(list.map((t) => ({ op: 'put', tx: t, month: C.monthOf(t.date) })));
  try {
    await addManyNet(list, msg);
  } catch (e) {
    if (!O.isNet(e)) throw e;
    await queueOps(list.map((t) => ({ op: 'put', tx: t, month: C.monthOf(t.date) })));
  }
  saveCacheSoon();
}

async function addManyNet(list, msg) {
  const byM = {};
  for (const t of list) (byM[C.monthOf(t.date)] ||= []).push(t);
  for (const [ym, items] of Object.entries(byM)) {
    const r = await S.repo.mutateJSON(`data/tx/${ym}.json`, (d) => ({ ...d, tx: C.sortTx([...(d.tx || []), ...items]) }), `app: ${msg}`, { month: ym, tx: [] });
    S.months[ym] = { sha: r.sha, tx: r.data.tx };
  }
}

// fn(t) → новая запись или null (удалить)
async function mutateMany(ids, fn, msg) {
  const months = new Set(allTx().filter((t) => ids.has(t.id)).map((t) => C.monthOf(t.date)));
  for (const ym of months) {
    const r = await S.repo.mutateJSON(`data/tx/${ym}.json`, (d) => ({ ...d, tx: (d.tx || []).map((t) => (ids.has(t.id) ? fn(t) : t)).filter(Boolean) }), `app: ${msg}`, { month: ym, tx: [] });
    S.months[ym] = { sha: r.sha, tx: r.data.tx };
  }
}

function selAction(act, b) {
  if (act === 'sel-mode') {
    S.selMode = !S.selMode;
    S.sel = new Set();
    return rerender();
  }
  if (act === 'sel') {
    const id = b.dataset.id;
    if (S.sel.has(id)) S.sel.delete(id);
    else S.sel.add(id);
    return rerender();
  }
  if (act === 'sel-all') {
    const list = C.filterTx(S.config, allTx(), S.filter);
    S.sel = S.sel.size === list.length ? new Set() : new Set(list.map((t) => t.id));
    return rerender();
  }
  if (act === 'bulk-cat') {
    return openSheet(`<form data-form="bulk-cat" class="cfgform"><div class="sheet-h"><b>Категория для ${S.sel.size} опер.</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
      <label><span class="lt">Новая категория ${H('Меняется только у операций подходящего типа: категория расхода — у расходов, дохода — у доходов.')}</span><select name="category">${S.config.categories.filter((c) => !c.archived).map((c) => `<option value="${c.id}">${esc(c.name)} (${c.kind === 'in' ? 'доход' : 'расход'})</option>`).join('')}</select></label>
      <button class="btn primary" type="submit">Применить</button></form>`);
  }
  if (act === 'bulk-tag') {
    return openSheet(`<form data-form="bulk-tag" class="cfgform"><div class="sheet-h"><b>Тег для ${S.sel.size} опер.</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
      <label>Добавить теги<input name="tags" placeholder="#отпуск2027" required></label>
      <label class="check"><input type="checkbox" name="remove"> Наоборот, убрать эти теги</label>
      <button class="btn primary" type="submit">Применить</button></form>`);
  }
  if (act === 'bulk-del') {
    if (!confirmDel(b)) return;
    const gone = allTx().filter((t) => S.sel.has(t.id));
    return busy(async () => {
      await mutateMany(new Set(S.sel), () => null, `удалено ${gone.length} операций`);
      S.sel = new Set();
      rerender();
      toast(`Удалено: ${gone.length}`, '', { label: 'Отменить', run: () => busy(async () => { await addMany(gone, `возврат ${gone.length} операций`); toast('Восстановлено'); rerender(); }) });
    });
  }
}

function submitBulk(kind, fd) {
  const ids = new Set(S.sel);
  if (kind === 'bulk-cat') {
    const cat = S.config.categories.find((c) => c.id === fd.get('category'));
    const type = cat.kind === 'in' ? 'income' : 'expense';
    let n = 0;
    busy(async () => {
      await mutateMany(ids, (t) => {
        if (t.type !== type) return t;
        n++;
        const x = { ...t, category: cat.id };
        if (!isLoanCat(cat.id)) {
          delete x.loan;
          delete x.prepay;
        }
        return x;
      }, `категория «${cat.name}» для ${ids.size} операций`);
      closeSheet();
      toast(`Изменено: ${n}`);
      rerender();
    });
  } else {
    const tags = C.parseTags(fd.get('tags'));
    const remove = !!fd.get('remove');
    busy(async () => {
      await mutateMany(ids, (t) => {
        const cur = new Set(t.tags || []);
        tags.forEach((g) => (remove ? cur.delete(g) : cur.add(g)));
        const x = { ...t, tags: [...cur] };
        if (!x.tags.length) delete x.tags;
        return x;
      }, `теги ${tags.join(', ')} для ${ids.size} операций`);
      closeSheet();
      toast('Готово');
      rerender();
    });
  }
}

function inputAction(act, b) {
  if (act === 'tpl-use') {
    const tp = (S.config.templates || []).find((x) => x.id === b.dataset.id);
    if (!tp) return;
    const t = { id: C.newId(), date: C.today(), type: tp.type || 'expense', amount: tp.amount, account: tp.account || lastAcc(), category: tp.category, note: tp.note, tags: tp.tags, src: 'app', ts: new Date().toISOString() };
    if (!(tp.amount > 0)) {
      Object.assign(sheetState.cur, { ...t, amount: undefined, id: undefined, src: undefined, ts: undefined });
      return drawSheet();
    }
    for (const k of Object.keys(t)) if (t[k] === undefined) delete t[k];
    return busy(async () => {
      await saveTx(t);
      closeSheet();
      rerender();
      toast(`Добавлено: ${tp.name} ${fmt(tp.amount)}`, '', { label: 'Отменить', run: () => busy(async () => { await removeTx(t); toast('Отменено'); rerender(); }) });
    });
  }
  if (act === 'tpl-save') {
    const t = readSheet();
    if (!t.category) return toast('Сначала выберите категорию', 'err');
    const name = t.note || ix().cat.get(t.category)?.name || 'Шаблон';
    const tp = { name, type: t.type, amount: t.amount > 0 ? t.amount : undefined, category: t.category, account: t.account, note: t.note, tags: t.tags };
    return busy(async () => {
      await saveConfig((d) => {
        d.templates = d.templates || [];
        tp.id = slug(name, new Set(d.templates.map((x) => x.id)));
        for (const k of Object.keys(tp)) if (tp[k] === undefined) delete tp[k];
        d.templates.push(tp);
        return d;
      }, `шаблон: ${name}`);
      toast(`Шаблон «${name}» сохранён`);
      drawSheet();
    });
  }
  if (act === 'split-on') {
    readSheetSafe();
    sheetState.cur.split = [];
    drawSheet();
    return updateSplitLeft();
  }
  if (act === 'split-add' || act === 'split-del') {
    readSheetSafe();
    const sp = sheetState.cur.split;
    if (act === 'split-add') sp.push({ category: '', amount: '' });
    else sp.splice(+b.dataset.i, 1);
    if (!sp.length) delete sheetState.cur.split;
    drawSheet();
    return updateSplitLeft();
  }
  if (act === 'paste-tx') return pasteSheet();
  if (act === 'backup') {
    const data = { exported: new Date().toISOString(), config: S.config, months: Object.fromEntries(Object.entries(S.months).map(([k, v]) => [k, v.tx])), plans: Object.fromEntries(Object.entries(S.plans || {}).map(([k, v]) => [k, v.data])) };
    return download(`finance_backup_${C.today()}.json`, JSON.stringify(data, null, 2), 'application/json');
  }
  if (act === 'xlsx') return exportXlsx();
  if (act === 'lst-new') return lstSheet(b.dataset.list, null);
  if (act === 'lst-edit') return lstSheet(b.dataset.list, b.dataset.id);
  if (act === 'lst-del') {
    if (!confirmDel(b)) return;
    const list = b.dataset.list;
    return busy(async () => {
      await saveConfig((d) => ({ ...d, [list]: (d[list] || []).filter((x) => x.id !== b.dataset.id) }), `${list}: удалено ${b.dataset.id}`);
      closeSheet();
      rerender();
    });
  }
}

function exportXlsx() {
  const [from, to] = rangeOf(S.range);
  const x = ix();
  const tx = C.sortTx(allTx().filter((t) => C.inRange(t, from, to)));
  const typeName = { expense: 'Расход', income: 'Доход', transfer: 'Перевод', alloc: 'Распределение', adjust: 'Корректировка' };
  const ops = [['Дата', 'Тип', 'Сумма', 'Категория', 'Счёт', 'Куда', 'Конверт', 'Комментарий', 'Теги'],
    ...tx.map((t) => [t.date, typeName[t.type], t.type === 'expense' ? -t.amount : t.type === 'adjust' ? t.delta : t.amount, x.cat.get(t.category)?.name || '', x.acc.get(t.account)?.name || '', x.acc.get(t.to)?.name || x.env.get(t.to_envelope)?.name || '', x.env.get(t.type === 'expense' ? C.envelopeForExpense(S.config, t) : t.envelope)?.name || '', t.note || '', (t.tags || []).map((g) => '#' + g).join(' ')])];
  const bt = C.recognizeProjects(S.config, C.toBase(S.config, allTx(), S.rates));
  const tot = C.totals(bt, from, to);
  const cats = [['Категория', 'Сумма', 'Доля, %', 'Прошлый период'], ...C.categoryCompare(S.config, bt, from, to).map((c) => [c.name, c.value, tot.expense ? Math.round((c.value / tot.expense) * 1000) / 10 : 0, c.prev])];
  const months = C.monthsInRange(from, to);
  const inc = C.byMonth(bt, months, (t) => t.type === 'income'), exp = C.byMonth(bt, months);
  const bym = [['Месяц', 'Доходы', 'Расходы', 'Итог'], ...months.map((m, i) => [m, inc[i].value, exp[i].value, Math.round((inc[i].value - exp[i].value) * 100) / 100])];
  const R = C.compute(S.config, allTx());
  const env = [['Счёт', 'Конверт', 'Остаток'], ...S.config.accounts.flatMap((a) => [[a.name, '', R.money[a.id] || 0], ...[...x.env.values()].filter((e) => e.account === a.id && (R.budget[e.id] || 0) !== 0).map((e) => ['', e.name, R.budget[e.id]])])];
  const xd = bt.filter((r) => r.type === 'debt' && C.inRange(r, from, to));
  const xg = Math.round(xd.filter((r) => r.dir === 'give').reduce((a, r) => a + r.amount, 0) * 100) / 100;
  const xt = Math.round(xd.filter((r) => r.dir === 'take').reduce((a, r) => a + r.amount, 0) * 100) / 100;
  const summary = [['Показатель', 'Значение'], ['Период', `${from} — ${to}`], ['Пришло', tot.income], ['Потрачено', tot.expense], ['Отдано в долги', xg], ['Взято в долг', xt], ['Итог (с долгами)', Math.round((tot.net - xg + xt) * 100) / 100], ['Всего денег сейчас', R.total]];
  const blob = makeXlsx([
    { name: 'Сводка', rows: summary, widths: [24, 22] },
    { name: 'Операции', rows: ops, widths: [11, 14, 12, 20, 14, 14, 18, 30, 16] },
    { name: 'Категории', rows: cats, widths: [24, 12, 10, 16] },
    { name: 'По месяцам', rows: bym, widths: [10, 12, 12, 12] },
    { name: 'Остатки', rows: env, widths: [16, 20, 12] },
  ]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `finance_${from}_${to}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------- правила и шаблоны ----------

function renderLst(list) {
  const x = ix();
  const items = S.config[list] || [];
  const isR = list === 'rules';
  return `${back}<section class="card"><div class="h3row"><h3>${isR ? 'Правила' : 'Шаблоны'} ${H(isR ? 'Если комментарий содержит текст правила, категория подставляется автоматически. Правила используют и ассистенты.' : 'Кнопки в окне добавления: тап записывает операцию. Без суммы — только заполняет форму.')}</h3><button class="btn link" data-act="lst-new" data-list="${list}">+ Добавить</button></div>
    ${items.map((r) => `<div class="cfg-row"><button class="cfg-main" data-act="lst-edit" data-list="${list}" data-id="${esc(r.id)}"><span>${esc(isR ? `«${r.match}»` : r.name)}</span><span class="muted small">${esc(x.cat.get(r.category)?.name || '')}${r.amount ? ' · ' + fmt(r.amount) : ''}${r.account ? ' · ' + esc(x.acc.get(r.account)?.name || '') : ''}</span></button></div>`).join('') || '<p class="muted small">Пока пусто.</p>'}
  </section>`;
}

function lstSheet(list, id) {
  const isR = list === 'rules';
  const it = (S.config[list] || []).find((x) => x.id === id) || { type: 'expense' };
  const cats = S.config.categories.filter((c) => !c.archived || c.id === it.category);
  openSheet(`<form data-form="lst" data-list="${list}" data-id="${esc(id || '')}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>${isR ? 'Правило' : 'Шаблон'}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${isR ? `<label>Если комментарий содержит<input name="match" value="${esc(it.match || '')}" required placeholder="пятёрочка"></label>`
      : `<label>Название кнопки<input name="name" value="${esc(it.name || '')}" required placeholder="Метро"></label>
         <div class="row2"><label>Сумма<input name="amount" inputmode="decimal" value="${it.amount ?? ''}" placeholder="необязательно"></label>
         <label>Тип<select name="type"><option value="expense" ${it.type !== 'income' ? 'selected' : ''}>расход</option><option value="income" ${it.type === 'income' ? 'selected' : ''}>доход</option></select></label></div>
         <label>Комментарий<input name="note" value="${esc(it.note || '')}"></label>`}
    <label>Категория<select name="category">${cats.map((c) => `<option value="${c.id}" ${c.id === it.category ? 'selected' : ''}>${esc(c.name)} (${c.kind === 'in' ? 'доход' : 'расход'})</option>`).join('')}</select></label>
    <label>Счёт${isR ? ' (необязательно)' : ''}<select name="account">${isR ? '<option value="">не менять</option>' : ''}${accOptions(it.account || (isR ? '' : defAcc()))}</select></label>
    <div class="sheet-actions">${id ? `<button type="button" class="btn danger" data-act="lst-del" data-list="${list}" data-id="${esc(id)}">Удалить</button>` : ''}<button class="btn primary grow" type="submit">Сохранить</button></div>
  </form>`);
}

function submitLst(f) {
  const fd = new FormData(f);
  const list = f.dataset.list, id = f.dataset.id;
  const isR = list === 'rules';
  const v = isR
    ? { match: fd.get('match').trim(), category: fd.get('category'), account: fd.get('account') || undefined }
    : { name: fd.get('name').trim(), amount: num(fd.get('amount')), type: fd.get('type'), note: fd.get('note').trim() || undefined, category: fd.get('category'), account: fd.get('account') || undefined };
  const cat = S.config.categories.find((c) => c.id === v.category);
  if (!isR && cat && (cat.kind === 'in') !== (v.type === 'income')) return toast('Категория не подходит к типу', 'err');
  busy(async () => {
    await saveConfig((d) => {
      d[list] = d[list] || [];
      let it = d[list].find((x) => x.id === id);
      if (!it) {
        it = { id: slug(isR ? v.match : v.name, new Set(d[list].map((x) => x.id))) };
        d[list].push(it);
      }
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined || x === '') delete it[k];
        else it[k] = x;
      }
      return d;
    }, `${isR ? 'правило' : 'шаблон'}: ${isR ? v.match : v.name}`);
    closeSheet();
    toast('Сохранено');
    rerender();
  });
}

// ================= Первый запуск: пустой приватный репозиторий =================

const KIT = ['RULES.md', 'START.md', 'README.md', 'AGENTS.md', 'INPUT.md', 'tools/fin.mjs', 'tools/core.mjs'];

function showInit(err = '') {
  $('#title').textContent = 'Первый запуск';
  $('#nav').hidden = true;
  $('#fab').hidden = true;
  $('#main').innerHTML = `
  <form class="card auth init" data-form="init">
    <p>В репозитории <b>${esc(S.repo.owner)}/${esc(S.repo.repo)}</b> (ветка ${esc(S.repo.branch)}) ещё нет данных. Создам стартовую структуру — потом всё можно поменять в настройках.</p>
    <label class="opt"><input type="radio" name="tpl" value="simple" checked><span><b>Простой</b><br><small class="muted">Карта, наличные, накопления. Конверты на карте: еда, транспорт, быт, развлечения, обязательные, прочее; подушка и цели — на накопительном.</small></span></label>
    <label class="opt"><input type="radio" name="tpl" value="envelopes"><span><b>Конверты по счетам</b><br><small class="muted">Отдельный счёт под еду, платежи, подушку и цели — деньги физически разложены по накопительным счетам.</small></span></label>
    <label>Дата старта учёта<input type="date" name="date" value="${C.today()}" required></label>
    <label class="check"><input type="checkbox" name="kit"> Инструкции для ИИ-ассистентов ${H('Нужны, только если учёт будет вести ИИ: файлы описывают формат данных и что можно менять. Добавляется скрипт проверки.')}</label>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <button class="btn primary" type="submit">Создать</button>
  </form>`;
}

async function initRepo(fd) {
  const tpl = await (await fetch(`./templates/${fd.get('tpl') === 'envelopes' ? 'envelopes' : 'simple'}.json`, { cache: 'no-store' })).json();
  tpl.opening = { date: fd.get('date'), balances: {} };
  if (fd.get('kit')) {
    for (const f of KIT) {
      if (await S.repo.exists(f)) continue;
      const text = await (await fetch(`./kit/${f}`, { cache: 'no-store' })).text();
      await S.repo.putText(f, text, `init: ${f}`);
    }
  }
  await S.repo.putJSON('data/config.json', tpl, undefined, 'init: стартовая структура');
}

// ---------- сохранённые отчёты ----------
function repSaveSheet() {
  const saved = S.config.saved_reports || [];
  openSheet(`<form data-form="rep-save" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>Сохранить вид отчёта ${H('Запоминаются вкладка, период, фильтры по конверту и счёту, досрочки и разрез сводной. Хранится в настройках — виден на всех устройствах.')}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <label>Название<input name="name" maxlength="40" required placeholder="Еда за полгода" autofocus></label>
    <div class="sheet-actions"><button class="btn primary grow" type="submit">Сохранить</button></div>
    ${saved.length ? `<h3>Сохранённые</h3>${saved.map((r) => `<div class="cfg-link"><span>${esc(r.name)}</span><button type="button" class="btn danger small" data-act="rep-del" data-id="${esc(r.id)}">Удалить</button></div>`).join('')}` : ''}
  </form>`);
}

function repLoad(id) {
  const r = (S.config.saved_reports || []).find((x) => x.id === id);
  if (!r) return;
  S.repTab = r.tab || 'charts';
  S.range = r.range || 'period';
  if (r.range === 'custom') S.custom = { from: r.from, to: r.to };
  S.repEnv = r.env || '';
  S.repAcc = r.acc || '';
  S.withPrepay = !!r.prepay;
  if (r.pv_by) S.pvBy = r.pv_by;
  if (r.pv_kind) S.pvKind = r.pv_kind;
  go('rep');
}

// ================= Таблицы =================
function renderTables() {
  const [from, to] = rangeOf(S.range);
  const tx = anTx();
  const raw = allTx();
  const osv = C.turnover(S.config, raw, from, to);
  const by = S.pvBy || 'category', kind = S.pvKind || 'expense';
  const pv = C.pivot(S.config, tx, from, to, by, kind);
  const pf = C.planFact(S.config, tx);
  const mLbl = (m) => `${M_SHORT[+m.slice(5) - 1]}${pv.months.length > 12 || m.slice(0, 4) !== C.today().slice(0, 4) ? ' ' + m.slice(2, 4) : ''}`;
  const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
  return `${rangeBar(from, to)}
  <p class="muted small rng">${fmtS(from)} ${from.slice(0, 4)} — ${fmtS(to)} ${to.slice(0, 4)}</p>
  <section class="card"><h3>Оборотка по счетам ${H('Остаток на начало периода, сколько пришло и ушло (включая переводы между счетами), остаток на конец. В валюте счёта.')}</h3>
    <div class="tbl-wrap"><table class="tbl num"><thead><tr><th>Счёт</th><th>Начало</th><th>Приход</th><th>Расход</th><th>Конец</th></tr></thead><tbody>
    ${osv.map((r) => `<tr><td>${esc(r.name)}</td><td>${fmtA(r.open, r.id)}</td><td class="pos">${r.in ? fmtA(r.in, r.id) : '—'}</td><td class="neg">${r.out ? fmtA(r.out, r.id) : '—'}</td><td><b>${fmtA(r.close, r.id)}</b></td></tr>`).join('')}
    </tbody>${C.isMulti(S.config) ? '' : `<tfoot><tr><td>Итого</td><td>${fmt(osv.reduce((s, r) => s + r.open, 0))}</td><td>${fmt(osv.reduce((s, r) => s + r.in, 0))}</td><td>${fmt(osv.reduce((s, r) => s + r.out, 0))}</td><td><b>${fmt(osv.reduce((s, r) => s + r.close, 0))}</b></td></tr></tfoot>`}</table></div>
  </section>
  <section class="card"><h3>Сводная ${H('Суммы по месяцам. Строки — что выбрано ниже. Тап по строке категории — подробности.')}</h3>
    <div class="chips">${[['category', 'Категории'], ['envelope', 'Конверты'], ['account', 'Счета'], ['tag', 'Теги']].map(([k, n]) => `<button class="chip ${by === k ? 'on' : ''}" data-act="pv-by" data-k="${k}">${n}</button>`).join('')}
      <span class="chip-sep"></span>${[['expense', 'Расходы'], ['income', 'Доходы']].map(([k, n]) => `<button class="chip ${kind === k ? 'on' : ''}" data-act="pv-kind" data-k="${k}">${n}</button>`).join('')}</div>
    ${pv.rows.length ? `<div class="tbl-wrap"><table class="tbl num pivot"><thead><tr><th></th>${pv.months.map((m) => `<th>${mLbl(m)}</th>`).join('')}${pv.months.length > 1 ? '<th>Итого</th>' : ''}</tr></thead><tbody>
    ${pv.rows.map((r) => `<tr ${by === 'category' ? `data-act="cat" data-id="${esc(r.id)}" class="tap"` : ''}><td>${esc(r.name)}</td>${r.cells.map((v) => `<td>${v ? fmt(v) : '<span class="muted">—</span>'}</td>`).join('')}${pv.months.length > 1 ? `<td><b>${fmt(r.total)}</b></td>` : ''}</tr>`).join('')}
    </tbody><tfoot><tr><td>Итого</td>${pv.colTotals.map((v) => `<td>${fmt(v)}</td>`).join('')}${pv.months.length > 1 ? `<td><b>${fmt(pv.total)}</b></td>` : ''}</tr></tfoot></table></div>` : '<p class="muted small">Нет данных за период.</p>'}
  </section>
  <section class="card"><h3>План-факт: конверты ${H(`Лимит конверта на текущий период (${C.fmtDate(pf.periodStart)} — ${C.fmtDate(pf.periodEnd)}) и сколько уже потрачено.`)}</h3>
    ${pf.env.length ? `<div class="tbl-wrap"><table class="tbl num"><thead><tr><th>Конверт</th><th>План</th><th>Факт</th><th>Осталось</th><th>%</th></tr></thead><tbody>
    ${pf.env.map((r) => `<tr><td>${esc(r.name)}</td><td>${fmt(r.plan)}</td><td>${fmt(r.fact)}</td><td class="${r.left < 0 ? 'neg' : ''}">${fmt(r.left)}</td><td class="${r.pct > 1 ? 'neg' : r.pct > 0.85 ? 'warn-t' : ''}">${pct(r.pct)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted small">У конвертов нет лимитов. Лимит задаётся в настройках конверта.</p>'}
  </section>
  <section class="card"><h3>План-факт: категории ${H('«Обычно» — среднее за полные прошлые месяцы (до 3). «Прогноз» — сколько выйдет к концу месяца при текущем темпе.')}</h3>
    ${pf.cats.length ? `<div class="tbl-wrap"><table class="tbl num"><thead><tr><th>Категория</th><th>Обычно</th><th>Сейчас</th><th>Прогноз</th><th>%</th></tr></thead><tbody>
    ${pf.cats.map((r) => `<tr data-act="cat" data-id="${esc(r.id)}" class="tap"><td>${esc(r.name)}</td><td>${fmt(r.plan)}</td><td>${fmt(r.fact)}</td><td class="${r.plan && r.projected > r.plan * 1.15 ? 'neg' : ''}">${fmt(r.projected)}</td><td>${pct(r.pct)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted small">Появится после первого полного месяца учёта.</p>'}
  </section>`;
}

// ================= Календарь =================
const WD_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
function renderCalendar() {
  const ym = S.calMonth || C.today().slice(0, 7);
  const from = `${ym}-01`;
  const dim = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const to = `${ym}-${String(dim).padStart(2, '0')}`;
  const plans = Object.values(S.plans || {}).map((p) => p.data);
  const ev = new Map(C.calendarEvents(S.config, C.toBase(S.config, allTx(), S.rates), from, to, C.today(), plans).map((d) => [d.date, d]));
  const lead = (new Date(from + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const td = C.today();
  const cells = [...Array(lead).fill('<span class="cday empty"></span>')];
  let planned = 0, plannedIn = 0;
  for (let i = 1; i <= dim; i++) {
    const d = `${ym}-${String(i).padStart(2, '0')}`;
    const e = ev.get(d);
    const kinds = [...new Set((e?.events || []).map((x) => x.kind))];
    for (const x of e?.events || []) {
      if (x.kind === 'income') plannedIn += x.amount || 0;
      else if (x.amount && x.kind !== 'plan') planned += x.amount;
    }
    cells.push(`<button class="cday ${d === td ? 'today' : ''} ${d < td ? 'past' : ''}" data-act="cal-day" data-d="${d}">
      <span class="cd-n">${i}</span>
      ${e?.spent ? `<span class="cd-s">${shortMoney(e.spent)}</span>` : ''}
      ${e?.income ? `<span class="cd-i">+${shortMoney(e.income)}</span>` : ''}
      ${kinds.length ? `<span class="cd-dots">${kinds.map((k) => `<i class="k-${k}"></i>`).join('')}</span>` : ''}
    </button>`);
  }
  const prevM = C.addDays(from, -1).slice(0, 7), nextM = C.addDays(to, 1).slice(0, 7);
  return `<section class="card calm">
    <div class="cal-h"><button class="icon-btn" data-act="cal-m" data-k="${prevM}" aria-label="Предыдущий месяц">‹</button><b>${M_NOM[+ym.slice(5) - 1]} ${ym.slice(0, 4)}</b><button class="icon-btn" data-act="cal-m" data-k="${nextM}" aria-label="Следующий месяц">›</button></div>
    <div class="cgrid">${WD_SHORT.map((w) => `<span class="cwd">${w}</span>`).join('')}${cells.join('')}</div>
    <div class="cal-legend muted small"><span><i class="k-pay"></i>платёж</span><span><i class="k-loan"></i>кредит</span><span><i class="k-income"></i>доход</span><span><i class="k-interest"></i>проценты</span><span><i class="k-plan"></i>план</span></div>
  </section>
  ${planned || plannedIn ? `<div class="tiles two"><div class="tile"><span>Впереди платежей</span><b class="neg">${fmt(planned)}</b></div><div class="tile"><span>Ожидается дохода</span><b class="pos">${fmt(plannedIn)}</b><small class="muted">по прошлым месяцам</small></div></div>` : ''}`;
}
const M_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const shortMoney = (v) => (v >= 10000 ? `${Math.round(v / 1000)}к` : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.', ',')}к` : `${Math.round(v)}`);

function calDaySheet(d) {
  const plans = Object.values(S.plans || {}).map((p) => p.data);
  const e = C.calendarEvents(S.config, C.toBase(S.config, allTx(), S.rates), d, d, C.today(), plans)[0];
  const tx = C.sortTx(allTx().filter((t) => t.date === d)).reverse();
  const KN = { pay: 'Платёж', loan: 'Кредит', income: 'Ожидается', interest: 'Проценты', plan: 'План' };
  openSheet(`<div class="cfgform">
    <div class="sheet-h"><b>${C.fmtDate(d, { weekday: true })}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${e?.events?.length ? `<ul class="changes">${e.events.map((x) => `<li><span class="muted">${KN[x.kind]}</span> · ${esc(x.name)}${x.amount ? ` · <b>${fmt(x.amount)}</b>` : ''}</li>`).join('')}</ul>` : ''}
    ${tx.length ? `<div class="list">${tx.map((t) => txRow(t)).join('')}</div>` : '<p class="muted small">Операций нет.</p>'}
    <div class="sheet-actions"><button class="btn primary grow" data-act="cal-add" data-d="${d}">Добавить операцию на этот день</button></div>
  </div>`);
}

// ================= Что если =================
function renderWhatIf() {
  const w = S.wi || (S.wi = { inc: '', exp: '', otDate: C.addDays(C.today(), 30), otAmt: '', loan: (S.config.loans || []).find((l) => !l.archived)?.id || '', loanExtra: '', goalAmt: '', goalDate: C.addDays(C.today(), 365), months: 12 });
  const loans = (S.config.loans || []).filter((l) => !l.archived);
  return `<section class="card"><h3>Сценарий ${H('Прогноз денег на всех счетах по средним доходам и расходам. Меняйте цифры — график пересчитывается сразу. Ничего не записывается.')}</h3>
    <form id="wiform" class="calc" autocomplete="off">
      <div class="row2">
        <label>Доход в месяц, ± ₽<input name="inc" inputmode="decimal" value="${esc(w.inc)}" placeholder="+10000"></label>
        <label>Расходы в месяц, ± ₽<input name="exp" inputmode="decimal" value="${esc(w.exp)}" placeholder="−3000"></label>
      </div>
      <div class="row2">
        <label>Разово, ± ₽<input name="otAmt" inputmode="decimal" value="${esc(w.otAmt)}" placeholder="−40000"></label>
        <label>Когда<input type="date" name="otDate" value="${esc(w.otDate)}"></label>
      </div>
      ${loans.length ? `<div class="row2">
        <label>Кредит<select name="loan">${loans.map((l) => `<option value="${l.id}" ${w.loan === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
        <label>Доплата в месяц, ₽<input name="loanExtra" inputmode="decimal" value="${esc(w.loanExtra)}" placeholder="5000"></label>
      </div>` : ''}
      <div class="row2">
        <label>Цель, ₽<input name="goalAmt" inputmode="decimal" value="${esc(w.goalAmt)}" placeholder="150000"></label>
        <label>К дате<input type="date" name="goalDate" value="${esc(w.goalDate)}"></label>
      </div>
      <label>Горизонт<select name="months">${[6, 12, 24, 36].map((n) => `<option value="${n}" ${+w.months === n ? 'selected' : ''}>${n} мес.</option>`).join('')}</select></label>
    </form>
  </section>
  <section class="card"><h3>Деньги на счетах</h3>${legendHTML([['s1', 'как сейчас'], ['s2', 'сценарий']])}<div class="colbox" id="wi-line"></div></section>
  <div id="wi-res"></div>`;
}

function readWhatIf() {
  const f = $('#wiform');
  if (!f) return null;
  const fd = new FormData(f);
  const w = S.wi;
  for (const k of ['inc', 'exp', 'otDate', 'otAmt', 'loan', 'loanExtra', 'goalAmt', 'goalDate', 'months']) if (fd.has(k)) w[k] = fd.get(k);
  const n = (v) => {
    const x = parseAmount(String(v || '').replace('−', '-'));
    return Number.isFinite(x) ? x : 0;
  };
  return { incomeDelta: n(w.inc), expenseDelta: n(w.exp), oneTime: n(w.otAmt) ? [{ date: w.otDate, amount: n(w.otAmt) }] : [], loanId: w.loan, loanExtra: Math.max(0, n(w.loanExtra)), goal: n(w.goalAmt) > 0 ? { amount: n(w.goalAmt), date: w.goalDate } : null, months: +w.months || 12 };
}

function mountWhatIf() {
  const draw = () => {
    const o = readWhatIf();
    if (!o) return;
    const r = C.whatIf(S.config, C.recognizeProjects(S.config, C.toBase(S.config, allTx(), S.rates)), o, o.months);
    if (r.insufficient) {
      $('#wi-line').innerHTML = `<p class="muted small">Сценарии появятся через ${r.daysLeft} ${plural(r.daysLeft, 'день', 'дня', 'дней')} учёта — прогнозу нужны хотя бы две недели данных.</p>`;
      $('#wi-res').innerHTML = '';
      return;
    }
    const pt = (rows) => rows.map((x) => ({ x: `${x.month}-15`, y: x.balance }));
    const series = [{ name: 'как сейчас', cls: 's1', points: pt(r.base), dashed: true }, { name: 'сценарий', cls: 's2', points: pt(r.scen) }];
    const box = $('#wi-line');
    box.innerHTML = quiet(lineSVG(series, box.clientWidth || 320));
    attachLineTooltip(box, series, fmt, (d) => monthYear(d));
    const last = (rows) => rows[rows.length - 1].balance;
    const diff = last(r.scen) - last(r.base);
    $('#wi-res').innerHTML = `<div class="tiles">
      <div class="tile"><span>Через ${o.months} мес.</span><b>${fmt(last(r.scen))}</b><small class="${diff >= 0 ? 'pos' : 'neg'}">${C.fmtMoney(diff, { sign: true })} к «как сейчас»</small></div>
      <div class="tile"><span>Самая низкая точка</span><b class="${r.lowest.balance < 0 ? 'neg' : ''}">${fmt(r.lowest.balance)}</b><small class="muted">${monthYear(r.lowest.month + '-01')}</small></div>
      ${r.cushion != null ? `<div class="tile"><span>Хватит на</span><b>${r.cushion.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} мес.</b><small class="muted">расходов в конце</small></div>` : ''}
      ${r.loan && o.loanExtra ? `<div class="tile"><span>Кредит закроется</span><b>${monthYear(r.loan.payoff)}</b><small class="pos">на ${r.loan.monthsSaved} мес. раньше, −${fmt(r.loan.saved)} процентов</small></div>` : ''}
      ${r.goal ? `<div class="tile"><span>На цель в месяц</span><b>${fmt(r.goal.perMonth)}</b><small class="${r.goal.minBalance < 0 ? 'neg' : 'muted'}">${r.goal.minBalance < 0 ? 'денег не хватит' : 'денег хватает'}</small></div>` : ''}
    </div>
    <p class="muted small center">Основа прогноза: ${esc(r.basis)} · доход ${fmt(r.income)}/мес · расходы ${fmt(r.expense)}/мес</p>`;
  };
  draw();
  let tm;
  $('#wiform')?.addEventListener('input', () => {
    clearTimeout(tm);
    tm = setTimeout(draw, 150);
  });
}

// ================= Подсказки-аномалии =================
function dismissed() {
  try {
    return new Set(JSON.parse(localStorage.getItem('pocket.dismiss') || '[]'));
  } catch {
    return new Set();
  }
}
function anomalyCard(limit = 3) {
  const dis = dismissed();
  const list = C.anomalies(S.config, C.recognizeProjects(S.config, C.toBase(S.config, allTx(), S.rates))).filter((a) => !dis.has(a.id));
  if (!list.length) return '';
  const shown = limit ? list.slice(0, limit) : list;
  return `<section class="card notice">${busya('check', 'peek')}<h3>Подсказки ${H('Что выбивается из обычного: рост категории, крупные траты, новые регулярные платежи, изменение цены подписки, возможные дубли. × — скрыть подсказку.')}</h3>
    ${shown.map((a) => `<div class="anom k-${a.kind}"><button class="anom-b" data-act="anom" data-kind="${a.kind}" data-tx="${esc(a.tx || '')}" data-cat="${esc(a.cat || '')}"><b>${esc(a.title)}</b><span class="muted small">${esc(a.text)}</span></button><button class="icon-btn sm" data-act="anom-x" data-id="${esc(a.id)}" aria-label="Скрыть">${I('x')}</button></div>`).join('')}
    ${limit && list.length > limit ? `<button class="btn link" data-act="anom-all">Ещё ${list.length - limit}</button>` : ''}
  </section>`;
}

// ================= QR с чека =================
function qrSheet(err = '') {
  const cam = Q.canScan() && navigator.mediaDevices?.getUserMedia;
  openSheet(`<div class="cfgform qrform">
    <div class="sheet-h"><b>QR с чека ${H('Из QR берутся сумма, дата и время покупки. Состав чека браузеру недоступен — категорию нужно выбрать самому. Возврат по чеку записывается доходом.')}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    ${cam ? '<div class="qr-cam"><video playsinline muted></video><span class="qr-frame" aria-hidden="true"></span></div><p class="muted small center">Наведите камеру на QR-код</p>' : '<p class="muted small">Этот браузер не умеет читать QR с камеры. Можно вставить текст из QR, отсканированного другим приложением.</p>'}
    <div class="toolbar center">${Q.canScan() ? '<label class="btn">Фото чека<input type="file" name="qrfile" accept="image/*" hidden></label>' : ''}</div>
    <details ${cam ? '' : 'open'}><summary class="muted small">Вставить текст из QR</summary>
      <label>Текст<textarea name="qrtext" rows="3" spellcheck="false" placeholder="t=20261207T1830&s=1234.50&fn=…&i=…&fp=…&n=1"></textarea></label>
      <div class="sheet-actions"><button type="button" class="btn primary grow" data-act="qr-text">Применить</button></div>
    </details>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
  </div>`);
  if (cam) {
    const v = $('.qr-cam video');
    Q.startCamera(v, (code) => applyQr(code)).catch((e) => {
      $('.qr-cam')?.remove();
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = e.name === 'NotAllowedError' ? 'Нет доступа к камере — разрешите его в настройках браузера или выберите фото.' : `Камера недоступна: ${e.message}`;
      $('.qrform')?.appendChild(p);
    });
  }
}

function applyQr(text) {
  const r = Q.parseReceipt(text);
  if (!r) return qrSheet('Это не QR кассового чека (нужны поля t= и s=)');
  Q.stop();
  sheetState = S.returnTx || sheetState;
  S.returnTx = null;
  const t = sheetState.cur;
  if (r.refund) {
    t.type = 'income';
    const rc = S.config.categories.find((c) => c.kind === 'in' && !c.archived && (c.id === 'refund' || /возврат/i.test(c.name)));
    t.category = rc?.id;
  } else if (t.type !== 'expense') {
    t.type = 'expense';
    delete t.category;
  }
  t.amount = r.amount;
  t._raw = String(r.amount).replace('.', ',');
  t.date = r.date;
  t.note = t.note || `чек ${r.time}`;
  t.ext = r.ext;
  drawSheet();
  const dup = r.ext && allTx().find((x) => x.ext === r.ext);
  toast(dup ? `Этот чек уже записан ${C.fmtDate(dup.date)} — проверьте, не дубль ли` : `Чек: ${fmt(r.amount)}, ${C.fmtDate(r.date)} ${r.time}${r.refund ? ' · возврат' : ''}`, dup ? 'err' : '');
}

// ================= Журнал изменений =================
// История = коммиты репозитория. Для каждого коммита — что поменялось в данных, и откат этих изменений.
const LOG = { list: [], page: 0, done: false, cache: new Map() };

function logSource(msg) {
  if (/^app:/.test(msg)) return ['Приложение', 'app'];
  if (/^(agent|dot):/.test(msg)) return ['Голосовой ввод', 'agent'];
  if (/^init:/.test(msg)) return ['Первый запуск', 'init'];
  return ['Ассистент или вручную', 'other'];
}

function renderLog() {
  return `<button class="btn link back" data-act="nav" data-view="set">← Настройки</button>
  <section class="card"><h3>Журнал изменений ${H('Каждая запись — сохранение в репозитории: кто, когда и что поменял. Любое изменение данных можно отменить: откат возвращает только его, более поздние правки не трогает.')}</h3><div id="log-list"><div class="skel"><i></i><i></i><i></i></div></div></section>`;
}

async function mountLog(more = false) {
  if (!more) Object.assign(LOG, { list: [], page: 0, done: false });
  try {
    const r = (await S.repo.commits({ page: LOG.page + 1 })) || [];
    LOG.page++;
    LOG.list.push(...r);
    if (r.length < 20) LOG.done = true;
  } catch (e) {
    return fail(e);
  }
  const box = $('#log-list');
  if (!box) return;
  let day = '';
  box.innerHTML = LOG.list.map((c) => {
    const msg = c.commit.message.split('\n')[0];
    const [src, cls] = logSource(msg);
    const dt = new Date(c.commit.author?.date || c.commit.committer?.date);
    const d = dt.toLocaleDateString('sv');
    const head = d !== day ? `<div class="log-day">${C.fmtDate(d)} ${d.slice(0, 4)}</div>` : '';
    day = d;
    return `${head}<button class="log-row" data-act="log-open" data-sha="${esc(c.sha)}"><span class="log-t">${dt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span><span class="log-m">${esc(msg.replace(/^(app|agent|dot|init):\s*/, ''))}</span><span class="log-s s-${cls}">${src}</span></button>`;
  }).join('') + (LOG.done ? '' : '<button class="btn link" data-act="log-more">Ещё</button>');
}

const LIST_KEYS = ['accounts', 'envelopes', 'categories', 'loans', 'recurring', 'rules', 'templates', 'debts'];
const LIST_NAMES = { accounts: 'Счёт', envelopes: 'Конверт', categories: 'Категория', loans: 'Кредит', recurring: 'Регулярный платёж', rules: 'Правило', templates: 'Шаблон', debts: 'Человек' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (x, i) => x?.id ?? x?.match ?? `#${i}`;

// Разница двух массивов записей по id: [{op: add|del|mod, before, after, fields}]
function diffById(a = [], b = []) {
  const A = new Map(a.map((x, i) => [keyOf(x, i), x])), B = new Map(b.map((x, i) => [keyOf(x, i), x]));
  const out = [];
  for (const [k, x] of B) if (!A.has(k)) out.push({ op: 'add', key: k, after: x });
  for (const [k, x] of A) if (!B.has(k)) out.push({ op: 'del', key: k, before: x });
  for (const [k, x] of B) {
    const y = A.get(k);
    if (y && !same(x, y)) out.push({ op: 'mod', key: k, before: y, after: x, fields: [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((f) => !same(x[f], y[f]) && f !== 'ts') });
  }
  return out;
}

async function logDetails(sha) {
  if (LOG.cache.has(sha)) return LOG.cache.get(sha);
  const c = await S.repo.commit(sha);
  const parent = c.parents?.[0]?.sha;
  const files = [];
  for (const f of c.files || []) {
    const path = f.filename;
    if (!path.endsWith('.json') || !/^(data|plans)\//.test(path)) {
      files.push({ path, other: true, status: f.status });
      continue;
    }
    const [bf, af] = await Promise.all([parent && f.status !== 'added' ? S.repo.getJSON(path, parent) : null, f.status !== 'removed' ? S.repo.getJSON(path, sha) : null]);
    const before = bf?.data ?? null, after = af?.data ?? null;
    let changes = [];
    if (path.startsWith('data/tx/')) changes = diffById(before?.tx, after?.tx).map((d) => ({ ...d, list: 'tx' }));
    else if (path === 'data/config.json') {
      for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
        if (same(before?.[k], after?.[k])) continue;
        if (LIST_KEYS.includes(k)) changes.push(...diffById(before?.[k], after?.[k]).map((d) => ({ ...d, list: k })));
        else changes.push({ op: 'set', list: k, before: before?.[k], after: after?.[k] });
      }
    } else changes = [{ op: 'file', list: 'plan', before, after }];
    files.push({ path, before, after, changes });
  }
  const res = { c, files };
  LOG.cache.set(sha, res);
  return res;
}

function changeLine(ch) {
  const sign = { add: '＋', del: '−', mod: '✎', set: '✎', file: '✎' }[ch.op];
  if (ch.list === 'tx') {
    const t = ch.after || ch.before;
    const what = `${C.fmtDate(t.date)} · ${txTitle(t)} · ${t.amount !== undefined ? (t.account ? fmtA(t.amount, t.account) : fmt(t.amount)) : fmt(t.delta)}`;
    return `<li class="ch-${ch.op}">${sign} ${esc(what)}${ch.op === 'mod' ? ` <span class="muted">(${esc(ch.fields.join(', '))})</span>` : ''}</li>`;
  }
  if (ch.list === 'plan') return `<li class="ch-mod">${sign} план распределения</li>`;
  if (ch.op === 'set') return `<li class="ch-mod">${sign} настройка «${esc(ch.list)}»</li>`;
  const x = ch.after || ch.before;
  return `<li class="ch-${ch.op}">${sign} ${LIST_NAMES[ch.list] || ch.list}: ${esc(x?.name || x?.match || ch.key)}${ch.op === 'mod' ? ` <span class="muted">(${esc(ch.fields.join(', '))})</span>` : ''}</li>`;
}

async function logSheet(sha) {
  openSheet('<div class="cfgform"><div class="skel"><i></i><i></i></div></div>');
  let d;
  try {
    d = await logDetails(sha);
  } catch (e) {
    closeSheet();
    return fail(e);
  }
  const msg = d.c.commit.message.split('\n')[0];
  const [src] = logSource(msg);
  const canRevert = d.files.some((f) => f.changes?.some((ch) => ch.list !== 'plan'));
  const dt = new Date(d.c.commit.author?.date);
  openSheet(`<div class="cfgform">
    <div class="sheet-h"><b>${esc(msg.replace(/^(app|agent|dot|init):\s*/, ''))}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <p class="muted small">${src} · ${C.fmtDate(dt.toLocaleDateString('sv'))} ${dt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })} · ${esc(d.c.sha.slice(0, 7))}</p>
    ${d.files.map((f) => `<div class="log-file"><b>${esc(f.path)}</b>${f.other ? '<p class="muted small">файл изменён</p>' : `<ul class="changes">${f.changes.map(changeLine).join('') || '<li class="muted">без изменений в данных</li>'}</ul>`}</div>`).join('')}
    ${canRevert ? `<div class="sheet-actions"><button class="btn danger grow" data-act="log-revert" data-sha="${esc(sha)}">Отменить это изменение</button></div>` : ''}
  </div>`);
}

// Обратное изменение к текущим данным: только там, где запись не трогали после этого коммита.
function invertList(cur = [], changes) {
  let out = [...cur], skipped = 0;
  const idx = (k) => out.findIndex((x, i) => keyOf(x, i) === k);
  for (const ch of changes) {
    const i = idx(ch.key);
    if (ch.op === 'add') {
      if (i >= 0 && same(out[i], ch.after)) out.splice(i, 1);
      else skipped++;
    } else if (ch.op === 'del') {
      if (i < 0) out.push(ch.before);
      else skipped++;
    } else if (ch.op === 'mod') {
      if (i >= 0 && same(out[i], ch.after)) out[i] = ch.before;
      else skipped++;
    }
  }
  return { out, skipped };
}

async function logRevert(b) {
  if (!confirmDel(b)) return;
  const d = LOG.cache.get(b.dataset.sha);
  if (!d) return;
  const msg = d.c.commit.message.split('\n')[0];
  let skipped = 0;
  await busy(async () => {
    for (const f of d.files) {
      if (!f.changes?.length || f.changes[0].list === 'plan') continue;
      if (f.path.startsWith('data/tx/')) {
        const ym = f.path.slice(8, 15);
        const r = await S.repo.mutateJSON(f.path, (cur) => {
          const inv = invertList(cur.tx, f.changes);
          skipped += inv.skipped;
          return { ...cur, tx: C.sortTx(inv.out) };
        }, `app: откат — ${msg}`, { month: ym, tx: [] });
        S.months[ym] = { sha: r.sha, tx: r.data.tx };
      } else if (f.path === 'data/config.json') {
        await saveConfig((cur) => {
          const next = { ...cur };
          for (const k of new Set(f.changes.map((ch) => ch.list))) {
            const chs = f.changes.filter((ch) => ch.list === k);
            if (chs[0].op === 'set') {
              if (same(cur[k], chs[0].after)) next[k] = chs[0].before;
              else skipped++;
            } else {
              const inv = invertList(cur[k], chs);
              skipped += inv.skipped;
              next[k] = inv.out;
            }
          }
          return next;
        }, `откат — ${msg}`);
      }
    }
    closeSheet();
    LOG.cache.clear();
    toast(skipped ? `Отменено. Не тронуто записей, изменённых позже: ${skipped}` : 'Изменение отменено');
    go('log');
  });
}

// ================= График банка =================
function schedSheet(id, err = '', text = '') {
  openSheet(`<form data-form="sched" data-id="${esc(id)}" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>График банка ${H('Скопируйте таблицу графика из приложения или выписки банка (вместе с датами и суммами) и вставьте сюда. Подойдёт и текст из PDF. Строки без даты и сумм пропускаются.')}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <label>Таблица<textarea name="text" rows="10" spellcheck="false" placeholder="11.12.2026  6 787,96  1 210,93  5 577,03  182 674,98">${esc(text)}</textarea></label>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <div class="sheet-actions"><button class="btn primary" type="submit">Сохранить</button></div>
  </form>`);
}

function schedSubmit(f, fd) {
  const id = f.dataset.id;
  const l = (S.config.loans || []).find((x) => x.id === id);
  const text = fd.get('text') || '';
  const rows = C.parseSchedule(text, l?.rate);
  if (!rows.length) return schedSheet(id, 'Не нашлось ни одной строки с датой и суммами «платёж = долг + проценты»', text);
  return busy(async () => {
    await saveConfig((d) => ({ ...d, loans: d.loans.map((x) => (x.id === id ? { ...x, schedule: rows } : x)) }), `кредит ${l.name}: график банка (${rows.length})`);
    closeSheet();
    toast(`График сохранён: ${rows.length} платежей`);
    rerender();
  });
}

// ================= Вставка операций (JSON от ассистента) =================
const TX_FIELDS = new Set(['id', 'date', 'type', 'amount', 'delta', 'account', 'to', 'category', 'envelope', 'to_envelope', 'budget', 'note', 'src', 'ts', 'q', 'a', 'a_ts', 'ext', 'loan', 'prepay', 'tags', 'group']);

function pasteSheet(err = '', text = '') {
  openSheet(`<form data-form="paste" class="cfgform" autocomplete="off">
    <div class="sheet-h"><b>Вставить операции ${H('JSON-массив записей в формате INPUT.md — например, от ассистента без доступа к GitHub. Записи проверяются перед сохранением, повторы по id пропускаются.')}</b><button type="button" class="btn link" data-act="sheet-close">Закрыть</button></div>
    <label>JSON<textarea name="json" rows="10" spellcheck="false" placeholder='[{"date":"2026-12-07","type":"expense","amount":230,"account":"card","category":"cafe","note":"кофе"}]'>${esc(text)}</textarea></label>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}
    <div class="sheet-actions"><button class="btn primary" type="submit">Проверить и записать</button></div>
  </form>`);
}

function parsePasted(text) {
  const clean = text.trim().replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '');
  let v = JSON.parse(clean);
  if (v && !Array.isArray(v) && Array.isArray(v.tx)) v = v.tx;
  if (!Array.isArray(v)) v = [v];
  const ts = new Date().toISOString();
  const have = new Set(allTx().map((t) => t.id));
  const errs = [], add = [];
  let dup = 0;
  for (const [i, raw] of v.entries()) {
    if (!raw || typeof raw !== 'object') { errs.push(`№${i + 1}: не объект`); continue; }
    const t = { ...raw };
    if (typeof t.amount === 'string') t.amount = parseAmount(t.amount);
    if (t.id && have.has(t.id)) { dup++; continue; }
    t.src ||= 'agent';
    if (!t.id) {
      const rnd = Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => 'abcdefghijklmnopqrstuvwxyz0123456789'[x % 36]).join('');
      t.id = ['agent', 'dot'].includes(t.src) ? `a${String(t.date || '').replaceAll('-', '')}${rnd}` : C.newId(new Date(`${t.date}T12:00:00Z`));
    }
    t.ts ||= ts;
    const where = `№${i + 1} (${t.date || '?'} ${t.amount ?? ''})`;
    for (const k of Object.keys(t)) if (!TX_FIELDS.has(k)) errs.push(`${where}: лишнее поле «${k}»`);
    if (typeof t.amount === 'number' && Math.abs(Math.round(t.amount * 100) - t.amount * 100) > 1e-6) errs.push(`${where}: больше двух знаков после точки`);
    const cat = S.config.categories.find((c) => c.id === t.category);
    if (t.type === 'expense' && cat && cat.kind !== 'out') errs.push(`${where}: категория дохода у расхода`);
    if (t.type === 'income' && cat && cat.kind !== 'in') errs.push(`${where}: категория расхода у дохода`);
    if ((t.type === 'expense' || t.type === 'income') && !t.category) errs.push(`${where}: нет категории`);
    have.add(t.id);
    add.push(t);
  }
  errs.push(...C.validate(S.config, add));
  return { add, errs, dup };
}

function pasteSubmit(f, fd) {
  const text = fd.get('json') || '';
  let res;
  try {
    res = parsePasted(text);
  } catch {
    return pasteSheet('Не получается прочитать JSON', text);
  }
  if (res.errs.length) return pasteSheet(res.errs.slice(0, 6).join(' · ') + (res.errs.length > 6 ? ` · и ещё ${res.errs.length - 6}` : ''), text);
  if (!res.add.length) return pasteSheet(res.dup ? 'Все записи уже есть' : 'Нет записей', text);
  return busy(async () => {
    await addMany(res.add, `вставка: +${res.add.length}`);
    closeSheet();
    toast(`Записано: ${res.add.length}${res.dup ? `, пропущено повторов: ${res.dup}` : ''}`);
    rerender();
  });
}

// ================= Проценты =================

function interestLine(a, ic) {
  if (ic.needsDay) return `<div class="intl warn-t">${ic.rate}% · не указано число выплаты</div>`;
  const tip = [
    a.accrual === 'min' ? 'На минимальный остаток' : 'На ежедневный остаток',
    `накоплено с ${C.fmtDate(ic.current.from)}`,
    a.accrual === 'min' && ic.current.minBase != null ? `мин. остаток периода ${fmt(ic.current.minBase)}` : '',
    ic.nextPayout ? `выплата ${a.payout === 'daily' ? 'ежедневно' : C.fmtDate(ic.nextPayout)}` : '',
    ic.tier ? `траты за месяц ${fmt(ic.tier.spend)}${ic.tier.next ? `, до ${ic.tier.next.rate}% — ${fmt(ic.tier.next.left)}` : ''}` : '',
    C.interestMode(a) === 'statement' ? 'оценка, факт — из выписки' : '',
  ].filter(Boolean).join(' · ');
  return `<div class="intl"><span>${ic.rate}%</span><b>+${fmt(ic.current.accrued)}</b><span>≈ ${fmt(ic.perMonth)}/мес</span>${H(tip)}</div>`;
}

function interestCard() {
  const list = C.pendingInterest(S.config, allTx()).filter((p) => !p.auto);
  if (!list.length) return '';
  const x = ix();
  const total = list.reduce((s, p) => s + p.amount, 0);
  return `<section class="card">
    <div class="h3row"><h3>Проценты по накопительным ${H('Выплаты, которых ещё нет в учёте. Сумма посчитана по остаткам; при разборе выписки заменяется точной цифрой банка.')}</h3><b class="pos">+${fmt(total)}</b></div>
    ${list.map((p) => `<div class="fc"><span>${esc(withIco(x.acc.get(p.account)))} · ${C.fmtDate(p.date)}</span><b>+${fmt(p.amount)}</b></div>`).join('')}
    <div class="toolbar"><button class="btn primary small" data-act="int-rec">Записать</button></div>
  </section>`;
}

// ================= Ступени ставки =================

function tiersHTML(item) {
  const tiers = item._keepTiers || item.tiers?.length ? item.tiers : C.DEFAULT_TIERS.map((t) => ({ ...t }));
  const cards = S.config.accounts.filter((a) => a.kind === 'card').map((a) => a.id);
  const sel = new Set(item.tier_accounts?.length ? item.tier_accounts : cards);
  return `<div class="tiers">
    ${tiers.map((t, i) => `<div class="tier-row"><span>от</span><input name="tier_from" inputmode="decimal" value="${t.from ?? ''}" ${i === 0 ? 'readonly' : ''}><span>₽ →</span><input name="tier_rate" inputmode="decimal" value="${t.rate ?? ''}"><span>%</span>
      ${tiers.length > 1 ? `<button type="button" class="icon-btn sm" data-act="tier-del" data-i="${i}" aria-label="Убрать ступень">${I('x')}</button>` : '<span></span>'}</div>`).join('')}
    <button type="button" class="btn link" data-act="tier-add">+ ступень</button>
    <label>Траты какого месяца<select name="tier_basis"><option value="same" ${item.tier_basis !== 'prev' ? 'selected' : ''}>этого же месяца</option><option value="prev" ${item.tier_basis === 'prev' ? 'selected' : ''}>прошлого месяца</option></select></label>
    <div class="muted small">Чьи траты считаются ${H('Расходы с отмеченных счетов, кроме платежей по кредитам и досрочек. Первая ступень — базовая ставка.')}</div>
    <div class="chk-list">${S.config.accounts.filter((a) => !a.archived).map((a) => `<label class="check"><input type="checkbox" name="tier_accounts" value="${a.id}" ${sel.has(a.id) ? 'checked' : ''}> ${esc(withIco(a))}</label>`).join('')}</div>
  </div>`;
}

function readAccForm(f) {
  const fd = new FormData(f);
  const id = f.dataset.id || null;
  const base = S.config.accounts.find((a) => a.id === id) || {};
  const over = { ...base };
  for (const k of ['name', 'kind', 'rate', 'accrual', 'payout', 'payout_day', 'interest_from', 'note', 'icon', 'tier_basis', 'currency']) if (fd.has(k)) over[k] = fd.get(k);
  if (fd.has('interest_mode')) over.interest_mode = fd.get('interest_mode');
  over.tiered = !!fd.get('tiered');
  const froms = fd.getAll('tier_from'), rates = fd.getAll('tier_rate');
  if (froms.length) {
    over.tiers = froms.map((v, i) => ({ from: i === 0 ? 0 : parseAmount(v), rate: parseAmount(rates[i]) })).filter((t) => Number.isFinite(t.from) && Number.isFinite(t.rate)).sort((a, b) => a.from - b.from);
    over.tier_accounts = fd.getAll('tier_accounts');
    over._keepTiers = true;
  } else if (over.tiered && !over.tiers?.length) {
    over.tiers = C.DEFAULT_TIERS.map((t) => ({ ...t }));
  }
  if (!over.tier_accounts) over.tier_accounts = base.tier_accounts;
  return over;
}
