// Runs a sync as a list of visible items: each one is copied, read back, checked, and retried if it fails.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { Worker, parentPort } from 'node:worker_threads';
import * as C from './code.mjs';
import * as V from './vault.mjs';
import * as codex from './targets/codex.mjs';
import * as opencode from './targets/opencode.mjs';
import * as chatgpt from './targets/chatgpt.mjs';
import { chatSession, readClaudeCode } from './session.mjs';
import { copyExtras } from './extras.mjs';
import { extends_, trail } from './normalize.mjs';
import { atomicWrite, dataDir, dropLocks, expand, mkdirp, plural, readJson, safeName, sha256, sleepSync, withLock } from './util.mjs';

const TARGETS = { codex, opencode };
const tilde = (p) => (p && p.startsWith(os.homedir()) ? '~' + p.slice(os.homedir().length) : p || '');

export function transcripts(dir) {
  const out = []; let ps = []; try { ps = fs.readdirSync(path.join(dir, 'projects'), { withFileTypes: true }); } catch { return out; }
  for (const p of ps) {
    let names = []; try { if (!fs.statSync(path.join(dir, 'projects', p.name)).isDirectory()) continue; names = fs.readdirSync(path.join(dir, 'projects', p.name)); } catch { continue; }
    for (const f of names) if (/^[0-9a-f-]{36}\.jsonl$/i.test(f)) { const file = path.join(dir, 'projects', p.name, f), t = { file, id: f.slice(0, -6), dir: p.name, size: 0, mtimeMs: 0 }; try { const st = fs.statSync(file); if (st.size) out.push({ ...t, size: st.size, mtimeMs: st.mtimeMs }); } catch { out.push({ ...t, broken: true }); } }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}
function accountDirs() {
  const h = os.homedir(), out = [C.defaultConfigDir()];
  for (const n of fs.readdirSync(h)) if (/^\.claude[-_.]/.test(n) && !/^\.claude\.json/.test(n)) { const p = path.join(h, n); try { if (fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'projects'))) out.push(p); } catch { /* skip */ } }
  return [...new Set(out)];
}
function cloudFolder() {
  const h = os.homedir(), c = [path.join(h, 'Library/Mobile Documents/com~apple~CloudDocs'), path.join(h, 'Dropbox'), path.join(h, 'OneDrive'), path.join(h, 'Google Drive/My Drive')];
  try { for (const n of fs.readdirSync(path.join(h, 'Library/CloudStorage'))) c.unshift(path.join(h, 'Library/CloudStorage', n, n.startsWith('GoogleDrive') ? 'My Drive' : '')); } catch { /* not macOS */ }
  const hit = c.find((p) => fs.existsSync(p)); return hit ? path.join(hit, 'SessionFerry') : '';
}
const appChatsDir = () => path.join(os.homedir(), 'SessionFerry', 'Claude chats');

/** What is on this computer, in the shape the sync screen shows. */
export async function discover() {
  const accts = accountDirs(), idx = V.loadIndex(), chats = Object.keys(idx.chats).length, ex = await V.findExports('~/Downloads'), waiting = ex.found, wrong = ex.rejected.at(-1), who = waiting.at(-1)?.accounts[0]?.email;
  const cx = codex.detect(), oc = opencode.detect(), codeIds = accts.map((d) => `code:${d}`);
  const from = accts.map((d, i) => { const n = transcripts(d).length; return { id: `code:${d}`, label: i || accts.length > 1 ? `Claude Code (${tilde(d)})` : 'Claude Code', short: accts.length > 1 ? path.basename(d) : 'Claude Code', note: n ? `${plural(n, 'session')}${accts.length > 1 ? '' : `, with memory, skills and settings`}` : `No sessions found in ${tilde(d)}`, count: n, off: !n }; });
  from.push({ id: 'app', label: 'Claude app chats and projects', short: 'Claude app', count: chats, unit: 'chat', off: !chats && !waiting.length, note: chats || waiting.length ? `${chats ? `${plural(chats, 'chat')} saved` : 'Nothing saved yet'}${waiting.length ? `. New export in Downloads${who ? `, from ${who}` : `: ${path.basename(waiting.at(-1).file)}`}` : `. Last export: ${idx.imports.at(-1)?.at.slice(0, 10)}`}` : wrong ? `${path.basename(wrong.file)} is ${wrong.why}.` : ex.unreadable ? `SessionFerry is not allowed to open your Downloads folder.${process.platform === 'darwin' ? ' Allow it in System Settings, Privacy & Security, Files and Folders.' : ''}` : 'In Claude on the web or desktop, go to Settings, Privacy, Export data. Save the file from the email in Downloads. It then appears here.' });
  const to = [];
  for (const d of accts) if (accts.length > 1) to.push({ id: `acct:${d}`, label: `Claude Code (${tilde(d)})`, short: path.basename(d), note: 'Exact copy, both ways', not: ['app', `code:${d}`] });
  to.push({ id: 'acct-new', label: accts.length > 1 ? 'A new Claude Code account' : 'Another Claude Code account', short: 'Other account', note: 'On this computer. Exact copy, both ways', fields: [{ key: 'path', label: 'Folder for the other account', value: '~/.claude-second' }], not: ['app'] });
  to.push({ id: 'claude-app', label: 'Claude app, another account', short: 'New account', note: 'Claude there can search and read every chat', not: codeIds });
  to.push({ id: 'codex', label: 'OpenAI Codex', short: 'OpenAI Codex', note: cx.found ? 'Continue them in the terminal or the Codex app' : 'Not installed on this computer', off: !cx.found });
  to.push({ id: 'opencode', label: 'OpenCode', short: 'OpenCode', note: oc.found ? (oc.broken ? 'Installed, but it does not start' : 'Continue them in OpenCode') : 'Not installed on this computer', off: !oc.found || oc.broken });
  to.push({ id: 'chatgpt', label: 'ChatGPT', short: 'ChatGPT', note: 'As files to add to ChatGPT projects' });
  to.push({ id: 'folder', label: 'Another computer', short: 'Shared folder', note: 'Encrypted, through a cloud or USB folder', fields: [{ key: 'path', label: 'Shared folder', value: tilde(cloudFolder()), hint: 'For example ~/Dropbox' }, { key: 'code', label: 'Pairing code from the other computer', hint: 'Leave empty on the first computer' }], not: ['app'] });
  return { from, to, demo: !!process.env.SESSIONFERRY_DEMO };
}

// ---------- the job, seen from the page ----------

export function startJob(req) {
  const S = { state: 'running', title: 'Getting ready', say: '', items: [], next: [], startedAt: Date.now(), req: { from: req.from, to: req.to } }, flag = new Int32Array(new SharedArrayBuffer(4)), by = new Map(), subs = new Set();
  const w = new Worker(globalThis.__ferryEntry, { workerData: { ferryJob: { kind: 'sync', req, flag } }, stdout: true, stderr: true });
  const on = (m) => {
    if (m.t === 'item') { let i = by.get(m.id); if (!i) { i = { id: m.id }; by.set(m.id, i); S.items.push(i); } Object.assign(i, m.v); } else if (m.t === 'set') Object.assign(S, m.v);
    if (S.state !== 'running') rest();
    subs.forEach((f) => f(m, S));
  };
  const thread = w.threadId, locks = [path.join(dataDir(), 'run'), V.vaultDir(), path.join(dataDir(), 'hub'), ...[req.from.replace(/^code:/, ''), req.to.replace(/^acct:/, ''), req.path].filter((x) => x && /[\\/~]/.test(x)).map((x) => path.join(expand(x), '.sessionferry'))];
  const end = (msg) => { if (S.state !== 'running') return; S.state = 'failed'; S.title = 'The sync stopped'; S.say = `${msg} What was already synced is safe.`; rest(); subs.forEach((f) => f({ t: 'end' }, S)); };
  const rest = () => { for (const i of S.items) if (['waiting', 'working', 'retrying'].includes(i.state)) i.state = 'stopped'; };
  w.on('message', on); w.on('error', (e) => end(`${e.message}.`)); w.on('exit', () => { dropLocks(locks, thread); end('It ended early.'); });
  const job = { get state() { return S.state; }, view: () => S, listen: (f) => subs.add(f), done: null, stop: () => { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); if (S.state === 'running') S.say = 'Stopping after the current item.'; } };
  job.done = new Promise((ok) => w.on('exit', () => ok(S)));
  return job;
}

// ---------- inside the worker ----------

const set = (v) => parentPort.postMessage({ t: 'set', v }), item = (id, v) => parentPort.postMessage({ t: 'item', id, v });
const WAITS = [1000, 4000];
const human = (m, where = '') => { const p = String(m).match(/'([^']+)'/)?.[1] || where; return String(m).replace(/^ENOSPC\b.*/s, 'The disk is full.').replace(/^E(ACCES|PERM|ROFS)\b.*/s, () => `SessionFerry is not allowed to write to ${tilde(p) || 'that folder'}. Change its permissions or choose another folder.`).replace(/^ENOENT\b.*/s, () => `${tilde(p) || 'A file or folder'} is missing.`); };

let flag = null; const stopped = () => !!flag && Atomics.load(flag, 0) === 1;
/** Waits, but wakes up at once if the user presses Stop. */
const pause = (ms) => { if (flag) Atomics.wait(flag, 0, 0, ms); else sleepSync(ms); };
export async function runSync(req, f) {
  flag = f || null;
  try {
    const r = await withLock(path.join(dataDir(), 'run'), () => (req.to.startsWith('acct') || req.to === 'folder' ? claudeToClaude(req) : req.to === 'claude-app' ? toClaudeApp() : toOther(req)));
    if (stopped()) set({ state: 'stopped', title: 'Stopped', say: 'What was already synced is safe. Press Try again to do the rest.', next: [] }); else set({ state: r.failed ? 'partial' : 'done', ...r });
  } catch (e) { set({ state: 'failed', title: e.code === 'NEEDCODE' ? 'Pairing code needed' : 'The sync could not start', say: human(e.message, req.path ? expand(req.path) : '') }); }
}
function titleFast(file) {
  // Title without parsing a whole large file: look at both ends.
  try {
    const st = fs.statSync(file), fd = fs.openSync(file, 'r'), n = Math.min(st.size, 262144), a = Buffer.alloc(n), b = Buffer.alloc(n); fs.readSync(fd, a, 0, n, 0); fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd);
    const lines = `${b}\n${a}`.split('\n').reverse(); let first = '';
    for (const k of [['custom-title', 'customTitle'], ['ai-title', 'aiTitle'], ['summary', 'summary']]) for (const l of `${a}\n${b}`.split('\n').reverse()) if (l.includes(`"${k[0]}"`)) { try { const o = JSON.parse(l); if (o.type === k[0] && o[k[1]]) return o[k[1]]; } catch { /* cut line */ } }
    for (const l of a.toString().split('\n')) if (l.includes('"type":"user"')) { try { const o = JSON.parse(l), c = o.message?.content, t = typeof c === 'string' ? c : c?.find?.((x) => x.type === 'text')?.text; if (o.type === 'user' && t && !o.isMeta && !t.startsWith('<')) { first = t; break; } } catch { /* cut line */ } }
    return first.replace(/\s+/g, ' ').slice(0, 100) || 'Untitled session';
  } catch { return 'Untitled session'; }
}
function cwdFast(file) { try { const fd = fs.openSync(file, 'r'), b = Buffer.alloc(65536), n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); return b.toString('utf8', 0, n).match(/"cwd":"((?:[^"\\]|\\.)*)"/)?.[1].replace(/\\\\/g, '\\') || ''; } catch { return ''; } }

function claudeToClaude(req) {
  const src = expand(req.from.slice(5)), folder = req.to === 'folder', dst = folder ? expand(req.path) : req.to === 'acct-new' ? expand(req.path || '~/.claude-second') : expand(req.to.slice(5));
  if (folder && !req.path) throw new Error('Choose a shared folder first.');
  if (folder) { const parent = path.dirname(dst); if (!fs.existsSync(dst) && fs.existsSync(parent)) mkdirp(dst); }
  if (!folder && fs.existsSync(dst) && fs.readdirSync(dst).length && !C.looksLikeConfigDir(dst) && !fs.existsSync(path.join(dst, '.sessionferry'))) throw new Error(`${dst} already has other files in it. Choose a new or empty folder.`);
  set({ title: folder ? 'Syncing with your shared folder' : `Syncing with ${tilde(dst)}`, say: '', ends: ['Claude Code', folder ? 'Shared folder' : req.to === 'acct-new' ? 'Other account' : path.basename(dst)] });
  const seen = new Map(), info = (f, id) => { let i = seen.get(id); if (!i) { i = { title: titleFast(f.abs), project: cwdFast(f.abs) }; seen.set(id, i); } return i; };
  for (const t of transcripts(src)) item(t.id, { title: titleFast(t.file), project: tilde(cwdFast(t.file)), state: 'waiting', detail: '' });
  item('extras', { title: 'Memory, skills, checkpoints and settings', state: 'waiting', extra: true });
  const final = new Map(), extra = []; let r, tries = 0;
  for (;; tries++) {
    const bad = new Map(); extra.length = 0;
    const hooks = {
      onSession: (f, id, state, detail) => { const p = final.get(id); if (state === 'working') { if (!p) item(id, { ...info(f, id), project: tilde(info(f, id).project), state: 'working' }); return; } if (!(p === 'done' && state === 'same')) { final.set(id, state); item(id, { state, detail: detail || '' }); } },
      stopped, incoming: (name) => ({ onSession: (f, id, state, detail) => hooks.onSession(f, id, state, detail || (state === 'done' ? `Came from ${name}` : '')) }), onPush: (f, id, state, detail) => { if (state !== 'same' || !final.has(id)) hooks.onSession(f, id, state, detail); },
      onProblem: (rel, m) => { const id = rel.match(/^projects\/[^/]+\/([0-9a-f-]{36})\.jsonl$/)?.[1]; if (id) bad.set(id, m); else extra.push(`${rel}: ${human(m)}`); },
    };
    item('extras', { state: 'working' });
    try { r = folder ? C.syncFolder(dst, { configDir: src, hooks, code: req.code }) : C.syncAccounts(src, dst, { hooks }); } catch (e) { if (tries >= WAITS.length || e.code === 'NEEDCODE' || stopped()) throw e; set({ say: `${human(e.message, dst)} Trying again.` }); pause(WAITS[tries]); continue; }
    if (stopped()) return { failed: 0 };
    for (const f of r.from || []) if (f.error) extra.push(`From ${f.name}: ${f.error}`);
    if ((!bad.size && !extra.length) || tries >= WAITS.length) { for (const [id, m] of bad) item(id, { state: 'failed', detail: human(m) }); item('extras', extra.length ? { state: 'failed', detail: extra.slice(0, 5).join('. ') } : { state: reports(r).some((x) => x.files.added + x.files.updated + x.settings.length + x.prompts + x.mcp.length) ? 'done' : 'same', detail: extrasText(r) }); const failed = bad.size + (extra.length ? 1 : 0); return { failed, ...wrap(failed, final), next: nextClaude(folder, dst, r) }; }
    for (const [id, m] of bad) { final.delete(id); item(id, { state: 'retrying', attempt: tries + 2, detail: human(m) }); } if (extra.length) item('extras', { state: 'retrying', attempt: tries + 2, detail: extra[0] });
    pause(WAITS[tries]);
  }
}
const reports = (r) => [r.there, r.back, r.push, ...(r.from || []).map((f) => f.report)].filter(Boolean);
function extrasText(r) {
  const R = reports(r), n = R.reduce((s, x) => s + x.files.added + x.files.updated, 0), sec = new Set(R.flatMap((x) => [...x.secretsSkipped])), con = R.flatMap((x) => x.conflicts), out = [n ? `${plural(n, 'file')} copied` : 'Already up to date'];
  const apart = new Set(R.flatMap((x) => x.apart)), mc = new Set(R.flatMap((x) => x.mcp)); if (apart.size) out.push(`${[...apart].join(' and ')} ${apart.size === 1 ? 'is' : 'are'} different in each account, so each keeps its own`); if (mc.size) out.push(`MCP servers copied with their settings: ${[...mc].join(', ')}`);
  if (sec.size) out.push(`Logins and secrets were left out: ${[...sec].join(', ')}`); if (con.length) out.push(`Changed on both sides, so the newer one is used and the other is saved in the .sessionferry/backups folder next to it: ${[...new Set(con)].slice(0, 5).join(', ')}`);
  return out.join('. ');
}
const wrap = (failed, final) => { const n = [...final.values()].filter((x) => x === 'done').length, s = final.size - n; return { title: failed ? `Finished, but ${plural(failed, 'item')} failed` : n ? `${plural(n, 'session')} synced` : 'Everything is up to date', say: `${n ? `Every copy was compared with its original and matches. ` : ''}${s && n ? `${plural(s, 'other was', 'others were')} already up to date. ` : s && !failed ? 'Nothing had changed since the last sync. ' : ''}${failed ? 'Failed items were tried 3 times. Each one shows the reason.' : ''}`.trim() }; };
function nextClaude(folder, dst, r) {
  const out = [], days = r.retention.filter(([, d]) => d !== null && d < 365);
  if (folder) out.push(...(r.from.length ? [{ text: 'When you switch computers, sync there too.' }] : [{ text: 'On your other computer, open SessionFerry, choose "Another computer", pick the same folder and enter this pairing code. Keep the code private.', code: r.code }]));
  else if (path.resolve(dst) !== path.join(os.homedir(), '.claude')) { const c = process.platform === 'win32' ? `$env:CLAUDE_CONFIG_DIR="${dst}"; claude` : `CLAUDE_CONFIG_DIR="${dst}" claude`; out.push({ text: 'Start Claude Code in the other account with this command. Sign in once, then type /resume to pick a session.', code: c }); }
  if (days.length) out.push({ text: `Claude Code deletes sessions after ${days[0][1]} days.`, action: 'keep', arg: days.map(([d]) => d).join('\n'), label: 'Keep them for 10 years' });
  return out;
}

let adds = [];
async function ensureVault() {
  set({ say: 'Reading your Claude export...' });
  const r = await V.autoImport('~/Downloads');
  const fresh = r.failed.filter((f) => !f.rejected);
  for (const f of fresh) item(`export:${f.file}`, { title: path.basename(f.file), state: 'failed', detail: f.error });
  for (const f of r.imported) item(`export:${f.file}`, { title: `Read ${path.basename(f.file)}`, state: 'done', word: 'Done', detail: `${plural(f.chats.found, 'chat')}, ${plural(f.messages, 'message')}, ${plural(f.projects.found, 'project')}${f.problems.length ? `. ${f.problems[0]}` : ''}` });
  for (const f of r.needsConfirm) item(`export:${f.file}`, { title: path.basename(f.file), state: 'needs', detail: `This export is from a different account (${f.account}).` });
  adds = r.needsConfirm.map((f) => ({ text: `${path.basename(f.file)} is from ${f.account}. Add it to this history as well?`, action: 'add', arg: f.file, label: 'Add it' }));
  const idx = V.loadIndex(); if (!Object.keys(idx.chats).length && !Object.keys(idx.projects).length) throw new Error(r.failed[0]?.error || 'No Claude export was found in Downloads.');
  return { idx, failed: fresh.length };
}
async function toClaudeApp() {
  set({ title: 'Preparing your Claude app history', ends: ['Claude app', 'New account'] });
  let { idx, failed } = await ensureVault();
  item('verify', { title: 'Compare every chat with the export', state: 'working', word: 'Match' }); const v = await V.verify();
  item('verify', { state: v.ok ? 'done' : 'failed', detail: v.ok ? `${plural(v.chats, 'chat')} and ${plural(v.messages, 'message')} match` : v.bad.slice(0, 3).join('. ') }); if (!v.ok) failed++;
  item('kit', { title: 'Files to rebuild your projects', state: 'working', word: 'Ready' }); let k; try { k = V.makeKit(); item('kit', { state: 'done', detail: `${plural(k.projects, 'project')}${k.missing ? `. ${plural(k.missing, 'file')} not in Anthropic's export; the page names them` : ''}` }); } catch (e) { failed++; item('kit', { state: 'failed', detail: human(e.message) }); }
  const g = V.gaps().length; if (g) item('gaps', { title: 'Attached files that are not in the export', state: 'needs', detail: `Anthropic leaves ${plural(g, 'attached file')} out. Add ${g === 1 ? 'it' : 'them'} from your own ${g === 1 ? 'copy' : 'copies'} if you still need ${g === 1 ? 'it' : 'them'}.` });
  return { failed, title: failed ? 'Finished with problems' : 'Your history is ready for the new account', say: `${plural(Object.keys(idx.chats).length, 'chat')} and ${plural(Object.keys(idx.projects).length, 'project')} are saved and match the export.`, next: [...adds, { text: 'In Claude Desktop, sign in to the new account and open sessionferry.mcpb to install it. Then ask Claude about any old chat.', ...(fs.existsSync(path.join(path.dirname(globalThis.__ferryEntry), 'sessionferry.mcpb')) ? { action: 'mcpb', label: 'Install' } : {}) }, ...(g ? [{ text: `${plural(g, 'attached file')} ${g === 1 ? 'was' : 'were'} not in the export.`, action: 'missing', label: 'Show the list' }] : []), ...(k ? [{ text: 'To have your projects in the new sidebar and on your phone, follow the rebuild page.', action: 'kit', label: 'Open the page' }] : [])] };
}

const ledgerFile = () => path.join(dataDir(), 'ledger.json');
/** Keep a compressed copy of the untouched original, since Claude Code deletes old sessions. A copy is replaced only by one that continues it. */
function archive(t, from) {
  const out = path.join(dataDir(), 'originals', `${safeName(path.basename(from).replace(/^\./, ''))}-${sha256(path.resolve(from)).slice(0, 6)}`, t.dir);
  const put = (f, n) => {
    const o = path.join(out, `${n}.gz`), st = fs.statSync(f); let old = null; try { if (Math.abs(fs.statSync(o).mtimeMs - st.mtimeMs) < 2) return; old = zlib.gunzipSync(fs.readFileSync(o)); } catch { /* new, or unreadable */ }
    const now = fs.readFileSync(f); if (old && !(old.length <= now.length && old.equals(now.subarray(0, old.length)))) fs.renameSync(o, path.join(out, `${n}.${sha256(old).slice(0, 8)}.gz`));
    atomicWrite(o, zlib.gzipSync(now), { mtime: new Date(st.mtimeMs) });
  };
  put(t.file, `${t.id}.jsonl`); const side = t.file.slice(0, -6);
  if (fs.existsSync(side)) for (const r of fs.readdirSync(side, { recursive: true })) if (fs.statSync(path.join(side, String(r))).isFile()) put(path.join(side, String(r)), path.join(t.id, String(r)));
}

async function toOther(req) {
  const app = req.from === 'app', name = { codex: 'OpenAI Codex', opencode: 'OpenCode', chatgpt: 'ChatGPT' }[req.to]; if (!name) throw new Error('Choose where to sync to.');
  set({ title: `Syncing to ${name}`, ends: [app ? 'Claude app' : 'Claude Code', name] }); let failed = 0;
  const jobs = [], source = app ? 'app' : sha256(path.resolve(expand(req.from.slice(5)))).slice(0, 12);
  if (app) { const e = await ensureVault(); failed += e.failed; mkdirp(appChatsDir()); for (const [id, m] of Object.entries(e.idx.chats)) jobs.push({ id, title: m.name || 'Untitled chat', project: e.idx.projects[m.project]?.name || '', src: m.sha, load: () => { const c = V.loadChat(id, e.idx).chat; return c.chat_messages.length ? [chatSession(c, appChatsDir())] : []; }, group: m.project || 'chats', updated: m.updated }); jobs.sort((a, b) => String(b.updated).localeCompare(String(a.updated))); } else { const fd = expand(req.from.slice(5)); if (!fs.existsSync(fd)) throw new Error(`I can't find the folder ${tilde(fd)}.`); for (const t of transcripts(fd)) { const cwd = cwdFast(t.file); jobs.push({ id: t.id, title: titleFast(t.file), project: tilde(cwd), src: `${t.size}:${Math.round(t.mtimeMs)}`, load: () => { if (t.broken) throw new Error('This session is a link to a file that is no longer there.'); archive(t, fd); return readClaudeCode(t.file, t.id); }, group: cwd || t.dir }); } }
  if (!jobs.length && !(app && req.to === 'chatgpt' && Object.keys(V.loadIndex().projects).length)) throw new Error('There is nothing to sync yet.');
  for (const j of jobs) item(j.id, { title: j.title, project: j.project, state: 'waiting' });
  if (!app && req.to !== 'chatgpt') item('extras', { title: 'Instructions, memory, skills and commands', state: 'waiting', extra: true });
  const final = new Map(), r = req.to === 'chatgpt' ? await toFiles(jobs, app, final, app ? 'Claude app' : path.resolve(expand(req.from.slice(5))) === path.join(os.homedir(), '.claude') ? 'Claude Code' : `Claude Code ${path.basename(expand(req.from.slice(5)))} ${source.slice(0, 6)}`) : await toSessions(TARGETS[req.to], jobs, final, app, source);
  failed += r.failed;
  if (stopped()) return { failed: 0 };
  if (!app && req.to !== 'chatgpt') { item('extras', { state: 'working' }); const x = copyExtras(expand(req.from.slice(5)), req.to); item('extras', { state: x.problems.length ? 'failed' : 'done', detail: [...x.did, ...x.problems].join('. ') || 'Nothing to copy' }); if (x.problems.length) failed++; }
  const w = wrap(failed, final); if (!failed && !final.size && r.projects) Object.assign(w, { title: `${plural(r.projects, 'project')} ready`, say: 'Instructions and knowledge files are saved.' });
  return { failed, ...w, next: [...adds, ...(final.size || r.projects ? r.next : [])] };
}

async function toSessions(T, jobs, final, app, source) {
  if (!T.detect().found) throw new Error(`${T.label} is not installed on this computer.`);
  const led = readJson(ledgerFile(), {}), L = (led[`${T.id}:${T.home()}`] ||= {}), done = []; let failed = 0, newest = null;
  const save = () => atomicWrite(ledgerFile(), JSON.stringify(led)), key = (j) => `${source}:${j.id}`, all = (tid) => Object.entries(L).flatMap(([k, x]) => x.parts.filter((p) => p.tid === tid).map((p) => ({ k, p }))), owned = (tid) => all(tid)[0]?.p,
    // Two accounts can point at one copy. Whoever writes it tells the other entries, so none goes stale.
    share = (part) => { for (const { p } of all(part.tid)) Object.assign(p, { state: part.state, trail: part.trail, hash: part.hash }); };
  // With no records for this tool yet, look before writing: sessions may be there from before the records were lost.
  const fresh = !Object.keys(L).length;
  let dirty = 0; const later = () => { if (++dirty % 25 === 0) save(); };
  let q = jobs.map((j) => ({ j, n: 0 }));
  for (let round = 0; q.length; round++) {
    const again = [];
    for (const { j, n } of q) {
      if (stopped()) { save(); return { failed: 0 }; }
      const was = L[key(j)];
      if (was?.src === j.src && was.v === 2) { final.set(j.id, 'same'); item(j.id, { state: 'same', detail: '' }); newest ??= was.parts[0]?.tid; continue; }
      item(j.id, { state: 'working', ...(n ? {} : { detail: '' }) });
      try {
        const ss = j.load(), parts = [], notes = []; let om = {};
        if (!ss.length) { final.set(j.id, 'same'); const odd = (ss.bad || 0) + (ss.side || 0); item(j.id, odd ? { state: 'needs', detail: `No readable messages in this session. The original is kept in ${tilde(path.join(dataDir(), 'originals'))}` } : { state: 'same', detail: 'This session has no messages' }); if (odd) final.delete(j.id); continue; }
        for (const s of ss) {
          for (const [k, v] of Object.entries(s.omitted)) om[k] = Math.max(om[k] || 0, v);
          const steps = trail(s.rows), p = was?.parts.find((x) => x.sid === s.id); let tid = p?.tid || T.newId(s), salt = p?.salt || '', now = null, other = null;
          for (let i = 0; i < 20; i++) {
            other = owned(tid); now = other || T.id === 'codex' || (!p && fresh) ? T.state(tid, s) : null;
            const mine = other && (other.sid === s.id || other.trail) && now && (other.pending || other.state === now);
            const alone = all(tid).every((x) => x.k === key(j));
            if (!now || (mine && ((p && p.tid === tid && alone) || extends_(steps, other.trail || [])))) break; // new, or ours and simply continued
            if (other && other.state === now && extends_(other.trail || [], steps)) { other = { ...other, done: true }; break; } // the other account's copy already has all of this
            if (other && p && p.hash === contentHash(s)) { other = { ...p, done: true }; break; }
            if (!other && !T.verify(s, tid).length) { other = { sid: s.id, tid, salt, trail: steps, hash: contentHash(s), state: T.state(tid, s), done: true }; break; } // already there from before, and identical
            if (i === 0) notes.push((other && other.state !== now) || (!other && T.changed?.(s, tid)) ? `You had also continued it in ${T.label}, so this version is a separate session` : 'A different version of this session was already there, so this one is separate');
            salt = sha256(`${s.id}:${salt}`).slice(0, 8); tid = T.newId(s, salt);
          }
          if (other?.done) { const { done: _, ...rest } = other; parts.push({ ...rest, sid: s.id }); continue; }
          const part = { sid: s.id, tid, salt, trail: steps, hash: contentHash(s), pending: true };
          // Recorded before writing, so a failed attempt is corrected next time instead of being left behind as a duplicate.
          L[key(j)] = { v: 2, src: '', parts: [...(was?.parts || []).filter((x) => x.sid !== s.id && !parts.some((y) => y.sid === x.sid)), ...parts, part] }; later();
          T.write(s, tid, { salt, exists: !!now });
          const lost = T.verify(s, tid);
          if (lost.length) { part.state = T.state(tid, s); throw new Error(`The copy does not match the original: ${lost[0]}.`); }
          delete part.pending; part.state = T.state(tid, s); share(part); parts.push(part); done.push({ session: s, targetId: tid }); if (T.note?.(s)) notes.push(T.note(s));
        }
        L[key(j)] = { v: 2, src: j.src, parts, at: new Date().toISOString() }; later(); newest ??= parts[0]?.tid;
        if (ss.length > 1) notes.push(`${plural(ss.length - 1, 'rewound branch', 'rewound branches')} added as ${ss.length > 2 ? 'separate sessions' : 'a separate session'}`);
        if (om.helperLogs || om.helperRows) notes.push(`${om.helperLogs ? plural(om.helperLogs, 'helper log') : 'Helper messages'} kept with the original in ${tilde(path.join(dataDir(), 'originals'))}`); if (om.unreadableLines) notes.push(`${plural(om.unreadableLines, 'damaged line')} in the original could not be read`); if (om.documents) notes.push(`${plural(om.documents, 'attached document')} kept with the original only`);
        final.set(j.id, 'done'); item(j.id, { state: 'done', detail: notes.join('. ') });
      } catch (e) {
        if (n < WAITS.length) { item(j.id, { state: 'retrying', attempt: n + 2, detail: human(e.message) }); again.push({ j, n: n + 1 }); } else { failed++; item(j.id, { state: 'failed', detail: human(e.message) }); }
      }
    }
    q = again; if (q.length) pause(WAITS[Math.min(round, WAITS.length - 1)]);
  }
  save(); if (done.length) { set({ say: `Adding them to the ${T.label} session list.`, finishing: true }); await T.finish(done); if (T.id === 'codex') { const all = Object.values(L).flatMap((x) => x.parts); for (const d of done) { const st = T.state(d.targetId); for (const p of all) if (p.tid === d.targetId) p.state = st; } } save(); }
  return { failed, next: T.next(app ? null : newest, app ? tilde(appChatsDir()) : '') };
}
const contentHash = (s) => sha256(JSON.stringify(s.turns.map((t) => [t.role, t.blocks])));

async function toFiles(jobs, app, final, source) {
  const nf = path.join(dataDir(), 'chatgpt-folders.json'), names = readJson(nf, {}), mineNames = (names[source] ||= {}), name = (g, title) => { if (!Object.hasOwn(mineNames, g)) { const used = new Set(Object.values(mineNames).map((x) => x.toLowerCase())); let n = title; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${title} (${i})`; mineNames[g] = n; atomicWrite(nf, JSON.stringify(names)); } return mineNames[g]; };
  const groups = new Map(), idx = app ? V.loadIndex() : null; let failed = 0, projects = 0;
  for (const j of jobs) (groups.get(j.group) || groups.set(j.group, []).get(j.group)).push(j);
  if (app) for (const id of Object.keys(idx.projects)) if (!groups.has(id)) groups.set(id, []);
  for (const [g, list] of groups) {
    const load = [], proj = app && idx.projects[g] ? V.loadProjectRaw(g) : null, title = proj ? proj.name || 'Untitled project' : app ? 'Claude chats' : path.basename(g) || 'Sessions';
    if (!list.length) item(`project:${g}`, { title, state: 'working', detail: '' });
    for (const j of list) { item(j.id, { state: 'working' }); try { const ss = j.load(); if (!ss.length) { final.set(j.id, 'same'); item(j.id, { state: 'same', detail: 'This session has no readable messages' }); } else load.push({ j, ss }); } catch (e) { failed++; item(j.id, { state: 'failed', detail: human(e.message) }); } }
    let instructions = proj?.prompt_template || ''; if (!app) try { instructions = fs.readFileSync(path.join(g, 'CLAUDE.md'), 'utf8'); } catch { /* none */ }
    const dirName = name(g, safeName(title)); // remembered, so a project always keeps its folder
    for (let n = 0; ; n++) {
      if (stopped()) return { failed: 0 };
      try {
        const r = chatgpt.writeGroup({ source, name: title, instructions, memory: proj ? V.projectMemory(g) : '', docs: proj?.docs, sessions: load.flatMap((x) => x.ss) }, dirName);
        for (const { j, ss } of load) { const bad = ss.map((s) => r.problems.get(s.id)).find(Boolean); if (bad) { failed++; item(j.id, { state: 'failed', detail: `The file is missing ${plural(bad.length, 'piece')}, first: ${bad[0].slice(0, 80)}` }); } else { final.set(j.id, 'done'); item(j.id, { state: 'done', detail: `In ${title}` }); } }
        if (!list.length) { projects++; item(`project:${g}`, { state: 'done', word: 'Done', detail: 'Instructions and knowledge files' }); }
        break;
      } catch (e) { if (n >= WAITS.length) { for (const { j } of load) { failed++; item(j.id, { state: 'failed', detail: human(e.message) }); } if (!list.length) { failed++; item(`project:${g}`, { state: 'failed', detail: human(e.message) }); } break; } for (const { j } of load) item(j.id, { state: 'retrying', attempt: n + 2, detail: human(e.message) }); pause(WAITS[n]); }
    }
  }
  return { failed, projects, next: chatgpt.next() };
}

/** Buttons in the "Next steps" list. */
export async function action(name, arg) {
  if (name === 'keep') { for (const d of arg.split('\n').filter(Boolean)) { if (!accountDirs().includes(d) && !C.looksLikeConfigDir(d)) throw new Error('That folder is not a Claude Code folder.'); C.keepHistory(d); } return { said: 'Kept' }; }
  if (name === 'add') { const f = (await V.findExports('~/Downloads')).found.find((x) => x.file === arg); if (!f) throw new Error('That export is no longer in Downloads.'); await V.importExport(f.file, { force: true }); return { said: 'Added. Sync again' }; }
  if (name === 'missing') { const g = V.gaps(); return { list: g.map((x) => `${x.file}, in ${x.where}`).join('\n') || 'Nothing is missing.' }; }
  const f = name === 'kit' ? path.join(os.homedir(), 'SessionFerry', 'Rebuild kit', 'Start here.html') : name === 'mcpb' ? path.join(path.dirname(globalThis.__ferryEntry), 'sessionferry.mcpb') : name === 'chatgpt' ? chatgpt.root() : ''; if (!f || !fs.existsSync(f)) throw new Error('That is not available any more. Sync again.');
  const [c, a] = process.platform === 'darwin' ? ['open', [f]] : process.platform === 'win32' ? ['explorer.exe', [f]] : ['xdg-open', [f]]; const p = spawn(c, a, { stdio: 'ignore', detached: true, env: { ...process.env, ...(process.env.SESSIONFERRY_REAL_HOME ? { HOME: process.env.SESSIONFERRY_REAL_HOME, USERPROFILE: process.env.SESSIONFERRY_REAL_HOME } : {}) } }); await new Promise((ok, no) => { p.on('error', () => no(new Error(`Open this yourself: ${f}`))); p.on('spawn', ok); }); p.unref(); return { said: 'Opened' };
}
