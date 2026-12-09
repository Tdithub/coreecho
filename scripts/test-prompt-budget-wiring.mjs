// 接线测试：prompt-budget 真的被 bridge.js 用上了（不是「模块 + 单测躺在仓库里」）。
// 设计稿验收 T1 要的是「改这里会变」，所以这里查的是**调用点**，不是模块本身
// （模块自身的行为在 test-prompt-budget.mjs 里）。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const bridge = readFileSync(join(root, 'src', 'bridge.js'), 'utf8');

const cases = [];
function check(name, fn) {
  try { fn(); cases.push([name, true, '']); } catch (e) { cases.push([name, false, e.message]); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

check('bridge.js 从壳导入 applyPromptBudget', () => {
  assert(/import\s*\{[^}]*\bapplyPromptBudget\b[^}]*\}\s*from\s*'\.\/prompt-budget\.js\?rev=/.test(bridge),
    "没找到 applyPromptBudget 的 import（形如 { applyPromptBudget } from './prompt-budget.js?rev=...'）");
});

check('roleHintForMode 里真的调用了它', () => {
  assert(/applyPromptBudget\(\s*texts\s*,\s*budgetCfg\s*\)/.test(bridge),
    '没找到 applyPromptBudget(texts, budgetCfg) 调用');
});

check('六块文本按 id 收进 texts（self/persona/misc/skills/tools/memory）', () => {
  const m = bridge.match(/const\s+texts\s*=\s*\{([^}]*)\}/);
  assert(m, '没找到 const texts = {...}');
  for (const id of ['self', 'persona', 'misc', 'skills', 'tools', 'memory']) {
    assert(new RegExp(`\\b${id}\\s*:`).test(m[1]), `texts 里缺 ${id}`);
  }
});

check('注入顺序：她自己的字（self）排在我给的设定（persona）前面', () => {
  // joinBlocks 的数组顺序就是注入顺序（交接单 2026-12-09 §1.4）
  const jb = bridge.match(/const\s+joinBlocks\s*=\s*\(b\)\s*=>\s*\[([^\]]*)\]/);
  assert(jb, '没找到 joinBlocks 的块顺序');
  const order = jb[1].split(',').map((s) => s.trim());
  const iSelf = order.indexOf('b.self');
  const iPersona = order.indexOf('b.persona');
  assert(iSelf >= 0 && iPersona >= 0, `joinBlocks 里缺 b.self 或 b.persona：${order.join(' ')}`);
  assert(iSelf < iPersona, `self 应排在 persona 之前，实际顺序 ${order.join(' ')}`);
  // 认知卡不能又混回 misc —— 那样会在同一张纸条上出现两次
  assert(!/miscText\s*=\s*\([^;]*selfPromptLine\(\)/.test(bridge), 'miscText 里又混进了 selfPromptLine()');
});

check('默认关：没配 promptBudget.enabled=true 时输出与改造前一致', () => {
  // 判据必须是「!== true 就原样拼」，不能写成 `if (!budgetCfg.enabled)` 之类的模糊判断
  assert(/budgetCfg\.enabled\s*!==\s*true\s*\)\s*return\s+joinBlocks\(texts\)/.test(bridge),
    '没找到 `if (budgetCfg.enabled !== true) return joinBlocks(texts);`——默认关这条闸门丢了');
});

check('旧的一次性模板串拼接已消失（防止两套逻辑并存）', () => {
  assert(!/const\s+prompt\s*=\s*roleHint\s*\+\s*adminPromptLine/.test(bridge),
    '旧的模板串拼接还在');
});

check('被压的块会记日志（不然出问题只能猜）', () => {
  // filter 里带箭头函数的括号，不能只用 [^)]* 卡
  assert(/budgeted\.stats\.filter\([\s\S]{0,80}?\.capped/.test(bridge), '没有对 capped 块做统计');
  assert(/\[prompt-budget\]/.test(bridge), '日志里没有 [prompt-budget] 标记');
});

let failed = 0;
for (const [name, ok, msg] of cases) {
  if (ok) console.log(`✅ ${name}`);
  else { failed++; console.log(`❌ ${name}\n   ${msg}`); }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
if (failed) process.exit(1);
