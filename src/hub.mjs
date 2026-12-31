// The shared folder, sealed. Every file is encrypted and authenticated (AES-256-GCM) with a key made from
// a pairing code that only the user's own computers have. The cloud drive, or anyone else who can open the
// folder, can neither read it nor plant anything in it: whatever does not verify is ignored and reported.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { atomicWrite, dataDir, mkdirp, readJson } from './util.mjs';

const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ', MAGIC = Buffer.from('SFH1');
const MACHINE = /^[0-9a-f]{10}-[0-9a-f]{6}$/, NAME = /^[0-9a-f]{40}\.bin$/;
const keysFile = () => path.join(dataDir(), 'pairing.json');
export const newCode = () => { const b = crypto.randomBytes(32); return [...b].map((x) => ABC[x & 31]).join('').replace(/(.{4})(?=.)/g, '$1-'); };
const tidy = (c) => String(c || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
function keys(code, hub) { const k = Buffer.from(crypto.hkdfSync('sha256', tidy(code), hub, 'sessionferry shared folder v1', 96)); return { enc: k.subarray(0, 32), name: k.subarray(32, 64), check: k.subarray(64).toString('hex') }; }
const isDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };

export function openHub(folder, code) {
  const root = path.join(folder, 'SessionFerry sync'), f = path.join(root, 'ferry.json'), saved = readJson(keysFile(), {});
  if (fs.existsSync(root) && !isDir(root)) throw new Error('"SessionFerry sync" in the shared folder is a link, not a folder. Remove it and try again.');
  mkdirp(root);
  if (!fs.existsSync(f) && fs.existsSync(path.join(root, '.ferry.json.icloud'))) throw new Error('iCloud has not downloaded the shared folder to this computer yet. Open it in Finder, choose Download Now, then try again.');
  let info = null, created = false; try { if (fs.existsSync(f)) { if (!fs.lstatSync(f).isFile()) throw new Error('bad'); info = readJson(f, null); } } catch { throw new Error('The shared folder is still syncing from the cloud. Try again in a minute.'); }
  const mine = saved[path.resolve(folder)];
  if (!info) {
    if (mine) { /* lost, or not here yet: writing the same one again is harmless */ info = { format: 1, hub: mine.hub }; code = mine.code; }
    else { if (tidy(code)) throw new Error('The files from your other computer have not arrived in this folder yet. Wait for the cloud drive to finish, then try again.'); if (fs.readdirSync(root).some((n) => MACHINE.test(n))) throw new Error('The shared folder is still syncing from the cloud. Try again in a minute.'); info = { format: 1, hub: crypto.randomBytes(16).toString('hex') }; code = newCode(); }
    info.check = keys(code, info.hub).check; atomicWrite(f, JSON.stringify(info), { noFollow: true }); created = true;
  }
  if (info.format !== 1) throw new Error('The shared folder was made by a newer SessionFerry. Update this one.');
  if (typeof info.hub !== 'string' || !/^[0-9a-f]{32}$/.test(info.hub)) throw new Error('The shared folder has been changed by something else. Choose another folder.');
  const use = tidy(code) ? code : mine?.hub === info.hub ? mine.code : '';
  if (!use) { const e = new Error(mine ? 'This is not the shared folder you used before. If you meant to change it, enter the pairing code from your other computer.' : 'Enter the pairing code shown on your other computer.'); e.code = 'NEEDCODE'; throw e; }
  const k = keys(use, info.hub); if (k.check !== info.check) { const e = new Error('That pairing code does not match this folder. Copy it again from your other computer.'); e.code = 'NEEDCODE'; throw e; }
  const nice = tidy(use).replace(/(.{4})(?=.)/g, '$1-');
  if (mine?.hub !== info.hub || mine.code !== nice) atomicWrite(keysFile(), JSON.stringify({ ...saved, [path.resolve(folder)]: { hub: info.hub, code: nice } }));
  return { root, k, code: nice, created, local: path.join(dataDir(), 'hub', info.hub) };
}
export const machines = (h) => fs.readdirSync(h.root).filter((n) => MACHINE.test(n) && isDir(path.join(h.root, n)));
export const mirror = (h, id) => path.join(h.local, id);

function seal(h, id, name, rel, st, data) {
  const head = Buffer.from(JSON.stringify({ rel, m: st.mtimeMs, x: st.mode & 0o100 ? 1 : 0, s: Date.now() })), len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', h.k.enc, iv); c.setAAD(Buffer.from(`${id}/${name}`));
  const ct = Buffer.concat([c.update(Buffer.concat([len, head, zlib.gzipSync(data)])), c.final()]); return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}
function unseal(h, id, name, buf) {
  if (buf.length < 36 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error('not ready');
  const d = crypto.createDecipheriv('aes-256-gcm', h.k.enc, buf.subarray(4, 16)); d.setAAD(Buffer.from(`${id}/${name}`)); d.setAuthTag(buf.subarray(16, 32));
  const p = Buffer.concat([d.update(buf.subarray(32)), d.final()]), n = p.readUInt32LE(0), head = JSON.parse(p.subarray(4, 4 + n)); return { ...head, data: zlib.gunzipSync(p.subarray(4 + n)) };
}
const goodRel = (r) => typeof r === 'string' && r.length < 1000 && !(process.platform === 'win32' ? /[\\:*?"<>|\u0000]/ : /\u0000/).test(r) && !r.startsWith('/') && r.split('/').every((x) => x && x !== '.' && x !== '..');
const cacheOf = (h, id) => path.join(h.local, `${id}.cache.json`);

/** Decrypts another computer's changed files into a private local mirror. */
export function pull(h, id, onProblem) {
  const dir = path.join(h.root, id), cache = readJson(cacheOf(h, id), {}), named = []; let bad = 0;
  mkdirp(mirror(h, id));
  for (const sub of fs.readdirSync(dir)) {
    if (!/^[0-9a-f]{2}$/.test(sub) || !isDir(path.join(dir, sub))) continue;
    for (const n of fs.readdirSync(path.join(dir, sub))) {
      if (!NAME.test(n)) continue; const f = path.join(dir, sub, n);
      try {
        const st = fs.lstatSync(f); if (!st.isFile()) throw new Error('not a file'); const sig = `${st.size}:${st.mtimeMs}`; if (cache[n]?.sig === sig) continue;
        if (st.size > 1.5e9) throw new Error('too large');
        const o = unseal(h, id, n, fs.readFileSync(f)); if (!goodRel(o.rel) || !Number.isFinite(o.m)) { named.push(String(o.rel)); continue; }
        if ((o.s || 0) < (cache[n]?.s || 0)) continue; // an older copy was put back: keep the newer one we already have
        atomicWrite(path.join(mirror(h, id), ...o.rel.split('/')), o.data, { mtime: new Date(o.m), mode: 0o600 | (o.x ? 0o100 : 0) }); cache[n] = { sig, s: o.s || 0 };
      } catch { bad++; }
    }
  }
  atomicWrite(cacheOf(h, id), JSON.stringify(cache));
  if (named.length) onProblem(`This computer cannot store a file with this name: ${named.slice(0, 3).join(', ')}`);
  if (bad) onProblem(`${bad} file${bad === 1 ? '' : 's'} in the shared folder could not be verified and ${bad === 1 ? 'was' : 'were'} not used. They may still be arriving from the cloud`);
}
/** Encrypts this computer's changed files into its own part of the shared folder. */
export function push(h, id, files) {
  const dir = path.join(h.root, id), cf = path.join(h.local, `${id}.sent.json`), sent = readJson(cf, {}), keep = new Set(); let n = 0;
  if (fs.existsSync(dir) && !isDir(dir)) throw new Error('This computer\'s part of the shared folder is a link. Remove it and try again.');
  for (const f of files) {
    const name = `${crypto.createHmac('sha256', h.k.name).update(`${id}\0${f.rel}`).digest('hex').slice(0, 40)}.bin`, sub = path.join(dir, name.slice(0, 2)), out = path.join(sub, name), sig = `${f.size}:${f.mtimeMs}`;
    keep.add(name); let there = -1; try { there = fs.lstatSync(out).size; } catch { /* new */ }
    if (sent[f.rel] === `${sig}:${there}`) continue;
    if (fs.existsSync(sub) && !isDir(sub)) throw new Error('The shared folder contains an unexpected link. Remove it and try again.');
    const box = seal(h, id, name, f.rel, f, f.data ?? fs.readFileSync(f.abs)); atomicWrite(out, box, { noFollow: true }); sent[f.rel] = `${sig}:${box.length}`; if (++n % 50 === 0) atomicWrite(cf, JSON.stringify(sent));
  }
  // Leftovers in our own part, for example sealed with an earlier code, would only confuse the other computers.
  if (isDir(dir)) for (const sub of fs.readdirSync(dir)) if (/^[0-9a-f]{2}$/.test(sub) && isDir(path.join(dir, sub))) for (const x of fs.readdirSync(path.join(dir, sub))) if (NAME.test(x) && !keep.has(x)) fs.rmSync(path.join(dir, sub, x), { force: true });
  if (n) atomicWrite(cf, JSON.stringify(sent)); return n;
}
