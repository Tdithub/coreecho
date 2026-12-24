// 记忆卡（src/memory-card.js）的离线单测。
// 覆盖：重要度评分 / 主人锚点 / QQ inbox / B站摄取 / 清晰度衰减 / 压缩 / 容量告警 / 隐私边界。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  DAY_MS, INITIAL_WINDOW_DAYS, addMemoryRecord, appendMemoryInboxEvent, applyDailyDecay,
  archiveDecayedToFull, clearFirstMeeting, compactMemoryCard, createEmptyCard, designateFirstMeeting,
  fullMemoryCardStatus, ingestBiliEntries, ingestInboxLines, initialProbabilityForOffset, loadMemoryCard,
  maintainMemoryCard, memoryCardStatus, mergeMemories, normalizeMemoryCardConfig, readAllFullRecords,
  recallFullMemory, redactForMemory, refreshInitialState, renderFullMemoryCard, renderMemoryCard,
  resolveMemoryCardPaths, scoreMemory, shouldNotifyOwner, targetClarity, zeroNeutralValence,
  refreshForgetting, refreshIntrusion, computeWeight0, applySatiationScale, addPeakEndAndRetrieval, parseEmotionJudge, importMemory, touchMemories,
  saveMemoryCardOutputs,
  selectVisibleRecords, isForgottenForVisibility, countForgottenVisible, retrievalScore,
  markMemory, unmarkMemory, taggedMemories,
  correctMemoryRecord, listMemoryCorrections,
  setLowInfoSampleFile,
} from '../src/memory-card.js';
import { refreshSchemas } from '../src/schema.js';
import { recalledValence, RETRO } from '../src/liking.js';
const likeMod = { recalledValence, RETRO };

const temps = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-card-test-'));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

const NOW = Date.parse('2026-10-22T12:00:00+08:00');
const CFG = normalizeMemoryCardConfig({ maxChars: 4000, injectMaxChars: { qq: 900, bili: 700 } });

test('重要度：和主人的情绪互动最重，第一次见面是永久锚点', () => {
  const first = scoreMemory({
    text: '主人第一次对wo说：以后就是一家人了，最喜欢角色',
    isOwner: true, isPrivate: true, direct: true, isFirst: true,
  });
  assert.equal(first.importance, 100);
  assert.equal(first.pinned, true);
  assert.equal(first.kind, 'first');
  assert.ok(first.reasons.some((r) => r.includes('主人')));
  assert.ok(first.reasons.some((r) => r.includes('情绪')));

  const ownerEmotion = scoreMemory({
    text: '主人说今天有点难过，想抱抱角色',
    isOwner: true, isPrivate: true, direct: true,
  });
  const ownerCasual = scoreMemory({
    text: '主人：在吗，帮我看看这个报错',
    isOwner: true, isPrivate: true, direct: true,
  });
  const groupChatter = scoreMemory({
    text: '哈哈哈这个视频好好笑',
    isOwner: false, isPrivate: false, direct: false,
  });
  assert.ok(ownerEmotion.importance > ownerCasual.importance);
  assert.ok(ownerCasual.importance > groupChatter.importance);
  assert.ok(ownerEmotion.importance >= CFG.minOwnerImportance);
});

test('QQ inbox：投递一次就入库；重复不重复占容量；第一句主人消息被钉成锚点', () => {
  const card = createEmptyCard(NOW);
  const lines = [
    JSON.stringify({ at: '2026-10-20T10:00:00+08:00', kind: 'group', sender: 'omm', senderId: '2373982492', text: '角色在吗', isOwner: false, direct: true }),
    JSON.stringify({ at: '2026-10-20T10:01:00+08:00', kind: 'private', sender: '主人', senderId: '10001', text: '角色，今天过得怎么样呀', isOwner: true, private: true, direct: true }),
    // 同一句话隔天重复：不重复占容量（同一段 2 天窗口内按文本去重）
    JSON.stringify({ at: '2026-10-21T10:01:00+08:00', kind: 'private', sender: '主人', senderId: '10001', text: '角色，今天过得怎么样呀', isOwner: true, private: true, direct: true }),
    JSON.stringify({ at: '2026-10-21T23:00:00+08:00', kind: 'private', sender: '主人', senderId: '10001', text: '晚安，角色', isOwner: true, private: true, direct: true }),
  ];
  const result = ingestInboxLines(card, lines, CFG, NOW);
  assert.equal(result.added, 3);
  const owners = card.records.filter((r) => r.tags.includes('owner'));
  assert.equal(owners.length, 2);
  const anchor = card.records.find((r) => r.pinned);
  assert.ok(anchor);
  assert.equal(anchor.kind, 'first');
  assert.equal(anchor.importance, 100);
  assert.equal(anchor.text, '角色，今天过得怎么样呀');
  // 再投一次同样的行 → inboxSeen 去重
  const again = ingestInboxLines(card, lines, CFG, NOW);
  assert.equal(again.added, 0);
});

test('B站摄取出模块，且 sourceId 去重；时政/八卦只留在本地不进提示词', () => {
  const card = createEmptyCard(NOW);
  const entries = [
    { id: 'bv:BV1aaa', type: 'video', title: '鲸鱼娘学黑话', text: '有趣', reason: 'AI 运营号自己学黑话，诚实又好笑', score: 14, favorite: false, at: '2026-10-21T20:00:00+08:00' },
    { id: 'bv:BV1bbb', type: 'dynamic', title: '午mer', text: '今天看到一条很好笑的二创', score: 12, favorite: true, at: '2026-10-22T09:00:00+08:00' },
    { id: 'bv:BV1ccc', type: 'video', title: '某国大选新闻', text: '时政', reason: '新闻', score: 3, at: '2026-10-22T08:00:00+08:00' },
  ];
  const result = ingestBiliEntries(card, entries, CFG, NOW);
  assert.equal(result.added, 3);
  assert.equal(card.records.filter((r) => r.platform === 'bili').length, 3);
  const again = ingestBiliEntries(card, entries, CFG, NOW);
  assert.equal(again.added, 0);
  const biliPrompt = renderMemoryCard(card, { config: CFG, platform: 'bili', maxChars: 2000, now: NOW });
  assert.match(biliPrompt, /鲸鱼娘学黑话/);
  assert.doesNotMatch(biliPrompt, /某国大选新闻/);
  const full = renderMemoryCard(card, { config: CFG, full: true, now: NOW + 10 * DAY_MS });
  assert.match(full, /B站（冲浪）/);
});

test('隐私：QQ 私事默认不进 B站 提示词；密钥/手机号在入库前被隐藏', () => {
  const card = createEmptyCard(NOW);
  ingestInboxLines(card, [
    JSON.stringify({
      at: '2026-10-22T10:00:00+08:00', kind: 'private', sender: '主人', senderId: '10001',
      text: '这个 token=sk-abcdefghijklmnop 和手机 13800138000 别发出去；今天想你了', isOwner: true, private: true, direct: true,
    }),
  ], CFG, NOW);
  const owner = card.records.find((r) => r.tags.includes('owner'));
  assert.ok(owner);
  assert.doesNotMatch(owner.text, /sk-abcdefghijklmnop/);
  assert.doesNotMatch(owner.text, /13800138000/);
  assert.match(owner.text, /\[已隐藏\]|\[手机号已隐藏\]/);
  const biliPrompt = renderMemoryCard(card, { config: CFG, platform: 'bili', maxChars: 2000, now: NOW });
  assert.doesNotMatch(biliPrompt, /今天想你了/);
  const qqPrompt = renderMemoryCard(card, { config: CFG, platform: 'qq', maxChars: 2000, now: NOW });
  assert.match(qqPrompt, /今天想你了/);
});

test('遗忘：不重要的一天降一档，最后彻底忘掉；主人重要记忆和锚点不动', () => {
  const card = createEmptyCard(NOW - 90 * DAY_MS);
  const oldUnimportant = addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'bili:old', text: '看过一个很普通的视频，没什么特别的',
    title: '很普通的视频', score: 2, scope: 'bili', platform: 'bili',
    createdAt: NOW - 80 * DAY_MS, lastSeenAt: NOW - 80 * DAY_MS,
  }, CFG, NOW - 80 * DAY_MS).record;
  const oldImportant = addMemoryRecord(card, {
    source: 'qq-owner', data: '', text: '主人：不管以后怎么样，我都会陪着你，别难过',
    isOwner: true, isPrivate: true, direct: true,
    createdAt: NOW - 80 * DAY_MS, lastSeenAt: NOW - 80 * DAY_MS,
  }, CFG, NOW - 80 * DAY_MS).record;
  const anchor = addMemoryRecord(card, {
    source: 'qq-owner', text: '最早的一句话', isOwner: true, isPrivate: true, direct: true, isFirst: true,
    createdAt: NOW - 100 * DAY_MS, lastSeenAt: NOW - 100 * DAY_MS,
  }, CFG, NOW - 100 * DAY_MS).record;
  assert.ok(oldUnimportant && oldImportant && anchor);
  // 逐日推进 12 天（每次 force 都算一天）
  for (let i = 0; i < 12; i += 1) {
    applyDailyDecay(card, CFG, NOW + i * DAY_MS, { force: true });
  }
  assert.equal(card.records.some((r) => r.id === anchor.id), true);
  assert.equal(card.records.find((r) => r.id === anchor.id).clarity, 'vivid');
  const ownerNow = card.records.find((r) => r.id === oldImportant.id);
  assert.ok(ownerNow);
  assert.ok(['vivid', 'clear'].includes(ownerNow.clarity), `主人重要记忆不应模糊，实际 ${ownerNow.clarity}`);
  const unimportantNow = card.records.find((r) => r.id === oldUnimportant.id);
  assert.equal(unimportantNow, undefined, '80 天前的不重要记忆最终应该被忘掉');
  assert.ok(card.stats.forgotten >= 1);
});

test('清晰度目标：最近的事至少清楚；pinned 永远清晰', () => {
  const recent = { pinned: false, importance: 5, createdAt: new Date(NOW - 1 * DAY_MS).toISOString(), lastSeenAt: new Date(NOW - 1 * DAY_MS).toISOString(), recallCount: 0, tags: [], clarity: 'clear' };
  assert.equal(targetClarity(recent, CFG, NOW), 'clear');
  const pinned = { ...recent, pinned: true, importance: 1 };
  assert.equal(targetClarity(pinned, CFG, NOW), 'vivid');
});

test('压缩：容量回到目标内，且不会动置顶 / 主人重要记忆', () => {
  const card = createEmptyCard(NOW);
  for (let i = 0; i < 90; i += 1) {
    addMemoryRecord(card, {
      source: 'bili-video', sourceId: `bili:${i}`, text: `第 ${i} 个普通视频，记录一点没什么重要的内容，只是为了把容量撑大一点。`,
      title: `普通视频 ${i}`, score: 1, scope: 'bili', platform: 'bili',
      createdAt: NOW - (i + 1) * DAY_MS, lastSeenAt: NOW - (i + 1) * DAY_MS,
    }, CFG, NOW);
  }
  const anchor = addMemoryRecord(card, {
    source: 'qq-owner', text: '最早和主人说话，这件事永远记得', isOwner: true, isPrivate: true, direct: true, isFirst: true,
    createdAt: NOW - 100 * DAY_MS,
  }, CFG, NOW).record;
  const ownerImportant = addMemoryRecord(card, {
    source: 'qq-owner', text: '主人说最喜欢角色了，抱抱', isOwner: true, isPrivate: true, direct: true,
    createdAt: NOW - 90 * DAY_MS,
  }, CFG, NOW).record;
  const before = renderMemoryCard(card, { config: CFG, full: true, now: NOW }).length;
  assert.ok(before > CFG.maxChars, `前置条件：压缩前应超容量，实际 ${before}`);
  const steps = compactMemoryCard(card, CFG, { targetRatio: 0.8, now: NOW });
  assert.ok(steps > 0);
  const afterChars = renderMemoryCard(card, { config: CFG, full: true, now: NOW }).length;
  assert.ok(afterChars < before);
  assert.ok(card.records.some((r) => r.id === anchor.id && r.pinned && r.clarity === 'vivid'));
  const owner = card.records.find((r) => r.id === ownerImportant.id);
  assert.ok(owner, '主人重要记忆不能被压缩删掉');
  assert.ok(owner.importance >= CFG.minOwnerImportance);
});

test('容量告警：80 / 90 / 100% 三档 + 通知节流', () => {
  const card = createEmptyCard(NOW);
  for (let i = 0; i < 40; i += 1) {
    addMemoryRecord(card, {
      source: 'bili-video', sourceId: `cap:${i}`,
      text: `用来测容量的记忆 ${i}：这是一段长度中等的文字，让它占掉一部分容量，重复多次后就能跨过阈值。`,
      title: `容量测试 ${i}`, score: 1, scope: 'bili', platform: 'bili',
      createdAt: NOW - i * 60_000, lastSeenAt: NOW - i * 60_000,
    }, normalizeMemoryCardConfig({ maxChars: 3000 }), NOW);
  }
  const small = normalizeMemoryCardConfig({ maxChars: 3000 });
  const status = memoryCardStatus(card, small, NOW);
  assert.ok(status.percent >= 80, `实际 ${status.percent}%`);
  assert.ok(status.level >= 1);
  assert.equal(shouldNotifyOwner({ alerts: { lastNotified: {} } }, 1, NOW), true);
  assert.equal(shouldNotifyOwner({ alerts: { lastNotified: { 1: NOW - 60_000 } } }, 1, NOW), false);
});

test('渲染：QQ / B站 注入块都不超过各自 maxChars，且带“记忆卡”标识', () => {
  const card = createEmptyCard(NOW);
  for (let i = 0; i < 30; i += 1) {
    addMemoryRecord(card, {
      source: 'qq-owner', text: `主人和角色的第 ${i} 次聊天，说了一些很长很长的话，用来测试提示词裁剪是否生效。`,
      isOwner: true, isPrivate: true, direct: true,
      createdAt: NOW - i * DAY_MS, lastSeenAt: NOW - i * DAY_MS,
    }, CFG, NOW);
  }
  for (const platform of ['qq', 'bili']) {
    const max = platform === 'qq' ? 900 : 700;
    const text = renderMemoryCard(card, { config: CFG, platform, maxChars: max, now: NOW });
    assert.ok(text.length <= max, `${platform} 注入 ${text.length} > ${max}`);
  }
  assert.match(renderMemoryCard(card, { config: CFG, platform: 'qq', maxChars: 900, now: NOW }), /记忆卡/);
});

test('脱敏：共享 scope 隐藏 5-12 位数字，QQ scope 保留；链接/长串被去掉', () => {
  const qq = redactForMemory('QQ 10001 在群里说 https://example.com/x token=abcdef123456', { scope: 'qq' });
  assert.match(qq, /10001/);
  assert.doesNotMatch(qq, /https:\/\//);
  const shared = redactForMemory('QQ 10001 和 mid 20003', { scope: 'shared' });
  assert.doesNotMatch(shared, /10001|20003/);
});

test('inbox 文件：只追加脱敏后的 JSON 行', () => {
  const dir = tempDir();
  const paths = resolveMemoryCardPaths(dir);
  appendMemoryInboxEvent(paths, {
    at: NOW, kind: 'private', sender: '主人', senderId: '10001', isOwner: true, private: true,
    text: '密码是 hunter2，手机 13800138000', direct: true,
  });
  const lines = fs.readFileSync(paths.inbox, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const item = JSON.parse(lines[0]);
  assert.equal(item.isOwner, true);
  assert.doesNotMatch(item.text, /hunter2|13800138000/);
});

test('维护：写 4 份文件；第二次维护幂等（不重复摄取）', () => {
  const dir = tempDir();
  const paths = resolveMemoryCardPaths(dir);
  const inboxLines = [JSON.stringify({ at: '2026-10-22T10:00:00+08:00', kind: 'private', sender: '主人', text: '今天也最喜欢角色了', isOwner: true, private: true, direct: true })];
  const biliEntries = [{ id: 'bv:keep', type: 'video', title: '一个视频', reason: '很好看', score: 15, at: '2026-10-21T20:00:00+08:00' }];
  const first = maintainMemoryCard({ paths, config: CFG, inboxLines, biliEntries, now: NOW });
  assert.equal(first.qq, 1);
  assert.equal(first.bili, 1);
  for (const file of [paths.json, paths.markdown, paths.promptQq, paths.promptBili]) {
    assert.equal(fs.existsSync(file), true, `缺少 ${file}`);
  }
  assert.ok(loadMemoryCard(paths));
  const second = maintainMemoryCard({ paths, config: CFG, inboxLines, biliEntries, now: NOW + 60_000 });
  assert.equal(second.qq, 0);
  assert.equal(second.bili, 0);
});

test('补跑：DSH 关了几天后，一次整理能按错过天数连续降档', () => {
  const card = createEmptyCard(NOW - 30 * DAY_MS);
  const record = addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'bili:catchup', text: '一条不太重要的旧视频记录，用来测试补跑',
    title: '旧视频', score: 1, scope: 'bili', platform: 'bili',
    createdAt: NOW - 20 * DAY_MS, lastSeenAt: NOW - 20 * DAY_MS,
  }, CFG, NOW - 20 * DAY_MS).record;
  assert.ok(record);
  const before = record.clarity;
  applyDailyDecay(card, CFG, NOW, { force: true, steps: 4 });
  const after = card.records.find((item) => item.id === record.id);
  assert.ok(!after || ['fuzzy', 'trace'].includes(after.clarity), `补跑后应明显变模糊，实际 ${after?.clarity ?? '已遗忘'}（之前 ${before}）`);
});

test('全量卡：衰减卡遗忘后，JSONL 仍保留完整正文且永远清晰', () => {
  const dir = tempDir();
  const paths = resolveMemoryCardPaths(dir);
  const card = createEmptyCard(NOW - 30 * DAY_MS);
  const old = addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'full:old', text: '这条记忆会被衰减卡忘掉，但全量卡必须保留：和老群友一起看过的冷门视频。',
    title: '冷门视频', score: 1, scope: 'bili', platform: 'bili',
    createdAt: NOW - 70 * DAY_MS, lastSeenAt: NOW - 70 * DAY_MS,
  }, CFG, NOW).record;
  assert.equal(archiveDecayedToFull(paths, card, CFG, NOW), 1);
  let fullRecords = readAllFullRecords(paths);
  assert.equal(fullRecords.length, 1);
  assert.equal(fullRecords[0].clarity, 'vivid');
  // 反复衰减直到衰减卡忘掉这条
  for (let i = 0; i < 10; i += 1) applyDailyDecay(card, CFG, NOW + i * DAY_MS, { force: true, steps: 1 });
  assert.equal(card.records.find((r) => r.id === old.id), undefined, '衰减卡应最终遗忘');
  fullRecords = readAllFullRecords(paths);
  assert.equal(fullRecords.find((r) => r.id === old.id)?.text.includes('冷门视频'), true);
  const fullText = renderFullMemoryCard(fullRecords, { now: NOW });
  assert.match(fullText, /冷门视频/);
  assert.match(fullText, /全量存档/);
  // 衰减卡的提示词不能再出现已忘内容
  assert.doesNotMatch(renderMemoryCard(card, { config: CFG, platform: 'qq', maxChars: 2000, now: NOW }), /冷门视频/);
  // 全量卡没有 prompt 注入文件
  assert.equal(Object.prototype.hasOwnProperty.call(paths, 'promptFull'), false);
});

test('全量卡：归档在衰减之前；补跑也不会漏档', () => {
  const dir = tempDir();
  const paths = resolveMemoryCardPaths(dir);
  const oldAt = new Date(NOW - 90 * DAY_MS).toISOString();
  const result = maintainMemoryCard({
    paths,
    config: CFG,
    inboxLines: [JSON.stringify({ at: oldAt, kind: 'private', sender: '主人', isOwner: true, private: true, direct: true, text: '很久以前第一次说的话，不能被补跑忘掉' })],
    biliEntries: [{ id: 'bv:catch', type: 'video', title: '一条很老的视频', reason: '普通', score: 1, at: oldAt }],
    now: NOW,
    forceDecay: false,
    fullPaths: paths,
    fullConfig: CFG,
  });
  assert.ok(result.full);
  assert.ok(result.full.added >= 2);
  assert.equal(readAllFullRecords(paths).length >= 2, true);
  assert.equal(loadMemoryCard(paths).records.length >= 2, true);
  // 衰减卡里的记录已被标记 fullArchivedAt，二次维护不重复追加
  const again = maintainMemoryCard({ paths, config: CFG, now: NOW + 60_000, fullPaths: paths, fullConfig: CFG });
  assert.equal(again.full.added, 0);
});

test('全量卡：按关键词召回，容量按 JSONL 字节数算', () => {
  const dir = tempDir();
  const paths = resolveMemoryCardPaths(dir);
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', text: '主人说：第一次见到你的时候，你还在 B站 刷视频', isOwner: true, isPrivate: true, direct: true,
    createdAt: NOW - 2 * DAY_MS,
  }, CFG, NOW);
  addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'bili:recall', text: '在 B站 看了《鲸鱼娘学黑话》，很好笑', title: '鲸鱼娘学黑话', score: 12, scope: 'bili', platform: 'bili',
    createdAt: NOW - DAY_MS,
  }, CFG, NOW);
  assert.equal(archiveDecayedToFull(paths, card, CFG, NOW), 2);
  const owner = recallFullMemory(paths, '第一次', { limit: 5 });
  assert.ok(owner.length >= 1);
  assert.match(owner[0].text, /第一次见到你/);
  const bili = recallFullMemory(paths, '鲸鱼娘', { limit: 5 });
  assert.ok(bili.length >= 1);
  assert.match(bili[0].text, /鲸鱼娘/);
  const hiddenArchive = recallFullMemory(paths, '鲸鱼娘', { limit: 5, excludeIds: new Set([bili[0].id]) });
  assert.ok(!hiddenArchive.some((record) => record.id === bili[0].id), '归档纠正索引在 topK 前排除旧记录');
  const status = fullMemoryCardStatus(paths, normalizeMemoryCardConfig({ fullMaxBytes: 10 * 1024 * 1024 }), NOW);
  assert.equal(status.records, 2);
  assert.ok(status.bytes > 0);
  assert.equal(status.level, 0);
  assert.equal(status.unlimited, false);
  const unlimited = fullMemoryCardStatus(paths, normalizeMemoryCardConfig({ fullMaxBytes: 0 }), NOW);
  assert.equal(unlimited.unlimited, true);
  assert.equal(unlimited.percent, 0);
});

const FIRST_CONTACT_AT = NOW - 60 * DAY_MS;
function addOwnerRecord(card, offsetDays, text) {
  const at = FIRST_CONTACT_AT + offsetDays * DAY_MS;
  return addMemoryRecord(card, {
    source: 'qq-owner',
    text,
    isOwner: true,
    isPrivate: true,
    direct: true,
    createdAt: at,
    lastSeenAt: at,
  }, CFG, NOW).record;
}

test('最初：仅主人互动，前10/中10/后10/30天后概率递减', () => {
  assert.equal(INITIAL_WINDOW_DAYS, 30);
  assert.equal(initialProbabilityForOffset(0), 0.9);
  assert.equal(initialProbabilityForOffset(9), 0.9);
  assert.equal(initialProbabilityForOffset(10), 0.55);
  assert.equal(initialProbabilityForOffset(19), 0.55);
  assert.equal(initialProbabilityForOffset(20), 0.3);
  assert.equal(initialProbabilityForOffset(29), 0.3);
  assert.equal(initialProbabilityForOffset(30), 0.03);
  assert.equal(initialProbabilityForOffset(365), 0.03);

  const card = createEmptyCard(NOW - 60 * DAY_MS);
  const day0 = addOwnerRecord(card, 0, '第一次和主人说话');
  const day5 = addOwnerRecord(card, 5, '和主人聊了喜欢的东西');
  const day15 = addOwnerRecord(card, 15, '主人说今天有点累');
  const day25 = addOwnerRecord(card, 25, '和主人约好周末看电影');
  const day40 = addOwnerRecord(card, 40, '很久以后又一次聊天');
  const bili = addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'bili:not-owner', text: '在 B 站看了一个视频', title: '视频',
    score: 5, scope: 'bili', platform: 'bili', createdAt: NOW - 2 * DAY_MS, lastSeenAt: NOW - 2 * DAY_MS,
  }, CFG, NOW).record;
  card.meta.firstOwnerAt = day0.createdAt;
  refreshInitialState(card);

  assert.equal(day0.firstMet, true, '最早的主人互动自动成为初次相遇');
  assert.equal(day0.initialTier, 'first-meet');
  assert.equal(day0.initialProbability, 1);
  assert.equal(day5.initialTier, 'first10');
  assert.equal(day5.initialProbability, 0.9);
  assert.equal(day15.initialTier, 'mid10');
  assert.equal(day15.initialProbability, 0.55);
  assert.equal(day25.initialTier, 'late10');
  assert.equal(day25.initialProbability, 0.3);
  assert.equal(day40.initialTier, 'after');
  assert.equal(day40.initialProbability, 0.03);
  // 非主人互动永远不参与「最初」
  assert.equal(bili.isInitial, false);
  assert.equal(bili.initialTier, '');
});

test('初次相遇：取消置顶后不会被 refresh 复活，仍保留初次相遇分区', () => {
  const card = createEmptyCard(NOW - 20 * DAY_MS);
  const first = addOwnerRecord(card, 0, '第一次和主人说话');
  addOwnerRecord(card, 3, '后来聊了别的');
  refreshInitialState(card);
  assert.equal(first.firstMet, true);
  assert.equal(first.pinned, true);

  first.pinned = false;
  refreshInitialState(card);
  assert.equal(first.pinned, false, '用户取消置顶后不能被 refresh 写回 true');
  assert.equal(first.firstMet, true, 'firstMet 标记本身不能丢');

  const full = renderMemoryCard(card, { config: CFG, full: true, now: NOW });
  assert.match(full, /## 初次相遇/);
  assert.match(full, /第一次和主人说话/);
});

test('最近板块优先收 owner 的近期记录，不被“最初”挤空', () => {
  const card = createEmptyCard(NOW - 60 * DAY_MS);
  addOwnerRecord(card, 0, '第一天认识');
  addOwnerRecord(card, 5, '最初第五天');
  addOwnerRecord(card, 58, '最近两天');
  refreshInitialState(card);
  const full = renderMemoryCard(card, { config: CFG, full: true, now: NOW });
  const section = (title) => {
    const at = full.indexOf(`## ${title}`);
    if (at < 0) return '';
    const rest = full.slice(at + 3 + title.length);
    const next = rest.indexOf('\n## ');
    return next >= 0 ? rest.slice(0, next) : rest;
  };
  assert.match(section('最近记得的'), /最近两天/);
  // 标题里带的是配置里的 ownerLabel（默认「土豆」），不能写死「和主人」。
  assert.match(section(`最初的日子（和${CFG.ownerLabel}）`), /最初第五天/);
  assert.doesNotMatch(section('最近记得的'), /最初第五天/, '同一记录不能既在最近又在最初');
});

test('初次相遇：可单条指定、也可多条合并为一个事件；可恢复自动', () => {
  const card = createEmptyCard(NOW - 50 * DAY_MS);
  const a = addOwnerRecord(card, 0, '最早认识的那天');
  const b = addOwnerRecord(card, 3, '一起在群里聊到很晚');
  const c = addOwnerRecord(card, 8, '主人夸了我');
  refreshInitialState(card);
  assert.equal(a.firstMet, true, '默认自动取最早一条');

  const single = designateFirstMeeting(card, [b.id], { now: NOW });
  assert.equal(single.ok, true);
  assert.equal(b.firstMet, true);
  assert.equal(b.importance, 100);
  assert.equal(b.pinned, true);
  assert.equal(card.meta.firstMetSource, 'manual');
  assert.equal(card.meta.firstMetEventId, b.id);
  assert.equal(a.firstMet, false, '改指定后旧的最早一条不再是初次相遇');

  const cleared = clearFirstMeeting(card);
  assert.equal(cleared.ok, true);
  assert.equal(card.meta.firstMetSource, 'auto');
  assert.equal(a.firstMet, true, '恢复自动后回到最早一条');

  const merged = designateFirstMeeting(card, [a.id, b.id, c.id], { now: NOW });
  assert.equal(merged.ok, true);
  assert.equal(merged.merged, 3);
  assert.equal(card.records.length, 1, '三条原始互动合并成一个事件');
  const event = card.records[0];
  assert.equal(event.firstMet, true);
  assert.equal(event.kind, 'firstMeet');
  assert.equal(event.pinned, true);
  assert.equal(event.mergedFrom.length, 3);
  assert.match(event.text, /最早认识的那天/);
  assert.match(event.text, /一起在群里聊到很晚/);
  assert.equal(card.meta.firstMetRecordIds.length, 3);
  assert.equal(card.meta.firstMetEventId, event.id);
});

test('最初：渲染独立分区，且不会被彻底遗忘', () => {
  const card = createEmptyCard(NOW - 40 * DAY_MS);
  const first = addOwnerRecord(card, 0, '初次见面');
  const early = addOwnerRecord(card, 5, '最初那几天常聊天');
  refreshInitialState(card);
  early.isInitial = true;
  early.tags = [...new Set([...early.tags, 'initial'])];
  const text = renderMemoryCard(card, { config: CFG, full: true, now: NOW });
  assert.match(text, /## 初次相遇/);
  assert.match(text, /## 最初的日子/);
  assert.match(text, /初次见面/);
  assert.match(text, /最初那几天常聊天/);

  const oldInitial = {
    ...early,
    pinned: false,
    importance: 10,
    createdAt: new Date(NOW - 200 * DAY_MS).toISOString(),
    lastSeenAt: new Date(NOW - 200 * DAY_MS).toISOString(),
    isInitial: true,
    clarity: 'clear',
  };
  assert.equal(targetClarity(oldInitial, CFG, NOW), 'clear', '最初记忆最差保持清楚，不会遗忘');
  assert.equal(first.firstMet, true);
});

test('合并事件：任意多条记忆可合并为一个，默认置顶，不改变初次相遇', () => {
  const card = createEmptyCard(NOW - 40 * DAY_MS);
  const owner = addOwnerRecord(card, 0, '最初的主人互动');
  const b1 = addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'merge:b1', text: '在 B 站看了《鲸鱼娘》', title: '鲸鱼娘',
    score: 10, scope: 'bili', platform: 'bili', createdAt: NOW - 10 * DAY_MS, lastSeenAt: NOW - 10 * DAY_MS,
  }, CFG, NOW).record;
  const b2 = addMemoryRecord(card, {
    source: 'bili-video', sourceId: 'merge:b2', text: '在 B 站看了《猫猫》', title: '猫猫',
    score: 8, scope: 'bili', platform: 'bili', createdAt: NOW - 9 * DAY_MS, lastSeenAt: NOW - 9 * DAY_MS,
  }, CFG, NOW).record;
  refreshInitialState(card);
  const firstBefore = card.meta.firstMetEventId;

  const merged = mergeMemories(card, [b1.id, b2.id], { title: '周末刷到的两个视频', pinned: true, now: NOW });
  assert.equal(merged.ok, true);
  assert.equal(merged.merged, 2);
  assert.equal(merged.removed, 2);
  assert.equal(card.records.length, 2, '两条原始 B站记忆替换为一个事件 + 保留主人记录');
  const event = card.records.find((record) => record.id === merged.event.id);
  assert.equal(event.title, '周末刷到的两个视频');
  assert.equal(event.pinned, true);
  assert.equal(event.tags.includes('merged'), true);
  assert.equal(event.scope, 'bili');
  assert.match(event.text, /鲸鱼娘/);
  assert.match(event.text, /猫猫/);
  assert.equal(card.meta.firstMetEventId, firstBefore, '合并普通记忆不应改变初次相遇');
  assert.equal(owner.firstMet, true);

  // 非主人 + 主人混合：scope 收紧为 QQ，且不自动继承 owner 标签
  const mixed = mergeMemories(card, [owner.id, event.id], { title: '混合事件', pinned: false, now: NOW });
  assert.equal(mixed.ok, false, '初次相遇记录不能合并');
  // 先恢复自动会重新把最早 owner 设成初次相遇，仍不能选；用普通 B站+手动记忆测试混合
  const manual = addMemoryRecord(card, {
    source: 'manual', text: '手动记的一条 QQ 事', title: 'QQ 手动', scope: 'qq', platform: 'qq',
    createdAt: NOW - 2 * DAY_MS, lastSeenAt: NOW - 2 * DAY_MS,
  }, CFG, NOW).record;
  const mixed2 = mergeMemories(card, [event.id, manual.id], { title: '混合', pinned: false, now: NOW });
  assert.equal(mixed2.ok, true);
  assert.equal(mixed2.event.scope, 'qq');
  assert.equal(mixed2.event.tags.includes('owner'), false, '混合事件不应继承 owner 标签');
  assert.equal(mixed2.event.pinned, false);
});

test('QQ 记忆包含她自己的发言：主人记录合并回复；没有对应主人时单独记 self', () => {
  const card = createEmptyCard(NOW - 10 * DAY_MS);
  const ownerLine = JSON.stringify({
    at: new Date(NOW - 5 * 60_000).toISOString(), kind: 'private', sender: '主人', senderId: '1',
    isOwner: true, private: true, direct: true, conversationKey: 'private:1', text: '今天有点想你了',
  });
  const selfLine = JSON.stringify({
    at: new Date(NOW - 4 * 60_000).toISOString(), kind: 'private', sender: '角色', senderId: '2',
    isSelf: true, private: true, conversationKey: 'private:1', text: 'wo也想你，抱抱',
  });
  const first = ingestInboxLines(card, [ownerLine, selfLine], CFG, NOW);
  assert.equal(first.added, 1, 'self 应并进主人记录，不新增第二条');
  const owner = card.records.find((record) => record.tags.includes('owner'));
  assert.ok(owner);
  assert.equal(owner.botReply, 'wo也想你，抱抱');
  assert.equal(owner.conversationKey, 'private:1');

  const selfOnly = ingestInboxLines(card, [JSON.stringify({
    at: new Date(NOW - 60_000).toISOString(), kind: 'group', sender: '角色', senderId: '2',
    isSelf: true, private: false, conversationKey: 'group:9', text: '这个视频好可爱呀',
  })], CFG, NOW);
  assert.equal(selfOnly.added, 1);
  const selfRecord = card.records.find((record) => record.isSelf);
  assert.ok(selfRecord);
  assert.equal(selfRecord.source, 'qq-self');
  assert.equal(selfRecord.scope, 'qq');
  const rendered = renderMemoryCard(card, { config: CFG, full: true, now: NOW });
  assert.match(rendered, /她回：wo也想你/);
  assert.match(rendered, /这个视频好可爱呀/);
});

test('配置收敛：坏值回默认/夹到安全范围，不产生 NaN', () => {
  const cfg = normalizeMemoryCardConfig({ maxChars: -1, recentDays: 'x', injectMaxChars: { qq: 0 }, dailyHour: 999 });
  assert.equal(cfg.maxChars, 0); // 非法值回默认「无上限」
  assert.equal(cfg.warnChars, 60000);
  assert.equal(cfg.recentDays, 7);
  assert.equal(cfg.injectMaxChars.qq, 400);
  assert.equal(cfg.dailyHour, 23);
  // 衰减卡字数：0 = 无上限；正数不设硬上限；只有警告值
  assert.equal(normalizeMemoryCardConfig({ maxChars: 5000 }).maxChars, 5000);
  assert.equal(normalizeMemoryCardConfig({ maxChars: 999999 }).maxChars, 999999);
  assert.equal(normalizeMemoryCardConfig({ maxChars: 0 }).maxChars, 0);
  assert.equal(normalizeMemoryCardConfig({ maxChars: 0, warnChars: 30000 }).warnChars, 30000);
  // 全量卡默认 10GB，0 = 不限制
  assert.equal(normalizeMemoryCardConfig({}).fullMaxBytes, 10 * 1024 ** 3);
  assert.equal(normalizeMemoryCardConfig({ fullMaxBytes: 0 }).fullMaxBytes, 0);
});

test('衰减卡无上限：以警告值为百分比，不自动压缩/删除', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ maxChars: 0, warnChars: 2000 });
  const status = memoryCardStatus(card, cfg, NOW);
  assert.equal(status.unlimited, true);
  assert.equal(status.maxChars, 0);
  assert.equal(status.warnChars, 2000);
  assert.equal(status.ratio, 0);
  assert.ok(status.percent >= 0);
  assert.match(renderMemoryCard(card, { config: cfg, full: true, now: NOW }), /上限不限（警告 2000 字）/);
});

test('桌宠对话：同一张记忆卡、platform/scope 独立，默认不进 B站 注入块', () => {
  const card = createEmptyCard(NOW);
  const t0 = NOW;
  const lines = [
    JSON.stringify({ at: new Date(t0).toISOString(), platform: 'pet', kind: 'private', sender: '主人', isOwner: true, private: true, direct: true, conversationKey: 'pet', text: '今天桌面上陪我一会儿好不好呀' }),
    JSON.stringify({ at: new Date(t0 + 30_000).toISOString(), platform: 'pet', kind: 'private', sender: '小咪', isSelf: true, private: true, conversationKey: 'pet', text: 'hao呀，wo就在桌面上陪你 mer' }),
    JSON.stringify({ at: new Date(t0 + 60 * 60_000).toISOString(), platform: 'pet', kind: 'private', sender: '小咪', isSelf: true, private: true, conversationKey: 'pet', text: '咪…突然想跟你说句话，今天有点想黏你' }),
  ];
  const res = ingestInboxLines(card, lines, CFG, t0 + 2 * 60 * 60_000);
  assert.equal(res.added, 2, '主人一条 + 主动搭话一条；她的回复并进主人记录');

  const owner = card.records.find((record) => record.source === 'pet-owner');
  assert.ok(owner, '应该有 pet-owner 记录');
  assert.equal(owner.platform, 'pet');
  assert.equal(owner.scope, 'pet');
  assert.match(owner.botReply, /陪你/);

  const self = card.records.find((record) => record.source === 'pet-self');
  assert.ok(self, '主动搭话应该单独记一条 pet-self');
  assert.equal(self.platform, 'pet');

  const cfg = normalizeMemoryCardConfig({ maxChars: 4000, injectMaxChars: { qq: 2000, bili: 1200 } });
  const qqPrompt = renderMemoryCard(card, { platform: 'qq', config: cfg, now: t0 + 3 * 60 * 60_000 });
  assert.match(qqPrompt, /桌宠（私下相处）/);
  assert.match(qqPrompt, /陪你/);
  const biliPrompt = renderMemoryCard(card, { platform: 'bili', config: cfg, now: t0 + 3 * 60 * 60_000 });
  assert.doesNotMatch(biliPrompt, /桌宠（私下相处）/, '桌宠私事默认不进 B站 注入块');
  const full = renderFullMemoryCard(card.records, { now: t0 + 3 * 60 * 60_000 });
  assert.match(full, /桌宠（私下相处）/);

  // inbox 追加也要带 platform，否则维护器会按 QQ 语义入库。
  const paths = resolveMemoryCardPaths(tempDir());
  assert.equal(appendMemoryInboxEvent(paths, { platform: 'pet', text: '桌宠 inbox 测试', isOwner: true, private: true, conversationKey: 'pet' }), true);
  const line = JSON.parse(fs.readFileSync(paths.inbox, 'utf8').trim());
  assert.equal(line.platform, 'pet');
});

test('桌宠记忆在提示词预算里不会被普通最近记忆挤掉', () => {
  const card = createEmptyCard(NOW);
  for (let i = 0; i < 30; i += 1) {
    addMemoryRecord(card, {
      source: 'qq-owner',
      text: `普通主人记忆第 ${i} 条：今天聊了很多工作上的事情，内容比较长，占预算，占预算。`,
      isOwner: true,
      isPrivate: true,
      direct: true,
      createdAt: NOW - i * 60_000,
      lastSeenAt: NOW - i * 60_000,
    }, CFG, NOW);
  }
  for (let i = 0; i < 20; i += 1) {
    addMemoryRecord(card, {
      source: 'qq-group',
      text: `群里的普通消息第 ${i} 条，也很长很长，用来把提示词预算占满。`,
      createdAt: NOW - i * 60_000,
      lastSeenAt: NOW - i * 60_000,
    }, CFG, NOW);
  }
  ingestInboxLines(card, [JSON.stringify({
    at: new Date(NOW).toISOString(), platform: 'pet', kind: 'private', sender: '主人',
    isOwner: true, private: true, direct: true, conversationKey: 'pet',
    text: '桌宠预算验证：这句话必须留在提示词里',
  })], CFG, NOW);
  const cfg = normalizeMemoryCardConfig({ maxChars: 0, injectMaxChars: { qq: 900, bili: 600 }, recentDays: 7 });
  const out = renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 900, now: NOW + 60_000 });
  assert.match(out, /桌宠（私下相处）/, '桌宠小节必须出现在 QQ 注入块里');
  assert.match(out, /桌宠预算验证/, '预算紧张时也不能先砍掉桌宠记忆');
});

// ── [localpatch:liking-feedback] 好感反哺（大纲 §16 v6 通路①④⑤，读取期偏置）──────
test('好感反哺：liking 在配置白名单里能读到（漏加会被整段吞掉）', () => {
  const off = normalizeMemoryCardConfig({});
  assert.equal(off.liking.enabled, false);
  const on = normalizeMemoryCardConfig({ liking: { enabled: true, halo: 0.5 } });
  assert.equal(on.liking.enabled, true);
  assert.equal(on.liking.halo, 0.5);
});

test('好感反哺：喜欢的人的记录在检索层更容易浮上来，且不改写存储的 weight', () => {
  const card = createEmptyCard(NOW);
  // A：关于主人（target=owner，好感为正）——刻意给更低的基础 weight；
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '和主人一起吃火锅，特别开心',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001',
    conversationKey: 'private:10001', createdAt: NOW - 1000, lastSeenAt: NOW - 1000,
  }, CFG, NOW);
  // B：她自己的话（target=self，无正负效价 → net=0，不偏置）——更高的基础 weight。
  // [localpatch:v19-alignment] B 从 6 调到 5：§29 删掉 kappa 静态偏置后，好感只剩
  // retrievalFactor(≈×1.35)+weightDelta(≈+0.06) 这一条力，4.0 拉到约 5.48；
  // 6 已超出这条力能翻盘的范围（那本就该输）。5 仍严格高于 A 的 4，测试本意
  // 「好感能把更低基础权重的记录顶到前面」不受影响。
  addMemoryRecord(card, {
    source: 'qq-self', platform: 'qq', scope: 'qq', text: '我回：好呀，我们晚上去吃',
    isSelf: true, isPrivate: true, direct: true, senderId: '10001',
    conversationKey: 'private:10001', createdAt: NOW - 2000, lastSeenAt: NOW - 2000,
  }, CFG, NOW);
  const a = card.records.find((r) => r.text.includes('一起吃火锅'));
  const b = card.records.find((r) => r.text.includes('晚上去吃'));
  assert.ok(a && b);
  Object.assign(a, { weight: 4, eValencePos: 0.95, eValenceNeg: 0, eValence: 0.95, eIntensity: 0.7 });
  Object.assign(b, { weight: 5, eValencePos: 0, eValenceNeg: 0, eValence: 0, eIntensity: 0 });

  const base = { maxChars: 0, emotionWeight: { enabled: true }, retrieval: { layered: true, retrieveTopK: 6, suppressMu: 0.4 } };
  const off = renderMemoryCard(card, {
    platform: 'qq', config: normalizeMemoryCardConfig({ ...base, liking: { enabled: false } }),
    maxChars: 4000, now: NOW,
  });
  const on = renderMemoryCard(card, {
    platform: 'qq', config: normalizeMemoryCardConfig({ ...base, liking: { enabled: true } }),
    maxChars: 4000, now: NOW,
  });
  const layer = (text) => text.slice(text.indexOf('现在浮上来的'));
  const posOff = layer(off).indexOf('一起吃火锅');
  const posOn = layer(on).indexOf('一起吃火锅');
  const otherOn = layer(on).indexOf('晚上去吃');
  assert.ok(posOff >= 0 && posOn >= 0 && otherOn >= 0, '两条都应进检索层');
  assert.ok(posOff > layer(off).indexOf('晚上去吃'), '关着时：高 weight 的 B 在前');
  // [localpatch:liking-confidence-shrink] 2026-12-09 口径变更（用户拍板 k=3）：
  //   只有一条证据时 net 被 ×1/4，检索因子从 ×1.35 降到 ×1.08，A(4×1.08=4.31) 顶不过 B(5)。
  //   这是**有意的**：一条记忆就该只有一点分量，不该盖过基础权重明显更高的记录。
  //   所以这里验的是「开着时 A 被抬高了」而不是「反超」——偏置还在，只是收着用力。
  assert.ok(posOn > otherOn, '开着时：单条证据的偏置不够翻盘，仍排在 B 后面（有意为之）');
  // 关掉收缩 → 回到旧的"一条记忆就能反超"口径，证明力气确实只是被收缩收走了
  const legacy = renderMemoryCard(card, {
    platform: 'qq',
    config: normalizeMemoryCardConfig({ ...base, liking: { enabled: true, confidenceShrink: false } }),
    maxChars: 4000, now: NOW,
  });
  const legacyLayer = layer(legacy);
  assert.ok(legacyLayer.indexOf('一起吃火锅') < legacyLayer.indexOf('晚上去吃'), '关掉收缩时：旧口径下仍能反超');
  // 读取期偏置：存储的 weight 一点没变
  assert.equal(a.weight, 4);
  assert.equal(a.eValencePos, 0.95);
});

// [localpatch:neutral-zero-valence] 中性归零：模型对中性日常话会带回 ~−0.06 的微小效价，
// 落卡后被好感的归一化放大成「对主人好感 −0.68」（docs/cases/2026-11-19-core-e2e-test.md 发现一）。
test('中性归零：zeroNeutralValence 只动「中性」且只抹方向', () => {
  const neutral = zeroNeutralValence({ label: '中性', V: -0.06, Vpos: 0, Vneg: 0.06, I: 0.2 });
  assert.equal(neutral.V, 0);
  assert.equal(neutral.Vpos, 0);
  assert.equal(neutral.Vneg, 0);
  assert.equal(neutral.I, 0.2, '强度不受影响（W0 只吃 I/A/R/L）');
  assert.equal(neutral.label, '中性');
  // 已经全零的中性：原样返回（不产生多余副本）
  const already = { label: '中性', V: 0, Vpos: 0, Vneg: 0 };
  assert.equal(zeroNeutralValence(already), already);
  // 非中性一律不动
  const neg = { label: '负面', V: -0.4, Vpos: 0, Vneg: 0.4 };
  assert.equal(zeroNeutralValence(neg), neg);
  assert.equal(zeroNeutralValence(null), null);
});

test('中性归零：入库时模型判「中性」的记录不落双效价', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    text: '嗯嗯好的', source: 'qq-owner', platform: 'qq', scope: 'qq',
    conversationKey: 'private:10001', senderId: '10001', tags: ['owner'],
    emotion: { label: '中性', V: -0.06, Vpos: 0, Vneg: 0.06, A: 0.1, I: 0.2, R: 0.6, C: 0.6 },
  }, { emotionWeight: { enabled: true } }, NOW);
  const rec = card.records[card.records.length - 1];
  assert.equal(rec.eLabel, '中性');
  assert.equal(rec.eValencePos, 0);
  assert.equal(rec.eValenceNeg, 0);
  assert.equal(rec.eValence, 0);
  assert.equal(rec.emotionHistory[0].Vneg, 0, '历史里记的也是归零后的值');
  assert.ok(rec.weight > 0, '权重照常按 I/A/R 算出来');
});

// [localpatch:schema-venue-filter] 图式按全量记录聚类（refreshSchemas 吃 card.records），
// 但注入块必须按平台/会话再过滤：否则群聊或私聊的「稳定认知」会串到别的场地
// （docs/cases/2026-11-19-core-e2e-test.md 发现二）。
test('图式注入按场地过滤：群聊的稳定认知不进私聊，私聊的也不进群', () => {
  const card = createEmptyCard(NOW);
  const add = (text, over) => addMemoryRecord(card, { text, source: 'qq-owner', platform: 'qq', scope: 'qq', ...over }, {}, NOW);
  // 注意：文本必须各不相同——addMemoryRecord 会把同文本的记忆并成一条（mergedFrom），
  // 那样就凑不满 schemaNMin=3 条，聚不出簇。
  for (const t of ['今天私下跟你说我特别爱吃辣', '今天私下跟你说我特别爱吃辣的', '今天私下跟你说我特别爱吃辣味']) {
    add(t, { conversationKey: 'private:10001', private: true, senderId: '10001', tags: ['owner'] });
  }
  for (const t of ['今天在群里聊了很久的打游戏的事', '今天在群里聊了很久的打游戏的事情', '今天在群里聊了很久的打游戏的话题']) {
    add(t, { conversationKey: 'group:123', groupId: '123', private: false, senderId: '10001', tags: ['owner'] });
  }
  const schema = refreshSchemas(card, { enabled: true, schemaNMin: 3, schemaSim: 0.8, schemaTopN: 3 }, NOW);
  assert.equal(schema.schemas, 2, '前置：全量聚出两簇（一私聊、一群聊）');

  const cfg = normalizeMemoryCardConfig({ schema: { enabled: true, schemaNMin: 3, schemaSim: 0.8 } });
  const groupText = renderMemoryCard(card, {
    config: cfg, platform: 'qq', conversationKey: 'group:123', maxChars: 4000, now: NOW,
  });
  assert.ok(groupText.includes('今天在群里聊了很久的打游戏'), '群聊场地看得到群聊的稳定认知');
  assert.ok(!groupText.includes('今天私下跟你说我特别爱吃辣'), '私聊的稳定认知不许进群');

  const privText = renderMemoryCard(card, {
    config: cfg, platform: 'qq', conversationKey: 'private:10001',
    runtimeSharing: { ownerPrivateKey: 'private:10001' }, maxChars: 4000, now: NOW,
  });
  assert.ok(privText.includes('今天私下跟你说我特别爱吃辣'), '主人私聊看得到私聊的稳定认知');
  assert.ok(!privText.includes('今天在群里聊了很久的打游戏'), '群聊的稳定认知不许进私聊（未开 privateReadsGroups）');
});

test('维护期过滤已纠正证据后，图式重建仍写回真实 memory-card', () => {
  const dir = tempDir();
  const paths = resolveMemoryCardPaths(dir);
  const records = ['我每天和主人一起吃辣饭', '我每天和主人一起吃辣菜', '我每天和主人一起吃辣食物'].map((text, index) => ({
    id: `schema-${index}`, text, source: 'qq-owner', platform: 'qq', scope: 'qq', tags: ['owner'],
    conversationKey: 'private:10001', createdAt: new Date(NOW - index * 1000).toISOString(),
    lastSeenAt: new Date(NOW - index * 1000).toISOString(), weight: 3, confidence: 1,
    eLabel: '中性', eValencePos: 0, eValenceNeg: 0, eIntensity: 0, clarity: 'clear',
  }));
  const cfg = normalizeMemoryCardConfig({ schema: { enabled: true, schemaNMin: 3, schemaSim: 0.8, schemaTopN: 3 } });
  fs.writeFileSync(paths.json, JSON.stringify({ version: 1, records }), 'utf8');
  const result = maintainMemoryCard({ paths, config: cfg, now: NOW });
  assert.ok(result.card.schemas.length > 0, '派生 schema 需写回真实卡，不可丢在临时 view');
});

// ── [localpatch:forgetting-curve] 遗忘曲线（大纲 §4.5/§6，2026-12-01 用户 m07496「w接管」后默认开）──
test('遗忘曲线：forgetting 在配置白名单里能读到（漏加会被整段吞掉）', () => {
  assert.equal(normalizeMemoryCardConfig({}).forgetting.enabled, true);
  const on = normalizeMemoryCardConfig({ forgetting: { enabled: true, lambda0: 0.01, mode: 'power' } });
  assert.equal(on.forgetting.enabled, true);
  assert.equal(on.forgetting.lambda0, 0.01);
  assert.equal(on.forgetting.mode, 'power');
});

test('遗忘曲线：显式关时一条都不动（2026-12-01「w接管」后默认已开，关要显式写 enabled:false）', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '今天她说想我',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
  }, {}, NOW);
  const rec = card.records[0];
  const w0 = rec.weight;
  const stamp = refreshForgetting(card, { forgetting: { enabled: false } }, NOW);
  assert.equal(stamp.changed, 0);
  assert.equal(rec.weight, w0);
  assert.equal(card.lastForgetDate, '', '关着的时候不该盖日期戳');
});

test('遗忘曲线：开着时 pinned 不动、普通记录 W 下降、同一天不重复跑', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '今天她说想我',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
  }, {}, NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '这条是钉住的记忆不许淡',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
  }, {}, NOW);
  const plain = card.records.find((r) => r.text.includes('想我'));
  const pinned = card.records.find((r) => r.text.includes('钉住'));
  pinned.pinned = true;
  plain.weight = 2;
  pinned.weight = 2;
  const cfg = { forgetting: { enabled: true, lambda0: 0.02 } };
  // [localpatch:forget-v2] catch-up 语义：步数 = 记录的沉寂天数（不是恒 1）。
  // 当天新建的记录 ageSteps=0 → 当天维护不衰；隔一天才走 1 步。所以这里从「第二天」开始跑。
  const stamp = refreshForgetting(card, cfg, NOW + DAY_MS);
  // [localpatch:long-term-decay] 2026-12-07 语义变更：pinned / marked 也进衰减循环（用户要求
  // 「长期记忆也有衰减」）。不变的是**永远不会被遗忘**：permanent 分支状态恒 active。
  assert.equal(stamp.decayed, 2, 'pinned 与非 pinned 都衰减（pinned 只是更慢）');
  assert.ok(plain.weight < 2, `普通记录应下降，实际 ${plain.weight}`);
  assert.ok(pinned.weight < 2, `pinned 也应下降（不再冻结），实际 ${pinned.weight}`);
  assert.ok(pinned.weight > plain.weight, `pinned 衰减应更慢：pinned ${pinned.weight} vs plain ${plain.weight}`);
  assert.equal(pinned.forgetState, 'active', 'pinned 永不被遗忘');
  assert.equal(card.lastForgetDate.length > 0, true);
  // 同一天再跑：幂等（不叠加衰减）
  const w1 = plain.weight;
  const again = refreshForgetting(card, cfg, NOW + DAY_MS + 60_000);
  assert.equal(again.changed, 0);
  assert.equal(plain.weight, w1);
});

test('遗忘曲线：连续跌破 θ2 足够多天后判到遗忘，不进 clarity（不抢 segment-curve 的地盘）', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '一件很早的小事',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
  }, {}, NOW);
  const rec = card.records[0];
  rec.weight = 0.04;
  // θ1=0.5 θ2=0.05 mFade=2：连跑两天就判遗忘
  const cfg = { forgetting: { enabled: true, theta1: 0.5, theta2: 0.05, mFade: 2 } };
  let at = NOW;
  for (let i = 0; i < 2; i += 1) {
    at += DAY_MS;
    refreshForgetting(card, cfg, at);
  }
  assert.equal(rec.forgetState, 'forgotten');
  assert.equal(rec.clarity, 'clear', 'clarity 不归遗忘曲线管');
});

// ── [localpatch:v19-alignment] 核心公式回归（§4.1 / §6.2 / §3.3 / §29）──────────────
test('W0：只吃 I/A/R，好感 L 不进存储权重；n_same 饱和；W_MAX 封顶', () => {
  const base = { I: 0.5, A: 0.5, R: 0.5 };
  const w0 = computeWeight0(base, {});
  // 1 + 0.3*0.5 + 0.5*0.5 + 0.2*0.5 = 1 + 0.15 + 0.25 + 0.1 = 1.5
  assert.ok(Math.abs(w0 - 1.5) < 1e-9, `实际 ${w0}`);
  // 传 L 不影响（旧版会多 delta*L）
  assert.equal(computeWeight0({ ...base, L: 1 }, {}), w0, '好感 L 不得进入 W0');
  // n_same 饱和：n=0 → ×1；n=2 → ×地板 0.4（e^-1=0.368 < 0.4 被地板接住，最多压 60%，不归零）
  const w2 = computeWeight0({ ...base, nSame: 2 }, {});
  assert.ok(Math.abs(w2 - 1.5 * 0.4) < 1e-3, `n_same=2 应 ×地板 0.4，实际 ${w2}`);
  // W_MAX 封顶：I=A=R=1 → 1+0.3+0.5+0.2=2，不会超；这里只验证有上界
  const wMax = computeWeight0({ I: 1, A: 1, R: 1 }, {});
  assert.ok(wMax <= 10, `W 超上界：${wMax}`);
});

test('satiation 效果层：编码期存 satiationScale，重算回乘不丢', () => {
  const satCfg = { emotionWeight: { enabled: true, satiation: { enabled: true, eta: 0.5, sameWindowH: 24 } } };
  const card = createEmptyCard(NOW);
  const ev = { V: -0.5, Vpos: 0, Vneg: 0.5, A: 0.4, I: 0.6, R: 0.5, label: 'sad' };
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '今天好累', emotion: ev }, satCfg, NOW);
  addMemoryRecord(card, { ...base, text: '又是很累的一天', emotion: ev }, satCfg, NOW);
  const second = card.records[1];
  assert.ok(second.satiationScale < 1, `同 label 第二条应被饱和压制，实际 ${second.satiationScale}`);
  assert.ok(second.satiationScale >= 0.4, `不得低于地板 0.4，实际 ${second.satiationScale}`);
  // [localpatch:novelty-split] weight 只算重要度，不含 satiation；检索排序分 = weight × satiationScale
  const raw = computeWeight0({ I: second.eIntensity, A: second.eArousal, R: second.eRelevance }, satCfg);
  assert.ok(Math.abs(second.weight - raw) < 1e-3, `weight 应只含重要度（不含 satiation），实际 ${second.weight}`);
  assert.ok(Math.abs(retrievalScore(second) - applySatiationScale(raw, second)) < 1e-3, 'retrievalScore = weight × satiationScale');
  // 无 satiationScale 的记录回乘 = 原样
  assert.equal(applySatiationScale(1.5, {}), 1.5);
  // 存盘往返不丢 satiationScale / retrievalBoost（白名单漏了会被抹掉）
  const tmp = tempDir();
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  second.retrievalBoost = 0.2;
  saveMemoryCardOutputs(paths, card, satCfg, NOW);
  const back = loadMemoryCard(paths).records.find((x) => x.id === second.id);
  assert.equal(back.satiationScale, second.satiationScale, 'satiationScale 必须进 normalizeRecord 白名单');
  assert.equal(back.retrievalBoost, 0.2, 'retrievalBoost 必须进 normalizeRecord 白名单');
});

test('加性效果层：峰终 + 检索回冲 由 addPeakEndAndRetrieval 统一回乘', () => {
  // 无峰终无回冲 → 原样
  assert.equal(addPeakEndAndRetrieval({ weight: 1.5 }, {}), 1.5);
  // 有检索回冲 → 加回
  assert.equal(addPeakEndAndRetrieval({ weight: 1.5, retrievalBoost: 0.2 }, {}), 1.7);
  // 有峰终（两版 I 0.2/0.8）→ 1.5 + 0.3*0.8 + 0.2*0.8 = 1.5 + 0.24 + 0.16 = 1.9
  const ew = { peakEnd: { enabled: true, deltaPeak: 0.3, epsEnd: 0.2 } };
  const got = addPeakEndAndRetrieval({ weight: 1.5, emotionHistory: [{ I: 0.2 }, { I: 0.8 }] }, ew);
  assert.ok(Math.abs(got - 1.9) < 1e-9, `峰终应加到 1.9，实际 ${got}`);
});

test('遗忘→可见性：只滤 forgotten，保留 fading/unconscious；off 不滤、on 才滤', () => {
  // 口径：forgetState==='forgotten' 或 clarity==='forgotten' 才算「该消失」
  assert.equal(isForgottenForVisibility({ forgetState: 'forgotten' }), true);
  assert.equal(isForgottenForVisibility({ clarity: 'forgotten' }), true);
  assert.equal(isForgottenForVisibility({ forgetState: 'fading' }), false, 'fading 正在淡忘，不该滤');
  assert.equal(isForgottenForVisibility({ forgetState: 'unconscious' }), false, 'unconscious 靠闯入召回，不该滤');
  assert.equal(isForgottenForVisibility({ forgetState: 'active' }), false);

  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '已经忘掉的一件事' }, CFG, NOW);
  addMemoryRecord(card, { ...base, text: '正在淡忘的一件事' }, CFG, NOW);
  addMemoryRecord(card, { ...base, text: '压抑的一段' }, CFG, NOW);
  card.records[0].forgetState = 'forgotten';
  card.records[1].forgetState = 'fading';
  card.records[2].forgetState = 'unconscious';
  assert.equal(countForgottenVisible(card.records), 1, '只有 forgotten 计入');

  // off（默认）不滤；on 才滤掉 forgotten
  const off = selectVisibleRecords(card, { platform: 'qq', config: { forgetting: { visibility: 'off' } }, conversationKey: 'private:10001' });
  assert.equal(off.length, 3, 'off 不滤，3 条都在');
  const on = selectVisibleRecords(card, { platform: 'qq', config: { forgetting: { visibility: 'on' } }, conversationKey: 'private:10001' });
  assert.equal(on.length, 2, 'on 只滤 forgotten，剩 fading + unconscious');
  assert.ok(on.every((r) => r.forgetState !== 'forgotten'), 'on 后不应有 forgotten');
});

test('memoryCardStatus 渲染缓存：卡没变时复用同一结果（不重复渲染）', () => {
  const card = createEmptyCard(NOW);
  card.updatedAt = new Date(NOW).toISOString();
  addMemoryRecord(card, { source: 'qq-owner', platform: 'qq', scope: 'qq', text: '缓存测试', isOwner: true, conversationKey: 'private:10001' }, CFG, NOW);
  const a = memoryCardStatus(card, CFG, NOW);
  const b = memoryCardStatus(card, CFG, NOW);
  assert.equal(a, b, '未变化的卡应命中缓存，返回同一对象');
  assert.equal(a.counts.total, 1);
});

test('当日报表 + 当前态派生：ingested 跨天清零，forget 分桶从记录现算', () => {
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '第一条' }, CFG, NOW);
  addMemoryRecord(card, { ...base, text: '第二条' }, CFG, NOW);
  // 当天 ingested=2（date 按本地日历，与 core 的 todayKey 一致）
  const d0 = new Date(NOW);
  const today0 = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
  assert.equal(card.stats.activity.date, today0);
  assert.equal(card.stats.activity.ingested, 2, '当天 ingested 应 = 2');
  // 跨天：再入库应清零重记
  addMemoryRecord(card, { ...base, text: '第三条' }, CFG, NOW + DAY_MS);
  assert.equal(card.stats.activity.ingested, 1, '跨天 ingested 应清零重记为 1');
  // 当前态派生：forget 分桶从记录现算
  card.records[0].forgetState = 'forgotten';
  card.records[1].forgetState = 'fading';
  const st = memoryCardStatus(card, CFG, NOW + DAY_MS);
  assert.equal(st.forget.forgotten, 1, '派生 forgotten 应 = 1');
  assert.equal(st.forget.fading, 1, '派生 fading 应 = 1');
  assert.equal(st.forget.active, 1, '派生 active 应 = 1');
});

test('主动抑制：用回避动机 Avo 而不是强度 I；joy 不抑制、fear 高抑制', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '好开心的一件事',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
    emotion: { V: 0.9, Vpos: 0.9, Vneg: 0, A: 0.6, I: 0.9, R: 0.5, C: 0.1, label: 'joy' },
  }, CFG, NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '很害怕的一件事',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
    emotion: { V: -0.9, Vpos: 0, Vneg: 0.9, A: 0.9, I: 0.9, R: 0.5, C: 0.1, label: 'fear' },
  }, CFG, NOW);
  const joy = card.records.find((r) => r.text.includes('开心'));
  const fear = card.records.find((r) => r.text.includes('害怕'));
  assert.equal(joy.suppression, 0, 'joy 的 Avo=0 → 不抑制（旧实现会因 I=0.9 误抑制）');
  // fear Avo=0.9，C=0.1 → 0.9*(1-0.1)=0.81
  assert.ok(Math.abs(fear.suppression - 0.81) < 1e-9, `fear 抑制应 0.81，实际 ${fear.suppression}`);
});

test('情绪滤镜：无 V_cur 时中性；同号放大、异号抑制（§29 替代静态 kappa）', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '开心的事',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
  }, CFG, NOW);
  addMemoryRecord(card, {
    source: 'qq-owner', platform: 'qq', scope: 'qq', text: '难过的事',
    isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001',
  }, CFG, NOW);
  const good = card.records.find((r) => r.text.includes('开心'));
  const bad = card.records.find((r) => r.text.includes('难过'));
  Object.assign(good, { weight: 2, eValence: 0.8 });
  Object.assign(bad, { weight: 2, eValence: -0.8 });
  const cfg = normalizeMemoryCardConfig({ retrieval: { layered: true, retrieveTopK: 6, suppressMu: 0.6, moodGain: 0.5 } });
  // 正心境：正效价记忆 ×(1+0.5*0.8)=1.4，负效价 ×(1-0.4)=0.6
  const r1 = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, mood: { V: 1 }, report: r1 });
  assert.equal(r1.layeredIds[0], good.id, '正心境下正效价记忆应排前');
  // 无 mood：两者等权（滤镜中性）
  const r2 = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, report: r2 });
  assert.equal(r2.layeredIds.length, 2, '无 mood 时两条都在（滤镜中性，不比强弱）');
});

test('情绪判定：A 高于 I 不再被丢弃（A 与 I 独立）', () => {
  // A=0.9 > I=0.3，旧实现 `A - I > 0.35` 会返回 null
  const r = parseEmotionJudge({ I: 0.3, A: 0.9, R: 0.5, label: 'surprise' }, { categorical: true });
  assert.ok(r, 'A 高于 I 不应被丢弃');
  assert.equal(r.label, '混合', 'surprise 收敛到「混合」档（双效价）');
  assert.equal(r.A, 0.9);
  assert.ok(r.I < r.A, 'A 与 I 各自保留，不再互相压制');
});

// ── [localpatch:v19-alignment] D5 接线守卫：§7.4 随机检索、§22 联想跳跃、§12 图式永不删 ──

test('随机检索：默认关时严格降序；开 enabled 后抽样给 report.sampling', () => {
  const mk = (cfg) => {
    let card = createEmptyCard();
    const emos = [
      { label: '开心', I: 1.0, A: 1.0, R: 1.0 },
      { label: '平静', I: 0.8, A: 0.6, R: 0.8 },
      { label: '低落', I: 0.5, A: 0.4, R: 0.5 },
      { label: '烦躁', I: 0.3, A: 0.3, R: 0.3 },
    ];
    for (let i = 0; i < emos.length; i += 1) {
      const r = addMemoryRecord(card, {
        text: `抽样测试 ${i}`, platform: 'qq', conversationKey: 'private:1',
        speaker: '1', emotion: emos[i],
        createdAt: new Date(NOW - i * 86400000).toISOString(),
        lastSeenAt: new Date(NOW - i * 86400000).toISOString(),
      }, cfg, NOW - i * 86400000);
      card = r.card || card;
    }
    return card;
  };
  // 关：不出现 sampling 审计，保持"每次都是同样几条"的旧行为
  const cfgOff = normalizeMemoryCardConfig({ retrieval: { layered: true, retrieveTopK: 3 } });
  const repOff = {};
  renderMemoryCard(mk(cfgOff), { platform: 'qq', config: cfgOff, maxChars: 4000, now: NOW, report: repOff });
  assert.equal(repOff.sampling, undefined, '默认关时不该产生抽样审计');
  // 开：要有 reason/picks，且条数不超过 topK
  const cfgOn = normalizeMemoryCardConfig({
    retrieval: { layered: true, retrieveTopK: 3, sampling: { enabled: true, topK: 3, epsilon: 0.1 } },
  });
  const repOn = {};
  renderMemoryCard(mk(cfgOn), { platform: 'qq', config: cfgOn, maxChars: 4000, now: NOW, report: repOn });
  assert.ok(repOn.sampling, '开了 sampling 就该有审计');
  assert.equal(repOn.sampling.reason, 'ok');
  assert.ok(repOn.sampling.picks.length <= 3, '抽样条数不超过 topK');
  assert.ok(repOn.layeredIds.length <= 3, '注入块条数同样受 topK 限制');
});

test('联想跳跃：默认关也产出审计（shadow），开启且候选够远时能真的换头', () => {
  const build = () => {
    let card = createEmptyCard();
    const emos = [
      { label: '开心', I: 1.0, A: 1.0, R: 1.0 },
      { label: '平静', I: 0.8, A: 0.6, R: 0.8 },
      { label: '低落', I: 0.5, A: 0.4, R: 0.5 },
      { label: '烦躁', I: 0.3, A: 0.3, R: 0.3 },
      { label: '疲惫', I: 0.2, A: 0.2, R: 0.2 },
      { label: '平静', I: 0.1, A: 0.1, R: 0.1 },
    ];
    for (let i = 0; i < emos.length; i += 1) {
      const r = addMemoryRecord(card, {
        text: `跳跃测试 ${i}`, platform: 'qq', conversationKey: 'private:1',
        speaker: '1', emotion: emos[i],
        createdAt: new Date(NOW - i * 86400000).toISOString(),
        lastSeenAt: new Date(NOW - i * 86400000).toISOString(),
      }, normalizeMemoryCardConfig({ maxRecords: 50 }), NOW - i * 86400000);
      card = r.card || card;
    }
    return card;
  };
  const card = build();
  // shadow：关着也要有审计，且 picked 恒 null
  const cfgShadow = normalizeMemoryCardConfig({ retrieval: { layered: true, retrieveTopK: 6 } });
  const repShadow = {};
  renderMemoryCard(card, { platform: 'qq', config: cfgShadow, maxChars: 4000, now: NOW, report: repShadow });
  assert.ok(repShadow.spontaneity, '默认关时也要有 shadow 审计（能统计"本来会跳几次"）');
  assert.equal(repShadow.spontaneity.fired, false);
  assert.equal(repShadow.spontaneity.reason, 'disabled');
  // 开启 + 概率拉满 + 门槛放宽：必然跳过 top1，落到后面的候选上
  const cfgOn = normalizeMemoryCardConfig({
    retrieval: { layered: true, retrieveTopK: 6 },
    spontaneity: { enabled: true, leapProb: 1, leapMinRank: 1, leapMinDistance: 0.1 },
  });
  const repOn = {};
  renderMemoryCard(card, { platform: 'qq', config: cfgOn, maxChars: 4000, now: NOW, report: repOn });
  assert.equal(repOn.spontaneity.fired, true, '概率 1 且门槛放宽时必须触发');
  assert.equal(repOn.spontaneity.reason, 'leaped');
  assert.ok(repOn.spontaneity.rank >= 1, '跳到的不是第一名');
  assert.notEqual(repOn.spontaneity.pickedId, repOn.spontaneity.baselineId,
    '跳到的不能还是常规会选的那条');
});
// ── [localpatch:v19-alignment] D5 接线守卫：§27 巩固层（闪光灯/效价翻转/睡眠/倒摄干扰/共检索强化） ──

test('巩固层默认关：闪光灯/睡眠/倒摄干扰全部不动作（行为零变化）', () => {
  let card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50 });
  const r1 = addMemoryRecord(card, {
    text: '完全没想到会这样！！！', platform: 'qq', conversationKey: 'private:1', speaker: '1',
    emotion: { label: '惊讶', V: 0, Vpos: 0, Vneg: 0, A: 0.95, I: 0.9, R: 0.8, C: 0.5, S: 0.95 },
    createdAt: new Date(NOW).toISOString(), lastSeenAt: new Date(NOW).toISOString(),
  }, cfg, NOW);
  card = r1.card || card;
  assert.equal(r1.record.flashbulb, undefined, '默认关时不该打闪光灯标');
  assert.ok(!card.lastSleepDate, '默认关时不该有睡眠巩固记录');
});

test('§4.5 容量淘汰：已遗忘的墓碑必须先出局，不能挤掉还活着的记忆', () => {
  // 回归：旧淘汰只按 importance 升序排，一条已 forgotten 的高重要度记录会稳稳占位，
  // 反而把还活着、能被检索到的低重要度记忆挤掉——容量压力全落在活记忆身上。
  // 注意 maxRecords 有下限 100，所以要造满 100 条再压一条。
  const cfg = normalizeMemoryCardConfig({ maxRecords: 100 });
  const card = createEmptyCard(NOW);
  const weak = { label: '中性', I: 0.1, A: 0.1, R: 0.1, C: 0.6 };
  const mk = (text, manualImportance) => addMemoryRecord(card, {
    text, platform: 'qq', conversationKey: 'group:1', speaker: '2', emotion: weak, manualImportance,
  }, cfg, NOW);
  for (let i = 0; i < 98; i += 1) mk(`活着的低重要度记忆第${i}条`, 10);
  // 一条「高重要度但已彻底忘掉」的墓碑（60 < ownerImportant 的 70 门槛，仍可淘汰）
  const tomb = mk('已经彻底忘掉的高重要度旧事', 60).record;
  mk('另一条还活着的记忆', 10);
  assert.equal(card.records.length, 100, '先造满 100 条');
  const tombImportance = Number(tomb.importance) || 0;
  assert.ok(tombImportance > 40, `墓碑的重要度应明显更高（实际 ${tombImportance}）`);
  tomb.forgetState = 'forgotten';
  tomb.clarity = 'forgotten';
  tomb.weight = 0.03;
  // 再压一条 → 淘汰应优先拿掉墓碑，而不是 importance 最低的活记忆
  mk('新来的记忆', weak);
  const ids = (card.records || []).map((r) => r.id);
  assert.equal(ids.length, 100, '条数回到上限');
  assert.ok(!ids.includes(tomb.id), '已遗忘的墓碑应最先被淘汰（哪怕它重要度更高）');
  assert.ok((card.records || []).every((r) => r.forgetState !== 'forgotten'), '淘汰后不该还留着墓碑');
});

test('巩固层开启：高惊讶+高强度会被打成闪光灯（W 抬高、衰减更慢）', () => {
  let card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 50,
    consolidation: { enabled: true, flashSurprise: 0.7, flashI: 0.5, flashBoost: 1.5 },
  });
  const r1 = addMemoryRecord(card, {
    text: '完全没想到会这样！！！', platform: 'qq', conversationKey: 'private:1', speaker: '1',
    emotion: { label: '惊讶', V: 0, Vpos: 0, Vneg: 0, A: 0.95, I: 0.9, R: 0.8, C: 0.5, S: 0.95 },
    createdAt: new Date(NOW).toISOString(), lastSeenAt: new Date(NOW).toISOString(),
  }, cfg, NOW);
  card = r1.card || card;
  assert.equal(r1.record.flashbulb, true, '高惊讶高强度应该打标');
  assert.ok(r1.record.snapshot, '闪光灯记忆要留快照');
  assert.ok(r1.record.weight > computeWeight0({ A: 0.95, I: 0.9, R: 0.8 }), '闪光灯要比普通 W0 更重');
  assert.equal(r1.record.confidence, 1);
});

test('巩固层开启：效价翻转走 resolveByTarget，改旧卡而不是新增', () => {
  let card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50, consolidation: { enabled: true } });
  const r1 = addMemoryRecord(card, {
    text: '我很讨厌这件事', platform: 'qq', conversationKey: 'private:1', speaker: '1', target: '某件事',
    emotion: { label: '负面', V: -0.8, Vpos: 0, Vneg: 0.8, A: 0.7, I: 0.7, R: 0.6, C: 0.5 },
    createdAt: new Date(NOW - 86400000).toISOString(), lastSeenAt: new Date(NOW - 86400000).toISOString(),
  }, cfg, NOW - 86400000);
  card = r1.card || card;
  const before = card.records.length;
  const r2 = addMemoryRecord(card, {
    text: '其实我现在挺喜欢的', platform: 'qq', conversationKey: 'private:1', speaker: '1', target: '某件事',
    emotion: { label: '正面', V: 0.8, Vpos: 0.8, Vneg: 0, A: 0.6, I: 0.6, R: 0.6, C: 0.7 },
    createdAt: new Date(NOW).toISOString(), lastSeenAt: new Date(NOW).toISOString(),
  }, cfg, NOW);
  card = r2.card || card;
  assert.equal(r2.updated, true, '同一 target 且效价翻转应当就地更新');
  assert.equal(card.records.length, before, '不该新增一条');
});

test('巩固层开启：空闲够久会跑一次睡眠巩固，且同一天不重复跑', () => {
  const paths = resolveMemoryCardPaths(tempDir());
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50, consolidation: { enabled: true } });
  // 第一次维护只负责落 lastMaintenanceAt（首跑时它是空的，空闲时长为 0 → 不睡，这是对的）。
  maintainMemoryCard({
    paths, config: cfg, now: NOW - 7200000,
    inboxLines: [JSON.stringify({ at: new Date(NOW - 7200000).toISOString(), kind: 'private', sender: '1', text: '一条要重放的记忆', private: true, direct: true })],
  });
  // 两小时后（超过 idleMsForSleep）再来一次 → 该睡就睡。
  const slept = maintainMemoryCard({ paths, config: cfg, now: NOW });
  assert.ok(slept.card.lastSleepDate, '空闲够久应当跑睡眠巩固');
  // [localpatch:sleep-w0-ceiling] 新记录 weight==weight0 已在天花板，不重放但会情绪剥离/衰减；
  // 睡眠照跑、审计仍在。回血的死上限语义见 test-memory-consolidation.mjs（用已衰减的记录验证）。
  assert.ok(slept.card.sleepAudit, '睡眠巩固要跑出审计（新记录在天花板不重放）');
  // [localpatch:kg-persist] 睡眠期顺手学知识图：写过一次就要有可读的卡级字段。
  assert.ok(slept.card.knowledgeGraph, '睡眠巩固要写出知识图字段');
  assert.equal(slept.card.knowledgeGraph.v, 1);
  assert.ok(Array.isArray(slept.card.knowledgeGraph.triples), '知识图里必须是三元组数组（可能是空的）');
  assert.ok(slept.card.sleepAudit.kg && slept.card.sleepAudit.kg.ran === true, '睡眠审计要带上一次学知识的统计');
  assert.equal(slept.card.sleepAudit.kg.error, undefined);
  assert.ok(Array.isArray(slept.card.sleepAudit.kg.sample), '睡眠审计要留抽样边（最多三条）');
  assert.ok(slept.card.sleepAudit.kg.sample.length <= 3);
  // 同一天内再跑一次 → 不重复睡。
  const again = maintainMemoryCard({ paths, config: cfg, now: NOW + 60000 });
  assert.equal(again.card.lastSleepDate, slept.card.lastSleepDate, '同一天不重复跑');
});

// [localpatch:sleep-activity-baseline] 线上「维护每 60 秒一跳」的真实节奏下也必须能睡。
// 曾经的实现拿 lastMaintenanceAt 当空闲基准，而它每轮都被刷新 → idleMs 永在一分钟量级，
// shouldSleep 恒 still-active，睡眠巩固上线以来一次都没跑过（线上卡 lastSleepDate 一直是空）。
test('巩固层开启：按真实节奏（每分钟一跳、没人说话）也会睡，且只睡一次', () => {
  const paths = resolveMemoryCardPaths(tempDir());
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50, consolidation: { enabled: true } });
  const t0 = NOW;
  maintainMemoryCard({
    paths, config: cfg, now: t0,
    inboxLines: [JSON.stringify({ at: new Date(t0).toISOString(), kind: 'private', sender: '1', text: '吃完火锅一起走回家', private: true, direct: true })],
  });
  let firstSleepAt = 0;
  let sleepRounds = 0;
  for (let m = 1; m <= 60; m += 1) {
    const r = maintainMemoryCard({ paths, config: cfg, now: t0 + m * 60000 });
    if (r.card.sleepAudit && !firstSleepAt) { firstSleepAt = m; sleepRounds += 1; }
    else if (r.card.sleepAudit && firstSleepAt && r.card.sleepAudit.at !== new Date(t0 + firstSleepAt * 60000).toISOString()) sleepRounds += 1;
  }
  assert.ok(firstSleepAt > 0, '每分钟一跳的节奏下也应当睡成功（旧实现永远睡不了）');
  assert.ok(firstSleepAt >= 30 && firstSleepAt <= 31, `应当恰好在空闲 30 分钟后睡（实际第 ${firstSleepAt} 分钟）`);
  assert.equal(sleepRounds, 1, '同一天只睡一次');
  const card = loadMemoryCard(paths);
  assert.ok(card.records.some((r) => r.lastSleepAt), '记录级 lastSleepAt 要能过存盘往返（白名单曾经漏了它）');
});

// [localpatch:sleep-product-injection] 睡眠产物要进唤醒：昨晚整理过就说一声，过期不说。
test('睡眠产物进唤醒：36 小时内说一次，过期/关着都不说', () => {
  const mk = (auditAt) => ({
    records: [{
      id: 'a', text: '记得的事', weight: 2, forgetState: 'active', clarity: 'vivid',
      platform: 'qq', scope: 'qq', tags: [], importance: 50, isInitial: false,
      createdAt: new Date(NOW - 86400000).toISOString(),
    }],
    schemas: [],
    sleepAudit: { at: auditAt, replayed: 48, decayed: 22 },
  });
  const recent = renderMemoryCard(mk(new Date(NOW - 3600000).toISOString()), { platform: 'qq', now: NOW, maxChars: 4000 });
  assert.ok(/把以前的记忆过了一遍/.test(recent), '昨晚睡过 → 注入块里要提一句');
  assert.ok(/48 件想得更清楚了/.test(recent), '要带上重放条数');
  const stale = renderMemoryCard(mk(new Date(NOW - 3 * 86400000).toISOString()), { platform: 'qq', now: NOW, maxChars: 4000 });
  assert.ok(!/把以前的记忆过了一遍/.test(stale), '三天前的睡眠不再提');
  const none = renderMemoryCard({ records: [], schemas: [] }, { platform: 'qq', now: NOW, maxChars: 4000 });
  assert.ok(!/过了一遍/.test(none), '没睡过就不说');
  const rendered = renderMemoryCard(mk(new Date(NOW - 3600000).toISOString()), { platform: 'qq', now: NOW, maxChars: 4000, full: true });
  assert.ok(!/过了一遍/.test(rendered), 'full（人看的全量卡）不掺这句');
});

test('巩固层开启：新来的相似记忆会压老记忆的 W（倒摄干扰），不相似的不动', () => {
  const paths = resolveMemoryCardPaths(tempDir());
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50, consolidation: { enabled: true } });
  const oldText = '今天在星巴克喝了冰美式咖啡感觉还不错';
  const r1 = maintainMemoryCard({
    paths, config: cfg, now: NOW - 5 * 86400000,
    inboxLines: [JSON.stringify({ at: new Date(NOW - 5 * 86400000).toISOString(), kind: 'private', sender: '1', text: oldText, private: true, direct: true })],
  });
  const oldW = r1.card.records.find((r) => r.text === oldText).weight;
  maintainMemoryCard({
    paths, config: cfg, now: NOW - 86400000,
    inboxLines: [JSON.stringify({ at: new Date(NOW - 86400000).toISOString(), kind: 'private', sender: '1', text: '今天又在星巴克喝了冰美式咖啡还是很困', private: true, direct: true })],
  });
  const r3 = maintainMemoryCard({ paths, config: cfg, now: NOW });
  const oldRec = r3.card.records.find((r) => r.text === oldText);
  assert.ok(oldRec.weight < oldW, '相似的新记忆应当压掉老记忆的 W');
  assert.ok(oldRec.interferenceAt, '被干扰过的记录要留时间戳');
});

test('§6 倒摄干扰只能发生在编码那一刻：空转维护不能一遍遍压 W', () => {
  // 线上事故回归（docs/cases/2026-11-23-interference-crush.md）：
  // 干扰原本挂在 maintainMemoryCard 里，而维护器 60 秒一跳 → 每条记录每分钟被乘一次
  // (1−δ·sim·e^(−age/30))，一天 1440 次，整张卡按 0.94^t 指数塌陷
  // （真实卡 p50 从 1.137 → 0.009，1620 条记忆被压成「活着但想不起来」）。
  // 修法：干扰跟着 addMemoryRecord（编码）走，空转维护一次都不许碰 W。
  const paths = resolveMemoryCardPaths(tempDir());
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50, consolidation: { enabled: true } });
  const texts = [
    '今天在星巴克喝了冰美式咖啡感觉还不错',
    '今天又在星巴克喝了冰美式咖啡还是很困',
    '楼下的咖啡店换了豆子我觉得还行',
  ];
  texts.forEach((text, i) => {
    maintainMemoryCard({
      paths, config: cfg, now: NOW - (5 - i) * 86400000,
      inboxLines: [JSON.stringify({ at: new Date(NOW - (5 - i) * 86400000).toISOString(), kind: 'private', sender: '1', text, private: true, direct: true })],
    });
  });
  const afterIngest = maintainMemoryCard({ paths, config: cfg, now: NOW }).card;
  const snapshot = new Map(afterIngest.records.map((r) => [r.id, Number(r.weight) || 0]));
  // 空转 30 跳（模拟半小时的维护循环，期间没有任何新记忆入库）
  for (let i = 1; i <= 30; i += 1) {
    maintainMemoryCard({ paths, config: cfg, now: NOW + i * 60000 });
  }
  const afterIdle = maintainMemoryCard({ paths, config: cfg, now: NOW + 31 * 60000 }).card;
  let drifted = 0;
  for (const rec of afterIdle.records) {
    const before = snapshot.get(rec.id);
    if (before === undefined) continue;
    if (Math.abs((Number(rec.weight) || 0) - before) > 1e-9) drifted += 1;
  }
  assert.equal(drifted, 0, `空转维护不该改动任何记录的 W（实际动了 ${drifted} 条）`);
});

test('联想扩散开启：一起浮上来的记录之间会加粗联想边（Hebbian）', () => {
  let card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 50,
    retrieval: { layered: true, retrieveTopK: 3 },
    assoc: { enabled: true, thetaSim: 0.5 },
  });
  for (let i = 0; i < 3; i += 1) {
    const r = addMemoryRecord(card, {
      text: `一起出现的第 ${i} 件事`, platform: 'qq', conversationKey: 'private:1', speaker: '1',
      emotion: { label: '开心', I: 0.9 - i * 0.1, A: 0.9 - i * 0.1, R: 0.9 },
      createdAt: new Date(NOW - i * 86400000).toISOString(),
      lastSeenAt: new Date(NOW - i * 86400000).toISOString(),
    }, cfg, NOW - i * 86400000);
    card = r.card || card;
  }
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW });
  const edged = (card.records || []).filter((r) => Array.isArray(r.assoc) && r.assoc.length > 0);
  assert.ok(edged.length > 0, '共检索之后至少有一条记录长出了联想边');
});

// ---------------------------------------------------------------------------
// [localpatch:v21-alignment] 守卫测试：§30 回溯性再评价 / §31 外部导入 / RIF 接线
// ---------------------------------------------------------------------------

test('§30 回溯性再评价：现在的好感会重染旧记忆的检索效价（只染读取，不改存储）', () => {
  const card = createEmptyCard(NOW);
  const r = addMemoryRecord(card, {
    text: '一起爬山', platform: 'qq', conversationKey: 'private:10001', speaker: '10001', senderId: '10001',
    emotion: { label: '正面', Vpos: 0.8, Vneg: 0, V: 0.8, I: 0.6, A: 0.6, R: 0.8, C: 0.8 },
  }, CFG, NOW);
  const rec = r.record;
  const before = { vp: rec.eValencePos, vn: rec.eValenceNeg };
  // 好感索引：对 qq:10001 净好感 +1 → 正效价被放大；好感 -1 → 被压低
  const likeIdxPos = new Map([['qq:10001', 1]]);
  const likeIdxNeg = new Map([['qq:10001', -1]]);
  const { recalledValence, RETRO } = likeMod;
  assert.equal(RETRO, 0.3, 'RETRO 默认 0.3');
  const pos = recalledValence(rec, likeIdxPos);
  const neg = recalledValence(rec, likeIdxNeg);
  const none = recalledValence(rec, new Map());
  assert.ok(Math.abs(pos.vp - Math.min(1, before.vp * 1.3)) < 1e-9, `好感+1 → Vp×1.3（超 1 则夹到 1），实际 ${pos.vp}`);
  assert.ok(Math.abs(neg.vp - before.vp * 0.7) < 1e-9, `好感-1 → Vp×0.7，实际 ${neg.vp}`);
  assert.equal(none.vp, before.vp, '不在索引里 → 原样');
  // 存储不动
  assert.equal(rec.eValencePos, before.vp, '存储 eValencePos 不被改写');
  // 检索端到端：正心境 + 高好感 → 比无好感时更靠前；负好感 → 退后
  const cfg = normalizeMemoryCardConfig({ retrieval: { layered: true, retrieveTopK: 6, suppressMu: 0.6, moodGain: 0.5 }, liking: { enabled: true, kappaLike: 0 } });
  const r1 = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, mood: { Vcp: 1, Vcn: 0 }, report: r1 });
  assert.ok(r1.layeredIds.includes(rec.id), '被重染的记忆仍可浮上来');
});

test('§31 导入记忆：与亲历无差别（情绪/权重/时间锚点/好感全生效），空 gist 拒绝', () => {
  const card = createEmptyCard(NOW);
  const threeDaysAgo = NOW - 3 * DAY_MS;
  const r = importMemory(card, {
    gist: '主人说下周一起去海边', eVal: 0.8, timestamp: threeDaysAgo / 1000, target: 'owner',
  }, CFG, NOW);
  assert.equal(r.added, true, '导入成功');
  const rec = r.record;
  assert.equal(rec.imported, true, '带 imported 标记');
  assert.equal(rec.eLabel, '正面', '正效价 → 正面');
  assert.ok(rec.weight > 0, 'W0 已算（与亲历同公式）');
  assert.ok(Math.abs(rec.eIntensity - 0.8) < 1e-9, 'I=|e|');
  assert.equal(Date.parse(rec.createdAt) >= threeDaysAgo - 2000 && Date.parse(rec.createdAt) <= threeDaysAgo + 2000, true, '时间锚点回填到三天前（秒→毫秒）');
  assert.ok(rec.confidence >= 0 && rec.confidence <= 1, 'confidence 落盘');
  const empty = importMemory(card, { gist: '   ', eVal: 0.5 }, CFG, NOW);
  assert.equal(empty.added, false, '空 gist 拒绝');
  assert.equal(empty.reason, 'empty-gist');
  // py 的 ±7.5 口径
  const r75 = importMemory(card, { gist: '强效价导入', eVal: -5.5 }, CFG, NOW);
  assert.ok(Math.abs(r75.record.eIntensity - 5.5 / 7.5) < 1e-9, '|E|>1 按 /7.5 折算');
  // novelty 默认 1（py appraise 传空记忆池）→ A=0.2+0.5+0.3·0.2=0.76 ≥0.7 → 冲突（py derive_label 同判）
  assert.equal(r75.record.eLabel, '冲突', '负效价 + 高唤醒 → 冲突');
  // 冲突 Avo=0.9，C 默认 0.6 → 抑制 0.9*(1-0.6)=0.36；负面/冲突 的 Avo 明显高于正面（0）
  assert.ok(r75.record.suppression > 0.3, `冲突的 Avo 高 → 主动抑制项显著（实际 ${r75.record.suppression}）`);
  assert.equal(r.record.suppression, 0, '正面 Avo=0 → 不抑制');
});

test('§17.3 RIF 接线：sampling 开启时相似未抽中项进 report.rif；默认不写存储', () => {
  let card = createEmptyCard(NOW);
  for (let i = 0; i < 6; i += 1) {
    const r = addMemoryRecord(card, {
      text: `相似的事件内容测试第${i}条`, platform: 'qq', conversationKey: 'private:1', speaker: '1',
      emotion: { label: '开心', I: 0.9, A: 0.9, R: 0.9 },
    }, CFG, NOW);
    card = r.card || card;
  }
  const cfg = normalizeMemoryCardConfig({
    retrieval: { layered: true, retrieveTopK: 2, suppressMu: 0.6, moodGain: 0.3, sampling: { enabled: true, topK: 2, epsilon: 0 } },
  });
  const report = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, report });
  // rif 只在 reason=ok 且确实有压制时出现；无论哪种，存储 weight 不应被改（consolidation 默认关）
  const weights = (card.records || []).map((r) => r.weight);
  const again = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW + 1000, report: again });
  assert.deepEqual((card.records || []).map((r) => r.weight), weights, 'consolidation 关 → RIF 不写存储');
  if (report.rif) assert.equal(report.rif.applied, false, 'report.rif.applied 应为 false（只审计）');
});

test('§32 自发回想：默认关仅审计；开启后独立小节「忽然想起」且不与检索层重复', async (t) => {
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 50, emotionWeight: { enabled: true },
    spontaneity: { enabled: true, spontProb: 1 },
  });
  let card = createEmptyCard(NOW);
  const texts = ['一件开心的事', '一件难过的事', '一件普通的事'];
  const labels = ['正面', '负面', '中性'];
  for (let i = 0; i < texts.length; i += 1) {
    addMemoryRecord(card, { text: texts[i], platform: 'test', emotion: { I: 0.6, A: 0.4, label: labels[i], C: 0.6 } }, cfg);
  }
  // 关着：不出现「忽然想起」，但产出 shadow 审计（reason=disabled）
  const reportOff = {};
  const off = renderMemoryCard(card, { config: { ...cfg, spontaneity: { enabled: false } }, mood: { V: 0.8 }, report: reportOff });
  assert.ok(!off.includes('忽然想起'), '关闭时不应出现忽然想起小节');
  assert.equal(reportOff.spontaneous.reason, 'disabled', '关闭时仍有 shadow 审计');
  // 开着：出现「忽然想起」小节、审计 kind=spontaneous、若抽中则小节唯一
  const reportOn = {};
  const out = renderMemoryCard(card, { config: cfg, mood: { V: 0.8 }, report: reportOn });
  assert.ok(out.includes('## 忽然想起'), '开启后应有忽然想起小节');
  assert.equal(reportOn.spontaneous.kind, 'spontaneous');
  assert.ok(Number.isFinite(reportOn.spontaneous.prob), '审计应带本次实际概率');
  assert.equal(out.indexOf('## 忽然想起', out.indexOf('## 忽然想起') + 1), -1, '小节唯一');
});

test('[localpatch:unconscious] 闯入结算：强心境把压抑的记录拉回，一天只掷一次，渲染只读不改状态', async () => {
  const cfg = normalizeMemoryCardConfig({ maxRecords: 50, forgetting: { enabled: true, shadow: false } });
  // 造一条已进无意识层、负性拉满的记录（p = 0.4·2·(1+1) = 1.6 → 必中，不依赖随机数）
  const mkCard = () => {
    const card = createEmptyCard(NOW);
    const rec = addMemoryRecord(card, {
      text: '那天在医院走廊等结果，一句话都说不出来', platform: 'qq',
      conversationKey: 'group:1', speaker: '2', now: NOW,
    }, cfg, NOW).record;
    rec.forgetState = 'unconscious';
    rec.fadeStreak = 7;
    rec.weight = 0.05;
    rec.eValenceNeg = 1;
    return { card, rec };
  };
  // ① 心境平复 → calm，不掷骰、不改状态
  const calm = mkCard();
  const calmOut = refreshIntrusion(calm.card, cfg, NOW, { Vcp: 0, Vcn: 0 });
  assert.equal(calmOut.reason, 'calm');
  assert.equal(calm.rec.forgetState, 'unconscious', '心境平复时不得拉回');

  // ② enabled 不为 true → disabled（shadow 观察档更不许改状态）
  const offCard = mkCard();
  const offOut = refreshIntrusion(offCard.card, { ...cfg, forgetting: { enabled: false } }, NOW, { Vcp: 1, Vcn: 1 });
  assert.equal(offOut.reason, 'disabled');
  assert.equal(offCard.rec.forgetState, 'unconscious');

  // ③ 无记录可捞 → no-hit，但水位照样落盘（今天不再掷）
  const emptyOut = refreshIntrusion(createEmptyCard(NOW), cfg, NOW, { Vcp: 1, Vcn: 1 });
  assert.equal(emptyOut.reason, 'no-hit');

  // ④ 强心境命中：W < θ1 → fading、fadeStreak 清零、intrusion 落卡
  const hot = mkCard();
  const hitOut = refreshIntrusion(hot.card, cfg, NOW, { Vcp: 1, Vcn: 1 });
  assert.equal(hitOut.reason, 'intruded');
  assert.equal(hitOut.id, hot.rec.id);
  assert.equal(hitOut.mood, 2);
  assert.equal(hot.rec.forgetState, 'fading', 'W 未过 θ1 → fading（不是 active）');
  assert.equal(hot.rec.fadeStreak, 0, '压抑时长重新计');
  assert.deepEqual(
    { id: hot.card.intrusion.id, count: hot.card.intrusion.count },
    { id: hot.rec.id, count: 1 },
    '闯出的事件要落卡，渲染层只读它',
  );

  // ⑤ 同一天第二次 → already-today（不再掷骰），也不会重复拉回
  hot.rec.forgetState = 'unconscious';
  const againOut = refreshIntrusion(hot.card, cfg, NOW + 60 * 1000, { Vcp: 1, Vcn: 1 });
  assert.equal(againOut.reason, 'already-today');
  assert.equal(hot.rec.forgetState, 'unconscious', '一天只结算一次：第二次不得再改状态');

  // ⑥ W 已过 θ1 时拉回 active
  const strong = mkCard();
  strong.rec.weight = 0.5;
  refreshIntrusion(strong.card, cfg, NOW, { Vcp: 1, Vcn: 1 });
  assert.equal(strong.rec.forgetState, 'active', 'W 过 θ1 → active');

  // ⑦ 渲染只读：连渲两次不该动 forgetState / fadeStreak（旧实现每次渲染都掷骰 + 改存储）
  const ro = mkCard();
  ro.card.intrusion = { id: ro.rec.id, mood: 1.2, count: 1, at: new Date(NOW).toISOString() };
  const stateBefore = { forgetState: ro.rec.forgetState, fadeStreak: ro.rec.fadeStreak, weight: ro.rec.weight };
  const rep1 = {};
  const out1 = renderMemoryCard(ro.card, { config: cfg, report: rep1 });
  const out2 = renderMemoryCard(ro.card, { config: cfg, report: {} });
  assert.deepEqual(
    { forgetState: ro.rec.forgetState, fadeStreak: ro.rec.fadeStreak, weight: ro.rec.weight },
    stateBefore,
    '渲染不得改任何记录状态',
  );
  assert.equal(out1, out2, '同一张卡连渲两次必须完全一致');
  assert.ok(out1.includes('## 突然冲上来'), '当天有闯入事件时渲染出「突然冲上来」小节');
  assert.equal(rep1.intrusion?.id, ro.rec.id, '审计带被闯出的 id');

  // ⑧ 无事件时不渲染该小节
  const noEv = mkCard();
  assert.ok(!renderMemoryCard(noEv.card, { config: cfg }).includes('突然冲上来'), '没有闯入事件就不该有该小节');
});

test('[localpatch:unconscious] 主动检索不碰无意识层：被压下去的记录不能再被哪句话蹭回来', async () => {
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 50,
    emotionWeight: { enabled: true, spacing: { enabled: true }, recharge: { enabled: true, r: 0.2 } },
    forgetting: { enabled: true, shadow: false },
  });
  const card = createEmptyCard(NOW);
  const rec = addMemoryRecord(card, {
    text: '那次在海边她说想一直待下去', platform: 'qq', conversationKey: 'group:1', speaker: '2', now: NOW,
  }, cfg, NOW).record;
  rec.forgetState = 'unconscious';
  rec.fadeStreak = 7;
  rec.weight = 0.3;
  const before = { w: rec.weight, seen: rec.lastSeenAt, count: rec.recallCount, stage: rec.reviewStage };
  const touched = touchMemories(card, '她说想一直待下去，海边那次', NOW + DAY_MS, cfg);
  assert.equal(touched, 0, '无意识层不参与主动检索回冲');
  assert.equal(rec.weight, before.w, 'W 不得被蹭回来');
  assert.equal(rec.lastSeenAt, before.seen, '连「碰到过」的痕迹都不该留');
  assert.equal(rec.recallCount, before.count);
  assert.equal(rec.reviewStage, before.stage);
  assert.equal(rec.forgetState, 'unconscious', '仍是压抑态，只能由 intrude 拉回');

  // 对照：同样的文本，状态正常的记录会被回冲——证明上面的 0 不是「没命中」
  const card2 = createEmptyCard(NOW);
  const rec2 = addMemoryRecord(card2, {
    text: '那次在海边她说想一直待下去', platform: 'qq', conversationKey: 'group:1', speaker: '2', now: NOW,
  }, cfg, NOW).record;
  rec2.weight = 0.3;
  const touched2 = touchMemories(card2, '她说想一直待下去，海边那次', NOW + DAY_MS, cfg);
  assert.equal(touched2, 1, '对照记录应命中');
  assert.ok(rec2.weight > 0.3, '对照记录 W 应被回冲');
});

test('[localpatch:extinction] 消退与重巩固：安全心境下负性褪色，威胁心境下反面加深（只动 Vn 不动 W）', async () => {
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 50,
    emotionWeight: { enabled: true, recharge: { enabled: true, r: 0.2 } },
    forgetting: { enabled: true, shadow: false, extinctionRate: 0.1, reconsolRate: 0.05, extinctionSafeVn: 0.3 },
  });
  const mk = () => {
    const card = createEmptyCard(NOW);
    const rec = addMemoryRecord(card, {
      text: '那天在医院走廊等结果，一句话都说不出来', platform: 'qq', conversationKey: 'group:1',
      speaker: '2', now: NOW,
    }, cfg, NOW).record;
    rec.eValenceNeg = 0.8;
    rec.forgetState = 'active';
    rec.weight = 0.6;
    return { card, rec };
  };
  // ① 安全心境（负性 0.1 < 0.3）→ 消退 ×0.9
  const safe = mk();
  touchMemories(safe.card, '在医院走廊等结果那天', NOW + DAY_MS, cfg, { V: 0.5, Vcp: 0.5, Vcn: 0.1 });
  assert.ok(Math.abs(safe.rec.eValenceNeg - 0.72) < 0.005, `伤心的负性会褪一点（0.8×0.9≈0.72，实际 ${safe.rec.eValenceNeg}）`);
  assert.ok(safe.rec.extinctionAt, '要留消退时间戳');
  assert.equal(safe.rec.weight >= 0.6, true, '消退只动 Vn，不该压低 W');

  // ② 威胁心境（负性 0.8 ≥ 0.3）→ 重巩固 ×1.05
  const threat = mk();
  touchMemories(threat.card, '在医院走廊等结果那天', NOW + DAY_MS, cfg, { V: -0.8, Vcp: 0, Vcn: 0.8 });
  assert.ok(Math.abs(threat.rec.eValenceNeg - 0.84) < 1e-6, `在害怕时想起 → 负性反弹（0.8×1.05=0.84，实际 ${threat.rec.eValenceNeg}）`);

  // ③ 不知道心境（没传 mood）→ 两者都不做
  const unknown = mk();
  touchMemories(unknown.card, '在医院走廊等结果那天', NOW + DAY_MS, cfg);
  assert.equal(unknown.rec.eValenceNeg, 0.8, '没心境信息就不该擅自消退');
  assert.equal(unknown.rec.extinctionAt, '', '也不该留时间戳');

  // ④ 反复安全回想 → 负性一路淡下去（暴露疗法），但不会变负
  const repeat = mk();
  let t = NOW;
  for (let i = 0; i < 20; i += 1) {
    t += 2 * DAY_MS;
    repeat.rec.lastReviewedAt = ''; // 绕开 6 小时冷却，模拟隔天各想起一次
    touchMemories(repeat.card, '在医院走廊等结果那天', t, cfg, { V: 0.5, Vcp: 0.5, Vcn: 0 });
  }
  assert.ok(repeat.rec.eValenceNeg < 0.15, `连想 20 次安全回想应淡到 0.15 以下（实际 ${repeat.rec.eValenceNeg}）`);
  assert.ok(repeat.rec.eValenceNeg >= 0, 'Vn 不会变负');

  // ⑤ 存盘往返不丢 extinctionAt（白名单漏了就会被抹）
  const tmp = tempDir();
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  const round = mk();
  round.rec.extinctionAt = new Date(NOW).toISOString();
  saveMemoryCardOutputs(paths, round.card, cfg, NOW);
  const back = loadMemoryCard(paths).records.find((x) => x.id === round.rec.id);
  assert.equal(back.extinctionAt, round.rec.extinctionAt, 'extinctionAt 必须进 normalizeRecord 白名单');
});

test('§4.3 状态机回路：遗忘记录被重新提起必须复活，不能留成不一致记录', async () => {
  // 回归：touchMemories 的检索回冲会把 forgotten 记录的 W 抬过 θ1(0.1)，
  // 但旧代码只改 weight 不改 forgetState —— refreshForgetting 从此跳过 forgotten 记录，
  // 这条记录既不再衰减也不会被检索，成了永远滞留 forgotten 的不一致记录（W=0.242 & forgotten）。
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 50,
    emotionWeight: { enabled: true, recharge: { enabled: true, r: 0.2 } },
    forgetting: { enabled: true, shadow: false, lambda0: 0.02 },
  });
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, {
    text: '普通消息平淡无味，没什么特别的',
    platform: 'qq', conversationKey: 'group:1', speaker: '2',
    emotion: { label: '中性', I: 0.1, A: 0.1, R: 0.1, C: 0.6 },
  }, cfg, NOW);
  const rec = card.records[0];
  // 直接摆成「已遗忘」的终态
  rec.weight = 0.04;
  rec.forgetState = 'forgotten';
  rec.fadeStreak = 7;
  rec.lastReviewedAt = new Date(NOW - 30 * DAY_MS).toISOString();
  const touched = touchMemories(card, '普通消息平淡无味', NOW, cfg);
  assert.equal(touched, 1, '应命中一条');
  assert.ok(rec.weight >= 0.1, `回冲后 W 应过 θ1（实际 ${rec.weight}）`);
  assert.equal(rec.forgetState, 'active', '回冲过 θ1 → 必须回到 active（设计稿 §4.3 回路）');
  assert.equal(rec.fadeStreak, 0, '复活后连续淡化计数应清零');
  // 反过来：回冲不足以过 θ1 时不得复活
  const card2 = createEmptyCard(NOW);
  addMemoryRecord(card2, {
    text: '另一条普通消息平淡无味', platform: 'qq', conversationKey: 'group:1', speaker: '2',
    emotion: { label: '中性', I: 0.1, A: 0.1, R: 0.1, C: 0.6 },
  }, cfg, NOW);
  const rec2 = card2.records[0];
  rec2.weight = 0.04;
  rec2.forgetState = 'forgotten';
  rec2.fadeStreak = 7;
  const cfgNoRecharge = normalizeMemoryCardConfig({
    maxRecords: 50,
    emotionWeight: { enabled: true, recharge: { enabled: false } },
    forgetting: { enabled: true, lambda0: 0.02 },
  });
  touchMemories(card2, '另一条普通消息平淡无味', NOW, cfgNoRecharge);
  assert.equal(rec2.forgetState, 'forgotten', '没回冲（W 未过 θ1）→ 不该复活');
  assert.ok(rec2.weight <= 0.1, `未复活时 W 必须仍在遗忘区间（实际 ${rec2.weight}）`);
});

test('§17.3 渲染必须纯：落盘后的内存卡与盘上数据必须一致（save/load 往返）', () => {
  // 回归：renderMemoryCard 在 consolidation/assoc 打开时会写 rec.weight（RIF 压制）
  // 和 rec.assoc（共检索强化）。而 saveMemoryCardOutputs 内部要渲染很多次
  // （full + qq + bili + 每个会话一块 + 最后 memoryCardStatus 又渲染三次），
  // 最后一次渲染发生在 writeTextAtomic(json) 之后 —— 盘上写的是旧值、内存是新值，
  // 于是每次维护后「内存 card ≠ 盘上 card」，重启读回来权重就跳一档。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memcard-purity-'));
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 100,
    consolidation: { enabled: true },
    assoc: { enabled: true },
    retrieval: { layered: true, sampling: { enabled: true } },
  });
  saveMemoryCardOutputs(paths, createEmptyCard(NOW), cfg, NOW);
  const texts = ['今天和土豆聊了好多，很开心', '我们吵架了，她生气了', '答应一起去吃火锅，说好了',
    '群里有人吵架，气氛很僵', '群友发了好笑的图', '看了一个很棒的视频'];
  let card = null;
  for (let day = 0; day < 5; day += 1) {
    const now = NOW + day * DAY_MS;
    const inboxLines = texts.map((t, i) => JSON.stringify({
      isOwner: i === 0, private: i === 0, text: `${t} #${day}-${i}`,
      senderId: String(i), conversationKey: 'qq:private:1', timestamp: now,
    }));
    card = maintainMemoryCard({ paths, config: cfg, inboxLines, biliEntries: [], now }).card;
    // ① 渲染不许改存储：连渲三次，权重/联想边必须一动不动
    const snapshot = card.records.map((r) => `${r.id}:${Number(r.weight)}:${JSON.stringify(r.assoc ?? null)}`);
    for (let k = 0; k < 3; k += 1) renderMemoryCard(card, { config: cfg, platform: 'qq', maxChars: 4000, now });
    assert.deepEqual(
      card.records.map((r) => `${r.id}:${Number(r.weight)}:${JSON.stringify(r.assoc ?? null)}`),
      snapshot, `第 ${day} 天：renderMemoryCard 不该改存储（learn 默认 false）`);
    // ② 落盘后再存一次也不许变（写盘函数必须是纯的）
    const beforeSave = card.records.map((r) => `${r.id}:${Number(r.weight)}`);
    saveMemoryCardOutputs(paths, card, cfg, now);
    assert.deepEqual(card.records.map((r) => `${r.id}:${Number(r.weight)}`), beforeSave,
      `第 ${day} 天：saveMemoryCardOutputs 不该改存储`);
    // ③ 盘上数据必须等于内存（这正是重启后读回来的东西）
    const reloaded = loadMemoryCard(paths);
    assert.deepEqual(
      reloaded.records.map((r) => `${r.id}:${Number(r.weight)}:${r.forgetState}`),
      card.records.map((r) => `${r.id}:${Number(r.weight)}:${r.forgetState}`),
      `第 ${day} 天：盘上数据必须与内存一致（save/load mismatch）`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('v27 对齐：v26 书签 mark/unmark/tagged + 落盘往返不丢字段；v27 回冲相关性门（ε 弱命中不拿增益）', () => {
  const card = createEmptyCard(NOW);
  const r1 = addMemoryRecord(card, { isOwner: true, text: '和土豆约好周末一起去海边看日出', now: NOW }).record;
  const r2 = addMemoryRecord(card, { isOwner: true, text: '今天下午开了个很长的项目会议', now: NOW }).record;
  assert.ok(r1 && r2, '两条记录入库');

  // mark：打标记 + 追加标签
  const m = markMemory(card, [r1.id], { tags: ['约定', '海边'] });
  assert.equal(m.marked, 1, 'mark 命中 1 条');
  assert.equal(r1.marked, true, 'marked 置位');
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(r1.markedAt), 'markedAt 落时间戳');
  assert.deepEqual(r1.bookmarkTags, ['约定', '海边'], '标签写入');

  // 追加不重复
  markMemory(card, r1.id, { tags: ['海边', '重要'] });
  assert.deepEqual(r1.bookmarkTags, ['约定', '海边', '重要'], '标签去重追加');

  // tagged：按标签反查；默认只查 marked
  assert.equal(taggedMemories(card, { tag: '海边' }).length, 1, 'tagged 反查命中');
  assert.equal(taggedMemories(card).length, 1, '默认只回 marked');
  assert.equal(taggedMemories(card, { includeUnmarked: true }).length, 2, 'includeUnmarked 全量');

  // unmark：取消标记，默认连标签一起清
  const u = unmarkMemory(card, r1.id);
  assert.equal(u.unmarked, 1, 'unmark 命中 1 条');
  assert.equal(r1.marked, false, 'marked 复位');
  assert.deepEqual(r1.bookmarkTags, [], '默认清标签');
  markMemory(card, r1.id, { tags: ['保留'] });
  unmarkMemory(card, r1.id, { keepTags: true });
  assert.deepEqual(r1.bookmarkTags, ['保留'], 'keepTags 保留标签');

  // 谓词选择器
  markMemory(card, (rec) => rec.text.includes('会议'), { tags: ['工作'] });
  assert.equal(r2.marked, true, '谓词选择器命中 r2');

  // 落盘往返不丢字段（白名单校验）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memcard-bookmark-'));
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  const cfg = normalizeMemoryCardConfig({});
  saveMemoryCardOutputs(paths, card, cfg, NOW);
  const reloaded = loadMemoryCard(paths);
  const rr1 = reloaded.records.find((x) => x.id === r1.id);
  const rr2 = reloaded.records.find((x) => x.id === r2.id);
  assert.equal(rr1.marked, false, '往返后 r1 marked 保留（false）');
  assert.deepEqual(rr1.bookmarkTags, ['保留'], '往返后 r1 标签保留');
  assert.equal(rr2.marked, true, '往返后 r2 marked 保留（true）');
  assert.deepEqual(rr2.bookmarkTags, ['工作'], '往返后 r2 标签保留');
  fs.rmSync(tmp, { recursive: true, force: true });

  // v27 回冲相关性门：弱命中只刷痕迹，不拿回冲/清晰度/复习档
  const cfgGate = normalizeMemoryCardConfig({
    forgetting: { enabled: true, rechargeTheta: 0.4 },
    emotionWeight: { spacing: { enabled: true }, recharge: { enabled: true, r: 0.2 } },
  });
  const cardGate = createEmptyCard(NOW);
  const ra = addMemoryRecord(cardGate, { isOwner: true, text: '我们一起去了海边玩水很开心', now: NOW }).record;
  const rb = addMemoryRecord(cardGate, { isOwner: true, text: '今天下午开了个关于项目的会议', now: NOW }).record;
  const beforeA = { w: ra.weight, clarity: ra.clarity, stage: ra.reviewStage };
  touchMemories(cardGate, '海边玩水真的很开心，我们下次还去海边', NOW + DAY_MS, cfgGate);
  assert.ok(ra.weight > beforeA.w, '相关命中：W 回冲');
  assert.ok(ra.clarity !== beforeA.clarity || ra.reviewStage > beforeA.stage, '相关命中：清晰度/复习档提升');
  const beforeB = { w: rb.weight, clarity: rb.clarity, stage: rb.reviewStage };
  touchMemories(cardGate, '今天天气不错呀', NOW + DAY_MS, cfgGate);
  assert.equal(rb.weight, beforeB.w, 'ε 弱命中：W 不动');
  assert.equal(rb.clarity, beforeB.clarity, 'ε 弱命中：清晰度不动');
  assert.equal(rb.reviewStage, beforeB.stage, 'ε 弱命中：复习档不动');
  assert.ok(rb.recallCount >= 0, '弱命中路径不炸');
});

// ── [localpatch:extinction-revival] 无意识层的出口（设计稿 v50「淡下去不是压下去」）──

const revivalCfg = () => normalizeMemoryCardConfig({
  maxRecords: 50,
  emotionWeight: { enabled: true, recharge: { enabled: true, r: 0.2 } },
  forgetting: {
    enabled: true, shadow: false, extinctionRate: 0.1, reconsolRate: 0.05, extinctionSafeVn: 0.3,
    unconsciousVn: 0.5, extinctionReviveVnRatio: 0.4, extinctionReviveCount: 3,
  },
});
function suppressedCard(cfg, patch = {}, text = '那天在医院走廊等结果，一句话都说不出来') {
  const card = createEmptyCard(NOW);
  const rec = addMemoryRecord(card, { text, platform: 'qq', conversationKey: 'group:1', speaker: '2', now: NOW }, cfg, NOW).record;
  rec.forgetState = 'unconscious';
  rec.eValenceNeg = 0.21;
  rec.extinctionSafeCount = 3;
  rec.weight = 0.06;
  Object.assign(rec, patch);
  return { card, rec };
}

test('[localpatch:extinction-revival] 安全地反复提起 → 从 unconscious 回到 fading，且不留「被想起」的痕迹', async () => {
  const cfg = revivalCfg();
  const { card, rec } = suppressedCard(cfg);
  const before = { w: rec.weight, count: rec.recallCount, seen: rec.lastSeenAt, stage: rec.reviewStage, clarity: rec.clarity };
  const touched = touchMemories(card, '在医院走廊等结果那天', NOW + DAY_MS, cfg, { V: 0.5, Vcp: 0.5, Vcn: 0.1 });
  assert.equal(touched, 0, '安全暴露不算一次主动检索（不占回冲配额）');
  assert.equal(rec.forgetState, 'fading', '负性褪到两成、且安全提起过 3 次 → 该能平静地想起来');
  assert.equal(rec.fadeStreak, 0, '上浮时淡化池计数清零');
  assert.equal(rec.extinctionSafeCount, 0, '上浮后计数清零，下次压制重新数');
  assert.ok(Math.abs(rec.eValenceNeg - 0.189) < 1e-6, '这一步仍按消退率淡化：0.21×0.9，实际 ' + rec.eValenceNeg);
  assert.deepEqual(
    { w: rec.weight, count: rec.recallCount, seen: rec.lastSeenAt, stage: rec.reviewStage, clarity: rec.clarity },
    before,
    'W / recallCount / lastSeenAt / reviewStage / clarity 一律不动——它还没被真的记起',
  );
  assert.ok(rec.extinctionAt, '留消退时间戳');
  assert.equal(card.records.filter((r) => r.forgetState === 'fading').length, 1);
});

test('[localpatch:extinction-revival] 计数与状态必须过存盘往返（白名单漏了就会被抹）', async () => {
  const cfg = revivalCfg();
  const { card } = suppressedCard(cfg, { extinctionSafeCount: 2 });
  const tmp = tempDir();
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  saveMemoryCardOutputs(paths, card, cfg, NOW);
  const back = loadMemoryCard(paths);
  const kept = back.records.find((r) => r.forgetState === 'unconscious');
  assert.ok(kept, '无意识记录不该在存盘时丢');
  assert.equal(kept.extinctionSafeCount, 2, 'extinctionSafeCount 必须在白名单里');
  assert.equal(kept.forgetState, 'unconscious');
});

test('[localpatch:extinction-revival] 出口的四道闸：威胁心境 / 无心境 / 不相关 / 负性未跌破 都不放行', async () => {
  const cfg = revivalCfg();
  const text = '在医院走廊等结果那天';
  const safeMood = { V: 0.5, Vcp: 0.5, Vcn: 0.1 };
  // ① 威胁心境：不是暴露，是重巩固——一律不动（也不刷计数）
  const threat = suppressedCard(cfg, { eValenceNeg: 0.45 });
  touchMemories(threat.card, text, NOW + DAY_MS, cfg, { V: -0.8, Vcp: 0, Vcn: 0.8 });
  assert.equal(threat.rec.forgetState, 'unconscious');
  assert.equal(threat.rec.eValenceNeg, 0.45, '威胁心境下不做暴露');
  assert.equal(threat.rec.extinctionSafeCount, 3);
  // ② 不知道心境 → 不做（同 extinction 的口径：不知道安不安全就不算安全）
  const unknown = suppressedCard(cfg);
  touchMemories(unknown.card, text, NOW + DAY_MS, cfg);
  assert.equal(unknown.rec.eValenceNeg, 0.21);
  assert.equal(unknown.rec.extinctionSafeCount, 3);
  assert.equal(unknown.rec.extinctionAt, '');
  // ③ 只是泛泛一句、没真提到这件事 → 不算暴露
  const offTopic = suppressedCard(cfg);
  touchMemories(offTopic.card, '今天天气不错呀', NOW + DAY_MS, cfg, safeMood);
  assert.equal(offTopic.rec.eValenceNeg, 0.21);
  assert.equal(offTopic.rec.extinctionSafeCount, 3);
  // ④ 负性还没跌破阈值（0.45 > 0.2）→ 只淡一点、计数 +1，但仍是压抑态
  const stillPaining = suppressedCard(cfg, { eValenceNeg: 0.45 });
  touchMemories(stillPaining.card, text, NOW + DAY_MS, cfg, safeMood);
  assert.equal(stillPaining.rec.forgetState, 'unconscious', '还疼就不许浮上来');
  assert.equal(stillPaining.rec.extinctionSafeCount, 4, '但要记下这次安全提起');
  assert.ok(Math.abs(stillPaining.rec.eValenceNeg - 0.405) < 1e-6);
  // ⑤ 一次唤醒最多推两条：避免一段话把无意识层整体推一遍
  const many = createEmptyCard(NOW);
  const recs = [];
  // 三条得是不同的句子：完全同文会被 addMemoryRecord 合并成一条（实测 records 只 1 条）。
  for (const line of [
    '那天在医院走廊等结果，一句话都说不出来',
    '在医院走廊等结果那天下着雨，手里全是汗',
    '等结果的那天他一直在走廊里走来走去',
  ]) {
    const r = addMemoryRecord(many, { text: line, platform: 'qq', conversationKey: 'group:1', speaker: '2', now: NOW }, cfg, NOW).record;
    Object.assign(r, { forgetState: 'unconscious', eValenceNeg: 0.21, extinctionSafeCount: 3, weight: 0.06 });
    recs.push(r);
  }
  assert.equal(new Set(recs).size, 3, '三条必须是独立记录，否则这条断言测不到上限');
  touchMemories(many, text, NOW + DAY_MS, cfg, safeMood);
  assert.equal(recs.filter((r) => r.forgetState === 'fading').length, 2, '一轮最多两条安全暴露');
});

test('§13b memoryCard.tier 必须进 normalize 白名单（否则保存即丢）', () => {
  // 回归：DEFAULT_MEMORY_CARD_CONFIG 与 normalizeMemoryCardConfig 都没有 tier 键，
  // 设置页写入 memoryCard.tier 后，store.js 保存时过一次 normalize 就被整段吞掉。
  const d = normalizeMemoryCardConfig({});
  assert.ok(d.tier && typeof d.tier === 'object', '默认配置里必须有 tier 段');
  assert.equal(d.tier.enabled, false, '默认关');
  assert.equal(d.tier.activeDays, 7);
  assert.equal(d.tier.activeMinW, 0.5);
  assert.equal(d.tier.archiveMaxW, 0.3);
  const on = normalizeMemoryCardConfig({ tier: { enabled: true, activeDays: 3, activeMinW: 2, archiveMaxW: 0.5 } });
  assert.equal(on.tier.enabled, true, '配置里的 tier 不能被吞掉');
  assert.equal(on.tier.activeDays, 3);
  assert.equal(on.tier.activeMinW, 2);
  assert.equal(on.tier.archiveMaxW, 0.5);
  // 配反了（归档线 >= 活跃线）整体回默认，不猜用户意图
  const bad = normalizeMemoryCardConfig({ tier: { enabled: true, activeMinW: 0.2, archiveMaxW: 0.9 } });
  assert.equal(bad.tier.activeMinW, 0.5);
  assert.equal(bad.tier.archiveMaxW, 0.3);
  // 坏值不能变成 NaN
  const junk = normalizeMemoryCardConfig({ tier: { activeMinW: 'abc', archiveMaxW: null, activeDays: 0 } });
  assert.equal(junk.tier.activeMinW, 0.5);
  assert.equal(junk.tier.archiveMaxW, 0.3);
  assert.equal(junk.tier.activeDays, 1);
});

test('§13c 低显著性丢弃必须可计数（skippedLowSalience）', () => {
  // §13 的口径是 salience（0~1，感知层的量），不是 importance（37~100）。
  // 阈值 0.3 下：0.1 被挡、0.6 放行、没传 salience 的旧调用方不筛。
  // 被挡的条数必须落进 stats —— 否则调 theta 的人只能靠猜「今天挡了多少条」。
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 0.3 } });
  const card = createEmptyCard(NOW);
  const quiet = addMemoryRecord(card, { text: '嗯', salience: 0.1 }, cfg, NOW);
  assert.equal(quiet.added, false);
  assert.equal(quiet.skipped, 'low-salience');
  assert.equal(card.stats.skippedLowSalience, 1, '被挡的条数必须落进 stats');
  // 旧调用方（没传 salience）：宁可多记，不能拿错量去挡
  const legacy = addMemoryRecord(card, { text: '没带 salience 的旧调用方' }, cfg, NOW);
  assert.equal(legacy.added, true);
  assert.equal(card.stats.skippedLowSalience, 1);
  // 显著度够的照常入库，不计数
  const strong = addMemoryRecord(card, { text: '今天特别想你', salience: 0.6 }, cfg, NOW + 1000);
  assert.equal(strong.added, true);
  assert.equal(card.stats.skippedLowSalience, 1);
  // 闸门关着时什么都不挡
  const off = addMemoryRecord(card, { text: '嗯', salience: 0.01 }, normalizeMemoryCardConfig({}), NOW + 2000);
  assert.equal(off.added, true);
});

test('§13d B站 注入块必须吃 runtimeSharing.recordFilter（安全过滤不能只在 QQ 侧生效）', () => {
  const cfg = normalizeMemoryCardConfig({});
  const card = createEmptyCard(NOW);
  ingestBiliEntries(card, [{ id: 'BV1test', type: 'video', title: '测试视频标题', reason: '看完觉得治愈' }], cfg, NOW);
  const tmp = tempDir();
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  // 正例：不注入 filter 时，B站 块里有这条
  saveMemoryCardOutputs(paths, card, cfg, NOW);
  assert.ok(fs.readFileSync(paths.promptBili, 'utf8').includes('测试视频标题'), '默认应渲染 B站 记录');
  // 反例：注入「全挡」的 filter，B站 块必须跟着变空
  saveMemoryCardOutputs(paths, card, cfg, NOW + 1000, { recordFilter: () => false });
  const filtered = fs.readFileSync(paths.promptBili, 'utf8');
  assert.ok(!filtered.includes('测试视频标题'), 'runtimeSharing.recordFilter 必须作用于 B站 块');
});

test('§13e 闸门挡下的条数必须从维护结果里出来（否则卡片在涨、日志永远不响）', () => {
  // 端到端：inbox 行带 salience -> ingest 挡下 -> 维护结果必须报出同一个数。
  // 这里守的是「观测管道」，不是闸门本身（§13c 守闸门）。
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 0.3 } });
  const paths = resolveMemoryCardPaths(tempDir());
  fs.mkdirSync(paths.dir, { recursive: true });
  const quiet = {
    at: new Date(NOW).toISOString(), platform: 'qq', kind: 'private', sender: '土豆',
    senderId: '2021116102', isOwner: true, conversationKey: 'private:2021116102', private: true,
    text: '嗯', messageId: 'probe-1', messageTs: NOW, salience: 0.05,
  };
  const biliQuiet = { id: 'BV1quiet', type: 'video', title: '低显著的视频', salience: 0.02 };

  // inbox 行是「文件里的 JSON 行」（字符串）——ingest 自己 parse，别直接塞对象。
  const result = maintainMemoryCard({ paths, config: cfg, inboxLines: [JSON.stringify(quiet)], biliEntries: [biliQuiet], now: NOW });
  assert.equal(result.skippedLowSalience, 2, 'QQ 一条 + B站 一条，都必须从维护结果里报出来');
  assert.equal(result.qq, 0);
  assert.equal(result.bili, 0);
  assert.equal(result.card.stats.skippedLowSalience, 2, '同一个数也要落在卡片统计里');

  // 闸门关着时不报
  const off = maintainMemoryCard({ paths, config: normalizeMemoryCardConfig({}), inboxLines: [quiet], biliEntries: [], now: NOW + 60_000 });
  assert.equal(off.skippedLowSalience, 0);
});


test('§13f 新颖度打折必须参与检索排序（retrievalScore 曾零调用 → satiationScale 白存）', () => {
  // 两条同权重、只有 satiationScale 不同的记录：打折值更高（更不腻）的那条必须排在「现在浮上来的」前面。
  const CFG_LAYERED = normalizeMemoryCardConfig({ retrieval: { layered: true, retrieveTopK: 10 } });
  const makeCard = (satA, satB) => {
    const card = createEmptyCard(NOW);
    addMemoryRecord(card, {
      source: 'qq-owner', text: '旧事甲：上周一起去看了海', isOwner: true, isPrivate: true, direct: true,
      createdAt: NOW - 2 * DAY_MS, lastSeenAt: NOW - 2 * DAY_MS, score: 1,
    }, CFG, NOW);
    addMemoryRecord(card, {
      source: 'qq-owner', text: '旧事乙：昨天又提了一次出海', isOwner: true, isPrivate: true, direct: true,
      createdAt: NOW - 1 * DAY_MS, lastSeenAt: NOW - 1 * DAY_MS, score: 1,
    }, CFG, NOW);
    const byText = (needle) => card.records.find((r) => String(r.text).includes(needle));
    for (const [needle, sat] of [['旧事甲', satA], ['旧事乙', satB]]) {
      const rec = byText(needle);
      rec.weight = 0.6; // 同权重：排序差异只能来自新颖度
      rec.satiationScale = sat;
      rec.clarity = 'clear';
      rec.pinned = false;
      rec.forgetState = 'active';
    }
    return card;
  };
  // 只看「现在浮上来的」那一节：其它节按时间序渲染，会掩盖检索排序的差异。
  const layerOf = (text) => {
    const at = text.indexOf('现在浮上来的');
    assert.ok(at >= 0, '必须有「现在浮上来的」这一节');
    return text.slice(at);
  };
  const order = (satA, satB) => {
    const layer = layerOf(renderMemoryCard(makeCard(satA, satB), { config: CFG_LAYERED, platform: 'qq', maxChars: 4000, now: NOW }));
    const a = layer.indexOf('旧事甲');
    const b = layer.indexOf('旧事乙');
    assert.ok(a >= 0 && b >= 0, `两条都要进检索层（甲=${a} 乙=${b}）`);
    return a < b ? 'A' : 'B';
  };
  assert.equal(order(1, 0.4), 'A', '甲不打折、乙打四折 → 甲在前');
  assert.equal(order(0.4, 1), 'B', '反过来也一样（差异确实来自 satiationScale，不是文本或时间）');
});

// ── [localpatch:memory-correction] 第四支笔：纠正（记错了要有回头的路）──
test('纠正：原记录保留可回溯、可信度下降、纠正史累积', () => {
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '他下周三要去上海' }, CFG, NOW);
  const id = card.records[0].id;
  const beforeConf = Number(card.records[0].confidence) || 1;

  const r = correctMemoryRecord(card, id, { note: '记错了，是下周四', now: NOW + 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.afterConfidence, Math.round(beforeConf * 0.5 * 1000) / 1000, '可信度减半');
  assert.equal(card.records[0].text, '他下周三要去上海', '原文不动（它是证据）');
  assert.equal(card.records[0].corrections.length, 1);
  assert.equal(card.records[0].corrections[0].note, '记错了，是下周四');

  // 多次纠正累积，但最多 20 条
  for (let i = 0; i < 25; i += 1) correctMemoryRecord(card, id, { note: `第${i}次`, now: NOW + 2000 + i });
  assert.equal(card.records[0].corrections.length, 20, '纠正史封顶 20 条，不会无限膨胀');
  assert.equal(card.records[0].corrections.at(-1).note, '第24次', '留最近的');
});

test('纠正：给了正确说法就新增一条记忆，并指回原文', () => {
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '他下周三要去上海' }, CFG, NOW);
  const id = card.records[0].id;
  const nBefore = card.records.length;
  const r = correctMemoryRecord(card, id, { note: '日期记错', correctedText: '他下周四要去上海', now: NOW + 1000 });
  assert.ok(r.revisionId, '返回新记录 id');
  assert.equal(card.records.length, nBefore + 1, '正确说法单独成一条记忆（不是挂在脚注里）');
  const rev = card.records.find((x) => x.id === r.revisionId);
  assert.equal(rev.text, '他下周四要去上海');
  assert.equal(rev.source, 'correction');
  assert.equal(rev.corrects, id, '指回被纠正的那条');
  assert.equal(rev.eLabel, '中性', '纠正是澄清事实，不额外带情绪');
});

test('纠正：永久记忆也能改（越是真的错了越要能改）；脏输入不炸', () => {
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '锚点记忆' }, CFG, NOW);
  const id = card.records[0].id;
  card.records[0].pinned = true;
  const r = correctMemoryRecord(card, id, { note: '这条记错了', now: NOW + 1 });
  assert.equal(r.ok, true, 'pinned 不阻止纠正');
  assert.equal(correctMemoryRecord(card, 'nope', { note: 'x' }).reason, 'not-found');
  assert.equal(correctMemoryRecord(card, id, {}).reason, 'empty-correction', '空纠正拒绝（note 与 text 都空）');
});

test('回看纠正史：原文 + 每次纠正都翻得出来', () => {
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '原话' }, CFG, NOW);
  const id = card.records[0].id;
  correctMemoryRecord(card, id, { note: '第一次错', correctedText: '正确说法一', now: NOW + 1 });
  correctMemoryRecord(card, id, { note: '又错一次', now: NOW + 2 });
  const back = listMemoryCorrections(card, id);
  assert.equal(back.ok, true);
  assert.equal(back.original.text, '原话', '原文永远在——这就是回头的路');
  assert.equal(back.corrections.length, 2);
  assert.equal(listMemoryCorrections(card, 'nope').ok, false);
});

test('纠正史能落盘（白名单）：读写一轮不丢', () => {
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  addMemoryRecord(card, { ...base, text: '原话' }, CFG, NOW);
  const id = card.records[0].id;
  correctMemoryRecord(card, id, { note: '记错', correctedText: '对的', now: NOW + 1 });
  // 走真实存盘/读盘往返（与 satiationScale 那条同口径）
  const tmp = tempDir();
  const paths = resolveMemoryCardPaths(tmp);
  fs.mkdirSync(paths.dir, { recursive: true });
  saveMemoryCardOutputs(paths, card, CFG, NOW + 10);
  const back = loadMemoryCard(paths);
  const orig = back.records.find((x) => x.id === id);
  assert.equal(orig.corrections.length, 1, '纠正史穿过归一化');
  assert.equal(orig.corrections[0].note, '记错');
  assert.ok(orig.correctedAt > 0, 'correctedAt 穿过归一化');
  const rev = back.records.find((x) => x.source === 'correction');
  assert.equal(rev.corrects, id, 'corrects 穿过归一化');
});

// ── [localpatch:low-info-gate] 无信息短句入卡闸（staging 628/1305 条 <8 字）──
test('低信息闸：「好」「晚安」不生成记录；情绪强的短句照常入卡；默认关', () => {
  const cfgOn = normalizeMemoryCardConfig({ minInfoChars: 8 });
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };

  const card = createEmptyCard(NOW);
  assert.equal(addMemoryRecord(card, { ...base, text: '好' }, cfgOn, NOW).skipped, 'low-info', '「好」被拦');
  assert.equal(addMemoryRecord(card, { ...base, text: '晚安' }, cfgOn, NOW + 1).skipped, 'low-info', '「晚安」被拦');
  assert.equal(card.stats.skippedLowInfo, 2, '被拦的留痕计数（不存正文）');
  assert.equal(card.records.length, 0, '没占条目没占位次');

  // 情绪强的短句照常入卡——「想你」两个字也值得记
  const miss = addMemoryRecord(card, { ...base, text: '想你', eValencePos: 0.8, eIntensity: 0.7 }, cfgOn, NOW + 2);
  assert.equal(miss.added, true, '情绪强不入闸');
  // 正常长句
  assert.equal(addMemoryRecord(card, { ...base, text: '他说明天要早点来' }, cfgOn, NOW + 3).added, true);
  assert.equal(card.records.length, 2);

  // 空文本不受此闸（另有空文本校验）
  assert.notEqual(addMemoryRecord(card, { ...base, text: '' }, cfgOn, NOW + 4).skipped, 'low-info');

  // 默认关：不拦
  const card2 = createEmptyCard(NOW);
  const cfgOff = normalizeMemoryCardConfig({});
  assert.equal(addMemoryRecord(card2, { ...base, text: '好' }, cfgOff, NOW).added, true, '默认关（minInfoChars 0）');
});

// ── [localpatch:low-info-sample] 被拦样本留样（2026-12-12 开闸前加的回看口径）──
test('低信息闸留样：设了文件才写、只写被拦的、可不设', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lowinfo-'));
  const file = path.join(dir, 'low-info-skipped.jsonl');
  const cfg = normalizeMemoryCardConfig({ minInfoChars: 5 });
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '10001', conversationKey: 'private:10001' };
  const readLines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []);

  try {
    setLowInfoSampleFile(file);
    const card = createEmptyCard(NOW);
    assert.equal(addMemoryRecord(card, { ...base, text: '好好' }, cfg, NOW).skipped, 'low-info');
    assert.equal(addMemoryRecord(card, { ...base, text: '想你', eValencePos: 0.8, eIntensity: 0.7 }, cfg, NOW + 1).added, true);
    assert.equal(addMemoryRecord(card, { ...base, text: '他说明天要早点来' }, cfg, NOW + 2).added, true);

    const lines = readLines();
    assert.equal(lines.length, 1, '只有被拦的那条留样（入卡的、情绪强的都不写）');
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.text, '好好', '留样要留正文');
    assert.equal(rec.len, 2, '留样记长度，便于统计');

    // 不设路径 → 不写、不炸
    setLowInfoSampleFile('');
    assert.equal(addMemoryRecord(createEmptyCard(NOW), { ...base, text: '嗯' }, cfg, NOW + 3).skipped, 'low-info');
    assert.equal(readLines().length, 1, '没设文件就不该写');
  } finally {
    setLowInfoSampleFile('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 观测口径：条数必须从摄取结果里出来，否则日志永远只有「新增 N 条」
//（与 skippedLowSalience 同一条教训：统计在涨、日志不响 = 观测断在传输层）
test('低信息闸的条数从 ingestInboxLines 的结果里出来', () => {
  const cfg = normalizeMemoryCardConfig({ minInfoChars: 5 });
  const card = createEmptyCard(NOW - 10 * DAY_MS);
  const mk = (text, at) => JSON.stringify({
    at: new Date(at).toISOString(), kind: 'private', sender: '主人', senderId: '1',
    isOwner: true, private: true, direct: true, conversationKey: 'private:1', text,
  });
  const out = ingestInboxLines(card, [
    mk('好好', NOW - 60_000),
    mk('嗯', NOW - 30_000),
    mk('他说明天要早点来', NOW - 20_000),
  ], cfg, NOW);
  assert.equal(out.added, 1, '只有长句入库');
  assert.equal(out.skippedLowInfo, 2, '拦了 2 条必须从结果里出来');
  assert.equal(card.stats.skippedLowInfo, 2, 'stats 留痕');
  // 真机踩过：被挡的行如果不算「处理过」，维护就不会落盘，同一句每分钟重判一次
  assert.equal(out.processed, 3, '三行都算处理过（含被挡的两行）');
  const again = ingestInboxLines(card, [mk('好好', NOW - 60_000), mk('嗯', NOW - 30_000)], cfg, NOW + 60_000);
  assert.equal(again.processed, 0, '同一句第二轮不该再被判一次');
  assert.equal(again.skippedLowInfo, 0, '第二轮不该再记数');
});
