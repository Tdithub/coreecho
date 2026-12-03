import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, normalizeAgentConfig, DEFAULT_AGENT_CONFIG } from '../src/agent-runtime.js';

test('默认关闭：run/tool 返回 disabled，零副作用', async () => {
  const agent = createAgent({}, { complete: async () => ({ final: 'x' }) });
  assert.equal(agent.available, false);
  assert.equal((await agent.run('hi')).status, 'disabled');
  assert.equal((await agent.tool('read_file', { path: 'a' })).ok, false);
});

test('开启后 run 走完整认知 + 工具循环', async () => {
  const agent = createAgent(
    { enabled: true, workspaceRoot: '/ws' },
    { fs: { readFileSync: () => '内容' }, complete: async () => ({ final: '答案' }) },
  );
  assert.equal(agent.available, true);
  const out = await agent.run('问题', { memories: [] });
  assert.equal(out.status, 'done');
  assert.equal(out.answer, '答案');
  assert.ok(out.cognition, '有认知结果');
});

test('权限分级默认只读+写+JSON，terminal 需显式开', () => {
  assert.deepEqual(DEFAULT_AGENT_CONFIG.allowedLevels, ['read', 'write', 'json']);
  const cfg = normalizeAgentConfig({ enabled: true, allowedLevels: ['read', 'terminal'] });
  assert.deepEqual(cfg.allowedLevels, ['read', 'terminal']);
  assert.deepEqual(normalizeAgentConfig({ allowedLevels: ['nope'] }).allowedLevels, ['read'], '非法级别兜底');
});

test('workspaceRoot 越界文件工具被拒', async () => {
  const agent = createAgent({ enabled: true, workspaceRoot: '/ws' }, { fs: { readFileSync: () => 'x' } });
  const bad = await agent.tool('read_file', { path: '../etc/passwd' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /越界/);
});

test('无 complete 时 run 返回 model-unavailable', async () => {
  const agent = createAgent({ enabled: true }, {});
  assert.equal((await agent.run('hi')).status, 'model-unavailable');
});
