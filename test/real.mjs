// Installs the real tools into .lab/ and runs the end-to-end and scenario tests against them.
// LAB_LATEST=1 uses the newest versions instead of the ones below.
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const TESTED = { claude: '@anthropic-ai/claude-code@2.1.358', codex: '@openai/codex@0.180.0', oc1: 'opencode-ai@1.19.6', oc2: '@opencode/cli@2.7.0' };
const env = { ...process.env }, latest = !!process.env.LAB_LATEST; let bad = 0;
for (const [k, spec] of Object.entries(TESTED)) {
  // OpenCode 1 is a finished line, so it stays at its tested version.
  const d = path.resolve('.lab', k + (latest ? '-latest' : '')), want = latest && k !== 'oc1' ? spec.replace(/@[^@]+$/, '@latest') : spec; fs.mkdirSync(d, { recursive: true });
  if (!fs.existsSync(d + '/package.json')) fs.writeFileSync(d + '/package.json', '{"private":true}');
  console.log(`Installing ${want}`); const r = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--silent', want], { cwd: d, stdio: 'inherit' }); if (r.status) { console.error(`Could not install ${want}`); process.exit(1); }
  env[{ claude: 'CLAUDE_BIN', codex: 'CODEX_BIN', oc1: 'OC1_BIN', oc2: 'OC2_BIN' }[k]] = path.join(d, 'node_modules/.bin');
}
if (!fs.existsSync('dist/sessionferry.cjs')) spawnSync('npm', ['run', 'build'], { stdio: 'inherit' });
for (const f of ['test/e2e.mjs', 'test/scenarios.mjs']) { console.log(`\n${f}`); if (spawnSync(process.execPath, [f], { env, stdio: 'inherit' }).status) bad++; }
process.exit(bad ? 1 : 0);
