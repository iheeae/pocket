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

// ================= Кредиты =================
// loan: { id, name, bank, rate (% годовых), payment, pay_day, anchor: {date, balance}, prepay_mode: 'term'|'payment', term_end? 'ГГГГ-ММ' }
// Проценты считаются по дням (остаток × ставка × дней / 365), как в большинстве банков.

const DAY = 86400000;
const dDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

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

// Полный расчёт: факт по записанным платежам + план до погашения.
// opts: { extraMonthly, oneTime: {date, amount}, mode, ignoreFact }
export function loanCalc(config, loan, txs, opts = {}) {
  const r = (loan.rate || 0) / 100;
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
      accrued += (B * r * dDiff(last, to)) / 365;
      last = to;
    }
  };
  const apply = (date, amount, kind, pmode) => {
    accrue(date);
    const interest = Math.min(amount, accrued);
    accrued -= interest;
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
    const next = nextPayDate(d, loan.pay_day || +loan.anchor.date.slice(8));
    if (!oneTimeDone && opts.oneTime.date <= next) {
      const res = apply(opts.oneTime.date, Math.min(opts.oneTime.amount, B + accrued + (B * r * Math.max(0, dDiff(last, opts.oneTime.date))) / 365), 'prepay', opts.mode || loan.prepay_mode || 'term');
      interestFuture += res.interest;
      oneTimeDone = true;
      if (B <= 0.01) break;
    }
    accrue(next);
    const want = P + (opts.extraMonthly || 0);
    const amount = Math.min(want, round2(B + accrued));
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
  let v = Object.values(op.balances || {}).reduce((s, x) => s + x, 0);
  const delta = new Map();
  for (const t of txs) {
    if (op.date && t.date < op.date) continue;
    const d = t.type === 'income' ? t.amount : t.type === 'expense' ? -t.amount : t.type === 'adjust' ? t.delta : 0;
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
