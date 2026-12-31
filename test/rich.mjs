// A hand-built transcript with every awkward case, each marked with a unique code.
import crypto from 'node:crypto';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export function rich(sid, cwd, { compact = true, branch = true } = {}) {
  const L = []; let par = null, t = Date.parse('2026-11-01T10:00:00Z');
  const row = (o, p = par) => { const uuid = crypto.randomUUID(); L.push({ parentUuid: p, isSidechain: false, uuid, timestamp: new Date(t += 1000).toISOString(), cwd, sessionId: sid, ...o }); par = uuid; return uuid; };
  const U = (content, x = {}) => row({ type: 'user', message: { role: 'user', content }, ...x }), A = (id, content, p) => row({ type: 'assistant', message: { id, role: 'assistant', model: 'claude-opus-5-6', content: [content], usage: { input_tokens: 1, output_tokens: 1 } } }, p);
  U('Q-FIRST नमस्ते 🌍 `code`'); A('m1', { type: 'thinking', thinking: 'THINK-ONE', signature: 'x' }); const a = A('m1', { type: 'text', text: 'A-FIRST' });
  const c1 = A('m1', { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo CMD-ONE' } }), c2 = A('m1', { type: 'tool_use', id: 'toolu_2', name: 'mcp__srv__do it!', input: { deep: { k: ['ARG-DEEP'] }, n: 7 } }), c3 = A('m1', { type: 'tool_use', id: 'toolu_3', name: 'Read', input: { file_path: '/x/PATH-THREE' } });
  row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'OUT-ONE' }] } }, c1); row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', is_error: true, content: [{ type: 'text', text: 'ERR-TWO' }] }] } }, c2);
  row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: [{ type: 'text', text: 'OUT-THREE' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }] } }, c3);
  const fork = A('m2', { type: 'text', text: 'A-SECOND' });
  if (branch) { U('Q-ABANDONED'); A('m3', { type: 'text', text: 'A-ABANDONED' }); par = fork; }
  U([{ type: 'text', text: 'Q-IMAGE' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]); A('m4', { type: 'text', text: 'A-IMAGE' });
  if (compact) { const last = par; row({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', logicalParentUuid: last, compactMetadata: { trigger: 'auto' } }, null); U('SUMMARY-TEXT of all before', { isCompactSummary: true, isVisibleInTranscriptOnly: true }); }
  U('Q-LAST'); A('m5', { type: 'text', text: 'A-LAST' });
  L.push({ type: 'custom-title', customTitle: 'Rich session', sessionId: sid });
  return L.map((x) => JSON.stringify(x)).join('\n') + '\n';
}
