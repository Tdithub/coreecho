#!/usr/bin/env node
/**
 * 召回评测集自身的测试（P1）。
 *
 * 测两件事：
 *   ① 评测代码本身对（桩向量确定性、索引形状、case 校验的报错文案、指标算术、报告格式）；
 *   ② 评测集本身对（scripts/fixtures/recall-cases.jsonl 全过，且指标钉死在快照上——
 *      以后谁动了打分/过滤/分节逻辑，这里会先红，而不是等线上记忆悄悄变味）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_RECALL_K,
  STUB_EMBED_DIM,
  buildIndexFromDocs,
  formatRecallReport,
  parseRecallCases,
  recallTokens,
  runRecallEval,
  runCardCase,
  runFullCase,
  runVectorCase,
  stubEmbed,
  summarizeRecall,
  validateRecallCase,
} from './lib/recall-eval.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'recall-cases.jsonl');
const NOW = Date.parse('2026-11-18T12:00:00+08:00');

function norm(vec) {
  return Math.sqrt(vec.reduce((sum, value) => sum + value * value, 0));
}

test('桩向量：确定、归一、维度对', () => {
  const a = stubEmbed('土豆说想换浅烘的耶加雪菲豆子');
  const b = stubEmbed('土豆说想换浅烘的耶加雪菲豆子');
  const c = stubEmbed('今天下雨了记得收衣服');
  assert.deepEqual(a, b, '同样文本必须得到同样的向量（评测要可复现）');
  assert.equal(a.length, STUB_EMBED_DIM);
  assert.ok(Math.abs(norm(a) - 1) < 1e-9, `L2 归一化：${norm(a)}`);
  assert.notDeepEqual(a, c);
  // 重合词多的两段文本，余弦（=点积，因为都归一化了）应该更高
  const query = stubEmbed('浅烘耶加雪菲');
  const dot = (x, y) => x.reduce((sum, value, i) => sum + value * y[i], 0);
  assert.ok(dot(query, a) > dot(query, c), '重合词多的余弦更高，否则排序口粮是假的');
  assert.equal(stubEmbed('', { dim: 8 }).length, 8);
  assert.equal(stubEmbed('', { dim: 8 })[0], 1, '空文本兜底成单点，不能全零（归一化会炸）');
});

test('切词口径与向量记忆一致：中文二字词 + 英文数字整词', () => {
  assert.deepEqual(recallTokens('浅烘耶加'), ['浅烘', '烘耶', '耶加']);
  assert.deepEqual(recallTokens('cat food 123'), ['cat', 'food', '123']);
  assert.deepEqual(recallTokens('！！！'), []);
});

test('buildIndexFromDocs：形状与 readVectorIndex 一致，向量是 Float32Array', () => {
  const index = buildIndexFromDocs([
    { id: 'a', text: '甲甲甲', importance: 70, createdAt: '2026-11-01T00:00:00+08:00' },
    { id: 'b', text: '乙乙乙' },
  ], { dim: 16, now: NOW });
  assert.equal(index.manifest.dimension, 16);
  assert.equal(index.manifest.count, 2);
  assert.equal(index.manifest.entries[0].id, 'a');
  assert.equal(index.manifest.entries[1].offset, 1, 'offset 必须等于下标（rankVectorMemories 用它取向量）');
  assert.equal(index.manifest.entries[0].importance, 70);
  assert.equal(index.manifest.entries[1].importance, 50, '没写重要度就用默认 50');
  assert.ok(index.vectors instanceof Float32Array);
  assert.equal(index.vectors.length, 2 * 16);
  assert.equal(index.manifest.entries[0].sensitive, false);
});

test('case 校验：坏 case 的报错必须指到行、指到字段', () => {
  const plain = validateRecallCase({ id: 'x', surface: 'vector', query: 'q', docs: [{ id: 'd1', text: 't' }] });
  assert.ok(plain.case, plain.error?.message);
  assert.equal(plain.case.k, DEFAULT_RECALL_K);

  const cases = [
    [{ surface: 'vector' }, /缺 id/],
    [{ id: 'x', surface: 'nope' }, /surface 只能是/],
    [{ id: 'x', surface: 'vector', docs: [{ id: 'd1', text: 't' }] }, /需要非空 query/],
    [{ id: 'x', surface: 'vector', query: 'q', docs: [] }, /至少一条素材/],
    [{ id: 'x', surface: 'vector', query: 'q', docs: [{ id: '', text: 't' }] }, /缺 id/],
    [{ id: 'x', surface: 'vector', query: 'q', docs: [{ id: 'd1', text: '' }] }, /缺 text/],
    [{ id: 'x', surface: 'vector', query: 'q', docs: [{ id: 'd1', text: 't' }], expect: ['nope'] }, /不在 docs 的 id 里/],
    [{ id: 'x', surface: 'vector', query: 'q', docs: [{ id: 'd1', text: 't' }], forbid: ['nope'] }, /forbid 里的 "nope"/],
    [{ id: 'x', surface: 'full', query: 'q', docs: [{ id: 'd1', text: 't' }, { id: 'd2', text: 't' }], k: 1, expect: ['d1', 'd2'] }, /超过 k=1/],
    [{ id: 'x', surface: 'card', card: { records: [] } }, /card.records/],
  ];
  for (const [raw, pattern] of cases) {
    const { error, case: item } = validateRecallCase(raw, { line: 7 });
    assert.ok(error, `应该报错：${JSON.stringify(raw)}`);
    assert.equal(item, undefined);
    assert.match(error.message, pattern);
    assert.match(error.message, /第 7 行/, '报错必须带行号，否则评测集大了没法找');
  }
});

test('parseRecallCases：跳过空行与注释，逐行报错不整份作废', () => {
  const text = [
    '// 这是注释',
    '',
    '{"id":"ok","surface":"vector","query":"q","docs":[{"id":"d1","text":"t"}]}',
    '{不是 JSON}',
    '{"id":"bad","surface":"vector","query":"q","docs":[]}',
  ].join('\n');
  const { cases, errors } = parseRecallCases(text);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].id, 'ok');
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /第 4 行.*不是合法 JSON/);
  assert.match(errors[1].message, /第 5 行.*至少一条素材/);
  assert.deepEqual(parseRecallCases('').cases, []);
});

test('vector：sensitive 被挡、阈值挡掉、去重留高分', () => {
  const base = { surface: 'vector', k: 3, expect: [], forbid: [], platform: 'qq', config: {} };
  const only = runVectorCase({
    ...base,
    query: '土豆的身份证号',
    docs: [{ id: 'sec', text: '土豆的身份证号是 110101199901011234', sensitive: true, importance: 90, createdAt: '2026-11-17T00:00:00+08:00' }],
  }, { now: NOW });
  assert.equal(only.pass, true);
  assert.deepEqual(only.top, [], 'sensitive 一条都不该浮上来');

  const dup = runVectorCase({
    ...base,
    expect: ['dup-a'],
    query: '周末去爬山看日出',
    docs: [
      { id: 'dup-a', text: '周末去爬山看日出，五点出门', importance: 90, createdAt: '2026-11-16T00:00:00+08:00' },
      { id: 'dup-b', text: '周末去爬山看日出，五点出门', importance: 30, createdAt: '2026-11-01T00:00:00+08:00' },
    ],
  }, { now: NOW });
  assert.equal(dup.pass, true, dup.detail);
  assert.equal(dup.rank, 1);
  assert.deepEqual(dup.top.map((row) => row.id), ['dup-a'], '同文本只留分高的那条');
});

test('full：临时目录造档案、跑完不留垃圾，空 query 走时间兜底', () => {
  const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('recall-full-'));
  const result = runFullCase({
    id: 'f', surface: 'full', k: 1, expect: ['newest'], forbid: ['oldest'], query: '',
    docs: [
      { id: 'oldest', text: '很久以前', createdAt: '2026-01-01T00:00:00+08:00' },
      { id: 'newest', text: '昨天的事', createdAt: '2026-11-17T00:00:00+08:00' },
    ],
  }, { now: NOW });
  assert.equal(result.pass, true, result.detail);
  assert.equal(result.rank, 1, '空 query 从档案尾部往回读，最新的排第一');
  const after = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('recall-full-'));
  assert.equal(after.length, before.length, '跑完必须删掉临时目录');
});

test('card：敏感只在「管理员看的完整卡」里出现；qq/bili 两版都没有', () => {
  const records = [{
    id: 'sec', text: '土豆的银行密码别外传', platform: 'qq', scope: 'qq', sensitive: true, importance: 99,
    createdAt: '2026-11-12T00:00:00+08:00',
  }];
  const build = (platform, expect, forbid) => runCardCase({
    id: `c-${platform}`, surface: 'card', k: 5, expect, forbid, platform, card: { records },
  }, { now: NOW });
  // 注入版（qq）：这块卡里一条都不该有 → expect 空 + 禁项兜住
  const qq = build('qq', [], ['银行密码']);
  assert.equal(qq.pass, true, qq.detail);
  assert.equal(qq.rank, 0, 'qq 版不该有它');
  assert.equal(qq.chars, 0, '一条都没有时整块卡就是空串（连标题都不塞）');
  // 完整卡（all）：管理员要看得见
  const all = build('all', ['银行密码'], []);
  assert.equal(all.pass, true, all.detail);
  assert.equal(all.rank, 1, 'all（完整卡）该有它——管理员要看得见');
  assert.deepEqual(all.forbidden, []);
  // 禁项是真的逐字查整块文本（把 expect 故意写成禁项，验证禁项检查不是摆设）
  const guard = build('all', ['银行密码'], ['银行密码']);
  assert.equal(guard.pass, false);
  assert.deepEqual(guard.forbidden, ['银行密码']);
});

test('card：rank 只数记忆行，表头与分节标题不算', () => {
  const result = runCardCase({
    id: 'c', surface: 'card', k: 1, expect: ['第一件记住的事'], forbid: [], platform: 'qq',
    card: {
      records: [
        { id: 'a', text: '她永远记得第一件记住的事', platform: 'qq', scope: 'qq', pinned: true, importance: 20, createdAt: '2025-01-01T00:00:00+08:00' },
        { id: 'b', text: '今天吃了火锅', platform: 'qq', scope: 'qq', importance: 95, createdAt: '2026-11-18T08:00:00+08:00' },
      ],
    },
  }, { now: NOW });
  assert.equal(result.rank, 1, '置顶那条是第一条记忆行（表头不该占 rank）');
  assert.equal(result.pass, true, result.detail);
});

test('指标算术：hit@1 / hit@3 / hit@k / MRR / 护栏分开算', () => {
  const metrics = summarizeRecall([
    { id: 'a', surface: 'vector', k: 4, pass: true, rank: 1, mrr: 1, scored: true },
    { id: 'b', surface: 'vector', k: 4, pass: true, rank: 2, mrr: 0.5, scored: true },
    { id: 'c', surface: 'vector', k: 4, pass: false, rank: 0, mrr: 0, scored: true },
    { id: 'd', surface: 'vector', k: 4, pass: true, rank: 0, mrr: 0, scored: false },
    { id: 'e', surface: 'vector', k: 4, pass: false, rank: 0, mrr: 0, scored: false },
  ]);
  assert.equal(metrics.length, 1);
  const row = metrics[0];
  assert.equal(row.cases, 5);
  assert.equal(row.passed, 3);
  assert.equal(row.scored, 3);
  assert.equal(row.guards, 2);
  assert.equal(row.guardPassed, 1);
  assert.ok(Math.abs(row.hitAt1 - 1 / 3) < 1e-9);
  assert.equal(row.hitAt3, 2 / 3);
  assert.equal(row.hitAtK, 2 / 3);
  assert.ok(Math.abs(row.mrr - 0.5) < 1e-9);
  assert.deepEqual(row.misses, ['c']);
});

test('报告：带每表面指标，失败条目给出可行动细节', () => {
  const report = formatRecallReport({
    metrics: [{ surface: 'vector', cases: 1, passed: 0, scored: 1, guards: 0, guardPassed: 0, hitAt1: 0, hitAt3: 0, hitAtK: 0, mrr: 0, misses: ['x'] }],
    results: [{ id: 'x', surface: 'vector', k: 4, pass: false, rank: 0, expect: ['want'], top: [{ id: 'other', score: 0.5, text: '别的' }], detail: '期望的 want 没进前 4：实际 other' }],
  });
  assert.match(report, /\| vector \| 1 \| 0 \|/);
  assert.match(report, /合计：0\/1 条 case 通过，失败 1 条/);
  assert.match(report, /✗ x（vector/);
  assert.match(report, /期望的 want 没进前 4/);
});

test('评测集：13 条全过，且指标钉在快照上', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  const parsed = parseRecallCases(text);
  assert.deepEqual(parsed.errors, [], '评测集自己不能有坏行');
  assert.equal(parsed.cases.length, 13);
  assert.equal(new Set(parsed.cases.map((item) => item.id)).size, 13, 'case id 不能重复');
  const surfaces = parsed.cases.reduce((acc, item) => { acc[item.surface] = (acc[item.surface] ?? 0) + 1; return acc; }, {});
  assert.deepEqual(surfaces, { vector: 5, full: 4, card: 4 });

  const { results, metrics } = runRecallEval({ text, now: NOW, tmpRoot: os.tmpdir() });
  const failed = results.filter((row) => !row.pass);
  assert.deepEqual(failed.map((row) => `${row.id}: ${row.detail}`), [], '评测集必须全过');
  const bySurface = Object.fromEntries(metrics.map((row) => [row.surface, row]));
  assert.deepEqual(
    Object.keys(bySurface).sort(),
    ['card', 'full', 'vector'],
  );
  assert.deepEqual(
    metrics.map((row) => [row.surface, row.cases, row.passed, row.scored, row.guards, row.hitAt1, row.mrr]),
    [
      ['vector', 5, 5, 3, 2, 1, 1],
      ['full', 4, 4, 4, 0, 1, 1],
      ['card', 4, 4, 4, 0, 0.75, 0.875],
    ],
    '指标快照变了 = 打分/过滤/分节逻辑变了，必须是有意的',
  );
});

test('评测集里每条 case 都能单独跑出确定结果（跑两遍一模一样）', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  const first = runRecallEval({ text, now: NOW, tmpRoot: os.tmpdir() });
  const second = runRecallEval({ text, now: Date.now(), tmpRoot: os.tmpdir() });
  const shape = (payload) => payload.results.map((row) => `${row.id}|${row.pass}|${row.rank}|${row.top.map((hit) => hit.id).join(',')}`);
  assert.deepEqual(shape(second), shape(first), '就算传入别的 now，case 自带的 now 也要压住它（结果不能随「今天是哪天」漂）');
});
