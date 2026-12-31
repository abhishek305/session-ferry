# Contributing

Thank you for helping. Bug reports from real computers are the most useful thing you can send.

## Report a problem

Run `node sessionferry.cjs selftest` and include its output. **Do not attach real session files:** they can contain secrets. Describe the shape of the problem or make a small invented example.

Security problems go through the **Security** tab, not a public issue. See [SECURITY.md](SECURITY.md).

## Change the code

```bash
npm install
npm test
npm run build
node dist/sessionferry.cjs selftest
```

For changes to Codex, OpenCode or session reading, also run `npm run test:real`.

- Read the five rules in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). A change that breaks one will not be merged.
- Every bug fix needs a test that failed before it.
- Add no runtime dependencies.
- Use only invented data in tests.
- Write messages for people: say what happened and what to do next.

By contributing, you agree that your work is released under the [MIT licence](LICENSE). Please follow the [code of conduct](CODE_OF_CONDUCT.md).
