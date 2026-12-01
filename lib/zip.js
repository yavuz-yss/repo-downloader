// Minimal ZIP writer (PKZIP 2.0, UTF-8 names, deflate via CompressionStream).
// Entry: { path, type: 'file' | 'dir' | 'symlink', mode, data?: Uint8Array, target?: string }
import { crc32 } from './crc32.js';

const enc = new TextEncoder();
const S_IFREG = 0o100000, S_IFDIR = 0o040000, S_IFLNK = 0o120000;

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

export async function buildZip(entries, { mtime = new Date(), comment = '', onProgress } = {}) {
  if (entries.length > 0xffff) throw new Error(`ZIP supports at most 65535 entries (got ${entries.length}). Use tar.gz.`);

  const { time, day } = dosDateTime(mtime);
  const parts = [];
  const central = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const isDir = e.type === 'dir';
    const name = enc.encode(isDir && !e.path.endsWith('/') ? e.path + '/' : e.path);
    const raw = e.type === 'symlink' ? enc.encode(e.target) : isDir ? new Uint8Array(0) : e.data;

    let method = 0, payload = raw;
    if (raw.length > 0 && e.type === 'file') {
      const deflated = await deflateRaw(raw);
      if (deflated.length < raw.length) { method = 8; payload = deflated; }
    }
    const crc = crc32(raw);
    if (offset > 0xffffffff || payload.length > 0xffffffff) throw new Error('ZIP exceeded the 4 GB limit. Use tar.gz.');

    const typeBits = isDir ? S_IFDIR : e.type === 'symlink' ? S_IFLNK : S_IFREG;
    const extAttr = (((typeBits | (e.mode & 0o7777)) << 16) | (isDir ? 0x10 : 0)) >>> 0;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);         // version needed
    local.setUint16(6, 0x0800, true);     // UTF-8 names
    local.setUint16(8, method, true);
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, payload.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, payload);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 0x0314, true);        // made by: Unix, v2.0
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, method, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, day, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, payload.length, true);
    cd.setUint32(24, raw.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint16(30, 0, true);            // extra len
    cd.setUint16(32, 0, true);            // comment len
    cd.setUint16(34, 0, true);            // disk
    cd.setUint16(36, 0, true);            // internal attrs
    cd.setUint32(38, extAttr, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);

    offset += 30 + name.length + payload.length;
    onProgress?.(i + 1, entries.length);
  }

  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const commentBytes = enc.encode(comment).slice(0, 0xffff);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  eocd.setUint16(20, commentBytes.length, true);

  return new Blob([...parts, ...central, new Uint8Array(eocd.buffer), commentBytes], { type: 'application/zip' });
}
