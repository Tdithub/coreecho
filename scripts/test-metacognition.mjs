import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  METACOGNITION_VERSION,
  KNOWLEDGE_SOURCES,
  DEFAULT_SOURCE_CONF,
  classifyKnowledgeSource,
  sourceConfidence,
  applyConfidenceBoost,
} from '../src/metacognition.js';
import { normalizeMetacognition } from '../src/memory-card.js';

// ── 常量 ────────────────────────────────────────────────
test('元认知版本号与来源枚举稳定', () => {
  assert.equal(METACOGNITION_VERSION, 3);
  assert.deepEqual(KNOWLEDGE_SOURCES, ['experience', 'inference', 'social', 'schema', 'owner']);
});

// [localpatch:metacognition-v19] v19 §15：亲历0.9 > 图式0.8 > 推断0.6 > 转述0.4；
// owner 是 CoreEcho 扩展（主人语录），v19 四档无此源，保留原值 0.95。
test('来源默认置信度精确匹配 v19 §15 四档（+ owner 扩展）', () => {
  assert.deepEqual(DEFAULT_SOURCE_CONF, {
    owner: 0.95,
    experience: 0.9,
    schema: 0.8,
    inference: 0.6,
    social: 0.4,
  });
  // 四档精确值
  assert.equal(DEFAULT_SOURCE_CONF.experience, 0.9);
  assert.equal(DEFAULT_SOURCE_CONF.schema, 0.8);
  assert.equal(DEFAULT_SOURCE_CONF.inference, 0.6);
  assert.equal(DEFAULT_SOURCE_CONF.social, 0.4);
  // 严格递减：experience > schema > inference > social
  assert.ok(DEFAULT_SOURCE_CONF.experience > DEFAULT_SOURCE_CONF.schema,
    '亲历 > 图式');
  assert.ok(DEFAULT_SOURCE_CONF.schema > DEFAULT_SOURCE_CONF.inference,
    '图式 > 推断');
  assert.ok(DEFAULT_SOURCE_CONF.inference > DEFAULT_SOURCE_CONF.social,
    '推断 > 转述');
});

// ── 来源分类（纯规则，宁漏勿错） ───────────────────────
test('明确转述标记 → social（只留清晰第三方/传闻词）', () => {
  assert.equal(classifyKnowledgeSource({ text: '听说他搬家了' }), 'social');
  assert.equal(classifyKnowledgeSource({ text: '据说那边开了家新店' }), 'social');
  assert.equal(classifyKnowledgeSource({ text: '他们说新来的助教很好' }), 'social');
});

test('「主人 / 他说（他=主人）」→ owner（最高置信度）', () => {
  assert.equal(classifyKnowledgeSource({ text: '他跟我说他辞职了' }), 'owner');
  assert.equal(classifyKnowledgeSource({ text: '主人说他想养猫' }), 'owner');
});

test('「告诉我」无主语（你=agent）→ 无主人标记，兜底 experience', () => {
  assert.equal(classifyKnowledgeSource({ text: '这是你自己告诉我的' }), 'experience');
});

test('明确推断标记 → inference', () => {
  assert.equal(classifyKnowledgeSource({ text: '我猜她今天心情不好' }), 'inference');
  assert.equal(classifyKnowledgeSource({ text: '我估计明天会下雨' }), 'inference');
  assert.equal(classifyKnowledgeSource({ text: '八成是堵车了' }), 'inference');
});

test('无标记的日常陈述 → experience', () => {
  assert.equal(classifyKnowledgeSource({ text: '今天一起吃了火锅' }), 'experience');
  assert.equal(classifyKnowledgeSource({ text: '土豆说她想养猫' }), 'experience');
});

test('空 / 缺字段 → experience（兜底，不降权）', () => {
  assert.equal(classifyKnowledgeSource(), 'experience');
  assert.equal(classifyKnowledgeSource({}), 'experience');
  assert.equal(classifyKnowledgeSource({ text: '', title: '' }), 'experience');
});

test('事件日志（kind=event）一律亲历，不做转述判定', () => {
  assert.equal(classifyKnowledgeSource({ text: '听说 snowluma 跑路了', kind: 'event' }), 'experience');
  assert.equal(classifyKnowledgeSource({ text: '土豆说他搬家了', kind: 'event' }), 'experience');
});

test('主人语录（kind=owner）→ owner，哪怕文本含「听说」', () => {
  assert.equal(classifyKnowledgeSource({ text: '听说 snowluma 跑路了', kind: 'owner' }), 'owner');
  assert.equal(classifyKnowledgeSource({ text: '没有呀，这是你自己告诉我的', kind: 'owner' }), 'owner');
});

test('转述优先于推断（来源都不是亲历，更谈不上推断）', () => {
  // 同时含「听说」和「我猜」时，按转述算（置信度更低，更保守）。
  assert.equal(classifyKnowledgeSource({ text: '听说我猜他是走了' }), 'social');
});

// ── 置信度映射 ─────────────────────────────────────────
test('已知来源按 v19 §15 表取值', () => {
  assert.equal(sourceConfidence('owner'), 0.95);
  assert.equal(sourceConfidence('experience'), 0.9);
  assert.equal(sourceConfidence('schema'), 0.8);
  assert.equal(sourceConfidence('inference'), 0.6);
  assert.equal(sourceConfidence('social'), 0.4);
  // sourceConfidence 通路也保持 experience > schema > inference > social
  assert.ok(sourceConfidence('experience') > sourceConfidence('schema'));
  assert.ok(sourceConfidence('schema') > sourceConfidence('inference'));
  assert.ok(sourceConfidence('inference') > sourceConfidence('social'));
});

test('未知来源回退到 experience 置信度（不降权）', () => {
  assert.equal(sourceConfidence('foo'), 0.9);
  assert.equal(sourceConfidence(''), 0.9);
  assert.equal(sourceConfidence(undefined), 0.9);
});

test('自定义表覆盖 + 越界钳制', () => {
  assert.equal(sourceConfidence('social', { social: 0.5 }), 0.5);
  assert.equal(sourceConfidence('social', { social: 2 }), 1);
  assert.equal(sourceConfidence('social', { social: -1 }), 0);
  assert.equal(sourceConfidence('experience', { social: 0.5 }), 0.9);
});

// ── 回冲 ───────────────────────────────────────────────
test('成功检索回冲：加幅 + 封顶', () => {
  assert.equal(applyConfidenceBoost(0.9, 0.05, 1.0), 0.95);
  assert.equal(applyConfidenceBoost(0.98, 0.05, 1.0), 1.0);
  assert.equal(applyConfidenceBoost(0.9), 0.95); // 默认 boost 0.05 / max 1.0
});

test('回冲非法输入不炸：缺省按 0 起步', () => {
  assert.equal(applyConfidenceBoost(undefined, 0.05, 1.0), 0.05);
  assert.equal(applyConfidenceBoost('x', 0.05, 1.0), 0.05);
});

// ── 配置收口（白名单 + 默认关） ────────────────────────
test('normalizeMetacognition({}) 默认关 + 大纲默认值', () => {
  const c = normalizeMetacognition({});
  assert.equal(c.enabled, false);
  assert.deepEqual(c.sourceConf, DEFAULT_SOURCE_CONF);
  assert.equal(c.confBoost, 0.05);
  assert.equal(c.confMax, 1.0);
});

test('只有显式 enabled:true 才开（字符串不认）', () => {
  assert.equal(normalizeMetacognition({ enabled: true }).enabled, true);
  assert.equal(normalizeMetacognition({ enabled: 'true' }).enabled, false);
  assert.equal(normalizeMetacognition(null).enabled, false);
});

test('sourceConf 单键覆盖 + 其余兜底 + 越界钳制', () => {
  const c = normalizeMetacognition({ sourceConf: { social: 0.5, experience: 9 } });
  assert.equal(c.sourceConf.social, 0.5);
  assert.equal(c.sourceConf.experience, 1); // 越界钳到 1
  assert.equal(c.sourceConf.inference, 0.6); // 未覆盖，走 v19 默认（推断 0.6）
});

test('confBoost / confMax 数值收口', () => {
  assert.equal(normalizeMetacognition({ confBoost: 0.2, confMax: 0.9 }).confBoost, 0.2);
  assert.equal(normalizeMetacognition({ confBoost: 0.2, confMax: 0.9 }).confMax, 0.9);
  assert.equal(normalizeMetacognition({ confBoost: 2 }).confBoost, 1); // 越界钳
  assert.equal(normalizeMetacognition({ confBoost: 'x' }).confBoost, 0.05); // 非法回退
});
