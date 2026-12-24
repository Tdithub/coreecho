// [localpatch:core-boundary] Stage A 边界守门：core/ 到底是不是一个能独立活的包。
//
// 这个测试存在的理由：核心抽离最容易犯的错不是「搬不动」，而是「搬完还偷偷连着」——
// 一个 `../src/xxx` 就能让 core 表面上独立、实际一拆就碎；一个 rev 不一样就能让模块实例分裂，
// 于是同一份记忆在宿主和桥接里各有一份内存状态（2026-11-23 踩过：改了代码线上还跑旧引擎）。
//
// 八节：①目录清单（机制/待定/支撑三层对账）②core 内不出界 ③不指向 plugins//src/
//       ④搬运无损（shim 实体导出一致）⑤门面快照 ⑥rev 单实例 ⑦功能冒烟（临时目录里真跑一轮）
//       ⑧分层不变式：support 不自上而下依赖、机制层只许 import 白名单内的 support
// 纯离线：不连 QQ / DSH，不读 ~/.dsh，全部在 os.tmpdir() 里。
// 运行：node scripts/test-core-boundary.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const coreDir = join(root, 'core');
const supportDir = join(coreDir, 'support');
const srcDir = join(root, 'src');

// [core-layer] 判据 = 设计文稿明文（不是相对 import 闭包）。三层：机制 / 待定 / 工程支撑。
const MECHANISM = [
  'memory-card', 'correction-state', 'day-digest', 'weight-effects', 'forgetting-curve', 'memory-consolidation',
  'affect', 'mood-valence', 'liking',
  'recall-sampling', 'recall-rerank', 'predict-affect', 'vector-memory',
  'spontaneity', 'associative-network', 'schema', 'metacognition',
  'core-terminal',
  // 纠正状态是记忆消费层共享的纯规则：不做存储，供各入口统一识别旧事实是否已取代。
  // [localpatch:three-pillars] 设计稿 v50 三支柱 + 价值立场（2026-12-01 按 spec-to-coreecho 映射清单补）：
  //   意志 recall_for 五目的 / 三支柱咬合 cognize / 立场只调制读取。三者都是纯函数、零 IO、零平台概念。
  'recall-purpose', 'mind-model', 'stance',
  // [localpatch:timeline] 设计稿 §14 时间链/因果链/预测
  'timeline',
  // [localpatch:wake-rhythm] 设计稿 §12 唤醒节律：她该不该自己开口（纯函数、零 IO、零平台概念）。
  // 2026-12-06 从 src/attend-gate.js 上移：判据属于核心，载体只做适配。
  'wake-rhythm',
  // [localpatch:memory-stage] 2026-12-07 记忆分层状态机：感时→长期→归档，W 与时间线驱动升降。
  // 纯函数、零 IO；不拆存储，stage 是记录字段。
  'memory-stage',
  // [localpatch:memory-intent] 2026-12-08 记忆操作意图识别：话 → keep/letGo/盘点（纯规则、零模型）。
  'memory-intent',
  // [localpatch:skill-panel] 2026-12-08 技能板块：按场景/能力选技能注入（纯函数零 IO）。
  'skill-panel',
  // [localpatch:persona-priority] 2026-12-08 撞车让路顺序（纯函数零 IO）。
  'persona-priority',
  // [localpatch:prompt-budget] 2026-12-08 注入预算分配（纯函数零 IO）。
  'prompt-budget',
  // [localpatch:self-memory] 2026-12-09 自写层登记（纯函数零 IO）。
  'self-memory',
  // [localpatch:memory-find] 2026-12-09 主动检索判据（纯函数零 IO）。
  'memory-find',
  // [localpatch:review-anchor] 2026-12-09 睡前整理 + 锚点（纯函数零 IO）。
  'review-anchor',
  // [localpatch:working-memory] 2026-12-10 工作台：临时状态不落长期库（纯函数零 IO）。
  'working-memory',
];
// [2026-12-10] recall-eval 迁 scripts/lib/（测量工具，依赖两个机制、不能进 support），待定 2 → 1。
const PENDING = ['memory-route'];          // 文稿里检索不到明确章节，Stage G 前清零
// 文稿 场地/venue/脱敏/隐私/锁 = 0 命中；[localpatch:review-wiring] 2026-12-02 增 persona-review / context-continuity 两个对话工程模块
// （审阅/角色卡/连续性/压缩/自述 同样 0 命中，且原住 src/ 实体违反 R1）
// [localpatch:text-repair] 2026-12-08 增 text-repair（提示词文本修复：去重复/折标点/截断）。
const SUPPORT = ['safe-text', 'venue-gate', 'inbox-lock', 'privacy', 'persona-review', 'context-continuity', 'text-repair'];
const CORE = [...MECHANISM, ...PENDING, ...SUPPORT];
// rev 是**全仓同值**的设计不变式（见 docs/PITFALLS.md #156）：这里不能硬编码，
// 否则每次 bump 都会让「⑥rev 单实例」误判成模块分裂（2026-12-07 撞过：bump 到 v15 后 296/310、本条红）。
// 从实体文件里读当前值，bump 后自动跟随。
const REV = (() => {
  const src = readFileSync(join(root, 'src', 'memory-card.js'), 'utf8');
  const hit = /[?&]rev=([A-Za-z0-9._-]+)/.exec(src);
  if (!hit) throw new Error('src/memory-card.js 里没有 ?rev= 后缀，无法确定当前 rev（是不是绕过 bump 手改了 import？）');
  return hit[1];
})();

// Stage B1 扁平咬合面：6 个被 plugins/coreecho/lib 真实引用的核心模块，收成扁平导出。
// 这份清单就是门面的「按真实调用面」快照——插件 lib 只 import core/index.js，靠这些具名咬合。
const FLAT_EXPORTS = {
  'memory-card': ['DEFAULT_MEMORY_CARD_CONFIG', 'addManualMemory', 'appendMemoryInboxEvent', 'archiveDecayedToFull', 'clearFirstMeeting', 'compactMemoryCard', 'createEmptyCard', 'designateFirstMeeting', 'fullMemoryCardStatus', 'loadMemoryCard', 'maintainMemoryCard', 'markOwnerNotified', 'memoryCardStatus', 'mergeMemories', 'normalizeMemoryCardConfig', 'normalizeCard', 'readAllFullRecords', 'recallFullMemory', 'refreshInitialState', 'renderFullMemoryCard', 'renderMemoryCard', 'saveFullMemoryCard', 'saveMemoryCardOutputs', 'shouldNotifyOwner', 'collectEmotionJudgeQueue', 'refineEmotionWeights', 'refreshAffectWeights', 'reconsolidateFromHistory',
    // [localpatch:memory-stage-keep] 自主权三操作 + 分层结算（插件 act 通道 / 维护要用）
    // [localpatch:stage-postpone] 「再看看」顺延窗口也要经门面（桥接 → 插件 action=postpone）
    'keepMemoryRecord', 'letGoMemoryRecord', 'postponeDemotion', 'refreshMemoryStages',
    // [localpatch:memory-correction] 第四支笔：纠正（原记录保留 + 正确说法另存一条 + 回看纠正史）
    'correctMemoryRecord', 'listMemoryCorrections',
    // [localpatch:ingest-record] 3g 记忆沉淀：桥接算好一张 record，经插件 action=ingest-record 走正式入库口子
    // （去重/情绪/权重全在 addMemoryRecord 里），不能另造一条写卡捷径。
    'addMemoryRecord'],
  'vector-memory': ['DEFAULT_VECTOR_MEMORY_CONFIG', 'appendVectorRecords', 'effectiveVectorMemoryConfig', 'embedTexts', 'loadVectorRecords', 'mergeVectorRecords', 'missingForIndex', 'normalizeVectorMemoryConfig', 'rankVectorMemories', 'readVectorIndex', 'readVectorIndexMeta', 'recordTextHash', 'recordsFromBiliEntries', 'recordsFromInboxLines', 'resolveEmbeddingService', 'resolveVectorMemoryPaths', 'renderVectorRecallBlock', 'vectorIndexPaths', 'writeVectorIndex'],
  // [localpatch:emotion-reactivation] v24 回想闭环第④步：三个常量 + 两个纯函数（唤起源 → 拽心境）
  'mood-valence': [
    'readMoodValence', 'valenceFromMood', 'evokedFromRecall', 'reactivateValence', 'RHO_V', 'G_REXP', 'REACTIVATE_THETA',
    // [localpatch:mood-single-writer] V_cur 落盘：归一 / 读卡 / 写前比较（唯一写者是 maintainMemoryCard）
    'MOOD_VALENCE_VERSION', 'emptyMoodValence', 'normalizeMoodValence', 'cardMoodValence', 'applyMoodValence',
  ],
  'liking': ['likingIndex', 'netOf', 'normalizeLikingConfig'],
  // [localpatch:memory-stage-keep] 记忆自主权：插件 act 通道要 keep/letGo/盘点，
  // 维护要 refreshMemoryStages；分层状态机的纯函数与常量一并通过门面（插件不许直连 src/）。
  'memory-stage': [
    'resolveStage', 'silenceAgeDays', 'effectiveAgeDays', 'silenceLimitDays', 'settleCardStages',
    'demotionNotices', 'stageInventory', 'stageOf', 'replayCeilingFor', 'normalizeStageConfig',
    'DEFAULT_STAGE_CONFIG', 'MEMORY_STAGES',
    // [localpatch:stage-pending-query] 3e 触发侧跨 tick 查询挂起提议（不结算，只读清单）。
    'pendingDemotions',
    // [localpatch:stage-observability] T9 观测出口：promoted/demoted 一行摘要
    'stageDigest',
    // [localpatch:t9-ready-wire] 真够格晋升计数是已有门面出口。
    'countReadyToRise',
  ],
  'inbox-lock': ['inboxGenerations', 'inboxLockPath', 'withLock'],
  'safe-text': ['sliceHead', 'wellFormed'],
};
const ALL_FLAT = Object.values(FLAT_EXPORTS).flat();

const importSpecs = (file) => {
  const src = readFileSync(file, 'utf8');
  const out = [];
  for (const hit of src.matchAll(/^\s*(?:import|export)[^'"\n]*?from\s+['"]([^'"]+)['"]/gm)) out.push(hit[1]);
  for (const hit of src.matchAll(/^\s*(?:import|export)\s+['"]([^'"]+)['"]/gm)) out.push(hit[1]);
  for (const hit of src.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/gm)) out.push(hit[1]);
  return out;
};

// ── 1. 目录清单（三层对账）────────────────────────────────────────────────
const files = readdirSync(coreDir).filter((f) => f.endsWith('.js')).sort();
const moduleFiles = files.filter((f) => f !== 'index.js').map((f) => f.replace(/\.js$/, ''));
assert.deepEqual(moduleFiles, [...MECHANISM, ...PENDING].sort(), 'core/ 顶层必须正好是机制 + 待定这些模块（多一个少一个都要显式改清单）');
const supportFiles = readdirSync(supportDir).filter((f) => f.endsWith('.js')).map((f) => f.replace(/\.js$/, '')).sort();
assert.deepEqual(supportFiles, [...SUPPORT].sort(), 'core/support/ 必须正好是这些工程支撑（文稿 0 命中，不许再塞）');
// [localpatch:three-pillars] 上限 20 → 25：加 3 个机制（recall-purpose/mind-model/stance）到 22 文件，
// 留 3 个余量。上限的本意是「别把外围代码塞回核心」，不是卡在这些具体数字上——真要再加，显式改这行。
// [localpatch:memory-intent] 上限 25 → 26：加 1 个机制（memory-intent 意图触发端）到 25 文件。
// 2026-12-24：纠正状态纯规则模块 + 既有 day-digest 实体 shim 一并登记，显式放宽为 34。
assert.ok(files.length <= 34, `core/ 顶层文件数必须 ≤34，实际 ${files.length}（超了就是把外围代码塞回来了）`);
assert.ok(!existsSync(join(coreDir, 'bridge.js')), 'bridge.js 不属于 core');
assert.ok(!existsSync(join(coreDir, 'host')), '不继承 surfcore 的三层形态：core 里不许再长 host/ 壳');

// ── 2–3. core 内（含 support/）所有相对 import 必须落在 core/ 自己身上 ──────
const scanFiles = [
  ...files.map((f) => [f, join(coreDir, f)]),
  ...readdirSync(supportDir).filter((f) => f.endsWith('.js')).map((f) => [`support/${f}`, join(supportDir, f)]),
];
const escaped = [];
for (const [label, path] of scanFiles) {
  for (const spec of importSpecs(path)) {
    if (!spec.startsWith('.')) continue; // 非相对 = node 内置，允许
    const clean = spec.split('?')[0];
    if (spec.includes('/../') || spec.startsWith('../')) { escaped.push(`${label} -> ${spec}（出界）`); continue; }
    if (/plugins\/|(^|\/)src\/|\.\.\//.test(clean)) { escaped.push(`${label} -> ${spec}（指向插件/旧 src）`); continue; }
    const target = resolve(dirname(path), clean);
    if (!existsSync(target)) { escaped.push(`${label} -> ${spec}（目标不存在）`); continue; }
    if (!target.startsWith(coreDir)) escaped.push(`${label} -> ${spec}（解析后出界）`);
  }
}
assert.deepEqual(escaped, [], `core/ 不许有出界 import：\n${escaped.join('\n')}`);

// ── 4. 搬运无损：shim 与实体的导出集合必须一致 ─────────────────────────────
// privacy 的实体原本住在插件侧（框架级倒挂），Stage A 搬进 core/ 后，旧位置必须留 shim：
// 6 个插件 lib 文件 `./privacy.js` + 4 个 src 模块 `../plugins/coreecho/lib/privacy.js` 都靠它。
const shimOf = (m) => (m === 'privacy' ? join(root, 'plugins', 'coreecho', 'lib', 'privacy.js') : join(srcDir, `${m}.js`));
const shimLabel = (m) => (m === 'privacy' ? 'plugins/coreecho/lib/privacy.js' : `src/${m}.js`);

for (const m of CORE) {
  const shimPath = shimOf(m);
  assert.ok(existsSync(shimPath), `${shimLabel(m)} 必须留转发 shim（否则 68 条插件侧 ?rev= 与 134 条相对 import 全断）`);
  const shimSrc = readFileSync(shimPath, 'utf8');
  assert.ok(shimSrc.includes('localpatch:core-shim'), `${shimLabel(m)} 必须是 shim 而不是实体`);
  assert.ok(!/^export (function|const|class) /m.test(shimSrc), `${shimLabel(m)} 里不许再有实体实现`);

  const isSupport = SUPPORT.includes(m);
  const entityRel = isSupport ? `core/support/${m}.js` : `core/${m}.js`;
  const entity = m === 'privacy'
    ? await import(new URL(`../${entityRel}`, import.meta.url).href)
    : await import(new URL(`../${entityRel}?rev=${REV}`, import.meta.url).href);
  const viaShim = m === 'privacy'
    ? await import(new URL('../plugins/coreecho/lib/privacy.js', import.meta.url).href)
    : await import(new URL(`../src/${m}.js?rev=${REV}`, import.meta.url).href);
  const ek = Object.keys(entity).sort();
  const sk = Object.keys(viaShim).sort();
  assert.deepEqual(sk, ek, `src/${m}.js 转发后导出集合必须与 ${entityRel} 一致（export * 会丢 default，发现不一致就是漏了）`);
  assert.ok(ek.length > 0, `${entityRel} 必须有导出`);
}
// 单实例：走 shim 与直接走 core 必须拿到**同一个模块对象**
const a = await import(new URL(`../core/memory-card.js?rev=${REV}`, import.meta.url).href);
const b = await import(new URL(`../src/memory-card.js?rev=${REV}`, import.meta.url).href);
assert.equal(a.DEFAULT_MEMORY_CARD_CONFIG, b.DEFAULT_MEMORY_CARD_CONFIG, 'shim 必须转发同一份实例（常量引用相等即同一份）');
assert.equal(a.normalizeMemoryCardConfig, b.normalizeMemoryCardConfig, 'shim 与 core 必须是同一个函数对象，不是各一份');

// ── 5. 门面快照 ───────────────────────────────────────────────────────────
const facade = await import(new URL('../core/index.js', import.meta.url).href);
assert.equal(facade.CORE_API_VERSION, '1.0.0', '门面版本');
assert.deepEqual([...facade.CORE_MODULES], CORE, '门面清单必须与目录一致');
assert.deepEqual([...facade.CORE_PENDING], PENDING, '待定清单必须与本文判据一致（Stage G 前清零）');
assert.deepEqual([...facade.CORE_SUPPORT], SUPPORT, '支撑清单必须与 core/support/ 一致');
for (const m of CORE) assert.ok(facade[camel(m)], `门面必须转发 ${m}（命名空间名 ${camel(m)}）`);
assert.equal(typeof facade.createMemoryEngine, 'function');
assert.equal(typeof facade.createDecisionBrain, 'function');
for (const name of ALL_FLAT) assert.ok(name in facade, `门面必须扁平导出 ${name}（Stage B1 宿主咬合面）`);
const FACE_KEYS = ['CORE_API_VERSION', 'CORE_MODULES', 'CORE_REV', 'CORE_PENDING', 'CORE_SUPPORT',
  'createMemoryEngine', 'createDecisionBrain'];
const extra = Object.keys(facade).filter((k) => !FACE_KEYS.includes(k) && !CORE.some((m) => camel(m) === k) && !ALL_FLAT.includes(k));
assert.deepEqual(extra, [], `门面不许悄悄加口子（多出来：${extra.join(',')}）；要加就显式改这份快照`);

// ── 6. rev 单实例：core 内 specifier 的 rev、shim 的 rev、CORE_REV 必须同值 ──
assert.equal(facade.CORE_REV, REV, 'CORE_REV 必须与 import 用的 rev 同值');
// 只看 import 说明符里的 rev——注释里提一句旧 rev 不该算数（第一版就这么误报过）。
const revs = new Set();
const addRevs = (file) => { for (const spec of importSpecs(file)) for (const hit of spec.matchAll(/[?&]rev=([A-Za-z0-9._-]+)/g)) revs.add(hit[1]); };
for (const [, path] of scanFiles) addRevs(path);
for (const m of CORE) addRevs(shimOf(m));
assert.deepEqual([...revs], [REV], `rev 必须全仓同值，否则模块实例分裂（实见：${[...revs].join(',')}）`);

// ── 7. 功能冒烟：临时目录里真跑一轮（证明 core 能脱离 CoreEcho 独立工作）──
const dir = mkdtempSync(join(tmpdir(), 'core-boundary-'));
try {
  const engine = facade.createMemoryEngine({ paths: facade.memoryCard.resolveMemoryCardPaths(dir), config: {}, now: () => Date.now() });
  assert.ok(Object.isFrozen(engine), '引擎句柄冻结');
  assert.throws(() => facade.createMemoryEngine({}), TypeError, '没给 paths 必须当场抛，不要拖到写盘时才炸');

  let card = engine.load() ?? engine.createEmpty();
  const added = engine.add(card, { text: '今天楼下的火锅店倒闭了，有点难过', speaker: '她', senderId: '10001' });
  assert.ok(added && added.record, '入库返回新记录');
  engine.save(card); // 关键语义：maintain 是从盘里读的，内存 card 不先落盘就不会被维护到
  const out = engine.maintain({});
  assert.ok(out && out.card && Array.isArray(out.card.records) && out.card.records.length >= 1, '维护后卡里至少一条');
  card = out.card;
  const saved = engine.save(card);
  assert.ok(saved && typeof saved === 'object', 'save 返回状态');
  assert.ok(existsSync(join(dir, 'memory-card.json')), '记忆卡落盘');
  const block = engine.readBlock('qq');
  assert.ok(typeof block === 'string' && block.length > 0, '能读回注入块（core 自己会渲染）');

  const snap = engine.snapshot(card);
  assert.ok(Object.isFrozen(snap) && Array.isArray(snap.records), 'snapshot 是冻结副本');
  assert.throws(() => { snap.records.push({}); }, TypeError, '冻结副本推不进去（插件改不动存储）');
  assert.ok(!Object.keys(engine).some((k) => /^set$|^write$|^records$/.test(k)), '引擎上没有裸露的 records 写通道');

  const brain = facade.createDecisionBrain({ card, config: {} });
  assert.ok(Object.isFrozen(brain), '决策脑句柄冻结');
  const verdict = brain.query({ message: '你还记得那家火锅店吗', context: { venue: 'private' } });
  assert.ok(verdict && typeof verdict === 'object', '决策脑能出结果');
  assert.ok(typeof brain.promptBlock(verdict) === 'string', '决策脑能渲染提示词块');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function camel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

// ── 8. 分层不变式（v2 判据的机械保证）──────────────────────────────────────
// (a) support 是地板：它可以 import 别的 support，但不许反过来 import 机制层（否则支撑就长成了机制）。
const SUPPORT_ENTRY = new Set(SUPPORT.map((m) => resolve(supportDir, `${m}.js`)));
for (const [, path] of scanFiles.filter(([l]) => l.startsWith('support/'))) {
  for (const spec of importSpecs(path)) {
    if (!spec.startsWith('.')) continue;
    const target = resolve(dirname(path), spec.split('?')[0]);
    assert.ok(SUPPORT_ENTRY.has(target), `support 只许 import support，不许反向依赖机制层：${spec}`);
  }
}
// (b) 机制层与 support 之间只在 support 白名单内连接：出现白名单外的支撑文件必须显式扩清单。
for (const [, path] of scanFiles.filter(([l]) => !l.startsWith('support/'))) {
  for (const spec of importSpecs(path)) {
    if (!spec.startsWith('.')) continue;
    const target = resolve(dirname(path), spec.split('?')[0]);
    if (target.startsWith(supportDir)) {
      assert.ok(SUPPORT_ENTRY.has(target), `机制层 import 了一个不在白名单里的支撑模块：${spec}（要就显式加进 CORE_SUPPORT）`);
    }
  }
}
// (c) 待定模块必须自己声明，别让 [core-pending] 悄悄消失（Stage G 清零时这条会一起改）。
for (const m of PENDING) {
  const src = readFileSync(join(coreDir, `${m}.js`), 'utf8');
  assert.ok(/\[core-pending\]/.test(src), `${m} 属待定，文件头必须有 [core-pending] 标记，否则 Stage G 会忘了清`);
}
for (const m of SUPPORT) {
  const src = readFileSync(join(supportDir, `${m}.js`), 'utf8');
  assert.ok(/\[core-support\]/.test(src), `core/support/${m}.js 必须标注 [core-support] 非设计稿机制，别让它冒充机制`);
}

console.log(`core-boundary: 8 节全过（core 顶层 ${files.length} 文件 / 机制 ${MECHANISM.length} + 待定 ${PENDING.length} + 支撑 ${SUPPORT.length} = ${CORE.length} 模块 / rev ${REV}）`);
