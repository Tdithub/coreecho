// 配置读取入口的单测：**BOM 必须被容忍**，解析失败必须抛出可读错误。
// 对应 2026-12-07 事故：PowerShell 5.1 `Set-Content -Encoding UTF8` 写 BOM →
// 桥接 `readUnifiedMemorySettings()` 静默退回默认值 → 「改了配置没反应」。
import assert from 'node:assert/strict';
import { parseConfigText } from '../src/bridge/config-read.js';

let passed = 0;
function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}\n    ${error?.message || error}`);
    process.exitCode = 1;
  }
}

console.log('config-read');

ok('普通 JSON 能解析', () => {
  const v = parseConfigText('{"a":1,"b":{"c":[1,2]}}');
  assert.equal(v.b.c.length, 2);
});

ok('带 BOM 的 JSON 也能解析（PowerShell 5.1 的默认产物）', () => {
  const bom = '\uFEFF{"memoryCard":{"cognition":{"shadow":false}}}';
  const v = parseConfigText(bom);
  assert.equal(v.memoryCard.cognition.shadow, false);
});

ok('BOM 只在开头剥一次，正文里的同类字符不处理', () => {
  const v = parseConfigText('\uFEFF{"t":"\uFEFFinner"}');
  assert.equal(v.t, '\uFEFFinner');
});

ok('非法 JSON 抛错并带上文件名', () => {
  assert.throws(() => parseConfigText('{oops}', { file: '/x/config.json' }), (error) => {
    assert.match(String(error.message), /\/x\/config\.json/);
    assert.match(String(error.message), /不是合法 JSON/);
    return true;
  });
});

ok('空串抛错（不允许静默返回默认值）', () => {
  assert.throws(() => parseConfigText(''));
});

ok('null / undefined 也抛错', () => {
  assert.throws(() => parseConfigText(null));
  assert.throws(() => parseConfigText(undefined));
});

if (process.exitCode !== 1) console.log(`config-read: ${passed}/6 通过`);
