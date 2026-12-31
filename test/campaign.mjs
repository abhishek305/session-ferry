// Thousands of random histories. usage: node test/campaign.mjs [runs per kind, default 200] [first seed, default 1]
// Every message carries a unique mark. The check looks for the marks itself, so it does not depend on the tool's own verification.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { syncAccounts, syncFolder, hadProblems } from '../src/code.mjs'; import { readClaudeCode } from '../src/session.mjs';
import * as codex from '../src/targets/codex.mjs'; import { render } from '../src/targets/chatgpt.mjs'; import { claudeToOpencode } from '../src/targets/opencode-convert.mjs';
const runs = +(process.argv[2] || 200), first = +(process.argv[3] || 1), ROOT = fs.mkdtempSync(path.join(process.env.FERRY_TEST_DIR || os.tmpdir(), 'campaign-'));
fs.fsyncSync = () => {}; // waiting for the disk adds hours and tests nothing here
for (const k of ['HOME', 'USERPROFILE']) process.env[k] = ROOT;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WORDS = ['नमस्ते', '🚀🌍', '```js\nlet a = "x\\n";\n```', 'C:\\Users\\me\\file.txt', '<b>&amp;</b>', '"quotes" and \'more\'', '\ttab', 'ünï', '# heading', '日本語', '$HOME `ls`', '\u2028line', '{"a":[1,2]}', 'x'.repeat(3000)];
function world(seed) {
  let s = seed, c = 0; const rnd = (n) => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) % n; };
  const uuid = () => { const h = crypto.createHash('sha256').update(`${seed}:${c++}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
  return { rnd, uuid, mark: () => `MARK${seed}x${c++}E`, pick: (a) => a[rnd(a.length)] };
}
const asComputer = (dir, fn) => { process.env.SESSIONFERRY_HOME = path.join(dir, '.sessionferry'); process.env.CODEX_HOME = path.join(dir, '.codex'); return fn(); };
const files = (d) => { const p = path.join(d, 'projects', '-p'); try { return fs.readdirSync(p).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(p, f)); } catch { return []; } };
const marks = (t) => new Set(t.match(/MARK\d+x\d+E/g) || []);
const state = (d) => files(d).map((f) => path.basename(f) + crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')).sort().join();

// Random work on 2 or 3 computers, syncing at random moments, sometimes both sides growing the same session
function moves(seed, shared) {
  const w = world(seed), dir = path.join(ROOT, `${shared ? 'f' : 'a'}${seed}`), n = 2 + w.rnd(2), hub = path.join(dir, 'drive'), D = [...Array(n)].map((_, i) => path.join(dir, `pc${i}`, '.claude')), all = new Set(), problems = []; let syncs = 0, code = '';
  D.forEach((d) => fs.mkdirSync(path.join(d, 'projects', '-p'), { recursive: true })); fs.mkdirSync(hub);
  const go = (i, j) => { syncs++; const r = shared ? asComputer(path.dirname(D[i]), () => syncFolder(hub, { configDir: D[i], code })) : asComputer(dir, () => syncAccounts(D[i], D[j])); if (shared) code = r.code; if (hadProblems(r)) problems.push(`problem reported: ${JSON.stringify(r).slice(0, 300)}`); };
  const add = (f, id, eol = '\n') => { const m = w.mark(); all.add(m); const t = `${m} ${w.pick(WORDS)}`, rows = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : []; fs.appendFileSync(f, JSON.stringify({ parentUuid: rows.at(-1)?.uuid ?? null, type: w.rnd(2) ? 'user' : 'assistant', uuid: w.uuid(), sessionId: id, timestamp: new Date(1.79e12 + rows.length * 1000).toISOString(), message: { role: 'user', content: t } }) + eol); };
  for (let k = 0; k < 14; k++) { const i = w.rnd(n), F = files(D[i]); if (!F.length || !w.rnd(4)) { const id = w.uuid(); add(path.join(D[i], 'projects', '-p', `${id}.jsonl`), id); } else { const f = w.pick(F); add(f, path.basename(f, '.jsonl')); } if (!w.rnd(2)) { const a = w.rnd(n); go(a, (a + 1 + w.rnd(n - 1)) % n); } }
  const round = () => { for (let i = 0; i < n; i++) if (shared) go(i); else for (let j = 0; j < n; j++) if (i !== j) go(i, j); };
  round(); round(); round(); const before = D.map(state).join('|'); round(); if (D.map(state).join('|') !== before) problems.push('did not settle');
  for (const [i, d] of D.entries()) { const t = files(d).map((f) => fs.readFileSync(f, 'utf8')), have = marks(t.join('')), gone = [...all].filter((m) => !have.has(m)); if (gone.length) problems.push(`computer ${i} is missing ${gone}`); try { t.join('').trim().split('\n').forEach((x) => JSON.parse(x)); } catch (e) { problems.push(`computer ${i} has a damaged line: ${e.message}`); } }
  // A session continued on both sides is kept as two conversations. Each one must exist everywhere, whole and in order (its file name may differ).
  const talks = D.map((d) => files(d).map((f) => (fs.readFileSync(f, 'utf8').match(/MARK\d+x\d+E/g) || []).join())); talks.forEach((A, i) => talks.forEach((B, j) => { for (const a of A) if (!B.some((b) => b.startsWith(a))) problems.push(`a conversation on computer ${i} is not whole on computer ${j}`); }));
  fs.rmSync(dir, { recursive: true, force: true }); return { problems, messages: all.size, syncs };
}

// A random conversation (text, thinking, parallel tools, errors, images, compaction) turned into each other format
function convert(seed) {
  const w = world(seed), dir = path.join(ROOT, `c${seed}`), id = w.uuid(), L = [], order = [], tools = [], problems = []; let par = null, t = 1.79e12;
  const say = () => { const m = w.mark(); order.push(m); return `${m} ${w.pick(WORDS)}`; }, row = (o, p = par) => { const u = w.uuid(); L.push({ parentUuid: p, isSidechain: false, uuid: u, timestamp: new Date(t += 1000).toISOString(), cwd: dir, sessionId: id, ...o }); par = u; return u; };
  const U = (content, x = {}, p) => row({ type: 'user', message: { role: 'user', content }, ...x }, p), A = (mid, b) => row({ type: 'assistant', message: { id: mid, role: 'assistant', model: 'claude-opus-5-6', content: [b], usage: { input_tokens: 1, output_tokens: 1 } } });
  for (let k = 0, n = 2 + w.rnd(12); k < n; k++) { const mid = `m${k}`; U(w.rnd(6) ? say() : [{ type: 'text', text: say() }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]); if (!w.rnd(3)) A(mid, { type: 'thinking', thinking: 'hm', signature: 'x' });
    if (w.rnd(3)) { const calls = [...Array(1 + w.rnd(3))].map((_, i) => { const tid = `toolu_${k}_${i}`, a = w.mark(); tools.push(a); return [tid, A(mid, { type: 'tool_use', id: tid, name: w.pick(['Bash', 'Read', 'Edit', 'mcp__srv__do it', 'Task']), input: w.pick([{ command: a }, { file_path: `/x/${a}`, old_string: '\tif x {', new_string: 'b' }, { deep: [{ a }], n: 7 }]) })]; }); for (const [tid, u] of calls) { const o = w.mark(); tools.push(o); U([{ type: 'tool_result', tool_use_id: tid, ...(w.rnd(5) ? {} : { is_error: true }), content: w.rnd(2) ? `${o} ${w.pick(WORDS)}` : [{ type: 'text', text: o }] }], {}, u); } }
    A(`${mid}b`, { type: 'text', text: say() }); if (!w.rnd(12)) { const p = par; row({ type: 'system', subtype: 'compact_boundary', content: 'c', logicalParentUuid: p, compactMetadata: { trigger: 'auto' } }, null); U(say(), { isCompactSummary: true, isVisibleInTranscriptOnly: true }); } }
  L.push({ type: 'custom-title', customTitle: 'T', sessionId: id }); // so a missing first message cannot hide behind a title made from it
  fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `${id}.jsonl`), text = L.map((x) => JSON.stringify(x)).join('\n') + '\n'; fs.writeFileSync(f, text); let outputs = 0;
  asComputer(dir, () => { const S = readClaudeCode(f); if (S.length !== 1) problems.push(`${S.length} branches instead of 1`);
    for (const s of S) for (const [name, make] of [['codex', () => { const c = codex.newId(s), g = codex.write(s, c), bad = codex.verify(s, c); if (bad.length) problems.push(`codex check: ${bad[0]}`); return fs.readFileSync(g, 'utf8'); }], ['chatgpt', () => render(s, () => 'img')], ...['v1', 'v2'].map((v) => [`opencode ${v}`, () => JSON.stringify(claudeToOpencode(s.rows, { cwd: dir, sessionId: s.id, title: 'T', format: v }))])]) {
      outputs++; const out = make(), have = marks(out), gone = [...order, ...tools].filter((m) => !have.has(m)); if (gone.length) problems.push(`${name} is missing ${gone}`); const at = order.map((m) => out.lastIndexOf(m)); if (name === 'chatgpt' && at.some((x, i) => i && x < at[i - 1])) problems.push(`${name} is out of order`); } });
  if (fs.readFileSync(f, 'utf8') !== text) problems.push('the original changed'); fs.rmSync(dir, { recursive: true, force: true }); return { problems, messages: order.length + tools.length, syncs: outputs };
}

let bad = 0; console.log(`${process.platform} ${process.arch}, Node ${process.versions.node}, seeds ${first} to ${first + runs - 1}`);
for (const [name, unit, fn] of [['Between accounts', 'syncs', (s) => moves(s, false)], ['Through a shared folder, encrypted', 'syncs', (s) => moves(s, true)], ['Into Codex, ChatGPT and OpenCode formats', 'conversions', convert]]) {
  let fails = 0, messages = 0, syncs = 0; const t0 = Date.now();
  for (let s = first; s < first + runs; s++) { let r; try { r = fn(s); } catch (e) { r = { problems: [e.stack], messages: 0, syncs: 0 }; } messages += r.messages; syncs += r.syncs; if (r.problems.length) { fails++; if (fails < 4) console.log(`  seed ${s}: ${r.problems[0].slice(0, 500)}`); } }
  bad += fails; console.log(`${fails ? 'FAIL' : 'PASS'}  ${name}: ${runs - fails} of ${runs} histories complete, ${messages.toLocaleString('en-US')} messages, ${syncs.toLocaleString('en-US')} ${unit}${fails ? '' : `. With 95% confidence, fewer than ${(300 / runs).toFixed(runs < 1000 ? 1 : 2)}% of histories like these would lose anything`} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}
fs.rmSync(ROOT, { recursive: true, force: true }); console.log(bad ? `\n${bad} FAILED` : '\nALL PASSED'); process.exit(bad ? 1 : 0);
