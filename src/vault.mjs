// The vault: a lossless local copy of everything in one or more official Claude exports.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openZip, splitJson } from './zip.mjs';
import { atomicWrite, dataDir, expand, mkdirp, readJson, safeName, sha256, uniqueNamer, withLock, plural } from './util.mjs';

const UUID = /^[0-9a-zA-Z][0-9a-zA-Z_-]{0,127}$/;
export const vaultDir = () => path.join(dataDir(), 'vault');
const P = (...a) => path.join(vaultDir(), ...a);
const emptyIndex = () => ({ format: 1, accounts: {}, chats: {}, projects: {}, imports: [], other: {}, memories: {} });
export const loadIndex = () => ({ ...emptyIndex(), ...(readJson(P('index.json'), null) || {}) });

// ---------- reading an export ----------

async function* fileChunks(f) { yield* fs.createReadStream(f, { highWaterMark: 1 << 20 }); }

/** Lists the JSON files in an export: a .zip, an unzipped folder, or a single .json file. */
function openExport(file) {
  const st = fs.statSync(file);
  if (st.isDirectory()) {
    const entries = [];
    const walk = (d, rel, depth) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory() && !e.name.startsWith('.') && depth < 4) walk(path.join(d, e.name), r, depth + 1);
        else if (e.isFile() && !e.name.startsWith('.') && /\.json$/i.test(e.name)) entries.push({ name: r, disk: path.join(d, e.name) });
      }
    };
    walk(file, '', 0);
    return { entries, stream: (e) => fileChunks(e.disk), close() {} };
  }
  if (/\.json$/i.test(file)) return { entries: [{ name: path.basename(file), disk: file }], stream: (e) => fileChunks(e.disk), close() {} };
  return openZip(file);
}

const base = (n) => n.split('/').pop().toLowerCase();
export function kindOf(name) {
  const b = base(name), dir = '/' + name.toLowerCase();
  if (!b.endsWith('.json')) return 'other';
  if (/^conversations?\b|^conversations?[-_]/.test(b) || /\/conversations\//.test(dir)) return 'chats';
  if (/^projects?\b|^projects?[-_]/.test(b) || /\/projects\//.test(dir)) return 'projects';
  if (/^memor(y|ies)/.test(b)) return 'memories';
  if (/^users?\b/.test(b)) return 'users';
  return 'other';
}

/** Cheap check used when scanning Downloads: is this a Claude export, and whose? */
export async function sniffExport(file) {
  let ex;
  const damaged = /^data-.*\.zip$/i.test(path.basename(file)) ? { reject: 'damaged or still downloading. Download it again' } : null;
  try { ex = openExport(file); } catch { return damaged; }
  try {
    const has = (k) => ex.entries.filter((e) => kindOf(e.name) === k);
    if (!has('chats').length && !(has('projects').length && has('users').length)) return null;
    const accounts = [];
    for (const u of has('users')) for await (const el of splitJson(ex.stream(u))) { const a = JSON.parse(el); if (a?.uuid) accounts.push({ uuid: a.uuid, name: a.full_name || '', email: a.email_address || '' }); }
    for (const c of has('chats')) {
      for await (const el of splitJson(ex.stream(c))) {
        const o = JSON.parse(el);
        if (!Array.isArray(o?.chat_messages)) return o?.mapping ? { reject: 'a ChatGPT export. SessionFerry needs the one from Claude' } : null;
        if (!accounts.length && o.account?.uuid) accounts.push({ uuid: o.account.uuid, name: '', email: '' });
        return { accounts };
      }
    }
    return { accounts };
  } catch { return damaged; } finally { ex.close(); }
}

const good = (f, sha) => { try { return sha256(fs.readFileSync(f)) === sha; } catch { return false; } };
const kindMeta = (k, o) => (k === 'chats' ? chatMeta(o) : projectMeta(o));
const msgKey = (m) => sha256(JSON.stringify(m));
const time = (o) => Date.parse(o?.updated_at || o?.created_at || '') || 0;

/**
 * Imports an export. All of it is read and checksum-verified into a staging folder first;
 * the vault only changes once the whole export proved readable.
 */
export async function importExport(input, { force = false } = {}) {
  const file = expand(input);
  if (!fs.existsSync(file)) throw new Error(`I can't find ${file}`);
  return withLock(vaultDir(), async () => {
    const stage = P(`.stage-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    for (const d of ['chats', 'projects', 'history', 'memories', 'other']) mkdirp(P(d));
    mkdirp(stage);
    const idx = loadIndex(), staged = [], accounts = [];
    const rep = { file, at: new Date().toISOString(), chats: { found: 0, added: 0, updated: 0, unchanged: 0, olderKept: 0 }, projects: { found: 0, added: 0, updated: 0, unchanged: 0, olderKept: 0 }, messages: 0, memories: 0, other: [], problems: [] };
    let n = 0, extra = 0;
    const put = (buf) => { const f = path.join(stage, String(n++)); fs.writeFileSync(f, buf, { mode: 0o600 }); return f; };
    let ex;
    try {
      ex = openExport(file);
      if (!ex.entries.some((e) => ['chats', 'projects'].includes(kindOf(e.name)))) throw new Error('This does not look like a Claude export: there is no conversations.json or projects.json inside.');
      for (const e of ex.entries) {
        const kind = kindOf(e.name);
        if (kind === 'other') {
          const parts = []; let size = 0; for await (const c of ex.stream(e)) { size += c.length; if (size > 200e6 || (extra += c.length) > 1e9) throw new Error(`${e.name} in this ZIP is far larger than a Claude export should contain, so nothing was imported.`); parts.push(Buffer.from(c)); }
          const buf = Buffer.concat(parts);
          staged.push({ kind, name: e.name, f: put(buf), sha: sha256(buf) });
          continue;
        }
        for await (const el of splitJson(ex.stream(e))) {
          let o; try { o = JSON.parse(el); } catch (er) { throw new Error(`${e.name} contains damaged JSON (${er.message}).`); }
          if (kind === 'users') { if (o?.uuid) accounts.push({ uuid: o.uuid, name: o.full_name || '', email: o.email_address || '' }); staged.push({ kind: 'other', name: `users/${o?.uuid || n}.json`, f: put(el), sha: sha256(el), quiet: true }); continue; }
          if (kind === 'memories') { staged.push({ kind, o, f: put(el), sha: sha256(el) }); continue; }
          const id = String(o?.uuid ?? '');
          if (kind === 'chats' && !Array.isArray(o?.chat_messages)) {
            if (o?.mapping) throw new Error('This looks like a ChatGPT export, not a Claude export.');
          }
          if (!UUID.test(id) || (kind === 'chats' && !Array.isArray(o.chat_messages))) {
            // Never drop anything: keep records we do not understand, and say so.
            const sha = sha256(el);
            staged.push({ kind: 'other', name: `${kind}/unrecognised-${sha.slice(0, 12)}.json`, f: put(el), sha });
            rep.problems.push(`One ${kind === 'chats' ? 'chat' : 'project'} record had an unexpected shape. It is kept in the vault's "other" folder but is not searchable.`);
            continue;
          }
          staged.push({ kind, id, f: put(el), sha: sha256(el), t: time(o), meta: kind === 'chats' ? chatMeta(o) : projectMeta(o) });
          rep[kind].found++;
          if (kind === 'chats') rep.messages += o.chat_messages.length;
        }
      }
      if (!accounts.length) { const a = staged.find((s) => s.meta?.account)?.meta.account; if (a) accounts.push({ uuid: a, name: '', email: '' }); }
      if (!force && idx.imports.length && !accounts.some((a) => Object.hasOwn(idx.accounts, a.uuid))) {
        const er = new Error(`This export belongs to a different account (${accounts[0]?.email || accounts[0]?.uuid || 'it does not say which'}) than the one already saved. Import it anyway only if you want both histories together.`);
        er.code = 'NEWACCOUNT'; throw er;
      }

      // ---- commit ----
      const owner = accounts[0]?.uuid || 'unknown', exportTime = staged.reduce((m, s) => Math.max(m, s.t || 0), 0), live = [];
      for (const a of accounts) idx.accounts[a.uuid] = { ...idx.accounts[a.uuid], ...Object.fromEntries(Object.entries(a).filter(([k, v]) => k !== 'uuid' && v)) };
      for (const s of staged) {
        if (s.kind === 'other') {
          const safe = s.name.split('/').map((x) => safeName(x)).join('__');
          const rel = `${s.sha.slice(0, 12)}-${safe}`;
          if (!idx.other[rel] || !good(P('other', rel), s.sha)) { atomicWrite(P('other', rel), fs.readFileSync(s.f)); idx.other[rel] = { name: s.name, sha: s.sha }; }
          if (!s.quiet) rep.other.push(s.name);
        } else if (s.kind === 'memories') {
          const id = UUID.test(String(s.o?.account_uuid ?? '')) ? s.o.account_uuid : owner;
          const f = P('memories', `${id}.json`);
          const cur = idx.memories[id], keep = cur?.versions || [], old = fs.existsSync(f) ? fs.readFileSync(f) : null; rep.memories++;
          if (old && sha256(old) === s.sha) { idx.memories[id] = { sha: s.sha, t: Math.max(cur?.t || 0, exportTime), versions: keep }; continue; }
          const newer = !old || exportTime >= (cur?.t || 0), lose = newer ? old : fs.readFileSync(s.f);
          if (lose) { const sha = sha256(lose), v = `memory-${id}-${sha.slice(0, 12)}.json`; if (!keep.some((x) => x.sha === sha)) { if (!good(P('history', v), sha)) atomicWrite(P('history', v), lose); keep.push({ file: v, sha }); } }
          if (newer) atomicWrite(f, fs.readFileSync(s.f)); idx.memories[id] = newer ? { sha: s.sha, t: exportTime, versions: keep } : { ...cur, sha: cur?.sha || sha256(old), versions: keep };
        } else {
          const R = rep[s.kind], I = idx[s.kind], cur = I[s.id], buf = fs.readFileSync(s.f), f = P(s.kind, `${s.id}.json`);
          const meta = { ...s.meta, account: s.meta.account || owner, sha: s.sha, t: s.t, versions: cur?.versions || [] };
          const oldBuf = fs.existsSync(f) ? fs.readFileSync(f) : null, oldSha = oldBuf && sha256(oldBuf);
          const readable = (b) => { try { return !!JSON.parse(b); } catch { return false; } };
          if (!cur && !oldBuf) { live.push([f, buf]); I[s.id] = meta; R.added++; continue; }
          if (!oldBuf || !readable(oldBuf)) { if (oldBuf) atomicWrite(P('history', `damaged-${s.id}-${oldSha.slice(0, 12)}`), oldBuf); live.push([f, buf]); I[s.id] = meta; R.updated++; continue; }
          if (oldSha === s.sha) { I[s.id] = meta; R.unchanged++; continue; }
          const oldT = time(JSON.parse(oldBuf)), newer = s.t >= oldT;
          // The losing version is kept whenever it holds anything the winner lacks.
          const [win, lose, loseSha] = newer ? [buf, oldBuf, oldSha] : [oldBuf, buf, s.sha];
          if (s.kind === 'projects' || hasExtra(lose, win)) {
            const v = `${s.id}.${loseSha.slice(0, 12)}.json`;
            if (!meta.versions.some((x) => x.sha === loseSha)) { if (!good(P('history', v), loseSha)) atomicWrite(P('history', v), lose); meta.versions = [...meta.versions, { file: v, sha: loseSha, t: newer ? oldT : s.t }]; }
          }
          if (newer) { live.push([f, buf]); I[s.id] = meta; R.updated++; } else { I[s.id] = { ...(kindMeta(s.kind, JSON.parse(oldBuf))), account: cur?.account || owner, sha: oldSha, t: oldT, versions: meta.versions }; R.olderKept++; }
        }
      }
      // Earlier versions and the index that points to them are safe on disk before any current file is replaced.
      atomicWrite(P('index.json'), JSON.stringify(idx));
      for (const [f, buf] of live) atomicWrite(f, buf);
      idx.imports.push({ ...rep, size: stamp(file).size, mtime: stamp(file).mtime });
      if (idx.imports.length > 200) idx.imports = idx.imports.slice(-200);
      atomicWrite(P('index.json'), JSON.stringify(idx));
      return rep;
    } finally { ex?.close(); fs.rmSync(stage, { recursive: true, force: true }); }
  });
}

function hasExtra(loseBuf, winBuf) {
  const have = new Set((JSON.parse(winBuf).chat_messages || []).map(msgKey));
  return (JSON.parse(loseBuf).chat_messages || []).some((m) => !have.has(msgKey(m)));
}
const projectOf = (o) => o.project_uuid || o.project?.uuid || (typeof o.project === 'string' ? o.project : null) || null;
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, 500);
function chatMeta(o) {
  let missing = 0;
  for (const m of o.chat_messages) if (m && typeof m === 'object') missing += missingFiles(m).length;
  return { name: str(o.name), created: str(o.created_at), updated: str(o.updated_at), messages: o.chat_messages.length, project: projectOf(o), account: o.account?.uuid || null, missing };
}
function projectMeta(o) { return { name: str(o.name), updated: str(o.updated_at), docs: (o.docs || []).length, account: o.creator?.uuid || null }; }

/** Files that were attached to a message but whose contents the export does not carry. */
export function missingFiles(m) {
  if (!m || typeof m !== 'object') return [];
  const out = [], have = new Set((m.attachments || []).filter((a) => a?.extracted_content).map((a) => a.file_name));
  for (const f of m.files || []) { const n = f?.file_name || f?.name || f?.file_uuid || 'unnamed file'; if (!have.has(n)) out.push(n); }
  for (const a of m.attachments || []) if (a && !a.extracted_content) { const n = a.file_name || 'unnamed attachment'; if (!out.includes(n)) out.push(n); }
  return out;
}

// ---------- finding new exports ----------

/** Size and time of an export, whether a .zip or the folder Safari leaves after unzipping it. */
function stamp(f) {
  const st = fs.statSync(f); if (st.isFile()) return { size: st.size, mtime: Math.round(st.mtimeMs), newest: st.mtimeMs };
  let size = 0, newest = 0; for (const e of openExport(f).entries) { const x = fs.statSync(e.disk); size += x.size; newest = Math.max(newest, x.mtimeMs); }
  return { size, mtime: Math.round(newest), newest: Math.max(newest, st.mtimeMs) };
}
/** Looks two levels down only, so big unrelated folders in Downloads are not searched. */
const unzipped = (d) => { try { const k = new Set(), look = (x, rel, depth) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { if (e.isFile()) k.add(kindOf(rel + e.name)); else if (e.isDirectory() && depth < 1 && !e.name.startsWith('.')) look(path.join(x, e.name), `${rel}${e.name}/`, depth + 1); } }; look(d, '', 0); return k.has('chats') || (k.has('projects') && k.has('users')); } catch { return false; } };
export async function findExports(folder) {
  const dir = expand(folder), idx = loadIndex(), found = [], rejected = [];
  let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { dir, unreadable: e.code !== 'ENOENT', found, rejected }; }
  for (const e of names) {
    const f = path.join(dir, e.name), isZip = /\.zip$/i.test(e.name) && !e.isDirectory(); if (!isZip && !(e.isDirectory() && !e.name.startsWith('.') && unzipped(f))) continue;
    let st; try { st = stamp(f); } catch { continue; }
    if (Date.now() - st.newest < 1500 && Date.now() >= st.newest) continue; // still downloading
    if (idx.imports.some((i) => i.file === f && i.size === st.size && i.mtime === st.mtime)) continue;
    const sig = `${st.size}:${st.mtime}`; let s = sniffed.get(f)?.sig === sig ? sniffed.get(f).s : undefined;
    if (s === undefined) { s = await sniffExport(f); sniffed.set(f, { sig, s }); }
    if (!s) continue;
    if (s.reject) { if (Date.now() - st.newest < 30 * 864e5) rejected.push({ file: f, why: s.reject }); continue; }
    found.push({ file: f, mtime: st.mtime, accounts: s.accounts, known: s.accounts.some((a) => Object.hasOwn(idx.accounts, a.uuid)) });
  }
  return { dir, rejected, found: found.sort((a, b) => a.mtime - b.mtime) };
}
const sniffed = new Map();

/** Imports every new export in a folder. A different account needs an explicit yes. */
export async function autoImport(folder, { knownOnly = false } = {}) {
  const { found, unreadable, dir, rejected } = await findExports(folder);
  const out = { dir, unreadable, imported: [], needsConfirm: [], failed: rejected.map((r) => ({ file: r.file, error: `${path.basename(r.file)} is ${r.why}.`, rejected: true })) };
  for (const f of found) {
    if (knownOnly && !f.known) { out.needsConfirm.push({ file: f.file, account: f.accounts[0]?.email || f.accounts[0]?.uuid || 'it does not say which' }); continue; }
    try { out.imported.push(await importExport(f.file)); } catch (e) {
      if (e.code === 'NEWACCOUNT') out.needsConfirm.push({ file: f.file, account: f.accounts[0]?.email || f.accounts[0]?.uuid });
      else out.failed.push({ file: f.file, error: e.message });
    }
  }
  return out;
}

// ---------- reading back ----------

export function loadChat(ref, idx = loadIndex()) {
  const [id, v] = String(ref).trim().replace(/^.*\/chat\//, '').split('@'), meta = Object.hasOwn(idx.chats, id) ? idx.chats[id] : null;
  if (!meta) return null;
  if (v !== undefined) { const ver = meta.versions[Number(v) - 1]; if (!ver) return null; return { id, meta, chat: JSON.parse(fs.readFileSync(P('history', ver.file))), version: Number(v) }; }
  return { id, meta, chat: JSON.parse(fs.readFileSync(P('chats', `${id}.json`))) };
}
export const loadProjectRaw = (id) => JSON.parse(fs.readFileSync(P('projects', `${id}.json`)));
export function resolveProject(ref) {
  const idx = loadIndex(), q = String(ref).trim();
  if (Object.hasOwn(idx.projects, q)) return { id: q, meta: idx.projects[q] };
  const all = Object.entries(idx.projects), low = q.toLowerCase();
  let hit = all.filter(([, m]) => m.name.toLowerCase() === low);
  if (!hit.length) hit = all.filter(([, m]) => m.name.toLowerCase().includes(low));
  if (hit.length === 1) return { id: hit[0][0], meta: hit[0][1] };
  return { choices: hit.map(([id, m]) => ({ id, name: m.name })) };
}
export function loadMemories() {
  let names; try { names = fs.readdirSync(P('memories')); } catch { return []; }
  return names.filter((n) => n.endsWith('.json')).map((n) => ({ account: n.slice(0, -5), data: JSON.parse(fs.readFileSync(P('memories', n))) }));
}
export function projectMemory(id) {
  for (const m of loadMemories()) { const pm = m.data?.project_memories; if (pm && Object.hasOwn(pm, id)) return typeof pm[id] === 'string' ? pm[id] : JSON.stringify(pm[id], null, 2); }
  return '';
}

const longest = (s) => { let m = 0, n = 0; for (let i = 0; i < s.length; i++) { if (s.charCodeAt(i) === 96) { if (++n > m) m = n; } else n = 0; } return m; };
export const fence = (s, lang = '') => { s = String(s); const ticks = '`'.repeat(Math.max(3, longest(s) + 1)); return `${ticks}${lang}\n${s}\n${ticks}`; };

function renderBlock(b, full) {
  if (b == null) return '';
  if (typeof b === 'string') return b;
  if (b.type === 'text') { const extra = full && b.citations?.length ? `\n\n[Citations] ${JSON.stringify(b.citations)}` : ''; return (b.text ?? '') + extra; }
  if (!full) return null;
  if (b.type === 'thinking') return `[Thinking]\n${b.thinking ?? ''}${b.thinking ? '' : JSON.stringify(b)}`;
  if (b.type === 'tool_use') return `[Tool call: ${b.name ?? 'tool'}]\n${fence(JSON.stringify(b.input ?? {}, null, 2), 'json')}`;
  if (b.type === 'tool_result') {
    const c = Array.isArray(b.content) ? b.content.map((x) => (x?.type === 'text' ? x.text ?? '' : JSON.stringify(x))).join('\n') : typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? null);
    return `[Tool result${b.name ? `: ${b.name}` : ''}${b.is_error ? ' (error)' : ''}]\n${fence(c)}`;
  }
  return `[${b.type ?? 'item'}]\n${fence(JSON.stringify(b, null, 2), 'json')}`;
}

/** Renders a chat as text. detail "full" shows every block; "text" leaves out thinking and tool data and says how much. */
export function renderChat({ id, meta, chat, version }, { detail = 'full' } = {}) {
  const full = detail !== 'text', out = [], idx = new Map();
  let hidden = 0;
  out.push(`# ${chat.name || 'Untitled chat'}`, `Chat ID: ${id}${version ? ` (earlier version ${version})` : ''} | Created: ${chat.created_at || '?'} | Updated: ${chat.updated_at || '?'} | Messages: ${chat.chat_messages.length}`);
  if (chat.summary) out.push(`Summary: ${chat.summary}`);
  if (meta?.versions?.length && !version) out.push(`Note: ${plural(meta.versions.length, 'earlier version')} of this chat contain messages that are not here. Read with chat_id "${id}@1"${meta.versions.length > 1 ? `, "${id}@2"...` : ''}.`);
  chat.chat_messages.forEach((m, i) => {
    m = m && typeof m === 'object' ? m : { text: String(m) };
    idx.set(m.uuid, i + 1);
    const par = m.parent_message_uuid, prev = chat.chat_messages[i - 1]?.uuid;
    const branch = par && prev && par !== prev && idx.has(par) ? ` (alternative reply to message ${idx.get(par)})` : '';
    out.push(`\n## [${i + 1}] ${m.sender === 'human' ? 'User' : m.sender === 'assistant' ? 'Claude' : m.sender || 'Unknown'} - ${m.created_at || ''}${branch}`);
    for (const a of m.attachments || []) if (a?.extracted_content) out.push(`[Attached file: ${a.file_name || 'pasted text'}]\n${fence(a.extracted_content)}`);
    for (const f of missingFiles(m)) out.push(`[Attached file: ${f} - contents are NOT in Anthropic's export]`);
    const blocks = Array.isArray(m.content) ? m.content : [];
    const parts = blocks.map((b) => { const r = renderBlock(b, full); if (r === null) hidden++; return r; }).filter((x) => x);
    const hasText = blocks.some((b) => typeof b === 'string' || (b?.type === 'text' && b.text));
    if (!hasText && m.text) parts.push(m.text);
    out.push(parts.join('\n\n') || '(no text)');
  });
  if (hidden) out.push(`\n[${plural(hidden, 'thinking or tool block')} left out. Use detail "full" to see them.]`);
  return out.join('\n');
}

/** Cuts text into pages without losing or splitting characters. */
export function paginate(text, page = 1, size = 40000) {
  const cuts = [0];
  while (cuts.at(-1) < text.length) {
    let end = Math.min(cuts.at(-1) + size, text.length);
    if (end < text.length) { const nl = text.lastIndexOf('\n', end); if (nl > cuts.at(-1) + size / 2) end = nl + 1; else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--; }
    cuts.push(end);
  }
  const total = Math.max(1, cuts.length - 1);
  let p = Math.trunc(Number(page)) || 1; if (p < 0) p = total + 1 + p;
  if (p < 1 || p > total) return { page: p, total, text: '', outOfRange: true };
  return { page: p, total, text: text.slice(cuts[p - 1], cuts[p] ?? text.length) };
}

export function renderProject(id) {
  const p = loadProjectRaw(id), mem = projectMemory(id), idx = loadIndex();
  const chats = Object.entries(idx.chats).filter(([, c]) => c.project === id);
  const out = [`# Project: ${p.name || 'Untitled project'}`, `Project ID: ${id}`];
  if (p.description) out.push(`\n## Description\n${p.description}`);
  out.push(`\n## Instructions\n${p.prompt_template || '(none)'}`);
  if (mem) out.push(`\n## Project memory\n${mem}`);
  out.push(`\n## Knowledge files (${(p.docs || []).length})`);
  (p.docs || []).forEach((d, i) => out.push(typeof d.content === 'string' ? `\n### [${i + 1}] ${d.filename || 'Untitled'}\n${fence(d.content)}` : `\n### [${i + 1}] ${d.filename || 'Untitled'} - contents are NOT in Anthropic's export`));
  out.push(`\n## Chats in this project`, chats.length ? chats.map(([c, m]) => `- ${m.name || 'Untitled chat'} (${c}, ${plural(m.messages, 'message')})`).join('\n') : "Anthropic's export does not say which chats belong to this project. Use search_history to find them by topic.");
  return out.join('\n');
}

// ---------- search ----------

const cache = new Map(); let cacheBytes = 0;
const CACHE_MAX = 200e6;
function searchable(key, sha, make) {
  const hit = cache.get(key);
  if (hit?.sha === sha) return hit.text;
  if (hit) { cacheBytes -= hit.text.length; cache.delete(key); }
  const text = make();
  if (cacheBytes + text.length < CACHE_MAX) { cache.set(key, { sha, text }); cacheBytes += text.length; }
  return text;
}
const fold = (s) => String(s).normalize('NFKC').toLowerCase();
const STOP = new Set('a an and are as at be but by did do for from had has have how i in is it me my of on or our that the their this to was we were what when where which who why with you your about'.split(' '));

export function search(query, { limit = 10 } = {}) {
  const idx = loadIndex(), q = fold(String(query)).trim();
  let terms = [...new Set(q.split(/[^\p{L}\p{N}\p{M}_.+#@/-]+/u).map((t) => t.replace(/^[./-]+|[./-]+$/g, '')).filter(Boolean))];
  const strong = terms.filter((t) => !STOP.has(t)); if (strong.length) terms = strong;
  if (!terms.length) return { results: [], total: 0 };
  const docs = [];
  const consider = (kind, id, title, text, date) => {
    const low = fold(text), t = fold(title);
    const tf = terms.map((x) => { let n = 0, i = -1; while (n < 50 && (i = low.indexOf(x, i + 1)) >= 0) n++; return n; });
    const inTitle = terms.map((x) => t.includes(x));
    if (tf.some(Boolean) || inTitle.some(Boolean)) docs.push({ kind, id, title, date, tf, inTitle, len: low.length, phrase: terms.length > 1 && low.includes(q) });
  };
  const textOf = {
    chat: (id) => searchable('c' + id, idx.chats[id].sha + idx.chats[id].versions.length, () => [renderChat(loadChat(id, idx)), ...idx.chats[id].versions.map((_, i) => renderChat(loadChat(`${id}@${i + 1}`, idx)))].join('\n')),
    project: (id) => searchable('p' + id, idx.projects[id].sha + idx.projects[id].versions.length, () => [renderProject(id), ...idx.projects[id].versions.map((v) => { try { const o = JSON.parse(fs.readFileSync(P('history', v.file))); return `# Earlier version of this project\n${o.prompt_template || ''}\n${(o.docs || []).map((d) => `${d.filename}\n${d.content || ''}`).join('\n')}`; } catch { return ''; } })].join('\n')),
    memory: (id) => { const m = loadMemories().find((x) => x.account === id); const old = (idx.memories[id]?.versions || []).map((v) => { try { return `\n# Earlier saved memory\n${memoryText(JSON.parse(fs.readFileSync(P('history', v.file))))}`; } catch { return ''; } }); return m ? memoryText(m.data) + old.join('\n') : ''; },
  };
  for (const [id, m] of Object.entries(idx.chats)) { try { consider('chat', id, m.name || 'Untitled chat', textOf.chat(id), m.updated); } catch { /* one damaged chat must not stop the search; verify reports it */ } }
  for (const [id, m] of Object.entries(idx.projects)) consider('project', id, m.name || 'Untitled project', textOf.project(id), m.updated);
  for (const m of loadMemories()) consider('memory', m.account, 'Saved memory', textOf.memory(m.account), '');
  const N = Object.keys(idx.chats).length + Object.keys(idx.projects).length + 1;
  const idf = terms.map((_, i) => Math.log(1 + N / (1 + docs.filter((d) => d.tf[i] || d.inTitle[i]).length)));
  for (const d of docs) d.score = terms.reduce((s, _, i) => s + idf[i] * (Math.log1p(d.tf[i]) / Math.log(20 + d.len / 2000) + (d.inTitle[i] ? 1.5 : 0) + (d.tf[i] || d.inTitle[i] ? 1 : 0)), 0) + (d.phrase ? 3 : 0);
  docs.sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)));
  return { total: docs.length, results: docs.slice(0, limit).map((d) => ({ kind: d.kind, id: d.id, title: d.title, date: d.date, snippets: snippets(textOf[d.kind](d.id), terms, q) })) };
}
function snippets(text, terms, q) {
  const low = text.toLowerCase(), spots = [];
  for (const t of [q, ...terms]) { const i = low.indexOf(t); if (i >= 0 && !spots.some((s) => Math.abs(s - i) < 160)) spots.push(i); if (spots.length >= 3) break; }
  return spots.map((i) => {
    const a = Math.max(0, i - 120), b = Math.min(text.length, i + 200), n = [...text.slice(0, i).matchAll(/^## \[(\d+)\]/gm)].at(-1)?.[1];
    return `${n ? `[message ${n}] ` : ''}${a ? '...' : ''}${text.slice(a, b).replace(/\s+/g, ' ').trim()}${b < text.length ? '...' : ''}`;
  });
}
export function memoryText(d) {
  if (typeof d === 'string') return d;
  const out = [];
  if (d?.conversations_memory) out.push(typeof d.conversations_memory === 'string' ? d.conversations_memory : JSON.stringify(d.conversations_memory, null, 2));
  const idx = loadIndex();
  for (const [k, v] of Object.entries(d?.project_memories || {})) out.push(`\n## Project: ${idx.projects[k]?.name || k}\n${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`);
  const rest = Object.fromEntries(Object.entries(d || {}).filter(([k]) => !['conversations_memory', 'project_memories', 'account_uuid'].includes(k)));
  if (Object.keys(rest).length) out.push(`\n## Other saved memory\n${JSON.stringify(rest, null, 2)}`);
  return out.join('\n');
}

// ---------- gaps, verification, rebuild kit ----------

export function gaps() {
  const idx = loadIndex(), files = [];
  for (const [id, m] of Object.entries(idx.chats)) {
    if (!m.missing) continue;
    loadChat(id, idx).chat.chat_messages.forEach((msg, i) => { for (const f of missingFiles(msg)) files.push({ where: m.name || 'Untitled chat', chat: id, message: i + 1, file: f }); });
  }
  for (const id of Object.keys(idx.projects)) for (const d of loadProjectRaw(id).docs || []) if (typeof d.content !== 'string') files.push({ where: `Project: ${idx.projects[id].name}`, project: id, file: d.filename || 'Untitled' });
  return files;
}

/** Re-reads every stored item and, where the original ZIP still exists, checks it item by item. */
export async function verify() {
  const idx = loadIndex(), r = { chats: 0, projects: 0, messages: 0, bad: [], sources: [], skipped: [] };
  const shas = new Set();
  for (const [rel, o] of Object.entries(idx.other)) if (good(P('other', rel), o.sha)) shas.add(o.sha); else r.bad.push(`${o.name}: missing or changed`);
  for (const [id, m] of Object.entries(idx.memories)) for (const [f, sha] of [[P('memories', `${id}.json`), m.sha], ...(m.versions || []).map((v) => [P('history', v.file), v.sha])]) if (!good(f, sha)) r.bad.push('Saved memory: missing or changed');
  for (const kind of ['chats', 'projects']) for (const [id, m] of Object.entries(idx[kind])) {
    let b; try { b = fs.readFileSync(P(kind, `${id}.json`)); } catch { r.bad.push(`${m.name || id}: file missing from the vault`); continue; }
    if (sha256(b) !== m.sha) { r.bad.push(`${m.name || id}: contents changed since import`); continue; }
    r[kind]++; if (kind === 'chats') r.messages += m.messages; shas.add(m.sha);
    for (const v of m.versions) { try { if (sha256(fs.readFileSync(P('history', v.file))) === v.sha) shas.add(v.sha); else r.bad.push(`${m.name || id}: an earlier version changed`); } catch { r.bad.push(`${m.name || id}: an earlier version is missing`); } }
  }
  for (const file of new Set(idx.imports.map((i) => i.file))) {
    const imp = idx.imports.findLast((i) => i.file === file);
    let st; try { st = stamp(file); } catch { r.skipped.push(file); continue; }
    if (st.size !== imp.size || st.mtime !== imp.mtime) { r.skipped.push(file); continue; }
    const ex = openExport(file); let checked = 0, absent = 0;
    try {
      for (const e of ex.entries) {
        const k = kindOf(e.name); if (k !== 'chats' && k !== 'projects') continue;
        for await (const el of splitJson(ex.stream(e))) {
          checked++;
          if (shas.has(sha256(el))) continue;
          // Superseded by a newer copy that contains every message of this one.
          const o = JSON.parse(el);
          if (k === 'chats' && Object.hasOwn(idx.chats, String(o.uuid))) { const have = new Set(); for (const f of [P('chats', `${o.uuid}.json`), ...idx.chats[o.uuid].versions.map((v) => P('history', v.file))]) try { for (const m of JSON.parse(fs.readFileSync(f)).chat_messages) have.add(msgKey(m)); } catch { /* reported above */ } if ((o.chat_messages || []).every((m) => have.has(msgKey(m)))) continue; }
          absent++; r.bad.push(`${o.name || o.uuid}: in ${path.basename(file)} but not in the vault`);
        }
      }
      r.sources.push({ file, checked, absent });
    } finally { ex.close(); }
  }
  r.ok = !r.bad.length;
  return r;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Writes ready-to-upload folders so projects can be recreated natively in the new account. */
export function makeKit(outDir) {
  const root = expand(outDir || '~/SessionFerry/Rebuild kit'), idx = loadIndex(), rows = [], name = uniqueNamer();
  const own = path.join(root, '.sessionferry-kit');
  if (fs.existsSync(root) && fs.readdirSync(root).length && !fs.existsSync(own)) throw new Error(`${root} already has other files in it. Choose an empty folder.`);
  for (const d of ['Projects', 'Chats']) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  mkdirp(root); fs.writeFileSync(own, 'Folder managed by SessionFerry. Its contents are rebuilt each time.\n');
  for (const id of Object.keys(idx.projects)) {
    const p = loadProjectRaw(id), dir = name(safeName(p.name, 'Untitled project')), abs = path.join(root, 'Projects', dir), fn = uniqueNamer(), miss = [];
    mkdirp(path.join(abs, 'Upload these files'));
    const put = (n, c) => fs.writeFileSync(path.join(abs, 'Upload these files', fn(n)), c, { mode: 0o600 });
    for (const d of p.docs || []) { if (typeof d.content === 'string') { let n = safeName(d.filename, 'Untitled'); if (!/\.(txt|md|csv|json|html?|xml|ya?ml|js|ts|tsx|jsx|py|java|c|cpp|h|rb|go|rs|php|sh|sql|css|log|toml|ini|tex|kt|swift|r)$/i.test(n)) n += '.txt'; put(n, d.content); } else miss.push(d.filename || 'Untitled'); }
    const mem = projectMemory(id); if (mem) put('Project memory from old account.md', mem);
    for (const [cid, c] of Object.entries(idx.chats)) if (c.project === id) put(safeName(`Chat - ${c.name || 'Untitled chat'}`) + '.md', renderChat(loadChat(cid, idx), { detail: 'text' }));
    fs.writeFileSync(path.join(abs, 'Instructions.txt'), p.prompt_template || '', { mode: 0o600 });
    rows.push({ name: p.name || 'Untitled project', dir, desc: p.description || '', instr: p.prompt_template || '', n: fs.readdirSync(path.join(abs, 'Upload these files')).length, miss });
  }
  const cn = uniqueNamer(); mkdirp(path.join(root, 'Chats'));
  for (const [id, c] of Object.entries(idx.chats)) fs.writeFileSync(path.join(root, 'Chats', cn(`${/^\d{4}-\d\d-\d\d/.test(c.created) ? c.created.slice(0, 10) : 'undated'} ${safeName(c.name, 'Untitled chat')}.md`)), renderChat(loadChat(id, idx)), { mode: 0o600 });
  const memory = loadMemories().map((m) => (typeof m.data?.conversations_memory === 'string' ? m.data.conversations_memory : m.data?.conversations_memory ? JSON.stringify(m.data.conversations_memory, null, 2) : '')).filter(Boolean).join('\n\n');
  fs.writeFileSync(path.join(root, 'Start here.html'), kitHtml(rows, memory, Object.keys(idx.chats).length), { mode: 0o600 });
  return { root, projects: rows.length, chats: Object.keys(idx.chats).length, memory: !!memory, missing: rows.reduce((s, r) => s + r.miss.length, 0) };
}
function kitHtml(rows, memory, chats) {
  const box = (t) => `<textarea readonly rows="6">${esc(t)}</textarea><button type="button">Copy</button>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rebuild kit</title><style>
:root{color-scheme:light dark}body{font:16px/1.55 system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:2rem 1rem 5rem}h1{line-height:1.2}section{border-top:1px solid #8886;padding:1.25rem 0}textarea{width:100%;box-sizing:border-box;font:13px/1.5 ui-monospace,monospace;padding:.6rem;border:1px solid #8888;border-radius:6px}button{font:inherit;padding:.45rem 1rem;margin:.4rem 0;border-radius:6px;border:1px solid #888;cursor:pointer}code{overflow-wrap:anywhere}.warn{border-left:3px solid #c60;padding-left:.8rem}label{font-weight:600}</style>
<h1>Rebuild your projects in the new account</h1><p>Do this once for each project you want in the Claude sidebar, including on your phone. The ${plural(chats, 'chat')} from your old account are readable in the <b>Chats</b> folder next to this page.</p>
${memory ? `<section><h2>Your saved memory</h2><p>Copy this, then in the new account open Claude's memory settings and choose the import option.</p>${box(memory)}</section>` : ''}
${rows.map((r) => `<section><h2><label><input type="checkbox"> ${esc(r.name)}</label></h2><ol><li>In the new account, create a project with this name.${r.desc ? `<br>Description: ${esc(r.desc)}` : ''}</li><li>${r.instr ? `Paste these instructions:<br>${box(r.instr)}` : 'This project had no instructions.'}</li><li>${r.n ? `Upload everything in <code>Projects/${esc(r.dir)}/Upload these files</code> (${plural(r.n, 'file')}).` : 'There are no files to upload.'}</li></ol>${r.miss.length ? `<p class="warn">Not in Anthropic's export, so add these from your own copies: ${r.miss.map(esc).join(', ')}</p>` : ''}</section>`).join('\n')}
<script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{const t=b.previousElementSibling;t.select();(navigator.clipboard?navigator.clipboard.writeText(t.value):Promise.reject()).catch(()=>document.execCommand('copy')).then(()=>{b.textContent='Copied';setTimeout(()=>b.textContent='Copy',1500)})}</script></html>`;
}
