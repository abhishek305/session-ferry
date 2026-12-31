# Maintaining SessionFerry

For whoever looks after the project next. For the history, the decisions and the open points, read [HANDOFF.md](HANDOFF.md) first.

## Where it lives

`https://github.com/abhishek305/session-ferry`, public since 31 December 2026. The owner chose to publish before every check below was done, so finish what is open.

- [x] The **test** workflow is green on macOS, Windows and Linux (31 December 2026, commit fb60354).
- [ ] The **real tools** workflow is green. Start it by hand from the Actions tab.
- [ ] The by-hand list in [docs/TESTING.md](docs/TESTING.md) is done with real accounts.
- [ ] Security settings: private vulnerability reporting, Dependabot alerts, secret scanning and push protection are on. `SECURITY.md` sends people to private reporting, so that one comes first.
- [ ] Branches: `main` is protected, with a pull request and the `test` checks required.
- [ ] Actions: the default token is read-only.
- [ ] About: a description and topics such as `claude-code`, `codex`, `opencode`, `session`, `migration`.

Only the owner can change settings on GitHub.

## Release

1. Set the same version in `package.json`, `manifest.json` and `src/util.mjs`. The build stops if they differ.
2. Move the notes under "Unreleased" in `CHANGELOG.md` to the new version.
3. Commit, then tag and push:

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

After the first release, add the download as the short way to start in `README.md` and `docs/GUIDE.md`. Until then they build from source, because there is nothing to download.

The **release** workflow tests on all three systems, builds, and publishes both files with checksums. Builds are reproducible: the same source gives identical files.

To offer `npx sessionferry`, run `npm ci` and then `npm publish` from a clean checkout. The name was free on 30 December 2026. Use two-factor authentication on the npm account.

## Keeping up with other tools

Codex, OpenCode and Claude Code change their formats without notice. The **real tools** workflow installs their newest versions every Monday and fails if a synced session no longer resumes with its full history. When it does:

1. Run `LAB_LATEST=1 npm run test:real` locally.
2. Find what changed and update the converter and `docs/FORMATS.md`.
3. Update the tested versions in `test/real.mjs` and release.

## Support

Ask reporters for `selftest` output, never for session files. Treat any report of lost or changed messages as the top priority.
