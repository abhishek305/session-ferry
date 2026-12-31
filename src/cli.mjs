import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as V from './vault.mjs';
import * as C from './code.mjs';
import { VERSION, expand, plainText, plural, self, shq } from './util.mjs';
const say = (...a) => console.log(...a.map(plainText));
import { startServer } from './mcp.mjs';
import { openDashboard } from './server.mjs';
import { startJob } from './engine.mjs';
import FONT_LICENSE from '../docs/FONT-LICENSE.txt';
import { demo, selftest } from './sandbox.mjs';

const HELP = `SessionFerry ${VERSION}: move your AI sessions between accounts and tools. No API keys, no sign-in.

Usage: node sessionferry.cjs [command]

  (nothing)                 Open the sync screen in your browser (start here)

TRY IT SAFELY
  demo                      The sync screen with sample sessions. Your own are not used
  selftest                  Check every kind of sync on this computer, with sample sessions

WITHOUT THE SCREEN
  to codex                  Claude Code sessions to OpenAI Codex
  to opencode               Claude Code sessions to OpenCode
  to chatgpt                Claude Code sessions to files for ChatGPT projects
      --app                 Send Claude app chats (from your export) instead
      --from <folder>       Use this Claude Code folder instead of the default
  sync --account <folder>   Two Claude Code accounts on this computer, both ways
  sync --folder <folder>    Two computers through a shared folder. Run it on both.
      --watch               Keep running and sync every 30 seconds
      --dry-run             Show what would happen, change nothing
      --one-way             With --account: copy to the other account only
      --code <code>         With --folder: pairing code, on the second computer
      --with-mcp            With --folder: include MCP servers (these can contain keys)
      --map old=new         Projects live at a different path on this computer (repeatable)
      --keep-forever        Stop Claude Code deleting sessions after 30 days
  keep                      The same, without syncing

CLAUDE APP HISTORY (from Anthropic's official export)
  import [file.zip]         Import an export. Without a file, looks in Downloads
  search <words>            Search it
  verify                    Compare every saved chat with the export
  missing                   List files Anthropic's export leaves out
  kit [folder]              Files to rebuild projects in the new account
  status                    What is saved
  mcp                       Run as an MCP server (used by Claude, Codex and others)
  licenses                  Licences of what is inside`;

export async function main(argv) {
  if (argv[0]?.startsWith('--') && !['--help', '--version'].includes(argv[0])) argv = ['open', ...argv];
  const [cmd, ...rest] = argv, a = { _: [], maps: [] };
  const flags = { '--watch': 'watch', '--dry-run': 'dryRun', '--keep-forever': 'keepForever', '--one-way': 'oneWay', '--with-mcp': 'mcp', '--new-account': 'force', '--verbose': 'verbose', '--app': 'app', '--no-browser': 'noBrowser' }, vals = { '--account': 'account', '--folder': 'folder', '--from': 'from', '--code': 'code', '--map': 'map' };
  for (let i = 0; i < rest.length; i++) {
    let x = rest[i], v; if (/^--[a-z-]+=/.test(x)) { v = x.slice(x.indexOf('=') + 1); x = x.slice(0, x.indexOf('=')); }
    if (flags[x]) a[flags[x]] = true;
    else if (vals[x]) { v ??= rest[++i]; if (!v || v.startsWith('--')) throw new Error(`${x} needs a value.`); if (x === '--map') { const j = v.indexOf('='); if (j < 1 || j === v.length - 1) throw new Error('--map looks like: --map /old/path=/new/path'); a.maps.push([v.slice(0, j), v.slice(j + 1)].map((p) => (p.startsWith('~') ? expand(p) : p))); } else a[vals[x]] = v; }
    else if (x === '--help' || x === '-h') { console.log(HELP); return 0; }
    else if (x.startsWith('-')) throw new Error(`I don't know the option ${x}. Run with --help to see the options.`);
    else a._.push(x);
  }
  // An option a command would ignore is refused, so --dry-run can never turn into a real run.
  const OK = { open: ['noBrowser'], demo: ['noBrowser'], to: ['app', 'from'], sync: ['watch', 'dryRun', 'keepForever', 'oneWay', 'mcp', 'verbose', 'account', 'folder', 'from', 'code', 'maps'], import: ['force'], keep: ['from'] }[cmd ?? 'open'] || [], bad = Object.keys(a).filter((k) => k !== '_' && !(k === 'maps' && !a.maps.length) && !OK.includes(k));
  if (bad.length) { const name = Object.entries({ ...flags, ...vals }).find(([, v]) => v === bad[0] || (v === 'map' && bad[0] === 'maps'))[0]; throw new Error(`${name} does not work with "${cmd ?? 'open'}". Nothing was changed.`); }
  switch (cmd) {
    case undefined: case 'open': {
      const d = await openDashboard({ browser: !a.noBrowser });
      say(`${a.noBrowser ? 'SessionFerry is running. Open this link (it works once):' : 'SessionFerry is open in your browser. If it is not, open this link (it works once):'}\n\n  ${d.link()}\n\nKeep this window open while you use it. Press Ctrl+C to stop.`); return new Promise(() => {});
    }
    case 'licenses': console.log(`SessionFerry is under the MIT licence.\n\nThe sync screen uses the Hanken Grotesk typeface:\n\n${FONT_LICENSE}`); return 0;
    case 'selftest': { const c = await selftest(); await new Promise((r) => process.stdout.write('', r)); process.exit(c); }
    case 'demo': { const d = await demo({ browser: !a.noBrowser }); say(`${a.noBrowser ? 'The demo is running, with sample sessions only. Open this link (it works once):' : 'The demo is open in your browser, with sample sessions only. If it is not, open this link (it works once):'}\n\n  ${d.link()}\n\nPress Ctrl+C to stop. The sample data is then deleted.`); return new Promise(() => {}); }
    case 'to': return to(a);
    case 'keep': { const d = a.from ? expand(a.from) : C.defaultConfigDir(); say(C.keepHistory(d) ? `Claude Code will now keep sessions in ${d} for 10 years.` : 'Sessions are already kept that long.'); return 0; }
    case 'help': case '--help': case '-h': console.log(HELP); return 0;
    case '--version': case '-v': say(VERSION); return 0;
    case 'mcp': startServer(); return new Promise(() => {});
    case 'sync': return sync(a);
    case 'import': {
      if (a._[0]) { say(importText(await V.importExport(a._[0], { force: a.force }))); return 0; }
      const r = await V.autoImport('~/Downloads');
      for (const x of r.imported) say(importText(x));
      for (const x of r.needsConfirm) say(`Found an export from a different account (${x.account}). To add it:\n  ${self()} import ${shq(x.file)} --new-account`);
      for (const x of r.failed) say(`Could not import ${x.file}: ${x.error}`);
      if (!r.imported.length && !r.needsConfirm.length && !r.failed.length) say(r.unreadable ? `I can't open ${r.dir}.` : `No new Claude export in ${r.dir}. Give me the file: import <file.zip>`);
      return r.failed.length ? 1 : 0;
    }
    case 'search': { if (!a._.length) throw new Error('Search for what? Example: search launch plan'); const r = V.search(a._.join(' ')); say(r.results.map((x) => `[${x.kind}] ${x.title}  (${x.id})\n${x.snippets.map((s) => '    ' + s).join('\n')}`).join('\n\n') || 'No matches.'); return 0; }
    case 'verify': { if (!V.loadIndex().imports.length) throw new Error('Nothing is saved yet. Run import first.'); const r = await V.verify(); say(`${r.ok ? 'PASS' : 'PROBLEMS FOUND'}: ${plural(r.chats, 'chat')} (${plural(r.messages, 'message')}) and ${plural(r.projects, 'project')} match their checksums.`); for (const s of r.sources) say(`${s.file}: ${s.checked - s.absent} of ${s.checked} items accounted for`); for (const f of r.skipped) say(`${f}: moved or changed since it was imported, so it was not compared again`); r.bad.forEach((b) => say(' - ' + b)); return r.ok ? 0 : 1; }
    case 'missing': { const g = V.gaps(); g.forEach((x) => say(`${x.file}  <-  ${x.where}${x.message ? `, message ${x.message}` : ''}`)); say(`${plural(g.length, 'attached file')} not in the export. Artifacts, and Office or PDF files Claude made, are never in it either.`); return 0; }
    case 'kit': { if (!V.loadIndex().imports.length) throw new Error('Nothing is saved yet. Run import first.'); const k = V.makeKit(a._[0]); say(`Open this in your browser: ${path.join(k.root, 'Start here.html')}\n${plural(k.projects, 'project')}, ${plural(k.chats, 'chat')}`); return 0; }
    case 'status': { const i = V.loadIndex(), c = Object.values(i.chats); say(`${plural(c.length, 'chat')} (${plural(c.reduce((s, x) => s + x.messages, 0), 'message')}) and ${plural(Object.keys(i.projects).length, 'project')} saved in ${V.vaultDir()}`); if (i.imports.length) say(`Last import: ${i.imports.at(-1).at}`); say(`Claude Code folder: ${C.defaultConfigDir()} (sessions kept ${C.retention(C.defaultConfigDir()) ?? '?'} days)`); return 0; }
    default: throw new Error(`I don't know "${cmd}". Run with --help to see the commands.`);
  }
}
const importText = (r) => `Imported ${path.basename(r.file)}\n  Chats: ${r.chats.found} found (${r.chats.added} new, ${r.chats.updated} updated, ${r.chats.unchanged} unchanged, ${r.chats.olderKept} older than saved), ${plural(r.messages, 'message')}\n  Projects: ${r.projects.found} found (${r.projects.added} new, ${r.projects.updated} updated)\n  Saved memory: ${r.memories ? 'yes' : 'not in this export'}${r.other.length ? `\n  Kept but not searchable: ${r.other.join(', ')}` : ''}${r.problems.length ? `\n  Problems: ${[...new Set(r.problems)].join(' ')}` : ''}`;

function sync(a) {
  if (!a.account === !a.folder) throw new Error('Choose one: --account <other Claude Code folder> or --folder <shared folder>.');
  if (a._.length) throw new Error(`Unexpected "${a._[0]}". If a folder name has spaces, put it in quotes.`);
  const from = a.from ? expand(a.from) : C.defaultConfigDir(), opt = { dryRun: a.dryRun, maps: a.maps, keepForever: a.keepForever };
  const go = () => (a.account ? C.syncAccounts(from, a.account, { ...opt, oneWay: a.oneWay }) : C.syncFolder(a.folder, { ...opt, configDir: from, mcp: a.mcp, code: a.code }));
  if (a.dryRun) say('Dry run: your sessions, settings and shared folder will not be changed.\n');
  let last = ''; const once = () => { const r = go(), t = C.describe(r, { verbose: a.verbose }); if (t !== last) say((a.watch ? `[${new Date().toLocaleTimeString()}]\n` : '') + t); last = t; return C.hadProblems(r) ? 1 : 0; };
  if (!a.watch) return once();
  say('Watching. Leave this window open. Press Ctrl+C to stop.\n');
  const tick = () => { try { once(); } catch (e) { if (e.message !== last) console.error(`Will retry: ${e.message}`); last = e.message; } };
  tick(); setInterval(tick, 30000);
  return new Promise(() => {});
}

async function to(a) {
  const t = a._[0]; if (!['codex', 'opencode', 'chatgpt'].includes(t)) throw new Error('Choose one: to codex, to opencode or to chatgpt.');
  const j = startJob({ from: a.app ? 'app' : `code:${a.from ? expand(a.from) : C.defaultConfigDir()}`, to: t, path: '' }), W = { done: 'synced', failed: 'FAILED', retrying: 'retrying' };
  j.listen((m, S) => { if (m.t !== 'item' || !W[m.v.state]) return; const i = S.items.find((x) => x.id === m.id), n = S.items.filter((x) => ['done', 'same', 'failed'].includes(x.state)).length; say(`[${n}/${S.items.length}] ${W[i.state]}  ${i.title}${i.detail ? `\n        ${i.detail}` : ''}`); });
  const S = await j.done; say(`\n${S.title}\n${S.say}`); for (const n of S.next) say(`\n${n.text}${n.code ? `\n  ${n.code}` : n.action === 'keep' ? `\n  ${self()} keep` : ''}`); return S.state === 'done' ? 0 : 1;
}
