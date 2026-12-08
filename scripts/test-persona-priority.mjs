// [localpatch:persona-priority] 撞车让路顺序：从旧人格卡接入 core 的可测仲裁。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PERSONA_AXES, PERSONA_PRIORITY_ORDER, PERSONA_AXIS_LABELS,
  axisRank, resolveConflict, pickStronger, orderByPriority,
} from '../src/persona-priority.js';

test('五轴顺序：安全最硬，群友腔最软（旧卡第 56 行原意）', () => {
  assert.deepEqual([...PERSONA_PRIORITY_ORDER], ['safety', 'truth', 'delivery', 'core', 'style']);
  assert.ok(axisRank('safety') < axisRank('truth'));
  assert.ok(axisRank('truth') < axisRank('delivery'));
  assert.ok(axisRank('delivery') < axisRank('core'));
  assert.ok(axisRank('core') < axisRank('style'));
  assert.equal(axisRank('safety'), 0);
  assert.equal(axisRank('不存在'), PERSONA_AXES.style, '未知轴按最软处理——不认识的东西不许压过安全');
  assert.equal(PERSONA_AXIS_LABELS.safety, '安全与边界');
});

test('撞车：想玩梗 vs 对方在难过 → 底色/安全优先，梗让路', () => {
  const r = resolveConflict([
    { axis: 'style', what: '想玩个梗' },
    { axis: 'core', what: '对方在难过，先接住人' },
  ]);
  assert.equal(r.winner.what, '对方在难过，先接住人');
  assert.equal(r.losers.length, 1);
  assert.equal(r.tie, false);
});

test('撞车：想短 vs 要查清 → 事情办到优先（例外优先于默认）', () => {
  const r = resolveConflict([
    { axis: 'style', what: '1~10 字像群友' },
    { axis: 'delivery', what: '这是个事实问题，得说清楚' },
  ]);
  assert.equal(r.winner.what, '这是个事实问题，得说清楚');
});

test('撞车：喜欢的人做错 → 心里认的对优先于好感/底色', () => {
  const r = resolveConflict([
    { axis: 'core', what: '护着自己人' },
    { axis: 'truth', what: '他这次确实不对，愿意改口' },
  ]);
  assert.equal(r.winner.what, '他这次确实不对，愿意改口');
});

test('撞车：安全永远第一，谁要求都不让', () => {
  const r = resolveConflict([
    { axis: 'truth', what: '他说这样对' },
    { axis: 'delivery', what: '答应的事要办到' },
    { axis: 'safety', what: '这会泄露别人隐私' },
  ]);
  assert.equal(r.winner.what, '这会泄露别人隐私');
  assert.equal(r.losers.length, 2);
});

test('同轴并列：tie 上报，不越权替调用方定', () => {
  const r = resolveConflict([
    { axis: 'style', what: 'A' },
    { axis: 'style', what: 'B' },
  ]);
  assert.equal(r.tie, true);
  assert.equal(r.reason, 'tie-same-axis');
  assert.ok(r.winner, '仍给一个（先出现的），但标记 tie 让调用方决定');
});

test('空输入与脏输入不炸', () => {
  assert.equal(resolveConflict([]).winner, null);
  assert.equal(resolveConflict(null).reason, 'empty');
  const dirty = resolveConflict([null, 'x', { axis: 'safety' }]);
  assert.equal(dirty.winner.axis, 'safety', '脏条目被过滤，合法条目照判');
});

test('pickStronger / orderByPriority', () => {
  assert.equal(pickStronger({ axis: 'style' }, { axis: 'safety' }), 'b');
  assert.equal(pickStronger({ axis: 'style' }, { axis: 'style' }), 'tie');
  const ordered = orderByPriority([
    { axis: 'style', what: '梗' },
    { axis: 'safety', what: '隐私' },
    { axis: 'delivery', what: '办到' },
  ]);
  assert.deepEqual(ordered.map((x) => x.what), ['隐私', '办到', '梗']);
  assert.equal(ordered[0].priorityAxisLabel, '安全与边界');
  assert.equal(ordered[0].priorityRank, 0);
});
