// Claude transcript rows -> OpenCode import JSON, for v2 (@opencode/cli) and v1 (opencode-ai 1.x).
// Format notes and evidence: docs/FORMATS.md. Verified against OpenCode 2.7.0 and 1.19.6.
import { createHash } from 'node:crypto';

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const MASK48 = (1n << 48n) - 1n;
// OpenCode id = prefix + "_" + 12 hex (low 48 bits of ms*4096+counter; bit-inverted for sessions) + 14 base62.
export function ocId(prefix, ms, counter, seed, descending = false) {
  let v = BigInt(ms) * 4096n + BigInt(counter); if (descending) v = ~v;
  const h = createHash('sha256').update(seed).digest();
  let tail = ''; for (let i = 0; i < 14; i++) tail += B62[h[i] % 62];
  return `${prefix}_${(v & MASK48).toString(16).padStart(12, '0')}${tail}`;
}
export const sessionIdFor = (claudeId, createdMs, salt = '') =>
  /^ses_/.test(claudeId) ? claudeId : ocId('ses', createdMs, 1, `ses:${claudeId}:${salt}`, true);

const ren = (o, m) => Object.fromEntries(Object.entries(o).map(([k, v]) => [m[k] && !Object.hasOwn(o, m[k]) ? m[k] : k, v]));
function mapTool(name, input, v2) {
  const i = input && typeof input === 'object' && !Array.isArray(input) ? input : { value: input };
  const file = { file_path: v2 ? 'path' : 'filePath' };
  switch (name) {
    case 'Bash': return [v2 ? 'shell' : 'bash', i];
    case 'Read': return ['read', ren(i, file)];
    case 'Write': return ['write', ren(i, file)];
    case 'Edit': return ['edit', ren(i, { ...file, old_string: 'oldString', new_string: 'newString', replace_all: 'replaceAll' })];
    case 'Glob': return ['glob', i];
    case 'Grep': return ['grep', ren(i, { glob: 'include' })];
    case 'WebFetch': return ['webfetch', i];
    case 'WebSearch': return ['websearch', i];
    case 'TodoWrite': return ['todowrite', i];
    case 'AskUserQuestion': return ['question', i];
    case 'Skill': return ['skill', ren(i, { skill: v2 ? 'id' : 'name' })];
    case 'Task': case 'Agent': return v2 ? ['subagent', ren(i, { subagent_type: 'agent' })] : ['task', i];
    default: return [String(name || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64), i];
  }
}

const asBlocks = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []);
const isMsg = (l) => (l.type === 'user' || l.type === 'assistant') && l.message;

function image(b) { // -> {mime,data} | {url}
  const s = b.source || {};
  if (s.type === 'base64') return { mime: s.media_type || 'image/png', data: s.data };
  if (s.type === 'text') return { mime: 'text/plain', data: Buffer.from(s.data || '').toString('base64') };
  return { url: s.url || s.file_id || 'unknown' };
}

/** Transcript -> neutral items: user | synthetic | assistant | compaction */
function normalise(raw, sidechain) {
  const lines = raw.filter((l) => l && l.uuid), items = [], results = new Map(), byApi = new Map(), preserved = new Map();
  for (const l of lines) if (l.type === 'user') for (const b of asBlocks(l.message.content)) if (b.type === 'tool_result') results.set(b.tool_use_id, { b, at: Date.parse(l.timestamp) });
  let boundary = null;
  for (const l of lines) {
    const at = Date.parse(l.timestamp) || 0;
    if (l.type === 'system') { if (l.subtype === 'compact_boundary') boundary = l; continue; }
    if (l.type === 'attachment') {
      const a = l.attachment || {};
      if (a.type === 'queued_command' && a.prompt) items.push({ k: a.commandMode === 'prompt' || !a.commandMode ? 'user' : 'synthetic', uuid: l.uuid, at, ...userParts(asBlocks(a.prompt)) });
      else if (a.type === 'file' && a.content?.file?.content) items.push({ k: 'synthetic', uuid: l.uuid, at, text: `Attached file ${a.filename || a.content.file.filePath}:\n${a.content.file.content}`, files: [] });
      continue; // everything else is Claude Code harness context that OpenCode generates for itself
    }
    if (!isMsg(l)) continue;
    if (l.type === 'user') {
      if (l.isCompactSummary) {
        const cm = boundary?.compactMetadata || {};
        items.push({ k: 'compaction', uuid: l.uuid, at, auto: cm.trigger !== 'manual', text: userParts(asBlocks(l.message.content)).text });
        for (const u of cm.preservedMessages?.uuids || []) preserved.set(u, l.uuid);
        boundary = null; continue;
      }
      const p = userParts(asBlocks(l.message.content).filter((b) => b.type !== 'tool_result'));
      if (!p.text && !p.files.length) continue;
      const cmd = p.text.match(/<command-name>([^<]*)<\/command-name>[\s\S]*?<command-args>([\s\S]*?)<\/command-args>/);
      
      const local = cmd || l.isMeta || /^\s*<(local-command|bash-(input|stdout|stderr)|task-notification)/.test(p.text);
      items.push({ k: local ? 'synthetic' : 'user', uuid: l.uuid, at, ...p });
      continue;
    }
    const m = l.message;
    if (m.model === '<synthetic>' && !asBlocks(m.content).length) continue; // client-side error/filler, never model output
    let it = byApi.get(m.id || l.uuid);
    if (it && items.at(-1) !== it && items.at(-1).k !== 'assistant') it = null; // something was said in between: keep the order
    if (!it) { it = { k: 'assistant', uuid: l.uuid, at, end: at, model: m.model || 'unknown', blocks: [], uuids: [] }; byApi.set(m.id || l.uuid, it); items.push(it); }
    it.uuids.push(l.uuid); it.end = Math.max(it.end, at); it.usage = m.usage || it.usage;
    for (const b of asBlocks(m.content)) it.blocks.push({ ...b, at });
  }
  // Drop assistants with nothing visible (e.g. thinking hidden by Claude Code: text "" + signature).
  let out = items.filter((i) => i.k !== 'assistant' || i.blocks.some((b) => (b.type === 'text' && b.text) || (b.type === 'thinking' && b.thinking) || b.type === 'tool_use'));
  // Messages Claude Code kept verbatim across a compaction go after the summary, as Claude itself sends them.
  for (const c of out.filter((i) => i.k === 'compaction')) {
    const kept = out.filter((i) => [i.uuid, ...(i.uuids || [])].some((u) => preserved.get(String(u).split('#')[0]) === c.uuid));
    if (!kept.length) continue;
    out = out.filter((i) => !kept.includes(i)); out.splice(out.indexOf(c) + 1, 0, ...kept);
  }
  return { items: out, results };
}
function userParts(blocks) {
  const text = [], files = [];
  for (const b of blocks) {
    if (b.type === 'text' && b.text) text.push(b.text);
    else if (b.type === 'image' || b.type === 'document') { const f = image(b); f.data ? files.push({ ...f, name: b.title || `${b.type}-${files.length + 1}` }) : text.push(`[${b.type}: ${f.url}]`); }
  }
  return { text: text.join('\n'), files };
}
function resultParts(b) {
  const text = [], files = [];
  for (const c of asBlocks(b.content)) {
    if (c.type === 'text') text.push(c.text);
    else if (c.type === 'document' && c.source?.type === 'text') text.push(c.source.data || '');
    else if (c.type === 'image' || c.type === 'document') { const f = image(c); f.data ? files.push(f) : text.push(`[${c.type}: ${f.url}]`); }
    else if (c.type === 'tool_reference') text.push(`[tool loaded: ${c.tool_name}]`);
    else text.push(JSON.stringify(c));
  }
  return { text: text.join('\n'), files };
}

export function claudeToOpencode(lines, opts = {}) {
  const raw = lines.map((l) => { if (typeof l !== 'string') return l; try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const v2 = (opts.format || 'v2') === 'v2', now = opts.now || Date.now(), salt = opts.salt || '', mapTools = opts.mapTools !== false;
  const { items, results } = normalise(raw, !!opts.parentID || !!opts.sidechain);
  if (!items.length) throw new Error('No conversation messages found in transcript');
  const claudeId = opts.sessionId || raw.find((l) => l.sessionId)?.sessionId || 'claude';
  const cwd = opts.cwd || raw.find((l) => l.cwd)?.cwd || process.cwd();
  // Strictly increasing and never in the future: v1 orders by (time.created, id), and its new prompt must sort last.
  let t = 0; for (const i of items) { t = i.t = Math.max(i.at, t + 1); if (i.k === 'compaction') t++; } // a v1 compaction needs two slots
  const over = t - (now - 1000); if (over > 0) for (const i of items) i.t -= over;
  const created = items[0].t, updated = items.at(-1).t;
  const sid = sessionIdFor(claudeId, Math.min(...items.map((i) => i.at)) || created, salt);
  const title = opts.title || pickTitle(raw, items);
  const pin = opts.model ? { providerID: opts.model.split('/')[0], id: opts.model.split('/').slice(1).join('/') } : null;
  const mid = (i, x = '') => ocId('msg', i.at, 1, `msg:${sid}:${i.uuid}:${salt}${x}`);
  const zero = () => ({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } });
  const tok = (u) => ({ input: u?.input_tokens || 0, output: u?.output_tokens || 0, reasoning: 0, cache: { read: u?.cache_read_input_tokens || 0, write: u?.cache_creation_input_tokens || 0 } });
  const total = zero(); for (const i of items) if (i.usage) { const k = tok(i.usage); total.input += k.input; total.output += k.output; total.cache.read += k.cache.read; total.cache.write += k.cache.write; }
  const tool = (b) => {
    const [name, input] = mapTools ? mapTool(b.name, b.input, v2) : [b.name, b.input && typeof b.input === 'object' ? b.input : { value: b.input }];
    const r = results.get(b.id); const p = r && resultParts(r.b);
    return { name, input, r, p, start: b.at, end: Math.max(r?.at || b.at, b.at) };
  };
  const messages = v2 ? items.map((i) => msgV2(i)) : itemsV1();
  const info = v2
    ? { id: sid, ...(opts.parentID ? { parentID: opts.parentID } : {}), projectID: 'global', ...(pin ? { model: pin } : {}), cost: 0, tokens: total, time: { created, updated }, title, location: { directory: cwd } }
    : { id: sid, slug: 'claude-' + sid.slice(-8).toLowerCase(), projectID: 'global', directory: cwd, ...(opts.parentID ? { parentID: opts.parentID } : {}), title, version: '1.19.6', ...(pin ? { model: pin } : {}), cost: 0, tokens: total, time: { created, updated } };
  return { info, messages };

  function msgV2(i) {
    const base = { id: mid(i), time: { created: i.t } };
    const files = (i.files || []).map((f) => ({ data: f.data, mime: f.mime, source: { type: 'inline' }, ...(f.name ? { name: f.name } : {}) }));
    if (i.k === 'compaction') return { ...base, type: 'compaction', status: 'completed', reason: i.auto ? 'auto' : 'manual', summary: i.text, ...(/^2\.[0-6]\./.test(opts.version || '') ? { recent: '' } : {}) }; // OpenCode 2.0.18 refuses a summary without `recent`
    if (i.k === 'synthetic' && !files.length) return { ...base, type: 'synthetic', text: i.text };
    if (i.k !== 'assistant') return { ...base, type: 'user', text: i.text, ...(files.length ? { files } : {}) };
    const content = i.blocks.flatMap((b) => {
      if (b.type === 'text' && b.text) return [{ type: 'text', text: b.text }];
      if (b.type === 'thinking' && b.thinking && opts.thinking !== 'drop') return [{ type: 'reasoning', text: b.thinking, time: { created: b.at, completed: b.at } }];
      if (b.type !== 'tool_use') return [];
      const c = tool(b); const parts = c.p ? [...(c.p.text ? [{ type: 'text', text: c.p.text }] : []), ...c.p.files.map((f) => ({ type: 'file', uri: `data:${f.mime};base64,${f.data}`, mime: f.mime }))] : [];
      const state = !c.r ? { status: 'error', input: c.input, error: { type: 'tool.interrupted', message: 'Tool execution was interrupted' } }
        : c.r.b.is_error ? { status: 'error', input: c.input, error: { type: 'tool.execution', message: c.p.text || 'Tool failed' }, ...(c.p.files.length ? { content: parts } : {}) }
        : { status: 'completed', input: c.input, content: parts.length ? parts : [{ type: 'text', text: '(no output)' }] };
      return [{ type: 'tool', id: b.id, name: c.name, executed: false, state, time: { created: c.start, ran: c.start, completed: c.end } }];
    });
    return { ...base, type: 'assistant', agent: 'build', model: { providerID: 'anthropic', id: i.model }, content, finish: content.some((c) => c.type === 'tool') ? 'tool-calls' : 'stop', cost: 0, tokens: tok(i.usage), time: { created: i.t, completed: Math.max(i.t, i.end) } };
  }

  function itemsV1() {
    const out = []; let user = null;
    const lastModel = items.findLast((i) => i.model)?.model || 'claude';
    const um = pin ? { providerID: pin.providerID, modelID: pin.id } : { providerID: 'anthropic', modelID: lastModel };
    const mk = (i, id, info, parts) => { let n = 0; out.push({ info: { id, sessionID: sid, ...info }, parts: parts.map((p) => fix(p, () => ocId('prt', i.at, ++n, `prt:${id}:${n}`), id)) }); };
    const fix = (p, next, messageID) => { const o = { id: next(), sessionID: sid, messageID, ...p }; if (o.state?.attachments) o.state = { ...o.state, attachments: o.state.attachments.map((a) => ({ id: next(), sessionID: sid, messageID, ...a })) }; return o; };
    const userInfo = (i) => ({ role: 'user', time: { created: i.t }, agent: 'build', model: um });
    const asst = (i, x) => ({ role: 'assistant', parentID: user, modelID: i.model || lastModel, providerID: 'anthropic', mode: 'build', agent: 'build', path: { cwd, root: cwd }, cost: 0, tokens: tok(i.usage), time: { created: i.t, completed: Math.max(i.t, i.end || i.t) }, ...x });
    for (const i of items) {
      const id = mid(i);
      if (i.k === 'compaction') {
        // v1 checkpoint = user message holding a `compaction` part + assistant message flagged summary:true whose parentID is that user message
        user = id; mk(i, id, userInfo(i), [{ type: 'compaction', auto: i.auto }]);
        mk(i, mid(i, ':summary'), asst({ ...i, t: i.t + 1 }, { summary: true, finish: 'stop', mode: 'compaction', agent: 'compaction' }), [{ type: 'text', text: i.text }]);
      } else if (i.k !== 'assistant') {
        user = id;
        mk(i, id, userInfo(i), [...(i.text ? [{ type: 'text', text: i.text, ...(i.k === 'synthetic' ? { synthetic: true } : {}) }] : []), ...i.files.map((f) => f.mime === 'text/plain' ? { type: 'text', synthetic: true, text: `Attached file: ${f.name}\n\n${Buffer.from(f.data, 'base64')}` } /* v1 never sends text/plain file parts to the model */ : ({ type: 'file', mime: f.mime, filename: f.name, url: `data:${f.mime};base64,${f.data}` }))]);
      } else {
        if (!user) { user = mid(i, ':root'); mk({ ...i, at: i.at }, user, { ...userInfo(i), time: { created: i.t - 1 } }, [{ type: 'text', text: '(conversation continued from Claude Code)', synthetic: true }]); }
        const parts = i.blocks.flatMap((b) => {
          if (b.type === 'text' && b.text) return [{ type: 'text', text: b.text, time: { start: b.at, end: b.at } }];
          if (b.type === 'thinking' && b.thinking && opts.thinking !== 'drop') return [{ type: 'reasoning', text: b.thinking + '\n\n', time: { start: b.at, end: b.at } }]; // v1 replays foreign reasoning as plain text glued to the next part
          if (b.type !== 'tool_use') return [];
          const c = tool(b), time = { start: c.start, end: c.end };
          const state = !c.r ? { status: 'error', input: c.input, error: '[Tool execution was interrupted]', time }
            : c.r.b.is_error && !c.p.files.length ? { status: 'error', input: c.input, error: c.p.text || 'Tool failed', time }
            : { status: 'completed', input: c.input, output: (c.r.b.is_error ? '[tool error] ' : '') + c.p.text, title: String(c.input.description || c.input.filePath || c.input.command || c.input.pattern || b.name).slice(0, 100), metadata: c.name === 'todowrite' && Array.isArray(c.input.todos) ? { todos: c.input.todos } : {}, time, ...(c.p.files.length ? { attachments: c.p.files.map((f) => ({ type: 'file', mime: f.mime, url: `data:${f.mime};base64,${f.data}` })) } : {}) };
          return [{ type: 'tool', callID: b.id, tool: c.name, state }];
        });
        mk(i, id, asst(i, { finish: parts.some((p) => p.type === 'tool') ? 'tool-calls' : 'stop' }), parts);
      }
    }
    return out;
  }
}
function pickTitle(raw, items) {
  const f = (ty, k) => raw.findLast((l) => l.type === ty && l[k])?.[k];
  const t = f('custom-title', 'customTitle') || f('ai-title', 'aiTitle') || f('summary', 'summary') || items.find((i) => i.k === 'user')?.text || 'Claude Code session';
  return t.replace(/\s+/g, ' ').trim().slice(0, 100);
}

