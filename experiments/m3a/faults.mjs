import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';

const faults = [
  ['S01', 'enabled !== true', 'false', 'OFF_IS_INERT'],
  ['S02', 'model.express(context, ...cutoff)', '[]', 'GROUP_POSITIVE'],
  ['S03', 'model.recallOrder(context.person, ...cutoff)', '[]', 'PERSON_ORDER'],
];

// --import 在测试模块加载前注册同步钩子；每个子进程只改自己的内存副本。
const selected = new URL(import.meta.url).searchParams.get('fault');
if (selected) {
  const [, match, replacement] = faults.find(([id]) => id === selected);
  const target = new URL('./shadow.mjs', import.meta.url).href;
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== target) return loaded;
      const source = Buffer.from(loaded.source).toString('utf8');
      assert.equal(source.split(match).length, 2, `${selected}: expected one ${match}`);
      process.stderr.write(`INJECTED ${selected}\n`);
      return { ...loaded, source: source.replace(match, replacement) };
    },
  });
} else {
  const baseline = run();
  for (const [id] of faults) {
    assert.match(baseline, new RegExp(`^ok \\d+ - .*${id}`, 'm'));
  }
  for (const [id, , , signature] of faults) {
    const tap = run(id);
    assert.match(tap, /^# tests 1$/m);
    assert.match(tap, /^# fail 1$/m);
    assert.match(tap, new RegExp(`^not ok \\d+ - .*${id}`, 'm'));
    assert.match(tap, /^  code: 'ERR_ASSERTION'$/m);
    // 只查 TAP 的错误消息，不把用例标题或堆栈中出现的标志算作命中。
    const message = tap.match(/^  error: (.*(?:\n    .*)*)/m)?.[1] ?? '';
    assert.ok(message.includes(signature), `${id}: expected ${signature}\n${tap}`);
    console.log(`DETECTED ${id} | ${signature}`);
  }
}

function run(id) {
  const args = ['--test', '--test-reporter=tap'];
  if (id) args.push(`--import=${import.meta.url}?fault=${id}`, `--test-name-pattern=${id}`);
  const result = spawnSync(process.execPath, [...args, 'shadow.test.mjs'], {
    cwd: import.meta.dirname, encoding: 'utf8', timeout: 20000,
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, id ? 1 : 0, `${id ?? 'baseline'}\n${output}`);
  if (id) assert.equal(output.split(`INJECTED ${id}`).length, 2, output);
  for (const counter of ['skipped', 'todo', 'cancelled']) {
    assert.match(result.stdout, new RegExp(`^# ${counter} 0$`, 'm'));
  }
  return result.stdout;
}
