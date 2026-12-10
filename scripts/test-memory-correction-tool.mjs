// [localpatch:memory-correction-tool] 第四支笔的入口：correct_memory / recall_correction。
// 重点不是「函数能跑」，而是三条链都通：
//   ① 工具真的注册（enabled 才注册）
//   ② QQ 执行期白名单里有它（PITFALLS #164：注册成功 ≠ 能用）
//   ③ applyMemoryCardAction 的 correct/corrections 分支行为正确
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerMemoryCorrection } from '../plugins/coreecho-plus/host/memory-correction.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 假宿主：收集注册出来的工具。
 *  契约是 `ctx.get('tools')` + `tools.register(def)`（别用 registerTool：那是容器代理属性，
 *  没在 inject 里声明就会抛 "cannot get property registerTool without inject"，见 PITFALLS #168）。 */
function fakeCtx() {
  const tools = new Map();
  return {
    tools,
    get: (name) => (name === 'tools' ? { register: (def) => {
        // [localpatch:output-contract] 真宿主 tools.register 会校验 output 声明，
        // 漏了直接抛 must declare output { schema, render, presentationMeta? }（2026-12-11 真机踩过）。
        if (!def.output || typeof def.output !== 'object' || typeof def.output.render !== 'function') {
          throw new Error(`tool "${def.name}" must declare output { schema, render, presentationMeta? }`);
        }
        tools.set(def.name, def);
      } } : undefined),
  };
}

test('默认不注册（写自己记忆的权限必须显式给）', () => {
  const ctx = fakeCtx();
  const r = registerMemoryCorrection(ctx, { enabled: false, log: () => {} });
  assert.equal(r.registered, 0);
  assert.equal(ctx.tools.size, 0);
});

test('开启后注册两支：correct_memory / recall_correction', () => {
  const ctx = fakeCtx();
  const logs = [];
  const r = registerMemoryCorrection(ctx, { enabled: true, log: (m) => logs.push(m) });
  assert.equal(r.registered, 2);
  assert.deepEqual([...ctx.tools.keys()].sort(), ['correct_memory', 'recall_correction']);
  assert.match(logs.at(-1), /已注册 correct_memory \/ recall_correction/);
  // 参数契约
  const def = ctx.tools.get('correct_memory');
  assert.deepEqual(def.parameters.required, ['id']);
  assert.ok(def.parameters.properties.note && def.parameters.properties.text);
});

test('QQ 执行期白名单包含两支（注册 ≠ 能用）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'plugins/coreecho/qq-tool-restrict.mjs'), 'utf8');
  for (const name of ['correct_memory', 'recall_correction']) {
    assert.ok(src.includes(`'${name}'`), `${name} 必须进 QQ 白名单，否则她拿到「不在白名单内」`);
  }
});

test('缺 id / 空纠正：明确拒绝并给下一步（不静默成功）', async () => {
  const ctx = fakeCtx();
  registerMemoryCorrection(ctx, { enabled: true, log: () => {} });
  const correct = ctx.tools.get('correct_memory');
  assert.equal((await correct.execute({})).code, 'MISSING_ID');
  const empty = await correct.execute({ id: 'mem_x' });
  assert.equal(empty.code, 'CORRECTION_EMPTY');
  assert.match(empty.hint, /note|text/);
  const recall = ctx.tools.get('recall_correction');
  assert.equal((await recall.execute({})).code, 'MISSING_ID');
});

test('applyMemoryCardAction 有 correct / corrections 两个分支', () => {
  const src = fs.readFileSync(path.join(ROOT, 'plugins/coreecho/lib/memory-card.js'), 'utf8');
  assert.match(src, /action === 'correct'/, 'correct 分支');
  assert.match(src, /action === 'corrections'/, 'corrections 分支');
  assert.match(src, /correctMemoryRecord\(card/, '调用 core 的纠正函数（不在插件里重算）');
  assert.match(src, /listMemoryCorrections\(card/, '回看也走 core');
});
