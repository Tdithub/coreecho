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

check('五块文本按 id 收进 texts（persona/misc/skills/tools/memory；self 已于 2026-12-09 撤）', () => {
  const m = bridge.match(/const\s+texts\s*=\s*\{([^}]*)\}/);
  assert(m, '没找到 const texts = {...}');
  for (const id of ['persona', 'misc', 'skills', 'tools', 'memory']) {
    assert(new RegExp(`\\b${id}\\s*:`).test(m[1]), `texts 里缺 ${id}`);
  }
});

check('认知卡（self）已撤出注入：没有 b.self，也没有再读 selfPromptLine', () => {
  // 2026-12-09 m04821：用户判定 self.md 与日记+认知模型重复 → 撤。这条 check 守着它别被再接线回来。
  const jb = bridge.match(/const\s+joinBlocks\s*=\s*\(b\)\s*=>\s*\[([^\]]*)\]/);
  assert(jb, '没找到 joinBlocks 的块顺序');
  const order = jb[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert(!order.includes('b.self'), `joinBlocks 里又有 b.self 了：${order.join(' ')}`);
  assert(!/selfPromptLine\(/.test(bridge), 'bridge 里又出现 selfPromptLine() 调用');
  assert(/b\.persona.*b\.misc/.test(order.join(',')), 'persona 应在 misc 前');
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
