// Instructions, memory, skills, commands and helper agents for Codex and OpenCode.
// Only adds. Files the user already has are left alone; our own additions are marked and refreshed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as codex from './targets/codex.mjs';
import * as opencode from './targets/opencode.mjs';
import { SECRET_FILE, atomicWrite, plural, readJson, dataDir, safeName, sha256 } from './util.mjs';

const left = new Set();
const A = '<!-- sessionferry:start (moved from Claude; edits here are replaced on the next sync) -->', B = '<!-- sessionferry:end -->';
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
/** Expands @imports, but only notes kept inside the Claude folder. */
function inline(file, depth = 0, seen = new Set(), root = path.dirname(file)) {
  const t = read(file); if (t === null || seen.has(file) || depth > 5) return ''; seen.add(file);
  return t.replace(/^@(\S+)\s*$/gm, (m, p) => { const f = p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(path.dirname(file), p), ok = /\.(md|txt)$/i.test(f) && !path.relative(root, f).startsWith('..') && !path.isAbsolute(path.relative(root, f)), x = ok ? inline(f, depth + 1, seen, root) : ''; if (!x) left.add(p); return x || m; });
}
export function copyExtras(src, to) {
  left.clear(); const did = [], problems = [], lf = path.join(dataDir(), 'extras.json'), led = readJson(lf, {}), t = to === 'codex' ? { rules: codex.instructionsFile(), skills: path.join(os.homedir(), '.agents', 'skills') } : { rules: path.join(opencode.configHome(), 'AGENTS.md'), skills: path.join(opencode.configHome(), 'skills') };
  const step = (what, fn) => { try { const n = fn(); if (n) did.push(typeof n === 'string' ? n : `${plural(n, what)} copied`); } catch (e) { problems.push(`${what}: ${e.message}`); } };
  // Write only if absent or unchanged since we wrote it.
  const put = (f, data) => { const buf = Buffer.from(data), cur = fs.existsSync(f) ? sha256(fs.readFileSync(f)) : null, h = sha256(buf); if (cur === h) { led[f] = h; return false; } if (cur && led[f] !== cur) return false; atomicWrite(f, buf); led[f] = h; return true; };
  step('instructions', () => {
    const mine = inline(path.join(src, 'CLAUDE.md')).trim(); if (!mine) return 0;
    const cur = read(t.rules); if (to === 'opencode' && cur === null) return 0; // OpenCode already reads ~/.claude/CLAUDE.md
    const block = `${A}\n${mine}\n${B}`, i = cur?.indexOf(A) ?? -1, j = cur?.indexOf(B) ?? -1, next = i >= 0 && j > i ? cur.slice(0, i) + block + cur.slice(j + B.length) : cur?.trim() ? `${cur.trimEnd()}\n\n${block}\n` : `${block}\n`;
    if (next === cur) return 0; if (cur !== null) atomicWrite(`${t.rules}.before-sessionferry`, cur); atomicWrite(t.rules, next); return `Instructions added to ${path.basename(t.rules)}`;
  });
  const tree = (from, toDir) => { let n = 0; for (const r of fs.readdirSync(from, { recursive: true })) { const f = path.join(from, String(r)); if (SECRET_FILE.test(path.basename(String(r)))) { left.add(path.basename(String(r))); continue; } if (!/(^|[\\/])(\.git|node_modules|\.trash)([\\/]|$)/.test(String(r)) && fs.statSync(f).isFile() && put(path.join(toDir, String(r)), fs.readFileSync(f))) n++; } return n; };
  if (to === 'codex') step('skill', () => { const d = path.join(src, 'skills'); let n = 0; for (const s of fs.existsSync(d) ? fs.readdirSync(d) : []) if (fs.existsSync(path.join(d, s, 'SKILL.md')) && tree(path.join(d, s), path.join(t.skills, s))) n++; return n; });
  step('command', () => {
    const d = path.join(src, 'commands'); let n = 0; if (!fs.existsSync(d)) return 0;
    for (const r of fs.readdirSync(d, { recursive: true }).map(String).filter((x) => x.endsWith('.md'))) {
      const body = fs.readFileSync(path.join(d, r), 'utf8'), nm = safeName(r.slice(0, -3).replace(/[\\/]/g, '-')).replace(/[^\w-]/g, '-').toLowerCase().slice(0, 60);
      if (to === 'opencode') { if (put(path.join(opencode.configHome(), 'commands', `${nm}.md`), body)) n++; } else { const fm = body.match(/^---\n([\s\S]*?)\n---\n?/), desc = fm?.[1].match(/^description:\s*(.+)$/m)?.[1].replace(/^["']|["']$/g, '') || `The /${nm} command from Claude Code`; if (put(path.join(t.skills, nm, 'SKILL.md'), `---\nname: ${nm}\ndescription: ${JSON.stringify(desc)}\n---\n\n${fm ? body.slice(fm[0].length) : body}`)) n++; }
    }
    return n;
  });
  if (to === 'opencode') step('helper agent', () => {
    const d = path.join(src, 'agents'); let n = 0; if (!fs.existsSync(d)) return 0;
    for (const r of fs.readdirSync(d).filter((x) => x.endsWith('.md'))) { const b = fs.readFileSync(path.join(d, r), 'utf8'), fm = b.match(/^---\n([\s\S]*?)\n---\n?/), desc = fm?.[1].match(/^description:\s*(.+)$/m)?.[1].replace(/^["']|["']$/g, '') || r.slice(0, -3); if (put(path.join(opencode.configHome(), 'agents', r), `---\ndescription: ${JSON.stringify(desc)}\nmode: subagent\n---\n${fm ? b.slice(fm[0].length) : b}`)) n++; }
    return n;
  });
  step('memory file', () => {
    const root = path.join(src, 'projects'), out = path.join(t.skills, 'claude-memory'); let n = 0; const list = [];
    for (const p of fs.existsSync(root) ? fs.readdirSync(root) : []) { const m = path.join(root, p, 'memory'); if (!fs.existsSync(m)) continue; const files = fs.readdirSync(m, { recursive: true }).map(String).filter((x) => fs.statSync(path.join(m, x)).isFile()); if (!files.length) continue; n += tree(m, path.join(out, 'projects', p)); list.push(p); }
    if (list.length) put(path.join(out, 'SKILL.md'), `---\nname: claude-memory\ndescription: Notes Claude saved about this user and their projects (preferences, decisions, corrections). Read at the start of work in any project listed inside.\n---\n\nEach folder under projects/ belongs to one project. Its name is the project's path with every symbol replaced by "-". Find the one matching the current folder, read MEMORY.md there first, then the files it points to.\n\n${list.map((p) => `- projects/${p}`).join('\n')}\n`);
    return n;
  });
  if (left.size) did.push(`Left out for safety: ${[...left].slice(0, 5).join(', ')}`);
  atomicWrite(lf, JSON.stringify(led)); return { did, problems };
}
