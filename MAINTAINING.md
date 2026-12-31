# Maintaining SessionFerry

For whoever looks after the project next. For the history, the decisions and the open points, read [HANDOFF.md](HANDOFF.md) first.

## First push

```bash
cd sessionferry
git init -b main
git add .
git commit -m "SessionFerry 1.0.0"
git remote add origin https://github.com/OWNER/REPO.git
git push -u origin main
```

Keep the repository **private** until the steps below are done.

## Before making it public

- [ ] The **test** workflow is green on macOS, Windows and Linux. This is the first run on real Mac and Windows computers, so expect to fix something.
- [ ] The **real tools** workflow is green. Start it by hand from the Actions tab.
- [ ] The by-hand list in [docs/TESTING.md](docs/TESTING.md) is done with real accounts.
- [ ] You have the right to publish it. If you built it with an employer's time, accounts or equipment, get their written agreement first.
- [ ] Add `repository`, `homepage` and `bugs` to `package.json`.
- [ ] Decide whose name goes in `LICENSE`. "SessionFerry contributors" is valid as it is.

Then make it public, and in **Settings**:

- [ ] Security: turn on private vulnerability reporting, Dependabot alerts, secret scanning and push protection.
- [ ] Branches: protect `main`. Require a pull request and the `test` checks.
- [ ] Actions: set the default token to read-only.
- [ ] About: add a description and topics such as `claude-code`, `codex`, `opencode`, `session`, `migration`.

## Release

1. Set the same version in `package.json`, `manifest.json` and `src/util.mjs`. The build stops if they differ.
2. Move the notes under "Unreleased" in `CHANGELOG.md` to the new version.
3. Commit, then tag and push:

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

The **release** workflow tests on all three systems, builds, and publishes both files with checksums. Builds are reproducible: the same source gives identical files.

To offer `npx sessionferry`, run `npm ci` and then `npm publish` from a clean checkout. The name was free on 30 December 2026. Use two-factor authentication on the npm account.

## Keeping up with other tools

Codex, OpenCode and Claude Code change their formats without notice. The **real tools** workflow installs their newest versions every Monday and fails if a synced session no longer resumes with its full history. When it does:

1. Run `LAB_LATEST=1 npm run test:real` locally.
2. Find what changed and update the converter and `docs/FORMATS.md`.
3. Update the tested versions in `test/real.mjs` and release.

## Support

Ask reporters for `selftest` output, never for session files. Treat any report of lost or changed messages as the top priority.
