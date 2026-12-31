# How it works

```text
Claude Code folder ----+                        +--> another Claude Code folder   src/code.mjs
                       |                        +--> encrypted shared folder      src/hub.mjs
                       +--> src/engine.mjs -----+--> Codex                        src/targets/codex.mjs
Claude app export -----+    items, retries,     +--> OpenCode                     src/targets/opencode.mjs
 src/vault.mjs              checks              +--> ChatGPT files                src/targets/chatgpt.mjs
```

| File | Job |
|---|---|
| `src/entry-cli.mjs`, `src/entry-ext.mjs` | Start points for the program and the Claude Desktop extension |
| `src/cli.mjs` | Commands |
| `src/server.mjs`, `src/ui.html` | The sync screen: a page served only to this computer |
| `src/mcp.mjs` | Tools Claude uses to search old chats |
| `src/engine.mjs` | Runs a sync as a list of visible items, in a worker thread |
| `src/code.mjs` | `merge(from, to)`: the single operation behind every Claude Code sync |
| `src/hub.mjs` | Encryption, pairing and recovery for the shared folder |
| `src/vault.mjs`, `src/zip.mjs` | Reads, stores, verifies and searches Claude app exports |
| `src/session.mjs`, `src/normalize.mjs` | Turn a transcript into branches, then into a few simple shapes, and compare two sessions |
| `src/extras.mjs` | Instructions, memory, skills and commands for other tools |
| `src/sandbox.mjs` | `demo` and `selftest` |

## Rules the code must keep

1. **Never lose a message.** Live session files are only appended to. Anything replaced is backed up first.
2. **Never report success without reading the copy back.** Each destination has a `verify` that rebuilds the ordered list of events from the finished copy.
3. **Never write to another tool's database.** Use its own import command or documented files.
4. **Never copy a login.** See `cleanSettings` and `SECRET_FILE`.
5. **No runtime dependencies.**

## Two sides changed the same session

Transcripts only grow. If one copy is the start of the other, the longer one wins. If both have new messages, the other side's version is added as a second session. Its id is derived from the content, so repeated syncs settle instead of multiplying.

## Adding a destination

Create `src/targets/<name>.mjs` exporting `id`, `label`, `home`, `detect`, `newId`, `state`, `write`, `verify`, `finish` and `next`. Register it in `src/engine.mjs`. `verify` must return an empty list only if the copy matches. Add it to `test/e2e.mjs` with the real tool. [FORMATS.md](FORMATS.md) records what is known about each format.
