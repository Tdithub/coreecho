import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyUserModel, normalizeUserModel, collectSubjectSignals, buildSignalInventory, validateUserProposals, assessStability, applyUserProposals, confirmUserEntry, renderUserCard, readUserModel, writeUserModel, crossChannelCorroboration, promoteScope, DAY_MS } from '../src/user-model.js';

const now = Date.parse('2026-11-01T00:00:00Z');
function rec(id, text, opts = {}) {
  return {
    id, text, title: opts.title ?? '', tags: opts.tags ?? ['owner'], scope: opts.scope ?? 'qq',
    confidence: opts.confidence ?? 0.8, weight: opts.weight ?? 5, importance: opts.importance ?? 50,
    clarity: opts.clarity ?? 'clear', sensitive: opts.sensitive === true,
    createdAt: opts.createdAt ?? now, lastSeenAt: opts.lastSeenAt ?? opts.createdAt ?? now,
    target: opts.target, speaker: opts.speaker,
  };
}

test('跨会话收集关于主人的证据，过滤敏感与遗忘', () => {
  const records = [
    rec('a', '我喜欢喝美式', { createdAt: now - 30 * DAY_MS }),
    rec('b', '我讨厌香菜', { createdAt: now - 20 * DAY_MS }),
    rec('c', '我不吃辣', { createdAt: now - 5 * DAY_MS }),
    rec('d', '银行卡号是 1234', { sensitive: true }),
    rec('e', '已遗忘的话', { clarity: 'forgotten' }),
    rec('f', '别人说的话', { tags: ['qq:111'] }),
  ];
  const signals = collectSubjectSignals(records, 'owner');
  assert.deepEqual(signals.map((s) => s.id), ['a', 'b', 'c']);
});

test('证据库存统计跨度与重复短语', () => {
  const records = [
    rec('a', '我喜欢喝美式', { createdAt: now - 30 * DAY_MS }),
    rec('b', '我喜欢喝美式', { createdAt: now - 3 * DAY_MS }),
  ];
  const inv = buildSignalInventory(records, 'owner', now);
  assert.equal(inv.signalCount, 2);
  assert.equal(inv.spanDays, 27);
  assert.ok(inv.recurringPhrases.some((p) => p.phrase === '我喜欢喝美式' && p.count === 2));
});

test('模型提案引文必须逐字来自原文，编造被丢弃', () => {
  const signals = collectSubjectSignals([rec('a', '我喜欢喝美式')], 'owner');
  const proposal = {
    entries: [
      { id: 'p1', kind: 'preference', label: '喜欢美式', statement: '偏好美式咖啡', evidenceIds: ['a'], quote: '我喜欢喝美式' },
      { id: 'p2', kind: 'preference', label: '喜欢茶', statement: '偏好茶', evidenceIds: ['a'], quote: '我喜欢喝茶' },
    ],
    tensions: [],
  };
  const checked = validateUserProposals(null, signals, proposal);
  assert.equal(checked.entries.length, 1);
  assert.equal(checked.entries[0].status, 'hypothesis');
  assert.equal(checked.rejected, 1);
});

test('稳定评级需要多次、跨天、够置信', () => {
  const records = [
    rec('a', '我喜欢喝美式', { createdAt: now - 30 * DAY_MS }),
    rec('b', '我喜欢喝美式', { createdAt: now - 3 * DAY_MS }),
  ];
  const signals = collectSubjectSignals(records, 'owner');
  const entry = { id: 'p1', kind: 'preference', label: '喜欢美式', statement: '', evidenceIds: ['a', 'b'], confidence: 0.8, scope: 'shared' };
  assert.equal(assessStability(entry, signals, now).status, 'stable');
  const recent = assessStability({ ...entry, evidenceIds: ['b'] }, signals, now);
  assert.equal(recent.status, 'recent');
});

test('假设需显式确认才升级为稳定/近期', () => {
  const model = emptyUserModel({ id: 'owner' });
  const proposal = { entries: [{ id: 'p1', kind: 'preference', label: '喜欢美式', statement: '', evidenceIds: ['a', 'b'], quote: '我喜欢喝美式', confidence: 0.8, scope: 'shared' }], tensions: [] };
  const applied = applyUserProposals(model, proposal);
  assert.equal(applied.entries[0].status, 'hypothesis');
  const notConfirmed = confirmUserEntry(applied, 'p1', { confirmed: false });
  assert.equal(notConfirmed.applied, false);
  const records = [rec('a', '我喜欢喝美式', { createdAt: now - 30 * DAY_MS }), rec('b', '我喜欢喝美式', { createdAt: now - 3 * DAY_MS })];
  const confirmed = confirmUserEntry(applied, 'p1', { confirmed: true, signals: collectSubjectSignals(records, 'owner'), now });
  assert.equal(confirmed.applied, true);
  assert.equal(confirmed.model.entries[0].status, 'stable');
});

test('读写原子持久化，读不到返回空卡', () => {
  const store = new Map();
  const fsMod = {
    readFileSync: (f) => { if (!store.has(f)) throw new Error('ENOENT'); return store.get(f); },
    writeFileSync: (f, d) => store.set(f, d),
    renameSync: (from, to) => { store.set(to, store.get(from)); store.delete(from); },
    unlinkSync: (f) => store.delete(f),
  };
  const model = normalizeUserModel({ subject: { id: 'owner' }, entries: [{ id: 'p1', kind: 'preference', label: '喜欢美式', status: 'stable', confidence: 0.8, evidenceIds: ['a'], scope: 'shared' }], tensions: [] });
  assert.equal(writeUserModel('/x/user-model.json', model, fsMod).ok, true);
  const loaded = readUserModel('/x/user-model.json', fsMod);
  assert.equal(loaded.entries[0].label, '喜欢美式');
  assert.equal(readUserModel('/x/nope.json', fsMod).entries.length, 0);
});

test('范围提升需显式确认且非敏感，否则不自动外扩', () => {
  const model = normalizeUserModel({ subject: { id: 'owner' }, entries: [{ id: 'p1', kind: 'preference', label: '私聊偏好', status: 'stable', confidence: 0.8, evidenceIds: ['a'], scope: 'qq' }], tensions: [] });
  assert.equal(promoteScope(model, 'p1', { to: 'shared' }).applied, false, '未确认不提升');
  assert.equal(promoteScope(model, 'p1', { to: 'shared', confirmed: true }).applied, false, '未确认非敏感不提升');
  const ok = promoteScope(model, 'p1', { to: 'shared', confirmed: true, nonSensitive: true });
  assert.equal(ok.applied, true);
  assert.equal(ok.model.entries[0].scope, 'shared');
  // 提升后 B站也可见
  assert.ok(renderUserCard(ok.model, { scope: 'bili' }).includes('私聊偏好'));
});

test('跨渠道印证只建议提升，不自动改范围', () => {
  const signals = [
    { id: 'a', scope: 'qq', confidence: 0.8, createdAt: 1, lastSeenAt: 1, text: 'a', title: 'a', quote: 'a', weight: 1, importance: 1, tags: [] },
    { id: 'b', scope: 'bili', confidence: 0.8, createdAt: 2, lastSeenAt: 2, text: 'b', title: 'b', quote: 'b', weight: 1, importance: 1, tags: [] },
  ];
  const model = normalizeUserModel({ subject: { id: 'owner' }, entries: [{ id: 'p1', kind: 'preference', label: '喜欢美式', status: 'stable', confidence: 0.8, evidenceIds: ['a', 'b'], scope: 'qq' }], tensions: [] });
  const sug = crossChannelCorroboration(model, signals);
  assert.equal(sug.length, 1);
  assert.deepEqual(sug[0].channels.sort(), ['bili', 'qq']);
  assert.equal(model.entries[0].scope, 'qq', '只建议，不自动改');
});

test('渲染按渠道过滤，稳定排前', () => {
  const model = normalizeUserModel({
    subject: { id: 'owner' },
    entries: [
      { id: 'x', kind: 'preference', label: 'B站公开偏好', scope: 'bili', status: 'stable', confidence: 0.9 },
      { id: 'y', kind: 'preference', label: '私聊偏好', scope: 'qq', status: 'stable', confidence: 0.8 },
    ],
    tensions: [],
  });
  const qq = renderUserCard(model, { scope: 'qq' });
  assert.ok(qq.includes('私聊偏好'));
  assert.ok(!qq.includes('B站公开偏好'));
});
