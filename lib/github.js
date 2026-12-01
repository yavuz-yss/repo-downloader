// GitHub REST client for the browser (api.github.com supports CORS).
const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// Accepts: https://github.com/o/r(.git)(/tree/<ref>), git@github.com:o/r.git, o/r
export function parseRepoUrl(input) {
  const s = input.trim().replace(/\/+$/, '');
  let m = s.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/i);
  if (m) return { owner: m[1], repo: m[2], ref: '' };
  m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/(?:tree|blob|commit)\/([^?#]+))?(?:[?#].*)?$/i);
  if (m) return { owner: m[1], repo: m[2], ref: m[3] ? decodeURIComponent(m[3]) : '' };
  m = s.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (m) return { owner: m[1], repo: m[2], ref: '' };
  return null;
}

export class GitHubClient {
  constructor({ token = '', signal } = {}) {
    this.token = token;
    this.signal = signal;
    this.rateRemaining = null;
    this.rateReset = null;
  }

  async request(path, { accept = 'application/vnd.github+json', raw = false } = {}) {
    const headers = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let res;
    try {
      res = await fetch(API + path, { headers, signal: this.signal, cache: 'no-store' });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new GitHubError(`Network error: ${e.message}`, 0);
    }
    const rem = res.headers.get('x-ratelimit-remaining');
    if (rem !== null) this.rateRemaining = Number(rem);
    const reset = res.headers.get('x-ratelimit-reset');
    if (reset !== null) this.rateReset = new Date(Number(reset) * 1000);

    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch { /* ignore */ }
      if ((res.status === 403 || res.status === 429) && this.rateRemaining === 0) {
        msg = `API rate limit exceeded. Resets at ${this.rateReset?.toLocaleTimeString() ?? '?'}`;
      } else if (res.status === 401) {
        msg = 'Token is invalid or expired.';
      } else if (res.status === 404) {
        msg = 'Not found (private repos need a token / the token has no access to this repo).';
      }
      throw new GitHubError(msg, res.status);
    }
    return raw ? new Uint8Array(await res.arrayBuffer()) : res.json();
  }

  repo(owner, repo) {
    return this.request(`/repos/${enc(owner)}/${enc(repo)}`);
  }

  // Resolves branch / tag / sha to commit + tree.
  async commit(owner, repo, ref) {
    const c = await this.request(`/repos/${enc(owner)}/${enc(repo)}/commits/${encRef(ref)}`);
    return { sha: c.sha, treeSha: c.commit.tree.sha, date: new Date(c.commit.committer?.date || c.commit.author?.date || Date.now()) };
  }

  // Full recursive listing; falls back to per-directory walk when GitHub truncates.
  async tree(owner, repo, treeSha, prefix = '', onDir) {
    const base = `/repos/${enc(owner)}/${enc(repo)}/git/trees/${treeSha}`;
    const t = await this.request(`${base}?recursive=1`);
    if (!t.truncated) return t.tree.map(e => ({ ...e, path: prefix + e.path }));

    onDir?.(prefix || '/');
    const flat = await this.request(base);
    const out = [];
    for (const e of flat.tree) {
      const p = prefix + e.path;
      out.push({ ...e, path: p });
      if (e.type === 'tree') out.push(...await this.tree(owner, repo, e.sha, p + '/', onDir));
    }
    return out;
  }

  blob(owner, repo, sha) {
    return this.request(`/repos/${enc(owner)}/${enc(repo)}/git/blobs/${sha}`, { accept: 'application/vnd.github.raw+json', raw: true });
  }
}

const enc = encodeURIComponent;
const encRef = ref => ref.split('/').map(encodeURIComponent).join('/');
