// Свои выпадающие списки вместо системных: каждый <select> получает кнопку и всплывающий список
// в стиле приложения. Настоящий select остаётся в форме (прозрачный, под кнопкой) — значения,
// события change/input и FormData работают как раньше.

let pop = null; // { el, sel, btn, items, idx }

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function labelOf(sel) {
  const o = sel.options[sel.selectedIndex];
  return o ? o.textContent : '';
}

function sync(sel) {
  const btn = sel._ddBtn;
  if (!btn) return;
  btn.querySelector('.dd-v').textContent = labelOf(sel) || '—';
  btn.disabled = sel.disabled;
}

export function enhance(root = document) {
  const list = root.matches?.('select') ? [root] : root.querySelectorAll?.('select') || [];
  for (const sel of list) {
    if (sel._ddBtn || sel.multiple || sel.size > 1) continue;
    const wrap = document.createElement('span');
    wrap.className = 'dd-wrap';
    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dd';
    btn.setAttribute('aria-haspopup', 'listbox');
    if (sel.getAttribute('aria-label')) btn.setAttribute('aria-label', sel.getAttribute('aria-label'));
    btn.innerHTML = '<span class="dd-v"></span><span class="dd-chev" aria-hidden="true"></span>';
    wrap.appendChild(btn);
    sel.classList.add('dd-native');
    sel.tabIndex = -1;
    sel._ddBtn = btn;
    btn._ddSel = sel;
    sync(sel);
  }
}

function close() {
  if (!pop) return;
  const { el, btn } = pop;
  btn.classList.remove('open');
  btn.setAttribute('aria-expanded', 'false');
  el.classList.remove('show');
  setTimeout(() => el.remove(), 120);
  pop = null;
}

function choose(i) {
  if (!pop) return;
  const { sel, items, btn } = pop;
  const it = items[i];
  if (!it || it.disabled) return;
  const changed = sel.value !== it.value;
  sel.value = it.value;
  sync(sel);
  close();
  btn.focus({ preventScroll: true });
  if (changed) {
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function mark(i) {
  if (!pop) return;
  pop.idx = i;
  pop.el.querySelectorAll('.dd-o').forEach((o) => o.classList.toggle('act', +o.dataset.i === i));
  pop.el.querySelector(`.dd-o[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
}

function open(btn) {
  const sel = btn._ddSel;
  if (!sel || sel.disabled) return;
  close();
  const items = [];
  let html = '';
  const add = (o) => {
    const i = items.length;
    items.push({ value: o.value, disabled: o.disabled });
    html += `<button type="button" role="option" class="dd-o ${o.selected ? 'cur' : ''}" data-i="${i}" ${o.disabled ? 'disabled' : ''} aria-selected="${o.selected}"><span>${esc(o.textContent)}</span>${o.selected ? '<i class="dd-ok" aria-hidden="true"></i>' : ''}</button>`;
  };
  for (const ch of sel.children) {
    if (ch.tagName === 'OPTGROUP') {
      html += `<div class="dd-g">${esc(ch.label)}</div>`;
      for (const o of ch.children) add(o);
    } else add(ch);
  }
  const el = document.createElement('div');
  el.className = 'dd-pop';
  el.setAttribute('role', 'listbox');
  el.innerHTML = html;
  document.body.appendChild(el);
  // позиция: под кнопкой, если не помещается — над ней
  const r = btn.getBoundingClientRect();
  const w = Math.min(Math.max(r.width, 200), innerWidth - 16);
  el.style.minWidth = `${w}px`;
  el.style.maxWidth = `${Math.max(w, Math.min(360, innerWidth - 16))}px`;
  const h = Math.min(el.scrollHeight, innerHeight * 0.5);
  const below = innerHeight - r.bottom - 12;
  const top = below >= Math.min(h, 220) || below > r.top ? r.bottom + 6 : Math.max(8, r.top - 6 - h);
  el.style.maxHeight = `${top > r.top ? Math.max(160, below) : Math.min(h, r.top - 14)}px`;
  el.style.top = `${top}px`;
  el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, r.left))}px`;
  requestAnimationFrame(() => el.classList.add('show'));
  btn.classList.add('open');
  btn.setAttribute('aria-expanded', 'true');
  pop = { el, sel, btn, items, idx: sel.selectedIndex };
  mark(Math.max(0, sel.selectedIndex));
}

document.addEventListener('click', (e) => {
  const o = e.target.closest('.dd-o');
  if (o && pop?.el.contains(o)) {
    e.preventDefault();
    e.stopPropagation();
    return choose(+o.dataset.i);
  }
  const btn = e.target.closest('button.dd');
  if (btn) {
    e.preventDefault();
    e.stopPropagation();
    if (pop?.btn === btn) return close();
    return open(btn);
  }
  if (pop && !pop.el.contains(e.target)) close();
}, true);

// подпись к полю: клик по тексту открывает список
document.addEventListener('click', (e) => {
  const lab = e.target.closest('label');
  if (!lab || e.target.closest('.dd-wrap, input, textarea, .hint')) return;
  const btn = lab.querySelector('button.dd');
  if (btn && !lab.querySelector('input:not([type=hidden]), textarea')) {
    e.preventDefault();
    btn.focus();
    btn.click();
  }
});

document.addEventListener('keydown', (e) => {
  if (pop) {
    const n = pop.items.length;
    let i = pop.idx;
    const step = (d) => {
      for (let k = 0; k < n; k++) {
        i = (i + d + n) % n;
        if (!pop.items[i].disabled) return mark(i);
      }
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); return step(1); }
    if (e.key === 'ArrowUp') { e.preventDefault(); return step(-1); }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return choose(pop.idx); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); const b = pop.btn; close(); return b.focus(); }
    if (e.key.length === 1) {
      const ch = e.key.toLowerCase();
      const opts = [...pop.el.querySelectorAll('.dd-o')];
      const j = opts.findIndex((o, k) => k > pop.idx && o.textContent.trim().toLowerCase().startsWith(ch));
      const k = j >= 0 ? j : opts.findIndex((o) => o.textContent.trim().toLowerCase().startsWith(ch));
      if (k >= 0) mark(k);
    }
    return;
  }
  const btn = e.target.closest?.('button.dd');
  if (btn && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    open(btn);
  }
}, true);

// программная смена значения (например, из тестов или кода) — обновить подпись
document.addEventListener('change', (e) => {
  if (e.target.matches?.('select.dd-native')) sync(e.target);
}, true);

addEventListener('resize', close);
addEventListener('scroll', (e) => {
  if (pop && !pop.el.contains(e.target)) close();
}, true);

// всё, что появляется на странице, получает свои списки
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList?.contains('dd-pop')) enhance(n);
}).observe(document.documentElement, { childList: true, subtree: true });
