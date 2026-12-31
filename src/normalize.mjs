// One shared step before any conversion. Every kind of row Claude Code writes is reduced to a few simple
// shapes, so all destinations carry the same content and the check afterwards compares like with like.
//   rows out: user | assistant | system compact_boundary, whose content is only
//   text | thinking | image (base64) | tool_use | tool_result [text | image]
import { sha256 } from './util.mjs';

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const wellFormed = (s) => (s.isWellFormed ? (s.isWellFormed() ? s : s.toWellFormed()) : s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'));
const deep = (v) => (typeof v === 'string' ? wellFormed(v) : Array.isArray(v) ? v.map(deep) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
const text = (t) => ({ type: 'text', text: wellFormed(String(t)) });

const KEEP = new Set(['file', 'directory', 'queued_command', 'edited_text_file', 'selected_lines_in_ide', 'pdf_reference', 'mcp_resource', 'invoked_skills', 'plan_file_reference', 'compact_file_reference']);
function attachment(r, lost) {
  const a = r.attachment || {}; if (!KEEP.has(a.type)) return null;
  const raw = a.type === 'queued_command' && a.prompt != null ? a.prompt : Array.isArray(r.rendered) && r.rendered.length ? r.rendered.map((x) => x?.content ?? '') : a.content?.file?.content ?? a.content ?? a.snippet ?? '';
  const flat = [raw].flat(3).flatMap((x) => (typeof x === 'string' ? [text(x)] : isObj(x) ? simple(x, lost) : []));
  const name = a.filename || a.displayPath || a.content?.file?.filePath; if (name && a.type !== 'queued_command' && !flat.some((b) => b.text?.includes(name))) flat.unshift(text(`[${a.type === 'file' ? 'File' : a.type.replace(/_/g, ' ')}: ${name}]`));
  return flat.length ? { content: flat, typed: a.type === 'queued_command' && (!a.commandMode || a.commandMode === 'prompt') } : null;
}
/** One content block, as text or image. */
function simple(b, lost) {
  if (typeof b === 'string') return [text(b)]; if (!isObj(b)) return [];
  if (b.type === 'text') return [text(b.text ?? '')];
  if (b.type === 'image') { const s = b.source || {}; return s.type === 'base64' && s.data ? [{ type: 'image', source: { type: 'base64', media_type: s.media_type || 'image/png', data: s.data } }] : [text(s.url ? `[Image: ${s.url}]` : '[Image: not stored in the original session]')]; }
  if (b.type === 'document') { const s = b.source || {}, n = b.title || s.media_type || 'file'; if (s.type === 'text') return [text(`[Document: ${n}]\n${s.data ?? ''}`)]; if (s.type === 'content') return [text(`[Document: ${n}]`), ...[s.content].flat().flatMap((x) => simple(x, lost))]; lost.documents++; return [text(`[Document: ${n}. The file itself is kept with the original session]`)]; }
  if (b.type === 'tool_reference') return [text(`[Tool loaded: ${b.tool_name}]`)];
  return [text(JSON.stringify(b))];
}

export function normalize(rows) {
  const lost = { documents: 0, hiddenThinking: 0 }, out = [], open = new Set(), done = new Set();
  let after = null; // the last output row, to link extra rows into the chain
  const push = (r, content, x = {}) => { if ((x.type || r.type) === 'assistant' || r.isCompactSummary) content = content.map((b) => (b.type === 'image' ? (lost.documents++, text('[Image. It is kept with the original session]')) : b)); if (!content.length) return; const row = { type: x.type || r.type, uuid: x.uuid || r.uuid, parentUuid: after, timestamp: r.timestamp, cwd: r.cwd, sessionId: r.sessionId, ...(x.meta ?? r.isMeta ? { isMeta: true } : {}), ...(r.isCompactSummary ? { isCompactSummary: true } : {}), message: { role: x.type || r.type, ...(r.message?.id && (x.type || r.type) === 'assistant' ? { id: r.message.id } : {}), ...((x.type || r.type) === 'assistant' ? { model: r.message?.model, usage: r.message?.usage } : {}), content } }; out.push(row); after = row.uuid; };
  for (const r of rows) {
    if (r.type === 'system') { if (r.subtype === 'compact_boundary') out.push(r); continue; }
    if (r.type === 'attachment') { const a = attachment(r, lost); if (a) push(r, a.content, { type: 'user', meta: !a.typed }); continue; }
    if ((r.type !== 'user' && r.type !== 'assistant') || !r.message) continue;
    const bs = typeof r.message.content === 'string' ? [text(r.message.content)] : Array.isArray(r.message.content) ? r.message.content : [];
    let cur = [], n = 0; const flush = () => { push(r, cur, n++ ? { uuid: `${r.uuid}#${n}` } : {}); cur = []; };
    for (const b of bs) {
      if (b == null) continue;
      const kind = b.type || '';
      if (kind === 'thinking') { if (b.thinking) cur.push({ type: 'thinking', thinking: wellFormed(b.thinking) }); else lost.hiddenThinking++; } else if (kind === 'redacted_thinking') lost.hiddenThinking++;
      else if (kind === 'tool_use' || kind === 'server_tool_use' || kind === 'mcp_tool_use') { const id = String(b.id || `call_${sha256(`${r.uuid}:${cur.length}`).slice(0, 20)}`); if (r.type !== 'assistant' || open.has(id) || done.has(id)) { if (!(open.has(id) || done.has(id)) || r.type !== 'assistant') cur.push(text(`[Tool: ${b.name}] ${JSON.stringify(b.input ?? {})}`)); continue; } open.add(id); cur.push({ type: 'tool_use', id, name: b.name || 'tool', input: deep(isObj(b.input) ? b.input : b.input == null ? {} : { value: b.input }) }); } else if (kind === 'tool_result' || /_tool_result$/.test(kind)) {
        const parts = (b.content == null ? [] : [b.content].flat().flatMap((x) => simple(x, lost))).filter((p) => p.type === 'image' || p.text !== '');
        if (!open.has(b.tool_use_id)) { if (parts.length) cur.push(text('[Tool result]'), ...parts); continue; }
        open.delete(b.tool_use_id); done.add(b.tool_use_id);
        const res = { type: 'tool_result', tool_use_id: b.tool_use_id, content: parts, is_error: !!b.is_error || /_error$/.test(b.content?.type || '') };
        if (r.type === 'user') cur.push(res); else { flush(); push(r, [res], { type: 'user', uuid: `${r.uuid}#r${n++}` }); }
      } else cur.push(...simple(b, lost).filter((p) => p.type === 'image' || p.text !== ''));
    }
    flush();
  }
  return { rows: out, lost };
}

/** Messages Claude kept word for word across a compaction, moved after the summary, where Claude itself puts them. */
export function tailAfterSummary(rows) {
  let out = rows;
  for (let i = 0; i < rows.length; i++) {
    const keep = rows[i].subtype === 'compact_boundary' && rows[i].compactMetadata?.preservedMessages?.uuids; if (!keep?.length) continue;
    const s = rows.slice(i).find((r) => r.isCompactSummary); if (!s) continue; const set = new Set(keep), is = (r) => r.type !== 'system' && set.has(String(r.uuid).split('#')[0]);
    const moved = out.filter(is); out = out.filter((r) => !is(r)); out.splice(out.indexOf(s) + 1, 0, ...moved);
  }
  return out;
}

// ---------- the comparison ----------

const squash = (s) => String(s).replace(/\s+$/g, '').replace(/^\s+/, '');
/** A session as an ordered list of what happened, plus each tool call with its input, output and outcome. */
export function ledgerOf(rows, { thinking = true } = {}) {
  const seq = [], calls = {}, say = (k, t) => { t = squash(t); if (t) seq.push(`${k}:${t}`); };
  for (const r of rows) {
    if (r.type === 'system') continue;
    if (r.type === 'user') { let run = []; const end = () => { say(r.isCompactSummary ? 'summary' : 'user', run.join('\n')); run = []; }; for (const b of r.message.content) { if (b.type === 'text') run.push(b.text); else if (b.type === 'image') { end(); seq.push(`image:${sha256(b.source.data)}`); } else if (b.type === 'tool_result') { const c = calls[b.tool_use_id]; if (c) { c.out = squash(b.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')); c.images = b.content.filter((p) => p.type === 'image').map((p) => sha256(p.source.data)); c.error = b.is_error; } } } end(); } else for (const b of r.message.content) { if (b.type === 'text') say('claude', b.text); else if (b.type === 'thinking') { if (thinking) say('thinking', b.thinking); } else if (b.type === 'image') seq.push(`image:${sha256(b.source.data)}`); else if (b.type === 'tool_use') { seq.push(`call:${b.id}`); calls[b.id] = { input: [...values(b.input)].sort(), out: null, images: [], error: null }; } }
  }
  return { seq, calls };
}
/** Some tools have no field for "failed", so it is written as a prefix. Read a genuine result that starts that way the same on both sides. */
export const prefixed = (calls) => { for (const c of Object.values(calls)) if (c.out?.startsWith('[tool error]')) { c.error = true; c.out = c.out.slice(12).trim(); } };
export function* values(v) { if (typeof v === 'string') { if (v) yield v; } else if (isObj(v) || Array.isArray(v)) for (const x of Object.values(v)) yield* values(x); else if (v != null) yield String(v); }
/** Lists every difference. Empty means the copy says the same things, in the same order, with the same results. */
export function differences(want, got) {
  const d = [], short = (s) => (s ?? 'nothing').replace(/\s+/g, ' ').slice(0, 70), n = Math.max(want.seq.length, got.seq.length);
  // User text split over neighbouring rows may be joined by a destination, so compare runs of the same kind.
  const runs = (q) => { const o = []; for (const x of q) { const k = x.slice(0, x.indexOf(':')), t = x.slice(k.length + 1), p = o.at(-1); if (p && p.k === k && ['user', 'claude', 'thinking'].includes(k)) p.t += `\n${t}`; else o.push({ k, t }); } return o.map((x) => `${x.k}:${x.t.replace(/\s+/g, ' ')}`); };
  const a = runs(want.seq), b = runs(got.seq); if (n) for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { d.push(`expected "${short(a[i])}", found "${short(b[i])}"`); break; }
  for (const [id, c] of Object.entries(want.calls)) { const g = got.calls[id]; if (!g) { d.push(`tool call ${id} is missing`); continue; } for (const k of ['input', 'images']) if (JSON.stringify(c[k]) !== JSON.stringify(g[k])) d.push(`tool call ${id}: ${k} differs`); if (c.out !== null && c.out !== g.out) d.push(`tool call ${id}: result differs`); if (c.error !== null && !!c.error !== !!g.error) d.push(`tool call ${id}: outcome differs`); }
  return d;
}
/** Short fingerprints of each step, to tell "the same session, continued" from "a different session". */
export const trail = (rows) => rows.flatMap((r) => (r.type === 'system' ? [] : r.message.content.filter((b) => b.type !== 'tool_result').map((b) => sha256(JSON.stringify([r.type, b.type, b.text ?? b.thinking ?? b.id ?? b.source?.data])).slice(0, 8))));
export const extends_ = (longer, shorter) => shorter.length <= longer.length && shorter.every((x, i) => longer[i] === x);
