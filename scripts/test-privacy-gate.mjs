import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIVACY_POLICY_VERSION,
  sanitizeText,
  scanText,
  assertSafeOutput,
  explainText,
  sanitizeUrl,
  isPublicGroupMessage,
} from '../core/support/privacy.js';

// 这些用例是「影子记录 / 记忆落盘前的脱敏闸门」的钉子。
// 起因：core-shadow v2 只记脱敏后的原话，但 6222 0000 1111 2222 这种分组念的卡号
// 在 v3 规则下既不命中 bank-card（要求连续 17-20 位）也不命中 bare-long-number（≤12 位），原样落盘。

test('策略版本 = 4（补上分组念的卡号/身份证号/手机号）', () => {
  assert.equal(PRIVACY_POLICY_VERSION, 4);
});

test('分组念的 16 位卡号要整条丢，不能原样落盘', () => {
  const r = sanitizeText('帮我转账 6222 0000 1111 2222 这个卡号', { maxChars: 200 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'secret-or-pii');
  assert.equal(r.text, '');
  assert.ok(r.hits.some((h) => h.kind === 'bank-card-spaced'));
});

test('连续 16 位卡号也要丢（旧规则要求 17-20 位，整组 16 位会漏）', () => {
  const r = sanitizeText('卡号 6222020011112222', { maxChars: 200 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'secret-or-pii');
  assert.ok(r.hits.some((h) => h.kind === 'bank-card'));
});

test('分组念的身份证号命中（private-topic 优先解释）', () => {
  const r = sanitizeText('我身份证 110101 19900101 1234', { maxChars: 200 });
  assert.equal(r.ok, false);
  assert.ok(r.hits.some((h) => h.kind === 'cn-id-spaced' || h.kind === 'cn-id'));
});

test('分组念的 11 位手机号打码，不整条丢（号码本身不是秘密主题）', () => {
  const r = sanitizeText('手机 138 1234 5678 找我', { maxChars: 200 });
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('1234 5678'), '号码不该留住');
  assert.ok(r.text.includes('[已隐藏]'));
});

test('普通日期与时间戳不会被当成卡号误伤', () => {
  const r = sanitizeText('2026 12 03 04:32 的记录', { maxChars: 200 });
  assert.equal(r.ok, true);
  assert.equal(r.text, '2026 12 03 04:32 的记录');
});

test('密码 / 私钥 / 群号一律整条丢', () => {
  assert.equal(sanitizeText('密码：abc12345', { maxChars: 200 }).reason, 'private-topic');
  assert.equal(sanitizeText('-----BEGIN RSA PRIVATE KEY-----', { maxChars: 200 }).reason, 'secret-or-pii');
  assert.equal(sanitizeText('QQ 群号 616202223 里聊的', { maxChars: 200 }).reason, 'secret-or-pii');
});

test('规则表里漏写 g 的正则不会死循环（旧版 private-key 无 g，exec 的 lastIndex 永不前进 → OOM）', () => {
  // 只要这条能返回就说明 collect() 的兜底克隆生效；跑不出来会直接把进程吃到内存耗尽。
  const r = scanText('开头 -----BEGIN OPENSSH PRIVATE KEY----- 结尾');
  assert.equal(r.severe, true);
  assert.equal(r.hits.filter((h) => h.kind === 'private-key').length, 1, '同一条命中只记一次，不是无限条');
});

test('裸数字默认整条丢；关闭整行丢弃时打码成 [编号已隐藏] 且年份保留', () => {
  assert.equal(sanitizeText('记账 123456 元，2026 年的账', { maxChars: 200 }).reason, 'secret-or-pii');
  const r = sanitizeText('记账 123456 元，2026 年的账', { maxChars: 200, dropUnsafeLines: false });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes('[编号已隐藏]'));
  assert.ok(r.text.includes('2026'));
  assert.ok(!r.text.includes('123456'));
});

test('空文本 / 纯控制字符走 empty', () => {
  assert.equal(sanitizeText('   ', { maxChars: 200 }).reason, 'empty');
  assert.equal(sanitizeText('\u0000\u0001', { maxChars: 200 }).reason, 'empty');
});

test('maxChars 截断并加省略号', () => {
  const r = sanitizeText('今天天气不错'.repeat(40), { maxChars: 30 });
  assert.equal(r.ok, true);
  assert.equal(r.text.length, 31);
  assert.ok(r.text.endsWith('…'));
});

test('链接只放 B 站白名单，其它域名换成占位', () => {
  assert.equal(sanitizeUrl('看 https://www.bilibili.com/video/BV1JaJo6jEqB 这个'), '看 https://www.bilibili.com/video/BV1JaJo6jEqB 这个');
  assert.equal(sanitizeUrl('看 https://evil.example.com/x 这个'), '看 [链接已隐藏] 这个');
  assert.equal(sanitizeUrl('看 https://www.bilibili.com/secret/page 这个'), '看 [链接已隐藏] 这个');
});

test('assertSafeOutput 命中严重项就抛 PRIVACY_BLOCKED，并带命中标签', () => {
  assert.throws(() => assertSafeOutput('卡号 6222 0000 1111 2222', 'memory'), (error) => {
    assert.equal(error.code, 'PRIVACY_BLOCKED');
    assert.ok(Array.isArray(error.hits) && error.hits.length > 0);
    return true;
  });
  assert.equal(assertSafeOutput('今天聊了聊天气', 'memory'), true);
});

test('explainText 只回标签与计数，不回原文位置', () => {
  const r = explainText('手机 138 1234 5678');
  assert.equal(r.allowed, true);
  assert.ok(r.labels.includes('手机号'));
  assert.ok(!('index' in r));
});

test('scanText 给出 severe 判定与会话无关的命中分类', () => {
  const s = scanText('卡号 6222 0000 1111 2222');
  assert.equal(s.severe, true);
  assert.ok(s.pii.length >= 1);
  assert.equal(s.secrets.length, 0);
});

test('isPublicGroupMessage：只有公开群消息能跨平台搬运', () => {
  assert.equal(isPublicGroupMessage({ key: 'private:2021116102', text: '你好' }).ok, false, '私信不搬');
  assert.equal(isPublicGroupMessage({ key: 'group:616202223', text: '/help' }).ok, false, '命令不搬');
  assert.equal(isPublicGroupMessage({ key: 'group:616202223', text: '[图片]' }).ok, false, '纯媒体不搬');
  assert.equal(isPublicGroupMessage({ key: 'group:616202223', text: '今天天气不错' }).ok, true);
  assert.equal(isPublicGroupMessage({ key: 'group:616202223', text: '今天天气不错', ownerId: '1', senderId: '1' }).ok, false, '管理员默认不搬');
});
