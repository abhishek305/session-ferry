// Minimal local stand-in for the Messages API. Logs every request so tests can see exactly what context Claude Code sends.
import http from 'node:http'; import fs from 'node:fs';
export function startMock(log) {
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => {
    if (!q.url.includes('/v1/messages') || q.url.includes('count_tokens')) { r.setHeader('content-type', 'application/json'); r.end(q.url.includes('count_tokens') ? '{"input_tokens":10}' : '{}'); return; }
    const j = JSON.parse(b); fs.appendFileSync(log, JSON.stringify(j) + '\n');
    const last = JSON.stringify(j.messages.at(-1)); const text = 'MOCKREPLY-' + (last.match(/CODE-\w+/)?.[0] || 'none');
    const msg = { id: 'msg_' + Math.random().toString(36).slice(2), type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } };
    if (!j.stream) { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ ...msg, content: [{ type: 'text', text }], stop_reason: 'end_turn' })); return; }
    r.setHeader('content-type', 'text/event-stream'); const s = (t, d) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    s('message_start', { message: msg }); s('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); s('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }); s('content_block_stop', { index: 0 }); s('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }); s('message_stop', {}); r.end();
  }); });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ port: srv.address().port, close: () => srv.close() })));
}
if (process.argv[2] === 'run') startMock(process.argv[3]).then((m) => fs.writeFileSync(process.argv[4], String(m.port)));
