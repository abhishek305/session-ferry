// ChatGPT has no way to import chats as chats. This makes ready-to-upload Project files instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite, mkdirp, plural, readJson, safeName, sha256, uniqueNamer } from '../util.mjs';
import { fence } from '../vault.mjs';
import { values } from '../normalize.mjs';
export const id = 'chatgpt', label = 'ChatGPT';
export const root = () => path.join(os.homedir(), 'SessionFerry', 'ChatGPT');
const PART = 3_000_000; // characters: well under ChatGPT's 2M-token limit per file

export function render(s, img) {
  const out = [`# ${s.title}`, `Session ${s.id}. Started ${new Date(s.created).toISOString()}. Last used ${new Date(s.updated).toISOString()}.${s.cwd ? ` Folder: ${s.cwd}` : ''}`];
  const pic = (b) => `[Image: ${img(b)}]`;
  s.turns.forEach((t, i) => {
    out.push(`\n## [${i + 1}] ${t.role === 'user' ? 'User' : 'Claude'}${t.ts ? `, ${new Date(t.ts).toISOString()}` : ''}`);
    for (const b of t.blocks) {
      if (b.type === 'image') out.push(pic(b));
      else if (b.type === 'thinking') out.push(`[Claude's reasoning]\n${b.text}`);
      else if (b.type === 'summary') out.push(`[Summary of the conversation up to here]\n${b.text}`);
      else if (b.type === 'tool') { out.push(`[Tool: ${b.name}]`); const L = Object.entries(b.input && typeof b.input === 'object' ? b.input : { value: b.input }); for (const [k, v] of L) out.push(`${k}: ${typeof v === 'string' ? (v.includes('\n') ? `\n${fence(v)}` : v) : `\n${fence(JSON.stringify(v, null, 2))}`}`); out.push(b.done ? `[Result${b.error ? ', failed' : ''}]` : '[No result was recorded]'); for (const p of b.output) out.push(p.type === 'image' ? pic(p) : fence(p.text)); } else out.push(b.text);
    }
  });
  return out.join('\n');
}
/** Everything in a session that its own text lacks. */
function absent(s, t) {
  const has = (x) => t.includes(x) || t.includes(JSON.stringify(x).slice(1, -1)), out = []; let at = 0;
  for (const turn of s.turns) for (const b of turn.blocks) {
    if (b.type === 'image') continue;
    if (b.type === 'tool') { for (const v of [...values(b.input), ...b.output.filter((p) => p.type === 'text').map((p) => p.text)]) if (!has(v)) out.push(v); } else { const i = t.indexOf(b.text, at); if (i < 0) out.push(b.text); else at = i + b.text.length; }
  }
  return out;
}
const LIST = '.sessionferry-files.json';
/** g: { source, name, instructions, memory, docs, sessions }. Built aside, then swapped in, so a failure leaves the last good copy. */
export function writeGroup(g, dirName) {
  const home = path.join(root(), safeName(g.source)), dir = path.join(home, dirName), tmp = `${dir}.new`, made = []; fs.rmSync(tmp, { recursive: true, force: true }); mkdirp(tmp);
  const put = (rel, data) => { atomicWrite(path.join(tmp, ...rel.split('/')), data); made.push(rel); };
  const pics = new Set(), img = (b) => { const n = `${sha256(b.data).slice(0, 12)}.${(b.mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '').replace('jpeg', 'jpg')}`; if (!pics.has(n)) { pics.add(n); put(`Images/${n}`, Buffer.from(b.data, 'base64')); } return n; };
  const files = [], sums = [], problems = new Map(), index = []; let cur = [], len = 0;
  const close = () => { if (!len) return; const n = `Chats ${files.length + 1}.md`, t = cur.join(''); put(n, t); files.push(n); sums.push(sha256(Buffer.from(t))); cur = []; len = 0; };
  for (const s of [...g.sessions].sort((a, b) => b.updated - a.updated)) {
    let t = render(s, img) + '\n\n---\n\n'; const lost = absent(s, t); if (lost.length) problems.set(s.id, lost);
    if (len && len + t.length > PART) close(); const first = files.length + 1;
    while (t.length > PART) { let k = t.lastIndexOf('\n', PART); if (k < PART / 2) { k = PART; if (/[\uD800-\uDBFF]/.test(t[k - 1])) k--; } cur = [t.slice(0, k)]; len = k; t = t.slice(k); close(); }
    cur.push(t); len += t.length;
    index.push(`- ${s.title} (${new Date(s.updated).toISOString().slice(0, 10)}, ${plural(s.turns.length, 'message')}): Chats ${first}.md${files.length + 1 > first ? ` to Chats ${files.length + 1}.md` : ''}`);
  }
  close();
  files.forEach((n, i) => { if (sha256(fs.readFileSync(path.join(tmp, n))) !== sums[i]) throw new Error(`${n} was not saved correctly.`); });
  const named = uniqueNamer(); let know = 0; for (const d of [...(g.docs || []), ...(g.memory ? [{ filename: 'Project memory.md', content: g.memory }] : [])]) if (typeof d.content === 'string') { put(`Knowledge/${named(safeName(d.filename, 'file') + (/\.\w{1,5}$/.test(d.filename || '') ? '' : '.txt'))}`, d.content); know++; }
  const up = files.length + know + 1, instr = g.instructions || '';
  if (files.length) put('Index.md', `# ${g.name}: history from Claude\n\nThese files hold complete past conversations. Look here first to find which file has a topic.\n\n${index.join('\n')}\n`);
  const steps = [`In ChatGPT, create a project called "${g.name}".`, instr ? 'Open the project\'s instructions and paste the text from Instructions.txt.' : null, files.length ? `Add Index.md and every "Chats" file${know ? ', then everything in the Knowledge folder' : ''}: ${plural(up, 'file')} in total, up to 10 at a time.` : know ? `Add everything in the Knowledge folder: ${plural(know, 'file')}.` : null, pics.size ? 'Pictures are in the Images folder. Add only the ones you need.' : null, files.length ? 'Ask: "Read Index.md and tell me where we left off."' : null].filter(Boolean);
  put('READ ME FIRST.txt', `How to add "${g.name}" to ChatGPT\n\n${steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\nSessionFerry replaces the files it made here on the next sync. Files you add yourself stay.\n\nProject file limits: 5 on Free, 25 on Go and Plus, 40 on Pro, Business, Enterprise and Edu.${up > 5 ? ` You have ${up}, so Free is not enough.` : ''}\n${instr.length > 8000 ? `Your instructions are ${instr.length} characters. ChatGPT is reported to stop at 8,000, so shorten them or add Instructions.txt as a file.\n` : ''}`);
  if (instr) put('Instructions.txt', instr);
  atomicWrite(path.join(tmp, LIST), JSON.stringify(made));
  // Swap in. Anything in the old folder that we did not create belongs to the user and stays.
  if (fs.existsSync(dir)) { const old = readJson(path.join(dir, LIST), []); for (const r of Array.isArray(old) ? old : []) if (typeof r === 'string' && !r.split(/[\\/]/).includes('..')) fs.rmSync(path.join(dir, r), { force: true }); } else mkdirp(dir);
  for (const r of [...made, LIST]) { const to = path.join(dir, ...r.split('/')); mkdirp(path.dirname(to)); if (fs.existsSync(to) && r !== LIST) fs.renameSync(to, `${to}.yours`); fs.renameSync(path.join(tmp, ...r.split('/')), to); }
  fs.rmSync(tmp, { recursive: true, force: true });
  return { dir, files: up, problems };
}
export const next = () => [{ text: 'Each subfolder is one ChatGPT project. Start with its READ ME FIRST file.', action: 'chatgpt', label: 'Open the folder' }, { text: 'If you use the Codex view in the ChatGPT desktop app, sync to OpenAI Codex instead. You can then continue each session.' }];
