import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
import { tmp, uuid, makeZip, chat, msg } from './helpers.mjs'; import { splitJson } from '../src/zip.mjs';
const fresh = async () => { process.env.SESSIONFERRY_HOME = tmp(); return import('../src/vault.mjs'); };
const zip = (o, name = 'data.zip', opt) => { const f = path.join(tmp(), name); fs.writeFileSync(f, makeZip(o, opt)); return f; };
const users = [{ uuid: 'acc-1', full_name: 'Ann', email_address: 'ann@x.test' }];
test('JSON splitter returns exact bytes at every chunk size', async () => {
  const els = ['{"a":"}],{\\"\\\\"}', '{"é🌍":[1,[2,{"x":"["}]]}', '42', '"s,t]r"', '[1,2]', 'null'], src = Buffer.from(' [ ' + els.join(' ,\n') + ' ]\n');
  for (let n = 1; n < 12; n++) { const c = []; for (let i = 0; i < src.length; i += n) c.push(src.subarray(i, i + n)); const out = []; for await (const e of splitJson(c)) out.push(e.toString().trim()); assert.deepEqual(out, els); }
  await assert.rejects(async () => { for await (const _ of splitJson([Buffer.from('[{"a":1}')])); });
});
test('import is byte-exact, verifiable, searchable, renders everything', async () => {
  const V = await fresh(), id = uuid(), pid = uuid(), c = chat(id, 'Launch plan', [msg('human', 'budget is ₹42 lakh 🚀', { attachments: [{ file_name: 'n.txt', extracted_content: 'ATTACHED' }], files: [{ file_name: 'pic.png' }, { file_name: 'n.txt' }] }), msg('assistant', '', { content: [{ type: 'thinking', thinking: 'THINK' }, { type: 'tool_use', name: 'web', input: { q: 'TOOLIN' } }, { type: 'tool_result', name: 'web', content: [{ type: 'text', text: 'TOOLOUT' }] }, { type: 'text', text: 'ANSWER' }, { type: 'new_kind', z: 'FUTURE' }] })]);
  const f = zip({ 'conversations.json': [c], 'projects.json': [{ uuid: pid, name: 'Rocket', prompt_template: 'Be brief', docs: [{ filename: 'a/b.md', content: 'DOC' }, { filename: 'x.pdf' }] }], 'memories.json': [{ conversations_memory: 'likes tea', project_memories: { [pid]: 'PM' }, account_uuid: 'acc-1' }], 'users.json': users, 'weird.json': '{"k":1}' });
  const r = await V.importExport(f); assert.equal(r.messages, 2); assert.deepEqual(r.other, ['weird.json']);
  assert.equal(fs.readFileSync(path.join(V.vaultDir(), 'chats', id + '.json'), 'utf8'), JSON.stringify(c));
  const t = V.renderChat(V.loadChat(id)); for (const x of ['₹42 lakh 🚀', 'ATTACHED', 'THINK', 'TOOLIN', 'TOOLOUT', 'ANSWER', 'FUTURE', 'pic.png - contents are NOT']) assert(t.includes(x), x);
  assert(!t.includes('n.txt - contents')); assert.equal(V.gaps().length, 2); assert.equal(V.search('budget lakh').results[0].id, id); assert.equal(V.search('tea').results[0].kind, 'memory');
  const v = await V.verify(); assert(v.ok); assert.equal(v.sources[0].checked, 2);
  const k = V.makeKit(path.join(tmp(), 'kit')); assert(fs.existsSync(path.join(k.root, 'Projects/Rocket/Upload these files/a b.md'))); assert.match(fs.readFileSync(path.join(k.root, 'Start here.html'), 'utf8'), /x\.pdf/); V.makeKit(k.root);
  fs.appendFileSync(path.join(V.vaultDir(), 'chats', id + '.json'), ' '); assert(!(await V.verify()).ok);
});
test('re-imports never lose messages, in any order', async () => {
  const V = await fresh(), id = uuid(), m = [msg('human', 'one'), msg('assistant', 'two'), msg('human', 'three-only-old')];
  const old = zip({ 'conversations.json': [chat(id, 'C', m)], 'users.json': users }), nw = zip({ 'conversations.json': [chat(id, 'C', [m[0], m[1], msg('human', 'four')], { updated_at: '2026-02-01T00:00:00Z' })], 'users.json': users }, 'new.zip');
  await V.importExport(nw); const r = await V.importExport(old); assert.equal(r.chats.olderKept, 1); assert(V.renderChat(V.loadChat(id)).includes('four')); assert(V.renderChat(V.loadChat(id + '@1')).includes('three-only-old')); assert.equal(V.search('three-only-old').total, 1); assert((await V.verify()).ok); await V.importExport(nw); await V.importExport(old); assert.equal(V.loadIndex().chats[id].versions.length, 1);
});
test('damaged, foreign and wrong files change nothing', async () => {
  const V = await fresh(), good = makeZip({ 'conversations.json': [chat(uuid(), 'C', [msg('human', 'x'.repeat(5000))])], 'users.json': users }); const d = tmp(), w = (n, b) => { fs.writeFileSync(path.join(d, n), b); return path.join(d, n); };
  for (const cut of [0, 10, 200, good.length - 30]) await assert.rejects(V.importExport(w('t.zip', good.subarray(0, cut)))); const flip = Buffer.from(good); flip[60] ^= 255; await assert.rejects(V.importExport(w('f.zip', flip)));
  await assert.rejects(V.importExport(w('g.zip', makeZip({ 'conversations.json': [{ id: 1, mapping: {} }] }))), /ChatGPT/); assert.equal(Object.keys(V.loadIndex().chats).length, 0); assert(!fs.readdirSync(V.vaultDir()).some((x) => x.startsWith('.stage')));
  await V.importExport(w('ok.zip', good)); const other = w('o.zip', makeZip({ 'conversations.json': [chat(uuid(), 'D', [msg('human', 'y')], { account: { uuid: 'acc-2' } })], 'users.json': [{ uuid: 'acc-2', email_address: 'bob@x.test' }] })); await assert.rejects(V.importExport(other), /different account/); await V.importExport(other, { force: true }); assert.equal(Object.keys(V.loadIndex().chats).length, 2);
});
test('pages join back to the whole text', async () => { const V = await fresh(), t = ('🌍é'.repeat(700) + '\n').repeat(40); for (const size of [97, 999, 40000]) { let o = '', p = 1, r; do { r = V.paginate(t, p++, size); o += r.text; } while (r.page < r.total); assert.equal(o, t); } });
