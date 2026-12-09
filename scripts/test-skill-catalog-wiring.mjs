// 接线测试：技能层（叶）真的被 bridge.js 用上了——读盘在 src/skill-catalog.js，
// 选段在 core/skill-panel.js，这里只查**调用点**（模块行为见 test-skill-catalog.mjs）。
// 同 test-prompt-budget-wiring.mjs 的立场：验收要的是「改这里会变」，不是「模块躺在仓库里」。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const bridge = readFileSync(join(root, 'src', 'bridge.js'), 'utf8');
const persona = readFileSync(join(root, 'src', 'character-persona.js'), 'utf8');

const cases = [];
function check(name, fn) {
  try { fn(); cases.push([name, true, '']); } catch (e) { cases.push([name, false, e.message]); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

check('bridge.js 导入 loadSkillCatalog 与 selectSkills', () => {
  assert(/import\s*\{\s*loadSkillCatalog\s*\}\s*from\s*'\.\/skill-catalog\.js\?rev=/.test(bridge),
    "没找到 loadSkillCatalog 的 import（形如 { loadSkillCatalog } from './skill-catalog.js?rev=...'）");
  assert(/import\s*\{\s*selectSkills\s*\}\s*from\s*'\.\/skill-panel\.js\?rev=/.test(bridge),
    "没找到 selectSkills 的 import");
});

check('roleHintForMode 里按当前场景 (+ 会话) 取技能块', () => {
  assert(/const\s+skillsText\s*=\s*skillBlockForScene\(\s*sceneId\s*(?:,\s*key\s*)?\)/.test(bridge),
    '没找到 skillBlockForScene(sceneId[, key]) 调用');
});

check('话题上下文来自 recentChat（triggers 靠它命中）', () => {
  const m = bridge.match(/function\s+skillBlockForScene[\s\S]*?\n  \}/);
  assert(m, '没找到 skillBlockForScene 函数体');
  const body = m[0];
  assert(/recentChat\.get\(key\)/.test(body), '没从 recentChat 取最近几条对话当 context');
  assert(/selectSkills\(\{[^}]*\bcontext\b/.test(body), 'selectSkills 没拿到 context');
  assert(/话题命中/.test(body), '日志没标出「话题命中」的技能');
});

check('技能块收进 texts 并参与拼接', () => {
  const m = bridge.match(/const\s+texts\s*=\s*\{([^}]*)\}/);
  assert(m, '没找到 const texts = {...}');
  assert(/\bskills\s*:/.test(m[1]), 'texts 里缺 skills');
  assert(/const\s+joinBlocks\s*=\s*\(b\)\s*=>\s*\[[^\]]*\bb\.skills\b[^\]]*\]/.test(bridge),
    'joinBlocks 没把 skills 拼进去（写了也在提示词外面）');
});

check('默认关：没配 skillPanel.enabled=true 就连盘都不读', () => {
  const m = bridge.match(/function\s+skillBlockForScene[\s\S]*?\n  \}/);
  assert(m, '没找到 skillBlockForScene 函数体');
  const body = m[0];
  const gateAt = body.search(/raw\.enabled\s*!==\s*true/);
  assert(gateAt >= 0, '没找到 `if (raw.enabled !== true) return \'\';` 这道闸门');
  const readAt = body.search(/loadSkillCatalog\(/);
  assert(readAt >= 0, '函数体里没读盘');
  assert(gateAt < readAt, '闸门必须在读盘之前——关着不该有 IO');
});

check('能力清单存在，且按场景给出', () => {
  assert(/SKILL_CAPS_BY_SCENE\s*=\s*Object\.freeze/.test(bridge), '没有 SKILL_CAPS_BY_SCENE');
  for (const scene of ["'qq-group'", "'qq-private'", 'bili:', 'pet:']) {
    assert(bridge.includes(scene), `能力表缺场景 ${scene}`);
  }
  for (const cap of ['qq.send', 'qq.sticker', 'bili.comment', 'core.relation']) {
    assert(bridge.includes(`'${cap}'`), `能力表缺 ${cap}`);
  }
});

check('选段结果会记日志（不然不知道她今天为什么这么做）', () => {
  assert(/\[skill-panel\]/.test(bridge), '日志里没有 [skill-panel] 标记');
  assert(/picked\.used\.map\(/.test(bridge), '日志没列出选中的技能 id');
});

check('角色层交出 skillsDir（读盘入口）', () => {
  assert(/skillsDir:\s*p\.skillsDir/.test(persona), 'activePersonaLayers 没交出 skillsDir');
});

check('预算口径映射：配置的 maxTextChars 必须传给 core 的 maxChars', () => {
  // 名字不同是历史（宿主叫 maxTextChars、core 叫 maxChars），裸传 config: raw 会让
  // normalizeSkillConfig 静默回落 1200 —— 配了 3000 也一直按 1200 选（真机抓到：只用 1193 字）。
  assert(/maxChars:\s*raw\.maxChars\s*\?\?\s*raw\.maxTextChars/.test(bridge),
    '没找到 maxChars ← raw.maxChars ?? raw.maxTextChars 的映射');
  assert(/selectSkills\(\{ scene, capabilities, catalog, config: panelCfg, context \}\)/.test(bridge),
    'selectSkills 没吃到映射后的 panelCfg');
});

let failed = 0;
for (const [name, ok, msg] of cases) {
  if (ok) console.log(`✅ ${name}`);
  else { failed++; console.log(`❌ ${name}\n   ${msg}`); }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
if (failed) process.exit(1);
