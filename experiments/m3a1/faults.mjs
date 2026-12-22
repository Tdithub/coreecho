import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';

const faults = [
  ['A101', 'text: item.text', "text: 'WRONG'", 'EXACT_OUTPUT'],
  ['A104', 'tickets.delete(ticket);', 'void ticket;', 'ONCE_ONLY'],
  ['A105', 'now < grant.expires', 'now <= grant.expires', 'AT_EXPIRY'],
  ['A107', 'epoch !== state.epoch', 'false', 'SWITCH_OFF'],
];

// --import 在测试加载前注册钩子，仅替换当前子进程中目标模块的源码。
const selected = new URL(import.meta.url).searchParams.get('fault');
if (selected) {
  const [, match, replacement] = faults.find(([id]) => id === selected);
  const target = new URL('./project.mjs', import.meta.url).href;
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
  const passed = [...baseline.matchAll(/^ok \d+ - (.+)$/gm)].map(m => m[1]);
  for (const [id, , , signature] of faults) {
    const pattern = `\\b${id}\\b`;
    const targets = passed.filter(name => new RegExp(pattern).test(name));
    assert.equal(targets.length, 1, `${id}: expected one passing baseline test\n${baseline}`);

    const tap = run(id, pattern);
    assert.match(tap, /^# tests 1$/m);
    assert.match(tap, /^# pass 0$/m);
    assert.deepEqual([...tap.matchAll(/^not ok \d+ - (.+)$/gm)].map(m => m[1]), targets, tap);
    assert.match(tap, /^  failureType: 'testCodeFailure'$/m);
    assert.match(tap, /^  code: 'ERR_ASSERTION'$/m);
    // TAP 单行消息或多行块的首行必须精确匹配；不搜索差异、标题或堆栈。
    const message = tap.match(/^  error: (?:'([^'\n]*)'|\|[-+]?\n    (.*))$/m);
    assert.equal(message?.[1] ?? message?.[2], signature, `${id}: expected ${signature}\n${tap}`);
    console.log(`DETECTED ${id} | ${signature}`);
  }
}

function run(id, pattern) {
  const args = ['--test', '--test-reporter=tap'];
  if (id) args.push(`--import=${import.meta.url}?fault=${id}`, `--test-name-pattern=${pattern}`);
  const result = spawnSync(process.execPath, [...args, 'project.test.mjs'], {
    cwd: import.meta.dirname, encoding: 'utf8', timeout: 20000,
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, id ? 1 : 0, `${id ?? 'baseline'}\n${output}`);
  if (id) assert.equal(output.split(`INJECTED ${id}`).length, 2, output);
  assert.match(result.stdout, new RegExp(`^# fail ${id ? 1 : 0}$`, 'm'));
  for (const counter of ['skipped', 'todo', 'cancelled']) {
    assert.match(result.stdout, new RegExp(`^# ${counter} 0$`, 'm'));
  }
  return result.stdout;
}
