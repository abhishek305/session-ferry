# Session formats

Facts the converters depend on, and how each was checked. "Ran" means the real tool was run against a local stand-in API and the request it sent was inspected. No test used a real OpenAI, Anthropic or other provider account.

Tested on Linux with Claude Code 2.1.358, Codex 0.180.0, OpenCode 1.19.6 and 2.7.0.

## Claude Code

- Sessions: `~/.claude/projects/<folder path with symbols as ->/<session id>.jsonl`, append-only JSON lines. `CLAUDE_CONFIG_DIR` moves the whole folder.
- A copied file resumes under another login, config folder and project path with its full history (ran).
- Parallel tool calls are stored as sibling rows, so a plain walk along `parentUuid` misses some of them. Collect every row sharing a `message.id`, plus the results for its tool calls.
- Opening a session can add bookkeeping rows (`mode`, `last-prompt`, `cost-state`). These do not count as a conflict.
- Transcripts are deleted after `cleanupPeriodDays`, 30 by default.

## Codex

- `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<uuid>.jsonl`. The id in the name must equal `session_meta.payload.id`.
- `session_meta` needs `id`, `timestamp`, `cwd`, `originator`, `cli_version` and a configured `model_provider`.
- `response_item` rows go to the model. `event_msg` rows are for display. Without a `user_message` event the session is never listed.
- A final `token_count` event lets Codex compact a long session. Without it, an oversized session fails (ran).
- Claude's compaction becomes a `compacted` row with `replacement_history`. The full earlier history stays in the file, and the model sees the same summary Claude saw (ran).
- New files are registered by asking `codex app-server` to list threads. The database is never written.
- Assumed, not proven: OpenAI's hosted API accepts past calls to tools it was not given, such as `Bash`.

## OpenCode

- v1 (`opencode import`) and v2 (`opencode session import`) use different JSON. The version is detected first.
- Import runs in the session's own folder, because OpenCode ties a session to the folder it was imported from.
- v2.0.18 refuses a compaction message without a `recent` text field. An empty one is accepted (ran, import and export only). 2.7.0 was accepted without it. Where it changed in between is not known, so it is sent to every 2.x below 2.7.
- v2 answers a duplicate id with exit code 0, so the output is checked rather than the code.
- v2 updates by delete and import. SessionFerry does this only if the session has not changed in OpenCode since the last sync. The previous copy is put back if the import fails.

## Claude app export

- A ZIP with `conversations.json`, `projects.json`, `memories.json` and `users.json`. There is no published schema. Unknown files and records are kept and reported.
- Chats may not say which project they belong to.
