// OpenCode. Sessions go in through OpenCode's own import command, never by touching its database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { claudeToOpencode, sessionIdFor } from './opencode-convert.mjs';
import { dataDir, mkdirp, sha256, shq, toolEnv, which, win } from '../util.mjs';
import { differences, ledgerOf, prefixed, tailAfterSummary, values } from '../normalize.mjs';

export const id = 'opencode', label = 'OpenCode';
const xdg = (v, d) => path.join(process.env[v] || path.join(os.homedir(), d), 'opencode');
export const configHome = () => xdg('XDG_CONFIG_HOME', '.config');
export const home = () => xdg('XDG_DATA_HOME', '.local/share');
let ver = {};
export function detect() {
  const bin = which('opencode') || which('opencode2');
  if (bin && ver.bin !== bin) { const r = spawnSync(win(bin), ['--version'], opt({ timeout: 20000, env: toolEnv(bin) })); ver = { bin, v: (r.stdout || '').match(/(\d+)\.\d+\.\d+/)?.[0] || '' }; }
  return { found: !!bin, bin, home: home(), version: bin ? ver.v : '', broken: bin && !ver.v };
}
const opt = (o) => ({ encoding: 'utf8', input: '', shell: process.platform === 'win32', windowsHide: true, maxBuffer: 2 ** 30, timeout: 180000, ...o });
function run(args, cwd) {
  const d = detect(); if (!d.bin) throw new Error('OpenCode is not installed on this computer.');
  // Never load plugins or settings from the project folder: importing a session must not run a repository's code.
  const safe = v2() ? [...args, '--standalone'] : ['--pure', ...args];
  const r = spawnSync(win(d.bin), safe.map((x) => (/[^\w.=:-]/.test(x) ? win(x) : x)), opt({ cwd, env: toolEnv(d.bin, { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }) }));
  if (r.error) throw new Error(r.error.code === 'ETIMEDOUT' ? 'OpenCode did not answer in time.' : `OpenCode could not start (${r.error.message}).`);
  return r;
}
const v2 = () => !/^1\./.test(detect().version);
const lines = (r) => `${r.stderr || ''}\n${r.stdout || ''}`.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((x) => x.trim()).filter((x) => /[a-z]{3}/i.test(x) && !/^[-^ ]+|^\d+\s*\|/.test(x));
const say = (r) => { const L = lines(r), i = L.findIndex((x) => /error|invalid|not valid|failed|cannot|locked|denied/i.test(x)); return (i < 0 ? L.slice(-2) : L.slice(i, i + 2)).join(' ').slice(0, 300); };
function defaultModel() {
  for (const n of ['opencode.json', 'opencode.jsonc', 'config.json']) { try { const m = fs.readFileSync(path.join(configHome(), n), 'utf8').match(/^\s*"model"\s*:\s*"([^"\s]+\/[^"\s]+)"/m); if (m) return m[1]; } catch { /* next */ } }
  return null;
}
/** OpenCode ties a session to the folder it is imported from. */
const folder = (s) => { try { if (fs.statSync(s.cwd).isDirectory()) return s.cwd; } catch { /* gone */ } const d = path.join(os.homedir(), 'SessionFerry', 'Missing folders'); mkdirp(d); return d; };
export const note = (s) => (s.cwd && fs.existsSync(s.cwd) ? '' : `Its folder ${s.cwd || ''} is not on this computer, so it opens from ~/SessionFerry/Missing folders.`);

const build = (s, salt) => claudeToOpencode(s.rows, { cwd: folder(s), sessionId: s.id, title: s.title.slice(0, 100), format: v2() ? 'v2' : 'v1', version: detect().version, model: v2() ? undefined : defaultModel() || undefined, salt });
export const newId = (s, salt = '') => sessionIdFor(s.id, build(s, salt).info.time.created, salt);
function exported(tid, cwd) {
  const r = run(v2() ? ['session', 'export', tid] : ['export', tid], cwd), i = (r.stdout || '').indexOf('{');
  if (i < 0) return null; try { return JSON.parse(r.stdout.slice(i)); } catch { return null; }
}
const digest = (e) => sha256(JSON.stringify(e.messages.map((m) => [m.id || m.info?.id, m.content?.length ?? m.parts?.length ?? 0])));
let last = {};
export function state(tid, s) { if (last.tid === tid) { const d = last.d; last = {}; return d; } const e = exported(tid, folder(s)); return e && digest(e); }
export function write(s, tid, { salt = '', exists } = {}) {
  last = {};
  const data = build(s, salt), cwd = folder(s), dir = path.join(dataDir(), 'tmp'), f = path.join(dir, `import-${process.pid}-${sha256(tid).slice(0, 10)}.json`);
  data.info.id = tid; if (!v2()) for (const m of data.messages) { m.info.sessionID = tid; for (const p of m.parts) p.sessionID = tid; }
  mkdirp(dir);
  try {
    fs.writeFileSync(f, JSON.stringify(data), { mode: 0o600 });
    const old = exists && v2() ? exported(tid, cwd) : null;
    if (old) run(['session', 'delete', tid], cwd);
    const r = run(v2() ? ['session', 'import', f] : ['import', f], cwd);
    if (!/Imported session/i.test(`${r.stdout}${r.stderr}`)) {
      if (old) { fs.writeFileSync(f, JSON.stringify(old), { mode: 0o600 }); run(['session', 'import', f], cwd); } // put the previous copy back
      if (/already exists/i.test(`${r.stdout}${r.stderr}`)) return 'exists';
      throw new Error(`OpenCode refused the session: ${say(r) || 'no reason given'}`);
    }
  } finally { fs.rmSync(f, { force: true }); }
}
/** Exports the session back out of OpenCode and compares it with the source, step by step. */
export function verify(s, tid) {
  const e = exported(tid, folder(s)); if (!e) return ['OpenCode does not have the session']; last = { tid, d: digest(e) };
  const seq = [], calls = {}, img = (u) => sha256(String(u).split('base64,').pop()), add = (k, t) => { t = String(t ?? '').trim(); if (t) seq.push(`${k}:${t}`); };
  const call = (id, st) => { seq.push(`call:${id}`); const parts = st.content || [], files = [...parts.filter((x) => x.type === 'file').map((x) => x.uri), ...(st.attachments || []).map((x) => x.url)]; let t = typeof st.output === 'string' ? st.output : st.status === 'error' ? st.error?.message ?? st.error : parts.filter((x) => x.type === 'text').map((x) => x.text).join('\n'); let err = st.status === 'error'; t = String(t ?? ''); if (t.startsWith('[tool error] ')) { err = true; t = t.slice(13); } if (t === '(no output)' || t === 'Tool failed') t = ''; calls[id] = { input: [...values(st.input)].sort(), out: t.trim(), images: files.map(img), error: err }; };
  for (const m of e.messages) {
    const i = m.info || m, who = i.role || i.type;
    if (who === 'compaction') { add('summary', i.summary); continue; }
    if (who === 'user' || who === 'synthetic') { if (typeof i.text === 'string') { add('user', i.text); for (const f of i.files || []) seq.push(`image:${sha256(f.data)}`); } else { const P = m.parts || []; if (P.some((p) => p.synthetic && /^\(conversation continued from/.test(p.text || ''))) continue; for (const p of P) if (p.type === 'text') add('user', p.text); else if (p.type === 'file') seq.push(`image:${img(p.url)}`); } continue; }
    for (const p of m.content || m.parts || []) { if (p.type === 'text') add(i.summary === true ? 'summary' : 'claude', p.text); else if (p.type === 'reasoning') add('thinking', p.text); else if (p.type === 'tool') call(p.callID || p.id, p.state); }
  }
  // OpenCode keeps images beside a message's text, so put each message's text first here too.
  const want = ledgerOf(tailAfterSummary(s.rows).map((r) => (r.type === 'user' ? { ...r, message: { ...r.message, content: [...r.message.content.filter((b) => b.type !== 'image'), ...r.message.content.filter((b) => b.type === 'image')] } } : r)));
  for (const c of Object.values(want.calls)) if (c.out === '(no output)' || c.out === 'Tool failed') c.out = '';
  prefixed(want.calls); prefixed(calls);
  return differences(want, { seq, calls });
}
/** True when OpenCode's copy has more in it than this session would. */
export const changed = (s, tid) => { const e = exported(tid, folder(s)); return !!e && e.messages.length > build(s, '').messages.length; };
export async function finish() { /* nothing to register */ }
export const next = (one, app) => [{ text: app ? 'Start OpenCode in the folder that holds your chats and pick one:' : 'Open your project folder in a terminal, start OpenCode and pick a session:', code: app ? `cd ${shq(app)} && opencode` : 'opencode' }, ...(one ? [{ text: 'Or open the newest session directly:', code: `opencode -s ${one}` }] : [])];
