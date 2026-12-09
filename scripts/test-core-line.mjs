// 独立单测：src/bridge/core-line.js（依赖注入工厂，Phase 5 第一波抽出的 CORE 提示词接线块）
// 用假 deps 精确观察三态判断、子引擎配置、shadow 落盘、失败节流，不碰真实 bridge。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCoreLine, CORE_LINE_VERSION } from '../src/bridge/core-line.js';
import { tierRecordFilter } from '../src/memory-orchestration.js';
import { DEFAULT_TIER_CONFIG } from '../src/memory-tier.js';
// [localpatch:tier-single-source] 档位口径的真源。以前 core-line 自己写死门槛数组，
// 抬阈值时漏改过一次；现在它只拿着注入进来的这个函数算，测试也就拿同一个来对账。
import { relationTierOfPoints, RELATION_POINTS_THRESHOLDS } from '../src/venue-gate.js';

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'core-line-')); }

// 构造一套记录调用的假依赖 + 可控配置
function makeDeps(overrides = {}) {
  const calls = { query: [], shadow: [], prompt: [], logs: [], bridgeLogs: [] };
  let settings = { memoryCard: { core: {} } };
  const deps = {
    fs, path, coreDir: tmpdir(),
    log: (...a) => calls.logs.push(a.join(' ')),
    appendBridgeLog: (s) => calls.bridgeLogs.push(s),
    readUnifiedMemorySettings: () => settings,
    normalizeCoreTerminalConfig: (cfg) => ({ ...cfg, normalized: true }),
    readMemoryCardForRecall: () => ({ records: [{ id: 'm1', text: '你好' }] }),
    selectVisibleRecords: (card) => card.records,
    getOwnerQQ: () => '123',
    personRelations: () => ({ people: {} }),
    personFocusV2: () => null,
    queryCore: (env) => { calls.query.push(env); return { decision: '趋近', affect: { tone: 'warm' } }; },
    coreShadowRecord: (rec) => { calls.shadow.push(rec); return { v: 2, ...rec }; },
    corePromptBlock: (out, opt) => { calls.prompt.push({ out, opt }); return '【判断倾向】趋近'; },
    // [localpatch:tier-single-source] core-line 不再自己算档位，靠注入。
    relationTierOfPoints,
    ...overrides,
  };
  return { deps, calls, setSettings: (s) => { settings = s; } };
}

test('常量 + 返回值冻结', () => {
  assert.equal(CORE_LINE_VERSION, 1);
  const { deps } = makeDeps();
  const api = createCoreLine(deps);
  assert.ok(Object.isFrozen(api));
  assert.equal(typeof api.corePromptLine, 'function');
  assert.equal(typeof api.appendCoreShadow, 'function');
});

test('都不开 → 零成本返回空，queryCore 不被调用', () => {
  const { deps, calls } = makeDeps();
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('group:456', '晚上吃什么', {}), '');
  assert.equal(calls.query.length, 0);
  assert.equal(calls.prompt.length, 0);
});

test('shadow 模式：子引擎全开 + 写影子 + 不注入 prompt', () => {
  const { deps, calls, setSettings } = makeDeps();
  setSettings({ memoryCard: { core: { shadow: true, venueGate: false, predict: false } } });
  const { corePromptLine } = createCoreLine(deps);
  const out = corePromptLine('group:456', '晚上吃什么', {});
  assert.equal(out, '');
  assert.equal(calls.query.length, 1);
  assert.equal(calls.prompt.length, 0, 'shadow 绝不注入');
  assert.equal(calls.shadow.length, 1);
  // 子引擎全开（即便配置里写了 false，shadow 仍强制 enabled）
  const cfg = calls.query[0].config;
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.venueGate.enabled, true);
  assert.equal(cfg.predict.enabled, true);
  assert.equal(cfg.schema.enabled, true);
  assert.equal(cfg.liking.enabled, true);
  assert.equal(cfg.normalized, true);
  // 影子文件真的写了一行
  const file = path.join(deps.coreDir, 'core-shadow.jsonl');
  assert.ok(fs.existsSync(file));
  const line = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  assert.equal(line.v, 2);
});

test('enabled 模式：子引擎按显式配置 + 注入 prompt + 不写影子', () => {
  const { deps, calls, setSettings } = makeDeps();
  setSettings({ memoryCard: { core: { enabled: true, venueGate: false, predict: { enabled: true }, maxChars: 320 } } });
  const { corePromptLine } = createCoreLine(deps);
  const out = corePromptLine('private:999', '在吗', {});
  assert.equal(out, '【判断倾向】趋近');
  assert.equal(calls.prompt.length, 1);
  assert.equal(calls.prompt[0].opt.maxChars, 320);
  assert.equal(calls.shadow.length, 0, 'enabled 不写影子');
  const cfg = calls.query[0].config;
  assert.equal(cfg.venueGate.enabled, false, '显式 false 被尊重');
  assert.equal(cfg.predict.enabled, true);
  // venue 判定：private: → private
  assert.equal(calls.query[0].context.venue, 'private');
});

test('enabled + telemetry:true → 注入照旧，另落一行 mode:fire；默认不落', () => {
  const { deps, calls, setSettings } = makeDeps();
  setSettings({ memoryCard: { core: { enabled: true } } });
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('private:999', '在吗', {}), '【判断倾向】趋近');
  assert.equal(calls.shadow.length, 0, 'telemetry 默认关：点火不写影子');

  setSettings({ memoryCard: { core: { enabled: true, telemetry: true } } });
  assert.equal(corePromptLine('private:999', '在吗', {}), '【判断倾向】趋近', '写观测账不影响注入');
  assert.equal(calls.prompt.length, 2);
  assert.equal(calls.shadow.length, 1);
  const file = path.join(deps.coreDir, 'core-shadow.jsonl');
  const line = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  assert.equal(line.mode, 'fire', 'fire 行带 mode 标记，和 shadow 行区分得开');
  assert.equal(line.v, 2);
});

test('telemetry 记账抛错 → 注入不受影响（观测失败不许吃掉决策块）', () => {
  const { deps, setSettings } = makeDeps({
    coreShadowRecord: () => { throw new Error('boom'); },
  });
  setSettings({ memoryCard: { core: { enabled: true, telemetry: true } } });
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('private:999', '在吗', {}), '【判断倾向】趋近');
});

test('enabled + shadow 同时给：shadow 优先，不点火', () => {
  const { deps, calls, setSettings } = makeDeps();
  setSettings({ memoryCard: { core: { enabled: true, shadow: true } } });
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('group:456', 'hi', {}), '');
  assert.equal(calls.prompt.length, 0);
  assert.equal(calls.shadow.length, 1);
});

test('group: → semi-public；无记忆卡 → records 空但不崩', () => {
  const { deps, calls, setSettings } = makeDeps({ readMemoryCardForRecall: () => null });
  setSettings({ memoryCard: { core: { enabled: true } } });
  const { corePromptLine } = createCoreLine(deps);
  corePromptLine('group:456', 'hi', {});
  assert.equal(calls.query[0].context.venue, 'semi-public');
  assert.deepEqual(calls.query[0].card.records, []);
});

test('好感档位阈值 + 自己人未批准压到亲近(3)', () => {
  const { deps, calls, setSettings } = makeDeps();
  // 档位门槛 2026-12-09 抬到 [0,12,30,55,100]，自己人 100。
  // 这里的数字跟着门槛走，别再写死 45/12——写死过一次就碎过一次。
  let people = { '999': { points: 60 } }; // tier 3 亲近，未批准
  deps.personRelations = () => ({ people });
  deps.personFocusV2 = () => ({ uin: '999' });
  setSettings({ memoryCard: { core: { shadow: true } } });
  const { corePromptLine } = createCoreLine(deps);
  corePromptLine('private:999', 'hi', {});
  assert.equal(calls.query[0].context.relation, 3, '60 份是亲近（55~99）');
  // 到 100 份但没批准：压在亲近
  people = { '999': { points: 100 } };
  calls.query.length = 0;
  corePromptLine('private:999', 'hi', {});
  assert.equal(calls.query[0].context.relation, 3, '100 份但未批准，必须压到亲近');
  // 批准后保留 4
  people = { '999': { points: 100, ownerApproved: true } };
  calls.query.length = 0;
  corePromptLine('private:999', 'hi', {});
  assert.equal(calls.query[0].context.relation, 4);
  // 阈值边界：points 30 → tier 2
  people = { '999': { points: 30 } };
  calls.query.length = 0;
  corePromptLine('private:999', 'hi', {});
  assert.equal(calls.query[0].context.relation, 2);
});

test('[tier-single-source] 缺 relationTierOfPoints 必须构造期 TypeError（不静默按 0 档算）', () => {
  // 静默退回 0 档的后果：私密记录对所有人可见。宁可早炸。
  const { deps } = makeDeps();
  delete deps.relationTierOfPoints;
  assert.throws(() => createCoreLine(deps), /relationTierOfPoints/);
  // 传了但不是函数，同样要炸
  const bad = makeDeps({ relationTierOfPoints: 'nope' });
  assert.throws(() => createCoreLine(bad.deps), /relationTierOfPoints/);
});

test('[tier-single-source] 档位真的来自注入的函数，不是本地另写一份', () => {
  // 换一个「全都算成 1 档」的假口径：如果 core-line 还偷偷自己算，这个测试会红。
  const fakeTier = () => 1;
  const { deps, calls, setSettings } = makeDeps({ relationTierOfPoints: fakeTier });
  deps.personRelations = () => ({ people: { '999': { points: 999, ownerApproved: true } } });
  deps.personFocusV2 = () => ({ uin: '999' });
  setSettings({ memoryCard: { core: { shadow: true } } });
  const { corePromptLine } = createCoreLine(deps);
  corePromptLine('private:999', 'hi', {});
  assert.equal(calls.query[0].context.relation, 1, '注入口径说了算，999 份也得是 1 档');
});

test('[tier-single-source] 每档边界都跟 core 的 RELATION_POINTS_THRESHOLDS 对得上', () => {
  // 注意：createCoreLine 在**构造时**就把 personRelations 解构成闭包了，之后再改
  // deps.personRelations 不会生效——所以这里改的是闭包里的可变变量。
  let people = { '999': { points: 0, ownerApproved: true } };
  const { deps, calls, setSettings } = makeDeps({
    personRelations: () => ({ people }),
    personFocusV2: () => ({ uin: '999' }),
  });
  setSettings({ memoryCard: { core: { shadow: true } } });
  const { corePromptLine } = createCoreLine(deps);
  RELATION_POINTS_THRESHOLDS.forEach((th, tier) => {
    // 自己人不批准会被压一档，所以这里统一给 ownerApproved，专测「份数→档位」本身
    people = { '999': { points: th, ownerApproved: true } };
    calls.query.length = 0;
    corePromptLine('private:999', 'hi', {});
    assert.equal(calls.query[0].context.relation, tier, `${th} 份应为 ${tier} 档`);
    // 差一份就该退回上一档（tier 0 没有上一档）
    if (tier > 0) {
      people = { '999': { points: th - 1, ownerApproved: true } };
      calls.query.length = 0;
      corePromptLine('private:999', 'hi', {});
      assert.equal(calls.query[0].context.relation, tier - 1, `${th - 1} 份还不该是 ${tier} 档`);
    }
  });
});

test('失败返回空 + 60 秒节流（不刷日志、不崩链路）', () => {
  let n = 0;
  const { deps, calls } = makeDeps({
    readUnifiedMemorySettings: () => { n++; throw new Error('boom'); },
  });
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('group:456', 'hi', {}), '');
  assert.equal(corePromptLine('group:456', 'hi', {}), '');
  assert.equal(n, 2, '两次都尝试了');
  assert.equal(calls.bridgeLogs.length, 1, '但 60s 内只记 1 次失败日志');
});

test('appendCoreShadow 写失败静默不抛', () => {
  const { deps, calls } = makeDeps({
    path: { join: () => { throw new Error('bad path'); } },
  });
  const { appendCoreShadow } = createCoreLine(deps);
  assert.doesNotThrow(() => appendCoreShadow({ v: 2 }));
  assert.equal(calls.logs.length, 1);
});

test('appendCoreShadow 超 8MB 轮转 .1', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'core-shadow.jsonl');
  fs.writeFileSync(file, 'x'.repeat(8 * 1024 * 1024 + 10));
  const { deps } = makeDeps({ coreDir: dir });
  const { appendCoreShadow } = createCoreLine(deps);
  appendCoreShadow({ v: 2, hello: 'world' });
  assert.ok(fs.existsSync(file + '.1'), '旧文件滚成 .1');
  const line = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  assert.equal(line.hello, 'world');
});

// ── [localpatch:core-schema-wiring / core-liking-who] 透传图式 + 眼前这人的对象键 ──
// 背景（2026-11-23）：shadow 跑了两天 189 条记录，schemaCount 恒为 0——记忆卡里明明有 32 个图式，
// 原因是这里只传了 { records }，把 card.schemas 丢了（queryCore 的 schema.source 默认 'card'
// 是读持久化图式的，拿不到就恒空）。who 则是为了让「心里的账」精确绑定眼前这个人。

test('透传 card.schemas 给 queryCore（图式不能在这层丢）', () => {
  const schemas = [{ id: 'sch_1', centroid: '和主人在吃火锅', memberIds: ['m1'], memberCount: 1 }];
  const { deps, calls, setSettings } = makeDeps({
    readMemoryCardForRecall: () => ({ records: [{ id: 'm1', text: '你好' }], schemas }),
  });
  setSettings({ memoryCard: { core: { shadow: true } } });
  const { corePromptLine } = createCoreLine(deps);
  corePromptLine('group:456', '晚上吃什么', {});
  assert.equal(calls.query.length, 1);
  assert.deepEqual(calls.query[0].card.records, [{ id: 'm1', text: '你好' }]);
  assert.deepEqual(calls.query[0].card.schemas, schemas);
});

test('who：主人算 owner，群友算 qq:<QQ>，认不出就算空', () => {
  const cases = [
    [{ people: { 123: { points: 50, ownerApproved: true } } }, { uin: '123' }, 'owner'],
    [{ people: { abc: { points: 8 } } }, { uin: 'abc' }, 'qq:abc'],
    [{ people: {} }, { uin: '999', isOwner: true }, 'owner'],
    [{ people: {} }, null, ''],
  ];
  for (const [relDb, focus, expected] of cases) {
    const { deps, calls, setSettings } = makeDeps({
      personRelations: () => relDb,
      personFocusV2: () => focus,
    });
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('private:123', '在吗', {});
    assert.equal(calls.query[0].context.who, expected, `focus=${JSON.stringify(focus)}`);
  }
});

// ── [localpatch:core-semantic-recall] 第四参 semanticScores 透传 ───────────────
// 语义相关度表由 bridge 侧（异步上下文）算好，经 corePromptLine 第四参传给 queryCore。
// 不传 / null / 非 Map 都必须与旧签名行为一致（向后兼容）。

test('semanticScores：传入 Map 时透传给 queryCore，不传时为 null（向后兼容）', () => {
  const sem = new Map([['楼下的火锅店倒闭了', 0.8]]);
  const withSem = (() => {
    const { deps, calls, setSettings } = makeDeps({});
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('private:123', '那家店关门了', {}, sem);
    return calls.query[0].context.semanticScores;
  })();
  assert.ok(withSem && withSem.get('楼下的火锅店倒闭了') === 0.8, 'Map 应原样透传');

  const withoutSem = (() => {
    const { deps, calls, setSettings } = makeDeps({});
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('private:123', '那家店关门了', {}); // 旧三参调用
    return calls.query[0].context.semanticScores;
  })();
  assert.equal(withoutSem, null, '不传第四参时 context.semanticScores 应为 null');
});

// ── [localpatch:core-sender-direct] 第五参 sender 直传 ────────────────────────
// 背景：群聊里「本轮消息不是最后一条」时，personFocusV2 的「最近一个说话的成员」推断会偏；
// bridge 侧把触发唤醒那条消息的 {userId, isOwner} 直接透传（确定事实），推断只做兜底。

test('sender 直传：给了 sender 时用它的 userId（不看 personFocusV2），没给时退回推断', () => {
  // 直接透传：sender.userId='777' 优先，personFocusV2 根本不会被调用
  const direct = (() => {
    let focusCalled = false;
    const { deps, calls, setSettings } = makeDeps({
      personFocusV2: () => { focusCalled = true; return { uin: '999' }; },
    });
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('group:456', '在吗', {}, null, { userId: '777', isOwner: false });
    return { who: calls.query[0].context.who, focusCalled };
  })();
  assert.equal(direct.focusCalled, false, '给了 sender 就不该走 personFocusV2 推断');
  assert.equal(direct.who, 'qq:777');

  // 不传 sender → 旧路径（personFocusV2 兜底），向后兼容
  const legacy = (() => {
    const { deps, calls, setSettings } = makeDeps({
      personFocusV2: () => ({ uin: '999' }),
    });
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('group:456', '在吗', {});
    return calls.query[0].context.who;
  })();
  assert.equal(legacy, 'qq:999');

  // sender.userId 为空串 → 也退回推断
  const emptySender = (() => {
    const { deps, calls, setSettings } = makeDeps({
      personFocusV2: () => ({ uin: '888' }),
    });
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('group:456', '在吗', {}, null, { userId: '', isOwner: true });
    return calls.query[0].context.who;
  })();
  assert.equal(emptySender, 'qq:888');

  // sender.isOwner=true → 映射 owner 桶
  const ownerDirect = (() => {
    const { deps, calls, setSettings } = makeDeps({});
    setSettings({ memoryCard: { core: { shadow: true } } });
    const { corePromptLine } = createCoreLine(deps);
    corePromptLine('group:456', '在吗', {}, null, { userId: '123', isOwner: true });
    return calls.query[0].context.who;
  })();
  assert.equal(ownerDirect, 'owner');
});


// ── [localpatch:core-tier-pool] tier 池记账（2026-12-06 用户 m01017）────────────
// 背景：tier.enabled 的 recordFilter 只被渲染层消费，core 终端仍拿全量可见记录 →
// 「终端判倾向的池」和「注入块写出来的池」不是同一个。本版只记账不改行为：
// 额外落 poolTotal/poolActive 两个数，观察一轮再决定要不要真接。

function tierFixture() {
  const now = Date.now();
  return [
    // 新 + 权重够 → active
    { id: 'a', text: '新的', weight: 1.2, createdAt: new Date(now - 3600e3).toISOString() },
    // 出了活跃窗 → vector
    { id: 'b', text: '旧的', weight: 0.6, createdAt: new Date(now - 30 * 864e5).toISOString() },
    // 权重太低 → archive
    { id: 'c', text: '轻的', weight: 0.1, createdAt: new Date(now - 3600e3).toISOString() },
    // 夹在 0.35/0.40 与当前 0.5 之间 → 阈值影子才看得出差别
    { id: 'd', text: '中间', weight: 0.42, createdAt: new Date(now - 3600e3).toISOString() },
  ];
}

test('tier.enabled + 注入口径 → fire 行带 poolTotal/poolActive，且终端仍吃全量', () => {
  const recs = tierFixture();
  const { deps, calls, setSettings } = makeDeps({
    readMemoryCardForRecall: () => ({ records: recs }),
    tierRecordFilter,
  });
  setSettings({ memoryCard: { core: { enabled: true, telemetry: true }, tier: { enabled: true, activeDays: 7, activeMinW: 0.5, archiveMaxW: 0.3 } } });
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('private:999', '在吗', {}), '【判断倾向】趋近');
  assert.equal(calls.query[0].card.records.length, 4, '不改行为：终端仍拿全量可见记录');
  const line = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'core-shadow.jsonl'), 'utf8').trim());
  assert.equal(line.mode, 'fire');
  assert.equal(line.poolTotal, 4);
  assert.equal(line.poolActive, 1, '只有「新 + 权重够」那条算 active');
  // [localpatch:core-tier-shadow] 阈值影子：0.5 之外再按 0.35/0.40/0.45 各数一次
  assert.deepEqual(line.poolShadow, { 0.35: 2, 0.4: 2, 0.45: 1 }, '0.42 那条只在阈值 ≤0.42 时算 active；0.1 与 30 天前的两条永远不过');
});

test('tier.shadowActiveMinW 可覆盖阈值表；当前阈值本身不重复记；脏值忽略', () => {
  const recs = tierFixture();
  const { deps, setSettings } = makeDeps({ readMemoryCardForRecall: () => ({ records: recs }), tierRecordFilter });
  // activeDays 用 20（不是 30）：fixture 里「旧的」正好 30 天，卡在 activeDays=30 的边界上会因毫秒抖动翻面，测阈值表没必要掺这个变量
  setSettings({ memoryCard: { core: { enabled: true, telemetry: true }, tier: { enabled: true, activeDays: 20, activeMinW: 0.5, archiveMaxW: 0.3, shadowActiveMinW: [0.5, 0.45, 'x', -1, 0.42] } } });
  createCoreLine(deps).corePromptLine('private:999', '在吗', {});
  const line = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'core-shadow.jsonl'), 'utf8').trim());
  // 0.5 等于当前值 → 跳过；'x' / -1 → 丢弃；0.42 保留（0.42 那条自己 weight=0.42，weight>=minW 成立 → active）
  assert.deepEqual(line.poolShadow, { 0.45: 1, 0.42: 2 });
});

test('tier 关 或 没注入 tierRecordFilter → fire 行不带 pool 字段（旧样）', () => {
  // (a) tier.enabled=false
  const a = makeDeps({ readMemoryCardForRecall: () => ({ records: tierFixture() }), tierRecordFilter });
  a.setSettings({ memoryCard: { core: { enabled: true, telemetry: true }, tier: { enabled: false } } });
  createCoreLine(a.deps).corePromptLine('private:999', '在吗', {});
  const lineA = JSON.parse(fs.readFileSync(path.join(a.deps.coreDir, 'core-shadow.jsonl'), 'utf8').trim());
  assert.equal('poolTotal' in lineA, false);

  // (b) harness 之类没注入过滤器
  const b = makeDeps({ readMemoryCardForRecall: () => ({ records: tierFixture() }) });
  b.setSettings({ memoryCard: { core: { enabled: true, telemetry: true }, tier: { enabled: true } } });
  createCoreLine(b.deps).corePromptLine('private:999', '在吗', {});
  const lineB = JSON.parse(fs.readFileSync(path.join(b.deps.coreDir, 'core-shadow.jsonl'), 'utf8').trim());
  assert.equal('poolTotal' in lineB, false);
});

test('过滤器自己抛错 → 记账照写、注入照旧（观测失败绝不吃掉决策块）', () => {
  const { deps, setSettings } = makeDeps({
    readMemoryCardForRecall: () => ({ records: tierFixture() }),
    tierRecordFilter: () => { throw new Error('bad tier'); },
  });
  setSettings({ memoryCard: { core: { enabled: true, telemetry: true }, tier: { enabled: true } } });
  const { corePromptLine } = createCoreLine(deps);
  assert.equal(corePromptLine('private:999', '在吗', {}), '【判断倾向】趋近');
  const line = JSON.parse(fs.readFileSync(path.join(deps.coreDir, 'core-shadow.jsonl'), 'utf8').trim());
  assert.equal(line.mode, 'fire');
  assert.equal('poolTotal' in line, false);
});

// [localpatch:tier-defaults-single-source] 两处默认值必须同源（以前 filter 写死 1.0、memory-tier 是 0.5）
test('tierRecordFilter 的默认窗口与 DEFAULT_TIER_CONFIG 一致', () => {
  const now = Date.now();
  const rec = (weight, ageDays) => ({ weight, createdAt: new Date(now - ageDays * 864e5).toISOString() });
  const keep = tierRecordFilter({});   // 不传任何配置
  // activeMinW=0.5：W=0.6 在窗内必过；W=0.1 必归档
  assert.equal(keep(rec(0.6, 1)), true);
  assert.equal(keep(rec(0.1, 1)), false);
  // activeDays=7：第 10 天出窗
  assert.equal(keep(rec(1.2, 10)), false);
  assert.equal(keep(rec(1.2, 1)), true);
  assert.equal(DEFAULT_TIER_CONFIG.activeDays, 7);
  assert.equal(DEFAULT_TIER_CONFIG.activeMinW, 0.5);
});
