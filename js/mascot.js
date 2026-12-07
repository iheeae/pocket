// Буся — маскот «Кармана». Анимации — спрайты по состояниям (mascot/busya-<state>.webp), кадры разной длительности.
// Выключается в настройках (хранится в этом браузере). При «без анимаций» показывается неподвижный первый кадр.

const META = {"w": 118, "h": 160, "states": {"idle": {"n": 6, "dur": [280, 110, 110, 140, 140, 320]}, "hello": {"n": 4, "dur": [140, 140, 140, 280]}, "runR": {"n": 8, "dur": [120, 120, 120, 120, 120, 120, 120, 220]}, "runL": {"n": 8, "dur": [120, 120, 120, 120, 120, 120, 120, 220]}, "jump": {"n": 5, "dur": [140, 140, 140, 140, 280]}, "fail": {"n": 8, "dur": [140, 140, 140, 140, 140, 140, 140, 240]}, "wait": {"n": 6, "dur": [150, 150, 150, 150, 150, 260]}, "work": {"n": 6, "dur": [120, 120, 120, 120, 120, 220]}, "check": {"n": 6, "dur": [150, 150, 150, 150, 150, 280]}, "look": {"n": 16, "dur": [150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150]}}};
const BASE = './mascot/';
const motionOn = () => {
  const m = localStorage.getItem('pocket.motion') || 'auto';
  return m === 'on' || (m === 'auto' && !matchMedia('(prefers-reduced-motion: reduce)').matches);
};
export const enabled = () => localStorage.getItem('pocket.busya') !== 'off';
export const setEnabled = (on) => localStorage.setItem('pocket.busya', on ? 'on' : 'off');

const loaded = new Map();
function preload(state) {
  if (!loaded.has(state)) {
    const img = new Image();
    img.src = `${BASE}busya-${state}.webp`;
    loaded.set(state, img.decode?.().catch(() => {}) || Promise.resolve());
  }
  return loaded.get(state);
}

// Проигрыватель на элементе: play('idle') — по кругу, play('jump', { loop: false, then: 'idle' }) — один раз.
export class Busya {
  constructor(el) {
    this.el = el;
    el.classList.add('busya');
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', 'Буся');
    this.timer = null;
  }

  async play(state, { loop = true, then = null } = {}) {
    clearTimeout(this.timer);
    const st = META.states[state];
    if (!st) return;
    this.state = state;
    await preload(state);
    if (this.state !== state) return;
    this.el.style.backgroundImage = `url("${BASE}busya-${state}.webp")`;
    this.el.style.backgroundSize = `${st.n * 100}% 100%`;
    if (!motionOn()) return this.frame(state, 0);
    let i = 0;
    const step = () => {
      if (this.state !== state || !this.el.isConnected) return;
      this.frame(state, i);
      const d = st.dur[i];
      i += 1;
      if (i >= st.n) {
        if (!loop) {
          this.timer = setTimeout(() => (then ? this.play(then) : this.el.dispatchEvent(new Event('busya-end'))), d);
          return;
        }
        i = 0;
      }
      this.timer = setTimeout(step, d);
    };
    step();
  }

  frame(state, i) {
    const n = META.states[state].n;
    this.el.style.backgroundPosition = `${n > 1 ? (i / (n - 1)) * 100 : 0}% 0`;
  }

  // взгляд на точку экрана: 16 направлений, кадр 0 — вверх, дальше по часовой
  lookAt(x, y) {
    if (!motionOn()) return;
    clearTimeout(this.timer);
    const st = META.states.look;
    const r = this.el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height * 0.32;
    const ang = (Math.atan2(y - cy, x - cx) * 180) / Math.PI + 90; // 0 — вверх
    const i = ((Math.round(ang / 22.5) % 16) + 16) % 16;
    if (this.state !== 'look') {
      this.state = 'look';
      preload('look').then(() => {
        this.el.style.backgroundImage = `url("${BASE}busya-look.webp")`;
        this.el.style.backgroundSize = `${st.n * 100}% 100%`;
        this.frame('look', this.lookI ?? i);
      });
    }
    this.lookI = i;
    this.frame('look', i);
    this.timer = setTimeout(() => this.play('idle'), 2500);
  }

  stop() {
    clearTimeout(this.timer);
    this.state = null;
  }
}

export function make(cls = '', state = 'idle', opts) {
  const el = document.createElement('span');
  if (cls) el.className = cls;
  const b = new Busya(el);
  if (enabled()) b.play(state, opts);
  else el.hidden = true;
  el._busya = b;
  return el;
}

// Буся в углу: короткая реакция на событие и исчезает
let corner = null;
export function react(state) {
  if (!enabled()) return;
  if (!corner) {
    corner = make('busya-corner', state, { loop: false });
    document.body.appendChild(corner);
  }
  const b = corner._busya;
  corner.classList.remove('hide');
  corner.classList.add('show');
  b.play(state, { loop: false });
  clearTimeout(corner._t);
  corner._t = setTimeout(() => {
    corner.classList.remove('show');
    corner.classList.add('hide');
  }, Math.max(1600, META.states[state].dur.reduce((s, v) => s + v, 0) + 700));
}

// пробежка через экран (например, когда пришёл доход)
export function runAcross() {
  if (!enabled() || !motionOn()) return react('jump');
  if (corner) {
    clearTimeout(corner._t);
    corner.classList.remove('show');
    corner.classList.add('hide');
  }
  const el = make('busya-run', 'runR');
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

// Оживить все места [data-busya] на странице (и всё, что появится потом)
function hydrate(root) {
  const list = root.matches?.('[data-busya]') ? [root] : root.querySelectorAll?.('[data-busya]') || [];
  for (const el of list) {
    if (el._busya || !enabled()) continue;
    const b = new Busya(el);
    el._busya = b;
    const then = el.dataset.busyaThen;
    b.play(el.dataset.busya, then ? { loop: false, then } : {});
  }
}
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) hydrate(n);
}).observe(document.documentElement, { childList: true, subtree: true });

// реакции на всплывающие сообщения: ошибка — грустит, сохранение — подпрыгивает
const OK_RE = /^(Добавлено|Сохранено|Записано|Перевод записан|Операция записана|Изменение отменено|Отменено|График сохранён|Вид отчёта сохранён|Восстановлено|Проценты записаны|Готово)/;
const toastEl = document.getElementById('toast');
if (toastEl) {
  new MutationObserver(() => {
    if (!toastEl.classList.contains('show')) return;
    if (toastEl.classList.contains('err')) react('fail');
    else if (OK_RE.test(toastEl.textContent)) react('jump');
  }).observe(toastEl, { attributes: true, attributeFilter: ['class'] });
}

// экран входа: Буся следит за курсором или пальцем
addEventListener('pointermove', (e) => {
  const el = document.querySelector('.lock-busya');
  if (el?._busya && el._busya.state !== 'work' && el._busya.state !== 'fail' && el._busya.state !== 'hello') el._busya.lookAt(e.clientX, e.clientY);
}, { passive: true });
