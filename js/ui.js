// Мелкие помощники интерфейса.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let toastTimer;
// action: { label, run } — кнопка в тосте (например, «Отменить»)
export function toast(msg, kind = '', action = null) {
  const el = $('#toast');
  el.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-act';
    b.textContent = action.label;
    b.onclick = () => {
      el.className = 'toast';
      action.run();
    };
    el.appendChild(b);
  }
  el.className = `toast show ${kind} ${action ? 'has-act' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast'), kind === 'err' ? 5000 : action ? 6000 : 2500);
}

export function download(name, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// «450+120-50» → 520. Только цифры, точка/запятая, плюс и минус.
export function parseAmount(s) {
  const clean = String(s || '').replace(/\s/g, '').replace(/,/g, '.');
  if (!/^[\d.+-]+$/.test(clean)) return NaN;
  const parts = clean.match(/[+-]?[\d.]+/g);
  if (!parts || parts.join('') !== clean) return NaN;
  return Math.round(parts.reduce((s, p) => s + parseFloat(p), 0) * 100) / 100;
}

export function openSheet(html) {
  const sh = $('#sheet');
  const body = $('#sheet-body');
  body.innerHTML = html;
  body.classList.toggle('sheet-body-anim', sh.hidden);
  sh.hidden = false;
  requestAnimationFrame(() => sh.classList.add('open'));
}

export function closeSheet() {
  const sh = $('#sheet');
  sh.classList.remove('open');
  setTimeout(() => {
    sh.hidden = true;
    $('#sheet-body').innerHTML = '';
  }, 200);
}
