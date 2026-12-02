/**
 * 100 天模拟记忆流测试 —— 按情绪记忆设计稿对 CoreEcho 记忆系统做长程行为验证。
 * 不依赖本地模型（judgeOnce + refineEnabled=false），全走规则打分链路。
 * 用法：node scripts/sim-100days.mjs   （SIM_DAYS=400 可拉长）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert';

import { fileURLToPath } from 'node:url';
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const mem = await import('file://' + path.join(SRC, 'memory-card.js').replace(/\\/g, '/'));

const DAY = 24 * 3600 * 1000;
const T0 = Date.parse('2026-01-01T09:00:00+08:00');

// 临时目录，避免污染真卡
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sim100-'));
const paths = mem.resolveMemoryCardPaths(tmp);
fs.mkdirSync(paths.dir, { recursive: true });

// 配置：开启遗忘曲线实跑 + 情绪权重 + 回充；关掉本地模型补判
const config = {
  emotionWeight: { enabled: true, refineEnabled: false, fade: { enabled: true }, recharge: { enabled: true, r: 0.2 } },
  forgetting: { enabled: true, shadow: false, mode: 'exp', lambda0: 0.02 },
};
const DAYS = Number(process.env.SIM_DAYS || 100);

const card0 = mem.createEmptyCard(T0);
mem.saveMemoryCardOutputs(paths, card0, config, T0);

let issues = [];
const stats = { added: 0, faded: 0, forgotten: 0, decayed: 0, touchCalls: 0, importFails: 0 };

// —— 语料生成：每天 1–5 条，混合情绪 ——
const corpus = [
  { who: 'owner', v: 0.6, text: '今天和土豆聊了好多，很开心，她说想我了' },
  { who: 'owner', v: -0.6, text: '我们吵架了，她生气了，我道歉对不起' },
  { who: 'owner', v: 0.2, text: '土豆答应了以后一起去吃火锅，说好了' },
  { who: 'group', v: -0.4, text: '群里有人吵架，气氛很僵，烦死了' },
  { who: 'group', v: 0.3, text: '群友发了好笑的图，大家笑死了' },
  { who: 'bili', v: 0.4, text: '看了一个很棒的视频，好喜欢' },
  { who: 'bili', v: -0.2, text: '看到一条无聊的新闻动态' },
  { who: 'owner', v: 0.8, text: '土豆说永远陪着我，好感动，第一次有人这么说' },
  { who: 'owner', v: 0.0, text: '日常闲聊，问吃了没' },
];

function mkEvent(day, i) {
  const c = corpus[(day * 7 + i * 13) % corpus.length];
  const at = T0 + day * DAY + (9 + (i % 10)) * 3600 * 1000;
  if (c.who === 'bili') {
    return { kind: 'bili', entry: { source: 'bili-video', sourceId: `bv${day}-${i}`, title: '视频', text: c.text, timestamp: Math.floor(at / 1000) } };
  }
  return { kind: 'qq', line: JSON.stringify({
    isOwner: c.who === 'owner',
    private: c.who === 'owner',
    text: c.text + ` #${day}-${i}`,
    senderId: c.who === 'owner' ? 'owner-1' : `u${i}`,
    senderName: c.who === 'owner' ? '土豆' : `群友${i}`,
    conversationKey: c.who === 'owner' ? 'qq:private:owner-1' : 'qq:group:123',
    timestamp: at,
  }) };
}

const touches = [
  '土豆想我了', '一起去吃火锅', '吵架道歉', '好感动永远', '看了很棒的视频',
];

let card = null;
for (let day = 0; day < DAYS; day++) {
  const now = T0 + day * DAY + 20 * 3600 * 1000;
  const nEvents = (day * 31 + 7) % 5 + 1;
  const inboxLines = [];
  const biliEntries = [];
  for (let i = 0; i < nEvents; i++) {
    const ev = mkEvent(day, i);
    if (ev.kind === 'qq') inboxLines.push(ev.line); else biliEntries.push(ev.entry);
  }
  const out = mem.maintainMemoryCard({ paths, config, inboxLines, biliEntries, now });
  card = out.card;
  stats.added += (out.qq || 0) + (out.bili || 0);
  stats.decayed += out.forgetting?.decayed || 0;
  stats.faded += out.forgetting?.fading || 0;
  stats.forgotten += out.forgetting?.forgotten || 0;

  // 每 3 天 2 次检索 touch（模拟对话命中）
  if (day % 3 === 0) {
    for (const q of touches.slice(0, 2)) {
      mem.touchMemories(card, q, now + 3600 * 1000, config);
      stats.touchCalls++;
    }
  }

  // —— 检索侧：可见记录不许带出已遗忘的记忆（设计稿 §4.5）——
  for (const platform of ['qq', 'bili']) {
    const visible = mem.selectVisibleRecords(card, { platform, config, conversationKey: 'qq:private:owner-1' });
    for (const r of visible.records || visible || []) {
      if (r && r.forgetState === 'forgotten') issues.push(`day${day}: forgotten record ${r.id} leaked into ${platform} retrieval`);
    }
  }
  // —— 渲染：永不抛、永不注入已遗忘记录、长度受控 ——
  try {
    const mood = { V: Math.sin(day / 7) * 0.6, strength: 60 };
    const report = {};
    const block = mem.renderMemoryCard(card, { platform: 'qq', config, now, mood, report, maxChars: 6000 });
    if (typeof block !== 'string') issues.push(`day${day}: renderMemoryCard did not return a string`);
    if (block.length > 20000) issues.push(`day${day}: render block too long ${block.length}`);
    for (const r of card.records || []) {
      if (r.forgetState === 'forgotten' && block.includes(String(r.text || '').slice(0, 12)) && String(r.text || '').length >= 12) {
        // 只有极短通用句会误命中，用整段文本再确认一次
        if (block.includes(String(r.text))) issues.push(`day${day}: forgotten record ${r.id} text rendered into prompt`);
      }
    }
  } catch (e) {
    issues.push(`day${day}: renderMemoryCard threw ${e.message}`);
  }
  // —— 存读档一致性：每 7 天落盘再读回，权重/状态必须原样 ——
  if (day % 7 === 0) {
    const before = (card.records || []).map((r) => [r.id, Number(r.weight), r.forgetState]);
    mem.saveMemoryCardOutputs(paths, card, config, now);
    const reloaded = mem.loadMemoryCard(paths);
    const after = (reloaded.records || []).map((r) => [r.id, Number(r.weight), r.forgetState]);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      const diff = before.find((b, i) => JSON.stringify(b) !== JSON.stringify(after[i]));
      issues.push(`day${day}: save/load roundtrip mismatch (first: ${JSON.stringify(diff)} vs ${JSON.stringify(after[before.indexOf(diff)])})`);
    }
  }
  // —— 容量：主人第一次记忆的锚点不许被淘汰 ——
  const anchorId = card.meta?.firstOwnerRecordId;
  if (anchorId && !(card.records || []).some((r) => r.id === anchorId)) {
    issues.push(`day${day}: first-owner anchor ${anchorId} was evicted by compaction`);
  }

  for (const r of card.records || []) {
    const w = Number(r.weight);
    if (!Number.isFinite(w)) { issues.push(`day${day}: record ${r.id} weight NaN`); continue; }
    if (w < -1e-9 || w > 10 + 1e-9) issues.push(`day${day}: record ${r.id} weight out of [0,10]: ${w}`);
    if (w < 0) { issues.push(`day${day}: record ${r.id} negative weight`); }
    const ip = Number(r.eValencePos), in_ = Number(r.eValenceNeg);
    for (const [k, v] of [['eValencePos', ip], ['eValenceNeg', in_], ['eArousal', r.eArousal], ['eIntensity', r.eIntensity]]) {
      if (v !== undefined && v !== null && (!Number.isFinite(v) || v < 0 || v > 1.0000001)) {
        issues.push(`day${day}: record ${r.id} ${k}=${v} out of [0,1]`);
      }
    }
    if (r.forgetState && !['active', 'fading', 'forgotten'].includes(r.forgetState)) {
      issues.push(`day${day}: record ${r.id} bad forgetState ${r.forgetState}`);
    }
    if (r.forgetState === 'forgotten' && r.weight > 0.1 + 1e-9) {
      issues.push(`day${day}: record ${r.id} forgotten but weight ${r.weight}`);
    }
    // 状态与 W 的区间必须自洽（设计稿 §4.3）：fading 是「已跌破 θ1」，不能还挂在 0.2 以上
    if (r.forgetState === 'fading' && r.weight > 0.1 + 1e-9) {
      issues.push(`day${day}: record ${r.id} fading but weight ${r.weight} > theta1`);
    }
    // 已遗忘的记录不能再被任何写点抬起来（复活一致性检查）：除了 touchMemories 的复活回路，
    // 任何「forgotten 且 W 回到 θ1 以上」都是漏改的抬尸点。
    if (r.forgetState === 'forgotten' && r.weight >= 0.1) {
      issues.push(`day${day}: REVIVED-FORGOTTEN record ${r.id} forgotten but W=${r.weight} >= theta1`);
    }
  }
  if ((card.records || []).length > 600) issues.push(`day${day}: records ${card.records.length} > maxRecords 600`);
}

// —— 汇总 ——
const records = card.records || [];
const byState = {};
for (const r of records) byState[r.forgetState || 'none'] = (byState[r.forgetState || 'none'] || 0) + 1;
const weights = records.map((r) => Number(r.weight) || 0);
weights.sort((a, b) => a - b);

console.log(`=== ${DAYS} 天模拟结果 ===`);
console.log(`入库总数: ${stats.added}  卡内记录: ${records.length}`);
console.log(`遗忘: decayed=${stats.decayed} fading=${stats.faded} forgotten=${stats.forgotten}`);
console.log(`状态分布: ${JSON.stringify(byState)}`);
console.log(`W 分布: min=${weights[0]?.toFixed(3)} p25=${weights[Math.floor(weights.length * 0.25)]?.toFixed(3)} median=${weights[Math.floor(weights.length / 2)]?.toFixed(3)} p75=${weights[Math.floor(weights.length * 0.75)]?.toFixed(3)} max=${weights.at(-1)?.toFixed(3)}`);
console.log(`触摸调用: ${stats.touchCalls}`);
const negs = records.filter((r) => (Number(r.weight) || 0) < 0).length;
console.log(`负权重条数: ${negs}`);

// 检查 owner（第一次）情感锚点是否存活
const pinned = records.filter((r) => r.pinned);
console.log(`pinned: ${pinned.length}`);

if (issues.length) {
  console.log(`\n=== 发现 ${issues.length} 个问题（前 20）===`);
  for (const s of issues.slice(0, 20)) console.log(' - ' + s);
  process.exitCode = 1;
} else {
  console.log('\n未发现不变式违例。');
}
fs.rmSync(tmp, { recursive: true, force: true });
