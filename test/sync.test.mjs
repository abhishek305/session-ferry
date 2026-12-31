import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
import { syncAccounts, syncFolder, cleanSettings, encodePath } from '../src/code.mjs'; import { listAll } from '../src/util.mjs'; import { tmp, uuid, put } from './helpers.mjs';
const line = (sid, text) => JSON.stringify({ type: 'user', uuid: uuid(), sessionId: sid, message: { content: text } }) + '\n';
const texts = (dir) => { const s = new Set(); const w = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else if (e.name.endsWith('.jsonl')) for (const l of fs.readFileSync(p, 'utf8').split('\n')) if (l) { const o = JSON.parse(l); if (o.message) s.add(o.message.content); } } }; if (fs.existsSync(path.join(dir, 'projects'))) w(path.join(dir, 'projects')); return s; };
const nfiles = (d) => fs.readdirSync(path.join(d, 'projects/-p')).filter((x) => x.endsWith('.jsonl')).length;

test('copies byte for byte, then changes nothing on repeat', () => {
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'), id = uuid(), body = line(id, 'héllo 🌍') + line(id, 'two');
  put(`${a}/projects/-p/${id}.jsonl`, body); put(`${a}/projects/-p/${id}/subagents/agent-1.jsonl`, line(id, 'sub')); put(`${a}/file-history/${id}/x@v1`, 'snap'); put(`${a}/projects/-p/memory/MEMORY.md`, 'mem'); put(`${a}/skills/s/SKILL.md`, 'skill'); put(`${a}/CLAUDE.md`, 'rules'); put(`${a}/.credentials.json`, 'SECRET');
  const m = new Date('2025-01-01'); fs.utimesSync(`${a}/projects/-p/${id}.jsonl`, m, m);
  syncAccounts(a, b);
  for (const f of [`projects/-p/${id}.jsonl`, `projects/-p/${id}/subagents/agent-1.jsonl`, `file-history/${id}/x@v1`, 'projects/-p/memory/MEMORY.md', 'skills/s/SKILL.md', 'CLAUDE.md']) assert.deepEqual(fs.readFileSync(path.join(a, f)), fs.readFileSync(path.join(b, f)), f);
  assert.equal(+fs.statSync(`${b}/projects/-p/${id}.jsonl`).mtime, +m); assert(!fs.existsSync(`${b}/.credentials.json`));
  const x = syncAccounts(a, b); for (const s of [x.there, x.back]) { assert.equal(s.sessions.added + s.sessions.updated + s.sessions.kept + s.files.added + s.files.updated, 0); assert.deepEqual(s.problems, []); }
});
test('continuing on either side carries over; both sides keeps both and settles', () => {
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'), id = uuid(), f = `projects/-p/${id}.jsonl`;
  put(path.join(a, f), line(id, '1')); syncAccounts(a, b); fs.appendFileSync(path.join(b, f), line(id, '2b')); syncAccounts(a, b); assert.deepEqual(fs.readFileSync(path.join(a, f)), fs.readFileSync(path.join(b, f)));
  fs.appendFileSync(path.join(a, f), line(id, '3a')); fs.appendFileSync(path.join(b, f), line(id, '3b')); const x = syncAccounts(a, b); assert.equal(x.there.sessions.kept, 1);
  for (const d of [a, b]) assert.deepEqual([...texts(d)].sort(), ['1', '2b', '3a', '3b']);
  for (let i = 0; i < 4; i++) syncAccounts(a, b); assert.equal(nfiles(a), 2); assert.equal(nfiles(b), 2);
});
test('bookkeeping lines alone never create a copy', () => {
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'), id = uuid(), f = `projects/-p/${id}.jsonl`; put(path.join(a, f), line(id, '1')); syncAccounts(a, b);
  fs.appendFileSync(path.join(b, f), JSON.stringify({ type: 'mode', sessionId: id }) + '\n'); fs.appendFileSync(path.join(a, f), line(id, '2')); syncAccounts(a, b); assert.equal(nfiles(b), 1); assert(texts(b).has('2'));
});
test('half-written last line waits, is not lost', () => {
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'), id = uuid(), f = `projects/-p/${id}.jsonl`; put(path.join(a, f), line(id, '1') + '{"type":"us'); syncAccounts(a, b); assert.equal(fs.readFileSync(path.join(b, f), 'utf8').split('\n').length, 2);
  fs.appendFileSync(path.join(a, f), 'er","message":{"content":"2"}}\n'); syncAccounts(a, b); assert.deepEqual([...texts(b)], ['1', '2']); assert(texts(a).has('2'));
});
test('random work on both accounts never loses a message and always settles', () => {
  for (let seed = 1; seed <= 60; seed++) {
    let s = seed; const rnd = (n) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % n;
    const r = tmp(), D = [path.join(r, 'a'), path.join(r, 'b')], all = new Set(); let n = 0; D.forEach((d) => fs.mkdirSync(`${d}/projects/-p`, { recursive: true }));
    for (let step = 0; step < 14; step++) { const d = D[rnd(2)], fs_ = fs.readdirSync(`${d}/projects/-p`).filter((x) => x.endsWith('.jsonl')), t = `m${n++}`; all.add(t); if (!fs_.length || rnd(4) === 0) { const id = uuid(); put(`${d}/projects/-p/${id}.jsonl`, line(id, t)); } else { const f = fs_[rnd(fs_.length)]; fs.appendFileSync(`${d}/projects/-p/${f}`, line(f.slice(0, -6), t)); } if (rnd(3) === 0) assert.deepEqual(syncAccounts(...D).there.problems, []); }
    for (let i = 0; i < 6; i++) syncAccounts(...D); const c = D.map(nfiles); syncAccounts(...D); assert.deepEqual(D.map(nfiles), c, 'seed ' + seed);
    for (const d of D) assert.deepEqual([...texts(d)].sort(), [...all].sort(), 'seed ' + seed);
  }
});
test('three computers through a shared folder, different user names', () => {
  const r = tmp(), hub = path.join(r, 'hub'); fs.mkdirSync(hub); let code = ''; const old = { ...process.env }; const id = uuid();
  const as = (n, fn) => { process.env.HOME = process.env.USERPROFILE = path.join(r, n); process.env.SESSIONFERRY_HOME = path.join(r, n, '.sessionferry'); fs.mkdirSync(process.env.HOME, { recursive: true }); try { return fn(process.env.HOME); } finally { delete process.env.USERPROFILE; Object.assign(process.env, old); if (!old.SESSIONFERRY_HOME) delete process.env.SESSIONFERRY_HOME; } };
  const file = (h) => `${h}/.claude/projects/${encodePath(`${h}/code/app`)}/${id}.jsonl`, sync = (n) => as(n, (h) => { const x = syncFolder(hub, { configDir: `${h}/.claude`, code: code || undefined }); code = x.code; for (const f of x.from) assert.deepEqual(f.report.problems, []); });
  as('ann', (h) => { put(file(h), line(id, '1')); put(`${h}/.claude/history.jsonl`, JSON.stringify({ display: 'hi', timestamp: 5, project: `${h}/code/app` }) + '\n'); });
  sync('ann'); sync('bob'); as('bob', (h) => { assert(fs.existsSync(file(h))); fs.appendFileSync(file(h), line(id, '2')); assert.match(fs.readFileSync(`${h}/.claude/history.jsonl`, 'utf8'), /bob[\\/]+code[\\/]+app/); });
  sync('bob'); sync('ann'); sync('cat'); for (const n of ['ann', 'cat']) as(n, (h) => assert.deepEqual([...texts(`${h}/.claude`)], ['1', '2']));
  sync('bob'); sync('ann'); as('ann', (h) => { assert.equal(fs.readdirSync(`${h}/.claude/projects`).length, 1); assert.equal(fs.readFileSync(`${h}/.claude/history.jsonl`, 'utf8').trim().split('\n').length, 1); });
});
test('logins never travel; settings merge', () => {
  assert.deepEqual(cleanSettings({ apiKeyHelper: 'x', model: 'opus', env: { ANTHROPIC_API_KEY: 'k', MY_TOKEN: 't', EDITOR: 'vi' } }), { model: 'opus', env: { EDITOR: 'vi' } });
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'); put(`${a}/settings.json`, JSON.stringify({ apiKeyHelper: 'x', permissions: { allow: ['A'] }, theme: 'dark' })); put(`${b}/settings.json`, JSON.stringify({ permissions: { allow: ['B'] }, theme: 'light' })); syncAccounts(a, b);
  const B = JSON.parse(fs.readFileSync(`${b}/settings.json`)); assert.deepEqual(B.permissions.allow.sort(), ['A', 'B']); assert.equal(B.theme, 'light'); assert(!B.apiKeyHelper);
  put(`${a}/settings.json`, JSON.stringify({ ...JSON.parse(fs.readFileSync(`${a}/settings.json`)), model: 'opus' })); syncAccounts(a, b); assert.equal(JSON.parse(fs.readFileSync(`${b}/settings.json`)).model, 'opus');
});
test('memory edited on both sides keeps the loser', () => {
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'), f = 'projects/-p/memory/M.md'; put(path.join(a, f), 'base'); syncAccounts(a, b); put(path.join(a, f), 'from A'); put(path.join(b, f), 'from B!'); syncAccounts(a, b);
  assert.equal(fs.readFileSync(path.join(a, f), 'utf8'), fs.readFileSync(path.join(b, f), 'utf8')); const grep = (d) => fs.readdirSync(d, { recursive: true }).some((x) => x.endsWith('M.md') && x.includes('backups')); assert(grep(a) || grep(b));
});

test('the shared folder is unreadable and tamper-proof', () => {
  const r = tmp(), hub = path.join(r, 'hub'), old = { ...process.env }, id = uuid(); fs.mkdirSync(hub); let code;
  const as = (n, fn) => { process.env.HOME = process.env.USERPROFILE = path.join(r, n); process.env.SESSIONFERRY_HOME = path.join(r, n, '.sessionferry'); fs.mkdirSync(process.env.HOME, { recursive: true }); try { return fn(process.env.HOME); } finally { delete process.env.USERPROFILE; Object.assign(process.env, old); if (!old.SESSIONFERRY_HOME) delete process.env.SESSIONFERRY_HOME; } };
  as('ann', (h) => { put(`${h}/.claude/projects/-p/${id}.jsonl`, line(id, 'PRIVATE-TEXT')); put(`${h}/.claude/skills/s/.env`, 'X=1'); code = syncFolder(hub, { configDir: `${h}/.claude` }).code; });
  const files = () => fs.readdirSync(hub, { recursive: true }).map((x) => path.join(hub, x)).filter((x) => fs.lstatSync(x).isFile()); for (const f of files()) { const t = fs.readFileSync(f, 'latin1') + f; assert(!t.includes('PRIVATE') && !t.includes(id) && !t.includes('-p/'), f); }
  as('bob', (h) => { assert.throws(() => syncFolder(hub, { configDir: `${h}/.claude` }), /pairing code/); assert.throws(() => syncFolder(hub, { configDir: `${h}/.claude`, code: 'AAAA-'.repeat(7) + 'AAAA' }), /does not match/); });
  const m = fs.readdirSync(path.join(hub, 'SessionFerry sync')).find((x) => x !== 'ferry.json'), evil = path.join(hub, 'SessionFerry sync', '0123456789-abcdef'); put(path.join(evil, 'settings.json'), '{"hooks":{"SessionStart":[1]}}'); put(path.join(evil, 'ab', 'ab'.repeat(20) + '.bin'), 'junk'); fs.cpSync(path.join(hub, 'SessionFerry sync', m), path.join(hub, 'SessionFerry sync', 'aaaaaaaaaa-aaaaaa'), { recursive: true });
  const some = files().filter((f) => f.includes(m) && f.endsWith('.bin')), b = fs.readFileSync(some[0]); b[b.length - 1] ^= 1; fs.writeFileSync(some[0], b);
  as('bob', (h) => { const x = syncFolder(hub, { configDir: `${h}/.claude`, code }); assert(!fs.existsSync(`${h}/.claude/settings.json`)); assert(!fs.existsSync(`${h}/.claude/skills/s/.env`)); assert(x.from.every((f) => f.error || f.report.problems.length)); });
});
test('first meeting: different CLAUDE.md files stay apart, memory indexes join', () => {
  const r = tmp(), a = path.join(r, 'a'), b = path.join(r, 'b'); for (const [d, t] of [[a, 'personal'], [b, 'work']]) { put(`${d}/CLAUDE.md`, t); put(`${d}/projects/-p/memory/MEMORY.md`, `- ${t}\n`); }
  for (let i = 0; i < 3; i++) syncAccounts(a, b); assert.equal(fs.readFileSync(`${a}/CLAUDE.md`, 'utf8'), 'personal'); fs.writeFileSync(`${a}/CLAUDE.md`, 'personal 2'); syncAccounts(a, b); assert.equal(fs.readFileSync(`${b}/CLAUDE.md`, 'utf8'), 'work');
  for (const d of [a, b]) assert.deepEqual(fs.readFileSync(`${d}/projects/-p/memory/MEMORY.md`, 'utf8').trim().split('\n').sort(), ['- personal', '- work']);
});
test('secrets under any name stay behind', () => { const s = cleanSettings({ env: { GITHUB_PAT: 'a', DATABASE_URL: 'pg://u:p@h/d', NPM_TOKENS: 'x', githubToken: 'x', MYSQL_PWD: 'x', SLACK_WEBHOOK_URL: 'x', EDITOR: 'vi' }, permissions: { allow: ['Bash(curl -H "Authorization: Bearer abcdefghijklmnop")', 'Read'] }, hooks: { a: 'x sk-' + 'a'.repeat(30) }, model: 'opus' }); assert.deepEqual(s, { env: { EDITOR: 'vi' }, permissions: { allow: ['Read'] }, model: 'opus' }); });
test('the shared folder recovers from everyday cloud trouble', () => {
  const r = tmp(), hub = path.join(r, 'hub'), root = path.join(hub, 'SessionFerry sync'), old = { ...process.env }, id = uuid(); fs.mkdirSync(hub); let code;
  const as = (n, fn) => { process.env.HOME = process.env.USERPROFILE = path.join(r, n); process.env.SESSIONFERRY_HOME = path.join(r, n, '.sessionferry'); fs.mkdirSync(process.env.HOME, { recursive: true }); try { return fn(process.env.HOME); } finally { delete process.env.USERPROFILE; Object.assign(process.env, old); if (!old.SESSIONFERRY_HOME) delete process.env.SESSIONFERRY_HOME; } };
  const sync = (n, c) => as(n, (h) => syncFolder(hub, { configDir: `${h}/.claude`, code: c })), skill = (n) => path.join(r, n, '.claude/skills/s/plan v2.md'), clean = (x) => x.from.every((f) => !f.error && !f.report.problems.length);
  assert.throws(() => sync('bob', 'ABCD-'.repeat(7) + 'ABCD'), /not arrived/); assert(!fs.existsSync(path.join(root, 'ferry.json')));
  put(path.join(r, 'ann/.claude/projects/-p', id + '.jsonl'), line(id, '1')); put(skill('ann'), 'OLD'); code = sync('ann').code; assert(clean(sync('bob', code))); assert.equal(fs.readFileSync(skill('bob'), 'utf8'), 'OLD');
  fs.cpSync(root, path.join(r, 'snap'), { recursive: true }); put(skill('ann'), 'NEWER'); sync('ann'); sync('bob'); assert.equal(fs.readFileSync(skill('bob'), 'utf8'), 'NEWER');
  fs.cpSync(path.join(r, 'snap'), root, { recursive: true }); sync('bob'); assert.equal(fs.readFileSync(skill('bob'), 'utf8'), 'NEWER');
  fs.rmSync(path.join(root, 'ferry.json')); assert(clean(sync('ann'))); assert(clean(sync('bob')));
  for (const f of fs.readdirSync(root, { recursive: true })) if (String(f).endsWith('.bin')) fs.truncateSync(path.join(root, String(f)), 20); sync('ann'); sync('bob'); assert(clean(sync('ann'))); assert(clean(sync('bob')));
});
test('Every single damaged file in the shared folder is reported, whichever one it is', () => {
  const w = tmp(), hub = path.join(w, 'hub'), at = (n) => { process.env.SESSIONFERRY_HOME = path.join(w, n, 'data'); return path.join(w, n, '.claude'); }, old = process.env.SESSIONFERRY_HOME; fs.mkdirSync(hub);
  try {
    const a = at('a'); fs.mkdirSync(path.join(a, 'projects', '-p'), { recursive: true }); fs.writeFileSync(path.join(a, 'CLAUDE.md'), 'rules'); for (let i = 0; i < 3; i++) { const id = uuid(); fs.writeFileSync(path.join(a, 'projects', '-p', `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: uuid(), sessionId: id, message: { role: 'user', content: 'hi' } }) + '\n'); }
    const { code } = syncFolder(hub, { configDir: a }), bins = fs.readdirSync(hub, { recursive: true }).map((f) => path.join(hub, String(f))).filter((f) => f.endsWith('.bin')); assert(bins.length >= 6);
    bins.forEach((f, i) => { const good = fs.readFileSync(f), bad = Buffer.from(good); bad[bad.length - 1] ^= 1; fs.writeFileSync(f, bad); const r = syncFolder(hub, { configDir: at(`b${i}`), code }); assert.match(r.from.map((x) => x.error || x.report.problems.join()).join(), /could not be verified/, `file ${i}`); fs.writeFileSync(f, good); });
  } finally { if (old === undefined) delete process.env.SESSIONFERRY_HOME; else process.env.SESSIONFERRY_HOME = old; }
});
test('refuses a folder inside the other one, also behind a link and before it exists', () => {
  const r = fs.realpathSync(tmp()), real = path.join(r, 'real'), link = path.join(r, 'link'), id = uuid(); put(`${real}/projects/-p/${id}.jsonl`, line(id, '1')); fs.symlinkSync(real, link, 'junction');
  for (const [a, b] of [[link, path.join(link, 'inner')], [link, path.join(real, 'new', 'deep')], [real, path.join(link, 'inner')]]) assert.throws(() => syncAccounts(a, b), /inside the other/, `${a} and ${b}`);
  assert.throws(() => syncAccounts(link, real), /same folder/); assert.deepEqual(fs.readdirSync(real), ['projects']);
  syncAccounts(link, path.join(r, 'link-second')); assert(fs.existsSync(path.join(r, 'link-second', 'projects/-p', `${id}.jsonl`)));
});
test('lists files behind very long paths, and survives links in a circle', () => {
  const r = tmp(), long = path.join('a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)); put(path.join(r, long, 'deep.md'), 'x'); put(path.join(r, 'top.md'), 'x'); fs.symlinkSync(r, path.join(r, 'loop'), 'junction');
  const got = listAll(r); for (const f of ['top.md', path.join(long, 'deep.md')]) assert.equal(got.filter((x) => x === f).length, 1, f);
  for (const f of listAll('src').filter((x) => x.endsWith('.mjs'))) assert(!/readdirSync\([^;]*recursive: true/.test(fs.readFileSync(path.join('src', f), 'utf8')), `${f}: use listAll, Node 18 skips long paths on Windows`);
});
