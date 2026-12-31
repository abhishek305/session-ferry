import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { threadId } from 'node:worker_threads';

export const VERSION = '1.0.0';
export const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Expand ~ and make absolute. */
export function expand(p) {
  if (!p) return p;
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
  return path.resolve(p);
}

export const dataDir = () => expand(process.env.SESSIONFERRY_HOME || '~/.sessionferry');

export function mkdirp(d) { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); }

let tmpSeq = 0;
/** Write via temp file + rename so a crash never leaves a half-written file. */
export function atomicWrite(file, data, { mtime, mode = 0o600, noFollow = false, expect } = {}) {
  let target = file;
  if (!noFollow) try { target = fs.realpathSync(file); } catch { /* does not exist yet */ }
  mkdirp(path.dirname(target));
  const tmp = `${target}.${process.pid}-${++tmpSeq}.ferrytmp`;
  try {
    const fd = fs.openSync(tmp, 'wx', mode);
    try {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      let off = 0;
      while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (mtime) fs.utimesSync(tmp, mtime, mtime);
    if (!expect) renameRetry(tmp, target);
    else {
      // The file may be in use. Replace it only if nobody touched it, and rescue anything written at the last instant.
      const old = fs.openSync(target, 'r'); let closed = false;
      try {
        const now = fs.fstatSync(old); if (now.size !== expect.size || now.mtimeMs !== expect.mtimeMs) throw new Error('It is being used right now.');
        if (process.platform === 'win32') { fs.closeSync(old); closed = true; renameRetry(tmp, target); return; } // Windows cannot replace a file that is open, even by us
        renameRetry(tmp, target);
        const late = fs.fstatSync(old).size - expect.size; if (late > 0) { const b = Buffer.alloc(late); fs.readSync(old, b, 0, late, expect.size); fs.appendFileSync(target, b); }
      } finally { if (!closed) fs.closeSync(old); }
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// Windows virus scanners briefly lock fresh files; retry instead of failing.
function renameRetry(a, b) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(a, b); return; } catch (e) {
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      sleepSync(25 * (i + 1));
    }
  }
}
export function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

export function readJson(file, fallback) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
  try { return JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message})`);
  }
}

/** One writer at a time per folder. A dead or silent owner is taken over. */
export function withLock(dir, fn, { waitMs = 15000 } = {}) {
  mkdirp(dir);
  const lock = path.join(dir, '.lock');
  const token = `${process.pid}:${threadId}:${crypto.randomUUID()}`;
  const start = Date.now();
  for (;;) {
    try { fs.writeFileSync(lock, token, { flag: 'wx', mode: 0o600 }); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = '', age = 0;
      try { owner = fs.readFileSync(lock, 'utf8'); age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
      const pid = Number(owner.split(':')[0]);
      const dead = pid > 0 ? !alive(pid) : age > 5000;
      if (dead || age > 60 * 60 * 1000) { const aside = `${lock}.${token.slice(-12)}`; try { fs.renameSync(lock, aside); if (fs.readFileSync(aside, 'utf8') !== owner) fs.linkSync(aside, lock); fs.rmSync(aside, { force: true }); } catch { /* someone else took it over */ } continue; }
      if (Date.now() - start > waitMs) { const err = new Error('Another SessionFerry process is working right now. Try again in a minute.'); err.code = 'ELOCKED'; throw err; }
      sleepSync(150);
    }
  }
  const release = () => { try { if (fs.readFileSync(lock, 'utf8') === token) fs.rmSync(lock, { force: true }); } catch { /* gone */ } };
  let r;
  try { r = fn(); } catch (e) { release(); throw e; }
  if (r && typeof r.then === 'function') return r.finally(release);
  release();
  return r;
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

/** Every file and folder below a folder, as relative paths. Node 18's own recursive listing silently skips long paths on Windows. */
export function listAll(root) {
  const out = [];
  const go = (rel, above) => {
    const abs = path.join(root, rel), real = fs.realpathSync(abs); if (above.includes(real)) return; // a link back to a parent folder
    for (const n of fs.readdirSync(abs)) { const r = path.join(rel, n); out.push(r); let dir = false; try { dir = fs.statSync(path.join(root, r)).isDirectory(); } catch { /* a broken link */ } if (dir) go(r, [...above, real]); }
  };
  go('', []); return out;
}

/** File name that is legal on macOS, Windows and Linux. */
export function safeName(s, fallback = 'Untitled') {
  let n = String(s ?? '').slice(0, 300).normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/^\.+/, '').trim().replace(/(?:\.| )+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  if (Buffer.byteLength(n) > 120) {
    const ext = path.extname(n).slice(0, 12);
    let base = n.slice(0, n.length - path.extname(n).length);
    while (Buffer.byteLength(base) > 120 - Buffer.byteLength(ext)) base = [...base].slice(0, -1).join('');
    n = base.trimEnd() + ext;
  }
  return n || fallback;
}
/** Returns a function that hands out names unique even on case-insensitive disks. */
export function uniqueNamer() {
  const used = new Set();
  return (name) => {
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    let n = name;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} (${i})${ext}`;
    used.add(n.toLowerCase());
    return n;
  };
}
export const plural = (n, w, many = `${w}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? w : many}`;
/** A stable UUID derived from any text. */
export function uuidFrom(seed) { const h = sha256(seed); return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; }
/** Finds a program on PATH, plus the usual install spots that apps started from the desktop do not see. */
function binDirs() {
  const h = os.homedir(), at = (...x) => path.join(h, ...x), dirs = (process.env.PATH || '').split(path.delimiter); if (process.env.SESSIONFERRY_STRICT_PATH) return dirs;
  // Node version managers keep one folder per version: newest first.
  const each = (root, sub) => { try { return fs.readdirSync(root).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((v) => path.join(root, v, sub)); } catch { return []; } };
  return [...dirs, '/opt/homebrew/bin', '/usr/local/bin', at('.homebrew/bin'), at('homebrew/bin'), at('.local/bin'), at('.opencode/bin'), at('.bun/bin'), at('.npm-global/bin'), at('.volta/bin'), at('.asdf/shims'), at('.local/share/mise/shims'), at('.yarn/bin'), at('Library/pnpm'), at('.local/share/pnpm'), ...each(at('.nvm/versions/node'), 'bin'), ...each(at('.local/share/fnm/node-versions'), 'installation/bin'), ...each(at('Library/Application Support/fnm/node-versions'), 'installation/bin'), ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : [])];
}
/** Environment for starting another tool. Apps opened from the desktop get a bare PATH, so tools that need Node would not find it. */
export const toolEnv = (bin, extra = {}) => ({ ...process.env, PATH: [...new Set([...(process.env.PATH || '').split(path.delimiter), path.dirname(bin), path.dirname(process.execPath), ...binDirs()])].filter(Boolean).join(path.delimiter), ...extra });
export function which(name) {
  const dirs = binDirs();
  for (const d of dirs) for (const e of process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']) { const f = d && path.isAbsolute(d) ? path.join(d, name + e) : ''; try { if (f && fs.statSync(f).isFile()) { if (process.platform !== 'win32') fs.accessSync(f, fs.constants.X_OK); return f; } } catch { /* keep looking */ } }
  return null;
}
/** Windows needs a shell for .cmd files, and quotes for paths with spaces. */
export const win = (bin) => (process.platform === 'win32' ? `"${bin}"` : bin);

/** Clears locks left by a worker of this process that was stopped or crashed. */
export function dropLocks(dirs, thread) { for (const d of dirs) { const f = path.join(d, '.lock'); try { if (fs.readFileSync(f, 'utf8').startsWith(`${process.pid}:${thread}:`)) fs.rmSync(f, { force: true }); } catch { /* none */ } } }
/** Files that exist to hold secrets. Never copied anywhere. */
export const SECRET_FILE = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc)|id_(rsa|dsa|ecdsa|ed25519)(\..*)?|\.?credentials?(\..*)?|auth\.json|\.npmrc|\.netrc|_netrc|\.pypirc|\.git-credentials|\.htpasswd|secrets?\.(json|ya?ml|toml|txt)|token(s)?\.(json|txt))$/i;
/** A safe one-line version of any text for a terminal. */
export const plainText = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
/** Quotes a path so it can be pasted into a shell. */
export const shq = (s) => (process.platform === 'win32' ? `'${String(s).replace(/'/g, "''")}'` : /^[\w@%+=:,./~-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
/** Older versions silently skip nested folders, which would lose files. */
export function checkNode() { const [a, b] = process.versions.node.split('.').map(Number); if (a > 18 || (a === 18 && b >= 17)) return; console.error(`SessionFerry needs Node.js 18.17 or newer. This is ${process.versions.node}. Get the current version from https://nodejs.org`); process.exit(1); }
/** How this copy of the program is started, for commands shown to the user. */
export const self = () => `node ${shq(globalThis.__ferryEntry || 'sessionferry.cjs')}`;
