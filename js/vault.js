// Хранение токена в браузере: шифрование AES-GCM ключом из PIN (PBKDF2-SHA-256).
// PIN защищает от случайного доступа к устройству. Настоящая защита — узкий токен с коротким сроком,
// который можно отозвать на GitHub.

const KEY = 'pocket.vault.v1';
const ITER = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (u8) => btoa(String.fromCharCode(...u8));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
}

export async function seal(secret, pin, meta) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pin, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(secret)));
  const blob = { v: 1, iter: ITER, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct), meta };
  localStorage.setItem(KEY, JSON.stringify(blob));
  return blob;
}

export async function open(blob, pin) {
  const key = await deriveKey(pin, fromB64(blob.salt));
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(blob.iv) }, key, fromB64(blob.ct));
    return dec.decode(pt);
  } catch {
    throw new Error('Неверный PIN');
  }
}

export function wipe() {
  localStorage.removeItem(KEY);
}

// ---------- несколько хранилищ ----------
// Активное — в KEY; остальные лежат в EXTRA, каждое зашифровано своим PIN. Переключение — обмен местами.
const EXTRA = 'pocket.vaults.extra';

export const label = (blob) => blob?.meta?.label || `${blob?.meta?.owner}/${blob?.meta?.repo}`;

export function extras() {
  try {
    return JSON.parse(localStorage.getItem(EXTRA) || '[]');
  } catch {
    return [];
  }
}

function saveExtras(list) {
  if (list.length) localStorage.setItem(EXTRA, JSON.stringify(list));
  else localStorage.removeItem(EXTRA);
}

// убрать активное хранилище в запас (перед подключением нового)
export function park() {
  const cur = load();
  if (!cur) return;
  saveExtras([...extras().filter((x) => label(x) !== label(cur)), cur]);
  localStorage.removeItem(KEY);
}

// сделать i-е запасное активным, текущее — в запас
export function activate(i) {
  const list = extras();
  const next = list[i];
  if (!next) return null;
  const cur = load();
  list.splice(i, 1);
  if (cur) list.push(cur);
  saveExtras(list);
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function dropExtra(i) {
  const list = extras();
  list.splice(i, 1);
  saveExtras(list);
}

// вернуть последнее запасное, если подключение нового отменили
export function unpark() {
  const list = extras();
  if (load() || !list.length) return false;
  localStorage.setItem(KEY, JSON.stringify(list.pop()));
  saveExtras(list);
  return true;
}
