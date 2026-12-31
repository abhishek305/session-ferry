#!/usr/bin/env node
// Mock OpenAI-compatible chat completions server (SSE + JSON). Zero deps.
// usage: node mock-opencode.mjs <logfile.jsonl> <portfile> [port]
// Every request body is appended to the log. If the newest user text contains
//   USETOOL:<tool>:<json args>   the mock replies with that tool call; otherwise "MOCKREPLY-<CODE-xxx|none>".
// Env MOCK_LIMIT=<chars>: requests larger than this get an OpenAI-style context_length_exceeded 400.
import http from 'node:http'; import fs from 'node:fs';
export function startMock(log, port = 0) {
  let n = 0;
  const srv = http.createServer((q, r) => {
    let b = ''; q.setEncoding('utf8'); q.on('data', (c) => (b += c)); q.on('end', () => {
      if (!q.url.includes('/chat/completions')) { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-1', object: 'model' }] })); }
      const j = JSON.parse(b); fs.appendFileSync(log, JSON.stringify(j) + '\n');
      const limit = Number(process.env.MOCK_LIMIT || 0);
      if (limit && b.length > limit) { r.statusCode = 400; r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ error: { message: "This model's maximum context length is exceeded", type: 'invalid_request_error', code: 'context_length_exceeded' } })); }
      const last = j.messages.at(-1);
      const text = (last.role === 'user' ? (typeof last.content === 'string' ? last.content : last.content.map((p) => p.text || '').join('\n')) : '').replace(/\\"/g, '"'); // opencode v1 run wraps args in escaped quotes
      const m = text.match(/USETOOL:([\w-]+):(\{.*?\})(?=["\s]|$)/);
      const base = { id: 'chatcmpl-' + ++n, object: 'chat.completion.chunk', created: 1, model: j.model };
      const usage = { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 };
      const call = m && j.tools?.length ? { id: 'call_' + n, type: 'function', function: { name: m[1], arguments: m[2] } } : null;
      const reply = /summary template|structured summary/.test(text) ? '## Objective\n- MOCKSUMMARY\n\n## Requirements\n- none\n\n## Decisions\n- none\n\n## Work State\n### Completed\n- all\n### Active\n- none\n### Blocked\n- none\n\n## Next Move\n1. go\n' : 'MOCKREPLY-' + (JSON.stringify(last).match(/CODE-\w+/)?.[0] || 'none');
      if (!j.stream) { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage })); }
      r.setHeader('content-type', 'text/event-stream');
      const s = (d) => r.write('data: ' + JSON.stringify({ ...base, ...d }) + '\n\n');
      s({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
      if (call) s({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...call }] }, finish_reason: null }] });
      else s({ choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] });
      s({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] });
      s({ choices: [], usage }); r.end('data: [DONE]\n\n');
    });
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ port: srv.address().port, close: () => srv.close() })));
}
if (process.argv[1]?.endsWith('mock-opencode.mjs') && process.argv[2]) startMock(process.argv[2], Number(process.argv[4] || 0)).then((m) => process.argv[3] && fs.writeFileSync(process.argv[3], String(m.port)));
