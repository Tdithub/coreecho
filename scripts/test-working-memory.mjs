// [localpatch:working-memory] 工作台：临时状态不落长期库，过期即弃。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WORKING_CONFIG, WORKING_KINDS, normalizeWorkingConfig, normalizeWorkingItem,
  pruneWorkingItems, collapseWorkingByKind, selectWorkingForInjection,
} from '../src/working-memory.js';

const H = 3_600_000;
const NOW = Date.parse('2026-12-10T20:00:00+08:00');
const ON = { enabled: true };

test('默认关：关着什么都不注入（灰度纪律）', () => {
  assert.equal(DEFAULT_WORKING_CONFIG.enabled, false);
  const r = selectWorkingForInjection([{ kind: 'unsaid', text: '没说的', at: NOW }]);
  assert.equal(r.text, '');
  assert.equal(r.items.length, 0);
});

test('规整：空文本拒绝；未知 kind 归 unsaid；默认 TTL 36 小时', () => {
  assert.equal(normalizeWorkingItem({ text: '  ' }, { now: NOW }).reason, 'empty');
  const ok = normalizeWorkingItem({ text: '他在说修电脑', at: NOW }, { now: NOW });
  assert.equal(ok.ok, true);
  assert.equal(ok.item.kind, 'unsaid', '未知/缺省 kind → unsaid');
  assert.equal(ok.item.expiresAt, NOW + 36 * H, '默认 36 小时过期');
  const unsaid = normalizeWorkingItem({ kind: 'unsaid', text: '那句没说出口', ttlHours: 6, at: NOW }, { now: NOW });
  assert.equal(unsaid.item.expiresAt, NOW + 6 * H, '可按条指定 TTL');
});

test('过期即弃：不归档、不留底；超量丢最旧', () => {
  const items = [
    { id: 'a', kind: 'unsaid', text: '新鲜的', at: NOW - H, expiresAt: NOW + 10 * H },
    { id: 'b', kind: 'unsaid', text: '过期的', at: NOW - 40 * H, expiresAt: NOW - 1 },
  ];
  const { kept, dropped } = pruneWorkingItems(items, { now: NOW });
  assert.deepEqual(kept.map((x) => x.id), ['a'], '过期的被丢弃');
  assert.deepEqual(dropped, [{ id: 'b', reason: 'expired' }], '丢弃要能说清为什么');
  // 超量
  const many = Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, kind: 'unsaid', text: 't', at: NOW - i * H, expiresAt: NOW + H }));
  const cap = pruneWorkingItems(many, { now: NOW, config: { maxItems: 3 } });
  assert.equal(cap.kept.length, 3);
  assert.deepEqual(cap.dropped.map((d) => d.reason), ['over-cap', 'over-cap']);
});

test('同类覆盖：同一 kind 只留最新，不攒一串过期条目', () => {
  const items = [
    { id: 'old', kind: 'unsaid', text: '刚才没说的', at: NOW - 3 * H },
    { id: 'new', kind: 'unsaid', text: '这会儿没说的', at: NOW - H },
    { id: 'p', kind: 'pending', text: '答应过要问的事', at: NOW - 2 * H },
  ];
  const out = collapseWorkingByKind(items);
  assert.equal(out.filter((x) => x.kind === 'unsaid').length, 1, '同类只留一条');
  assert.equal(out.find((x) => x.kind === 'unsaid').text, '这会儿没说的', '留最新的');
  assert.equal(out.length, 2);
});

test('注入：按种类优先级排序（没说出口 > 待接），受预算', () => {
  const items = [
    { id: 'p', kind: 'pending', text: '答应过要问的事', at: NOW - H },
    { id: 'u', kind: 'unsaid', text: '那句没说出口', at: NOW - H },
  ];
  const r = selectWorkingForInjection(items, { now: NOW, config: ON });
  const order = r.items.map((x) => x.kind);
  assert.deepEqual(order, ['unsaid', 'pending'], '按优先级排');
  assert.match(r.text, /^· 没说出口的：那句没说出口/, '第一行是没说出口的');
  assert.equal(r.block, 'working', '归独立预算档，不抢 misc');
  // 预算不足时截断（maxChars 下限是 100，所以用长文本撑满）
  const longItems = [
    { id: 'u', kind: 'unsaid', text: 'X'.repeat(60), at: NOW },
    { id: 'p', kind: 'pending', text: 'Y'.repeat(60), at: NOW },
  ];
  const tiny = selectWorkingForInjection(longItems, { now: NOW, config: { ...ON, maxChars: 100 } });
  assert.ok(tiny.chars <= 100, `预算内（${tiny.chars}）`);
  assert.equal(tiny.items.length, 1, '只放得下一条');
  assert.ok(tiny.dropped.length >= 1, '超预算的记 dropped');
});

test('工作台不产出任何 W/分层字段：它就是「不是记忆」', () => {
  const it = normalizeWorkingItem({ text: '临时', at: NOW }, { now: NOW }).item;
  for (const k of ['weight', 'stage', 'confidence', 'eValencePos', 'eValenceNeg', 'clarity']) {
    assert.equal(k in it, false, `工作台条目不该有 ${k}（那是记忆的字段）`);
  }
  assert.ok('expiresAt' in it, '它有 expiresAt —— 过期即弃，而不是衰减');
  // [2026-12-10 收窄] 只留 unsaid / pending：topic 由【刚才这一会儿】覆盖、mood 由【此刻的心气】覆盖
  assert.deepEqual(Object.keys(WORKING_KINDS).sort(), ['pending', 'unsaid']);
  assert.equal('topic' in WORKING_KINDS, false, 'topic 不在这里——否则就是两份「刚才在聊什么」');
  assert.equal('mood' in WORKING_KINDS, false, 'mood 不在这里——否则两个情绪值打架');
});

// ── [localpatch:working-from-thoughts] pendingThoughts 适配（配合 PC「不另养 state」裁决）──
test('fromPendingThoughts：透传 expiresAt、缺省补 TTL、空文本丢弃', async () => {
  const m = await import('../src/working-memory.js');
  const now = NOW;
  const items = m.fromPendingThoughts([
    { text: '刚才想说谢谢', at: now - H },
    { text: '要问他周末有空没', at: now - 2 * H, kind: 'pending', expiresAt: now + 24 * H },
    { text: '   ' },
    null,
  ], { now });
  assert.equal(items.length, 2, '空文本与 null 丢弃');
  assert.equal(items[0].kind, 'unsaid', '默认 unsaid（pendingThoughts 天然是「想说没说」）');
  assert.equal(items[0].expiresAt, now - H + 36 * H, '缺 expiresAt 时按默认 TTL 补');
  assert.equal(items[1].kind, 'pending', '可显式指定 pending');
  assert.equal(items[1].expiresAt, now + 24 * H, '桥接给的 expiresAt 原样保留（不重算）');
  // 端到端：映射后直接可注入
  const r = m.selectWorkingForInjection(items, { now, config: ON });
  assert.equal(r.items.length, 2);
  assert.match(r.text, /没说出口的：刚才想说谢谢/);
});
