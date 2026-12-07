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
        <span class="hbar-val">${fmt(r.value)}</span>
      </button>`,
    )
    .join('')}</div>`;
}

export function applyWidths(root) {
  root.querySelectorAll('[data-w]').forEach((el) => {
    el.style.width = `${Math.max(0.5, Math.min(100, +el.dataset.w))}%`;
  });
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
