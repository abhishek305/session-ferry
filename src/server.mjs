// The sync screen: a local web page. Loopback only, one-time token, no outside requests.
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import HTML from './ui.html';
import FONT from './font.woff2';
import { action, discover, startJob } from './engine.mjs';
import { mkdirp } from './util.mjs';

const PAGE = HTML.replace('__FONT__', () => Buffer.from(FONT).toString('base64'));

let running = null;
export function openDashboard({ browser = true } = {}) {
  if (running) { if (browser) launch(running.link()); return Promise.resolve(running); }
  const token = crypto.randomBytes(32).toString('hex'), want = Buffer.from(token);
  // Links carry a single-use ticket and reach the browser through a private file, never a command line,
  // because other users of this computer can see command lines.
  const tickets = new Map(), ticket = () => { const t = crypto.randomBytes(32).toString('hex'); tickets.set(t, Date.now()); return t; };
  let job = null, last = null, auto = false, seen = Date.now();
  const start = (req) => { if (job?.state === 'running') throw new Error('A sync is already running.'); last = req; job = startJob(req); return job; };
  const srv = http.createServer((q, r) => {
    const { port } = srv.address(), host = q.headers.host;
    const send = (code, o, type = 'application/json') => { r.writeHead(code, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin', ...(type === 'text/html' ? { 'content-security-policy': `default-src 'none'; script-src 'nonce-${o.nonce}'; style-src 'nonce-${o.nonce}'; connect-src 'self'; font-src data:; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` } : {}) }); r.end(type === 'text/html' ? o.html : JSON.stringify(o)); };
    // Blocks DNS-rebinding and other sites calling this page.
    if (host !== `127.0.0.1:${port}` || (q.headers.origin && q.headers.origin !== `http://127.0.0.1:${port}`)) return send(403, { error: 'Not allowed' });
    const url = q.url.split('?')[0];
    if (q.method === 'GET' && url === '/') { const nonce = crypto.randomBytes(16).toString('base64'); return send(200, { nonce, html: PAGE.replaceAll('__NONCE__', nonce) }, 'text/html'); }
    if (q.method === 'POST' && url === '/api/hello') { const t = String(q.headers['x-sessionferry-ticket'] || ''), at = tickets.get(t); tickets.delete(t); return at && Date.now() - at < 600000 ? send(200, { token }) : send(401, { error: 'This link was already used. Go back to the SessionFerry tab that is open, or start SessionFerry again for a new link.' }); }
    const got = Buffer.from(String(q.headers['x-sessionferry-token'] || ''));
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(401, { error: 'This page is from an earlier run. Start SessionFerry again to open a new one.' });
    seen = Date.now();
    if (q.method === 'GET' && url === '/api/job') return send(200, { job: job && job.view() });
    if (q.method === 'GET' && url === '/api/state') return discover().then((s) => send(200, { ...s, auto, last: last && { from: last.from, to: last.to } }), (e) => send(500, { error: e.message }));
    if (q.method !== 'POST' || !/^application\/json/.test(q.headers['content-type'] || '')) return send(404, { error: 'Not found' });
    let body = ''; q.on('data', (d) => { body += d; if (body.length > 20000) q.destroy(); });
    q.on('end', () => {
      try {
        const b = JSON.parse(body || '{}');
        if (url === '/api/start') { auto = !!b.auto; start({ from: String(b.from || ''), to: String(b.to || ''), path: String(b.path || ''), code: String(b.code || '') }); return send(200, { ok: true }); }
        if (url === '/api/retry') { if (last) start(last); return send(200, { ok: true }); }
        if (url === '/api/stop') { auto = false; job?.stop(); return send(200, { ok: true }); }
        if (url === '/api/action') return Promise.resolve().then(() => action(String(b.name || ''), String(b.arg || ''))).then((x) => send(200, x), (e) => send(400, { error: e.message }));
        if (url === '/api/auto') { auto = !!b.on; return send(200, { ok: true }); }
        send(404, { error: 'Not found' });
      } catch (e) { send(400, { error: e.message }); }
    });
  });
  const timer = setInterval(() => { if (Date.now() - seen > 180000) auto = false; if (auto && last && job?.state !== 'running') { try { start(last); } catch { /* next minute */ } } }, 60000); timer.unref();
  return new Promise((ok, no) => { srv.on('error', no); srv.listen(0, '127.0.0.1', () => { running = { link: () => `http://127.0.0.1:${srv.address().port}/#${ticket()}`, close: () => { srv.close(); clearInterval(timer); running = null; } }; if (browser) launch(running.link()); ok(running); }); });
}
/** Opens a private page (readable by this user only) that forwards to the link, then removes it. */
function launch(url) {
  const env = { ...process.env, ...(process.env.SESSIONFERRY_REAL_HOME ? { HOME: process.env.SESSIONFERRY_REAL_HOME, USERPROFILE: process.env.SESSIONFERRY_REAL_HOME } : {}) }, dir = path.join(os.homedir(), 'SessionFerry'), file = path.join(dir, 'Opening.html');
  try {
    mkdirp(dir); fs.rmSync(file, { force: true });
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>Opening SessionFerry</title><script>location.replace(${JSON.stringify(url)})</script><p>Opening SessionFerry. <a href="${url}">Open it now</a></p>`, { mode: 0o600, flag: 'wx' });
    setTimeout(() => fs.rmSync(file, { force: true }), 60000).unref();
    const [c, a] = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['explorer.exe', [file]] : ['xdg-open', [file]];
    const p = spawn(c, a, { stdio: 'ignore', detached: true, env }); p.on('error', () => {}); p.unref();
  } catch { /* the address is given too */ }
}
