// Reads a Claude Code transcript (or a saved Claude app chat) into one neutral shape that every
// destination converter uses:
//   { id, title, cwd, created, updated, turns: [{ role, ts, model, blocks: [...] }], omitted: {...} }
//   block: { type:'text'|'thinking'|'tool'|'image'|'summary', ... }
//   tool:  { id, name, input, output:[{type:'text'|'image',...}], error, done }
import fs from 'node:fs';
import path from 'node:path';
import { normalize } from './normalize.mjs';
import { sha256 } from './util.mjs';

export function parseLines(buf) {
  const out = []; let bad = 0;
  let from = 0;
  while (from < buf.length) { let i = buf.indexOf(10, from); if (i < 0) i = buf.length; if (i > from) { try { out.push(JSON.parse(buf.toString('utf8', from, i))); } catch { if (buf.toString('utf8', from, i).trim()) bad++; } } from = i + 1; }
  return { lines: out, bad };
}
const isMsg = (o) => (o.type === 'user' || o.type === 'assistant') && o.message && o.uuid;
const toolResultIds = (o) => (Array.isArray(o.message?.content) ? o.message.content.filter((b) => b?.type === 'tool_result').map((b) => b.tool_use_id) : []);

/** Splits a transcript into the active conversation and any branches left behind by rewinding. */
export function branches(lines) {
  const by = new Map(), order = new Map(), kids = new Set(), sameMsg = new Map(), results = new Map();
  let lastMsg = null; const skipped = { side: 0 };
  lines.forEach((o, i) => {
    const talk = (o.type === 'user' || o.type === 'assistant') && o.message;
    if (o.isSidechain) { if (talk) skipped.side++; return; }
    if (!o.uuid) { if (!talk) return; o = { ...o, uuid: `row-${i}`, parentUuid: lastMsg }; } else if (by.has(o.uuid)) { if (!talk || JSON.stringify(by.get(o.uuid).message) === JSON.stringify(o.message)) return; o = { ...o, uuid: `${o.uuid}~${i}`, parentUuid: o.uuid }; }
    if (talk) lastMsg = o.uuid;
    by.set(o.uuid, o); order.set(o.uuid, i);
    const par = o.parentUuid || o.logicalParentUuid; if (par) kids.add(par);
    if (o.type === 'assistant' && o.message?.id) (sameMsg.get(o.message.id) || sameMsg.set(o.message.id, []).get(o.message.id)).push(o);
    for (const t of toolResultIds(o)) (results.get(t) || results.set(t, []).get(t)).push(o);
  });
  const chain = (leaf) => {
    const got = new Set(); let o = leaf;
    while (o && !got.has(o.uuid)) { got.add(o.uuid); o = by.get(o.parentUuid) || by.get(o.logicalParentUuid); }
    // Parallel tool calls are stored as siblings: pull in every part of a message on the path, and its results.
    for (const u of [...got]) { const x = by.get(u); if (x.type !== 'assistant') continue; for (const s of sameMsg.get(x.message?.id) || []) { got.add(s.uuid); for (const b of Array.isArray(s.message?.content) ? s.message.content : []) if (b?.type === 'tool_use') for (const r of results.get(b.id) || []) got.add(r.uuid); } }
    return got;
  };
  const msgs = [...by.values()].filter(isMsg); if (!msgs.length) return Object.assign([], { skipped });
  const last = lines.findLast((o) => o.type === 'last-prompt' && by.has(o.leafUuid));
  const tail = [...by.values()].findLast((o) => isMsg(o) || o.type === 'system' || o.type === 'attachment');
  const lead = last && order.get(last.leafUuid) >= order.get(msgs.at(-1).uuid) ? by.get(last.leafUuid) : tail;
  const out = [], seen = new Set();
  const take = (leaf) => { const set = chain(leaf), list = [...set].filter((u) => isMsg(by.get(u))).sort((a, b) => order.get(a) - order.get(b)).map((u) => by.get(u)); const fresh = list.find((o) => !seen.has(o.uuid)); if (fresh) { list.first = fresh.uuid; list.rows = [...set].sort((a, b) => order.get(a) - order.get(b)).map((u) => by.get(u)); list.forEach((o) => seen.add(o.uuid)); out.push(list); } };
  take(lead);
  for (const o of [...msgs].reverse()) if (!seen.has(o.uuid)) take(o);
  return Object.assign(out, { skipped });
}

function imageBlock(b) {
  const s = b.source || {};
  if (s.type === 'base64' && s.data) return { type: 'image', mime: s.media_type || 'image/png', data: s.data };
  if (s.type === 'url' && s.url) return { type: 'text', text: `[Image: ${s.url}]` };
  return { type: 'text', text: '[Image: not stored in the original session]' };
}
function resultParts(c) {
  if (c == null) return [];
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  if (!Array.isArray(c)) return [{ type: 'text', text: JSON.stringify(c) }];
  return c.map((x) => (x?.type === 'text' ? { type: 'text', text: x.text ?? '' } : x?.type === 'image' ? imageBlock(x) : { type: 'text', text: JSON.stringify(x) }));
}

export function toTurns(msgs) {
  const turns = [], tools = new Map();
  const push = (role, o, block) => {
    const t = turns.at(-1), mid = o.message?.id || null;
    if (t && t.role === role && (role === 'user' ? t.src === o.uuid : t.mid === mid && mid)) t.blocks.push(block);
    else turns.push({ role, ts: Date.parse(o.timestamp) || 0, model: o.message?.model || null, mid, src: o.uuid, meta: !!o.isMeta, blocks: [block] });
  };
  for (const o of msgs) {
    const c = typeof o.message.content === 'string' ? [{ type: 'text', text: o.message.content }] : o.message.content || [];
    for (const b of c) {
      if (b == null) continue;
      if (typeof b === 'string') push(o.type, o, { type: 'text', text: b });
      else if (b.type === 'text') { if (b.text) push(o.type, o, { type: o.isCompactSummary ? 'summary' : 'text', text: b.text }); }
      else if (b.type === 'thinking') { if (b.thinking) push(o.type, o, { type: 'thinking', text: b.thinking }); }
      else if (b.type === 'redacted_thinking') continue;
      else if (b.type === 'tool_use' || b.type === 'server_tool_use') { const t = { type: 'tool', id: b.id, name: b.name || 'tool', input: b.input ?? {}, output: [], error: false, done: false, ts: Date.parse(o.timestamp) || 0 }; tools.set(b.id, t); push(o.type, o, t); }
      else if (b.type === 'tool_result' || /_tool_result$/.test(b.type)) {
        const t = tools.get(b.tool_use_id), parts = resultParts(b.content);
        if (t && !t.done) { t.output = parts; t.error = !!b.is_error; t.done = true; t.end = Date.parse(o.timestamp) || t.ts; } else parts.forEach((p) => push(o.type, o, p));
      } else if (b.type === 'image') push(o.type, o, imageBlock(b));
      else if (b.type === 'document') { const s = b.source || {}; push(o.type, o, { type: 'text', text: s.type === 'text' ? `[Document: ${b.title || 'file'}]\n${s.data}` : `[Document: ${b.title || s.media_type || 'file'}, stored in the original session]` }); if (s.type !== 'text') turns.at(-1).lostDocs = (turns.at(-1).lostDocs || 0) + 1; }
      else push(o.type, o, { type: 'text', text: JSON.stringify(b) });
    }
  }
  return turns;
}

const plain = (t) => t.slice(0, 4000).replace(/<(command-(name|message|args)|local-command-\w+|system-reminder|ide_\w+)>[\s\S]*?<\/\1>/g, ' ').replace(/\s+/g, ' ').trim();
export function titleOf(lines, turns) {
  const f = (type, k) => lines.findLast((o) => o.type === type && o[k])?.[k];
  const named = f('custom-title', 'customTitle') || f('ai-title', 'aiTitle') || f('summary', 'summary');
  if (named) return String(named).slice(0, 200);
  for (const t of turns) if (t.role === 'user' && !t.meta) for (const b of t.blocks) if (b.type === 'text' && plain(b.text)) return plain(b.text).slice(0, 100);
  return 'Untitled session';
}

/** Returns one neutral session per branch; the first is the active conversation. */
export function readClaudeCode(file, id = path.basename(file, '.jsonl')) {
  const buf = fs.readFileSync(file), { lines, bad } = parseLines(buf), bs = branches(lines), cwd = lines.find((o) => o.cwd)?.cwd || null;
  let subs = 0; try { subs = fs.readdirSync(path.join(file.slice(0, -6), 'subagents')).filter((x) => x.endsWith('.jsonl')).length; } catch { /* none */ }
  const out = bs.map((msgs, i) => {
    const { rows, lost } = normalize(msgs.rows), turns = toTurns(rows.filter((r) => r.type !== 'system')), title = titleOf(lines, turns);
    const ts = rows.map((o) => Date.parse(o.timestamp)).filter(Boolean);
    return { kind: 'claude-code', id: i ? branchId(id, msgs) : id, branch: i, title: i ? `${title} (branch ${i + 1})` : title, cwd: msgs.find((o) => o.cwd)?.cwd || cwd, rows, turns, created: ts[0] || Date.now(), updated: ts.reduce((x, y) => Math.max(x, y), 0) || Date.now(), omitted: { helperLogs: i ? 0 : subs, helperRows: i ? 0 : bs.skipped.side, hiddenThinking: lost.hiddenThinking, unreadableLines: i ? 0 : bad, documents: lost.documents } };
  }).filter((s) => s.turns.length);
  return Object.assign(out, { bad, side: bs.skipped.side });
}
// A branch is identified by the first message only it has, so its id stays put as other branches grow.
function branchId(id, msgs) { return `${id}~${sha256(msgs.first).slice(0, 8)}`; }

/** Turns a saved Claude app chat into transcript rows, so the same converters handle both sources. */
export function chatToRows(chat, cwd) {
  const rows = []; let prev = null, n = 0;
  const add = (type, ts, message) => { const uuid = sha256(`${chat.uuid}:${n++}`).slice(0, 32); rows.push({ type, uuid, parentUuid: prev, timestamp: ts, cwd, sessionId: chat.uuid, message }); prev = uuid; };
  for (const m of chat.chat_messages) {
    if (!m || typeof m !== 'object') continue;
    const ts = m.created_at || chat.created_at || new Date(0).toISOString(), role = m.sender === 'assistant' ? 'assistant' : 'user', pre = [];
    for (const a of m.attachments || []) if (a?.extracted_content) pre.push({ type: 'text', text: `[Attached file: ${a.file_name || 'pasted text'}]\n${a.extracted_content}` });
    for (const f of missingFilesOf(m)) pre.push({ type: 'text', text: `[Attached file: ${f}. Its contents are not in Anthropic's export.]` });
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (!blocks.some((b) => typeof b === 'string' || (b?.type === 'text' && b.text)) && m.text) blocks.push({ type: 'text', text: m.text });
    let cur = [...pre], calls = [], mid = 0;
    const flush = () => { if (cur.length) add(role, ts, { role, id: role === 'assistant' ? `msg_${(m.uuid || n)}_${mid++}` : undefined, model: role === 'assistant' ? chat.model || 'claude' : undefined, content: cur }); cur = []; };
    for (const b of blocks) {
      if (b == null) continue;
      if (typeof b === 'string') cur.push({ type: 'text', text: b });
      else if (b.type === 'tool_use' && role === 'assistant') { const id = String(b.id || `call_${sha256(`${chat.uuid}:${n}:${cur.length}:${mid}`).slice(0, 24)}`); calls.push({ id, name: b.name }); cur.push({ ...b, id }); } else if (b.type === 'tool_result') {
        let k = calls.findIndex((c) => c.id === b.tool_use_id); if (k < 0) k = calls.findIndex((c) => c.name === b.name); if (k < 0 && calls.length) k = 0;
        if (k < 0) cur.push({ type: 'text', text: `[Tool result${b.name ? `: ${b.name}` : ''}]\n${resultParts(b.content).map((p) => p.text ?? '[image]').join('\n')}` });
        else { const [c] = calls.splice(k, 1); flush(); add('user', ts, { role: 'user', content: [{ type: 'tool_result', tool_use_id: c.id, content: b.content ?? '', is_error: !!b.is_error }] }); }
      } else if (['text', 'thinking', 'image'].includes(b.type)) cur.push(b);
      else cur.push({ type: 'text', text: JSON.stringify(b) });
    }
    flush();
  }
  return rows;
}
const missingFilesOf = (m) => { const have = new Set((m.attachments || []).filter((a) => a?.extracted_content).map((a) => a.file_name)); return [...new Set([...(m.files || []).map((f) => f?.file_name || f?.file_uuid || 'unnamed file'), ...(m.attachments || []).filter((a) => a && !a.extracted_content).map((a) => a.file_name || 'unnamed attachment')])].filter((x) => !have.has(x)); };
export function chatSession(chat, cwd) {
  const { rows, lost } = normalize(chatToRows(chat, cwd)), turns = toTurns(rows);
  return { kind: 'claude-app', id: chat.uuid, branch: 0, title: chat.name || titleOf(rows, turns), cwd, rows, turns, created: Date.parse(chat.created_at) || Date.now(), updated: Date.parse(chat.updated_at) || Date.now(), omitted: { documents: lost.documents } };
}
