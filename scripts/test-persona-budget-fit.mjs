/**
 * scripts/test-persona-budget-fit.mjs — 人格卡必须装得进 persona 预算档（2026-12-10）。
 *
 * 为什么单开一条：`promptBudget.blocks.persona.max` 默认 3000，是「开了预算之后的第一刀」。
 * 超了**不会报错**，只会把她的人格的尾部静默切掉——正是 #168 那类「失败发生在注入文本里、
 * 日志里一个字都没有」。实机 2056 字，离 3000 只剩 ~944 字余量：哪天人格卡长胖，
 * 表现会是「她好像少了点什么」，而不是一条红。
 *
 * 这里断言的是「当前角色包的人格卡，按当前注入模式，装得进上限」，并打印余量。
 * 没有角色包的机器（CI/别人的 clone）会 skip，而不是假装通过。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { normalizePromptBudgetConfig } from '../src/prompt-budget.js';
import { characterPaths, readCurrentCharacter } from '../src/character-persona.js';

/** 读实机配置（读不到就当空——这里只做上限核对，不参与任何判据）。 */
function readCfg() {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
  if (!home) return {};
  try {
    return JSON.parse(fs.readFileSync(path.join(home, '.dsh', 'coreecho', 'config.json'), 'utf8'));
  } catch { return {}; }
}

/** 当前注入模式用哪份人格卡：split 用 persona.md，full 用 persona.full.md（缺失回落 persona.md）。 */
function activePersonaSource() {
  const cur = readCurrentCharacter();
  if (!cur?.id) return null;
  const paths = characterPaths(cur.id);
  const mode = readCfg()?.persona?.mode === 'split' ? 'split' : 'full';
  const file = mode === 'full' ? (paths.personaFull || paths.persona) : paths.persona;
  if (!file || !fs.existsSync(file)) return null;
  return { mode, file, raw: fs.readFileSync(file, 'utf8') };
}

/** 判据本体：抽出来才能自检「它真的会红」，而不是只相信一个恒绿的断言。 */
function assertFits(chars, max, label) {
  assert.ok(
    chars <= max,
    `${label} ${chars} 字 > 上限 ${max}：会被截到 ${max} 字`
    + `（砍掉 ${chars - max} 字，约 ${Math.round((1 - max / chars) * 100)}%，且切在任意字符处）`,
  );
}

test('人格卡装得进 persona 预算上限（超了会被静默切尾）', (t) => {
  const src = activePersonaSource();
  if (!src) { t.skip('这台机器上没有当前角色包 → 无从核对人格卡长度'); return; }
  const cfg = readCfg();
  const max = normalizePromptBudgetConfig(cfg.promptBudget ?? {}).blocks.persona.max;
  const chars = src.raw.length; // 注入用的是原文长度（不 trim，取保守值）
  const headroom = max - chars;
  console.log(`[persona-fit] 模式=${src.mode} 文件=${path.basename(src.file)} 字数=${chars} 上限=${max} 余量=${headroom}`);
  assertFits(chars, max, '人格卡');
});

test('人格卡也不超过 role.maxInjectChars（注入前那道先截的闸）', (t) => {
  const src = activePersonaSource();
  if (!src) { t.skip('这台机器上没有当前角色包 → 无从核对人格卡长度'); return; }
  const cfg = readCfg();
  const raw = Number(cfg?.role?.maxInjectChars);
  const cap = Number.isFinite(raw) ? Math.min(20000, Math.max(1000, Math.round(raw))) : 6000;
  const chars = src.raw.length;
  assert.ok(
    chars <= cap,
    `人格卡 ${chars} 字 > role.maxInjectChars ${cap}：注入前就会被截（与预算档无关，更早一道）`,
  );
});

test('预算档的 persona.max 不是「刚好够用」——留了余量（低于 90% 占用）', (t) => {
  const src = activePersonaSource();
  if (!src) { t.skip('没有角色包 → 跳过余量观察'); return; }
  const max = normalizePromptBudgetConfig(readCfg().promptBudget ?? {}).blocks.persona.max;
  const ratio = src.raw.length / max;
  // 这条不拦人，只在「快顶到上限」时喊一声：余量 < 10% 就该决定是加预算还是删字了。
  assert.ok(
    ratio < 0.9,
    `人格卡已占用 persona 上限的 ${Math.round(ratio * 100)}%（余量 ${max - src.raw.length} 字）：`
    + '再长一点就会被截尾，请先决定「加 persona.max」还是「删字」',
  );
});
test('守门真的会红（不是恒绿断言）', () => {
  assertFits(2056, 3000, '人格卡');                       // 现状：过
  assert.throws(() => assertFits(4200, 3000, '人格卡'), /砍掉 1200 字，约 29%/); // 超了必须报，且报出砍多少
});
