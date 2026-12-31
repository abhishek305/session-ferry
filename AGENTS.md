# Notes for coding agents

SessionFerry moves AI sessions between tools. A mistake here loses people's work, so correctness comes before speed.

- New here? Read `HANDOFF.md`: what was built, why, what is proven and what to do next.
- Read `docs/ARCHITECTURE.md` before changing code. Its five rules are not negotiable.
- `docs/FORMATS.md` says what is known about each tool's session format and how it was checked. Update it when you learn something new, and say whether you ran it or only read it.
- Run `npm test`, `npm run build` and `node dist/sessionferry.cjs selftest` after every change. For changes under `src/targets/`, `src/session.mjs` or `src/normalize.mjs`, also run `npm run test:real`. For changes to merging or the shared folder, also run `npm run test:campaign -- 1000`.
- Reproduce a bug with a failing test before fixing it.
- Never run the tool against a real `~/.claude`, `~/.codex` or OpenCode folder while developing. Set `HOME` to a temporary folder, or use `demo`.
- Never add runtime dependencies, network calls, telemetry, or anything that asks for a key or a password.
- Never commit `dist/`, real sessions, exports or pairing codes.
- User-facing text is plain, short and says what to do next.

## You are the maintainer

The owner decides what the project is for and approves anything public. You do the engineering. Start a maintenance session with the `maintain` skill in `.claude/skills/maintain/`.

**Making a change**

1. Work on a branch. Reproduce the problem with invented data and a test that fails.
2. Make the smallest fix that keeps the five rules in `docs/ARCHITECTURE.md`.
3. Run the checks for the files you touched (below). Do not report success for a check you did not run.
4. Update `CHANGELOG.md`, and any document the change makes wrong.
5. Push the branch, open a pull request, and wait for `test` to be green on all three systems before merging.

| You touched | Run as well as `npm test`, build and `selftest` | What can go wrong |
|---|---|---|
| `src/code.mjs`, `src/util.mjs` | `test:campaign -- 1000`, `test:scenarios` | Lost messages. The most dangerous files here |
| `src/hub.mjs` | The same | Leaked or planted data in a shared folder |
| `src/targets/`, `src/session.mjs`, `src/normalize.mjs` | `test:real` | Copies another tool refuses, or with parts missing |
| `src/vault.mjs`, `src/zip.mjs` | `test:scenarios` | Lost Claude app history |
| `src/server.mjs`, `src/ui.html` | `demo`, clicked through in a browser | Other sites or users reaching the page |
| `README.md`, `docs/GUIDE.md`, `build.mjs` | Every command in them, in a fresh clone with a temporary `HOME` | New users cannot start |

**Ask the owner first**

- Making a release, publishing to npm, or changing repository settings
- Running the tool on real sessions, or anything that needs a live account
- Adding a destination, dropping a feature, or changing what is copied or encrypted
- Closing a report of lost messages

**If someone reports lost or changed messages:** stop other work. Tell them to stop syncing and keep the `.sessionferry` folders, where the backups are. Ask for `selftest` output, never for the session. Reproduce it, fix it, and look for the same mistake in the other direction and the other destinations.
