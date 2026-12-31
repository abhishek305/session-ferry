# Handoff

For the next person or coding agent who works on SessionFerry. It explains what was asked for, how the project got here, what is proven, what is not, and what to do next. Written on 30 December 2026, at the end of the session that built version 1.0.0.

Read this once, then use [AGENTS.md](AGENTS.md) for the working rules and [MAINTAINING.md](MAINTAINING.md) for routine tasks.

## Where things stand

Version 1.0.0 is complete and has never been published. All tests pass on Linux. On Windows and macOS it has only been tested in stand-ins, described under [Evidence](#evidence). No live account has been used with it.

Your first job is to push the code to a private repository and get the automatic checks green on real macOS and Windows machines. See [First tasks](#first-tasks).

## What it is

SessionFerry moves AI work between accounts and tools without losing context.

| From | To | How it arrives |
|---|---|---|
| Claude Code | Claude Code under another account | Exact copy, both ways. Continue with `/resume` |
| Claude Code | Claude Code on another computer | The same, through an encrypted cloud or USB folder |
| Claude Code | OpenAI Codex, OpenCode 1 and 2 | Converted into sessions that you can continue there |
| Claude Code | ChatGPT | Files for a ChatGPT project. ChatGPT cannot import chats |
| Claude app (official export) | Another Claude account | A searchable archive that Claude reads through an extension, and a kit to rebuild projects |
| Claude app (official export) | Codex, OpenCode, ChatGPT | Converted like the sessions above |

It is one JavaScript file with no runtime dependencies, plus a Claude Desktop extension (`.mcpb`) built from the same source. Starting it opens a sync screen in the browser, served only to that computer.

## What was asked for

The requirements arrived in this order. Later ones did not cancel earlier ones.

1. Sync sessions, projects, files and all context from one Claude account to another, automatically, as an exact replica, with nothing lost. Production grade, but simple. Reviewed by several independent agents.
2. Also move work from Claude to Codex, ChatGPT and OpenCode. Open source and very secure. People must see what is synced, in progress and failed. Failures retry by themselves.
3. Never ask for an API key or a password. Two or three clicks.
4. A polished screen: every button, label, colour and alignment considered.
5. It must work on a Mac as well as on Windows and Linux.
6. Test every situation that can be thought of, with at least 95% confidence on each system, shown as numbers.
7. A package that can be pushed to a new repository, later public, with documents, security checks and licensing in place.
8. This handoff.

One rule applied to the work itself: nothing may be installed, changed or read on the owner's computer for testing. Keep to it. Test in containers, on CI, or in a temporary home folder.

## Decisions, and why

**No direct chat import into a Claude account.** Anthropic's help pages allowed importing chats only in limited cases, not from one personal account to another. Copying browser cookies or driving private web endpoints would have worked around that, but it breaks the "no credentials" requirement and can cost people their account. So app history goes through the official export instead: exported, stored, verified, then searched and read by Claude in the new account. This is the one place where "exact replica" is not possible, and the documents say so. Check the current help pages before each release. If Anthropic adds an import, use it.

**Claude Code sessions are copied as files.** They are plain append-only files, and a copied one resumes under another login with its full history. That gives a true replica.

**Append, never replace.** Claude Code may be writing to a session during a sync. An early version replaced the whole file, and a test showed lines disappearing. Now live files are only appended to, after checking that the existing part matches.

**When both sides continue the same session, keep both.** Merging two conversations would invent a history that never happened. The second one gets an id derived from its content, so repeated syncs settle instead of multiplying.

**Use each tool's own import.** Codex gets a session file and is asked to list it. OpenCode gets its import command. Their databases are never written, because their layout changes without notice.

**Read every copy back.** "Synced" appears only after the finished copy has been read and compared with the original, in order. Early versions compared less and sometimes said "Synced" when something was missing.

**Encrypt the shared folder.** An early version stored plain files there. A reviewer showed that anyone able to write to the folder could plant settings and run code on the other computer. The files are now encrypted and authenticated with a key made from a pairing code, and planted or changed files are refused.

**No dependencies at run time.** The tool reads private conversations, so there should be as little code to trust as possible. esbuild is used only to build.

**The name.** The working title was Carryover. It became SessionFerry because that name was free on npm and says what the tool does. The harbour look of the sync screen follows from it.

## How it was built

1. **Research.** Where each tool stores sessions, what it accepts and what its terms allow. The findings are in [docs/FORMATS.md](docs/FORMATS.md).
2. **First version.** Claude Code sync and the Claude app archive with its extension.
3. **Other destinations.** Converters for Codex, OpenCode and ChatGPT, checked against the real programs. A local stand-in played the model provider and recorded what each tool sent when a synced session was resumed.
4. **Sync screen.** Built, measured for alignment, tested by keyboard and at phone width, in light and dark.
5. **Five independent reviews**, each by an agent that had not written the code. Every High and Medium finding was fixed and tested again.
6. **Scenario tests, Windows and Mac stand-ins, and the random campaign.** Each found something the earlier steps had missed.

The architecture is described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short, `src/engine.mjs` runs a sync as a list of visible items, `src/code.mjs` holds the one merge function behind every Claude Code sync, and each file in `src/targets/` is one destination.

## Problems found and fixed

Most of these have a test. Before changing the code involved, know why it looks the way it does.

| Problem | Where the fix lives |
|---|---|
| Lines written by Claude Code during a sync were lost | `extend` in `src/code.mjs`, `atomicWrite` with `expect` |
| Two accounts holding the same session id overwrote each other in Codex and OpenCode | Salted ids, `newId` in `src/targets/` |
| The ChatGPT output deleted an earlier export and a user's own files | `writeGroup` in `src/targets/chatgpt.mjs` |
| A computer that changed its name got a complete second copy in the shared folder | `machineId` in `src/code.mjs` |
| Planted files in the shared folder could run code, and links could reach outside it | Encryption and link checks, `src/hub.mjs` |
| Another user of the same computer could open the sync screen | One-time ticket through a private file, `src/server.mjs` |
| Syncing to OpenCode ran plugins from the project folder | `--pure` and `OPENCODE_DISABLE_PROJECT_CONFIG`, `src/targets/opencode.mjs` |
| Secrets were copied although the screen said they were not | `cleanSettings`, `SECRET_FILE` |
| The extension showed the pairing code to Claude | `src/worker.mjs`, `src/mcp.mjs` |
| `selftest` could write to the real Codex and OpenCode data | Environment cleared by prefix, `src/sandbox.mjs` |
| A small ZIP could expand until memory ran out | Size limits in `src/vault.mjs` |
| Codex did not answer, and the sync waited for ever | Timeout in `src/targets/codex.mjs` |
| Losing the sync records created duplicates | Existing copies are recognised first, `src/engine.mjs` |
| Windows refused to rename a file that was still open | Handle closed before the rename, `src/util.mjs` |
| Prompt history was duplicated on Windows because of `\` and `/` | Path normalised in the comparison key, `src/code.mjs` |
| One damaged file in the shared folder was described as "still arriving". It also made `selftest` fail now and then | `syncFolder` in `src/code.mjs` |
| `selftest` did not exit on Windows | `src/cli.mjs` |
| Searching 5,000 old chats re-read the index for each one | Index passed along. The scenario fell from 19 to 4 seconds, `src/vault.mjs` |

## Update, 31 December 2026: first run on a real Mac

Run on macOS (Darwin 27.0, Apple silicon) with Node 24.21 and invented data only. The tables below are from the first session and are kept as they were.

| Check | Result |
|---|---|
| Build | Identical, byte for byte, to the files that were handed over |
| Unit tests | 24 of 24, three of them new |
| `selftest` | 19 of 19, with OpenCode 2.0.18 installed. Codex skipped, not installed as a command |
| Awkward situations | Claude Code 13 of 13, Claude app 4 of 4, OpenCode 2.0.18 5 of 5. The Codex and OpenCode 1 ones were not run |
| Random histories | 1,000 of 1,000 of each kind |

It found two bugs, both fixed with a test: a folder inside the other one was not noticed behind a link (`trueDir` in `src/code.mjs`), and OpenCode 2.0.18 refused summarised sessions (`recent` in `src/targets/opencode-convert.mjs`).

The code was then pushed to https://github.com/abhishek305/session-ferry, public at the owner's choice. The first automatic run was green on Linux and macOS with Node 18.17 and 24. Windows with Node 18.17 failed, and that was a real bug: Node 18's recursive folder listing skips paths over about 260 characters on Windows, so files could be left out silently. `listAll` in `src/util.mjs` replaces it everywhere, and a test keeps the old call out of `src/`. With that fix, all six combinations of Linux, macOS and Windows with Node 18.17 and 24 are green (commit fb60354).

Still open: the `real tools` workflow has not run since these fixes, no live account has been used, and there is no release yet. "First tasks" below starts from step 2.

## Evidence

All data was invented. No test used a live account.

| Check | Linux | Windows stand-in | macOS stand-in |
|---|---|---|---|
| Unit tests | 21 of 21 (Node 18.17 to 24) | 21 of 21 on each of Node 18, 22 and 24 | 21 of 21 |
| `selftest`, repeated | 40 of 40 runs clean | 12 of 12 runs clean | 10 of 10 runs clean |
| Awkward situations | 43 of 43, with the real Codex and OpenCode | 15 of 15 (3 cannot run there) | 17 of 17 (1 cannot run there) |
| Real Claude Code, Codex and OpenCode, end to end | 18 of 18 | Not run | Not run |
| Random histories without any loss, each kind | 5,000 of 5,000 | 400 of 400 | 3,000 of 3,000 |
| Failure rate for such histories, 95% confidence | Below 0.06% | Below 0.75% | Below 0.10% |

There are three kinds of random history: between accounts, through the encrypted shared folder, and conversion to the other formats. The Windows conversion figure counts 300 histories (below 1.0%), because the first 100 used a weaker check.

The random campaign (`test/campaign.mjs`) invents histories, syncs them at random moments on two or three computers, and then looks for every message. The marks it looks for are independent of the tool's own checks. Breaking the merge and a converter on purpose made it fail, as it should.

**How to read the percentages.** When none of *n* random histories fails, statistics give 95% confidence that fewer than 3 in *n* would fail. That is true for histories like the invented ones, on the system the test ran on. It says nothing about a case the generator does not produce.

**What the stand-ins are.**

- *Windows:* the official Windows builds of Node, run in Wine on Linux. Paths, drive letters, file sharing rules and separators behave like Windows. Antivirus, OneDrive and the real PowerShell are not covered. Codex and OpenCode were not installed there.
- *macOS:* Linux told to act as a Mac, on a disk that ignores upper and lower case as a Mac's does. The Mac paths in the code run, but macOS itself does not. Privacy prompts, Gatekeeper and iCloud are not covered.

So there is **no measured figure for a real Mac or a real Windows computer yet.** The first run of the `test` workflow gives one, because it runs the same suites on real machines of both kinds.

## Known gaps

| Gap | Risk | How to close it |
|---|---|---|
| Never run on real macOS or Windows | Medium | First workflow run |
| OpenAI's live service may refuse past calls to tools it was not given, such as `Bash` | Medium | Continue one synced session in Codex with a live account |
| Real Claude export not tried. The format is unpublished | Medium | Import one and run `verify` |
| Real cloud folder not tried | Low to medium | Pair two computers through one |
| Extension not installed in a real Claude Desktop | Low to medium | Install the `.mcpb` and ask about an old chat |
| The other tools change formats without notice | Certain over time | The weekly `real tools` workflow |

These limits come from other companies' products and cannot be fixed here:

- Claude app chats do not appear in the new account's chat list.
- ChatGPT cannot import conversations, so it receives files.
- Sessions sent to Codex or OpenCode do not flow back to Claude.

## First tasks

In this order:

1. Follow "First push" in [MAINTAINING.md](MAINTAINING.md). Keep the repository private.
2. Open the Actions tab and read the `test` run. If macOS or Windows is red, reproduce it with a test, fix it, and note it in `CHANGELOG.md`. Timing limits and path handling are the likeliest causes.
3. Start the `real tools` workflow by hand.
4. Ask the owner to do the by-hand list in [docs/TESTING.md](docs/TESTING.md). It needs live accounts, so an agent cannot do it.
5. Put the real results in the table above.
6. Finish "Before making it public" in MAINTAINING.md, including the question of who owns the work.

## Looking after it

| When | What |
|---|---|
| Every change | `npm test`, `npm run build`, `node dist/sessionferry.cjs selftest` |
| Changes to merging or the shared folder | Also `npm run test:campaign -- 1000` and `npm run test:scenarios` |
| Changes to a converter | Also `npm run test:real` |
| Every Monday | Look at the `real tools` run. Red means a tool changed its format |
| Every month | Merge Dependabot updates. Check Anthropic's and OpenAI's help pages for a new official import |
| Every release | Steps in MAINTAINING.md. Update the tested versions |
| A report of a lost or changed message | Stop other work. Ask for `selftest` output, never for the session itself |

Ideas that were left out on purpose, and could come later: sync back from Codex and OpenCode, Gemini CLI and Cursor as destinations, a signed installer, and translations.

## Starting prompt for a new Claude session

```text
This repository is SessionFerry. Read HANDOFF.md, AGENTS.md and docs/ARCHITECTURE.md
before doing anything. Then run npm ci, npm test, npm run build and
node dist/sessionferry.cjs selftest, and tell me the results. Do not run the tool
against my real ~/.claude, ~/.codex or OpenCode folders. After that, continue with
"First tasks" in HANDOFF.md.
```
