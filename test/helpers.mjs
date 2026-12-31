import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
const made = []; process.on('exit', () => { for (const d of made) try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* the system clears it */ } });
export const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cot-')); made.push(d); return d; };
export const uuid = () => crypto.randomUUID();
export function makeZip(files, { store = false } = {}) {
  const L = [], C = []; let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)), z = store ? raw : zlib.deflateRawSync(raw), n = Buffer.from(name), crc = crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt16LE(store ? 0 : 8, 8); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(store ? 0 : 8, 10); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    L.push(h, n, z); C.push(c, n); off += 30 + n.length + z.length;
  }
  const cd = Buffer.concat(C), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...L, cd, e]);
}
export const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
export const chat = (id, name, msgs, extra = {}) => ({ uuid: id, name, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', account: { uuid: 'acc-1' }, chat_messages: msgs, ...extra });
export const msg = (sender, text, extra = {}) => ({ uuid: uuid(), sender, text, content: [{ type: 'text', text }], created_at: '2026-01-01T00:00:00Z', attachments: [], files: [], ...extra });

function crc32(b) { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return ~c >>> 0; }
