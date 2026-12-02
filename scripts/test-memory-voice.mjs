// 拟人化表达层（src/memory-card.js 的 voice.*）离线单测。
// 覆盖：口语句式 / 关掉逐字节回退 / 年龄降档 / 精确细节抹除 / 豁免 / 地点压缩 / 指令行 / 配置白名单。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  normalizeMemoryCardConfig, normalizeVoice, renderMemoryCard,
} from '../src/memory-card.js';

const NOW = Date.parse('2026-11-19T12:00:00+08:00');
const DAY_MS = 86400000;
const OWNER = '土荳';

function rec(over = {}) {
  const at = over.createdAt ?? new Date(NOW - 2 * DAY_MS).toISOString();
  return {
    id: over.id ?? `m${Math.random().toString(36).slice(2, 8)}`,
    text: '你的新头像',
    clarity: 'clear',
    importance: 60,
    platform: 'qq',
    source: 'qq-private',
    conversationKey: 'private:2021116102',
    private: true,
    speaker: OWNER,
    isOwner: true,
    createdAt: at,
    lastSeenAt: at,
    weight: 1,
    tags: [],
    ...over,
  };
}

function card(records) {
  return { version: 1, records, updatedAt: new Date(NOW).toISOString() };
}

function render(records, config = {}, extra = {}) {
  return renderMemoryCard(card(records), {
    config: normalizeMemoryCardConfig({ ownerLabel: OWNER, ...config }),
    platform: 'qq',
    maxChars: 0,
    now: NOW,
    ...extra,
  });
}

test('voice：默认开，读起来是「谁说了什么 → 我怎么回」而不是日志', () => {
  const out = render([rec({ text: '你的新头像', botReply: '？我头像啥时候换的 可惜我看不见' })]);
  assert.match(out, new RegExp(`${OWNER}说「你的新头像」`));
  assert.match(out, /→ 我回「？我头像啥时候换的 可惜我看不见」/);
  // 旧格式的痕迹必须消失：清晰度方框、来源括号、「她回：」
  assert.doesNotMatch(out, /\[清楚\]/);
  assert.doesNotMatch(out, /（私聊）/);
  assert.doesNotMatch(out, /她回：/);
});

test('voice：关掉后逐字节回到旧格式', () => {
  const out = render([rec({ text: '你的新头像', botReply: 'wo也想你' })], { voice: { enabled: false } });
  assert.match(out, /\[清楚\]/);
  assert.match(out, /（私聊）/);
  assert.match(out, /她回：wo也想你/);
});

test('voice：年龄把措辞往下压一档（180 天 / 540 天）', () => {
  const half = render([rec({ text: '在B站刷到修驴蹄子的视频', platform: 'bili', scope: 'bili', createdAt: new Date(NOW - 200 * DAY_MS).toISOString() })]);
  assert.match(half, /半年前后【B站】/);
  assert.match(half, /说过「在B站刷到修驴蹄子的视频」（细节有点模糊）/);

  const long = render([rec({ text: '说好一起去看', createdAt: new Date(NOW - 600 * DAY_MS).toISOString() })]);
  assert.match(long, /很久以前/);
  assert.match(long, /隐约记得/);
  assert.match(long, /（只剩个大概）/);
});

test('voice：模糊档把精确日期抹成「那次」', () => {
  const out = render([rec({ text: '2024年3月2日说要去看海', clarity: 'fuzzy', createdAt: new Date(NOW - 30 * DAY_MS).toISOString() })]);
  assert.match(out, /那次说要去看海/);
  assert.doesNotMatch(out, /2024年3月2日/);
});

test('voice：钉住的 / 很重要的老记忆不降档', () => {
  const old = new Date(NOW - 600 * DAY_MS).toISOString();
  const pinned = render([rec({ text: '你的新头像', createdAt: old, pinned: true })]);
  assert.match(pinned, /说「你的新头像」/);
  assert.doesNotMatch(pinned, /很久以前/);

  const important = render([rec({ text: '你的新头像', createdAt: old, importance: 90 })]);
  assert.match(important, /说「你的新头像」/);
});

test('voice：地点只留真会混淆的（桌宠 / 群名），私聊默认不写', () => {
  const pet = render([rec({ text: 'nihao', platform: 'pet', scope: 'pet' })]);
  assert.match(pet, /【桌宠】/);

  const group = render([rec({ text: '叫我阿离', kind: 'group', conversationKey: 'group:123456', groupName: '小鲸鱼的窝', speaker: '阿离', isOwner: false })]);
  assert.match(group, /【群·小鲸鱼的窝】/);

  const priv = render([rec({ text: '你的新头像' })]);
  assert.doesNotMatch(priv, /【QQ私聊】/);

  const wide = render([rec({ text: '你的新头像' })], { voice: { compactPlace: false } });
  assert.match(wide, /【QQ私聊】/);
});

test('voice：卡头卡尾带上「怎么念」的指令，可单独关掉', () => {
  const on = render([rec()]);
  assert.match(on, /用你自己的话讲这些事/);
  assert.match(on, /是不是…来着/);
  assert.match(on, /说错很正常/);

  const off = render([rec()], { voice: { instruction: false } });
  assert.doesNotMatch(off, /用你自己的话讲这些事/);
  assert.doesNotMatch(off, /说错很正常/);
});

test('voice：配置白名单能读到，非法值回默认', () => {
  const cfg = normalizeMemoryCardConfig({ voice: { enabled: false, timeFade: false, fadeDays: 30, 未知字段: 1 } });
  assert.equal(cfg.voice.enabled, false);
  assert.equal(cfg.voice.timeFade, false);
  assert.equal(cfg.voice.fadeDays, 30);
  assert.equal(cfg.voice['未知字段'], undefined);

  const dflt = normalizeMemoryCardConfig({});
  assert.equal(dflt.voice.enabled, true);
  assert.equal(dflt.voice.fadeDays, 180);

  const bad = normalizeVoice({ fadeDays: 'abc', enabled: 'yes' });
  assert.equal(bad.fadeDays, 180);
  assert.equal(bad.enabled, true);
});

test('voice：完整卡（full）保持旧格式，不影响后台查看与容量统计', () => {
  const out = renderMemoryCard(card([rec({ botReply: 'wo也想你' })]), {
    config: normalizeMemoryCardConfig({ ownerLabel: OWNER }), full: true, now: NOW,
  });
  assert.match(out, /她回：wo也想你/);
  assert.match(out, /\[清楚\]/);
});

