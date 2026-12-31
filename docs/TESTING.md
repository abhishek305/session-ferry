# Testing

| Command | What it does | Needs |
|---|---|---|
| `npm test` | Unit tests, including random edits on two accounts and damaged files | Nothing |
| `node dist/sessionferry.cjs selftest` | About 20 real syncs in a temporary folder with invented data | Nothing. Uses Codex and OpenCode if installed |
| `npm run test:scenarios` | Awkward situations, one by one. Without Codex and OpenCode, those parts are left out | `npm run build` first |
| `npm run test:campaign -- 1000` | Random histories, synced and converted, with every message looked for afterwards. Prints counts and a 95% confidence limit | Nothing |
| `npm run test:real` | Installs the real Claude Code, Codex and OpenCode in `.lab/`, syncs to each, resumes there, and inspects what reaches the model. Then runs more than 40 awkward situations | Linux or macOS, internet for the install |

`test:real` uses local stand-in servers, so it needs no account and sends nothing to a model provider.

## What the checks prove

- **Claude Code to Claude Code:** files are byte-for-byte equal, and another account resumes them with the full history.
- **Codex and OpenCode:** every message, tool call, result, error and image from the source is in the request the tool sends when you resume.
- **Checks catch damage:** the tests alter finished copies (missing text, swapped results, changed order, hidden errors) and require the check to fail.

## What is not proven

- Live accounts. No test talks to Anthropic or OpenAI. In particular, it is assumed that OpenAI's API accepts past calls to tools it was not given, such as `Bash`.
- Real Anthropic export files. The format is unpublished. Tests use files built from public descriptions of it.
- Real cloud drives. Delays, missing files and older copies are simulated.
- Real macOS and Windows. The first release was tested on Linux, with Windows and macOS stand-ins. The automatic checks on GitHub cover the real systems, once those have run. The figures are in [HANDOFF.md](../HANDOFF.md#evidence).

## Before a release, by hand

1. On a Mac: run `selftest`, then sync two real Claude Code sessions to a second account and `/resume` one.
2. Continue one synced session in Codex and one in OpenCode with a live account.
3. Import a real Claude export and run `verify`.
4. Install `sessionferry.mcpb` in Claude Desktop and ask about an old chat.
5. Pair two computers through a real cloud folder.
