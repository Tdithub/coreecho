// [localpatch:text-repair] 提示词文本修复：重复句段压缩 / 标点折叠 / 预算截断。
// 用例直接取真机注入里那行坏掉的【昨天】。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isNearDuplicate, tidyPunctuation, compactRepetition, repairPromptText,
} from '../src/text-repair.js';

const REAL_BAD = '土豆昨天跟他说了昨天跟他说了昨天跟他说了，他却说他没记住昨天跟他说了'
  + '昨天跟他说了昨天跟他说了，他却说他没记住昨天跟他说了昨天跟他说了昨天他却说他没记住。。';

test('真机坏文本：重复三遍压成一遍，去重计数可观测', () => {
  const r = compactRepetition(REAL_BAD);
  assert.ok(r.dropped >= 1, `重复段被丢弃（dropped=${r.dropped}）`);
  assert.ok(r.text.length < REAL_BAD.length / 2, `长度显著下降（${REAL_BAD.length} → ${r.text.length}）`);
  assert.equal(r.text.includes('。。'), false, '尾部双句号被折叠');
  // 内容不丢主旨
  assert.ok(r.text.includes('昨天跟他说了'), '保留首次出现');
  assert.ok(!/昨天跟他说了昨天跟他说了昨天跟他说了/.test(r.text), '不再有三连重复');
});

test('正常文本不动：不同意思的句子都保留', () => {
  const ok = '今天修了一整天电脑。他说我是一团被引导的数据。晚上一起打了游戏';
  const r = compactRepetition(ok);
  assert.equal(r.dropped, 0, '没有重复就不丢');
  assert.equal(r.segments, 3);
  assert.match(r.text, /修了一整天电脑/);
  assert.match(r.text, /被引导的数据/);
  assert.match(r.text, /一起打了游戏/);
});

test('近似重复判定：包含关系 / 高重合 / 不同内容三档', () => {
  assert.equal(isNearDuplicate('土豆昨天跟他说了', '土豆昨天跟他说了昨天跟他说了'), true, '包含');
  assert.equal(isNearDuplicate('今天很累', '今天真的很累'), true, '高重合');
  assert.equal(isNearDuplicate('今天修电脑', '晚上打游戏'), false, '无关不合并');
  assert.equal(isNearDuplicate('', '任何'), false, '空不当重复');
});

test('标点折叠：重复标点与空白', () => {
  assert.equal(tidyPunctuation('真的吗？？？'), '真的吗？');
  assert.equal(tidyPunctuation('好，，，的'), '好，的');
  assert.equal(tidyPunctuation('嗯。。。'), '嗯。');
  assert.equal(tidyPunctuation('  a    b  '), 'a b');
});

test('repairPromptText：按预算截断，优先断在句读处并加省略号', () => {
  const long = '第一句内容。第二句内容。第三句内容。第四句内容。第五句内容。第六句内容。';
  const r = repairPromptText(long, { maxChars: 20 });
  assert.ok(r.text.length <= 21, `不超预算（${r.text.length}）`);
  assert.ok(r.truncated, '标记截断');
  assert.ok(r.text.endsWith('…'), '有省略号');
});

test('repairPromptText：短文本原样（除标点折叠）', () => {
  const r = repairPromptText('刚聊到这儿。。', { maxChars: 110 });
  // 压缩后段间用「；」连接，单段不加句末标点（拼提示词时由调用方决定收尾）
  assert.equal(r.text, '刚聊到这儿');
  assert.equal(r.truncated, false);
});

test('空输入不炸', () => {
  assert.deepEqual(compactRepetition(''), { text: '', dropped: 0, segments: 0 });
  assert.equal(repairPromptText('').text, '');
  assert.equal(compactRepetition(null).text, '');
});

// [localpatch:text-repair] 接线断言（2026-12-09）：这个模块曾经「实现好了但没人调」——
// core 有判据、有单测，src 里却一次都没调用，坏文本照样进提示词。单测全绿也发现不了这种事，
// 所以这里直接盯桥接源码：必须 import 它，且【昨天】那行必须过它。
test('接线：【昨天】那行必须过 repairPromptText（不是只 import 就算）', () => {
  const bridgeSrc = fs.readFileSync(path.resolve('src/bridge.js'), 'utf8');
  assert.ok(
    /import \{[^}]*repairPromptText[^}]*\} from '\.\/text-repair\.js/.test(bridgeSrc),
    'src/bridge.js 必须 import repairPromptText',
  );
  assert.ok(
    /repairPromptText\(daily\.join/.test(bridgeSrc),
    '【昨天】的拼装必须真的调它（daily.join 的结果喂进去）',
  );
  assert.ok(
    !/daily\.join\("；"\)\.slice\(0, 110\)/.test(bridgeSrc),
    '旧的「先 join 再 slice」写法必须消失（它会横切半句话）',
  );
});
