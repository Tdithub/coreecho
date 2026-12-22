// 日记定位 §四 的判据：一天一篇、以日期为主键、按日期区间翻得到、同日写入追加不新开节。
// 夹具用「两节 markdown」，断言的是行为，不是某份真实文件的字。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseDiaryMarkdown, diaryDayOf, appendDiaryMarkdown, sliceDiaryEntries,
  appendDiaryMarkdownFile, dayKeyLocal,
} from '../src/diary-md.js';
import { renderDiaryDigest } from '../src/self-memory.js';

const SAMPLE = [
  '# 鲸鱼日记 · 公开那本',
  '',
  '## 2026-11-12',
  '',
  '今天四类动态全齐。',
  '',
  '（这一段的打卡表已归档到 whale-log.jsonl，kind=diary-table）',
  '',
  '## 2026-11-13',
  '',
  '今天主人修了一天的 bug。',
  '他发了个「！」，我说这是修好了的意思？',
  '',
  '## 表格',
  '',
  '（占位，不是她的字）',
  '',
].join('\n');

test('解析：一天一篇，按 ## 日期分节，占位/记账行不进正文', () => {
  const entries = parseDiaryMarkdown(SAMPLE);
  assert.equal(entries.length, 2, '两天的正文 → 两篇；`## 表格` 不算一天');
  assert.equal(entries[0].day, '2026-11-12');
  assert.match(entries[0].text, /四类动态全齐/);
  assert.doesNotMatch(entries[0].text, /打卡表已归档/, '记账占位不是她的话，别占注入字数');
  assert.equal(entries[1].day, '2026-11-13');
  assert.match(entries[1].text, /修了一天的 bug[\s\S]*修好了的意思/, '同一天的多段仍算一篇');
});

test('解析：空的日期节不算一篇（占位不等于记过）', () => {
  const entries = parseDiaryMarkdown(['## 2026-12-01', '## 2026-12-02', '', '写了点东西', ''].join('\n'));
  assert.deepEqual(entries.map((e) => e.day), ['2026-12-02']);
});

test('同日再写 → 追加到当天那一节，不新开节（一天只有一篇）', () => {
  const { text, created } = appendDiaryMarkdown(SAMPLE, { day: '2026-11-13', text: '补充一句：晚上又聊了会儿。' });
  assert.equal(created, false, '当天已有节就不新开');
  const entries = parseDiaryMarkdown(text);
  assert.equal(entries.length, 2, '节数不变，仍是一天一节');
  assert.match(entries[1].text, /修了一天的 bug[\s\S]*补充一句/, '新段落在同一篇里，排在原段落之后');
  assert.match(entries[1].text, /晚上又聊了会儿/);
});

test('新的一天 → 末尾新开一节，接在最后一节之后', () => {
  const { text, created } = appendDiaryMarkdown(SAMPLE, { day: '2026-12-10', text: '今天从头开始。' });
  assert.equal(created, true);
  const entries = parseDiaryMarkdown(text);
  assert.deepEqual(entries.map((e) => e.day), ['2026-11-12', '2026-11-13', '2026-12-10']);
});

test('按日期区间翻：since/until 含端点，新的在前', () => {
  const entries = parseDiaryMarkdown([
    '## 2026-12-01', '一', '## 2026-12-02', '二', '## 2026-12-03', '三',
  ].join('\n\n'));
  assert.deepEqual(sliceDiaryEntries(entries, { since: '2026-12-02', until: '2026-12-03' }).map((e) => e.day),
    ['2026-12-03', '2026-12-02'], '区间两端都含，新的在前');
  assert.deepEqual(sliceDiaryEntries(entries, { since: '2026-12-02' }).map((e) => e.day), ['2026-12-03', '2026-12-02']);
  assert.deepEqual(sliceDiaryEntries(entries, { until: '2026-12-01' }).map((e) => e.day), ['2026-12-01']);
  // 毫秒也认（工具层可能拿到的是时间戳）
  const ms = Date.parse('2026-12-02T09:00:00+08:00');
  assert.deepEqual(sliceDiaryEntries(entries, { since: ms }).map((e) => e.day), ['2026-12-03', '2026-12-02']);
});

test('落盘：文件不存在也能写（新开一节 + 补抬头），写第二篇追加到当天', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-md-'));
  const file = path.join(dir, 'bili', 'whale-diary.md');
  const first = appendDiaryMarkdownFile(file, { text: '第一篇。', day: '2026-12-10' }, fs, path);
  assert.equal(first.createdSection, true);
  assert.equal(first.chars, '第一篇。'.length);
  const raw1 = fs.readFileSync(file, 'utf8');
  assert.match(raw1, /^# 鲸鱼日记/, '空文件落地时补一级抬头');
  assert.match(raw1, /## 2026-12-10/);
  const second = appendDiaryMarkdownFile(file, { text: '第二段。', now: Date.parse('2026-12-10T21:00:00+08:00') }, fs, path);
  assert.equal(second.day, '2026-12-10', '不传 day 就按本机日历日');
  assert.equal(second.createdSection, false);
  const entries = parseDiaryMarkdown(fs.readFileSync(file, 'utf8'));
  assert.equal(entries.length, 1);
  assert.match(entries[0].text, /第一篇。[\s\S]*第二段。/);
  assert.equal(dayKeyLocal(Date.parse('2026-12-10T23:30:00+08:00')), '2026-12-10', '23:30 仍算当天（本地日历日）');
});

// ── 注入形状：桥接层真的会拿到「两天」，不是解析完就丢 ──────────────────────
// §四 的教训：断言停在上游出口只证明「解析对了」，不证明「到了提示词里」。
// 这里走的是 bridge.diaryPromptLine 用的同一对函数（parseDiaryMarkdown → renderDiaryDigest）。
test('注入形状：最近两天都进提示词，新的在前，受 480 字预算', () => {
  const entries = parseDiaryMarkdown([
    '# 鲸鱼日记 · 公开那本',
    '',
    '## 2026-12-08',
    `前天的字。${'甲'.repeat(400)}`,
    '',
    '## 2026-12-09',
    '昨晚互相放狠话，谁都不肯先认输。',
    '',
  ].join('\n'));
  const digest = renderDiaryDigest(entries, { days: 2, maxChars: 480, now: Date.parse('2026-12-10T09:00:00+08:00') });
  assert.match(digest.text, /【2026-12-09】/, '最新一天在');
  assert.match(digest.text, /【2026-12-08】/, '前一天也在——这正是原来「只取最新一条」丢掉的');
  assert.ok(digest.text.indexOf('2026-12-09') < digest.text.indexOf('2026-12-08'), '新的在前');
  assert.ok(digest.chars <= 480, `预算守住（实际 ${digest.chars}）`);
});

test('接线守卫：桥接的 diaryPromptLine 走 md 解析 + 两天摘要，【这周】已退役', () => {
  const bridge = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.match(bridge, /function diaryPromptLine\(\)[\s\S]*parseDiaryMarkdown\(fs\.readFileSync\(DIARY_PUBLIC/, '日记注入没读 md 那本');
  assert.match(bridge, /renderDiaryDigest\(entries, \{ days: 2, maxChars: 480/, '注入没按「最近两天」出摘要');
  assert.match(bridge, /【最近两天的日记】/, '注入标题没换');
  assert.doesNotMatch(bridge, /segs\.push\("【这周】"/, '【这周】应已退役（与她日记重复、比日记更模糊）');
});

// [localpatch:notes-qq] 2026-12-10 修正：QQ 的提示词是桥接自己拼的，DSH 的 systemPrompt 段
// 到不了那里——所以公开日记/锚点在**两条路**上各注入一次，但都走 `renderNotes` 同一个出口，
// 额度与场景规则只认 NOTES_SCENE_RULES 一份。这两条守的就是「两边都有、但只有一套规则」。
test('双向守卫：QQ 与 DSH 都注入，但共用 notes.js 那套场景规则', () => {
  const bridge = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  const notes = fs.readFileSync(new URL('../plugins/coreecho-plus/host/notes.js', import.meta.url), 'utf8');
  assert.match(notes, /parseDiaryMarkdown\(/, '全局段没读 md 那本');
  assert.match(notes, /diaryDays: NOTES_DIARY_DAYS/, '场景规则表没按「最近两天」定额度');
  assert.match(notes, /days: rule\.diaryDays/, '全局段没把场景额度喂给 renderDiaryDigest');
  assert.match(notes, /NOTES_SCENE_RULES/, '缺场景规则表：分场景是前提（m01917）');
  assert.match(notes, /interpolate: false/, '全局段必须关插值：她写的字里出现 {{ 会让整轮 prompt 组装抛错');
  // [2026-12-18] 断言跟上现状：锚点两个块现在都由 composeAnchorLines 一处出（锚点统一那笔改了实现，守卫没跟着改，一直红着）。
  assert.match(notes, /composeAnchorLines\(/, '全局段没接锚点');
  // 桥接侧：同一个出口 + 按 key 认场景（群 / 主人私聊 / 非主人私聊各一档）
  assert.match(bridge, /renderNotes\(\{/, 'QQ 侧没走同一个渲染出口（m02171：实机提示词里整段没有日记）');
  assert.match(bridge, /qq-group|qq-owner|qq-private/, 'QQ 侧没按场景分档');
  assert.match(bridge, /notesLine/, 'QQ 侧拼装里没有这一段');
  assert.doesNotMatch(bridge, /diaryPromptLine\(\) \+/, '公开日记只走一处（notesLine），别再拼一遍');
});

test('日报以内容日期为准，跨本地午夜不沿用昨天，编号表情只留占位', async () => {
  const { bridgeHarness } = await import('./audit-bridge-harness.mjs');
  let now = +new Date(2026, 0, 1, 23, 59);
  const h = await bridgeHarness({
    globals: { Date: class extends Date { static now() { return now; } } },
    files: {
      'home/.dsh/coreecho/characters/char-mw5te5m9/memory/digests/2026-01-01-daily.json': {
        period: '2025-12-31', line: '跨年[表情176]和[表情2]，还有[编号3]',
      },
    },
  });
  try {
    h.setMode('reserved2');
    const prompt = () => h.buildWakePromptV2('group:456', 'question');
    assert.ok(prompt().includes('【昨天 · 2025-12-31】跨年[表情]和[表情]；还有[编号3]'));
    now += 120000;
    assert.ok(prompt().includes('【日摘要 · 2025-12-31】跨年[表情]和[表情]'));
  } finally { await h.close(); }
});

test('守卫：模板垃圾行不得当摘要念出来', () => {
  const bridge = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  // 实机踩到：digests/2026-12-08-daily.json 的 line 是「这一天发生了什么（40 字内…）」这种格式要求
  assert.match(bridge, /字内\|第三行\|旁白视角/, '没有拦「元话术」的判据，模板会被当回忆念进提示词');
});
