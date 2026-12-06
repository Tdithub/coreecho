// [localpatch:intent-detect] 消息意图识别单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectIntent, detectIntentWithModel, INTENT_LABELS, INTENT_TO_PURPOSE, INTENT_DETECT_VERSION } from '../src/intent-detect.js';

test('版本号 + 标签完整', () => {
  assert.equal(INTENT_DETECT_VERSION, 1);
  assert.deepEqual(Object.keys(INTENT_LABELS).sort(), ['command', 'greeting', 'question', 'share', 'vent']);
});

test('命令：帮我/定时/查', () => {
  assert.equal(detectIntent('帮我做个定时任务').intent, 'command');
  assert.equal(detectIntent('桌面查一下天气').intent, 'command');
  assert.equal(detectIntent('提醒我三点开会').intent, 'command');
});

test('询问：吗/什么/为什么', () => {
  assert.equal(detectIntent('你吃饭了吗').intent, 'question');
  assert.equal(detectIntent('这是什么').intent, 'question');
  assert.equal(detectIntent('为什么今天这么忙').intent, 'question');
});

test('倾诉：情绪词', () => {
  assert.equal(detectIntent('今天好累').intent, 'vent');
  assert.equal(detectIntent('我好难过').intent, 'vent');
  assert.equal(detectIntent('压力好大').intent, 'vent');
});

test('寒暄：在吗/早/晚安', () => {
  assert.equal(detectIntent('在吗').intent, 'greeting');
  assert.equal(detectIntent('晚安').intent, 'greeting');
  assert.equal(detectIntent('哈喽').intent, 'greeting');
});

test('兜底：分享/闲聊', () => {
  assert.equal(detectIntent('我今天去爬山了').intent, 'share');
  assert.equal(detectIntent('').intent, 'share');
  assert.equal(detectIntent('  ').confidence, 0);
});

test('优先级：命令 > 询问（帮我查一下为什么）', () => {
  assert.equal(detectIntent('帮我查一下为什么').intent, 'command');
});

test('意图 → 回想目的', () => {
  assert.equal(INTENT_TO_PURPOSE.command, 'plan');
  assert.equal(INTENT_TO_PURPOSE.question, 'answer');
  assert.equal(INTENT_TO_PURPOSE.vent, 'regulate');
});

test('detectIntentWithModel：模型优先、失败退回规则', async () => {
  const m = await detectIntentWithModel('今天好累', async () => 'vent');
  assert.equal(m.intent, 'vent');
  assert.equal(m.evidence, '模型');
  // 模型抛错 → 规则兜底
  const r = await detectIntentWithModel('帮我查一下', async () => { throw new Error('boom'); });
  assert.equal(r.intent, 'command');
  assert.notEqual(r.evidence, '模型');
  // 没有 complete → 纯规则
  const s = await detectIntentWithModel('你吃了吗');
  assert.equal(s.intent, 'question');
});
