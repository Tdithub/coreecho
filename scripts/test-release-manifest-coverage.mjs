import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'release-manifest.mjs');
const scriptSource = fs.readFileSync(script, 'utf8');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-manifest-coverage-'));
const repo = path.join(temp, 'repo');
fs.mkdirSync(path.join(repo, 'plugins', 'coreecho', 'lib'), { recursive: true });
fs.mkdirSync(path.join(repo, 'core'), { recursive: true });
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
fs.mkdirSync(path.join(repo, 'release'), { recursive: true });

function git(args, options = {}) {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
function write(rel, text) {
  const file = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function runVerify() {
  const fixtureScript = path.join(temp, 'release-manifest-fixture.mjs');
  fs.writeFileSync(fixtureScript, scriptSource.replace(
    "const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\\/([A-Za-z]:)/, '$1')), '..');",
    `const root = ${JSON.stringify(repo)};`,
  ));
  return spawnSync(process.execPath, [fixtureScript, '--verify-ref', 'HEAD'], { cwd: repo, encoding: 'utf8' });
}
function commit() {
  git(['add', '.']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture']);
}

try {
  git(['init', '-q']);
  write('package.json', '{"version":"0.0.0-test"}\n');
  write('plugins/coreecho/lib/index.js', "import { ok } from '../../../core/index.js?rev=test';\nexport { value } from '../../../src/value.js';\n");
  write('core/index.js', 'export const ok = true;\n');
  write('src/value.js', 'export const value = true;\n');
  const entries = ['package.json', 'plugins/coreecho/lib/index.js', 'core/index.js', 'src/value.js'];
  const files = Object.fromEntries(entries.filter((rel) => rel !== 'core/index.js' && rel !== 'src/value.js').map((rel) => [rel, '0'.repeat(64)]));
  write('release/install-manifest.json', `${JSON.stringify({ schemaVersion: 1, version: '0.0.0-test', files }, null, 2)}\n`);
  commit();

  const missing = runVerify();
  assert.notEqual(missing.status, 0, 'invalid reference coverage must fail');
  assert.equal(missing.status, 1, 'the coverage check should fail for the isolated fixture repo');
  assert.match(missing.stdout + missing.stderr, /引用未覆盖：core\/index\.js/);
  assert.match(missing.stdout + missing.stderr, /引用未覆盖：src\/value\.js/);

  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'release', 'install-manifest.json'), 'utf8'));
  const crypto = await import('node:crypto');
  for (const rel of ['package.json', 'plugins/coreecho/lib/index.js', 'core/index.js', 'src/value.js']) {
    manifest.files[rel] = crypto.createHash('sha256').update(fs.readFileSync(path.join(repo, ...rel.split('/')))).digest('hex');
  }
  write('release/install-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  commit();
  const covered = runVerify();
  assert.equal(covered.status, 0, covered.stdout || covered.stderr);
  assert.match(covered.stdout, /清单与该 ref 的内容逐字节一致/);
  console.log('release-manifest referenced coverage tests OK');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
