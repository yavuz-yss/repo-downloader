# Repo Downloader

Static web app (GitHub Pages) that downloads a GitHub repository as `.zip` and/or `.tar.gz`.

- **Public repo:** links to GitHub's own archive (`github.com/<owner>/<repo>/archive/<ref>.zip|.tar.gz`).
- **Private repo:** uses the GitHub REST API from the browser (Git Trees + Blobs, CORS-enabled) and builds the archive client-side. No backend, no dependencies: ZIP/tar writers are in `lib/`, compression uses the browser's native `CompressionStream`.

Archive layout matches GitHub's: `<repo>-<ref>/…`, exec bits and symlinks preserved, commit SHA stored as ZIP comment / pax global header.

## Usage

Enter repo URL (`https://github.com/o/r`, `o/r`, `git@github.com:o/r.git`, or `…/tree/<ref>`), optional ref, and for private repos a token.

Prefill via query string: `?repo=owner/repo&ref=main` (the token is never read from the URL).
Add `&force=1` to pack public repos in the browser too (testing aid).

### Token

Fine-grained personal access token → *Repository access*: the repos you need → *Permissions → Contents: Read-only*.
The token is sent only to `api.github.com` (enforced by the page's CSP), and kept in `sessionStorage` only if "remember" is checked.

## Deploy to GitHub Pages

1. Push this folder to a GitHub repo.
2. *Settings → Pages → Build and deployment → Source: Deploy from a branch*, branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/`.

Note: the Pages site is always public, even when the source repo is private (private-repo Pages requires a paid plan).

## Limits

- 1 API request per unique file; 5000 requests/hour with a token (60 without).
- Whole repo is held in memory — fine for small/medium repos, heavy above a few hundred MB.
- Blobs over 100 MB are not available via the API. Git LFS files come as pointer files; submodules as empty folders.
- ZIP: max 65535 entries / 4 GB (no ZIP64) — use `.tar.gz` beyond that.
- Requires a modern browser (`CompressionStream('deflate-raw')`: Chrome/Edge 103+, Firefox 113+, Safari 16.4+).

## Local run

```powershell
python -m http.server 8123
```
