// [localpatch:rev-merge-driver] 只消解「仅差 rev」的冲突；实质冲突必须保留。
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRevConflicts } from './rev-merge-driver.mjs';

const block = (ours, theirs) => `<<<<<<< HEAD\n${ours}=======\n${theirs}>>>>>>> abc1234 (msg)\n`;

test('只差 rev：自动消解，取 ours，计数正确', () => {
  const text = `line0\n${block(
    "import a from './x.js?rev=20261211-v8';\nimport b from './y.js?rev=20261211-v8';\n",
    "import a from './x.js?rev=20261211-v9';\nimport b from './y.js?rev=20261211-v9';\n",
  )}line9\n`;
  const r = resolveRevConflicts(text, 'ours');
  assert.equal(r.resolved, 1);
  assert.equal(r.left, 0);
  assert.match(r.text, /rev=20261211-v8/, '取 ours 的 rev');
  assert.equal(r.text.includes('<<<<<<<'), false, '不留冲突标记');
  assert.ok(r.text.startsWith('line0'));
  assert.ok(r.text.includes('line9'));
});

test('取 theirs 也没问题', () => {
  const r = resolveRevConflicts(block("a?rev=v1\n", "a?rev=v2\n"), 'theirs');
  assert.match(r.text, /\?rev=v2/);
});

test('实质冲突（rev 之外还有改动）必须保留标记', () => {
  const r = resolveRevConflicts(block("import a from './x.js?rev=v1';\n", "import a from './x.js?rev=v2';\nexport const NEW = 1;\n"));
  assert.equal(r.resolved, 0);
  assert.equal(r.left, 1);
  assert.ok(r.text.includes('<<<<<<<'), '交给人判断');
  assert.ok(r.text.includes('export const NEW'), '不吞对方的新代码');
});

test('一处 rev 冲突 + 一处实质冲突：各处理各的', () => {
  const text = block("x?rev=v1\n", "x?rev=v2\n") + 'mid\n' + block("y\n", "z\n");
  const r = resolveRevConflicts(text);
  assert.equal(r.resolved, 1);
  assert.equal(r.left, 1);
});

test('无冲突的文本原样返回', () => {
  const plain = "import a from './x.js?rev=v9';\n";
  const r = resolveRevConflicts(plain);
  assert.equal(r.text, plain);
  assert.equal(r.resolved, 0);
  assert.equal(r.left, 0);
});
