// [localpatch:core-shadow] shadow 档的断言测试（纯离线，沙盒跑）。
//
// 守的是一条硬边界：**shadow 算，但不算数**。
//   · 算：和 enabled 走同一条代码路径，产出完整决策（不许有简化版，否则观测到的不是将来要开的那套）；
//   · 不算数：meta.shadow=true 如实标注、调用方不许当决策用、不写记忆卡、不改配置。
// 以及观测器自己的边界：有上限、先脱敏、写失败即静默停、关着时不记噪音。
//
// 运行：node scripts/test-core-shadow.mjs（npm run test:core-shadow）
import { readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

import { queryCore, normalizeCoreTerminalConfig } from '../src/core-terminal.js';
import { createCoreService } from '../src/core-contract.js';
import { observeShadow } from '../plugins/coreecho/lib/core-service-host.js';
import { createShadowObserver, CORE_SHADOW_VERSION } from '../plugins/coreecho/lib/core-shadow-observer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AT = 1795191247000;
const TMP = path.join(os.tmpdir(), `core-shadow-test-${process.pid}-${Date.now()}`);
const tmpFile = (name) => path.join(TMP, name);

function cleanup() {
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
}

// 一份够用的记忆卡：让召回/预测/决策真的能跑出东西（空卡会让 predict 没料）
const CARD = {
  records: [
    {
      id: 'mem_a', text: '主人说他今天很累，别太吵', title: '主人说他今天很累，别太吵',
      createdAt: new Date(AT - 86400000).toISOString(), weight: 6, importance: 60,
      eValence: 0.4, eArousal: 0.3, eIntensity: 0.5, eLabel: '关怀',
      platform: 'qq', private: true, conversationKey: 'private:1',
    },
    {
      id: 'mem_b', text: '主人喜欢安静的晚上一起听歌', title: '主人喜欢安静的晚上一起听歌',
      createdAt: new Date(AT - 3 * 86400000).toISOString(), weight: 5, importance: 50,
      eValence: 0.7, eArousal: 0.2, eIntensity: 0.4, eLabel: '开心',
      platform: 'qq', private: true, conversationKey: 'private:1',
    },
  ],
  schemas: [],
};

try {
  // ── 1) 配置收敛：shadow 是独立开关 ────────────────────────────────────
  assert.equal(normalizeCoreTerminalConfig({}).shadow, false, '默认 shadow 关');
  assert.equal(normalizeCoreTerminalConfig({ shadow: true }).shadow, true);
  assert.equal(normalizeCoreTerminalConfig({ shadow: 'yes' }).shadow, false, '只认 === true');

  // ── 2) 三档语义 ───────────────────────────────────────────────────────
  const off = queryCore({ message: '你好', context: { venue: 'private' }, card: CARD, config: {} });
  assert.equal(off.meta.disabled, true, '关着：disabled');
  assert.equal(off.affect, null);
  assert.equal(off.decision, null);

  const shadow = queryCore({
    message: '你好', context: { venue: 'private' }, card: CARD,
    config: { shadow: true, affect: true, predict: { enabled: true, topK: 3, minSimilarity: 0.01 } },
  });
  assert.equal(shadow.meta.disabled, undefined, 'shadow：不是 disabled');
  assert.equal(shadow.meta.shadow, true, 'shadow：meta.shadow 必须如实标注');
  assert.equal(shadow.meta.enabled, true, 'shadow：决策管线确实在跑，enabled 如实报 true');
  assert.ok(shadow.affect && typeof shadow.affect.tone === 'string', 'shadow 也要产出语气判定');
  assert.ok(Array.isArray(shadow.memories), 'shadow 也要产出召回');
  assert.ok(shadow.decision, 'shadow 也要产出决策（将来要开的正是这套）');

  const on = queryCore({
    message: '你好', context: { venue: 'private' }, card: CARD,
    config: { enabled: true, shadow: true, affect: true, predict: { enabled: true, topK: 3, minSimilarity: 0.01 } },
  });
  assert.equal(on.meta.shadow, false, '真开时 shadow 恒 false（已生效，不该再说自己是影子）');
  assert.equal(on.meta.enabled, true);

  // 关键不变式：shadow 与 enabled 的**计算内容**必须一致（同一条代码路径）
  assert.deepEqual(shadow.affect, on.affect, 'shadow 与 enabled 的语气判定必须相同');
  assert.deepEqual(shadow.decision, on.decision, 'shadow 与 enabled 的决策必须相同');
  assert.equal(shadow.memories.length, on.memories.length, '召回条数必须相同');
  assert.deepEqual(shadow.prediction, on.prediction, '预测必须相同');

  // ── 3) 纯函数没被 shadow 污染：不改入参、结果冻结 ──────────────────────
  const cardBefore = JSON.stringify(CARD);
  queryCore({ message: '再来一次', context: {}, card: CARD, config: { shadow: true } });
  assert.equal(JSON.stringify(CARD), cardBefore, 'queryCore 不许改传入的记忆卡');

  // ── 4) 观测器：关着不记、算起来才记 ────────────────────────────────────
  const logs = [];
  const fileA = tmpFile('a.jsonl');
  const obsA = createShadowObserver({ file: fileA, log: (m) => logs.push(m) });
  assert.equal(obsA.record({ text: 'x', verdict: { meta: { disabled: true } } }), false, 'disabled 的判定不记噪音');
  assert.equal(existsSync(fileA), false, '没记就不该建文件');

  const recorded = obsA.record({
    surface: 'qq',
    text: '主人说他今天很累',
    verdict: {
      envelope: { surface: 'qq' },
      affect: { tone: 'warm', score: 2 },
      memories: [{}, {}],
      schemas: [],
      prediction: { Vp: 0.3, Vn: 0.1, I: 0.4 },
      decision: { action: 'approach', approach: 0.5, confidence: 0.6, nested: { secret: '不该进观测' } },
      meta: { venue: 'private', recordCount: 700, visibleCount: 700, shadow: true, decisionSource: ['affect', 'predict'] },
    },
  });
  assert.equal(recorded, true, 'shadow 判定要真的落一行');
  const rowA = JSON.parse(readFileSync(fileA, 'utf8').trim());
  assert.equal(rowA.v, CORE_SHADOW_VERSION);
  assert.equal(rowA.shadow, true);
  assert.equal(rowA.surface, 'qq');
  assert.equal(rowA.venue, 'private');
  assert.equal(rowA.text, '主人说他今天很累');
  assert.equal(rowA.textDropped, false);
  assert.equal(rowA.tone, 'warm');
  assert.equal(rowA.memories, 2);
  assert.equal(rowA.decision.action, 'approach');
  assert.equal(rowA.decision.nested, undefined, '嵌套结构不许进观测（形状不可控）');

  // ── 5) 隐私：严重命中整条不留，只留形状 ────────────────────────────────
  const fileB = tmpFile('b.jsonl');
  const obsB = createShadowObserver({ file: fileB, log: () => {} });
  obsB.record({
    surface: 'qq',
    text: '我的密码是 abc123，手机号 13812345678',
    verdict: { affect: { tone: 'neutral', score: 0 }, memories: [], meta: { venue: 'private', recordCount: 5, visibleCount: 5, shadow: true } },
  });
  const rowB = JSON.parse(readFileSync(fileB, 'utf8').trim());
  assert.equal(rowB.text, '', '严重命中的原话一个字都不许落盘');
  assert.ok(rowB.textDropped, '要标明被丢弃及原因');
  assert.equal(rowB.tone, 'neutral', '形状仍然要留下（观测要看的是决策形状）');

  // ── 6) 上限：超 maxBytes 滚成 .1，只留一份历史 ─────────────────────────
  const fileC = tmpFile('c.jsonl');
  const obsC = createShadowObserver({ file: fileC, maxBytes: 1024, log: () => {} });
  for (let i = 0; i < 30; i += 1) {
    obsC.record({
      surface: 'qq', text: `第 ${i} 条观测，用来把文件撑过上限`,
      verdict: { affect: { tone: 'neutral', score: 0 }, memories: [], meta: { venue: 'public', recordCount: 1, visibleCount: 1, shadow: true } },
    });
  }
  assert.ok(existsSync(`${fileC}.1`), '超过上限必须滚出一份 .1');
  assert.ok(statSync(fileC).size <= 4 * 1024, '滚动后当前文件应回到上限以内');

  // ── 7) 写失败即静默停：不抛、不刷屏 ────────────────────────────────────
  const failLogs = [];
  // 用一个「目录」当文件路径，appendFileSync 必失败
  const fileD = tmpFile('d-as-dir');
  const obsD = createShadowObserver({ file: fileD, log: (m) => failLogs.push(m) });
  // 先让 mkdirSync 制造同名目录
  const { mkdirSync } = await import('node:fs');
  mkdirSync(fileD, { recursive: true });
  const failFirst = obsD.record({ text: 'x', verdict: { affect: { tone: 'neutral' }, memories: [], meta: { shadow: true } } });
  const failSecond = obsD.record({ text: 'y', verdict: { affect: { tone: 'neutral' }, memories: [], meta: { shadow: true } } });
  assert.equal(failFirst, false, '写失败应返回 false，不抛');
  assert.equal(failSecond, false);
  assert.equal(failLogs.length, 1, '写失败只报一次（不刷屏）');

  // ── 8) observeShadow 端到端：Service + observer 串起来 ─────────────────
  const fileE = tmpFile('e.jsonl');
  const obsE = createShadowObserver({ file: fileE, log: () => {} });
  const service = createCoreService({
    readCard: () => CARD,
    readConfig: () => ({ shadow: true, affect: true, predict: { enabled: true, topK: 3, minSimilarity: 0.01 } }),
    log: () => {},
  });
  const ok = observeShadow({
    service,
    observer: obsE,
    envelope: { surface: 'qq', venue: 'private', kind: 'message', ts: AT, text: '主人今天累不累' },
  });
  assert.equal(ok, true, 'observeShadow 应真的算并记一行');
  const rowE = JSON.parse(readFileSync(fileE, 'utf8').trim());
  assert.equal(rowE.shadow, true);
  assert.equal(rowE.venue, 'private');
  // 回归断言：queryCore 真实产出的是**字符串决策**（'趋近'/'回避'/'观望'）。
  // 之前 pickDecision 只认对象，真实决策被记成 null；对象形状的手写 fixture 盖住了这个坑。
  assert.equal(typeof rowE.decision, 'string', '真实字符串决策必须落盘，不能被吞成 null');
  assert.ok(['趋近', '回避', '观望'].includes(rowE.decision), `决策值应来自 decide()：${rowE.decision}`);

  // 终端关着时：observeShadow 不算不记（observer.record 会挡掉 disabled）
  const obsF = createShadowObserver({ file: tmpFile('f.jsonl'), log: () => {} });
  const serviceOff = createCoreService({ readCard: () => CARD, readConfig: () => ({}), log: () => {} });
  const notRecorded = observeShadow({
    service: serviceOff,
    observer: obsF,
    envelope: { surface: 'qq', venue: 'private', kind: 'message', ts: AT, text: 'hi' },
  });
  assert.equal(notRecorded, false, '终端关着（没开 shadow）时不该记');

  // ── 9) 金丝雀：shadow 观测点已统一在 bridge 真实唤醒处，宿主侧不许再挂第二套 ──
  // 2026-11-21 用户拍板「按照我们现在的吧」：退役记忆摄取 tick 观测链，
  // 只保留 src/bridge.js corePromptLine 一处写 core-shadow.jsonl（口径 coreShadowRecord v2）。
  // 一旦有人把第二套观测链接回来、或把 shadow 结果接进「要发什么/要不要醒」，测试立刻炸。
  const hostSrc = readFileSync(path.join(ROOT, 'plugins/coreecho/lib/index.js'), 'utf8');
  assert.ok(!hostSrc.includes('onIngested: observeFreshMemories'), '宿主不应再把观测挂到摄取 tick（已退役，统一走 bridge）');
  assert.ok(!hostSrc.includes('createShadowObserver('), '宿主不应再创建第二套观测器（写同一文件口径会混）');
  const bridgeSrc = readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8');
  assert.ok(bridgeSrc.includes('createCoreLine('), 'CORE 接线块应由 createCoreLine 工厂构造（Phase 5 第一波已抽出）');
  // [localpatch:bridge-core-line] Phase 5 第一波：corePromptLine/shadow 分支已抽到 src/bridge/core-line.js。
  // 唯一观测点仍是一处，只是从 bridge.js 内联搬进了工厂模块——金丝雀跟着搬，守的东西不变。
  const lineSrc = readFileSync(path.join(ROOT, 'src/bridge/core-line.js'), 'utf8');
  assert.ok(lineSrc.includes('coreShadowRecord('), '唯一观测点应在抽出的 core-line.js（coreShadowRecord）');
  // shadow 分支只许「记一行 + return ''」，不许把决策注入 prompt。
  // 注意取样窗口不能太长：shadow 分支**之后**的 `return corePromptBlock(...)` 是 enabled 档的
  // 正常注入，把它框进来会误报（首发就踩过）。这里截到 shadow 分支的 return 为止。
  const shadowStart = lineSrc.indexOf('if (shadow) {');
  const shadowRet = lineSrc.indexOf("return '';", shadowStart);
  const shadowBlock = lineSrc.slice(shadowStart, shadowRet + "return '';".length);
  assert.ok(shadowBlock.includes("return '';"), 'shadow 分支必须返回空串（不注入）');
  assert.ok(shadowBlock.includes('coreShadowRecord('), 'shadow 分支必须只记观测');
  assert.ok(shadowBlock.includes('appendCoreShadow('), 'shadow 分支必须只写观测文件');
  for (const forbidden of ['corePromptBlock(', 'sendMessage', 'qq_send', 'startActivation']) {
    assert.ok(!shadowBlock.includes(forbidden), `shadow 分支里不许出现行为驱动（${forbidden}）——shadow 一旦回流就不是 shadow 了`);
  }

  console.log('core shadow tests OK');
} finally {
  cleanup();
}
