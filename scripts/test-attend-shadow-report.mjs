// 影子统计脚本的回归测试（2026-12-05 路径漂移事故后补）。
// 事故：surfcore → coreecho 搬家后，脚本还把 STATE 写死成 ~/.dsh/surfcore/state，
// 而真实影子文件在 <repo>/state/attend-shadow.jsonl —— 每天静默输出“还没有影子数据”，
// 报告从没真正跑过（日志里连续多天同一行，没人发现）。
// 钉住三件事：① 夹具上统计条数/分歧正确；② --tail 只算末尾 N 条；③ 传了不存在的 --file 会回落候选路径，不静默空转。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'attend-shadow-report.mjs');
const realState = path.join(ROOT, 'state', 'attend-shadow.jsonl');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  [ok] ${name}`);
  } else {
    fail += 1;
    console.log(`  [FAIL] ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

const run = (args) => {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return { code: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
  }
};

const tmp = mkdtempSync(path.join(os.tmpdir(), 'attend-shadow-test-'));
const fixture = path.join(tmp, 'attend-shadow.jsonl');
const rows = [
  { at: '2026-12-01T00:00:01Z', key: 'group:1', reason: 'backlog', p: 0.1, verdict: 'quiet', actual: { blocked: false } },
  { at: '2026-12-01T00:00:02Z', key: 'private:2', reason: 'private', p: 0.9, verdict: 'act', actual: { blocked: false } },
  { at: '2026-12-01T00:00:03Z', key: 'group:1', reason: 'atMention', p: 0.7, verdict: 'act', actual: { blocked: true, blockReason: 'gap' } },
];
writeFileSync(fixture, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');

console.log('影子统计：夹具统计');
const full = run(['--file', fixture]);
ok('退出码 0', full.code === 0, `code=${full.code} ${full.stderr.slice(0, 300)}`);
ok('总记录 3', full.stdout.includes('总记录：3'), full.stdout.split('\n')[0] ?? '');
ok('建议 act=2 quiet=1', /建议：act=2\s+maybe=0\s+quiet=1/.test(full.stdout), '');
ok('实际被拦 1', full.stdout.includes('实际被拦：1'), '');
ok('分歧 A 一条（建议醒但被拦）', full.stdout.includes('分歧 A（建议醒但被拦）：1 条'), '');
ok('打印体量', /体量：[\d.]+ KB/.test(full.stdout), '');

console.log('影子统计：--tail');
const tail = run(['--file', fixture, '--tail', '1']);
ok('只算末 1 条', tail.stdout.includes('本次统计：1（末 1 条）'), tail.stdout.split('\n')[2] ?? '');
ok('末 1 条正好是“建议醒但被拦”', tail.stdout.includes('分歧 A（建议醒但被拦）：1 条') && tail.stdout.includes('分歧 B（建议静默但放行）：0 条'), '');

console.log('影子统计：不存在的 --file 回落到候选路径');
const fallback = run(['--file', path.join(tmp, 'nope.jsonl')]);
if (existsSync(realState)) {
  ok('回落到仓库 state 且仍出报告', fallback.code === 0 && fallback.stdout.includes(realState), fallback.stdout.split('\n')[0] ?? '');
} else {
  ok('没有影子文件时 fail 可见且退出码 2', fallback.code === 2 && fallback.stderr.includes('[fail]') && fallback.stderr.includes('[hint]'), `code=${fallback.code}`);
}

rmSync(tmp, { recursive: true, force: true });

if (fail) {
  console.error(`\n失败 ${fail} 条`);
  process.exit(1);
}
console.log(`\n通过 ${pass} 条`);
