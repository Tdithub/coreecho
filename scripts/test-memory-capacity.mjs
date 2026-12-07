// 容量/淘汰契约（2026-12-04 一年模拟之后补的一组）：
//   模拟能跑绿，只说明「没崩」；这里钉的是**满了之后到底丢谁**，以及
//   「保护对象占满卡片」时会发生什么——实卡 2000 条里只有 390 条可淘汰，
//   这类边界一旦变形，长跑表现会和模拟对不上（模拟假设人手一套淘汰权）。
//
// 覆盖：
//   1. maxRecords 归一化上下限（100 硬底 / 5000 硬顶），以及读盘截断跟 cfg 走（不写死 2000）
//   2. 触顶后条数精确回到 maxRecords，且 stats.forgotten 记的是「淘汰」不是「遗忘」
//   3. pinned / isInitial / owner-important 三种保护对象永不被淘汰
//   4. stateRank：fading 先于 active 出局（墓碑 < 褪色 < 活着）
//   5. 保护对象占满卡片时，新记忆「自我淘汰」：进卡即出局，卡片不涨（实测行为，钉住不猜）
//   6. 「最初」概率的窗口边界（10/20/30 天三档 + 窗口外）
//   7. 模拟器 CLI：--maxRecords / --perDay 真的改了容量与流量，且月度快照带可淘汰占比
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  DAY_MS, addMemoryRecord, createEmptyCard, initialProbabilityForOffset, normalizeCard, normalizeMemoryCardConfig,
} from '../core/memory-card.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const NOW = Date.parse('2026-12-01T12:00:00+08:00');

// 直接造记录（不经过编码），因为本组测的是「卡里已经有东西之后」的回收行为。
function mkRecord(over = {}) {
  const i = over.importance ?? 50;
  return {
    id: over.id ?? `mem_${Math.random().toString(16).slice(2)}`,
    source: 'qq', sourceId: '', platform: 'qq', scope: 'qq', kind: 'event',
    title: 't', text: '记忆正文', detail: '', tags: over.tags ?? [],
    importance: i, pinned: over.pinned === true, anchor: over.pinned === true,
    clarity: over.clarity ?? 'clear', forgetState: over.forgetState ?? 'active',
    createdAt: over.createdAt ?? new Date(NOW - 10 * DAY_MS).toISOString(),
    lastSeenAt: new Date(NOW).toISOString(),
    isInitial: over.isInitial === true,
    weight: 1, eLabel: 'calm',
    eIntensity: 0.2, eArousal: 0.1, eRelevance: 0.3, eValencePos: 0, eValenceNeg: 0,
    suppression: 0, recallCount: 0, decaySteps: 0,
  };
}

function cardWith(records) {
  const card = createEmptyCard(NOW);
  card.records = records;
  return card;
}

// 每次 addMemoryRecord 恰好压 1 条（够触发一次淘汰循环），返回本次被淘汰掉的记录。
function pushOne(card, cfg, over = {}) {
  const before = new Map(card.records.map((r) => [r.id, r]));
  addMemoryRecord(card, {
    text: over.text ?? `新记忆 ${Math.random().toString(16).slice(2)}`,
    platform: 'qq', conversationKey: 'private:10001', speaker: '10001',
    createdAt: new Date(NOW).toISOString(), lastSeenAt: new Date(NOW).toISOString(),
    manualImportance: over.importance ?? 40,
    emotion: { label: 'calm', V: 0.2, Vpos: 0.2, Vneg: 0, A: 0.2, I: 0.3, R: 0.4, C: 0.5 },
  }, cfg, NOW);
  const after = new Set(card.records.map((r) => r.id));
  // 被淘汰 = 加之前有、加之后没了（新进来的那条不算）
  return [...before.entries()].filter(([id]) => !after.has(id)).map(([, record]) => record);
}

test('maxRecords 归一化：100 硬底、5000 硬顶', () => {
  assert.equal(normalizeMemoryCardConfig({}).maxRecords, 600);
  assert.equal(normalizeMemoryCardConfig({ maxRecords: 50 }).maxRecords, 100, '低于 100 会被抬到下限');
  assert.equal(normalizeMemoryCardConfig({ maxRecords: 2000 }).maxRecords, 2000);
  assert.equal(normalizeMemoryCardConfig({ maxRecords: 5000 }).maxRecords, 5000, '5000 现在是合法上限');
  assert.equal(normalizeMemoryCardConfig({ maxRecords: 9999 }).maxRecords, 5000, '高于 5000 会被压回上限');
  assert.equal(normalizeMemoryCardConfig({ maxRecords: 'nope' }).maxRecords, 600, '非法值回默认');
});

test('读盘截断跟 cfg 走：5000 条的卡不会被读盘压回 2000', () => {
  // 回归：core/memory-card.js 的 normalizeCard 曾写死 `> 2000` 截断，导致 maxRecords 提到 5000
  // 后只在内存里生效，一读盘就缩回 2000（模拟器记录数卡在 2015 / W 峰值 4.4 就是这么来的）。
  const records = Array.from({ length: 2200 }, (_, i) => mkRecord({ importance: 30 + (i % 20) }));
  const wide = normalizeCard({ records }, { maxRecords: 5000 });
  assert.equal(wide.records.length, 2200, '按 5000 读：2200 条全部保留');
  const narrow = normalizeCard({ records }, { maxRecords: 2000 });
  assert.equal(narrow.records.length, 2000, '按 2000 读：压回上限');
  const legacy = normalizeCard({ records });
  assert.equal(legacy.records.length, 2200, '不传 maxRecords 时读路径不截断（静默丢记录更糟）');
});

test('触顶：条数精确回到 maxRecords，且记的是「淘汰」不是「遗忘」', () => {
  const cfg = normalizeMemoryCardConfig({ maxRecords: 100 });
  const records = Array.from({ length: 100 }, (_, i) => mkRecord({ importance: 30 + (i % 20) }));
  const card = cardWith(records);
  const forgottenBefore = Number(card.stats.activity?.forgotten) || 0;
  const evicted = pushOne(card, cfg);

  assert.equal(card.records.length, 100, '加一条、挤一条，条数必须回到上限');
  assert.equal(evicted.length, 1, '一次只淘汰一条');
  // [localpatch:daily-activity] 淘汰记在当日报表 activity.forgotten（跨天清零），不是终身累加。
  assert.equal(Number(card.stats.activity?.forgotten), forgottenBefore + 1, 'activity.forgotten 记的是当天的容量淘汰');
  // 关键语义：淘汰是**删除**，不是标成 forgotten 留在卡里。
  assert.ok(!card.records.some((r) => r.id === evicted[0].id), '被淘汰的记录必须从卡里消失');
  assert.equal(evicted[0].forgetState, 'active', '被淘汰的是活记录，不是先被遗忘再删');
});

test('淘汰权：pinned / isInitial / owner 重要记忆不动，只拿低重要度的活记录', () => {
  const cfg = normalizeMemoryCardConfig({ maxRecords: 100, minOwnerImportance: 70 });
  const records = [];
  records.push(mkRecord({ id: 'pin', pinned: true, importance: 10, tags: ['owner'] }));
  records.push(mkRecord({ id: 'first', isInitial: true, importance: 12, tags: ['owner'] }));
  records.push(mkRecord({ id: 'owner-important', importance: 90, tags: ['owner'] }));
  for (let i = 0; i < 97; i += 1) {
    records.push(mkRecord({ id: `plain-${i}`, importance: 20 + (i % 10) }));
  }
  const card = cardWith(records);

  const evicted = pushOne(card, cfg);
  const ids = new Set(card.records.map((r) => r.id));

  for (const id of ['pin', 'first', 'owner-important']) {
    assert.ok(ids.has(id), `${id} 必须留下`);
  }
  assert.equal(evicted.length, 1);
  assert.ok(!evicted[0].pinned && !evicted[0].isInitial, '被淘汰的必须是可淘汰池里的');
  assert.ok(evicted[0].importance <= 30, `可淘汰池里先拿最不重要的（实际 ${evicted[0].importance}）`);
});

test('stateRank：褪色（fading）先于活着（active）出局，哪怕它重要度更高', () => {
  const cfg = normalizeMemoryCardConfig({ maxRecords: 100, minOwnerImportance: 95 });
  const records = [];
  // 一条高重要度的 fading（未到 forgotten，也不够 ownerImportant 的 95 门槛）
  records.push(mkRecord({ id: 'fading-high', importance: 60, forgetState: 'fading', clarity: 'fuzzy' }));
  for (let i = 0; i < 99; i += 1) {
    records.push(mkRecord({ id: `live-${i}`, importance: 20 + (i % 10) }));
  }
  const card = cardWith(records);
  const evicted = pushOne(card, cfg);
  const ids = new Set(card.records.map((r) => r.id));

  assert.ok(!ids.has('fading-high'), '褪色记录必须先走（状态优先于重要度）');
  assert.equal(evicted[0].id, 'fading-high', '被淘汰的正是那条高重要度的 fading');
});

test('已知边界：保护池占满时，新记忆会「自我淘汰」（进卡即出局，卡片不涨）', () => {
  // 实卡曾经就是这个形状：2000 条里 1518 条 isInitial + 41 pinned + 52 owner 重要。
  // 淘汰循环的候选集里也包含**刚进来的这条**；可淘汰池为空时它是唯一候选，
  // 于是 while 循环把自己删掉 —— 不崩溃、不涨卡，但这条新记忆就这么没了。
  // 这里把行为钉住：以后若想改成「宁可超限也要留下新记忆」，改动会在这里变红。
  const cfg = normalizeMemoryCardConfig({ maxRecords: 100 });
  const records = Array.from({ length: 100 }, (_, i) => mkRecord({
    id: `pinned-${i}`, pinned: true, importance: 10,
  }));
  const card = cardWith(records);
  const incoming = [];
  for (let k = 0; k < 3; k += 1) {
    const r = addMemoryRecord(card, {
      text: `新来的记忆，卡里已经没有可淘汰的了 ${k}`,
      platform: 'qq', conversationKey: 'private:10001', speaker: '10001',
      createdAt: new Date(NOW + k).toISOString(), lastSeenAt: new Date(NOW + k).toISOString(),
      manualImportance: 40,
      emotion: { label: 'calm', V: 0.2, Vpos: 0.2, Vneg: 0, A: 0.2, I: 0.3, R: 0.4, C: 0.5 },
    }, cfg, NOW + k);
    incoming.push(r.record?.id);
  }
  assert.equal(card.records.length, 100, '卡片条数不涨（新记录自己出局）');
  assert.ok(card.records.every((r) => r.pinned), '原有受保护记录一条没少');
  assert.ok(incoming.every((id) => id && !card.records.some((r) => r.id === id)), '新记录确实没留在卡里');
});

// 去重 / 合并 / 复活 这类「同一条记忆的另一种结局」不在这组里：
// 它们各自已有专门测试（QQ inbox 去重、§4.3 复活、§27a 效价翻转）。

test('「最初」概率：10 / 20 / 30 天三档递降，30 天后几乎不再标记', () => {
  assert.ok(initialProbabilityForOffset(0) >= 0.9);
  assert.ok(initialProbabilityForOffset(9) >= 0.9);
  assert.ok(initialProbabilityForOffset(10) < initialProbabilityForOffset(9), '第 10 天开始降档');
  assert.ok(initialProbabilityForOffset(10) >= 0.5);
  assert.ok(initialProbabilityForOffset(20) < initialProbabilityForOffset(19), '第 20 天再降一档');
  assert.ok(initialProbabilityForOffset(30) <= 0.05, '31 天窗口外接近 0');
  assert.equal(initialProbabilityForOffset(-5), initialProbabilityForOffset(0), '负偏移按 0 处理');
});

test('模拟器 CLI：--maxRecords / --perDay 生效，月度快照带可淘汰占比', () => {
  const run = spawnSync(process.execPath, [
    path.join(root, 'scripts/simulate-v19-30d.mjs'),
    '--days', '30', '--seed', '20261204', '--maxRecords', '2000', '--perDay', '71',
  ], { encoding: 'utf8', cwd: root, timeout: 120_000 });

  assert.equal(run.status, 0, `模拟应 PASS，实际退出码 ${run.status}\n${run.stderr || ''}`);
  const out = `${run.stdout || ''}`;
  assert.match(out, /maxRecords=2000 perDay≈71/, '顶部横幅必须回显两个开关');
  assert.match(out, /可淘汰=\d+（[\d.]+%）/, '月度快照必须带可淘汰池占比');
  assert.match(out, /结果：PASS/);
  assert.match(out, /不变式违规=0/);
});
