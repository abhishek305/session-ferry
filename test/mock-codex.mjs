// Local stand-in for the OpenAI Responses API (SSE). Zero deps.
//   node mock.mjs <log.jsonl> <port-file> [port]      or      import { startMock } from './mock.mjs'
// Every request is appended to the log as {url, headers(no auth), body, problems}.
// Prompt directives (last user message): "RUN:<shell command>" makes the model call the offered shell tool.
// Env/opts: inputTokens = usage.input_tokens reported back (to trigger auto-compaction).
//           limit = reject requests whose JSON is larger than this many bytes with context_length_exceeded.
import http from 'node:http';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// Emulates rules the hosted API is known/documented to enforce. It is NOT the real validator.
export function lint(body) {
  const p = [], calls = new Map(), outs = new Set();
  for (const [i, it] of (body.input || []).entries()) {
    if (it.type === 'function_call' || it.type === 'custom_tool_call') {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(it.name || '')) p.push(`input[${i}] bad tool name ${it.name}`);
      if (!it.call_id || it.call_id.length > 64) p.push(`input[${i}] bad call_id`);
      if (calls.has(it.call_id)) p.push(`input[${i}] duplicate call_id ${it.call_id}`);
      if (it.type === 'function_call') { try { JSON.parse(it.arguments); } catch { p.push(`input[${i}] arguments not JSON`); } }
      calls.set(it.call_id, i);
    } else if (it.type === 'function_call_output' || it.type === 'custom_tool_call_output') {
      if (!calls.has(it.call_id)) p.push(`input[${i}] output without call ${it.call_id}`);
      outs.add(it.call_id);
    } else if (it.type === 'message') {
      for (const c of it.content || []) {
        if (it.role === 'assistant' && c.type !== 'output_text' && c.type !== 'refusal') p.push(`input[${i}] assistant with ${c.type}`);
        if (it.role !== 'assistant' && c.type === 'output_text') p.push(`input[${i}] ${it.role} with output_text`);
      }
    }
  }
  for (const [id, i] of calls) if (!outs.has(id)) p.push(`input[${i}] call without output ${id}`);
  return p;
}

export function startMock(log, { port = 0, inputTokens = Number(process.env.MOCK_INPUT_TOKENS || 100), limit = Number(process.env.MOCK_LIMIT || 0) } = {}) {
  let n = 0;
  const srv = http.createServer((q, r) => {
    const chunks = [];
    q.on('data', (c) => chunks.push(c));
    q.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null; try { body = JSON.parse(raw); } catch {}
      const problems = body?.input ? lint(body) : [];
      const headers = { ...q.headers }; delete headers.authorization;
      fs.appendFileSync(log, JSON.stringify({ method: q.method, url: q.url, headers, body, problems }) + '\n');
      const json = (code, o) => { r.statusCode = code; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(o)); };
      if (!/\/responses(\?|$)/.test(q.url) || q.method !== 'POST') return json(404, { error: { message: 'mock: no such route' } });
      const id = 'resp_mock_' + ++n;
      r.setHeader('content-type', 'text/event-stream');
      const s = (o) => r.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      s({ type: 'response.created', response: { id } });
      if (limit && raw.length > limit) {
        s({ type: 'response.failed', response: { id, status: 'failed', error: { code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.' } } });
        return r.end();
      }
      const last = body.input.at(-1);
      const text = last?.type === 'message' ? (last.content || []).map((c) => c.text || '').join('') : '';
      const run = text.match(/RUN:(.*)/)?.[1];
      const tool = (body.tools || []).find((t) => ['exec_command', 'shell_command', 'shell'].includes(t.name));
      const isCompact = /CONTEXT CHECKPOINT COMPACTION|handoff summary/i.test(text);
      let item;
      if (run && tool) {
        const args = tool.name === 'exec_command' ? { cmd: run } : tool.name === 'shell_command' ? { command: run } : { command: ['bash', '-lc', run] };
        item = { type: 'function_call', id: 'fc_mock_' + n, call_id: 'call_mock_' + n, name: tool.name, arguments: JSON.stringify(args) };
      } else {
        const reply = isCompact ? 'MOCK-COMPACT-SUMMARY' : 'MOCKREPLY-' + n + '-' + (text.match(/CODE-\w+/)?.[0] || 'none');
        item = { type: 'message', role: 'assistant', id: 'msg_mock_' + n, content: [{ type: 'output_text', text: reply }] };
      }
      s({ type: 'response.output_item.added', output_index: 0, item: item.type === 'message' ? { ...item, content: [] } : item });
      if (item.type === 'message') s({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: item.content[0].text });
      s({ type: 'response.output_item.done', output_index: 0, item });
      s({ type: 'response.completed', response: { id, usage: { input_tokens: isCompact ? 50 : inputTokens, input_tokens_details: null, output_tokens: 5, output_tokens_details: null, total_tokens: (isCompact ? 50 : inputTokens) + 5 } } });
      r.end();
    });
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ port: srv.address().port, close: () => srv.close() })));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = await startMock(process.argv[2], { port: Number(process.argv[4] || 0) });
  fs.writeFileSync(process.argv[3], String(m.port));
}
