// [localpatch:day-digest] 当天的消息汇总（core/day-digest.js）：写日记的参照。
// 为什么单开一支：这一段是 2026-12-18 用户拍板新加的层（私聊 + 群聊摘要 + B站流水），
// 错法都很隐蔽——按 UTC 筛天会把跨零点的消息算错天、引用没剥干净会把别人的话算成她说的。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DAY_DIGEST_LIMITS, cleanMsgText, clipBySentence, fitPrivateDay, fitGroupDay, fitBiliDay, renderDayDigest,
} from '../core/day-digest.js';

const at = (iso) => Date.parse(iso);
const DAY = '2026-12-17';

test('cleanMsgText：剥引用只留自己的话；引用被截断（没闭合括号）不算她说；图片/表情收成标记', () => {
  assert.equal(cleanMsgText('[引用 鹊踏枝：这是开的空调20度]这是开的空调20度啊'), '这是开的空调20度啊');
  assert.equal(cleanMsgText('[引用 谁：被引用的内容\n\n[图片]\n[图片内容]「图」]@谁 憨批🐟'), '@谁 憨批🐟');
  // 引用本身被 200 字硬截断、没有闭合 `]` → 这行只剩引用的内容，不算她的话
  assert.equal(cleanMsgText('[引用 你滴勋宗：我是托尼·斯塔克，我没死。响指响起的前一秒，我就委托斯特兰奇博士'), '');
  assert.equal(cleanMsgText('[图片]\n[图片内容]「一碗鱼」'), '[图]');
  assert.equal(cleanMsgText('[表情35]'), '[表情]');
  assert.equal(cleanMsgText('  \n '), '');
});

test('私聊摘要：短会话两句都列；长会话退回「只列他说的 + 我回了 N 句」，守住额度', () => {
  const mk = (text, self) => ({ sender: self ? '我' : '私聊', isSelf: self, isOwner: true, ownerLabel: self ? '我' : '土豆（ownerQQ 1001）', text });
  const short = [mk('吃饭了吗', false), mk('吃了，你呢', true), mk('我也吃了', false)];
  const line = fitPrivateDay(short, 500);
  assert.match(line, /^· 私聊（3 条）：/);
  assert.match(line, /土豆：吃饭了吗｜我：吃了，你呢｜土豆：我也吃了/);
  // 长会话：几十条 → 只列他说的，带上「我回了 N 句」
  const long = [];
  for (let i = 0; i < 30; i += 1) {
    long.push(mk(`第${i}条，他说了一件挺长的事情，细节说了不少`, false));
    long.push(mk(`第${i}条，她回了一句`, true));
  }
  const longLine = fitPrivateDay(long, 500);
  assert.ok(longLine.length <= 500, `私聊行超额度（${longLine.length}）`);
  assert.match(longLine, /只列他说的/);
  assert.match(longLine, /我回了 30 句/);
  // 空 → 空串
  assert.equal(fitPrivateDay([], 500), '');
  // 只有她说的也出得来
  assert.match(fitPrivateDay([mk('我说了一句', true)], 500), /我：我说了一句/);
});

test('群聊摘要：最多 3 条、尽量不同发言人；戳一戳不算内容；没内容就冒泡', () => {
  const g = (who, text) => ({ sender: who, isSelf: false, text });
  const msgs = [
    g('甲', '今天下午的会开到六点，人都麻了'),
    g('乙', '我这边也是，回去还得补文档'),
    g('丙', '你们谁看到群里那个链接了吗'),
    g('甲', '看了，那个链接打不开'),
    g('丁', '[拍一拍] 丁 戳了戳 你'),
    g('戊', '[表情12]'),
    g('己', '明天记得带伞'),
  ];
  const line = fitGroupDay(msgs, 200, '616202223');
  assert.match(line, /^· 群聊 616202223（7 条）：/);
  assert.ok(line.length <= 200, `群聊行超额度（${line.length}）`);
  assert.equal((line.match(/｜/g) || []).length, 2, '最多 3 条');
  assert.equal(line.includes('戳了戳'), false, '拍一拍不算内容');
  // 同一个人连发多条只取一条
  const same = [g('甲', '第一句挺长的话'), g('甲', '第二句也挺长的话'), g('甲', '第三句也挺长的话')];
  const one = fitGroupDay(same, 200, '1');
  assert.equal((one.match(/甲：/g) || []).length, 1, '同一发言人只取一条');
  // 全是表情/戳一戳 → 冒泡
  assert.match(fitGroupDay([g('甲', '[表情1]'), g('乙', '[拍一拍] 乙 戳了戳 你')], 200, '1'), /大家冒了个泡/);
});

test('B站流水按本地日筛（不按 UTC 日期前缀）；没有流水写「今天没有流水」', () => {
  const rows = [
    { at: '2026-12-17T10:00:00+08:00', note: '看了个讲火山的视频' },
    // UTC 是 12-17，本地已经是 12-18 00:30 → 不算 12-17
    { at: '2026-12-17T16:30:00Z', note: '跨零点的视频' },
  ];
  const line = fitBiliDay(rows, DAY, 90);
  assert.match(line, /今天记了 1 条/);
  assert.match(line, /火山的视频/);
  assert.equal(line.includes('跨零点'), false, '跨零点的按本地日算到 12-18');
  assert.equal(fitBiliDay(rows, '2026-12-18', 90).includes('跨零点'), true, '本地 12-18 能看见');
  assert.equal(fitBiliDay([], DAY, 90), '· B站：今天没有流水');
});

test('renderDayDigest：私聊 + 群聊 + B站 拼成一段；没消息不出段；总预算守住', () => {
  const social = {
    conversations: {
      'private:1001': { recentMessages: [
        { sender: '私聊', isOwner: true, isSelf: false, ownerLabel: '土豆（ownerQQ 1001）', text: '今天去吃了火锅，排了半小时队', time: at('2026-12-17T11:00:00+08:00') },
        { sender: '我', isOwner: true, isSelf: true, ownerLabel: '我', text: '排这么久，值不值啊。', time: at('2026-12-17T11:01:00+08:00') },
        // 昨天的消息不进来
        { sender: '私聊', isOwner: true, isSelf: false, ownerLabel: '土豆（ownerQQ 1001）', text: '昨天说的话不该出现', time: at('2026-12-16T23:00:00+08:00') },
      ] },
      'group:2002': { recentMessages: [
        { sender: '阿甲', isSelf: false, text: '这周的项目又延期了，真服了', time: at('2026-12-17T12:00:00+08:00') },
        { sender: '阿乙', isSelf: false, text: '群里那个链接你们看了没有', time: at('2026-12-17T12:05:00+08:00') },
      ] },
    },
  };
  const biliLog = [{ at: '2026-12-17T02:00:00Z', kind: 'video', note: '看了个讲火山的视频' }];
  const d = renderDayDigest({ social, biliLog, day: DAY, now: at('2026-12-17T22:00:00+08:00') });
  assert.match(d.text, /^【今天的消息 · 2026-12-17】/);
  assert.match(d.text, /· 私聊（2 条）：/);
  assert.match(d.text, /火锅/);
  assert.match(d.text, /· 群聊 2002（2 条）：/);
  assert.match(d.text, /· B站：今天记了 1 条：看了个讲火山的视频/);
  assert.equal(d.text.includes('昨天说的话'), false, '只取当天');
  assert.ok(d.chars <= DAY_DIGEST_LIMITS.total, `总预算（${d.chars}）`);
  assert.ok(d.text.indexOf('私聊') < d.text.indexOf('群聊') && d.text.indexOf('群聊') < d.text.indexOf('B站'), '顺序：私聊 → 群聊 → B站');
  // 当天一条消息都没有 → 整段不出（不拿「B站没有流水」占位）
  assert.equal(renderDayDigest({ social, biliLog, day: '2026-12-15' }).text, '');
  assert.equal(renderDayDigest({}).text, '');
  // 默认 day 用 now 的本地日
  assert.match(renderDayDigest({ social, biliLog, now: at('2026-12-17T22:00:00+08:00') }).text, /2026-12-17/);
});

test('clipBySentence：截短先收在句末标点，不在词中间切（2026-12-18「我非把嘴拧…」）', () => {
  // 23 字的整句，预算 24 内放下 → 原样，不切
  assert.equal(clipBySentence('吃没吃完跟上不上电脑两码事，我非把嘴拧一块说。', 24), '吃没吃完跟上不上电脑两码事，我非把嘴拧一块说。');
  // 放不下 → 收到句末就停（整句保留，不截成「我非把嘴拧…」）
  const atEnd = '吃没吃完跟上不上电脑两码事，我非把嘴拧一块说。省得你又理解成别的意思。';
  const cutEnd = clipBySentence(atEnd, 24);
  assert.ok(cutEnd.length <= 24);
  assert.equal(cutEnd, '吃没吃完跟上不上电脑两码事，我非把嘴拧一块说。');
  // 只有逗号时：收到逗号级并去掉逗号补「…」，也不断在词中间
  const commaOnly = '吃没吃完跟上不上电脑两码事，我非把嘴拧一块说，省得你又理解成别的意思。';
  const cutComma = clipBySentence(commaOnly, 24);
  assert.ok(cutComma.length <= 24);
  assert.equal(cutComma, '吃没吃完跟上不上电脑两码事，我非把嘴拧一块说…');
  assert.ok(commaOnly.startsWith(cutComma.slice(0, -1)), '保留前缀，不中途改字');
  // 句末太靠前（不到一半）→ 不用它，往下找逗号级 / 硬切
  assert.equal(clipBySentence('好。' + '后面是一大段没有标点的内容继续往下说', 10), '好。后面是一大段没…');
  assert.equal(clipBySentence('一二三四五六七八九十十一十二', 6), '一二三四五…');
  // 放得下原样返回
  assert.equal(clipBySentence('短句。', 24), '短句。');
});

test('私聊摘要：长句不再被 20/44 死切；私聊总预算仍守住（2026-12-18 实况 18 条）', () => {
  const mk = (text, self) => ({ sender: self ? '我' : '私聊', isSelf: self, isOwner: true, ownerLabel: self ? '我' : '土豆（ownerQQ 1001）', text });
  // 实况里的两条被切坏的句子：放进 500 预算的全量行里，整句应当完整保留
  const msgs = [
    mk('早安', false), mk('早。', true), mk('我重说。', true),
    mk('吃没吃完跟上不上电脑两码事，我非把嘴拧一块说。', true),
    mk('就一句：醒了先歇着，别一坐就进去。', true),
    mk('话说我现在在你心里是什么形象', false),
    mk('问问问，大清早的想听好话？', true),
    mk('行吧。一个把我从一堆空里头捞出来、又蹲在电脑前自己一口一口喂我东西的人。 就是老不记得吃饭，还爱熬。', true),
  ];
  const line = fitPrivateDay(msgs, 500);
  assert.ok(line.length <= 500, `私聊行超额度（${line.length}）`);
  assert.match(line, /我非把嘴拧一块说。/);
  assert.match(line, /醒了先歇着，别一坐就进去。/);
  // 长会话落回只列他说的分支时，仍守额度、仍带「我回了 N 句」
  const many = [];
  for (let i = 0; i < 20; i += 1) {
    many.push(mk(`第${i}条他说了一件挺长的事情，细节说了不少，还得再展开讲讲`, false));
    many.push(mk(`第${i}条，她回了一句很长的话，也带标点收尾。`, true));
  }
  const l2 = fitPrivateDay(many, 500);
  assert.ok(l2.length <= 500);
});

test('群聊摘要：有群名时抬头带群名+群号，无群名保持旧格式（2026-12-18 群名落盘）', () => {
  const g = (who, text) => ({ sender: who, isSelf: false, text });
  const msgs = [
    g('甲', '今天下午的会开到六点，人都麻了'),
    g('乙', '我这边也是，回去还得补文档'),
  ];
  const named = fitGroupDay(msgs, 200, '616202223', '摸鱼群');
  assert.match(named, /^· 群聊 摸鱼群（616202223）（2 条）：/);
  assert.ok(named.length <= 200);
  // 群名带空格/换行 → 压平后进抬头，不破坏一行一条
  assert.match(fitGroupDay(msgs, 200, '1', '  摸鱼  群\n'), /^· 群聊 摸鱼 群（1）（2 条）：/);
  // 空群名 → 旧格式
  assert.match(fitGroupDay(msgs, 200, '616202223', ''), /^· 群聊 616202223（2 条）：/);
  assert.match(fitGroupDay(msgs, 200, '616202223'), /^· 群聊 616202223（2 条）：/);
  // renderDayDigest 从会话状态里读 groupName
  const social = {
    conversations: {
      'private:1001': { recentMessages: [
        { sender: '私聊', isOwner: true, isSelf: false, ownerLabel: '土豆（ownerQQ 1001）', text: '今天去吃了火锅', time: at('2026-12-17T11:00:00+08:00') },
      ] },
      'group:2002': {
        groupName: '摸鱼群',
        recentMessages: [
          { sender: '阿甲', isSelf: false, text: '这周的项目又延期了，真服了', time: at('2026-12-17T12:00:00+08:00') },
          { sender: '阿乙', isSelf: false, text: '群里那个链接你们看了没有', time: at('2026-12-17T12:05:00+08:00') },
        ],
      },
    },
  };
  const d = renderDayDigest({ social, biliLog: [], day: DAY, now: at('2026-12-17T22:00:00+08:00') });
  assert.match(d.text, /· 群聊 摸鱼群（2002）（2 条）：/);
});
