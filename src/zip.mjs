// Small dependency-free ZIP reader: stored + deflate, ZIP64, CRC-checked, streaming.
import fs from 'node:fs';
import zlib from 'node:zlib';

const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf, crc) {
  if (zlib.crc32) return zlib.crc32(buf, crc);
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
const damaged = (why) => new Error(`This ZIP is incomplete or damaged (${why}). Download the export again.`);

export function openZip(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const read = (pos, len) => {
      if (pos < 0 || len < 0 || pos + len > size) throw damaged('unexpected end');
      const b = Buffer.alloc(len);
      let off = 0;
      while (off < len) { const n = fs.readSync(fd, b, off, len - off, pos + off); if (!n) throw damaged('unexpected end'); off += n; }
      return b;
    };
    if (size < 22) throw damaged('too small');
    const tailLen = Math.min(size, 65557), tail = read(size - tailLen, tailLen);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw damaged('no directory');
    let count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    const eocd = size - tailLen + e;
    if ((count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) && eocd >= 20) {
      const loc = read(eocd - 20, 20);
      if (loc.readUInt32LE(0) === 0x07064b50) {
        const z = read(Number(loc.readBigUInt64LE(8)), 56);
        if (z.readUInt32LE(0) !== 0x06064b50) throw damaged('bad ZIP64 record');
        count = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdOff = Number(z.readBigUInt64LE(48));
      }
    }
    const cd = read(cdOff, cdSize), entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw damaged('bad directory');
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
      let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), off = cd.readUInt32LE(p + 42);
      const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
      const name = cd.toString('utf8', p + 46, p + 46 + nl);
      const extra = cd.subarray(p + 46 + nl, p + 46 + nl + xl);
      for (let x = 0; x + 4 <= extra.length;) {
        const id = extra.readUInt16LE(x), len = extra.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = Number(extra.readBigUInt64LE(q)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(extra.readBigUInt64LE(q)); q += 8; }
          if (off === 0xffffffff) off = Number(extra.readBigUInt64LE(q));
        }
        x += 4 + len;
      }
      if (!name.endsWith('/')) entries.push({ name, method, crc, csize, usize, off, encrypted: !!(flags & 1) });
      p += 46 + nl + xl + cl;
    }
    return {
      entries,
      /** Async iterator over an entry's bytes. Throws at the end if size or CRC is wrong. */
      async *stream(en) {
        if (en.encrypted) throw new Error('This ZIP is password protected.');
        const h = read(en.off, 30);
        if (h.readUInt32LE(0) !== 0x04034b50) throw damaged('bad entry');
        const start = en.off + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
        if (start + en.csize > size) throw damaged('unexpected end');
        let crc = 0, n = 0;
        if (en.csize > 0) {
          let src = fs.createReadStream(file, { start, end: start + en.csize - 1, highWaterMark: 1 << 20 });
          if (en.method === 8) { const inf = zlib.createInflateRaw(); src.on('error', (er) => inf.destroy(er)); src = src.pipe(inf); }
          else if (en.method !== 0) throw new Error(`Unsupported ZIP compression (${en.method}).`);
          try {
            for await (const c of src) {
              crc = crc32(c, crc); n += c.length;
              if (n > en.usize) throw damaged('size mismatch');
              yield c;
            }
          } catch (er) { if (/^Z_/.test(er.code || '')) throw damaged('bad data'); throw er; }
        }
        if (n !== en.usize || (crc >>> 0) !== en.crc) throw damaged('checksum mismatch');
      },
      close() { fs.closeSync(fd); },
    };
  } catch (e) { fs.closeSync(fd); throw e instanceof RangeError ? damaged('bad directory') : e; }
}

/**
 * Splits a huge top-level JSON array into the exact bytes of each element, so exports far
 * bigger than JavaScript's string limit still work and every chat is stored byte for byte.
 * A top-level object is yielded whole.
 */
export async function* splitJson(chunks) {
  let depth = 0, inStr = false, esc = false, started = false, isArray = false, done = false, parts = null, inScalar = false;
  let first = true;
  for await (let c of chunks) {
    if (first && c.length >= 3) { first = false; if (c[0] === 0xef && c[1] === 0xbb && c[2] === 0xbf) c = c.subarray(3); }
    let from = parts ? 0 : -1;
    for (let i = 0; i < c.length; i++) {
      const b = c[i];
      if (inStr) { if (esc) esc = false; else if (b === 92) esc = true; else if (b === 34) inStr = false; continue; }
      const ws = b === 32 || b === 10 || b === 13 || b === 9;
      if (done) { if (!ws) throw new Error('Unexpected data after the end of the JSON.'); continue; }
      if (!started) {
        if (ws) continue;
        started = true;
        if (b === 91) { isArray = true; depth = 1; continue; }
        if (b !== 123) throw new Error('Expected a JSON list or object.');
        parts = []; from = i; depth = 1; continue;
      }
      if (isArray && depth === 1) {
        if (b === 93 || b === 44) {
          if (inScalar) { inScalar = false; parts.push(c.subarray(from, i)); const out = Buffer.concat(parts); parts = null; from = -1; yield out; }
          if (b === 93) { depth = 0; done = true; }
          continue;
        }
        if (ws) continue;
        if (!parts) { parts = []; from = i; inScalar = !(b === 123 || b === 91); }
      }
      if (b === 34) inStr = true;
      else if (b === 123 || b === 91) depth++;
      else if (b === 125 || b === 93) {
        depth--;
        if (depth === (isArray ? 1 : 0)) {
          parts.push(c.subarray(from, i + 1));
          const out = Buffer.concat(parts); parts = null; from = -1;
          if (!isArray) done = true;
          yield out;
        }
      }
    }
    if (parts && from >= 0) parts.push(Buffer.from(c.subarray(from)));
  }
  if (started && !done) throw new Error('The JSON ends too early. Download the export again.');
}
