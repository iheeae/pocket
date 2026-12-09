#!/usr/bin/env node
// CLI учёта. Запуск из корня репозитория: node tools/fin.mjs <команда>
//   check                 — проверить config и все операции (код выхода 1 при ошибках)
//   balance               — остатки по счетам и конвертам, расхождения и нужные переводы
//   add <file.json|->     — добавить операции из JSON-массива (src по умолчанию assistant)
//   report <from> <to>    — сводка трат за период
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TX_DIR = path.join(ROOT, 'data/tx');
const ALLOWED = new Set(['id', 'date', 'type', 'amount', 'delta', 'account', 'to', 'category', 'envelope', 'to_envelope', 'budget', 'note', 'src', 'ts', 'q', 'a', 'a_ts', 'ext', 'loan', 'prepay', 'tags', 'group', 'debt', 'dir', 'rate', 'to_amount', 'project']);
const DOT_TYPES = new Set(['expense', 'income', 'transfer', 'debt']);
// внешние ассистенты голосового ввода: «dot» (у владельца этого каркаса) и общий «agent»
const AGENT_SRC = new Set(['dot', 'agent']);

function loadConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/config.json'), 'utf8'));
}

function loadMonths() {
  if (!fs.existsSync(TX_DIR)) return {};
  const out = {};
  for (const f of fs.readdirSync(TX_DIR).sort()) {
    if (!f.endsWith('.json')) continue;
    out[f] = JSON.parse(fs.readFileSync(path.join(TX_DIR, f), 'utf8'));
  }
  return out;
}

function check() {
  const errs = [];
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.error(`data/config.json: ${e.message}`);
    return 1;
  }
  let months = {};
  for (const f of fs.existsSync(TX_DIR) ? fs.readdirSync(TX_DIR) : []) {
    if (!/^\d{4}-\d{2}\.json$/.test(f)) {
      errs.push(`data/tx/${f}: лишний файл (ожидается ГГГГ-ММ.json)`);
      continue;
    }
    try {
      months[f] = JSON.parse(fs.readFileSync(path.join(TX_DIR, f), 'utf8'));
    } catch (e) {
      errs.push(`data/tx/${f}: битый JSON — ${e.message}`);
    }
  }
  const all = [];
  for (const [f, d] of Object.entries(months)) {
    const ym = f.slice(0, 7);
    if (d.month !== ym) errs.push(`data/tx/${f}: поле month = ${d.month}, а должно быть ${ym}`);
    if (!Array.isArray(d.tx)) {
      errs.push(`data/tx/${f}: нет массива tx`);
      continue;
    }
    for (const t of d.tx) {
      const where = `data/tx/${f} → ${t.id || '?'}`;
      if (t.date && C.monthOf(t.date) !== ym) errs.push(`${where}: дата ${t.date} не из месяца ${ym}`);
      for (const k of Object.keys(t)) if (!ALLOWED.has(k)) errs.push(`${where}: неизвестное поле «${k}»`);
      if (AGENT_SRC.has(t.src)) {
        if (!DOT_TYPES.has(t.type)) errs.push(`${where}: ассистент может писать только expense/income/transfer/debt`);
        if (!/^[da]\d{8}[a-z0-9]{6}$/.test(t.id || '')) errs.push(`${where}: id ассистента должен быть вида a20261207ab12cd`);
        // архив проверяем только у свежих записей: старые могли быть сделаны до переноса в архив
        const fresh = t.ts && Date.now() - Date.parse(t.ts) < 3 * 86400000;
        const arch = (list, id) => fresh && config[list].find((x) => x.id === id)?.archived;
        if (arch('categories', t.category)) errs.push(`${where}: категория ${t.category} в архиве`);
        if (arch('accounts', t.account) || arch('accounts', t.to)) errs.push(`${where}: счёт в архиве`);
      }
      const cat = config.categories.find((c) => c.id === t.category);
      if (t.type === 'expense' && cat && cat.kind !== 'out') errs.push(`${where}: категория дохода у расхода`);
      if (t.type === 'income' && cat && cat.kind !== 'in') errs.push(`${where}: категория расхода у дохода`);
      if ((t.type === 'expense' || t.type === 'income') && !t.category) errs.push(`${where}: нет категории`);
      if (t.tags !== undefined && !(Array.isArray(t.tags) && t.tags.every((g) => typeof g === 'string' && g && !g.startsWith('#')))) errs.push(`${where}: tags — массив строк без #`);
      if (t.prepay !== undefined && !['term', 'payment'].includes(t.prepay)) errs.push(`${where}: prepay только term или payment`);
      if (t.loan !== undefined && !(config.loans || []).some((l) => l.id === t.loan)) errs.push(`${where}: неизвестный кредит ${t.loan}`);
      if (typeof t.amount === 'number' && Math.abs(Math.round(t.amount * 100) - t.amount * 100) > 1e-6) errs.push(`${where}: больше двух знаков после точки`);
      all.push(t);
    }
  }
  errs.push(...C.validate(config, all));
  if (errs.length) {
    console.error(`Ошибок: ${errs.length}`);
    for (const e of errs) console.error(' - ' + e);
    return 1;
  }
  console.log(`OK: операций ${all.length}, файлов ${Object.keys(months).length}`);
  return 0;
}

function allTx() {
  return Object.values(loadMonths()).flatMap((d) => d.tx || []);
}

function balance() {
  const config = loadConfig();
  const ix = C.index(config);
  const R = C.compute(config, allTx());
  console.log(`Всего: ${C.fmtMoney(R.total, { cents: true })}\n`);
  for (const a of config.accounts) {
    console.log(`${a.name.padEnd(16)} ${C.fmtMoney(R.money[a.id], { cents: true })}`);
    for (const e of ix.env.values()) {
      if (e.account !== a.id) continue;
      const v = R.budget[e.id] || 0;
      if (e.type === 'unalloc' && !v) continue;
      if (e.id === a.default_envelope && v === R.money[a.id]) continue;
      console.log(`   ${e.name.padEnd(20)} ${C.fmtMoney(v, { cents: true })}`);
    }
  }
  if (R.settle.length) {
    console.log('\nНужно перевести (деньги ≠ конверты):');
    for (const s of R.settle) console.log(`   ${ix.acc.get(s.from).name} → ${ix.acc.get(s.to).name}: ${C.fmtMoney(s.amount, { cents: true })}`);
  }
}

function add(file) {
  const config = loadConfig();
  const raw = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
  const items = [].concat(JSON.parse(raw));
  const byMonth = {};
  for (const it of items) {
    const t = { id: it.id || C.newId(new Date(it.date + 'T12:00:00Z')), src: 'assistant', ts: new Date().toISOString(), ...it };
    (byMonth[C.monthOf(t.date)] ||= []).push(t);
  }
  const months = loadMonths();
  const existing = Object.values(months).flatMap((d) => d.tx || []);
  const errs = C.validate(config, [...existing, ...Object.values(byMonth).flat()]);
  if (errs.length) {
    console.error(errs.join('\n'));
    process.exit(1);
  }
  fs.mkdirSync(TX_DIR, { recursive: true });
  for (const [ym, list] of Object.entries(byMonth)) {
    const f = `${ym}.json`;
    const d = months[f] || { month: ym, tx: [] };
    d.tx = C.sortTx([...d.tx, ...list]);
    fs.writeFileSync(path.join(TX_DIR, f), JSON.stringify(d, null, 2) + '\n');
    console.log(`${f}: +${list.length}`);
  }
}

function report(from, to) {
  const config = loadConfig();
  const tx = allTx();
  const t = C.totals(tx, from, to);
  console.log(`${from} — ${to}: пришло ${C.fmtMoney(t.income)}, потрачено ${C.fmtMoney(t.expense)}, итог ${C.fmtMoney(t.net, { sign: true })}`);
  for (const c of C.spendByCategory(config, tx, from, to)) console.log(`   ${c.name.padEnd(22)} ${C.fmtMoney(c.value)}`);
}

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
  case 'check':
    process.exit(check());
  case 'balance':
    balance();
    break;
  case 'add':
    add(args[0] || '-');
    break;
  case 'report':
    report(args[0] || C.today().slice(0, 8) + '01', args[1] || C.today());
    break;
  default:
    console.log('Команды: check | balance | add <file.json|-> | report [from] [to]');
}
