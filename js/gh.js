// Мини-клиент GitHub Contents API: чтение/запись JSON-файлов приватного репозитория.
// Запись всегда с sha текущей версии; при конфликте — перечитать и применить изменение заново.

const API = 'https://api.github.com';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64encode(str) {
  const bytes = enc.encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

export class Repo {
  constructor({ owner, repo, branch = 'master', token }) {
    Object.assign(this, { owner, repo, branch });
    this._token = token;
  }

  async req(method, path, body) {
    const res = await fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this._token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch { /* пусто */ }
      throw new ApiError(res.status, msg);
    }
    return res.status === 204 ? {} : res.json();
  }

  check() {
    return this.req('GET', '');
  }

  async branchExists(b) {
    return !!(await this.req('GET', `/branches/${encodeURIComponent(b)}`));
  }

  // ref — ветка или sha коммита (для журнала изменений)
  async getJSON(path, ref = this.branch) {
    const r = await this.req('GET', `/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
    if (!r) return null;
    if (Array.isArray(r) || r.type !== 'file') throw new ApiError(400, `${path}: не файл`);
    let text;
    if (r.content) text = b64decode(r.content);
    else {
      // файл больше 1 МБ — забираем через blobs
      const blob = await this.req('GET', `/git/blobs/${r.sha}`);
      text = b64decode(blob.content);
    }
    return { data: JSON.parse(text), sha: r.sha };
  }

  commits({ page = 1, per = 20 } = {}) {
    return this.req('GET', `/commits?sha=${encodeURIComponent(this.branch)}&per_page=${per}&page=${page}`);
  }

  commit(sha) {
    return this.req('GET', `/commits/${encodeURIComponent(sha)}`);
  }

  async list(dir) {
    const r = await this.req('GET', `/contents/${encodePath(dir)}?ref=${encodeURIComponent(this.branch)}`);
    return Array.isArray(r) ? r.filter((x) => x.type === 'file') : [];
  }

  putJSON(path, data, sha, message) {
    return this.req('PUT', `/contents/${encodePath(path)}`, {
      message,
      branch: this.branch,
      content: b64encode(JSON.stringify(data, null, 2) + '\n'),
      ...(sha ? { sha } : {}),
    });
  }

  putText(path, text, message, sha) {
    return this.req('PUT', `/contents/${encodePath(path)}`, { message, branch: this.branch, content: b64encode(text), ...(sha ? { sha } : {}) });
  }

  async deleteFile(path, message) {
    const cur = await this.req('GET', `/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`);
    if (!cur) return null;
    return this.req('DELETE', `/contents/${encodePath(path)}`, { message, branch: this.branch, sha: cur.sha });
  }

  async exists(path) {
    return !!(await this.req('GET', `/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`));
  }

  // fn получает копию текущих данных (или init) и возвращает новые.
  async mutateJSON(path, fn, message, init) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const cur = await this.getJSON(path);
      const base = structuredClone(cur ? cur.data : init);
      const next = fn(base);
      try {
        const r = await this.putJSON(path, next, cur?.sha, message);
        return { data: next, sha: r.content.sha };
      } catch (e) {
        if (e instanceof ApiError && (e.status === 409 || e.status === 422) && attempt < 3) {
          await new Promise((ok) => setTimeout(ok, 300 * (attempt + 1)));
          continue;
        }
        throw e;
      }
    }
    throw new ApiError(409, 'Не удалось сохранить: файл постоянно меняется');
  }
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}
