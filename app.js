import { GitHubClient, GitHubError, parseRepoUrl } from './lib/github.js';
import { buildZip } from './lib/zip.js';
import { buildTarGz } from './lib/tar.js';

const $ = id => document.getElementById(id);
const els = {
  form: $('form'), url: $('url'), ref: $('ref'), token: $('token'), remember: $('remember'),
  formatRadios: [...document.querySelectorAll('input[name=format]')], go: $('go'), cancel: $('cancel'),
  status: $('status'), phase: $('phase'), rate: $('rate'), bar: $('bar'), detail: $('detail'),
  downloads: $('downloads'), error: $('error'),
};

const TOKEN_KEY = 'repo-downloader:token';
const CONCURRENCY = 6;
let controller = null;
let objectUrls = [];

// ---- token persistence (session only) ----
const saved = sessionStorage.getItem(TOKEN_KEY);
if (saved) { els.token.value = saved; els.remember.checked = true; }
els.remember.addEventListener('change', () => {
  if (els.remember.checked && els.token.value) sessionStorage.setItem(TOKEN_KEY, els.token.value);
  else sessionStorage.removeItem(TOKEN_KEY);
});
els.token.addEventListener('input', () => {
  if (els.remember.checked) sessionStorage.setItem(TOKEN_KEY, els.token.value);
});

// ---- prefill from query (?repo=owner/repo&ref=main) — never the token ----
const qs = new URLSearchParams(location.search);
if (qs.get('repo')) els.url.value = qs.get('repo');
if (qs.get('ref')) els.ref.value = qs.get('ref');
// Testing aid: ?force=1 packs public repos in the browser instead of using GitHub's archive link.
const FORCE_BROWSER_PACK = qs.get('force') === '1';

// ---- UI helpers ----
function setPhase(text, value = null, max = 1) {
  els.phase.textContent = text;
  if (value === null) els.bar.removeAttribute('value');
  else { els.bar.max = max || 1; els.bar.value = value; }
}
const setDetail = t => { els.detail.textContent = t; };
function showRate(client) {
  if (client.rateRemaining !== null) els.rate.textContent = `API requests left: ${client.rateRemaining}`;
}
function showError(msg) { els.error.textContent = msg; els.error.hidden = false; }
function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
function addDownload(href, filename, sizeText, auto) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.textContent = `⬇ ${filename} `;
  if (sizeText) { const s = document.createElement('small'); s.textContent = sizeText; a.append(s); }
  els.downloads.append(a);
  if (auto) a.click();
}
function resetUi() {
  objectUrls.forEach(URL.revokeObjectURL);
  objectUrls = [];
  els.downloads.replaceChildren();
  els.error.hidden = true;
  els.rate.textContent = '';
  setDetail('');
  els.status.hidden = false;
}
function busy(on) {
  els.go.disabled = on;
  els.cancel.hidden = !on;
  for (const el of [els.url, els.ref, els.token, ...els.formatRadios]) el.disabled = on;
}

els.cancel.addEventListener('click', () => controller?.abort());

els.form.addEventListener('submit', async ev => {
  ev.preventDefault();
  const parsed = parseRepoUrl(els.url.value);
  if (!parsed) { resetUi(); setPhase('Error', 0); showError('Invalid repository URL. Example: https://github.com/owner/repo'); return; }
  const format = els.formatRadios.find(r => r.checked)?.value ?? 'zip';

  resetUi();
  busy(true);
  controller = new AbortController();
  const client = new GitHubClient({ token: els.token.value.trim(), signal: controller.signal });

  try {
    await run(client, { ...parsed, ref: els.ref.value.trim() || parsed.ref }, format);
  } catch (e) {
    if (e.name === 'AbortError') { setPhase('Cancelled', 0); }
    else { setPhase('Error', 0); showError(e instanceof GitHubError ? e.message : `Unexpected error: ${e.message}`); console.error(e); }
  } finally {
    showRate(client);
    busy(false);
    controller = null;
  }
});

async function run(client, { owner, repo, ref }, format) {
  setPhase('Fetching repository info…');
  const meta = await client.repo(owner, repo);
  showRate(client);
  ref = ref || meta.default_branch;
  const label = `${meta.full_name}@${ref}`;

  // Public: GitHub's own archive links — no API cost, no size limit.
  if (!meta.private && !FORCE_BROWSER_PACK) {
    setPhase(`Public repo — GitHub archive: ${label}`, 1);
    const base = `https://github.com/${meta.full_name}/archive/${ref.split('/').map(encodeURIComponent).join('/')}`;
    addDownload(`${base}.${format}`, `${repo}-${ref.replace(/\//g, '-')}.${format}`, 'github.com', true);
    setDetail("Download started. If it didn't, click the button.");
    return;
  }

  setPhase(`Resolving commit: ${label}`);
  const commit = await client.commit(meta.owner.login, meta.name, ref);

  setPhase('Fetching file tree…');
  const tree = await client.tree(meta.owner.login, meta.name, commit.treeSha, '', dir => setDetail(`Large tree, walking folder by folder: ${dir}`));
  showRate(client);

  const blobs = tree.filter(e => e.type === 'blob');
  const unique = [...new Map(blobs.map(b => [b.sha, b])).values()];
  const totalBytes = unique.reduce((n, b) => n + (b.size || 0), 0);
  if (client.rateRemaining !== null && unique.length > client.rateRemaining) {
    throw new GitHubError(`${unique.length} files need to be downloaded, but only ${client.rateRemaining} API requests remain.` +
      (client.token ? '' : ' Enter a token to raise the limit to 5,000/hour.'), 429);
  }

  // ---- download blobs (deduped by sha) ----
  const data = new Map();
  let done = 0, bytes = 0, idx = 0;
  setPhase(`Downloading files (0/${unique.length})`, 0, unique.length);
  setDetail(`Total ~${fmtBytes(totalBytes)}`);
  const worker = async () => {
    while (idx < unique.length) {
      const b = unique[idx++];
      data.set(b.sha, await client.blob(meta.owner.login, meta.name, b.sha));
      done++; bytes += b.size || 0;
      setPhase(`Downloading files (${done}/${unique.length})`, done, unique.length);
      setDetail(`${fmtBytes(bytes)} / ${fmtBytes(totalBytes)} · ${b.path}`);
      if (done % 25 === 0) showRate(client);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, unique.length) }, worker));
  showRate(client);

  // ---- entries (GitHub archive layout: <repo>-<ref>/...) ----
  const root = `${meta.name}-${ref.replace(/\//g, '-')}`;
  const dec = new TextDecoder();
  const entries = [{ path: root + '/', type: 'dir', mode: 0o755 }];
  for (const e of [...tree].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const path = `${root}/${e.path}`;
    if (e.type === 'tree' || e.type === 'commit') entries.push({ path: path + '/', type: 'dir', mode: 0o755 });
    else if (e.mode === '120000') entries.push({ path, type: 'symlink', mode: 0o777, target: dec.decode(data.get(e.sha)) });
    else entries.push({ path, type: 'file', mode: e.mode === '100755' ? 0o755 : 0o644, data: data.get(e.sha) });
  }

  const opts = { mtime: commit.date, comment: commit.sha, globalComment: commit.sha };
  setPhase(`Building ${format}…`, 0, entries.length);
  const blob = format === 'zip'
    ? await buildZip(entries, { ...opts, onProgress: (i, n) => { if (i % 50 === 0 || i === n) els.bar.value = i; } })
    : await buildTarGz(entries, opts);
  const url = URL.createObjectURL(blob);
  objectUrls.push(url);
  addDownload(url, `${root}.${format}`, fmtBytes(blob.size), true);
  setPhase(`Ready: ${label} (${commit.sha.slice(0, 7)})`, 1);
  setDetail(`${blobs.length} file${blobs.length === 1 ? '' : 's'}, ${fmtBytes(totalBytes)}. If the download didn't start, click the button.`);
}
