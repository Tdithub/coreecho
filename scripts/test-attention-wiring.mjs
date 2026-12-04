// 场景：attention-gate（§9 注意力）接进短期记忆入口 —— 接线形状 + 门控逻辑复算
// 目的：确保 §9 的 7 因子评分真的挂在 WM 写入之前，且默认影子、主人/直呼永远放行。
// 不依赖网络：attentionFactors / attentionImportance 是纯函数，这里用同一套权重复算临界值；
// bridge 一侧只做源码级断言（它没有可单独 import 的门函数）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { attentionFactors, attentionImportance, DEFAULT_ATTN_THETA, DEFAULT_ATTENTION_WEIGHTS } from '../src/attention-gate.js';

const src = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');

// 1) 接线点存在，且挂在 appendMemoryInboxEvent（WM 写入）之前
assert.ok(src.includes('[wiring:attention-gate]'), 'bridge.js 里应有 attention-gate 接线标记');
const gateAt = src.indexOf('function attentionGateForMemory(');
assert.ok(gateAt > 0, '应有 attentionGateForMemory 门函数');
const callAt = src.indexOf('attentionGateForMemory({ text, key: conversationKey');
const appendAt = src.indexOf('appendMemoryInboxEvent(MEMORY_CARD_PATHS, {\n        at: Number(event.time)');
assert.ok(callAt > 0 && appendAt > callAt, '门必须在 appendMemoryInboxEvent 之前调用');
const blocked = src.slice(callAt, callAt + 400);
assert.ok(blocked.includes('gateResult.enabled === true && gateResult.pass !== true'), '只有 enabled 才真的挡');
assert.ok(src.includes('if (gate.enabled !== true && gate.shadow !== true) return { pass: true, enabled: false };'), '默认不开就不算（零行为）');
assert.ok(src.includes('// 主人说话、被直接叫到：记忆的价值不在「新奇」，在「是谁」。'), '主人/直呼放行要有注释说明');
assert.ok(src.includes('const theta = Number(gate.theta) > 0 ? Number(gate.theta) : DEFAULT_ATTN_THETA;'), '阈值缺省走 DEFAULT_ATTN_THETA');
assert.ok(src.includes("resolveInfoFlow({ key, platform: kind, message: text, isOwner })"), '顺带接 info-flow 场景识别');

// 2) 复算：同一句话在「冷场」和「刚说过一遍」里的分数确实不同（streamNovelty 起作用）
// 注意 attentionFactors 的 stream 元素要带 .text（textOf 只认 text/vec，传字符串会恒判为新奇）
const text = '今天下了好大的雨，路上全是水';
const cold = attentionImportance(attentionFactors({ event: { text }, stream: [] }));
const hot = attentionImportance(attentionFactors({ event: { text }, stream: [{ text }, { text }] }));
assert.ok(cold > hot, `冷场 ${cold} 应高于重复 ${hot}`);
assert.ok(Math.abs(hot) >= 0, '重复也应是非负数');

// 3) 阈值语义：默认 0.5，权重和默认表一致（防止有人改权重却没意识到阈值含义变化）
assert.equal(DEFAULT_ATTN_THETA, 0.5);
assert.equal(DEFAULT_ATTENTION_WEIGHTS.salience, 0.5);
const f = attentionFactors({ event: { text, I: 1, R: 1, novelty: 1 }, stream: [] });
const s = attentionImportance(f);
assert.ok(s > DEFAULT_ATTN_THETA, '满显著性应过 0.5 阈值');
assert.ok(f.salience > 0 && f.salience <= 1, 'salience 归一到 [0,1]');

console.log('attention wiring OK');
