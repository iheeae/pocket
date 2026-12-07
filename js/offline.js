// Офлайн: зашифрованный кэш данных и очередь операций, записанных без сети.
// Ключ шифрования выводится из токена (HKDF) — он есть только после ввода PIN; без PIN кэш не прочитать.
// В очередь попадают только операции (добавить, изменить, удалить). Настройки и планы без сети не меняются.

const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function keyFrom(token, repoId) {
  const base = await crypto.subtle.importKey('raw', enc.encode(token), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(`pocket:${repoId}`), info: enc.encode('offline-cache-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function put(name, key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  try {
    localStorage.setItem(name, JSON.stringify({ iv: toB64(iv), ct: toB64(ct) }));
    return true;
  } catch {
    return false; // место в браузере кончилось — работаем без кэша
  }
}

async function get(name, key) {
  try {
    const b = JSON.parse(localStorage.getItem(name) || 'null');
    if (!b) return null;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(b.iv) }, key, fromB64(b.ct));
    return JSON.parse(dec.decode(pt));
  } catch {
    return null;
  }
}

const cacheName = (id) => `pocket.cache.${id}`;
const queueName = (id) => `pocket.queue.${id}`;

export const saveCache = (id, key, data) => put(cacheName(id), key, { ...data, ts: new Date().toISOString() });
export const loadCache = (id, key) => get(cacheName(id), key);
export const loadQueue = async (id, key) => (await get(queueName(id), key)) || [];
export const saveQueue = (id, key, q) => (q.length ? put(queueName(id), key, q) : (localStorage.removeItem(queueName(id)), true));

// ошибка сети, а не ответ GitHub
export const isNet = (e) => !navigator.onLine || (e instanceof TypeError && /fetch|network|load/i.test(e.message));

// применить операции очереди к массиву операций месяца
export function applyOps(tx, ops) {
  let out = [...(tx || [])];
  for (const o of ops) {
    if (o.op === 'put') {
      const i = out.findIndex((t) => t.id === o.tx.id);
      if (i >= 0) out[i] = o.tx;
      else out.push(o.tx);
    } else if (o.op === 'del') out = out.filter((t) => t.id !== o.id);
  }
  return out;
}
