// memory-consolidation（§27 三机制）回归：默认关 / 效价翻转合并 / 闪光灯 / 睡眠巩固 / 休眠判断。
// 每个用例都用**会触发机制的输入**，并验证「不动入参 + 冻结 + 不变式」。
// 运行：node scripts/test-memory-consolidation.mjs
import assert from 'node:assert/strict';
import {
  CONSOLIDATION_VERSION, DEFAULT_CONSOLIDATION_CONFIG, normalizeConsolidationConfig,
  resolveByTarget, applyFlashbulb, flashbulbDecayFactor, shouldSleep, sleepConsolidate,
} from '../src/memory-consolidation.js';
import { W_MAX } from '../src/forgetting-curve.js';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass += 1; };
const near = (a, b) => Math.abs(a - b) < 0.0005;
const mk = (o = {}) => ({
  id: 'mem_1', target: '主人', weight: 2.0, confidence: 0.6,
  eValencePos: 0.7, eValenceNeg: 0.1, eArousal: 0.5, eIntensity: 0.6, eLabel: '正面',
  ...o,
});

// ── 1. 常量 / 默认关 ────────────────────────────────────────────────────────
ok(CONSOLIDATION_VERSION === 1, '版本');
ok(DEFAULT_CONSOLIDATION_CONFIG.enabled === false, '默认关（灰度纪律）');
ok(DEFAULT_CONSOLIDATION_CONFIG.wMax === W_MAX, 'W_MAX 复用 forgetting-curve（同刻度）');
const cfgOn = normalizeConsolidationConfig({ enabled: true });
ok(cfgOn.enabled === true, '显式开');
ok(normalizeConsolidationConfig({}).enabled === false, '不给就是关');
ok(normalizeConsolidationConfig({ conflictTheta: 99 }).conflictTheta === 1, '阈值收口到 [0,1]');
ok(normalizeConsolidationConfig({ flashDecayFactor: 0 }).flashDecayFactor >= 0.05, '衰减因子有下限');

// ── 2. §27a 效价翻转合并 ─────────────────────────────────────────────────────
{
  const existing = [mk()]; // 正面 V=+0.6
  const incoming = mk({ id: 'new', target: '主人', eValencePos: 0.05, eValenceNeg: 0.75, eIntensity: 0.8, eLabel: '负面', gist: '她后来对这个人失望了', text: '我再也不信他' });
  const r = resolveByTarget(incoming, existing, cfgOn);
  ok(r.action === 'update', `正→负 判定为 update（实际 ${r.action}）`);
  ok(r.reason === 'valence-flip', 'reason=valence-flip');
  ok(r.targetId === 'mem_1', '合并目标是旧记录 id');
  ok(r.record.id === 'mem_1', '合并后保留旧 id（是更新不是新建）');
  ok(near(r.record.weight, 2.5), `W +0.5（实际 ${r.record.weight}）`);
  ok(near(r.record.confidence, 0.65), `置信 +0.05（实际 ${r.record.confidence}）`);
  ok(r.record.eValenceNeg === 0.75 && r.record.eValencePos === 0.05, '效价用新的');
  ok(r.record.eLabel === '负面', 'label 用新的');
  ok(r.record.gist === '她后来对这个人失望了', 'gist 用新的');
  ok(Array.isArray(r.record.versions) && r.record.versions.length === 1, 'versions 记一条');
  ok(r.record.versions[0].why === 'update', '版本原因 update');
  ok(Object.isFrozen(r) && Object.isFrozen(r.record), '返回冻结');
  ok(existing[0].eValencePos === 0.7 && existing[0].weight === 2.0, '不动入参 existing');

  // 非冲突：同向（都正）
  const same = resolveByTarget(mk({ id: 'new', target: '主人', eValencePos: 0.8, eValenceNeg: 0.05 }), existing, cfgOn);
  ok(same.action === 'add', '同向效价不合并');
  ok(same.record.id === 'new', 'add 时返回 incoming 原样');

  // 非冲突：符号相反但幅度不够（弱信号）
  const weak = resolveByTarget(mk({ id: 'new', target: '主人', eValencePos: 0.05, eValenceNeg: 0.1 }), existing, cfgOn);
  ok(weak.action === 'add', `弱信号不判冲突（|V|=0.05 < 0.3）`);

  // 非冲突：target 不同
  const other = resolveByTarget(mk({ id: 'new', target: '甲', eValencePos: 0, eValenceNeg: 0.9 }), existing, cfgOn);
  ok(other.action === 'add', '不同 target 不合并');

  // 无 target → 不合并
  const noTarget = resolveByTarget({ id: 'x', eValencePos: 0, eValenceNeg: 0.9 }, existing, cfgOn);
  ok(noTarget.action === 'add', '没 target 不合并（不猜）');

  // 空 existing
  ok(resolveByTarget(mk({ target: '主人', eValencePos: 0, eValenceNeg: 0.9 }), [], cfgOn).action === 'add', '空表 add');

  // 置信封顶 1（confBoost 配很大也不越界）
  const bigBoost = normalizeConsolidationConfig({ enabled: true, confBoost: 5 });
  const capped = resolveByTarget(mk({ target: '主人', eValencePos: 0, eValenceNeg: 0.9 }), [mk({ confidence: 0.9 })], bigBoost);
  ok(capped.record.confidence === 1, `confidence 封顶 1（实际 ${capped.record.confidence}）`);

  // 取最后一条同 target（reversed 语义）
  const two = [mk({ id: 'old1', target: '主人', eValencePos: 0.7, eValenceNeg: 0.1 }), mk({ id: 'old2', target: '主人', eValencePos: 0.6, eValenceNeg: 0.1, weight: 5 })];
  const last = resolveByTarget(mk({ target: '主人', eValencePos: 0, eValenceNeg: 0.8 }), two, cfgOn);
  ok(last.targetId === 'old2', `合并到最新那条（实际 ${last.targetId}）`);
}

// ── 3. §27b 闪光灯 ──────────────────────────────────────────────────────────
{
  const rec = mk({ eIntensity: 0.9 });
  const flash = applyFlashbulb(rec, 0.9, { venue: 'private', who: '主人' }, cfgOn);
  ok(flash.flashbulb === true, '高惊讶+高情绪 → 打标');
  ok(flash.snapshot && flash.snapshot.venue === 'private', '存了情景快照');
  ok(near(flash.weight, 3.5), `W +1.5（实际 ${flash.weight}）`);
  ok(flash.confidence === 1, '置信拉满');
  ok(flash.flashDecayFactor === 0.5, '记衰减因子（spec-sync v33: 0.3→0.5）');
  ok(Object.isFrozen(flash), '返回冻结');
  ok(rec.flashbulb === undefined && rec.weight === 2.0, '不动入参');

  // 惊讶不够
  ok(applyFlashbulb(rec, 0.3, {}, cfgOn).flashbulb === undefined, '惊讶不够不打标');
  // 强度不够
  ok(applyFlashbulb(mk({ eIntensity: 0.2 }), 0.95, {}, cfgOn).flashbulb === undefined, '强度不够不打标');

  // 衰减因子：闪光灯 0.5（spec-sync v33），普通 1
  ok(flashbulbDecayFactor(flash, cfgOn) === 0.5, '闪光灯衰减乘子 0.5');
  ok(flashbulbDecayFactor(rec, cfgOn) === 1, '普通记忆衰减乘子 1');
}

// ── 4. §27c 休眠判断 ────────────────────────────────────────────────────────
{
  const now = 1795249980000;
  ok(shouldSleep({ lastActivityAt: now - 3600_000, now, recordCount: 10, config: cfgOn }).shouldSleep === true, '空闲 1h → 该睡');
  const active = shouldSleep({ lastActivityAt: now - 60_000, now, recordCount: 10, config: cfgOn });
  ok(active.shouldSleep === false && active.reason === 'still-active', '刚活动过不睡');
  ok(shouldSleep({ lastActivityAt: now - 3600_000, now, recordCount: 10, config: DEFAULT_CONSOLIDATION_CONFIG }).reason === 'disabled', '关着不睡');
  ok(shouldSleep({ lastActivityAt: now - 3600_000, now, recordCount: 0, config: cfgOn }).reason === 'too-few-records', '记录太少不睡');
  ok(shouldSleep({ lastActivityAt: NaN, now, recordCount: 10, config: cfgOn }).idleMs === 0, '坏时间戳不崩');
}

// ── 5. §27c 睡眠巩固 ────────────────────────────────────────────────────────
{
  const now = 1795249980000;
  const records = [
    mk({ id: 'hi', weight: 3.0, confidence: 0.5, eIntensity: 0.8, eValencePos: 0.6, eValenceNeg: 0.1, eArousal: 0.7 }),
    mk({ id: 'lo', weight: 0.5, confidence: 0.4, eIntensity: 0.6, eValencePos: 0.2, eValenceNeg: 0.3, eArousal: 0.4 }),
    mk({ id: 'flash', weight: 0.5, flashbulb: true, eIntensity: 0.9 }),
  ];
  const snap = JSON.stringify(records);
  const out = sleepConsolidate(records, cfgOn, now);
  ok(out.replayed === 1 && out.decayed === 2, `重放 1 / 衰减 2（实际 ${out.replayed}/${out.decayed}）`);
  const hi = out.records.find((r) => r.id === 'hi');
  const lo = out.records.find((r) => r.id === 'lo');
  const fl = out.records.find((r) => r.id === 'flash');
  ok(near(hi.weight, 3.03), `高 W 重放 ∝W +0.01×3.0=3.03（实际 ${hi.weight}）`);
  ok(near(hi.confidence, 0.55), '重放置信 +0.05');
  ok(near(lo.weight, 0.5), `低 W 未重放 weight 不动（睡眠不再衰减 weight，实际 ${lo.weight}）`);
  ok(near(fl.weight, 0.5), `闪光灯未重放 weight 也不动（实际 ${fl.weight}）`);
  // 情绪剥离 0.002（spec-sync：设计稿 v30 把 0.05→0.002，情绪一年不被剥光）
  ok(near(hi.eIntensity, 0.8 * 0.998), `情绪剥离 I×0.998（实际 ${hi.eIntensity}）`);
  ok(near(hi.eValencePos, 0.6 * 0.998) && near(hi.eValenceNeg, 0.1 * 0.998), '效价两分量同比例淡');
  ok(near(hi.eArousal, 0.7 * 0.998), '唤醒度同比例淡');
  ok(out.records.length === 3, '不删记录');
  ok(out.records.every((r) => Object.isFrozen(r)), '每条冻结');
  ok(JSON.stringify(records) === snap, '不动入参');
  ok(hi.lastSleepAt && /^\d{4}-\d{2}-\d{2}T/.test(hi.lastSleepAt), '记 lastSleepAt');
  ok(out.audit.replayed === 1 && out.audit.decayed === 2, '审计计数');
  ok(out.records.every((r) => r.weight >= 0 && r.weight <= W_MAX), '不变式 W ∈ [0,W_MAX]');
  ok(out.records.every((r) => r.eIntensity >= 0 && r.eIntensity <= 1), '不变式 情绪 ∈ [0,1]');

  // 空数组
  const empty = sleepConsolidate([], cfgOn, now);
  ok(empty.records.length === 0 && empty.replayed === 0, '空表不崩');
  // 非数组
  ok(sleepConsolidate(null, cfgOn, now).records.length === 0, '非数组不崩');
}

// ── 5b. [localpatch:sleep-replay-topn] 每夜重放上限 ─────────────────────────
{
  const now = 1795249980000;
  // 30 条全部 W ≥ replayTheta(1.0)：不限量的话一晚全 +0.3，几十天就把整卡顶到 W_MAX。
  const many = Array.from({ length: 30 }, (_, i) => mk({ id: `w${i}`, weight: 1.0 + i * 0.1 }));
  const capped = sleepConsolidate(many, cfgOn, now);
  ok(capped.replayed === 24, `默认每晚最多重放 24 条（实际 ${capped.replayed}）`);
  ok(capped.audit.replayTopN === 24, '审计带上限');
  // 被挑中的是 W 最高的那 24 条：w5..w29（即下标 5 起）；w0..w4 只能继续衰减。
  const byId = new Map(capped.records.map((r) => [r.id, r]));
  ok(near(byId.get('w29').weight, 3.9 + 0.01 * 3.9), 'W 最高的被重放（∝W）');
  ok(near(byId.get('w0').weight, 1.0), 'W 最低的够阈值也被挤掉 → 未重放 weight 不动（睡眠不衰减）');
  ok(byId.get('w0').weight === 1.0, '没被重放的 weight 原地不动');
  ok(Array.from(byId.values()).every((r) => r.weight <= W_MAX), '仍然不越 W_MAX');
  // 0 = 不限（保留 py 的原始语义，演示/测试可显式打开）
  const unlimited = sleepConsolidate(many, normalizeConsolidationConfig({ enabled: true, replayTopN: 0 }), now);
  ok(unlimited.replayed === 30, `replayTopN=0 → 不限量（实际 ${unlimited.replayed}）`);
  // 已经贴到 W_MAX 的不再占名额（否则每夜名额全被顶格的那几条吃掉）
  const saturated = [
    mk({ id: 'cap1', weight: 9.9 }), mk({ id: 'cap2', weight: 10 }),
    mk({ id: 'mid', weight: 2.0 }),
  ];
  const sat = sleepConsolidate(saturated, cfgOn, now);
  ok(sat.replayed === 1, `贴顶的不重放（实际重放 ${sat.replayed} 条）`);
  ok(near(sat.records.find((r) => r.id === 'mid').weight, 2.02), '名额给了还在往上走的（∝W）');
  ok(near(sat.records.find((r) => r.id === 'cap1').weight, 9.9), '贴顶的未重放 weight 不动');
}

// ---- 5c. [localpatch:sleep-w0-ceiling] 死上限=W0：重放封顶到固有重要度 ----
{
  const now = 1795249980000;
  // [localpatch:stage-recalib] 感时层重放上限改为 min(2×weight0, longCeil)（PC 端一年仿真：
  //   W0 死上限时 W 永远爬不过晋升线）。2.0+0.02 不再被 weight0=2.01 截住，能继续向 4.02 爬。
  // 显式标 stage='staging'：无字段的记录会被 stageOf 按 W≥1.6 推断成 long（上限 9.7）。
  const w0records = [
    mk({ id: 'r3', weight: 2.0, weight0: 2.01, stage: 'staging' }),
    mk({ id: 'r4', weight: 2.0, weight0: 2.2, stage: 'staging' }),
  ];
  const w0out = sleepConsolidate(w0records, normalizeConsolidationConfig({ enabled: true, replayTopN: 0 }), now);
  ok(near(w0out.records.find((r) => r.id === 'r3').weight, 2.02), '感时上限 2×W0：2.0+0.02 越过 W0 继续（上限 4.02）');
  ok(near(w0out.records.find((r) => r.id === 'r4').weight, 2.02), '未触顶：2.0+0.02=2.02 < 2×W0=4.4');
  // 封顶仍在：贴着 2×weight0 的不再涨。
  const capped = sleepConsolidate([mk({ id: 'r5', weight: 4.01, weight0: 2.01, stage: 'staging' })], normalizeConsolidationConfig({ enabled: true, replayTopN: 0 }), now);
  ok(near(capped.records.find((r) => r.id === 'r5').weight, 4.02), '封顶 2×W0：4.01+0.04 被 4.02 截住');
}
// ── 6. 默认关时三机制都不动 ────────────────────────────────────────────────
{
  // 注意：resolveByTarget / applyFlashbulb / sleepConsolidate 是**纯计算**，
  // enabled 只由宿主决定要不要调用它们；模块内不会因为 enabled:false 就拒绝计算。
  // 这里验证的是 normalize 之后默认配置下「阈值仍在但宿主不调」——即默认关不影响纯函数正确性。
  const off = DEFAULT_CONSOLIDATION_CONFIG;
  ok(off.enabled === false, '默认配置仍是关');
  const r = resolveByTarget(mk({ target: '主人', eValencePos: 0, eValenceNeg: 0.9 }), [mk()], off);
  ok(r.action === 'update', '纯函数不看 enabled（调不调是宿主的事）');
}

console.log(`memory-consolidation tests OK (${pass} assertions)`);
