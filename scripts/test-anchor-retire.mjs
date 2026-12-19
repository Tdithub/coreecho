#!/usr/bin/env node
/**
 * [localpatch:anchor-retire] 2026-12-11 主人：「掉层提示，无论是现在零散的记忆还是锚点。」
 *
 * 散记沉下去有「在变模糊」的提示，整理稿（anchor page）退后以前是**静默**的。
 * 这个测试守三件事：
 *   ① core 的 pendingAnchorRetirements 能挑出「快退后」和「刚退后」，且不吵噪声；
 *   ② 渲染出来的两段话（散记 / 整理稿）都能进她自己的提示词，措辞不许变成命令；
 *   ③ 接线在（bridge 传 pendingAnchors、stage-pending 有 anchors-only 分支）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
let pass = 0;
const fails = [];
function test(name, fn) {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (error) { fails.push(`${name} —— ${error.message}`); console.log(`  ❌ ${name} —— ${error.message}`); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const DAY = 86_400_000;

const core = await import(pathToFileURL(path.join(root, 'core/index.js')).href);
const reviewAnchor = core.reviewAnchor;
const pending = await import(pathToFileURL(path.join(root, 'src/bridge/stage-pending.js')).href);

console.log('【core：pendingAnchorRetirements】');
const now = Date.UTC(2026, 11, 11, 15, 0, 0);
const page = (over = {}) => ({
  id: 'rv-test-1', title: '整理稿', period: '12-10', at: now,
  body: '正文', memberIds: [], openCount: 0, lastOpenedAt: 0, ...over,
});

test('刚写完的整理稿不报警（score 1.0 > 门槛 1.4 倍）', () => {
  const out = reviewAnchor.pendingAnchorRetirements([page({ at: now })], { now });
  assert(out.items.length === 0, `不该有提示，实际 ${out.items.length} 条`);
});

test('冷到门槛附近 → soon，并给出还剩几天', () => {
  const out = reviewAnchor.pendingAnchorRetirements([page({ at: now - 16 * DAY })], { now });
  assert(out.items.length === 1, `应有 1 条，实际 ${out.items.length}`);
  const it = out.items[0];
  assert(it.stage === 'soon', `stage 应为 soon，实际 ${it.stage}`);
  assert(it.daysLeft > 20 && it.daysLeft < 40, `daysLeft 应约 28 天，实际 ${it.daysLeft}`);
  assert(out.soon === 1, 'soon 计数应 1');
});

test('刚跨过门槛（退后不久）→ retired，且带「退后了多久」', () => {
  const T = 60 * Math.log2(1 / 0.6); // 基础权重 1.0、门槛 0.6 时，退后发生在约 44.3 天
  const out = reviewAnchor.pendingAnchorRetirements([page({ at: now - (T + 1) * DAY })], { now });
  assert(out.items.length === 1, `应有 1 条，实际 ${out.items.length}`);
  const it = out.items[0];
  assert(it.stage === 'retired', `stage 应为 retired，实际 ${it.stage}`);
  assert(it.ageDays >= 0 && it.ageDays <= 2, `退后约 1 天，实际 ${it.ageDays}`);
});

test('很早以前就退后的不吵（超过窗口）', () => {
  const out = reviewAnchor.pendingAnchorRetirements([page({ at: now - 200 * DAY })], { now });
  assert(out.items.length === 0, `200 天前的不该再提，实际 ${out.items.length}`);
});

test('打开过的会回温、不掉进 soon', () => {
  const out = reviewAnchor.pendingAnchorRetirements([page({ at: now - 40 * DAY, openCount: 4, lastOpenedAt: now - 2 * DAY })], { now });
  assert(!out.items.some((i) => i.stage === 'soon'), '刚打开过的不该提示要退后');
});

test('快退后的排在刚退后的前面', () => {
  const T = 60 * Math.log2(1 / 0.6);
  const out = reviewAnchor.pendingAnchorRetirements([
    page({ id: 'rv-old', title: '早退了', at: now - (T + 2) * DAY }),
    page({ id: 'rv-soon', title: '快退了', at: now - 20 * DAY }),
  ], { now });
  assert(out.items[0].id === 'rv-soon', `顺序错了：${out.items.map((i) => i.id).join(',')}`);
});

console.log('【渲染】');
test('整理稿那段的措辞：说「退后」，并把复活方式交给她', () => {
  const text = pending.renderAnchorRetirePrompt({
    items: [{ id: 'rv-1', title: '等他给我开个口子', stage: 'soon', daysLeft: 3.2 }],
    soon: 1, retired: 0,
  });
  assert(text.includes('退后'), '应说明会退后');
  assert(text.includes('review_open'), '应给出复活方式');
  assert(!/必须|立刻|马上/.test(text), '不该是命令口吻');
});

test('散记段和整理稿段能拼在一起，顺序是「先散记后整理稿」', () => {
  const text = pending.renderPendingSelfPrompt(
    [{ id: 'mem_1', gist: '一句话', daysLeft: 0.4 }],
    { total: 1, anchors: { items: [{ id: 'rv-1', title: '某篇', stage: 'soon', daysLeft: 2 }], soon: 1, retired: 0 } },
  );
  const iMem = text.indexOf('在变模糊');
  const iAnchor = text.indexOf('印象在退后');
  assert(iMem >= 0 && iAnchor > iMem, `顺序不对（${iMem},${iAnchor}）`);
});

test('只有整理稿要提示时，也能单独摆出来', () => {
  const text = pending.renderPendingSelfPrompt([], {
    anchors: { items: [{ id: 'rv-1', title: '某篇', stage: 'retired', ageDays: 1 }], soon: 0, retired: 1 },
  });
  assert(text.includes('已经退后了'), '应能单独渲染整理稿那一段');
});

console.log('【接线】');
const bridgeText = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');
const spText = fs.readFileSync(path.join(root, 'src/bridge/stage-pending.js'), 'utf8');

test('bridge 不再把记忆锚点清单传进 stage-pending（锚点走记忆卡普通短时生命周期）', () => {
  // 2026-12-19 起锚点进记忆卡短时层，掉层提示由记忆卡自己的阶段/遗忘机制负责；
  // 桥接这里显式返回 null，而不是继续算一套独立的锚点冷热。
  assert(/pendingAnchors:\s*\(\)\s*=>\s*null/.test(bridgeText), 'bridge 应显式关闭 pendingAnchors');
  assert(!bridgeText.includes('reviewAnchor.pendingAnchorRetirements'), 'bridge 不应再调旧的 pendingAnchorRetirements');
});

test('stage-pending 有 anchors-only 分支，且整理稿不受散记闸限制', () => {
  assert(spText.includes('anchors-only'), '缺 anchors-only 分支');
  assert(/pendingAnchors\s*=\s*\(\)\s*=>\s*null/.test(spText), '缺 pendingAnchors 默认值（不传时要零副作用）');
  // 散记那侧的闸还在（2026-12-15 起是攒批：满 5 立刻、满 3 静满才推、1～2 先攒着）。
  assert(spText.includes('below-min') && spText.includes('waiting-new'), '散记的攒批闸不该被拆掉');
});

console.log('【钩子名额：maxHooks 转发 + 私密组留位】');
// 2026-12-12 修的两个真 bug：
//   ① composeAnchorLines 收了 maxHooks 却没往 memoryHooks 传（传什么都不生效）
//   ② 排序 personHit 优先 → 说话人=主人时 16 格全被占，私密组永远不出现
const owner = '2021116102';
const mkRec = (i, key, sender, weight) => ({
  id: `mem_${key.replace(/\W/g, '')}_${i}`,
  text: `这是第 ${i} 条足够长的记忆正文内容`,
  weight, stage: 'long', conversationKey: key, senderId: sender, platform: 'qq',
  createdAt: new Date(now - i * 3_600_000).toISOString(), at: now - i * 3_600_000,
});
const ownerFlood = Array.from({ length: 20 }, (_, i) => mkRec(i, `private:${owner}`, owner, 9 - i * 0.1));
const otherPrivate = mkRec(99, 'private:999888777', '999888777', 8);
const composeCfg = { config: {}, now, ownerId: owner, privacy: 'public', person: { senderId: owner }, maxChars: 5000 };

test('maxHooks 真的转发下去了（40 就不该还是 16 条）', () => {
  const out = reviewAnchor.composeAnchorLines({ records: ownerFlood, ...composeCfg, maxHooks: 40 });
  assert(out.used.records > 16, `预期 >16 条，实际 ${out.used.records} 条（说明 maxHooks 又被吞了）`);
});

test('主人相关记录灌满名额时，私密组仍然出现', () => {
  const out = reviewAnchor.composeAnchorLines({ records: [...ownerFlood, otherPrivate], ...composeCfg });
  const text = out.lines.join('\n');
  assert(text.includes('这些是私底下的事'), '私密组被 personHit 挤没了');
  assert(out.privateCount >= 1, `私有条目应为 1，实际 ${out.privateCount}`);
  assert(out.used.records <= 16, `总条数不该超过 16，实际 ${out.used.records}`);
});

test('privateReserve=0 时不摆抬头（避免「有抬头没条目」）', () => {
  const out = reviewAnchor.composeAnchorLines({ records: [...ownerFlood, otherPrivate], ...composeCfg, privateReserve: 0 });
  assert(!out.lines.join('\n').includes('这些是私底下的事'), '没有名额时不该摆抬头');
});

test('没有别人的私聊时，行为与往常一致（不凭空造抬头）', () => {
  const out = reviewAnchor.composeAnchorLines({ records: ownerFlood, ...composeCfg });
  assert(out.privateCount === 0, `不该有私有条目，实际 ${out.privateCount}`);
  assert(!out.lines.join('\n').includes('这些是私底下的事'), '不该出现私密组抬头');
});

console.log(`\n${fails.length ? '❌' : '✅'} ${pass} 通过${fails.length ? ` / ${fails.length} 失败` : ''}`);
if (fails.length) { for (const f of fails) console.log('   - ' + f); process.exit(1); }
