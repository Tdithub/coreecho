// 掉层提示的功能断言（不是「源码里有这行」）。
// 为什么单独一个文件：diffStageDemotions 的口径是「只收往下掉、没掉进长期层、≤8 条、每条 ≤40 字」，
// 而 counts 必须走完**全部**记录——用 break 提前结束会悄悄把计数截断（2026-12-07 自查抓到的）。
import assert from 'node:assert/strict';
import { diffStageDemotions, stageCountsOf } from '../plugins/coreecho/lib/memory-card.js';
import { refreshMemoryStages } from '../core/memory-card.js';

const rec = (id, stage, gist = `记事 ${id}`, weight = 1) => ({ id, stage, gist, weight });
const card = (...records) => ({ records });

// 1) 晋升（→ long）不是提示对象，但要算进 counts
{
  const before = card(rec('a', 'staging'));
  const after = card(rec('a', 'long', '升上去了'));
  const { notices, counts } = diffStageDemotions(before, after);
  assert.equal(notices.length, 0, '晋升不该出现在掉层提示里');
  assert.equal(counts.long, 1);
  assert.equal(counts.staging, 0);
}

// 2) 掉层要提示，gist 按 maxChars 截断
{
  const longGist = '这是一条很长很长的记忆摘要用来测试截断行为到底行不行呢';
  const before = card(rec('b', 'long', longGist));
  const after = card({ ...rec('b', 'staging', longGist), weight: 0.4 });
  const { notices, counts } = diffStageDemotions(before, after, { maxChars: 10 });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].from, 'long');
  assert.equal(notices[0].to, 'staging');
  assert.equal(notices[0].gist.length, 10, 'gist 必须按 maxChars 截断');
  assert.equal(notices[0].weight, 0.4);
  assert.equal(counts.staging, 1);
}

// 3) 新记录（维护前不存在）不算掉层
{
  const before = card();
  const after = card(rec('c', 'staging'));
  assert.equal(diffStageDemotions(before, after).notices.length, 0);
}

// 4) maxItems 截断提示，但 counts 必须统计全部记录（这里钉住「别用 break」）
{
  const before = card(...Array.from({ length: 12 }, (_, i) => rec(`d${i}`, 'long')));
  const after = card(...Array.from({ length: 12 }, (_, i) => rec(`d${i}`, 'quantum')));
  const { notices, counts } = diffStageDemotions(before, after, { maxItems: 3 });
  assert.equal(notices.length, 3, '提示条数受 maxItems 限制');
  assert.equal(counts.quantum, 12, 'counts 不能被 maxItems 截断');
  assert.equal(counts.long, 0);
}

// 5) 没有变化 → 空提示
{
  const same = card(rec('e', 'archive'));
  assert.equal(diffStageDemotions(same, same).notices.length, 0);
}

// 6) stageCountsOf 与 diffStageDemotions 的 counts 同口径；空卡/脏数据不炸
{
  const mixed = card(rec('f', 'long'), rec('g', 'staging'), rec('h', 'quantum'), rec('i', 'archive'));
  assert.deepEqual(stageCountsOf(mixed), { staging: 1, long: 1, quantum: 1, archive: 1 });
  assert.deepEqual(stageCountsOf(undefined), { staging: 0, long: 0, quantum: 0, archive: 0 });
  assert.deepEqual(stageCountsOf({ records: [null, {}, { id: 'x' }] }).staging, 3, '缺 stage 且低权重一律按 staging 兜底（null/{} 也算一条）');
}

// 7) [localpatch:stage-notices-out] 维护必须把 core 的掉层明细原样放出来（观测落盘/认知块都吃这份，
//    插件侧不再自己按前后卡 diff 猜 reason）。这里直接跑 refreshMemoryStages，钉住返回值形状。
{
  const day = 86_400_000;
  const old = new Date(Date.now() - 5 * day).toISOString();
  // 7a) 2026-12-08 起降档是「先挂起提议、她参与才落档」：第一次结算只提 hang，不改 stage。
  const live = { records: [{ id: 'j', gist: '楼下的猫', stage: 'staging', weight: 0.5, createdAt: old, lastSeenAt: old }] };
  const stamp = refreshMemoryStages(live, { stage: { enabled: true } });
  assert.equal(stamp.enabled, true);
  assert.equal(stamp.notices.length, 1, '开启分层后必须产出掉层明细');
  assert.equal(stamp.notices[0].kind, 'proposed', '第一次只是提议，还没落档');
  assert.equal(stamp.notices[0].id, 'j');
  assert.equal(stamp.notices[0].from, 'staging');
  assert.equal(stamp.notices[0].to, 'quantum');
  assert.equal(stamp.notices[0].reason, 'sink', 'reason 必须是 core 的真实掉层原因');
  assert.equal(stamp.notices[0].weight, 0.5);
  assert.ok(stamp.notices[0].gist.length <= 40);
  assert.equal(live.records[0].stage, 'staging', '挂起期间不写 stage（等表态）');
  assert.ok(live.records[0].pendingDemotion, '必须留下 pendingDemotion 供 keep/letGo/超时判定');
  assert.equal(stamp.proposed, 1);
  assert.equal(stamp.demoted, 0);
  assert.equal(stamp.counts.staging, 1, 'counts 按当前层算，不是按提议目标');

  // 7b) 超时（staging→quantum 默认 3 天）才真落档，提示变 confirmed
  const timedOut = {
    records: [{
      id: 't', gist: '楼下的猫', stage: 'staging', weight: 0.5, createdAt: old, lastSeenAt: old,
      pendingDemotion: { at: Date.now() - 4 * day, from: 'staging', to: 'quantum', reason: 'sink' },
    }],
  };
  const timedStamp = refreshMemoryStages(timedOut, { stage: { enabled: true } });
  assert.equal(timedOut.records[0].stage, 'quantum', '沉默超时要落档');
  assert.equal(timedOut.records[0].pendingDemotion, undefined, '落档后清挂起');
  assert.equal(timedStamp.notices[0].kind, 'confirmed');
  assert.equal(timedStamp.demoted, 1);
  assert.equal(timedStamp.counts.quantum, 1);

  // 7c) 未超时：挂起照样在，不落档、不再重复提示
  const waiting = {
    records: [{
      id: 'u', gist: '旧事', stage: 'staging', weight: 0.5, createdAt: old, lastSeenAt: old,
      pendingDemotion: { at: Date.now() - day, from: 'staging', to: 'quantum', reason: 'sink' },
    }],
  };
  const waitStamp = refreshMemoryStages(waiting, { stage: { enabled: true } });
  assert.equal(waiting.records[0].stage, 'staging');
  assert.equal(waitStamp.notices.length, 0);
  assert.equal(waitStamp.demoted, 0);

  // 默认关（enabled:false）：不写 stage、不给提示——行为与旧版一致
  const off = { records: [{ id: 'k', gist: '旧事', stage: 'staging', weight: 0.5, createdAt: old, lastSeenAt: old }] };
  const offStamp = refreshMemoryStages(off, { stage: { enabled: false } });
  assert.equal(offStamp.enabled, false);
  assert.equal(offStamp.notices.length, 0);
  assert.equal(off.records[0].stage, 'staging', '没开分层就不许动 stage 字段');
  assert.equal(off.records[0].pendingDemotion, undefined, '没开分层也不许挂起');
}

console.log('✅ test-memory-stage-demotions 全过（7 组）');
