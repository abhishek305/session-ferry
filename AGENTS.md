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
