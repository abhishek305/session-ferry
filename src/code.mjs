// Claude Code sync. One primitive, merge(src -> dst), used in both directions.
// Rules: only ever add. Never overwrite unique content without a backup. Never touch logins.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as H from './hub.mjs';
import { SECRET_FILE, atomicWrite, dataDir, expand, mkdirp, readJson, sha256, withLock, plural } from './util.mjs';

const DIRS = ['projects', 'file-history', 'plans', 'tasks', 'todos', 'paste-cache', 'image-cache', 'uploads', 'agents', 'commands', 'skills', 'output-styles', 'rules', 'workflows', 'themes', 'agent-memory', 'hooks', 'scripts'];
const FILES = /^(.+\.md|keybindings\.json|statusline.*\.(sh|py|js|mjs|cjs|ts|ps1|rb))$/i;
// Known and deliberately left alone: logins, caches, per-machine state.
const SKIP = /^(\.credentials\.json|\.claude\.json.*|settings\.json|settings\.local\.json|history\.jsonl|\.sessionferry|\.lock|sessionferry-machine\.json|plugins|cache|backups|debug|child-logs|session-env|sessions|shell-snapshots|statsig|telemetry|logs|jobs|daemon|ide|seed-admin|feedback.*|usage-data|dev-mods|stats-cache\.json|remote-settings.*|policy-limits.*|mcp-needs-auth-cache\.json|local|downloads|chrome|environment-manager|rm-guard|\.DS_Store|\.git|\.update.*|\.last.*)$/i;
const IGNORE = /\.ferrytmp$|^(\.lock|\.DS_Store|Thumbs\.db|desktop\.ini|\.trash|node_modules|\.git)$/i;
const SECRET = /(key|token|secret|password|passwd|passphrase|pwd|auth|credential|cookie|bearer|webhook|dsn|(^|_)pat|private)s?($|_|-|[A-Z0-9])/i;
const SECRET_VALUE = /:\/\/[^/\s:@]*:[^/\s@]+@|\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,})|bearer\s+[\w.~+/-]{12,}|hooks\.slack\.com\/|\b[srp]k_(live|test)_\w{8,}|\b\w*(PASSWORD|TOKEN|SECRET|_KEY)=[^\s$]\S*/i;
const holdsSecret = (v) => SECRET_VALUE.test(typeof v === 'string' ? v : JSON.stringify(v) || '');
const LOGIN_SETTINGS = new Set(['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'proxyAuthHelper', 'otelHeadersHelper', 'forceLoginMethod', 'forceLoginOrgUUID']);
const LOGIN_ENV = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|CLAUDE_CONFIG_DIR|AWS_|GOOGLE_|CLOUD_ML)/i;
const SESSION = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export const defaultConfigDir = () => expand(process.env.CLAUDE_CONFIG_DIR || '~/.claude');
/** ~/.claude keeps its companion file next to it; any other config folder keeps it inside. */
const companion = (dir) => (path.resolve(dir) === path.join(os.homedir(), '.claude') ? path.join(os.homedir(), '.claude.json') : path.join(dir, '.claude.json'));

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export const encodePath = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');

function projectMapper(maps) {
  const pairs = maps.filter(([a, b]) => a && b && a !== b).map(([a, b]) => [a.replace(/[\\/]+$/, ''), b.replace(/[\\/]+$/, '')]).sort((x, y) => y[0].length - x[0].length);
  const mapPath = (p) => { for (const [a, b] of pairs) if (p === a || p.startsWith(a + '/') || p.startsWith(a + '\\')) { const rest = p.slice(a.length); return b + (b.includes('\\') ? rest.replace(/\//g, '\\') : a.includes('\\') ? rest.replace(/\\/g, '/') : rest); } return p; };
  const mapDir = (name) => { for (const [a, b] of pairs) { const e = encodePath(a); if (name === e || name.startsWith(e + '-')) return encodePath(b) + name.slice(e.length); } return name; };
  return { mapPath, mapDir, active: pairs.length > 0 };
}

// ---------- per-folder state ----------

const stateFile = (dir) => path.join(dir, '.sessionferry', 'state.json');
function loadState(dir) { let s = null; try { s = readJson(stateFile(dir), null); } catch { /* rebuilt below */ } const o = { peers: {}, forks: {}, ...(isObj(s) ? s : {}) }; o.forks = Object.fromEntries(Object.entries(o.forks || {}).filter(([k, v]) => SESSION.test(k) && SESSION.test(v))); return o; }

function walk(root, opts = {}) {
  const out = [];
  const go = (abs, rel, depth, above) => {
    let real; try { real = fs.realpathSync(abs); } catch { return; }
    if (above.includes(real)) return; // a link back to a parent folder
    if (depth > 60) { opts.onError?.(rel, new Error('too many folders deep')); return; }
    above = [...above, real];
    let ents; try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { opts.onError?.(rel, e); return; }
    for (const e of ents) {
      if (IGNORE.test(e.name)) { if (e.name.endsWith('.ferrytmp')) try { const t = path.join(abs, e.name); if (Date.now() - fs.statSync(t).mtimeMs > 36e5) fs.rmSync(t); } catch { /* leave it */ } continue; }
      if (opts.onSecret && SECRET_FILE.test(e.name)) { opts.onSecret(rel ? `${rel}/${e.name}` : e.name); continue; }
      const a = path.join(abs, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      let st; try { st = e.isSymbolicLink() ? fs.statSync(a) : fs.lstatSync(a); } catch { opts.onError?.(r, new Error('broken link')); continue; }
      if (e.isSymbolicLink() && !opts.follow) { opts.onError?.(r, new Error('link not followed')); continue; }
      if (st.isDirectory()) go(a, r, depth + 1, above);
      else if (st.isFile()) out.push({ rel: r, abs: a, size: st.size, mtimeMs: st.mtimeMs, mode: st.mode });
    }
  };
  go(root, '', 0, []);
  return out;
}

const NL = 10;
/** Drop a last line that Claude Code is still in the middle of writing. */
function settled(buf) {
  if (!buf.length || buf[buf.length - 1] === NL) return buf;
  const i = buf.lastIndexOf(NL);
  try { JSON.parse(buf.subarray(i + 1)); return buf; } catch { return buf.subarray(0, i + 1); }
}
const isPrefix = (a, b) => a.length <= b.length && a.equals(b.subarray(0, a.length)) && (a.length === b.length || a.length === 0 || a[a.length - 1] === NL || b[a.length] === NL);
/** Adds to the end of a file that may be open elsewhere. Never replaces it, so nothing written meanwhile is lost. */
function extend(abs, cur, add, mtimeMs) {
  if (fs.statSync(abs).size !== cur.length) throw new Error('It is being used right now.');
  fs.appendFileSync(abs, add); if (mtimeMs && fs.statSync(abs).size === cur.length + add.length) fs.utimesSync(abs, new Date(mtimeMs), new Date(mtimeMs));
}
function commonLines(a, b) {
  const n = Math.min(a.length, b.length); let i = 0;
  for (const step of [1 << 16, 1 << 10, 1]) while (i + step <= n && a.compare(b, i, i + step, i, i + step) === 0) i += step;
  if (i === 0) return 0;
  return a.lastIndexOf(NL, i - 1) + 1;
}
/** True when these lines carry conversation, not just bookkeeping Claude Code adds on opening a session. */
function hasMessages(buf) {
  for (const l of buf.toString('utf8').split('\n')) { if (!l.trim()) continue; try { const o = JSON.parse(l); if (o.uuid || ['user', 'assistant', 'summary', 'custom-title', 'tag'].includes(o.type)) return true; } catch { return true; } }
  return false;
}
function stableId(seed) { const h = sha256(seed); return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; }
function retag(buf, from, to) { return Buffer.from(buf.toString('utf8').replaceAll(`"sessionId":"${from}"`, `"sessionId":"${to}"`)); }

/** Merge everything from src into dst. Returns a report. */
export function merge(src, dst, opts = {}) {
  const { maps = [], mcp = false, dryRun = false, peer = sha256(path.resolve(src)).slice(0, 16) } = opts;
  const rep = opts.report || newReport();
  const fail = (rel, e) => { rep.problems.push(`${rel}: ${e.message}`); opts.onProblem?.(rel, e.message); };
  const tell = opts.onSession || (() => {});
  const st = loadState(dst), srcForks = loadState(src).forks, base = (st.peers[peer] ||= { files: {} }).files;
  const { mapDir, mapPath } = projectMapper(maps);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const write = (rel, buf, meta, expect) => { if (!dryRun) atomicWrite(path.join(dst, ...rel.split('/')), buf, { expect, mtime: meta?.mtimeMs ? new Date(meta.mtimeMs) : undefined, mode: 0o600 | ((meta?.mode ?? 0) & 0o100) }); };
  const backup = (rel, buf) => { rep.backups++; if (!dryRun) atomicWrite(path.join(dst, '.sessionferry', 'backups', stamp, ...rel.split('/')), buf); };
  const statOf = (rel) => { try { const s = fs.statSync(path.join(dst, ...rel.split('/'))); return s.isFile() ? s : null; } catch { return null; } };
  const remember = (key, f, drel, s, d) => { if (dryRun) return; const ds = statOf(drel); base[key] = { s, d, ss: f.size, sm: f.mtimeMs, ds: ds?.size, dm: ds?.mtimeMs }; };

  const files = [];
  let top; try { top = fs.readdirSync(src); } catch (e) { throw new Error(`I can't read ${src} (${e.code || e.message})`); }
  for (const n of top) {
    if (SKIP.test(n) || IGNORE.test(n)) continue;
    const abs = path.join(src, n);
    let s; try { s = fs.statSync(abs); } catch (e) { fail(n, e); continue; }
    if (s.isDirectory() && DIRS.includes(n)) for (const f of walk(abs, { follow: opts.followLinks !== false, onError: (r, e) => fail(`${n}/${r}`, e), onSecret: (r) => rep.secretsSkipped.add(`${n}/${r}`) })) files.push({ ...f, rel: `${n}/${f.rel}` });
    else if (s.isFile() && FILES.test(n)) files.push({ rel: n, abs, size: s.size, mtimeMs: s.mtimeMs, mode: s.mode });
    else rep.notCopied.add(n);
  }
  // Sessions first, so side files can follow a session that had to be kept as a separate copy.
  const isTranscript = (rel) => { const p = rel.split('/'); return p[0] === 'projects' && p.length === 3 && SESSION.test(p[2].replace(/\.jsonl$/, '')) && p[2].endsWith('.jsonl'); };
  files.sort((a, b) => isTranscript(b.rel) - isTranscript(a.rel) || (a.rel < b.rel ? -1 : 1));
  const forkedNow = new Map(), skipSession = new Set();

  const putTranscript = (dir, id, buf, f, depth = 0) => {
    const rel = `projects/${dir}/${id}.jsonl`, abs = path.join(dst, 'projects', dir, `${id}.jsonl`);
    let cur = null, was; try { was = fs.statSync(abs); cur = fs.readFileSync(abs); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!cur) { write(rel, buf, f); rep.sessions.added++; return id; }
    const live = settled(cur);
    if (live.equals(buf) || isPrefix(buf, live)) { rep.sessions.same++; return id; }
    if (cur.length < buf.length && cur.equals(buf.subarray(0, cur.length)) && (live.length === cur.length ? isPrefix(cur, buf) : true)) { if (!dryRun) extend(abs, cur, buf.subarray(cur.length), f.mtimeMs); rep.sessions.updated++; return id; }
    if (live.length !== cur.length) throw new Error('It is being used right now.');
    const k = commonLines(live, buf), mine = live.subarray(k), theirs = buf.subarray(k);
    if (!hasMessages(theirs)) { rep.sessions.same++; return id; }
    if (!hasMessages(mine)) { backup(rel, cur); write(rel, buf, f, was); rep.sessions.updated++; return id; }
    // Both accounts continued the same session: keep both conversations.
    if (depth > 8) throw new Error('too many diverging copies');
    const firstLine = theirs.subarray(0, (theirs.indexOf(NL) + 1) || theirs.length);
    const fid = stableId(`${id}\n${sha256(firstLine)}`);
    const existed = fs.existsSync(path.join(dst, 'projects', dir, `${fid}.jsonl`));
    const before = { ...rep.sessions };
    const got = putTranscript(dir, fid, retag(buf, id, fid), f, depth + 1);
    if (!existed) { rep.sessions = { ...before, kept: before.kept + 1 }; rep.forks.push({ original: id, copy: got }); }
    if (!dryRun) st.forks[fid] = id;
    return got;
  };

  /** Read the result back: every conversation line of the source must now exist on the other side. */
  const check = (buf, id, dir) => {
    if (dryRun) return;
    const ids = [id, ...Object.keys(st.forks).filter((k) => rootOf(st.forks, k) === rootOf(st.forks, id))], have = new Set(), norm = (l) => l.replace(/"sessionId":"[^"]*"/g, '');
    for (const F of [srcForks, st.forks]) for (let k = id, i = 0; F[k] && i < 20; i++) ids.push(k = F[k]);
    for (const x of new Set(ids)) { let b; try { b = fs.readFileSync(path.join(dst, 'projects', dir, `${x}.jsonl`)); } catch { continue; } if (isPrefix(buf, b)) return; for (const l of b.toString('utf8').split('\n')) have.add(norm(l)); }
    for (const l of buf.toString('utf8').split('\n')) if (l && !have.has(norm(l)) && hasMessages(Buffer.from(l))) throw new Error('the copy does not match the original yet');
  };
  for (const f of files) {
    if (opts.stopped?.()) break;
    try {
      const parts = f.rel.split('/');
      if (parts[0] === 'projects' && parts.length > 1) parts[1] = mapDir(parts[1]);
      const drel = parts.join('/');
      if (isTranscript(f.rel)) {
        const id = parts[2].slice(0, -6), b = base[f.rel], ds = statOf(drel);
        rep.sessions.total++; const was = { ...rep.sessions };
        tell(f, id, 'working');
        if (b && b.ss === f.size && b.sm === f.mtimeMs && ds && b.ds === ds.size && b.dm === ds.mtimeMs && (!b.fork || statOf(`projects/${parts[1]}/${b.fork}.jsonl`))) { rep.sessions.same++; if (b.fork) forkedNow.set(id, b.fork); tell(f, id, 'same'); continue; }
        try { if (ds && fs.realpathSync(f.abs) === fs.realpathSync(path.join(dst, ...parts))) { rep.sessions.same++; tell(f, id, 'same'); continue; } } catch { /* fine */ }
        const raw = fs.readFileSync(f.abs), buf = settled(raw);
        if (!buf.length) { rep.sessions.total--; tell(f, id, 'same'); continue; }
        const origin = srcForks[id];
        if (origin && !ds) {
          // This is src's saved copy of a conversation that may simply be dst's own original.
          const oabs = path.join(dst, parts[0], parts[1], `${origin}.jsonl`);
          if (fs.existsSync(oabs)) {
            const back = retag(buf, id, origin), cur = settled(fs.readFileSync(oabs));
            if (isPrefix(back, cur)) { rep.sessions.same++; skipSession.add(id); forkedNow.set(id, origin); tell(f, id, 'same'); continue; }
            if (isPrefix(cur, back)) { const raw2 = fs.readFileSync(oabs); if (raw2.length !== cur.length) throw new Error('It is being used right now.'); if (!dryRun) extend(oabs, raw2, back.subarray(cur.length), f.mtimeMs); rep.sessions.updated++; forkedNow.set(id, origin); check(buf, id, parts[1]); tell(f, id, 'done'); continue; }
          }
          if (!dryRun) st.forks[id] = origin;
        }
        const got = putTranscript(parts[1], id, buf, f);
        check(buf, id, parts[1]);
        tell(f, id, was.same < rep.sessions.same ? 'same' : 'done', got !== id ? 'Both sides had continued this session, so both conversations are kept' : '');
        if (got !== id) forkedNow.set(id, got);
        remember(f.rel, f, drel, null, null);
        if (!dryRun && got !== id) base[f.rel].fork = got;
        continue;
      }
      // Side files belonging to a session that was stored under another id.
      const si = parts[0] === 'projects' ? 2 : ['file-history', 'tasks', 'image-cache', 'uploads'].includes(parts[0]) ? 1 : -1;
      let from = null, to = null;
      if (si > 0 && parts.length > si + 1) {
        if (forkedNow.has(parts[si])) { from = parts[si]; to = forkedNow.get(from); parts[si] = to; }
      }
      const rel = parts.join('/');
      let ds = statOf(rel); const b = base[f.rel];
      if (b && b.ss === f.size && b.sm === f.mtimeMs && ds && b.ds === ds.size && b.dm === ds.mtimeMs) { rep.files.same++; continue; }
      try { if (ds && fs.realpathSync(f.abs) === fs.realpathSync(path.join(dst, ...parts))) { rep.files.same++; continue; } } catch { /* fine */ }
      let sb = fs.readFileSync(f.abs);
      if (rel.endsWith('.jsonl')) { sb = settled(sb); if (from) sb = retag(sb, from, to); }
      const s = sha256(sb);
      if (!ds) { write(rel, sb, f); rep.files.added++; remember(f.rel, f, rel, s, s); continue; }
      const db = fs.readFileSync(path.join(dst, ...parts)), d = sha256(db);
      if (s === d) { rep.files.same++; remember(f.rel, f, rel, s, s); continue; }
      if (rel.endsWith('.jsonl') && (isPrefix(sb, db) || isPrefix(db, sb))) { if (db.length < sb.length) { write(rel, sb, f); rep.files.updated++; remember(f.rel, f, rel, s, s); } else { rep.files.same++; remember(f.rel, f, rel, s, d); } continue; }
      if (b && !b.apart && b.s === s) { rep.files.same++; remember(f.rel, f, rel, s, d); continue; } // only dst changed
      if (b && !b.apart && b.d === d) { backup(rel, db); write(rel, sb, f); rep.files.updated++; remember(f.rel, f, rel, s, s); continue; } // only src changed
      // An index of notes: keep every line from both.
      if (/\/memory\/MEMORY\.md$/.test(rel)) { const A = db.toString('utf8'), lines = new Set(A.split('\n').map((x) => x.trim())), add = sb.toString('utf8').split('\n').filter((x) => x.trim() && !lines.has(x.trim())); if (add.length) { backup(rel, db); const m = Buffer.from(`${A.replace(/\n*$/, '\n')}${add.join('\n')}\n`); write(rel, m, f); rep.files.updated++; remember(f.rel, f, rel, s, sha256(m)); } else { rep.files.same++; remember(f.rel, f, rel, s, d); } continue; }
      // Personal instructions that were already different when the two sides first met stay separate.
      if ((!b || b.apart) && !rel.includes('/')) { rep.apart.push(rel); remember(f.rel, f, rel, s, d); if (!dryRun) base[f.rel].apart = true; continue; }
      // Changed on both sides: the newer one is used, the other is saved.
      rep.conflicts.push(rel);
      if (f.mtimeMs > ds.mtimeMs || (f.mtimeMs === ds.mtimeMs && s > d)) { backup(rel, db); write(rel, sb, f); rep.files.updated++; remember(f.rel, f, rel, s, s); } else { backup(rel, sb); remember(f.rel, f, rel, s, d); }
    } catch (e) { fail(f.rel, e); }
  }

  try { mergeHistory(src, dst, mapPath, rep, dryRun); } catch (e) { fail('history.jsonl', e); }
  try { mergeSettings(src, dst, st.peers[peer], rep, write, backup, dryRun); } catch (e) { fail('settings.json', e); }
  if (mcp) try { mergeMcp(opts.srcCompanion || companion(src), opts.dstCompanion || companion(dst), mapPath, rep, dryRun); } catch (e) { fail('MCP servers', e); }
  if (!dryRun) { st.peers[peer].last = new Date().toISOString(); st.peers[peer].path = path.resolve(src); Object.assign(st.forks, Object.fromEntries(Object.entries(srcForks).filter(([k]) => !st.forks[k] && !skipSession.has(k) && !forkedNow.has(k)))); const txt = JSON.stringify(st); let old = ''; try { old = fs.readFileSync(stateFile(dst), 'utf8'); } catch { /* first run */ } if (strip(old) !== strip(txt)) atomicWrite(stateFile(dst), txt); }
  return rep;
}
const rootOf = (forks, k) => { for (let i = 0; i < 20 && forks[k]; i++) k = forks[k]; return k; };
const strip = (s) => s.replace(/"last":"[^"]*"/g, '');

export const newReport = () => ({ sessions: { total: 0, added: 0, updated: 0, same: 0, kept: 0 }, files: { added: 0, updated: 0, same: 0 }, prompts: 0, settings: [], secretsSkipped: new Set(), mcp: [], forks: [], conflicts: [], apart: [], backups: 0, notCopied: new Set(), plugins: new Set(), problems: [] });

function mergeHistory(src, dst, mapPath, rep, dryRun) {
  let a; try { a = settled(fs.readFileSync(path.join(src, 'history.jsonl'))).toString('utf8'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  const f = path.join(dst, 'history.jsonl'); let cur = Buffer.alloc(0), there = true; try { cur = fs.readFileSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; there = false; }
  const key = (l) => { try { const o = JSON.parse(l); return `${o.timestamp}\u0000${o.display}\u0000${String(o.project ?? '').replace(/\\/g, '/')}`; } catch { return l; } };
  const set = new Set(cur.toString('utf8').split('\n').filter(Boolean).map(key)), add = [];
  for (const l of a.split('\n')) { if (!l) continue; let m = l; try { const o = JSON.parse(l); if (o.project) { const p = mapPath(o.project); if (p !== o.project) m = JSON.stringify({ ...o, project: p }); } } catch { /* keep as is */ } if (!set.has(key(m))) { set.add(key(m)); add.push(m); } }
  if (!add.length) return; rep.prompts += add.length; if (dryRun) return;
  const ts = (l) => { try { return Number(JSON.parse(l).timestamp) || 0; } catch { return 0; } };
  const text = Buffer.from(`${cur.length && cur[cur.length - 1] !== NL ? '\n' : ''}${add.map((l, i) => [ts(l), i, l]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]).join('\n')}\n`);
  if (!there) atomicWrite(f, text); else if (cur.length && settled(cur).length !== cur.length) throw new Error('It is being used right now.'); else extend(f, cur, text);
}

/** Removes anything that is, or could be, a login. */
export function cleanSettings(o, skipped = new Set()) {
  const c = structuredClone(o);
  for (const k of Object.keys(c)) if (LOGIN_SETTINGS.has(k)) { delete c[k]; skipped.add(k); }
  if (c.env && typeof c.env === 'object') for (const k of Object.keys(c.env)) if (LOGIN_ENV.test(k) || SECRET.test(k) || holdsSecret(c.env[k])) { delete c.env[k]; skipped.add(`env.${k}`); }
  if (c.env && !Object.keys(c.env).length) delete c.env;
  if (isObj(c.permissions)) for (const k of Object.keys(c.permissions)) if (Array.isArray(c.permissions[k])) c.permissions[k] = c.permissions[k].filter((x) => { if (holdsSecret(x)) skipped.add('a permission rule containing a secret'); return !holdsSecret(x); });
  for (const k of Object.keys(c)) if (!['env', 'permissions'].includes(k) && holdsSecret(c[k])) { delete c[k]; skipped.add(k); }
  return c;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function deepMerge(d, s, b, at, changed) {
  for (const k of Object.keys(s)) {
    if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
    const p = at ? `${at}.${k}` : k, bv = isObj(b) ? b[k] : undefined;
    if (!Object.hasOwn(d, k)) { d[k] = s[k]; changed.push(p); }
    else if (isObj(d[k]) && isObj(s[k])) deepMerge(d[k], s[k], bv, p, changed);
    else if (Array.isArray(d[k]) && Array.isArray(s[k])) { const add = s[k].filter((x) => !d[k].some((y) => same(x, y))); if (add.length) { d[k] = [...d[k], ...add]; changed.push(p); } }
    else if (!same(d[k], s[k]) && bv !== undefined && same(bv, d[k])) { d[k] = s[k]; changed.push(p); } // only src changed it
  }
}
function mergeSettings(src, dst, peerState, rep, write, backup, dryRun) {
  const s0 = readJson(path.join(src, 'settings.json'), null); if (!isObj(s0)) return;
  const s = cleanSettings(s0, rep.secretsSkipped);
  for (const [k, on] of Object.entries(s.enabledPlugins || {})) if (on) rep.plugins.add(k);
  const f = path.join(dst, 'settings.json'), d = readJson(f, {}), before = JSON.stringify(d), changed = [];
  if (!isObj(d)) throw new Error('not a JSON object');
  deepMerge(d, s, peerState.settings, '', changed);
  if (changed.length) { if (before !== '{}') backup('settings.json', fs.readFileSync(f)); write('settings.json', JSON.stringify(d, null, 2) + '\n'); rep.settings.push(...changed); }
  if (!dryRun) peerState.settings = s;
}
function mergeMcp(sf, df, mapPath, rep, dryRun) {
  const s = readJson(sf, null); if (!s) return;
  const d = readJson(df, {}); let n = 0;
  const add = (from, to, label) => { for (const [k, v] of Object.entries(from || {})) if (k !== '__proto__' && !Object.hasOwn(to, k)) { to[k] = v; rep.mcp.push(label ? `${k} (${label})` : k); n++; } };
  if (isObj(s.mcpServers)) add(s.mcpServers, (d.mcpServers ||= {}));
  for (const [p, v] of Object.entries(s.projects || {})) if (p !== '__proto__' && isObj(v?.mcpServers) && Object.keys(v.mcpServers).length) { const q = mapPath(p); d.projects ||= {}; d.projects[q] ||= {}; add(v.mcpServers, (d.projects[q].mcpServers ||= {}), path.basename(q)); }
  if (n && !dryRun) { atomicWrite(df, JSON.stringify(d, null, 2)); }
}

// ---------- the two ways to use it ----------

export function looksLikeConfigDir(d) { return ['projects', 'settings.json', '.claude.json', 'history.jsonl', '.credentials.json'].some((x) => fs.existsSync(path.join(d, x))); }
/** The true location of a folder, also when its last parts do not exist yet but a parent is a link. */
const trueDir = (p) => { try { return fs.realpathSync(p); } catch { const up = path.dirname(p); return up === p ? p : path.join(trueDir(up), path.basename(p)); } };
function assertSeparate(a, b) {
  const x = trueDir(path.resolve(a)), y = trueDir(path.resolve(b));
  if (x === y) throw new Error('Both sides are the same folder, so there is nothing to sync.');
  if (x.startsWith(y + path.sep) || y.startsWith(x + path.sep)) throw new Error('One folder is inside the other. Choose separate folders.');
}
const locks = (dirs, fn) => dirs.sort().reduceRight((next, d) => () => withLock(path.join(d, '.sessionferry'), next), fn)();

/** Two accounts on one computer, each with its own Claude Code folder. */
export function syncAccounts(a, b, { oneWay = false, dryRun = false, mcp = true, maps = [], keepForever = false, hooks = {} } = {}) {
  a = expand(a); b = expand(b); assertSeparate(a, b);
  if (!fs.existsSync(a)) throw new Error(`I can't find ${a}`);
  if (!dryRun) mkdirp(b);
  const run = () => {
    const there = merge(a, b, { dryRun, mcp, maps, ...hooks });
    const back = oneWay || (dryRun && !fs.existsSync(b)) ? null : merge(b, a, { dryRun, mcp, maps: maps.map(([x, y]) => [y, x]), ...hooks, ...hooks.incoming?.(path.basename(b)) });
    if (keepForever && !dryRun) for (const d of oneWay ? [b] : [a, b]) keepHistory(d);
    return { mode: 'accounts', a, b, there, back, retention: [a, b].filter((d) => fs.existsSync(d)).map((d) => [d, retention(d)]) };
  };
  return dryRun ? run() : locks([a, b], run);
}

/** Two computers through a shared folder. Each writes only its own part, so cloud drives never see edit conflicts. */
export function syncFolder(hub, { configDir = defaultConfigDir(), dryRun = false, mcp = false, maps = [], keepForever = false, hooks = {}, code = '' } = {}) {
  hub = expand(hub); configDir = expand(configDir); assertSeparate(hub, configDir);
  if (!fs.existsSync(hub)) throw new Error(`I can't find the shared folder ${hub}. Check that your cloud drive is running.`);
  if (dryRun && !fs.existsSync(path.join(hub, 'SessionFerry sync'))) throw new Error('This shared folder has not been used yet, so there is nothing to preview.');
  mkdirp(configDir);
  const h = H.openHub(hub, code), me = machineId(configDir), mine = H.mirror(h, me); mkdirp(mine);
  return locks([configDir, h.local], () => {
    const from = [];
    for (const n of H.machines(h)) {
      if (n === me) continue;
      let name = 'another computer';
      try {
        const problems = []; H.pull(h, n, (m) => problems.push(m));
        const dir = H.mirror(h, n), info = readJson(path.join(dir, '.sessionferry', 'machine.json'), null);
        if (!info || typeof info.home !== 'string') { from.push({ name, error: `${problems[0] ? `${problems[0]}. ` : 'its files are still arriving from the cloud. '}Try again in a minute` }); continue; }
        name = String(info.name || name).slice(0, 60);
        const report = merge(dir, configDir, { dryRun, mcp, maps: [...maps, [info.home, os.homedir()]], peer: n, followLinks: false, srcCompanion: path.join(dir, '.sessionferry', 'mcp.json'), ...hooks, ...hooks.incoming?.(name) });
        for (const p of problems) { report.problems.push(p); hooks.onProblem?.(name, p); }
        from.push({ name, report });
      } catch (e) { from.push({ name, error: e.message }); }
    }
    const push = merge(configDir, mine, { dryRun, mcp, peer: 'self', dstCompanion: path.join(mine, '.sessionferry', 'mcp.json'), ...hooks, onSession: hooks.onPush });
    if (!dryRun) {
      const info = { name: os.hostname(), home: os.homedir(), platform: process.platform }, mf = path.join(mine, '.sessionferry', 'machine.json'); let old = null; try { old = readJson(mf, null); } catch { /* rewrite */ }
      if (!same(old, info)) atomicWrite(mf, JSON.stringify(info));
      const forks = Buffer.from(JSON.stringify({ forks: loadState(mine).forks })), extra = ['machine.json', ...(mcp ? ['mcp.json'] : [])].map((x) => ({ rel: `.sessionferry/${x}`, abs: path.join(mine, '.sessionferry', x) })).filter((x) => fs.existsSync(x.abs)).map((x) => { const st = fs.statSync(x.abs); return { ...x, size: st.size, mtimeMs: st.mtimeMs, mode: st.mode }; });
      const all = fs.readdirSync(mine).filter((x) => x !== '.sessionferry').flatMap((x) => { const a = path.join(mine, x), st = fs.statSync(a); return st.isDirectory() ? walk(a).map((f) => ({ ...f, rel: `${x}/${f.rel}` })) : [{ rel: x, abs: a, size: st.size, mtimeMs: st.mtimeMs, mode: st.mode }]; });
      H.push(h, me, [...all, { rel: '.sessionferry/state.json', data: forks, size: forks.length, mtimeMs: Number.parseInt(sha256(forks).slice(0, 10), 16), mode: 0 }, ...extra]);
      if (keepForever) keepHistory(configDir);
    }
    return { mode: 'folder', hub, configDir, me, from, push, code: h.code, created: h.created, retention: [[configDir, retention(configDir)]] };
  });
}
/** Something that stays the same when the computer's network name changes, but differs on a cloned disk. */
function hardware() {
  const run = (c, a, re) => { try { return spawnSync(c, a, { encoding: 'utf8', timeout: 5000, windowsHide: true }).stdout?.match(re)?.[1]; } catch { return ''; } };
  let id = ''; if (process.platform === 'darwin') id = run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], /"IOPlatformUUID" = "([^"]+)"/); else if (process.platform === 'win32') id = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], /MachineGuid\s+REG_SZ\s+(\S+)/); else try { id = fs.readFileSync('/etc/machine-id', 'utf8').trim(); } catch { /* use the name */ }
  return id || os.hostname();
}
function machineId(configDir) {
  const f = path.join(dataDir(), 'machine.json'); let m = null; try { m = readJson(f, null); } catch { /* new one */ }
  const ids = isObj(m?.ids) ? m.ids : {}, tag = sha256(`${hardware()}|${os.homedir()}`).slice(0, 12);
  if (!ids[tag]) { ids[tag] = crypto.randomBytes(5).toString('hex'); atomicWrite(f, JSON.stringify({ ids })); }
  return `${ids[tag]}-${sha256(path.resolve(configDir)).slice(0, 6)}`;
}

export function retention(dir) { try { const v = readJson(path.join(dir, 'settings.json'), {})?.cleanupPeriodDays; return typeof v === 'number' ? v : 30; } catch { return null; } }
export function keepHistory(dir, days = 3650) {
  const f = path.join(dir, 'settings.json'), s = readJson(f, {});
  if ((s.cleanupPeriodDays ?? 30) >= days) return false;
  if (fs.existsSync(f)) atomicWrite(path.join(dir, '.sessionferry', 'backups', `settings-${Date.now()}.json`), fs.readFileSync(f));
  s.cleanupPeriodDays = days; atomicWrite(f, JSON.stringify(s, null, 2) + '\n'); return true;
}

export function describe(r, { verbose = false } = {}) {
  const out = [];
  const one = (title, x) => {
    const s = x.sessions, bits = [];
    if (s.added) bits.push(`${plural(s.added, 'session')} added`);
    if (s.updated) bits.push(`${plural(s.updated, 'session')} brought up to date`);
    if (s.kept) bits.push(`${plural(s.kept, 'session')} kept as a separate copy because both sides continued it`);
    if (x.files.added || x.files.updated) bits.push(`${plural(x.files.added + x.files.updated, 'other file')} (memory, skills, checkpoints and so on)`);
    if (x.prompts) bits.push(`${plural(x.prompts, 'typed prompt')} added to history`);
    if (x.settings.length) bits.push(`settings updated: ${x.settings.join(', ')}`);
    if (x.mcp.length) bits.push(`MCP servers added: ${x.mcp.join(', ')}`);
    out.push(`${title}: ${bits.length ? bits.join('; ') : 'already up to date'} (${plural(s.total, 'session')} checked)`);
    if (x.conflicts.length) out.push(`  Changed on both sides, newer one used, other one saved in .sessionferry/backups: ${x.conflicts.slice(0, 10).join(', ')}${x.conflicts.length > 10 ? ` and ${x.conflicts.length - 10} more` : ''}`);
    if (x.apart.length) out.push(`  Different on each side, so each keeps its own: ${x.apart.join(', ')}`);
    if (x.secretsSkipped.size) out.push(`  Not copied because they are logins or secrets: ${[...x.secretsSkipped].join(', ')}`);
    if (x.problems.length) out.push(`  NOT SYNCED (${x.problems.length}): ${x.problems.slice(0, 10).join(' | ')}`);
    if (verbose && x.notCopied.size) out.push(`  Unknown items left alone: ${[...x.notCopied].join(', ')}`);
  };
  if (r.mode === 'accounts') { one(`${r.a} -> ${r.b}`, r.there); if (r.back) one(`${r.b} -> ${r.a}`, r.back); } else {
    for (const f of r.from) f.error ? out.push(`From ${f.name}: skipped, ${f.error}`) : one(`From ${f.name}`, f.report);
    if (!r.from.length) out.push('No other computer has synced to this folder yet.');
    one('From this computer to the shared folder', r.push);
    if (r.created) out.push(`Pairing code for your other computer: ${r.code}`);
  }
  const plugins = new Set([...(r.there?.plugins || []), ...(r.back?.plugins || []), ...(r.from || []).flatMap((f) => [...(f.report?.plugins || [])])]);
  if (plugins.size) out.push(`Plugins used: ${[...plugins].join(', ')}. If one is missing on the other side, install it there with: claude plugin install <name>`);
  for (const [d, days] of r.retention) if (days !== null && days < 365) out.push(`Heads-up: Claude Code deletes sessions in ${d} after ${days} days. Add --keep-forever to stop that.`);
  return out.join('\n');
}
export const hadProblems = (r) => [r.there, r.back, r.push, ...(r.from || []).map((f) => f.report)].some((x) => x?.problems.length) || (r.from || []).some((f) => f.error);
