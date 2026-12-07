// КОПИЯ pocket/js/core.js — менять там, сюда копировать.
// Ядро учёта: чистая логика без DOM и сети.
// Один и тот же файл используется приложением и CLI основного помощника (finance/tools/core.mjs — копия).
//
// Модель:
//  - счёт (account) — где физически лежат деньги;
//  - конверт (envelope) — бюджет, всегда приписан к счёту; у каждого счёта есть
//    «нераспределённый» конверт `@<счёт>` (или явный default_envelope);
//  - операции: income, expense, transfer, alloc, adjust. Сумма amount всегда > 0, у adjust — знаковый delta.
//  - Деньги счёта и сумма его конвертов могут разойтись (трата за еду с карты): это «к переводу».

export const VERSION = 1;
export const TX_TYPES = ['expense', 'income', 'transfer', 'alloc', 'adjust', 'debt'];

// ---------- валюты ----------
// Счёт может быть в валюте (account.currency). Суммы операций такого счёта — в его валюте,
// у операции хранится курс rate (рублей за 1 единицу) на дату. Перевод между валютами: amount — в валюте
// счёта-источника, to_amount — в валюте счёта-получателя.
export const CUR_SYM = { RUB: '₽', USD: '$', EUR: '€', CNY: '¥', GBP: '£', KZT: '₸', TRY: '₺', BYN: 'Br', GEL: '₾', AMD: '֏', AED: 'AED', THB: '฿', JPY: '¥', CHF: 'CHF', UZS: 'сум', KGS: 'сом' };
export const baseCur = (config) => config.currency || 'RUB';
export const accCur = (config, id) => config.accounts.find((a) => a.id === id)?.currency || baseCur(config);
export const isMulti = (config) => config.accounts.some((a) => a.currency && a.currency !== baseCur(config));

// Последний известный курс по каждой валюте: из rates (свежие курсы ЦБ), иначе из последних операций.
export function lastRates(config, txs, rates = {}) {
  const out = { [baseCur(config)]: 1 };
  const byAcc = new Map(config.accounts.map((a) => [a.id, a.currency || baseCur(config)]));
  for (const t of sortTx(txs)) {
    const c = byAcc.get(t.account);
    if (t.rate && c && c !== baseCur(config)) out[c] = t.rate;
  }
  return { ...out, ...rates };
}

// Операции в рублях — для отчётов и аналитики. Исходная сумма — в cur_amount.
export function toBase(config, txs, rates = {}) {
  if (!isMulti(config)) return txs;
  const R = lastRates(config, txs, rates);
  return txs.map((t) => {
    const c = accCur(config, t.account);
    if (c === baseCur(config) || t.type === 'alloc') return t;
    const k = t.rate || R[c] || 1;
    const x = { ...t, cur: c, cur_amount: t.amount };
    if (t.amount !== undefined) x.amount = round2(t.amount * k);
    if (t.delta !== undefined) x.delta = round2(t.delta * k);
    return x;
  });
}

export function newId(date = new Date()) {
  const d = date.toISOString().slice(0, 10).replaceAll('-', '');
  const r = Array.from(cryptoRandom(5), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 7);
  return `t${d}${r}`;
}

function cryptoRandom(n) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return a;
}

export const round2 = (x) => Math.round(x * 100) / 100;
export const monthOf = (date) => date.slice(0, 7);
export const today = () => {
  const d = new Date();
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
};

// ---------- справочники ----------

export function index(config) {
  const acc = new Map(config.accounts.map((a) => [a.id, a]));
  const env = new Map(config.envelopes.map((e) => [e.id, e]));
  for (const a of config.accounts) {
    const id = unallocId(a.id);
    if (!a.default_envelope && !env.has(id)) {
      env.set(id, { id, name: 'Нераспределено', account: a.id, type: 'unalloc', virtual: true });
    }
  }
  const cat = new Map(config.categories.map((c) => [c.id, c]));
  return { acc, env, cat };
}

export const unallocId = (accId) => `@${accId}`;

export function defaultEnvelope(config, accId) {
  const a = config.accounts.find((x) => x.id === accId);
  return a?.default_envelope || unallocId(accId);
}

export function envelopeForExpense(config, tx) {
  if (tx.envelope) return tx.envelope;
  const c = config.categories.find((x) => x.id === tx.category);
  return c?.envelope || defaultEnvelope(config, tx.account);
}

// ---------- расчёт ----------

export function compute(config, txs, { until, rates } = {}) {
  const ix = index(config);
  const money = Object.fromEntries(config.accounts.map((a) => [a.id, 0]));
  const budget = Object.fromEntries([...ix.env.keys()].map((id) => [id, 0]));
  const addB = (id, v) => { budget[id] = round2((budget[id] ?? 0) + v); };
  const addM = (id, v) => { money[id] = round2((money[id] ?? 0) + v); };

  const op = config.opening || { balances: {} };
  for (const [a, v] of Object.entries(op.balances || {})) {
    addM(a, v);
    addB(defaultEnvelope(config, a), v);
  }

  for (const t of sortTx(txs)) {
    if (until && t.date > until) continue;
    if (op.date && t.date < op.date) continue; // всё до даты старта уже учтено во входящих остатках
    const a = t.amount;
    switch (t.type) {
      case 'income':
        addM(t.account, a);
        addB(t.envelope || defaultEnvelope(config, t.account), a);
        break;
      case 'expense':
        addM(t.account, -a);
        addB(envelopeForExpense(config, t), -a);
        break;
      case 'transfer': {
        const b = t.to_amount ?? a; // в валюте получателя
        addM(t.account, -a);
        addM(t.to, b);
        if (t.budget !== false) {
          addB(t.envelope || defaultEnvelope(config, t.account), -a);
          addB(t.to_envelope || defaultEnvelope(config, t.to), b);
        }
        break;
      }
      case 'debt': {
        // долг: не трата и не доход. give — деньги ушли (дал в долг / вернул свой), take — пришли
        const v = t.dir === 'give' ? -a : a;
        addM(t.account, v);
        addB(t.envelope || defaultEnvelope(config, t.account), v);
        break;
      }
      case 'alloc':
        addB(t.envelope, -a);
        addB(t.to_envelope, a);
        break;
      case 'adjust':
        addM(t.account, t.delta);
        addB(t.envelope || defaultEnvelope(config, t.account), t.delta);
        break;
    }
  }

  const budgetByAcc = Object.fromEntries(config.accounts.map((a) => [a.id, 0]));
  for (const [id, v] of Object.entries(budget)) {
    const e = ix.env.get(id);
    if (e) budgetByAcc[e.account] = round2(budgetByAcc[e.account] + v);
  }
  const gaps = config.accounts
    .map((a) => ({ account: a.id, money: money[a.id], budget: budgetByAcc[a.id], diff: round2(money[a.id] - budgetByAcc[a.id]) }))
    .filter((g) => Math.abs(g.diff) >= 0.01);

  // итог — в основной валюте; переводы для выравнивания — только между счетами основной валюты
  const R = isMulti(config) ? lastRates(config, txs, rates) : null;
  const total = round2(Object.entries(money).reduce((s, [id, v]) => s + v * (R ? R[accCur(config, id)] || 1 : 1), 0));
  const baseGaps = R ? gaps.filter((g) => accCur(config, g.account) === baseCur(config)) : gaps;
  return { money, budget, budgetByAcc, gaps, settle: settleTransfers(baseGaps), total };
}

// Какие переводы между счетами выровняют деньги и конверты (budget:false).
export function settleTransfers(gaps) {
  const plus = gaps.filter((g) => g.diff < 0).map((g) => ({ ...g, need: -g.diff })); // денег меньше, чем бюджета — нужно пополнить
  const minus = gaps.filter((g) => g.diff > 0).map((g) => ({ ...g, extra: g.diff })); // денег больше — можно снять
  const out = [];
  for (const p of plus) {
    for (const m of minus) {
      if (p.need <= 0) break;
      if (m.extra <= 0) continue;
      const v = round2(Math.min(p.need, m.extra));
      out.push({ from: m.account, to: p.account, amount: v });
      p.need = round2(p.need - v);
      m.extra = round2(m.extra - v);
    }
  }
  return out;
}

export function sortTx(txs) {
  return [...txs].sort((a, b) => (a.date === b.date ? (a.ts || '').localeCompare(b.ts || '') : a.date.localeCompare(b.date)));
}

// ---------- выборки ----------

export function inRange(t, from, to) {
  return (!from || t.date >= from) && (!to || t.date <= to);
}

export function filterTx(config, txs, f = {}) {
  const q = (f.q || '').trim().toLowerCase().replace(/ё/g, 'е');
  return sortTx(txs).reverse().filter((t) => {
    if (!inRange(t, f.from, f.to)) return false;
    if (f.type && t.type !== f.type) return false;
    if (f.category && t.category !== f.category) return false;
    if (f.account && t.account !== f.account && t.to !== f.account) return false;
    if (f.envelope) {
      const envs = [t.type === 'expense' ? envelopeForExpense(config, t) : t.envelope, t.to_envelope];
      if (!envs.includes(f.envelope)) return false;
    }
    if (f.questions && !(t.q && !t.a)) return false;
    if (f.src && (t.src || 'app') !== f.src) return false;
    if (f.tag && !(t.tags || []).includes(f.tag)) return false;
    if (f.min && (t.amount ?? Math.abs(t.delta)) < f.min) return false;
    if (f.max && (t.amount ?? Math.abs(t.delta)) > f.max) return false;
    if (q && !`${t.note || ''} ${t.category || ''} ${t.amount} ${(t.tags || []).map((x) => '#' + x).join(' ')}`.toLowerCase().replace(/ё/g, 'е').includes(q)) return false;
    return true;
  });
}

export function spendByCategory(config, txs, from, to) {
  const m = new Map();
  for (const t of txs) {
    if (t.type !== 'expense' || !inRange(t, from, to)) continue;
    m.set(t.category || '?', round2((m.get(t.category || '?') || 0) + t.amount));
  }
  return [...m.entries()]
    .map(([id, v]) => ({ id, name: config.categories.find((c) => c.id === id)?.name || 'Без категории', value: v }))
    .sort((a, b) => b.value - a.value);
}

export function spendByDay(txs, from, to) {
  const m = new Map();
  for (const d of daysBetween(from, to)) m.set(d, 0);
  for (const t of txs) {
    if (t.type !== 'expense' || !inRange(t, from, to)) continue;
    m.set(t.date, round2((m.get(t.date) || 0) + t.amount));
  }
  return [...m.entries()].map(([date, value]) => ({ date, value }));
}

export function totals(txs, from, to) {
  let income = 0, expense = 0;
  for (const t of txs) {
    if (!inRange(t, from, to)) continue;
    if (t.type === 'income') income += t.amount;
    if (t.type === 'expense') expense += t.amount;
  }
  return { income: round2(income), expense: round2(expense), net: round2(income - expense) };
}

export function daysBetween(from, to) {
  const out = [];
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (d <= end && out.length < 1000) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Текущий период — с последнего крупного дохода (порог в config.period_income_min).
export function periodStart(config, txs, at = today()) {
  const min = config.period_income_min ?? 20000;
  const inc = sortTx(txs).filter((t) => t.type === 'income' && t.amount >= min && t.date <= at);
  return inc.length ? inc[inc.length - 1].date : config.opening?.date || at;
}

// Средние траты в месяц по полным месяцам (без накоплений-целей).
export function avgMonthlySpend(config, txs, months = 3) {
  const ix = index(config);
  const byMonth = new Map();
  for (const t of txs) {
    if (t.type !== 'expense') continue;
    const e = ix.env.get(envelopeForExpense(config, t));
    if (e && (e.type === 'goal')) continue;
    byMonth.set(monthOf(t.date), (byMonth.get(monthOf(t.date)) || 0) + t.amount);
  }
  const cur = monthOf(today());
  const full = [...byMonth.entries()].filter(([m]) => m < cur && (!config.opening?.date || m > monthOf(config.opening.date))).sort().slice(-months);
  if (!full.length) return null;
  return round2(full.reduce((s, [, v]) => s + v, 0) / full.length);
}

// Прогресс по цели: сколько отложено, сколько осталось, сколько в период до срока (2 периода в месяц).
export function goalStatus(env, balance, at = today()) {
  if (!env.target) return null;
  const left = round2(Math.max(0, env.target - balance));
  const pct = Math.max(0, Math.min(1, balance / env.target));
  let perPeriod = null, periods = null;
  if (env.deadline && left > 0) {
    const days = Math.max(0, (Date.parse(env.deadline) - Date.parse(at)) / 86400000);
    periods = Math.max(1, Math.ceil(days / 15.2));
    perPeriod = Math.ceil((left / periods) * 100) / 100;
  }
  return { target: env.target, left, pct, perPeriod, periods, deadline: env.deadline || null };
}

// ---------- проверка данных ----------

export function validate(config, txs) {
  const ix = index(config);
  const errs = [];
  const ids = new Set();
  for (const t of txs) {
    const where = `${t.id || '?'} (${t.date})`;
    if (!t.id) errs.push(`${where}: нет id`);
    else if (ids.has(t.id)) errs.push(`${where}: повтор id`);
    ids.add(t.id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date || '')) errs.push(`${where}: плохая дата`);
    if (!TX_TYPES.includes(t.type)) errs.push(`${where}: неизвестный тип ${t.type}`);
    if (t.type === 'adjust') {
      if (typeof t.delta !== 'number') errs.push(`${where}: adjust без delta`);
    } else if (!(typeof t.amount === 'number' && t.amount > 0)) errs.push(`${where}: сумма должна быть > 0`);
    if (t.type !== 'alloc' && !ix.acc.has(t.account)) errs.push(`${where}: неизвестный счёт ${t.account}`);
    if (t.type === 'transfer' && !ix.acc.has(t.to)) errs.push(`${where}: неизвестный счёт-получатель ${t.to}`);
    if (t.type === 'transfer' && t.to_amount !== undefined && !(typeof t.to_amount === 'number' && t.to_amount > 0)) errs.push(`${where}: to_amount должен быть > 0`);
    if (t.type === 'debt' && !(config.debts || []).some((d) => d.id === t.debt)) errs.push(`${where}: неизвестный долг ${t.debt}`);
    if (t.type === 'debt' && !['give', 'take'].includes(t.dir)) errs.push(`${where}: dir только give или take`);
    if (t.rate !== undefined && !(typeof t.rate === 'number' && t.rate > 0)) errs.push(`${where}: курс должен быть > 0`);
    if (t.type === 'alloc' && (!ix.env.has(t.envelope) || !ix.env.has(t.to_envelope))) errs.push(`${where}: неизвестный конверт`);
    if (t.category && !ix.cat.has(t.category)) errs.push(`${where}: неизвестная категория ${t.category}`);
    if (t.envelope && !ix.env.has(t.envelope)) errs.push(`${where}: неизвестный конверт ${t.envelope}`);
  }
  for (const c of config.categories) if (c.envelope && !ix.env.has(c.envelope)) errs.push(`категория ${c.id}: неизвестный конверт ${c.envelope}`);
  for (const e of config.envelopes) if (!ix.acc.has(e.account)) errs.push(`конверт ${e.id}: неизвестный счёт ${e.account}`);
  return errs;
}

// ---------- долги людей ----------
// config.debts: [{ id, name, start?, note?, archived? }]; start — долг до начала учёта (+ мне должны, − я должен).
// Операции type: 'debt', debt: id, dir: 'give' (деньги ушли) | 'take' (пришли). Баланс > 0 — мне должны.
export function debtStatus(config, txs) {
  const list = (config.debts || []).map((d) => ({ ...d, balance: d.start || 0, ops: [] }));
  const by = new Map(list.map((d) => [d.id, d]));
  for (const t of sortTx(txs)) {
    if (t.type !== 'debt') continue;
    const d = by.get(t.debt);
    if (!d) continue;
    d.balance = round2(d.balance + (t.dir === 'give' ? t.amount : -t.amount));
    d.ops.push(t);
  }
  const owedToMe = round2(list.filter((d) => d.balance > 0).reduce((s, d) => s + d.balance, 0));
  const iOwe = round2(list.filter((d) => d.balance < 0).reduce((s, d) => s - d.balance, 0));
  return { list, owedToMe, iOwe };
}

// ---------- формат ----------

export function fmtMoney(v, { sign = false, cents = true, cur = 'RUB' } = {}) {
  const n = round2(Number(v) || 0);
  const s = Math.abs(n).toLocaleString('ru-RU', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  const pre = n < 0 ? '−' : sign && n > 0 ? '+' : '';
  return `${pre}${s} ${CUR_SYM[cur] || cur}`;
}

export function fmtDate(d, { weekday = false } = {}) {
  const dt = new Date(d + 'T00:00:00');
  return dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(weekday ? { weekday: 'short' } : {}) });
}

// CSV для выгрузки (разделитель ; — открывается в русском Excel).
export function toCSV(config, txs) {
  const ix = index(config);
  const head = ['Дата', 'Тип', 'Сумма', 'Счёт', 'Куда', 'Категория', 'Конверт', 'Комментарий', 'Источник'];
  const typeName = { expense: 'Расход', income: 'Доход', transfer: 'Перевод', alloc: 'Распределение', adjust: 'Корректировка' };
  const esc = (s) => {
    const v = String(s ?? '');
    return /[;"\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
  };
  const rows = sortTx(txs).map((t) => [
    t.date,
    typeName[t.type] || t.type,
    String(t.type === 'adjust' ? t.delta : t.type === 'expense' ? -t.amount : t.amount).replace('.', ','),
    ix.acc.get(t.account)?.name || '',
    ix.acc.get(t.to)?.name || ix.env.get(t.to_envelope)?.name || '',
    ix.cat.get(t.category)?.name || '',
    ix.env.get(t.type === 'expense' ? envelopeForExpense(config, t) : t.envelope)?.name || '',
    t.note || '',
    t.src || '',
  ]);
  return '﻿' + [head, ...rows].map((r) => r.map(esc).join(';')).join('\r\n');
}

// ================= Кредиты =================
// loan: { id, name, bank, rate (% годовых), payment, pay_day, anchor: {date, balance}, prepay_mode: 'term'|'payment', term_end? 'ГГГГ-ММ' }
// Проценты — по дням: остаток × ставка × дней / дней в году (365 или 366), как в графиках банков.
// На каждом платеже проценты округляются до копейки, остальное платежа идёт в тело.

const DAY = 86400000;
const dDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

// Сумма «дней / дней в году» за дни (a, b] — с учётом високосных лет.
function yearFrac(a, b) {
  let f = 0, cur = a;
  while (cur < b) {
    const y = +new Date(Date.parse(cur) + DAY).toISOString().slice(0, 4); // год первого дня отрезка
    const yEnd = `${y}-12-31`;
    const to = b < yEnd ? b : yEnd;
    f += dDiff(cur, to) / ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365);
    cur = to;
  }
  return f;
}

export function pmt(B, i, n) {
  if (n <= 0) return B;
  return i === 0 ? B / n : (B * i) / (1 - (1 + i) ** -n);
}

export function nper(B, i, P) {
  if (P <= B * i) return Infinity;
  return i === 0 ? B / P : -Math.log(1 - (B * i) / P) / Math.log(1 + i);
}

function payDate(y, m, day) {
  const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, dim))).toISOString().slice(0, 10);
}

function nextPayDate(after, day) {
  const d = new Date(after + 'T00:00:00Z');
  let y = d.getUTCFullYear(), m = d.getUTCMonth();
  let p = payDate(y, m, day);
  if (p <= after) {
    m += 1;
    if (m > 11) { m = 0; y += 1; }
    p = payDate(y, m, day);
  }
  return p;
}

export function loanTx(config, loan, txs) {
  // платежи без указания кредита относятся к первому активному кредиту в списке
  const first = (config.loans || []).find((l) => !l.archived);
  const loanCats = new Set(config.categories.filter((c) => c.loan || c.id === 'loan').map((c) => c.id));
  return sortTx(txs).filter((t) => t.type === 'expense' && (t.loan === loan.id || (!t.loan && first?.id === loan.id && loanCats.has(t.category))));
}

// ---------- график банка ----------
// Разбор графика платежей, скопированного из банка (таблица, текст из PDF).
// В строке ищется дата и суммы с копейками; из сумм находится тройка «платёж = долг + проценты», остаток — оставшаяся.
const AMT_RE = /\d{1,3}(?:[ \u00a0\u202f]\d{3})*[.,]\d{2}(?!\d)|\d+[.,]\d{2}(?!\d)/g;
export function parseSchedule(text, rate) {
  const r = (rate || 0) / 100;
  const out = [];
  let prevDate = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    let m = line.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    let date = m ? `${m[3]}-${m[2]}-${m[1]}` : null;
    if (!date) {
      m = line.match(/(\d{4})-(\d{2})-(\d{2})/);
      date = m ? m[0] : null;
    }
    if (!date) continue;
    const rest = line.replace(m[0], ' ');
    const nums = (rest.match(AMT_RE) || []).map((x) => +x.replace(/[ \u00a0\u202f]/g, '').replace(',', '.'));
    if (nums.length < 3) continue;
    let best = null;
    for (let k = 0; k < nums.length; k++)
      for (let i = 0; i < nums.length; i++)
        for (let j = i + 1; j < nums.length; j++) {
          if (i === k || j === k || Math.abs(nums[i] + nums[j] - nums[k]) > 0.02) continue;
          const others = nums.filter((_, x) => x !== i && x !== j && x !== k);
          const balance = others.length ? Math.max(...others) : 0;
          const days = prevDate ? dDiff(prevDate, date) : 30;
          // что из двух — проценты: то, что ближе к остатку × ставку × дни / 365
          const est = (balance + Math.min(nums[i], nums[j])) * r * days / 365;
          const [interest, principal] = Math.abs(nums[i] - est) <= Math.abs(nums[j] - est) ? [nums[i], nums[j]] : [nums[j], nums[i]];
          if (!best || nums[k] > best.payment) best = { date, payment: nums[k], principal, interest, balance };
        }
    if (best) {
      out.push(best);
      prevDate = date;
    }
  }
  const seen = new Set();
  return out.sort((a, b) => (a.date < b.date ? -1 : 1)).filter((x) => !seen.has(x.date) && seen.add(x.date));
}

// Полный расчёт: факт по записанным платежам + план до погашения.
// opts: { extraMonthly, oneTime: {date, amount}, mode, ignoreFact, noSchedule }
// Если у кредита есть график банка (loan.schedule) — проценты и тело по датам графика берутся оттуда,
// пока остаток долга совпадает с графиком (после досрочки расчёт снова свой, до нового графика).
export function loanCalc(config, loan, txs, opts = {}) {
  const r = (loan.rate || 0) / 100;
  const sched = opts.noSchedule ? [] : (loan.schedule || []).filter((x) => x.date > loan.anchor.date);
  // строка графика для даты платежа (банк может сдвинуть дату на пару дней) при совпадающем остатке
  const schedFor = (date, B0) => sched.find((x) => Math.abs(dDiff(x.date, date)) <= 5 && Math.abs(round2(x.balance + x.principal) - B0) < 1);
  const i = r / 12;
  let B = loan.anchor.balance;
  let P = loan.payment;
  let last = loan.anchor.date;
  let accrued = 0;
  const rows = [];
  let factInterest = 0, factPaid = 0, prepaid = 0;
  const mode = (t) => t.prepay || opts.mode || loan.prepay_mode || 'term';

  const accrue = (to) => {
    if (to > last) {
      accrued += B * r * yearFrac(last, to);
      last = to;
    }
  };
  const apply = (date, amount, kind, pmode) => {
    const s = kind !== 'prepay' && schedFor(date, B);
    if (s && Math.abs(amount - s.payment) < 0.01) {
      accrued = 0;
      last = s.date > last ? s.date : last;
      B = s.balance;
      rows.push({ date, payment: s.payment, interest: s.interest, principal: s.principal, balance: B, kind, bank: true });
      return { interest: s.interest, principal: s.principal };
    }
    accrue(date);
    accrued = round2(accrued);
    const interest = Math.min(amount, accrued);
    accrued = round2(accrued - interest);
    const principal = Math.min(B, amount - interest);
    B = round2(B - principal);
    rows.push({ date, payment: round2(interest + principal), interest: round2(interest), principal: round2(principal), balance: B, kind });
    if (kind === 'prepay' && pmode === 'payment' && B > 0) {
      const left = Math.ceil(nper(B + principal, i, P));
      P = round2(pmt(B, i, Number.isFinite(left) ? left : 12));
    }
    return { interest, principal };
  };

  if (!opts.ignoreFact) {
    for (const t of loanTx(config, loan, txs)) {
      if (t.date <= loan.anchor.date) continue;
      const kind = t.prepay ? 'prepay' : 'fact';
      const res = apply(t.date, t.amount, kind, mode(t));
      factInterest += res.interest;
      factPaid += res.interest + res.principal;
      if (t.prepay) prepaid += res.principal;
    }
  }
  const factEnd = { balance: B, date: last, payment: P };

  // план
  let interestFuture = 0, guard = 0;
  let d = last;
  const td = today();
  let oneTimeDone = !opts.oneTime?.amount;
  while (B > 0.01 && guard++ < 600) {
    const sNext = sched.find((x) => x.date > d && Math.abs(round2(x.balance + x.principal) - B) < 1);
    const next = sNext?.date || nextPayDate(d, loan.pay_day || +loan.anchor.date.slice(8));
    if (!oneTimeDone && opts.oneTime.date <= next) {
      const res = apply(opts.oneTime.date, Math.min(opts.oneTime.amount, round2(B + accrued + B * r * (opts.oneTime.date > last ? yearFrac(last, opts.oneTime.date) : 0))), 'prepay', opts.mode || loan.prepay_mode || 'term');
      interestFuture += res.interest;
      oneTimeDone = true;
      if (B <= 0.01) break;
    }
    accrue(next);
    const want = P + (opts.extraMonthly || 0);
    const amount = sNext && !opts.extraMonthly ? sNext.payment : Math.min(want, round2(B + accrued));
    const res = apply(next, amount, next < td ? 'due' : 'plan');
    interestFuture += res.interest;
    d = next;
  }
  const plan = rows.filter((x) => x.kind === 'plan' || x.kind === 'due' || (x.kind === 'prepay' && x.date > factEnd.date));
  const nextRow = plan.find((x) => x.date >= td) || plan[0];
  return {
    rows,
    balance: factEnd.balance,
    payment: factEnd.payment,
    factInterest: round2(factInterest),
    factPaid: round2(factPaid),
    prepaid: round2(prepaid),
    interestFuture: round2(interestFuture),
    interestTotal: round2(factInterest + interestFuture),
    payoff: rows.length ? rows[rows.length - 1].date : loan.anchor.date,
    monthsLeft: plan.filter((x) => x.kind !== 'prepay').length,
    next: nextRow ? { date: nextRow.date, amount: nextRow.payment } : null,
    endless: guard >= 600,
  };
}

// Сверка расчёта с графиком банка: насколько свой расчёт расходится с банком по процентам.
export function scheduleCheck(config, loan) {
  if (!loan.schedule?.length) return null;
  const own = loanCalc(config, loan, [], { ignoreFact: true, noSchedule: true }).rows;
  let max = 0, at = null, n = 0;
  for (const s of loan.schedule) {
    const o = own.find((x) => Math.abs(dDiff(x.date, s.date)) <= 5);
    if (!o) continue;
    n++;
    const d = Math.abs(o.interest - s.interest);
    if (d > max) { max = round2(d); at = s.date; }
  }
  return { rows: loan.schedule.length, compared: n, maxDiff: max, at, from: loan.schedule[0].date, to: loan.schedule[loan.schedule.length - 1].date };
}

// Сколько процентов было бы без досрочек — для «сэкономлено».
export function loanSavings(config, loan, txs) {
  const base = loanCalc(config, loan, [], { ignoreFact: true });
  const real = loanCalc(config, loan, txs);
  return { base, real, saved: round2(base.interestTotal - real.interestTotal), monthsSaved: Math.max(0, monthsBetween(real.payoff, base.payoff)) };
}

export function monthsBetween(a, b) {
  return (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
}

// ================= Аналитика =================

// Прошлый сравнимый период. Если начало — 1-е число, сравниваем с теми же числами прошлого месяца.
export function prevRange(from, to) {
  if (from.slice(8) === '01') {
    const shift = (d) => {
      let y = +d.slice(0, 4), m = +d.slice(5, 7) - 1;
      if (m === 0) { m = 12; y -= 1; }
      const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(+d.slice(8), dim)).padStart(2, '0')}`;
    };
    const months = monthsInRange(from, to).length;
    if (months === 1) return [shift(from), shift(to)];
  }
  const n = daysBetween(from, to).length;
  return [addDays(from, -n), addDays(from, -1)];
}

export function monthsBack(n, at = today()) {
  const out = [];
  let y = +at.slice(0, 4), m = +at.slice(5, 7);
  for (let k = 0; k < n; k++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

export function monthsInRange(from, to) {
  const out = [];
  let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const end = to.slice(0, 7);
  while (out.length < 240) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    out.push(ym);
    if (ym >= end) break;
    m += 1;
    if (m === 13) { m = 1; y += 1; }
  }
  return out;
}

export function byMonth(txs, months, pred = (t) => t.type === 'expense') {
  const m = new Map(months.map((x) => [x, 0]));
  for (const t of txs) {
    const k = monthOf(t.date);
    if (m.has(k) && pred(t)) m.set(k, round2(m.get(k) + t.amount));
  }
  return months.map((k) => ({ month: k, value: m.get(k) }));
}

// Деньги на конец каждого дня (сумма по всем счетам).
export function netWorthSeries(config, txs, from, to) {
  const op = config.opening || { balances: {} };
  const R = isMulti(config) ? lastRates(config, txs) : null;
  let v = Object.entries(op.balances || {}).reduce((s, [id, x]) => s + x * (R ? R[accCur(config, id)] || 1 : 1), 0);
  const delta = new Map();
  for (const t of txs) {
    if (op.date && t.date < op.date) continue;
    const d = t.type === 'income' ? t.amount : t.type === 'expense' ? -t.amount : t.type === 'adjust' ? t.delta : t.type === 'debt' ? (t.dir === 'give' ? -t.amount : t.amount) : 0;
    if (d) delta.set(t.date, (delta.get(t.date) || 0) + d);
  }
  const start = op.date && op.date > from ? op.date : from;
  for (const [d, x] of delta) if (d < start) v += x;
  const out = [];
  for (const d of daysBetween(start, to)) {
    v += delta.get(d) || 0;
    out.push({ date: d, value: round2(v) });
  }
  return out;
}

// Среднее по дням недели (пн=0 … вс=6).
export function byWeekday(txs, from, to) {
  const days = daysBetween(from, to);
  const cnt = Array(7).fill(0), sum = Array(7).fill(0);
  const wd = (d) => (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7;
  for (const d of days) cnt[wd(d)]++;
  for (const t of txs) if (t.type === 'expense' && inRange(t, from, to)) sum[wd(t.date)] += t.amount;
  return sum.map((s, i) => ({ wd: i, total: round2(s), avg: cnt[i] ? round2(s / cnt[i]) : 0 }));
}

export function topTx(txs, from, to, n = 10) {
  return txs.filter((t) => t.type === 'expense' && inRange(t, from, to)).sort((a, b) => b.amount - a.amount).slice(0, n);
}

export const normPlace = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]+/gi, ' ').replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim();

export function topPlaces(txs, from, to, n = 10) {
  const m = new Map();
  for (const t of txs) {
    if (t.type !== 'expense' || !inRange(t, from, to) || !t.note) continue;
    const k = normPlace(t.note);
    if (!k) continue;
    const x = m.get(k) || { name: t.note.trim(), key: k, total: 0, count: 0 };
    x.total = round2(x.total + t.amount);
    x.count++;
    m.set(k, x);
  }
  return [...m.values()].sort((a, b) => b.total - a.total).slice(0, n);
}

export const pctDelta = (cur, prev) => {
  if (!(prev > 0)) return null;
  const d = Math.round(((cur - prev) / prev) * 100);
  return d === 0 ? null : d;
};

export function categoryCompare(config, txs, from, to) {
  const [pf, pt] = prevRange(from, to);
  const prev = new Map(spendByCategory(config, txs, pf, pt).map((x) => [x.id, x.value]));
  return spendByCategory(config, txs, from, to).map((x) => ({ ...x, prev: prev.get(x.id) || 0, delta: pctDelta(x.value, prev.get(x.id) || 0) }));
}

// Прогноз трат текущего месяца по темпу.
export function monthForecast(txs, at = today()) {
  const from = at.slice(0, 8) + '01';
  const dim = new Date(Date.UTC(+at.slice(0, 4), +at.slice(5, 7), 0)).getUTCDate();
  const passed = +at.slice(8, 10);
  const spent = totals(txs, from, at).expense;
  return { spent, passed, dim, projected: round2((spent / passed) * dim) };
}

// ================= Бюджет и планы =================

// Состояние конвертов на период: потрачено, лимит, на сколько дней хватит.
export function envelopeStatus(config, txs, at = today()) {
  const R = compute(config, txs);
  const ps = periodStart(config, txs, at);
  const len = config.period_days || 15;
  const pEnd = addDays(ps, len - 1);
  const elapsed = Math.max(1, daysBetween(ps, at).length);
  const out = {};
  for (const e of config.envelopes) {
    let spent = 0, spent30 = 0;
    for (const t of txs) {
      if (t.type !== 'expense' || envelopeForExpense(config, t) !== e.id) continue;
      if (t.date >= ps && t.date <= at) spent += t.amount;
      if (t.date > addDays(at, -30) && t.date <= at) spent30 += t.amount;
    }
    const daily = elapsed >= 3 ? spent / elapsed : spent30 / 30;
    const bal = R.budget[e.id] || 0;
    const lastsDays = daily > 0 && bal > 0 ? Math.floor(bal / daily) : null;
    const until = lastsDays != null ? addDays(at, lastsDays) : null;
    out[e.id] = {
      balance: bal,
      spent: round2(spent),
      limit: e.limit || null,
      daily: round2(daily),
      until,
      short: e.type === 'period' && until != null && until < pEnd,
      over: e.limit ? spent > e.limit : false,
    };
  }
  return { periodStart: ps, periodEnd: pEnd, env: out };
}

// Прогноз денег на N месяцев вперёд по средним полных месяцев.
export function forecast(config, txs, n = 3, at = today()) {
  const start = config.opening?.date || '0000-00-00';
  const cur = monthOf(at);
  const full = monthsBack(4, at).filter((m) => m < cur && m >= monthOf(start) && (m > monthOf(start) || start.slice(8) === '01'));
  const R = compute(config, txs);
  let inc, exp, basis;
  if (full.length) {
    const by = (pred) => byMonth(txs, full, pred).reduce((s, x) => s + x.value, 0) / full.length;
    inc = by((t) => t.type === 'income');
    exp = by((t) => t.type === 'expense' && !t.prepay);
    basis = `${full.length} ${full.length === 1 ? 'полный месяц' : 'полных месяца'}`;
  } else {
    const days = Math.max(1, daysBetween(start > at ? at : start, at).length);
    const t = totals(txs.filter((x) => !x.prepay), start, at);
    inc = (t.income / days) * 30.4;
    exp = (t.expense / days) * 30.4;
    basis = `${days} дн. учёта — прогноз грубый`;
  }
  // проценты по накопительным: при текущих остатках
  const intr = config.accounts.reduce((sum, acc) => {
    if (acc.archived || !(acc.rate || isTiered(acc)) || !acc.accrual) return sum;
    return sum + (Math.max(0, R.money[acc.id] || 0) * makeRateFn(config, txs, acc)(at)) / 100 / 12;
  }, 0);
  if (!txs.some((t) => t.src === 'auto' || (t.type === 'income' && t.category === interestCategory(config)))) inc += intr;
  const rows = [];
  let bal = R.total;
  let y = +at.slice(0, 4), m = +at.slice(5, 7);
  for (let k = 0; k < n; k++) {
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const frac = k === 0 ? (dim - +at.slice(8, 10)) / dim : 1;
    bal += (inc - exp) * frac;
    rows.push({ month: `${y}-${String(m).padStart(2, '0')}`, income: round2(inc * frac), expense: round2(exp * frac), balance: round2(bal) });
    m += 1;
    if (m === 13) { m = 1; y += 1; }
  }
  return { rows, basis, income: round2(inc), expense: round2(exp), interest: round2(intr) };
}

// Когда соберётся цель при текущем темпе (по изменению конверта за 90 дней).
export function goalEta(config, txs, env, at = today()) {
  if (!env.target) return null;
  const now = compute(config, txs).budget[env.id] || 0;
  const left = env.target - now;
  if (left <= 0) return { done: true };
  const from = addDays(at, -90);
  const start = config.opening?.date && config.opening.date > from ? config.opening.date : from;
  const before = start === config.opening?.date ? 0 + (config.opening.balances?.[env.account] && config.accounts.find((a) => a.id === env.account)?.default_envelope === env.id ? config.opening.balances[env.account] : 0) : compute(config, txs, { until: addDays(start, -1) }).budget[env.id] || 0;
  const days = Math.max(1, daysBetween(start, at).length);
  const perMonth = ((now - before) / days) * 30.4;
  if (perMonth <= 0) return { perMonth: 0, eta: null };
  return { perMonth: round2(perMonth), eta: addDays(at, Math.ceil((left / perMonth) * 30.4)) };
}

// Ближайшие обязательные платежи: регулярные + кредиты.
export function upcoming(config, txs, days = 14, at = today()) {
  const end = addDays(at, days);
  const out = [];
  const dateIn = (ym, day) => {
    const dim = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
    return `${ym}-${String(Math.min(day, dim)).padStart(2, '0')}`;
  };
  const months = monthsInRange(addDays(at, -31), end);
  for (const r of config.recurring || []) {
    if (r.archived) continue;
    for (const ym of months) {
      const d = dateIn(ym, r.day);
      if (d > end) continue;
      const paid = txs.some((t) => t.type === 'expense' && t.category === r.category && Math.abs(daysBetween(d < t.date ? d : t.date, d < t.date ? t.date : d).length - 1) <= 5 && Math.abs(t.amount - r.amount) <= Math.max(50, r.amount * 0.15) && (!r.match || normPlace(t.note).includes(normPlace(r.match))));
      if (d < at && paid) continue;
      if (d < addDays(at, -5)) continue;
      out.push({ date: d, name: r.name, amount: r.amount, kind: 'recurring', id: r.id, paid, overdue: d < at && !paid });
    }
  }
  for (const l of (config.loans || []).filter((x) => !x.archived)) {
    const c = loanCalc(config, l, txs);
    if (c.next && c.next.date <= end && c.balance > 0) out.push({ date: c.next.date, name: l.name, amount: c.next.amount, kind: 'loan', id: l.id, overdue: c.next.date < at });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// Поиск повторяющихся трат: одна категория+место, ≥2 разных месяца, похожая сумма и число.
export function detectRecurring(config, txs) {
  const g = new Map();
  const loanCats = new Set(config.categories.filter((c) => c.loan || c.id === 'loan').map((c) => c.id));
  for (const t of txs) {
    if (t.type !== 'expense' || t.prepay || loanCats.has(t.category)) continue;
    const k = `${t.category}|${normPlace(t.note)}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(t);
  }
  const have = new Set((config.recurring || []).map((r) => `${r.category}|${normPlace(r.match || '')}`));
  const out = [];
  for (const [k, list] of g) {
    if (have.has(k)) continue;
    const byM = new Map();
    for (const t of list) if (!byM.has(monthOf(t.date))) byM.set(monthOf(t.date), t);
    if (byM.size < 2) continue;
    const xs = [...byM.values()];
    const amts = xs.map((t) => t.amount), days = xs.map((t) => +t.date.slice(8));
    const avg = amts.reduce((s, v) => s + v, 0) / amts.length;
    if (amts.some((a) => Math.abs(a - avg) > avg * 0.15)) continue;
    const dAvg = days.reduce((s, v) => s + v, 0) / days.length;
    if (days.some((d) => Math.abs(d - dAvg) > 4)) continue;
    const cat = config.categories.find((c) => c.id === xs[0].category);
    out.push({ name: xs[0].note || cat?.name || '?', match: xs[0].note || '', category: xs[0].category, amount: round2(avg), day: Math.round(dAvg), months: byM.size });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

// ================= Ввод =================

// Подбор категории по комментарию: сначала правила из config.rules, потом история операций.
export function guessCategory(config, txs, note, kind = 'out') {
  const n = normPlace(note);
  if (!n) return null;
  const ok = (id) => config.categories.some((c) => c.id === id && c.kind === kind && !c.archived);
  for (const r of config.rules || []) {
    const m = normPlace(r.match);
    if (m && n.includes(m) && ok(r.category)) return { category: r.category, account: r.account, how: 'rule' };
  }
  const type = kind === 'in' ? 'income' : 'expense';
  const hist = sortTx(txs).reverse().find((t) => t.type === type && t.category && normPlace(t.note) === n && ok(t.category));
  if (hist) return { category: hist.category, how: 'history' };
  const part = sortTx(txs).reverse().find((t) => t.type === type && t.category && normPlace(t.note) && (normPlace(t.note).startsWith(n) || n.startsWith(normPlace(t.note))) && ok(t.category));
  return part ? { category: part.category, how: 'history' } : null;
}

export function parseTags(s) {
  return [...new Set(String(s || '').split(/[\s,]+/).map((x) => x.replace(/^#+/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 10);
}

export function spendByTag(txs, from, to) {
  const m = new Map();
  for (const t of txs) {
    if (t.type !== 'expense' || !inRange(t, from, to)) continue;
    for (const g of t.tags || []) m.set(g, round2((m.get(g) || 0) + t.amount));
  }
  return [...m.entries()].map(([id, value]) => ({ id, name: '#' + id, value })).sort((a, b) => b.value - a.value);
}

// ================= Проценты по накопительным счетам =================
// account: { rate (% годовых), accrual: 'daily' | 'min', payout: 'daily' | 'monthly', payout_day, interest_from?, interest_auto? }
// daily — проценты на остаток каждого дня; min — на наименьший остаток на начало дня за расчётный период.
// payout daily — выплата каждый день (капитализация), в учёт пишется одной суммой за месяц;
// payout monthly — выплата в payout_day, расчётный период — от прошлой выплаты до дня перед этой.

export const interestCategory = (config) => (config.categories.find((c) => c.interest && !c.archived) || config.categories.find((c) => c.id === 'interest'))?.id;

const daysInYear = (d) => {
  const y = +d.slice(0, 4);
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365;
};

// Остаток счёта на конец каждого дня.
export function accountBalances(config, txs, accId, from, to) {
  const op = config.opening || { balances: {} };
  let v = (op.date && op.date <= from) || !op.date ? op.balances?.[accId] || 0 : 0;
  const delta = new Map();
  const add = (d, x) => delta.set(d, (delta.get(d) || 0) + x);
  for (const t of txs) {
    if (op.date && t.date < op.date) continue;
    if (t.type === 'income' && t.account === accId) add(t.date, t.amount);
    else if (t.type === 'expense' && t.account === accId) add(t.date, -t.amount);
    else if (t.type === 'adjust' && t.account === accId) add(t.date, t.delta);
    else if (t.type === 'transfer') {
      if (t.account === accId) add(t.date, -t.amount);
      if (t.to === accId) add(t.date, t.amount);
    }
  }
  if (op.date && op.date > from) {
    // входящий остаток считаем лежащим на счёте уже на начало дня старта
    add(addDays(op.date, -1), op.balances?.[accId] || 0);
  }
  for (const [d, x] of delta) if (d < from) v += x;
  const out = new Map();
  for (const d of daysBetween(from, to)) {
    v = round2(v + (delta.get(d) || 0));
    out.set(d, v);
  }
  return out;
}

function payoutDates(acc, from, to) {
  // даты выплат, попадающие в (from, to]
  const out = [];
  if (acc.payout === 'daily') {
    // для учёта: одна запись в последний день месяца
    for (const m of monthsInRange(from, to)) {
      const end = `${m}-${String(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate()).padStart(2, '0')}`;
      if (end > from && end <= to) out.push(end);
    }
    return out;
  }
  const day = acc.payout_day;
  if (!day) return out;
  for (const m of monthsInRange(from, addDays(to, 31))) {
    const dim = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
    const d = `${m}-${String(Math.min(day, dim)).padStart(2, '0')}`;
    if (d > from && d <= to) out.push(d);
  }
  return out;
}

// ---------- ступени ставки от трат за месяц ----------
// acc.tiered = true, acc.tiers = [{ from: 0, rate: 8 }, { from: 20000, rate: 9 }, ...],
// acc.tier_accounts — траты каких счетов считаются (по умолчанию все карты), acc.tier_basis: 'same' | 'prev' — траты этого или прошлого месяца.
export const DEFAULT_TIERS = [{ from: 0, rate: 8 }, { from: 20000, rate: 9 }, { from: 50000, rate: 12 }];

export function tierSpend(config, txs, acc, ym) {
  const accs = new Set(acc.tier_accounts?.length ? acc.tier_accounts : config.accounts.filter((a) => a.kind === 'card').map((a) => a.id));
  const loanCats = new Set(config.categories.filter((c) => c.loan || c.id === 'loan').map((c) => c.id));
  let s = 0;
  for (const t of txs) if (t.type === 'expense' && monthOf(t.date) === ym && accs.has(t.account) && !loanCats.has(t.category) && !t.prepay) s += t.amount;
  return round2(s);
}

const prevMonth = (ym) => {
  let y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1;
  if (m === 0) { m = 12; y -= 1; }
  return `${y}-${String(m).padStart(2, '0')}`;
};

function tierFor(tiers, spend) {
  const list = [...tiers].sort((a, b) => a.from - b.from);
  let cur = list[0], next = null;
  for (const t of list) if (spend >= t.from) cur = t;
  next = list.find((t) => t.from > spend) || null;
  return { cur, next };
}

export const isTiered = (acc) => !!(acc.tiered && acc.tiers?.length);

// Ставка, % годовых, действующая в день date.
export function makeRateFn(config, txs, acc) {
  if (!isTiered(acc)) return () => acc.rate || 0;
  const memo = new Map();
  return (date) => {
    const ym = acc.tier_basis === 'prev' ? prevMonth(monthOf(date)) : monthOf(date);
    if (!memo.has(ym)) memo.set(ym, tierFor(acc.tiers, tierSpend(config, txs, acc, ym)).cur.rate);
    return memo.get(ym);
  };
}

export function tierStatus(config, txs, acc, at = today()) {
  if (!isTiered(acc)) return null;
  const ym = acc.tier_basis === 'prev' ? prevMonth(monthOf(at)) : monthOf(at);
  const spend = tierSpend(config, txs, acc, ym);
  const { cur, next } = tierFor(acc.tiers, spend);
  return { ym, spend, rate: cur.rate, next: next ? { from: next.from, rate: next.rate, left: round2(next.from - spend) } : null };
}

// Проценты за отрезок [a, b] (включительно) по остаткам bal.
function periodInterest(acc, bal, a, b, prevEnd, rateFn = () => acc.rate || 0) {
  if (a > b) return { amount: 0, base: 0 };
  const days = daysBetween(a, b);
  if (!days.some((d) => rateFn(d) > 0)) return { amount: 0, base: 0 };
  if (acc.accrual === 'min') {
    // остаток на начало дня = остаток на конец предыдущего
    let min = Infinity, prev = prevEnd;
    for (const d of days) {
      min = Math.min(min, prev ?? bal.get(d) ?? 0);
      prev = bal.get(d);
    }
    min = Math.max(0, min === Infinity ? 0 : min);
    const k = days.reduce((s, d) => s + rateFn(d) / 100 / daysInYear(d), 0);
    return { amount: round2(min * k), base: min };
  }
  // ежедневный остаток; при ежедневной выплате — с капитализацией внутри периода
  let sum = 0;
  for (const d of days) {
    const base = Math.max(0, (bal.get(d) ?? 0) + (acc.payout === 'daily' ? sum : 0));
    const v = (base * rateFn(d)) / 100 / daysInYear(d);
    sum += acc.payout === 'daily' ? round2(v) : v; // ежедневная выплата — каждый день округляется до копейки
  }
  return { amount: round2(sum), base: null };
}

export function interestCalc(config, txs, acc, at = today()) {
  if (!(acc.rate || isTiered(acc)) || !acc.accrual) return null;
  const rateFn = makeRateFn(config, txs, acc);
  const start0 = [acc.interest_from, config.opening?.date].filter(Boolean).sort().pop() || at;
  if (start0 > at) return null;
  const bal = accountBalances(config, txs, acc.id, addDays(start0, -1), addDays(at, 400));
  const cat = interestCategory(config);
  const recorded = txs.filter((t) => t.type === 'income' && t.account === acc.id && t.category === cat);
  const periods = [];
  let a = start0;
  const pays = payoutDates(acc, start0, at);
  for (const p of pays) {
    const end = acc.payout === 'daily' ? p : addDays(p, -1);
    const { amount, base } = periodInterest(acc, bal, a, end, bal.get(addDays(a, -1)), rateFn);
    const rec = recorded.find((t) => t.date >= addDays(p, -3) && t.date <= addDays(p, 5));
    periods.push({ from: a, to: end, payout: acc.payout === 'daily' ? p : p, amount, base, recorded: !!rec, txId: rec?.id });
    a = acc.payout === 'daily' ? addDays(p, 1) : p;
  }
  // текущий период: начислено к сегодняшнему дню
  const cur = periodInterest(acc, bal, a, at, bal.get(addDays(a, -1)), rateFn);
  const next = payoutDates(acc, at, addDays(at, 62))[0] || null;
  const curBal = bal.get(at) ?? 0;
  const r = rateFn(at) / 100;
  return {
    rate: rateFn(at),
    tier: tierStatus(config, txs, acc, at),
    periods,
    current: { from: a, accrued: cur.amount, minBase: cur.base },
    nextPayout: next,
    perMonth: round2((Math.max(0, curBal) * r) / 12),
    perYear: round2(Math.max(0, curBal) * (acc.payout === 'daily' ? (1 + r / 365) ** 365 - 1 : (1 + r / 12) ** 12 - 1)),
    needsDay: acc.payout !== 'daily' && !acc.payout_day,
  };
}

// Как учитывать проценты: 'statement' — только оценка, факт из выписки; 'ask' — предлагать записать; 'auto' — записывать сами.
export const interestMode = (acc) => acc.interest_mode || (acc.interest_auto ? 'auto' : 'ask');

// Неучтённые выплаты процентов по всем счетам → готовые операции.
export function pendingInterest(config, txs, at = today()) {
  const cat = interestCategory(config);
  if (!cat) return [];
  const out = [];
  for (const acc of config.accounts) {
    if (acc.archived) continue;
    if (interestMode(acc) === 'statement') continue;
    const c = interestCalc(config, txs, acc, at);
    if (!c) continue;
    for (const p of c.periods) {
      if (p.recorded || p.amount < 0.01) continue;
      out.push({ account: acc.id, auto: interestMode(acc) === 'auto', date: p.payout, amount: p.amount, from: p.from, to: p.to });
    }
  }
  return out;
}
