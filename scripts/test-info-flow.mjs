import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInfoFlow, sceneToolPolicy, filterToolsByScene, toolsForScene } from '../src/info-flow.js';

test('信息流解析：场景 + 人格场景 + 安全 + 时间', () => {
  const f = resolveInfoFlow({ key: 'private:123', platform: 'qq', message: '在吗', now: 1700000000000, isOwner: true, relationTier: 4, source: 'qq' });
  assert.equal(f.scene.venue, 'qq-private');
  assert.equal(f.personaScene, 'qq-private');
  assert.equal(f.decision.allowSensitive, true);
  assert.equal(f.time, 1700000000000);
  assert.equal(f.message, '在吗');

  const g = resolveInfoFlow({ key: 'group:456', platform: 'qq' });
  assert.equal(g.scene.venue, 'qq-group');
  assert.equal(g.personaScene, 'qq-group');
  assert.equal(g.decision.privacy, 'semi-public');
});

test('场景 → 工具策略：群聊只 qq+通用，B站只 bili+通用，桌宠全开', () => {
  const group = sceneToolPolicy({ venue: 'qq-group' });
  assert.equal(group({ category: 'qq' }), true);
  assert.equal(group({ category: 'generic' }), true);
  assert.equal(group({ category: 'bili' }), false, '群聊不能用 B站工具');

  const bili = sceneToolPolicy({ venue: 'bili' });
  assert.equal(bili({ category: 'bili' }), true);
  assert.equal(bili({ category: 'qq' }), false, 'B站不能用 QQ 工具');

  const pet = sceneToolPolicy({ venue: 'pet' });
  assert.equal(pet({ category: 'cua' }), true, '桌宠全开');

  const priv = sceneToolPolicy({ venue: 'qq-private' });
  assert.equal(priv({ category: 'search' }), true);
  assert.equal(priv({ category: 'bili' }), false, '私聊不能用 B站工具');
});

test('按场景过滤工具列表：群聊只留 qq+通用，其余进 denied', () => {
  const tools = [
    { name: 'qq_send_message', category: 'qq' },
    { name: 'read_file', category: 'generic' },
    { name: 'bili_comment', category: 'bili' },
    { name: 'web_search', category: 'search' },
  ];
  const out = filterToolsByScene({ venue: 'qq-group' }, tools);
  assert.deepEqual(out.allowed.map((t) => t.name).sort(), ['qq_send_message', 'read_file']);
  assert.deepEqual(out.denied.map((t) => t.name), ['bili_comment', 'web_search']);
});

test('toolsForScene 一键返回允许的工具名数组', () => {
  const names = toolsForScene({ venue: 'qq-group' }, ['qq_send_message', 'bili_comment', 'read_file']);
  assert.deepEqual(names.sort(), ['qq_send_message', 'read_file']);
});
