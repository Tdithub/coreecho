import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryOfTool, categorizeTools, toolsByCategory } from '../src/tool-registry.js';
import { filterToolsByScene } from '../src/info-flow.js';

test('按名字推断类别：qq_/bili_/search/cua/通用', () => {
  assert.equal(categoryOfTool('qq_send_message'), 'qq');
  assert.equal(categoryOfTool('bili_comment'), 'bili');
  assert.equal(categoryOfTool('web_search'), 'search');
  assert.equal(categoryOfTool('cua_click'), 'cua');
  assert.equal(categoryOfTool('read_file'), 'generic');
});

test('categorizeTools 补 category，已有 category 不覆盖', () => {
  const out = categorizeTools([{ name: 'qq_x' }, { name: 'keep', category: 'search' }]);
  assert.equal(out[0].category, 'qq');
  assert.equal(out[1].category, 'search', '显式 category 优先');
});

test('toolsByCategory 归类', () => {
  const buckets = toolsByCategory(['qq_a', 'bili_b', 'web_search', 'read_file']);
  assert.deepEqual(buckets.qq.map((t) => t.name), ['qq_a']);
  assert.deepEqual(buckets.bili.map((t) => t.name), ['bili_b']);
  assert.deepEqual(buckets.search.map((t) => t.name), ['web_search']);
  assert.deepEqual(buckets.generic.map((t) => t.name), ['read_file']);
});

test('群聊场景按名字过滤掉 B站 工具（不再兜底成 generic）', () => {
  const out = filterToolsByScene({ venue: 'qq-group' }, ['qq_send_message', 'bili_comment', 'read_file']);
  assert.deepEqual(out.allowed.map((t) => t.name).sort(), ['qq_send_message', 'read_file']);
  assert.deepEqual(out.denied.map((t) => t.name), ['bili_comment']);
});
