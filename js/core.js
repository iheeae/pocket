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
export const TX_TYPES = ['expense', 'income', 'transfer', 'alloc', 'adjust'];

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

export function compute(config, txs, { until } = {}) {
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
      case 'transfer':
        addM(t.account, -a);
        addM(t.to, a);
        if (t.budget !== false) {
          addB(t.envelope || defaultEnvelope(config, t.account), -a);
          addB(t.to_envelope || defaultEnvelope(config, t.to), a);
        }
        break;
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

  const total = round2(Object.values(money).reduce((s, v) => s + v, 0));
  return { money, budget, budgetByAcc, gaps, settle: settleTransfers(gaps), total };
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
  const q = (f.q || '').trim().toLowerCase();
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
    if (q && !`${t.note || ''} ${t.category || ''} ${t.amount}`.toLowerCase().includes(q)) return false;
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
    perPeriod = Math.ceil(left / periods);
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
    if (t.type === 'alloc' && (!ix.env.has(t.envelope) || !ix.env.has(t.to_envelope))) errs.push(`${where}: неизвестный конверт`);
    if (t.category && !ix.cat.has(t.category)) errs.push(`${where}: неизвестная категория ${t.category}`);
    if (t.envelope && !ix.env.has(t.envelope)) errs.push(`${where}: неизвестный конверт ${t.envelope}`);
  }
  for (const c of config.categories) if (c.envelope && !ix.env.has(c.envelope)) errs.push(`категория ${c.id}: неизвестный конверт ${c.envelope}`);
  for (const e of config.envelopes) if (!ix.acc.has(e.account)) errs.push(`конверт ${e.id}: неизвестный счёт ${e.account}`);
  return errs;
}

// ---------- формат ----------

export function fmtMoney(v, { sign = false, cents = false } = {}) {
  const n = Number(v) || 0;
  const s = Math.abs(n).toLocaleString('ru-RU', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  const pre = n < 0 ? '−' : sign && n > 0 ? '+' : '';
  return `${pre}${s} ₽`;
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
