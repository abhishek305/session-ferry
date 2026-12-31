// "selftest" and "demo". Both run in a throwaway home folder with invented data and never touch real sessions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import * as C from './code.mjs';
import * as V from './vault.mjs';
import * as codex from './targets/codex.mjs';
import * as opencode from './targets/opencode.mjs';
import { startJob } from './engine.mjs';
import { readClaudeCode } from './session.mjs';
import { VERSION, plural, sha256, toolEnv } from './util.mjs';
import { openDashboard } from './server.mjs';
import { rich } from '../test/rich.mjs';
import { odd } from '../test/odd.mjs';
import { chat, makeZip, msg } from '../test/helpers.mjs';

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sessionferry-'))), PATH = toolEnv(process.execPath).PATH;
  process.env.SESSIONFERRY_REAL_HOME = os.homedir(); process.env.PATH = PATH;
  // Anything that could point a tool at real data goes, including settings that do not exist yet.
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|OPENCODE|XDG|SESSIONFERRY)_/i.test(k) && !['SESSIONFERRY_STRICT_PATH', 'SESSIONFERRY_REAL_HOME'].includes(k)) delete process.env[k];
  live(root, 'home'); return root;
}
function live(root, who) { const h = path.join(root, who); fs.mkdirSync(path.join(h, 'Downloads'), { recursive: true }); process.env.HOME = h; process.env.USERPROFILE = h; if (os.homedir() !== h) throw new Error('This computer does not allow a separate test folder, so the test was not run. Nothing was changed.'); return h; }
const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
const line = (id, t, par = null) => JSON.stringify({ type: 'user', uuid: crypto.randomUUID(), parentUuid: par, sessionId: id, timestamp: new Date().toISOString(), message: { role: 'user', content: t } }) + '\n';
const files = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).map((x) => path.join(d, String(x))).filter((x) => fs.statSync(x).isFile()) : []);
const seed = (h, name, titles) => { const w = path.join(h, 'code', name), d = path.join(h, '.claude', 'projects', C.encodePath(w)); fs.mkdirSync(w, { recursive: true }); return { w, d, ids: titles.map((t, i) => { const id = crypto.randomUUID(); put(path.join(d, `${id}.jsonl`), rich(id, w, { compact: i % 2 === 1, branch: i === 2 }).replace('Rich session', t)); return id; }) }; };
const aZip = (extra = []) => makeZip({ 'conversations.json': [chat(crypto.randomUUID(), 'Trip to Goa', [msg('human', 'Plan 4 days in Goa, budget ₹40,000 🌴'), msg('assistant', 'Day 1: Panjim and Fontainhas.')]), chat(crypto.randomUUID(), 'Launch plan', [msg('human', 'Draft the launch plan', { files: [{ file_name: 'brief.pdf' }] }), msg('assistant', 'Here is the plan.')]), ...extra], 'projects.json': [{ uuid: crypto.randomUUID(), name: 'Home renovation', prompt_template: 'Be brief.', docs: [{ filename: 'rooms.md', content: 'Kitchen first' }] }], 'users.json': [{ uuid: 'acc-1', full_name: 'Sample', email_address: 'sample@example.com' }] });
const old = (f) => { const t = new Date(Date.now() - 60000); fs.utimesSync(f, t, t); };
const job = async (from, to, x = {}) => { const j = startJob({ from, to, path: '', code: '', ...x }), S = await j.done; return S; };
const must = (c, m) => { if (!c) throw new Error(m); };

export async function selftest() {
  const root = sandbox(), h = os.homedir(), started = Date.now(); let bad = 0, skipped = 0, n = 0;
  console.log(`SessionFerry ${VERSION} self-test\n${process.platform} ${os.release()} ${process.arch}, Node ${process.versions.node}\nUses invented data in a temporary folder. Your own sessions are not read or changed.\n`);
  const t = async (name, fn) => { const at = Date.now(); let r; try { r = await fn(); } catch (e) { bad++; console.log(`FAIL  ${name}\n      ${String(e.message).split('\n')[0]}`); return; } if (r === 'skip') { skipped++; return; } n++; console.log(`PASS  ${name}${r ? ` (${r})` : ''}${Date.now() - at > 3000 ? `, ${((Date.now() - at) / 1000).toFixed(0)}s` : ''}`); };
  const a = path.join(h, '.claude'), b = path.join(h, '.claude-second'), s = seed(h, 'my app (v2) नमस्ते', ['Fix checkout tax', 'Add search', 'Slow startup']), at = (dir, id) => path.join(dir, 'projects', path.basename(s.d), `${id}.jsonl`), text = (dir) => files(path.join(dir, 'projects')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const odds = crypto.randomUUID(); put(at(a, odds), odd(odds, s.w)); put(path.join(a, 'CLAUDE.md'), 'My rules'); put(path.join(s.d, 'memory', 'MEMORY.md'), '- likes tests\n'); put(path.join(a, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo\n---\nHi'); put(path.join(a, 'skills', 'demo', '.env'), 'KEY=SECRET-IN-ENV'); put(path.join(a, '.credentials.json'), '{"token":"SECRET-LOGIN"}'); put(path.join(a, 'settings.json'), JSON.stringify({ model: 'opus', env: { ANTHROPIC_API_KEY: 'SECRET-KEY', EDITOR: 'vi' } }));
  console.log('Claude Code, two accounts');
  await t('Copies every session exactly', async () => { const S = await job(`code:${a}`, 'acct-new', { path: b }); must(S.state === 'done', `${S.title}. ${S.items.filter((i) => i.state === 'failed').map((i) => i.detail).join('; ')}`); for (const f of files(path.join(a, 'projects'))) must(fs.readFileSync(f).equals(fs.readFileSync(f.replace(a, b))), `${path.basename(f)} differs`); return plural(4, 'session'); });
  await t('Leaves logins and secret files behind', () => { const all = files(b).map((f) => fs.readFileSync(f, 'utf8')).join('\n'); must(!/SECRET-(LOGIN|KEY|IN-ENV)/.test(all), 'a secret was copied'); must(all.includes('"EDITOR"'), 'settings were not copied'); });
  await t('Brings back work done in the other account', async () => { fs.appendFileSync(at(b, s.ids[0]), line(s.ids[0], 'FROM-SECOND')); await job(`code:${a}`, `acct:${b}`); must(fs.readFileSync(at(a, s.ids[0]), 'utf8').includes('FROM-SECOND'), 'the new message did not arrive'); });
  await t('Keeps both when both accounts continue one session', async () => { fs.appendFileSync(at(a, s.ids[1]), line(s.ids[1], 'ONLY-A')); fs.appendFileSync(at(b, s.ids[1]), line(s.ids[1], 'ONLY-B')); for (let i = 0; i < 3; i++) await job(`code:${a}`, `acct:${b}`); for (const d of [a, b]) must(text(d).includes('ONLY-A') && text(d).includes('ONLY-B'), 'one side was lost'); must(files(path.join(a, 'projects')).filter((f) => f.endsWith('.jsonl')).length === 5, 'extra copies appeared'); });
  await t('A second sync changes nothing', async () => { const S = await job(`code:${a}`, `acct:${b}`); must(/up to date/.test(S.title), S.title); });
  await t('Survives being stopped halfway', async () => {
    const big = seed(h, 'big', Array.from({ length: 80 }, (_, i) => `Session ${i}`)), third = path.join(h, '.claude-third'); let hits = 0;
    // Kill the copy only once it is visibly part-way: after the 1st, 20th, 40th and 60th new file.
    for (const at of [1, 20, 40, 60]) { const c = spawn(process.execPath, [globalThis.__ferryEntry, 'sync', '--from', a, '--account', third], { stdio: 'ignore' }), out = path.join(third, 'projects', path.basename(big.d)); let over = false; c.on('exit', () => { over = true; }); for (let i = 0; i < 6000 && !over; i++) { let k = 0; try { k = fs.readdirSync(out).length; } catch { /* not yet */ } if (k >= at) { c.kill('SIGKILL'); if (k < 80) hits++; break; } await new Promise((r) => setTimeout(r, 2)); } while (!over) await new Promise((r) => setTimeout(r, 5)); }
    must(hits, 'the copy could not be interrupted, so this was not tested');
    C.syncAccounts(a, path.join(h, '.claude-third')); for (const f of files(big.d)) must(fs.readFileSync(f).equals(fs.readFileSync(f.replace(a, path.join(h, '.claude-third')))), 'a session was damaged'); return `stopped ${plural(hits, 'time')}`;
  });
  await t('Handles a very large session', async () => { const id = crypto.randomUUID(), one = JSON.stringify({ type: 'user', uuid: 'U', sessionId: id, message: { role: 'user', content: 'x'.repeat(100000) } }); put(at(a, id), Array.from({ length: 600 }, (_, i) => one.replace('"U"', `"u${i}"`)).join('\n') + '\n'); C.syncAccounts(a, b); must(sha256(fs.readFileSync(at(a, id))) === sha256(fs.readFileSync(at(b, id))), 'the copy differs'); for (const d of [a, b]) fs.rmSync(at(d, id)); return '60 MB'; });
  await t('Says clearly when it cannot write', async () => { put(path.join(h, 'blocked'), 'a file, not a folder'); const S = await job(`code:${a}`, 'acct-new', { path: path.join(h, 'blocked', 'x') }); must(S.state === 'failed' && S.say && !S.items.some((i) => ['waiting', 'working', 'retrying', 'done'].includes(i.state)), `it reported "${S.title}"`); });

  console.log('\nTwo computers, shared folder'); const cloud = path.join(root, 'My Cloud Drive'); fs.mkdirSync(cloud); let code;
  await t('Shows a pairing code and encrypts everything', async () => { const S = await job(`code:${a}`, 'folder', { path: cloud }); must(S.state === 'done', S.say); code = S.next[0].code; must(/^(\w{4}-){7}\w{4}$/.test(code), 'no pairing code'); for (const f of files(cloud)) must(!/Q-FIRST|my-app|MEMORY/.test(fs.readFileSync(f, 'latin1') + f.slice(cloud.length)), 'readable text in the shared folder'); });
  live(root, 'other computer'); const a2 = path.join(os.homedir(), '.claude');
  await t('Refuses a missing or wrong code', async () => { fs.mkdirSync(a2, { recursive: true }); for (const c of ['', 'AAAA-'.repeat(7) + 'AAAA']) { const S = await job(`code:${a2}`, 'folder', { path: cloud, code: c }); must(S.title === 'Pairing code needed', S.title); } });
  await t('Second computer gets everything, in its own folder names', async () => { const S = await job(`code:${a2}`, 'folder', { path: cloud, code: code.toLowerCase() }); must(S.state === 'done', S.say); must(fs.existsSync(path.join(a2, 'projects', C.encodePath(path.join(os.homedir(), 'code', 'my app (v2) नमस्ते')), `${s.ids[0]}.jsonl`)), 'the session is missing'); });
  await t('Ignores files planted or changed by someone else', async () => { const fsn = files(cloud).filter((f) => f.endsWith('.bin')); const x = fs.readFileSync(fsn[0]); x[x.length - 1] ^= 1; fs.writeFileSync(fsn[0], x); live(root, 'third computer'); const a3 = path.join(os.homedir(), '.claude'); fs.mkdirSync(a3, { recursive: true }); const S = await job(`code:${a3}`, 'folder', { path: cloud, code }); must(S.items.some((i) => i.state === 'failed' && /verified/.test(i.detail)), 'the changed file was not reported'); });
  live(root, 'home');

  console.log('\nClaude app history');
  await t('Imports an export and matches every message', async () => { const z = path.join(h, 'Downloads', 'data-sample.zip'); put(z, aZip()); old(z); const S = await job('app', 'claude-app'); must(S.items.find((i) => i.id === 'verify')?.state === 'done', S.say); must(V.search('goa budget').results[0]?.title === 'Trip to Goa', 'search did not find the chat'); must(S.items.some((i) => i.id === 'gaps'), 'the missing attachment was not reported'); });
  await t('Reads an export that Safari already unzipped', async () => { const d = path.join(h, 'Downloads', 'data-unzipped'); put(path.join(d, 'conversations.json'), JSON.stringify([chat(crypto.randomUUID(), 'From Safari', [msg('human', 'hello')])])); put(path.join(d, 'users.json'), JSON.stringify([{ uuid: 'acc-1' }])); for (const f of files(d)) old(f); old(d); const r = await V.autoImport('~/Downloads'); must(r.imported.length === 1 && V.search('safari').total === 1, 'it was not found'); });
  await t('Refuses a damaged download and keeps what you had', async () => { const f = path.join(h, 'broken.zip'); put(f, aZip().subarray(0, 300)); let e; try { await V.importExport(f); } catch (x) { e = x; } must(e, 'it was accepted'); must((await V.verify()).ok, 'saved chats changed'); });

  console.log('\nOther tools');
  await t('Makes complete ChatGPT files', async () => { const S = await job(`code:${a}`, 'chatgpt'); must(S.state === 'done', S.items.filter((i) => i.state === 'failed').map((i) => i.detail)[0]); });
  await t('Converts to Codex with nothing missing', () => { let k = 0; for (const id of [...s.ids, odds]) for (const x of readClaudeCode(at(a, id))) { const tid = codex.newId(x); codex.write(x, tid); const lost = codex.verify(x, tid); must(!lost.length, lost[0]); k++; } fs.rmSync(codex.home(), { recursive: true, force: true }); return plural(k, 'conversation'); });
  for (const [T, to] of [[codex, 'codex'], [opencode, 'opencode']]) await t(`Works with your installed ${T.label}`, async () => { const d = T.detect(); if (!d.bin) { console.log(`SKIP  Works with your installed ${T.label} (not installed)`); return 'skip'; } for (const x of ['big']) fs.rmSync(path.join(a, 'projects', C.encodePath(path.join(h, 'code', x))), { recursive: true, force: true }); const S = await job(`code:${a}`, to), f = S.items.filter((i) => i.state === 'failed'); must(S.state === 'done', f[0]?.detail || S.say); return `${S.items.filter((i) => i.state === 'done').length - 1} sessions${d.version ? `, version ${d.version}` : ''}`; });

  console.log('\nSync screen');
  await t('Opens only for you', async () => { const d = await openDashboard({ browser: false }), [url, ticket] = d.link().split('#'), f = (p, { method = 'GET', headers = {} } = {}) => new Promise((ok, no) => { const q = http.request(url + p, { method, headers, agent: false }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => ok({ status: r.statusCode, json: () => JSON.parse(t) })); }); q.on('error', no); q.end(); }); must((await f('')).status === 200, 'the page did not load'); must((await f('api/state')).status === 401, 'it answered without a ticket'); const { token } = (await f('api/hello', { method: 'POST', headers: { 'x-sessionferry-ticket': ticket } })).json(); must(token && (await f('api/state', { headers: { 'x-sessionferry-token': token } })).status === 200, 'it did not open with a ticket'); must((await f('api/hello', { method: 'POST', headers: { 'x-sessionferry-ticket': ticket } })).status === 401, 'a ticket worked twice'); d.close(); });
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch { console.log(`\nYou can delete ${root}`); }
  console.log(`\n${bad ? `${plural(bad, 'check')} FAILED, ${n} passed` : `All ${plural(n, 'check')} passed`}${skipped ? `, ${skipped} skipped` : ''} in ${((Date.now() - started) / 1000).toFixed(0)} seconds.${bad ? ' Copy everything above into your report.' : ''}`);
  return bad ? 1 : 0;
}

export async function demo({ browser }) {
  const root = sandbox(), h = os.homedir(); process.env.SESSIONFERRY_DEMO = '1';
  seed(h, 'shop', ['Fix checkout tax rounding', 'Add search to orders page', 'Investigate slow startup', 'Refactor login flow', 'Write release notes']); seed(h, 'blog', ['Dark mode polish', 'Move to static hosting']);
  put(path.join(h, '.claude', 'CLAUDE.md'), 'Sample rules'); const z = path.join(h, 'Downloads', 'data-sample.zip'); put(z, aZip()); old(z);
  const bye = () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* the system clears it */ } process.exit(0); }; process.on('SIGINT', bye); process.on('SIGTERM', bye);
  const d = await openDashboard({ browser }); return d;
}
