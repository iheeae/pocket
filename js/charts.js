// Простые графики без сторонних библиотек: горизонтальные столбцы (HTML) и столбцы по дням (SVG).
// Цвета берутся из CSS-переменных (--series-1, --grid, --text-2), текст — всегда цветом текста.

import { esc } from './ui.js';

// Горизонтальные столбцы: одна серия, отсортировано по убыванию. Ширина ставится после вставки (CSP без inline style).
export function barsHTML(items, fmt, { limit = 7, onClick = 'cat' } = {}) {
  if (!items.length) return '<p class="muted">Трат пока нет.</p>';
  let rows = items;
  if (items.length > limit) {
    const rest = items.slice(limit - 1).reduce((s, x) => s + x.value, 0);
    rows = [...items.slice(0, limit - 1), { id: '', name: 'Остальное', value: rest }];
  }
  const max = Math.max(...rows.map((r) => r.value));
  return `<div class="hbars" role="list">${rows
    .map(
      (r) => `<button class="hbar" role="listitem" ${r.id ? `data-act="${onClick}" data-id="${esc(r.id)}"` : 'disabled'}>
        <span class="hbar-name">${esc(r.name)}</span>
        <span class="hbar-track"><span class="hbar-fill" data-w="${((r.value / max) * 100).toFixed(2)}"></span></span>
        <span class="hbar-val">${fmt(r.value)}${r.delta != null ? `<small class="dl ${r.delta > 0 ? 'bad' : 'good'}">${r.delta > 0 ? '▲' : '▼'}${Math.abs(r.delta)}%</small>` : ''}</span>
      </button>`,
    )
    .join('')}</div>`;
}

// Ширина ставится кадром позже — чтобы полоса плавно «выросла» от нуля.
export function applyWidths(root) {
  const els = [...root.querySelectorAll('[data-w]')];
  requestAnimationFrame(() => requestAnimationFrame(() => {
    els.forEach((el) => {
      el.style.width = `${Math.max(0.5, Math.min(100, +el.dataset.w))}%`;
    });
  }));
}

function niceMax(v) {
  if (v <= 0) return 1000;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

const short = (v) => (v >= 1000 ? `${+(v / 1000).toFixed(v >= 10000 ? 0 : 1)}к` : `${Math.round(v)}`);

// Столбцы по дням. data: [{date, value}]
export function columnsSVG(data, width, height = 150) {
  const padL = 34, padB = 20, padT = 8;
  const w = Math.max(120, width - padL);
  const h = height - padB - padT;
  const max = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const n = data.length || 1;
  const slot = w / n;
  const gap = Math.min(2, slot * 0.2);
  const bw = Math.max(1, Math.min(slot - gap, 28));
  const off = (slot - bw) / 2;
  const r = Math.min(3, bw / 2);
  const y = (v) => padT + h - (v / max) * h;

  const grid = [0, 0.5, 1]
    .map((k) => {
      const gy = y(max * k);
      return `<line x1="${padL}" x2="${padL + w}" y1="${gy}" y2="${gy}" class="grid"/>
        <text x="${padL - 6}" y="${gy + 3.5}" class="axis" text-anchor="end">${short(max * k)}</text>`;
    })
    .join('');

  const bars = data
    .map((d, i) => {
      const x = padL + i * slot + off;
      if (d.value <= 0) return '';
      const top = y(d.value);
      const base = padT + h;
      const hh = base - top;
      const rr = Math.min(r, hh);
      return `<path class="col" data-i="${i}" d="M${x},${base} V${top + rr} Q${x},${top} ${x + rr},${top} H${x + bw - rr} Q${x + bw},${top} ${x + bw},${top + rr} V${base} Z"/>`;
    })
    .join('');

  const step = Math.ceil(n / 6);
  const labels = data
    .map((d, i) =>
      i % step === 0 || i === n - 1
        ? `<text x="${padL + i * slot + slot / 2}" y="${height - 5}" class="axis" text-anchor="middle">${+d.date.slice(8)}.${d.date.slice(5, 7)}</text>`
        : '',
    )
    .join('');

  const hits = data.map((d, i) => `<rect class="hit" data-i="${i}" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${h}"/>`).join('');

  return `<svg class="cols" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Траты по дням">${grid}${bars}${labels}${hits}</svg>`;
}

// Подсказка при наведении/касании. label(i) → html.
export function attachTooltip(box, label) {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  box.appendChild(tip);
  const show = (e) => {
    const t = e.target.closest('[data-i]');
    box.querySelectorAll('.col.on').forEach((c) => c.classList.remove('on'));
    if (!t) { tip.hidden = true; return; }
    const i = +t.dataset.i;
    box.querySelector(`.col[data-i="${i}"]`)?.classList.add('on');
    tip.innerHTML = label(i);
    tip.hidden = false;
    const br = box.getBoundingClientRect();
    const x = (e.clientX ?? br.left) - br.left;
    tip.style.left = `${Math.max(4, Math.min(br.width - tip.offsetWidth - 4, x - tip.offsetWidth / 2))}px`;
    tip.style.top = `0px`;
  };
  box.addEventListener('pointermove', show);
  box.addEventListener('pointerdown', show);
  box.addEventListener('pointerleave', () => {
    tip.hidden = true;
    box.querySelectorAll('.col.on').forEach((c) => c.classList.remove('on'));
  });
}

// ---------- линии ----------
// series: [{ name, cls: 's1'|'s2'|..., dashed, points: [{ x: 'ГГГГ-ММ-ДД', y }] }]
export function lineSVG(series, width, height = 170, { marker } = {}) {
  const padL = 40, padB = 20, padT = 10, padR = 8;
  const all = series.flatMap((s) => s.points);
  if (!all.length) return '<p class="muted">Нет данных.</p>';
  const xs = all.map((p) => Date.parse(p.x));
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  const ymin = Math.min(0, ...all.map((p) => p.y));
  const ymax = niceMax(Math.max(...all.map((p) => p.y)));
  const w = width - padL - padR, h = height - padB - padT;
  const X = (d) => padL + ((Date.parse(d) - x0) / Math.max(1, x1 - x0)) * w;
  const Y = (v) => padT + h - ((v - ymin) / (ymax - ymin || 1)) * h;
  const grid = [0, 0.5, 1].map((k) => {
    const v = ymin + (ymax - ymin) * k;
    return `<line x1="${padL}" x2="${padL + w}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${padL - 6}" y="${Y(v) + 3.5}" class="axis" text-anchor="end">${short(v)}</text>`;
  }).join('');
  // подписи по оси X: начало, середина, конец
  const lbl = (t) => {
    const d = new Date(t).toISOString().slice(0, 10);
    return x1 - x0 > 400 * DAYMS ? `${MONTHS_S[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}` : `${+d.slice(8)}.${d.slice(5, 7)}`;
  };
  const xl = [x0, (x0 + x1) / 2, x1].map((t, k) => `<text x="${padL + (k / 2) * w}" y="${height - 5}" class="axis" text-anchor="${['start', 'middle', 'end'][k]}">${lbl(t)}</text>`).join('');
  const paths = series.map((s) => {
    const d = s.points.map((p, k) => `${k ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
    return `<path class="line ${s.cls || 's1'} ${s.dashed ? 'dash' : ''}" ${s.dashed ? '' : 'pathLength="1"'} d="${d}"/>`;
  }).join('');
  const mk = marker ? `<line class="today" x1="${X(marker)}" x2="${X(marker)}" y1="${padT}" y2="${padT + h}"/>` : '';
  return `<svg class="lines" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" data-x0="${x0}" data-x1="${x1}" data-padl="${padL}" data-w="${w}">${grid}${mk}${paths}${xl}<line class="cross" y1="${padT}" y2="${padT + h}" x1="-10" x2="-10"/><g class="dots"></g></svg>`;
}

const DAYMS = 86400000;
const MONTHS_S = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

// Подсказка-перекрестье: ближайшая точка по X в каждой серии.
export function attachLineTooltip(box, seriesOrFn, fmtY, fmtX) {
  const getS = typeof seriesOrFn === 'function' ? seriesOrFn : () => seriesOrFn;
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  box.appendChild(tip);
  const move = (e) => {
    const svg = box.querySelector('svg.lines');
    if (!svg) return;
    const br = svg.getBoundingClientRect();
    const px = e.clientX - br.left;
    const x0 = +svg.dataset.x0, x1 = +svg.dataset.x1, padL = +svg.dataset.padl, w = +svg.dataset.w;
    const t = x0 + ((px - padL) / w) * (x1 - x0);
    const series = getS();
    const near = series.map((s) => {
      let best = null;
      for (const p of s.points) if (!best || Math.abs(Date.parse(p.x) - t) < Math.abs(Date.parse(best.x) - t)) best = p;
      return { s, p: best };
    }).filter((n) => n.p);
    if (!near.length) return;
    const xd = near[0].p.x;
    const cx = padL + ((Date.parse(xd) - x0) / Math.max(1, x1 - x0)) * w;
    const cross = svg.querySelector('.cross');
    cross.setAttribute('x1', cx);
    cross.setAttribute('x2', cx);
    tip.innerHTML = `<span>${fmtX(xd)}</span>${near.map((n) => `<b><i class="sw ${n.s.cls || 's1'}"></i>${fmtY(n.p.y)}${series.length > 1 ? ` <small>${n.s.name}</small>` : ''}</b>`).join('')}`;
    tip.hidden = false;
    tip.style.left = `${Math.max(4, Math.min(br.width - tip.offsetWidth - 4, px + 10))}px`;
    tip.style.top = '0px';
  };
  box.addEventListener('pointermove', move);
  box.addEventListener('pointerdown', move);
  box.addEventListener('pointerleave', () => {
    tip.hidden = true;
    box.querySelector('.cross')?.setAttribute('x1', -10);
    box.querySelector('.cross')?.setAttribute('x2', -10);
  });
}

// ---------- столбцы с подписями (месяцы и т.п.), до двух серий рядом или стопкой ----------
// rows: [{ label, values: [v1, v2?] }]; opts: { stacked, names }
export function barsSVG(rows, width, height = 170, { stacked = false } = {}) {
  const padL = 40, padB = 20, padT = 8;
  const n = rows.length || 1;
  const k = Math.max(...rows.map((r) => r.values.length), 1);
  const tot = (r) => (stacked ? r.values.reduce((s, v) => s + Math.max(0, v), 0) : Math.max(0, ...r.values));
  const max = niceMax(Math.max(0, ...rows.map(tot)));
  const w = Math.max(100, width - padL), h = height - padB - padT;
  const slot = w / n;
  const groupW = Math.min(slot * 0.8, stacked || k === 1 ? 32 : 44);
  const Y = (v) => padT + h - (v / max) * h;
  const grid = [0, 0.5, 1].map((f) => `<line x1="${padL}" x2="${padL + w}" y1="${Y(max * f)}" y2="${Y(max * f)}" class="grid"/><text x="${padL - 6}" y="${Y(max * f) + 3.5}" class="axis" text-anchor="end">${short(max * f)}</text>`).join('');
  const base = padT + h;
  const bar = (x, top, bw, cls, i, rTop) => {
    const hh = base - top;
    if (hh <= 0.5) return '';
    const rr = rTop ? Math.min(3, bw / 2, hh) : 0;
    return `<path class="col ${cls}" data-i="${i}" d="M${x},${top + hh} V${top + rr} Q${x},${top} ${x + rr},${top} H${x + bw - rr} Q${x + bw},${top} ${x + bw},${top + rr} V${top + hh} Z"/>`;
  };
  const marks = rows.map((r, i) => {
    const gx = padL + i * slot + (slot - groupW) / 2;
    if (stacked) {
      let acc = 0, out = '';
      r.values.forEach((v, j) => {
        if (v <= 0) return;
        const top = Y(acc + v), bottom = Y(acc);
        const last = j === r.values.length - 1 || r.values.slice(j + 1).every((x) => x <= 0);
        // зазор 2px между сегментами
        const gapTop = acc > 0 ? 2 : 0;
        out += `<path class="col s${j + 1}" data-i="${i}" d="${segPath(gx, top, bottom - gapTop, groupW, last)}"/>`;
        acc += v;
      });
      return out;
    }
    const bw = (groupW - (k - 1) * 2) / k;
    return r.values.map((v, j) => bar(gx + j * (bw + 2), Y(Math.max(0, v)), bw, `s${j + 1}`, i, true)).join('');
  }).join('');
  const step = Math.ceil(n / 7);
  const labels = rows.map((r, i) => (i % step === 0 ? `<text x="${padL + i * slot + slot / 2}" y="${height - 5}" class="axis" text-anchor="middle">${r.label}</text>` : '')).join('');
  const hits = rows.map((r, i) => `<rect class="hit" data-i="${i}" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${h}"/>`).join('');
  return `<svg class="cols" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">${grid}${marks}${labels}${hits}</svg>`;
}

function segPath(x, top, bottom, bw, roundTop) {
  const hh = bottom - top;
  if (hh <= 0.5) return '';
  const rr = roundTop ? Math.min(3, bw / 2, hh) : 0;
  return `M${x},${bottom} V${top + rr} Q${x},${top} ${x + rr},${top} H${x + bw - rr} Q${x + bw},${top} ${x + bw},${top + rr} V${bottom} Z`;
}

export function legendHTML(items) {
  return `<div class="legend">${items.map(([cls, name, dashed]) => `<span><i class="sw ${cls} ${dashed ? 'dash' : ''}"></i>${name}</span>`).join('')}</div>`;
}

// Календарь трат: сетка недель, цвет — сумма за день (последовательная шкала одного оттенка).
export function calendarHTML(days, fmt) {
  if (!days.length) return '';
  const max = Math.max(...days.map((d) => d.value), 1);
  const first = new Date(days[0].date + 'T00:00:00Z');
  const lead = (first.getUTCDay() + 6) % 7;
  const cells = [...Array(lead).fill('<span class="cal-cell empty"></span>'), ...days.map((d) => {
    const lvl = d.value <= 0 ? 0 : Math.min(5, 1 + Math.floor((d.value / max) * 4.999));
    return `<span class="cal-cell l${lvl}" title="${d.date}: ${fmt(d.value)}" data-act="day" data-d="${d.date}"><em>${+d.date.slice(8)}</em></span>`;
  })];
  return `<div class="cal-head">${['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((x) => `<span>${x}</span>`).join('')}</div><div class="cal">${cells.join('')}</div>
    <div class="cal-scale"><span>меньше</span>${[0, 1, 2, 3, 4, 5].map((l) => `<i class="cal-cell l${l}"></i>`).join('')}<span>больше</span></div>`;
}
