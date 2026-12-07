// 卡片段渲染：`[卡片消息]` 占位符 → 带标题/描述/链接的一行摘要。
// 事故来源：docs/cases/2026-12-07-card-blind-reply.md（群里先发话、后读卡、读卡 401）
import assert from 'node:assert/strict';
import { cardSummary } from '../src/bridge/card-summary.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (error) {
    fail++;
    console.log(`  FAIL ${name}: ${error.message}`);
  }
}

// 1) 真形状：segment.data = { data: '<内层 JSON 字符串>' }，带 desc + qqdocurl
const realCard = {
  data: JSON.stringify({
    ver: '1.0.0.19',
    prompt: '[QQ小程序]《守望先锋》官宣联动《猪猪侠》',
    app: 'com.tencent.miniapp_01',
    meta: {
      detail_1: {
        title: '哔哩哔哩',
        desc: '《守望先锋》官宣联动《猪猪侠》',
        qqdocurl: 'https://bili2233.cn/2hqeOhu',
        url: 'm.q.qq.com/a/s/3db23b2cd9e783de786a25eef589cec0',
      },
    },
  }),
};
t('真形状：带描述 + 链接', () => {
  const s = cardSummary(realCard);
  assert.ok(s.startsWith('[卡片消息：《守望先锋》'), `坏输出：${s}`);
  assert.ok(s.includes('https://bili2233.cn/2hqeOhu'), '缺链接');
  assert.ok(s.endsWith(']'), '没闭合');
});

// 2) 只有 prompt（没有 meta），前缀 `[QQ小程序]` 要被剥掉
t('只有 prompt：剥掉 [xx] 前缀', () => {
  const s = cardSummary({ data: JSON.stringify({ prompt: '[QQ小程序]深圳高中生手搓探空火箭' }) });
  assert.equal(s, '[卡片消息：深圳高中生手搓探空火箭]');
});

// 3) 内层已经是对象（不再套字符串）
t('内层是对象也能读', () => {
  const s = cardSummary({ data: { meta: { detail_1: { desc: '新闻标题', title: 'B站' } } } });
  assert.equal(s, '[卡片消息：新闻标题（B站）]');
});

// 4) 只有链接没有文字
t('只有链接', () => {
  const s = cardSummary({ data: { meta: { detail_1: { qqdocurl: 'https://x.test/a' } } } });
  assert.equal(s, '[卡片消息：（无文字，只有链接） https://x.test/a]');
});

// 5) 坏 JSON / 空 —— 必须返回 null 让调用方退回 `[卡片消息]`，**不许编内容**
t('坏 JSON → null（不编造）', () => {
  assert.equal(cardSummary({ data: '{不是 JSON' }), null);
  assert.equal(cardSummary({ data: '' }), null);
  assert.equal(cardSummary(null), null);
  assert.equal(cardSummary({ data: JSON.stringify({ meta: {} }) }), null);
});

// 6) 超长要截断，且带省略号
t('超长截断', () => {
  const long = '很'.repeat(200);
  const s = cardSummary({ data: JSON.stringify({ meta: { detail_1: { desc: long } } }) }, { maxChars: 30 });
  assert.ok(s.includes('…'), '没截断');
  assert.ok(s.length <= 40, `太长：${s.length}`);
});

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
