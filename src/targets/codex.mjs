// OpenAI Codex (CLI, IDE extension and the Codex view of the ChatGPT desktop app share ~/.codex).
// Format notes and evidence: docs/FORMATS.md. Verified against Codex 0.180.0.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { atomicWrite, expand, sha256, shq, toolEnv, uuidFrom, which, win } from '../util.mjs';
import { differences, ledgerOf, prefixed, values } from '../normalize.mjs';

export const home = () => expand(process.env.CODEX_HOME || '~/.codex');
export const id = 'codex', label = 'OpenAI Codex';
export function detect() { const bin = which('codex'), h = home(); return { found: !!bin || fs.existsSync(h), bin, home: h }; }

function provider() { // must name a configured provider or Codex refuses to resume
  try { const top = fs.readFileSync(path.join(home(), 'config.toml'), 'utf8').split(/^\s*\[/m)[0]; return top.match(/^\s*model_provider\s*=\s*["']([^"']+)["']/m)?.[1] || 'openai'; } catch { return 'openai'; }
}
const blocks = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c.filter((x) => x && typeof x === 'object') : []);
const callId = (i) => (/^[\w-]{1,64}$/.test(i || '') ? i : `call_${sha256(String(i)).slice(0, 24)}`);
const toolName = (n) => { const s = String(n || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_'); return s.length <= 64 ? s : `${s.slice(0, 55)}_${sha256(s).slice(0, 8)}`; };
const imageUrl = (b) => (b.source?.type === 'base64' ? `data:${b.source.media_type};base64,${b.source.data}` : b.source?.type === 'url' ? b.source.url : null);
function part(b) {
  if (b.type === 'text') return b.text ? { type: 'input_text', text: b.text } : null;
  if (b.type === 'image') { const u = imageUrl(b); return u ? { type: 'input_image', image_url: u } : { type: 'input_text', text: '[Image: not stored in the original session]' }; }
  if (b.type === 'document') return { type: 'input_text', text: b.source?.type === 'text' ? b.source.data : `[Document: ${b.title || b.source?.media_type || 'file'}, stored in the original session]` };
  return { type: 'input_text', text: JSON.stringify(b) };
}
function toolOutput(b) {
  const parts = blocks(b.content).map(part).filter(Boolean), pre = b.is_error ? '[tool error] ' : '';
  if (parts.some((p) => p.type === 'input_image')) return pre ? [{ type: 'input_text', text: pre }, ...parts] : parts;
  return pre + parts.map((p) => p.text).join('\n');
}
export function convert(s, { threadId, modelProvider = 'openai' }) {
  const out = [], rows = s.rows, t0 = rows.find((r) => r.timestamp)?.timestamp || new Date(s.created).toISOString();
  let ts = t0, turn = null, n = 0, bytes = 0, startedAt = 0, rowItems = [];
  const secs = () => Math.floor(Date.parse(ts) / 1000), line = (type, payload) => out.push(JSON.stringify({ timestamp: ts, type, payload })), ev = (p) => line('event_msg', p);
  const weigh = (p) => { const z = Buffer.byteLength(JSON.stringify(p).replace(/data:[^"]*;base64,[^"]*/g, '')); return p.type === 'function_call_output' ? Math.min(z, 48000) : z; };
  const item = (p) => { bytes += weigh(p); rowItems.push(p); line('response_item', p); };
  const open = () => { if (turn) return; turn = `ferry-turn-${++n}`; startedAt = secs(); ev({ type: 'task_started', turn_id: turn, started_at: startedAt, model_context_window: null }); };
  const close = () => { if (!turn) return; ev({ type: 'task_complete', turn_id: turn, last_agent_message: null, started_at: startedAt, completed_at: secs() }); turn = null; };
  const pending = new Set(), seen = new Map(), byRow = new Map();
  const flush = () => { for (const c of pending) item({ type: 'function_call_output', call_id: c, output: '[no result recorded: the call was interrupted]' }); pending.clear(); };
  const user = (content, show) => {
    if (!content.length) return; flush();
    if (show) { close(); open(); } else open();
    item({ type: 'message', role: 'user', content });
    if (show) ev({ type: 'user_message', message: content.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n'), images: content.filter((c) => c.type === 'input_image').map((c) => c.image_url), local_images: [], text_elements: [] });
  };
  const assistant = (text) => { open(); item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }); ev({ type: 'agent_message', message: text }); };

  line('session_meta', { id: threadId, session_id: threadId, timestamp: t0, cwd: s.cwd, originator: 'sessionferry', cli_version: '0.0.0', source: 'cli', model_provider: modelProvider });
  let boundary = null;
  for (const r of rows) {
    if (r.timestamp) ts = r.timestamp;
    rowItems = [];
    if (r.type === 'system') { if (r.subtype === 'compact_boundary') boundary = r; continue; }
    if (r.type === 'user' && r.isCompactSummary) {
      // Keep the full earlier history in the file, and give the model what Claude itself saw: the summary plus any kept tail.
      flush(); open();
      const summary = { type: 'message', role: 'user', content: blocks(r.message.content).map(part).filter(Boolean) };
      const kept = (boundary?.compactMetadata?.preservedMessages?.uuids || []).flatMap((u) => byRow.get(u) || []);
      const calls = new Set(kept.filter((k) => k.type === 'function_call').map((k) => k.call_id)), outs = new Set(kept.filter((k) => k.type === 'function_call_output').map((k) => k.call_id));
      const hist = [summary, ...kept.filter((k) => !k.call_id || (calls.has(k.call_id) && outs.has(k.call_id)))];
      line('compacted', { message: summary.content.map((c) => c.text || '').join('\n'), replacement_history: hist });
      bytes = hist.reduce((a, b) => a + weigh(b), 0); boundary = null;
    } else if (r.type === 'user') {
      const rest = [];
      for (const b of blocks(r.message?.content)) {
        if (b.type !== 'tool_result') { const p = part(b); if (p) rest.push(p); continue; }
        const c = seen.get(b.tool_use_id);
        if (c && pending.delete(c)) item({ type: 'function_call_output', call_id: c, output: toolOutput(b) });
        else if (!c) rest.push({ type: 'input_text', text: `[tool result] ${[toolOutput(b)].flat().map((x) => x.text ?? x).join('\n')}` });
      }
      user(rest, !r.isMeta);
    } else if (r.type === 'assistant') {
      for (const b of blocks(r.message?.content)) {
        if (b.type === 'text') { if (b.text?.trim()) assistant(b.text); }
        // Shown in the history but not sent to the model: OpenAI's API only accepts its own signed reasoning.
        else if (b.type === 'thinking') { if (b.thinking) { open(); ev({ type: 'agent_reasoning', text: b.thinking }); } } else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
          if (seen.has(b.id)) continue; open();
          const c = callId(b.id);
          seen.set(b.id, c); pending.add(c);
          item({ type: 'function_call', name: toolName(b.name), arguments: JSON.stringify(b.input ?? {}), call_id: c });
        } else if (b.type !== 'redacted_thinking') { const p = part(b); if (p) assistant(p.text || '[image]'); }
      }
    }
    if (r.uuid) { const k = String(r.uuid).split('#')[0]; byRow.set(k, [...(byRow.get(k) || []), ...rowItems]); }
  }
  flush();
  if (n) {
    item({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'The conversation above was moved here from Claude. Its tool calls (such as Bash, Read, Edit) used Claude tools that may not exist here; the results are real. From now on use only the tools available in this session. Files may have changed since.' }] });
    const total = Math.ceil(bytes / 4), u = { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total };
    ev({ type: 'token_count', info: { total_token_usage: u, last_token_usage: u, model_context_window: null }, rate_limits: null }); // without this, long sessions fail instead of compacting
  }
  close();
  return out.join('\n') + '\n';
}

function find(threadId) {
  for (const root of ['sessions', 'archived_sessions']) { try { const hit = fs.readdirSync(path.join(home(), root), { recursive: true }).find((f) => String(f).endsWith(`-${threadId}.jsonl`)); if (hit) return path.join(home(), root, String(hit)); } catch { /* none yet */ } }
  return null;
}
export function newId(s, salt = '') { return !salt && /^[0-9a-f-]{36}$/i.test(s.id) ? s.id : uuidFrom(`codex:${s.id}:${salt}`); }
export function state(threadId) { const f = find(threadId); if (!f) return null; const st = fs.statSync(f); return `${st.size}:${Math.round(st.mtimeMs)}`; }
export function write(s, threadId) {
  const d = new Date(s.created), p = (x) => String(x).padStart(2, '0'), day = [d.getFullYear(), p(d.getMonth() + 1), p(d.getDate())];
  const file = find(threadId) || path.join(home(), 'sessions', ...day.map(String), `rollout-${day.join('-')}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${threadId}.jsonl`);
  atomicWrite(file, convert(s, { threadId, modelProvider: provider() }), { mtime: new Date(s.updated) });
  return file;
}
/** Reads the finished file back as an ordered list of events and compares it with the source. */
export function verify(s, threadId) {
  const f = find(threadId); if (!f) return ['the session file is missing'];
  const seq = [], calls = {}, img = (u) => sha256(String(u).split('base64,').pop()), add = (k, t) => { t = t.trim(); if (t) seq.push(`${k}:${t}`); };
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l) continue; const { type, payload: p } = JSON.parse(l);
    if (type === 'compacted') { add('summary', p.message); continue; }
    if (type === 'event_msg' && p.type === 'agent_reasoning') { add('thinking', p.text); continue; }
    if (type !== 'response_item') continue;
    if (p.type === 'message' && p.role !== 'developer') { const k = p.role === 'user' ? 'user' : 'claude'; let run = []; for (const c of p.content) if (c.type === 'input_image') { add(k, run.join('\n')); run = []; seq.push(`image:${img(c.image_url)}`); } else run.push(c.text); add(k, run.join('\n')); } else if (p.type === 'function_call') { seq.push(`call:${p.call_id}`); calls[p.call_id] = { input: [...values(JSON.parse(p.arguments))].sort(), out: null, images: [], error: null }; } else if (p.type === 'function_call_output') {
      const c = calls[p.call_id]; if (!c) return [`a result without its tool call (${p.call_id})`]; const parts = typeof p.output === 'string' ? [{ text: p.output }] : p.output; let t = parts.filter((x) => x.type !== 'input_image').map((x) => x.text).join(typeof p.output === 'string' ? '' : '\n');
      c.error = t.startsWith('[tool error] '); if (c.error) t = t.slice(13); c.out = t.trim(); c.images = parts.filter((x) => x.type === 'input_image').map((x) => img(x.image_url));
    }
  }
  const want = ledgerOf(s.rows); for (const [k, c] of Object.entries(want.calls)) { const n = callId(k); if (n !== k) { want.calls[n] = c; delete want.calls[k]; want.seq = want.seq.map((x) => (x === `call:${k}` ? `call:${n}` : x)); } }
  prefixed(want.calls); prefixed(calls);
  return differences(want, { seq, calls });
}

/** Asks Codex itself to notice the new files, so they show up in its session list. */
export async function finish(done) {
  const { bin } = detect(); if (!bin || !done.length) return;
  const c = spawn(win(bin), ['app-server'], { env: toolEnv(bin), stdio: ['pipe', 'pipe', 'ignore'], shell: process.platform === 'win32', windowsHide: true, detached: process.platform !== 'win32' }), wait = new Map(); let n = 0, dead = false;
  c.on('error', () => { dead = true; wait.forEach((f) => f()); }); c.on('exit', () => { dead = true; wait.forEach((f) => f()); }); c.stdin.on('error', () => {});
  readline.createInterface({ input: c.stdout }).on('line', (l) => { try { const m = JSON.parse(l); wait.get(m.id)?.(m.result); } catch { /* not for us */ } });
  const call = (method, params) => new Promise((ok) => { if (dead) return ok(); const i = ++n, t = setTimeout(() => { wait.delete(i); ok(); }, 15000); wait.set(i, (r) => { clearTimeout(t); wait.delete(i); ok(r); }); c.stdin.write(JSON.stringify({ id: i, method, params }) + '\n'); });
  try {
    if (!(await call('initialize', { clientInfo: { name: 'sessionferry', version: '1' } }))) return;
    c.stdin.write('{"method":"initialized"}\n');
    for (const cwd of new Set(done.map((d) => d.session.cwd))) { let cursor = null; for (let i = 0; i < 50; i++) { const r = await call('thread/list', { limit: 100, useStateDbOnly: false, sourceKinds: ['cli', 'vscode'], modelProviders: [], cwd, ...(cursor ? { cursor } : {}) }); cursor = r?.nextCursor; if (!cursor) break; } }
    for (const d of done) await call('thread/name/set', { threadId: d.targetId, name: d.session.title });
  } finally {
    // Ask nicely, then make sure nothing it started keeps running or keeps us waiting.
    c.stdin.end(); for (let i = 0; i < 20 && !dead; i++) await new Promise((r) => setTimeout(r, 100));
    if (!dead) { try { process.platform === 'win32' ? c.kill() : process.kill(-c.pid, 'SIGKILL'); } catch { c.kill('SIGKILL'); } } c.stdout.destroy(); c.unref();
  }
}
export const instructionsFile = () => path.join(home(), 'AGENTS.md');
export const note = (s) => (s.cwd && fs.existsSync(s.cwd) ? '' : 'Its folder is not on this computer, so it shows under codex resume --all');
export const next = (one, app) => [{ text: app ? 'Run this and pick a chat (they are in the Codex app too):' : 'In your project folder, run this and pick a session (they are in the Codex app too):', code: app ? `cd ${shq(app)} && codex resume` : 'codex resume' }, ...(one ? [{ text: 'Or open the newest session directly:', code: `codex resume ${one}` }] : []), ...(app ? [] : [{ text: 'For MCP servers and hooks, type /import inside Codex. It brings those over with its own safety checks.' }])];
