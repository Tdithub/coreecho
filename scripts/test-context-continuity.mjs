import { test } from 'node:test';
import assert from 'node:assert/strict';
// [localpatch:review-wiring] 2026-12-02 W3：实体已归位 core/support/，测试直接对着实体跑（src/ 只剩 shim）。
import { createContextArchive, appendContextTurn, validateCompression, compressContext, compressContextAsync, expandContext, appendToolLedger, promptContext } from '../core/support/context-continuity.js';

test('原文可还原，摘要不是原文替代品', () => {
  let archive = createContextArchive({ sessionKey: 's1', now: 0 });
  archive = appendContextTurn(archive, { role: 'user', text: '我想修改项目', channel: 'pet' }, 1);
  archive = appendContextTurn(archive, { role: 'assistant', text: '先看目录', channel: 'pet' }, 2);
  const result = compressContext(archive, { summarize: () => ({ journal: '我正在处理一个项目', intent: '任务假设：需要检查项目', quotes: ['我想修改项目'] }) });
  assert.equal(result.status, 'ok');
  assert.equal(result.archive.journal.kind, 'compressed-self-report');
  assert.equal(expandContext(result.archive).text, 'user: 我想修改项目\nassistant: 先看目录');
  assert.match(promptContext(result.archive, { maxChars: 200 }), /最近原文/);
});

test('伪造引文被丢弃，压缩不会自动写入人格或知识', () => {
  const archive = appendContextTurn(createContextArchive(), { role: 'user', text: '真实事件' });
  const checked = validateCompression(archive, { journal: '推测', intent: '假设', quotes: ['真实事件', '模型编造的事实'] });
  assert.equal(checked.quotes.length, 1);
  assert.equal(checked.droppedQuotes, 1);
  assert.equal(checked.journal.status, 'unreviewed');
  assert.equal(checked.intent.status, 'unreviewed');
});

test('工具账本独立追加，限制输出大小', () => {
  const archive = appendToolLedger(createContextArchive(), { tool: 'read_file', result: 'x'.repeat(40000) }, 3);
  assert.equal(archive.tools.length, 1);
  assert.equal(archive.tools[0].result.length, 30000);
});

test('无模型、错误模型和空压缩均明确失败', () => {
  const archive = createContextArchive();
  assert.equal(compressContext(archive).status, 'model-unavailable');
  assert.equal(compressContext(archive, { summarize: () => { throw new Error('x'); } }).status, 'model-error');
  assert.equal(validateCompression(archive, { quotes: [] }).status, 'empty');
});

test('异步模型回调走独立入口，同步入口绝不吃 Promise', async () => {
  const archive = appendContextTurn(createContextArchive({ now: 0 }), { role: 'user', text: '我想把缓存换掉' }, 1);
  const ok = await compressContextAsync(archive, { summarize: async () => ({ journal: '在改缓存', intent: '换缓存', quotes: ['我想把缓存换掉'] }) });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.archive.intent.text, '换缓存');
  assert.equal((await compressContextAsync(archive, { summarize: async () => { throw new Error('boom'); } })).status, 'model-error');
  assert.equal((await compressContextAsync(archive)).status, 'model-unavailable');
  // 同步入口收到 async 回调时必须失败、而不是把 Promise 当提案放过——这是两个入口分开的理由。
  assert.equal(compressContext(archive, { summarize: async () => ({ journal: 'x' }) }).status, 'empty');
});
