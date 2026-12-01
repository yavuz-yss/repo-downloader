// Minimal POSIX ustar/pax writer + gzip via CompressionStream.
// Entry: { path, type: 'file' | 'dir' | 'symlink', mode, data?: Uint8Array, target?: string }

const enc = new TextEncoder();
const BLOCK = 512;

function writeStr(buf, off, len, str) {
  const b = typeof str === 'string' ? enc.encode(str) : str;
  buf.set(b.subarray(0, len), off);
}

function writeOctal(buf, off, len, num) {
  // len-1 octal digits, then NUL
  writeStr(buf, off, len, num.toString(8).padStart(len - 1, '0') + '\0');
}

function header({ name, prefix = '', mode, size, mtime, typeflag, linkname = '' }) {
  const h = new Uint8Array(BLOCK);
  writeStr(h, 0, 100, name);
  writeOctal(h, 100, 8, mode);
  writeOctal(h, 108, 8, 0);          // uid
  writeOctal(h, 116, 8, 0);          // gid
  writeOctal(h, 124, 12, size);
  writeOctal(h, 136, 12, mtime);
  h.fill(0x20, 148, 156);            // checksum placeholder (spaces)
  writeStr(h, 156, 1, typeflag);
  writeStr(h, 157, 100, linkname);
  writeStr(h, 257, 6, 'ustar\0');
  writeStr(h, 263, 2, '00');
  writeStr(h, 265, 32, 'root');
  writeStr(h, 297, 32, 'root');
  writeStr(h, 345, 155, prefix);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i];
  writeStr(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

function padding(size) {
  const r = size % BLOCK;
  return r ? new Uint8Array(BLOCK - r) : null;
}

function paxRecord(key, value) {
  const body = enc.encode(` ${key}=${value}\n`);
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len = String(len).length + body.length;
  return enc.encode(`${len} ${key}=${value}\n`);
}

// Try to fit path into ustar name(100) + prefix(155); null if impossible.
function splitUstar(path) {
  const bytes = enc.encode(path);
  if (bytes.length <= 100) return { name: path, prefix: '' };
  if (bytes.length > 256) return null;
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== '/') continue;
    const prefix = path.slice(0, i), name = path.slice(i + 1);
    if (enc.encode(prefix).length <= 155 && enc.encode(name).length <= 100 && name.length) return { name, prefix };
  }
  return null;
}

export function buildTar(entries, { mtime = new Date(), globalComment } = {}) {
  const parts = [];
  const mt = Math.floor(mtime.getTime() / 1000);

  const pushPax = (typeflag, name, records) => {
    const data = new Blob(records);
    parts.push(header({ name, mode: 0o644, size: data.size, mtime: mt, typeflag }), data);
    const pad = padding(data.size);
    if (pad) parts.push(pad);
  };

  if (globalComment) pushPax('g', 'pax_global_header', [paxRecord('comment', globalComment)]);

  for (const e of entries) {
    const isDir = e.type === 'dir';
    const path = isDir && !e.path.endsWith('/') ? e.path + '/' : e.path;
    const data = e.type === 'file' ? e.data : new Uint8Array(0);
    const linkname = e.type === 'symlink' ? e.target : '';
    const typeflag = isDir ? '5' : e.type === 'symlink' ? '2' : '0';

    const records = [];
    let split = splitUstar(path);
    if (!split) {
      records.push(paxRecord('path', path));
      split = { name: enc.encode(path).length <= 100 ? path : path.slice(0, 99), prefix: '' };
    }
    if (enc.encode(linkname).length > 100) records.push(paxRecord('linkpath', linkname));
    if (data.length > 0o77777777777) records.push(paxRecord('size', String(data.length)));
    if (records.length) pushPax('x', 'PaxHeader/' + split.name.slice(-80), records);

    parts.push(header({
      name: split.name, prefix: split.prefix, mode: e.mode & 0o7777,
      size: data.length, mtime: mt, typeflag, linkname: linkname.slice(0, 100),
    }));
    if (data.length) {
      parts.push(data);
      const pad = padding(data.length);
      if (pad) parts.push(pad);
    }
  }
  parts.push(new Uint8Array(BLOCK * 2)); // end-of-archive
  return new Blob(parts, { type: 'application/x-tar' });
}

export async function buildTarGz(entries, opts) {
  const tar = buildTar(entries, opts);
  const gz = tar.stream().pipeThrough(new CompressionStream('gzip'));
  return new Blob([await new Response(gz).arrayBuffer()], { type: 'application/gzip' });
}
