// [localpatch:core-wiring] 决策脑接线回归：
//   1. corePromptBlock 纯函数（关=空 / 有决策=倾向块 / 无内容=空 / 截断）；
//   2. coreShadowRecord 纯函数（字段扁平、含决策/预测/回忆/好感）；
//   3. bridge.js 真的把 queryCore 的结论塞进唤醒提示词（默认关 / 开 / shadow 只记不注入）；
//   4. 记忆卡白名单放行 core 段（否则开关被吞）。
// 用真实桥接源码（audit-bridge-harness 的 VM），不连 QQ / DSH。
// 运行：node scripts/test-core-wiring.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  corePromptBlock,
  coreShadowRecord,
  CORE_PROMPT_BLOCK_VERSION,
  CORE_SHADOW_VERSION,
} from '../src/core-terminal.js';
import { normalizeMemoryCardConfig } from '../src/memory-card.js';
import { bridgeHarness } from './audit-bridge-harness.mjs';

// ── 1. corePromptBlock 纯函数 ──────────────────────────────────────────────
assert.equal(CORE_PROMPT_BLOCK_VERSION, 1);

// 关着 / 无内容 → 不注入
assert.equal(corePromptBlock(null), '');
assert.equal(corePromptBlock({ meta: { enabled: false }, decision: '趋近' }), '');
assert.equal(corePromptBlock({ meta: { enabled: true } }), '');
assert.equal(corePromptBlock({ meta: { enabled: true }, decision: '', prediction: null, memories: [], liking: [] }), '');

// 有决策 + 浮上来记忆 → 倾向块，且声明「不是必须照做」
const rich = corePromptBlock({
  meta: { enabled: true },
  decision: '趋近',
  prediction: { Vp: 0.6, Vn: 0.1, I: 0.4, approach: 0.72, likingNet: 0.5 },
  memories: [
    { text: '他说喜欢夜里听雨声', valence: 0.7 },
    { text: '上次为等太久吵过', valence: -0.5 },
  ],
  liking: [{ target: '10001', net: 0.4, count: 3 }],
});
assert.ok(rich.startsWith('\n\n'), '引导块以空行开头（跟 affectLine 一致）');
// [localpatch:first-person-stance] 2026-12-09：渲染句改第一人称（想靠近/想退一步），
// 「趋近」这个规范词只留在 out.decision / stance 字段里，不再出现在提示词文本中。
assert.ok(rich.includes('【心里的倾向】') && rich.includes('想靠近'), '带决策倾向（第一人称）');
assert.ok(rich.includes('【跟着浮上来的】'), '带浮上来的旧事');
assert.ok(rich.includes('（暖）') && rich.includes('（刺）'), '旧事带情绪正负标记');
// [localpatch:first-person-stance] 2026-12-09：导演式指示「判断用/不是必须照做/别念出来」
// 换成她自己的注脚「心里的事，不用说出口」——功能（别念出来）保留，语气归她。
assert.ok(rich.includes('不用说出口'), '保留「别念出来」的功能，但改成她自己的注脚');
assert.equal(rich.includes('不是必须照做'), false, '导演式指示已退役');

// [core-evidence-gate] 零证据的两种措辞：没召回 / 召回到了但没情绪分量。都不能出现「趋近」。
const noneRecalled = corePromptBlock({
  meta: { enabled: true },
  decision: '观望',
  prediction: { Vp: 0, Vn: 0, I: 0, approach: 0.5, likingNet: 0 },
  evidenceCount: 0,
  affectMass: 0,
  memories: [],
});
assert.ok(noneRecalled.includes('没浮上来旧事'), '没召回时的措辞');
assert.ok(!/想靠近|想退一步/.test(noneRecalled), '零证据不得出现任何倾向语');
assert.ok(!noneRecalled.includes('趋近度'), '零证据不写趋近度数字');

const recalledNoAffect = corePromptBlock({
  meta: { enabled: true },
  decision: '观望',
  prediction: { Vp: 0, Vn: 0, I: 0, approach: 0.7, likingNet: 0 },
  evidenceCount: 2,
  affectMass: 0,
  memories: [{ text: '火锅店在街角', valence: 0 }],
});
assert.ok(recalledNoAffect.includes('没带上情绪分量'), '有召回但没情绪时的措辞');
assert.ok(recalledNoAffect.includes('【跟着浮上来的】'), '旧事照旧浮上来（不许撒谎说没想起）');
assert.ok(!/想靠近|想退一步/.test(recalledNoAffect), '零情绪分量不得出现任何倾向语');

// 字段缺失（老宿主 / 仅字面 prediction）→ 按 v5 原样渲染，保持向后兼容
const legacy = corePromptBlock({ meta: { enabled: true }, decision: '趋近', prediction: { approach: 0.6, I: 0.4 } });
// [localpatch:first-person-stance] 字段缺失时照旧渲染（向后兼容）——但同样走第一人称，
// 不再吐「趋近度」数字（数字归 trace，不进提示词）。
assert.ok(legacy.includes('想靠近'), '缺 evidenceCount 时仍渲染倾向（第一人称）');
assert.equal(legacy.includes('趋近度'), false, '数字不进提示词');

// maxChars 截断
const clipped = corePromptBlock({
  meta: { enabled: true },
  decision: '观望',
  prediction: { approach: 0.5, I: 0.3 },
  memories: [{ text: '很长的一段旧事'.repeat(30), valence: 0 }],
}, { maxChars: 100 });
assert.ok(clipped.length <= 101, `截断后长度 ${clipped.length} 应 ≤101`);

// ── 2. coreShadowRecord 纯函数（v2：脱敏口径，记忆只留形状不留原文）─────────
assert.equal(CORE_SHADOW_VERSION, 3); // v3：[core-evidence-gate] 多 evidenceCount / affectMass
const sh = coreShadowRecord({
  key: 'group:456', venue: 'semi-public', relation: 3, message: '今晚吃火锅吗',
  out: {
    meta: { enabled: true, visibleCount: 12, recordCount: 20 },
    affect: { tone: 'warm' },
    decision: '趋近',
    prediction: { Vp: 0.6, Vn: 0.1, I: 0.4, approach: 0.72, likingNet: 0.5 },
    evidenceCount: 1,
    affectMass: 1,
    schemas: [{ a: 1 }],
    memories: [{ text: '他说喜欢夜里听雨声', valence: 0.7, weight: 2, confidence: 0.9 }],
    liking: [{ target: '10001', net: 0.4, count: 3 }],
  },
});
assert.equal(sh.v, 3);
assert.equal(sh.evidenceCount, 1, '影子行要落证据口径（决策可复核）');
assert.equal(sh.affectMass, 1);
assert.equal(sh.decision, '趋近');
assert.equal(sh.tone, 'warm');
assert.equal(sh.Vp, 0.6);
assert.equal(sh.approach, 0.72);
assert.equal(sh.schemaCount, 1);
assert.equal(sh.visibleCount, 12);
assert.equal(sh.recordCount, 20);
assert.equal(sh.memories.length, 1);
// 记忆条**不留原文**：只有数值形状，text 字段必须不存在（旧版截 60 字原文是泄漏口）
assert.equal(sh.memories[0].text, undefined, '记忆条不得带原文 text');
assert.equal(sh.memories[0].valence, 0.7);
assert.equal(sh.memories[0].weight, 2);
assert.equal(sh.memories[0].confidence, 0.9);
assert.equal(sh.liking[0].net, 0.4);
// liking target 是纯数字（QQ号）时必须打码，不能落真实号码
assert.equal(sh.liking[0].target, '[编号]', '纯数字 target 必须打码成 [编号]');
assert.ok(Number.isFinite(Date.parse(sh.at)), 'at 是 ISO 时间');
// message 走 sanitizeText：正常文本保留（截 200 字），字段名是 text 不是 message
assert.equal(sh.text, '今晚吃火锅吗');
assert.equal(sh.textDropped, false);
assert.equal(sh.message, undefined, 'v2 不再有 message 字段（改叫 text，且先脱敏）');
assert.ok(coreShadowRecord({ message: 'x'.repeat(500), out: null }).text.length <= 201, '超长文本截断');
// 隐私闸门：含手机号 + 密码的严重命中必须整条丢弃，只留形状
const dirty = coreShadowRecord({
  key: 'private:1', venue: 'private', relation: 4,
  message: '我的手机号是 13812345678，密码是 hunter2，记住啊',
  out: { meta: { enabled: true }, decision: '趋近' },
});
assert.equal(dirty.text, '', '严重命中（手机号+密码）必须整条不留');
assert.ok(dirty.textDropped, '必须记 textDropped 原因');
assert.ok(!JSON.stringify(dirty).includes('13812345678'), '手机号不得出现在落盘记录任何字段里');
assert.ok(!JSON.stringify(dirty).includes('hunter2'), '密码不得出现在落盘记录任何字段里');

// ── 3. memoryCard 白名单放行 core 段 ───────────────────────────────────────
const norm = normalizeMemoryCardConfig({ core: { enabled: true, predict: true, maxChars: 250 } });
assert.deepEqual(norm.core, { enabled: true, predict: true, maxChars: 250 }, 'core 段必须原样透传，不能被白名单吞掉');
assert.deepEqual(normalizeMemoryCardConfig({}).core, {}, '没配 core 时为空对象');

// ── 3. bridge 接线（VM harness）─────────────────────────────────────────────
// 注意：memoryCard 配置走 readUnifiedMemorySettings()，读的是 COREECHO_DIR/config.json
// （= temp/dsh/coreecho/config.json），不是 bridge 的 ROOT/config.json。所以要用 files 参数写进去。
async function wakeWithCore(coreCfg) {
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: coreCfg ? { 'dsh/coreecho/config.json': { memoryCard: { core: coreCfg } } } : {},
  });
  try {
    h.setMode('reserved2');
    return h.buildWakePromptV2('group:456', 'question');
  } finally {
    await h.close();
  }
}

// 默认（没配 core）→ 不注入，现有行为不变
const off = await wakeWithCore(null);
assert.ok(!off.includes('【心里的倾向】'), '默认关：唤醒提示不得带 CORE 倾向块');

// 开了总开关但子引擎全关 → 没有决策内容，也就不注入块（不会凭空造倾向）
const onEmpty = await wakeWithCore({ enabled: true });
assert.ok(!onEmpty.includes('【心里的倾向】'), '只开总开关、子引擎全关时不应凭空注入决策块');

// 开了总开关 → CORE 块必须**真的进了唤醒提示词**（2026-12-07 补：以前只断言「不炸」，
//   于是「块没接进去」这种事故测不出来——线上点火后 core-shadow 一直有 fire 行，
//   但没人钉住它到底有没有进 prompt）。零证据时块里是「没浮上来旧事」的诚实措辞，同样算进了。
const on = await wakeWithCore({ enabled: true, predict: true, liking: true, venueGate: true });
assert.ok(on.length > 0, '开启配置后唤醒提示仍能正常生成');
assert.ok(on.includes('【心里的倾向】'), '开总开关后 CORE 块必须出现在唤醒提示词里');
// [localpatch:first-person-stance] 边界声明改成她自己的注脚：功能是「别念出来」，
// 语气从「导演指示」变成「她心里的一句」。
assert.ok(on.includes('不用说出口'), 'CORE 块保留边界声明（别念出来），语气归她');
assert.ok(!on.includes('undefined'), '接线不得把 undefined 拼进提示词');

// ── 4. shadow 模式：只记不注入 ─────────────────────────────────────────────
// shadow=true 时，决策脑照跑（子引擎全开），但结果只写 core-shadow.jsonl、不注入 prompt。
{
  const h = await bridgeHarness({
    config: { ownerQQ: '10001' },
    files: { 'dsh/coreecho/config.json': { memoryCard: { core: { shadow: true } } } },
  });
  try {
    h.setMode('reserved2');
    const wake = h.buildWakePromptV2('group:456', 'question');
    assert.ok(!wake.includes('【心里的倾向】'), 'shadow 模式不得注入 CORE 倾向块');
    assert.ok(!wake.includes('不是必须照做'), 'shadow 模式不得带决策引导语');
    // shadow 文件应写进 temp/dsh/coreecho/core-shadow.jsonl
    const shadowFile = path.join(h.temp, 'dsh', 'coreecho', 'core-shadow.jsonl');
    assert.ok(fs.existsSync(shadowFile), 'shadow 模式应写入 core-shadow.jsonl');
    const lines = fs.readFileSync(shadowFile, 'utf8').trim().split('\n').filter(Boolean);
    assert.ok(lines.length >= 1, 'shadow 文件至少一行');
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.key, 'group:456');
    assert.equal(rec.venue, 'semi-public');
    assert.ok('decision' in rec, 'shadow 记录必须含 decision 字段');
    assert.ok('Vp' in rec && 'Vn' in rec, 'shadow 记录必须含预测字段');
  } finally {
    await h.close();
  }
}

console.log('core wiring tests OK');
