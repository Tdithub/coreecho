import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { maintainUserModel, mergeUserModelIntoPrompt, userModelPath } from '../src/user-model-maintain.js';
import { DAY_MS } from '../src/user-model.js';

function memFs() {
  const store = new Map();
  const fsMod = {
    readFileSync: (f) => { if (!store.has(f)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return store.get(f); },
    writeFileSync: (f, d) => store.set(f, d),
    renameSync: (from, to) => { store.set(to, store.get(from)); store.delete(from); },
    unlinkSync: (f) => store.delete(f),
    existsSync: (f) => store.has(f),
  };
  return { store, fsMod };
}

const now = Date.parse('2026-12-01T00:00:00Z');
function ownerRec(id, text, createdDaysAgo) {
  return { id, text, title: '', tags: ['owner'], scope: 'qq', confidence: 0.8, weight: 5, importance: 50, clarity: 'clear', createdAt: now - createdDaysAgo * DAY_MS, lastSeenAt: now - createdDaysAgo * DAY_MS };
}

test('维护器从跨会话记忆重算用户认知卡并原子落盘', () => {
  const { store, fsMod } = memFs();
  const paths = { dir: '/x/mem', json: '/x/mem/memory-card.json', promptQq: '/x/mem/memory-card-prompt-qq.md', promptBili: '/x/mem/memory-card-prompt-bili.md' };
  // 预置一张已确认的稳定条目（跨 30 天出现 2 次）
  const prev = { version: 1, subject: { id: 'owner' }, entries: [{ id: 'p1', kind: 'preference', label: '喜欢美式', statement: '', status: 'stable', source: 'confirmed', confidence: 0.8, evidenceIds: ['a', 'b'], scope: 'global', occurrences: 2, spanDays: 27 }], tensions: [], updatedAt: '' };
  store.set(userModelPath(paths), JSON.stringify(prev));
  const card = { records: [ownerRec('a', '我喜欢喝美式', 30), ownerRec('b', '我喜欢喝美式', 3)] };
  const result = maintainUserModel({ paths, card, config: { userModel: { enabled: true } }, now, fsMod });
  assert.equal(result.ok, true);
  assert.equal(result.entries, 1);
  const saved = JSON.parse(store.get(userModelPath(paths)));
  assert.equal(saved.entries[0].status, 'stable');
  assert.ok(result.qqBlock.includes('喜欢美式'));
  assert.ok(result.biliBlock.includes('喜欢美式'));
});

test('假设条目不自动生效', () => {
  const { store, fsMod } = memFs();
  const paths = { dir: '/x/mem', promptQq: '/x/mem/p-qq.md', promptBili: '/x/mem/p-bili.md' };
  const prev = { version: 1, subject: { id: 'owner' }, entries: [{ id: 'h1', kind: 'preference', label: '可能喜欢茶', status: 'hypothesis', evidenceIds: ['a'], scope: 'global', confidence: 0.5 }], tensions: [], updatedAt: '' };
  store.set(userModelPath(paths), JSON.stringify(prev));
  const card = { records: [ownerRec('a', '今天我喝了茶', 1)] };
  const result = maintainUserModel({ paths, card, config: {}, now, fsMod });
  const saved = JSON.parse(store.get(userModelPath(paths)));
  assert.equal(saved.entries[0].status, 'hypothesis');
});

test('提示词合并幂等，重复重算不重复', () => {
  const { store, fsMod } = memFs();
  const file = '/x/mem/prompt.md';
  store.set(file, '已有的记忆\n');
  const r1 = mergeUserModelIntoPrompt(file, '- 喜欢美式（稳定）', fsMod);
  assert.equal(r1.ok, true);
  const after1 = store.get(file);
  assert.equal((after1.match(/喜欢美式/g) || []).length, 1);
  const r2 = mergeUserModelIntoPrompt(file, '- 喜欢美式（稳定）', fsMod);
  assert.equal(r2.ok, true);
  const after2 = store.get(file);
  assert.equal((after2.match(/喜欢美式/g) || []).length, 1, '重复重算不叠加');
});

test('空块清除旧标记段', () => {
  const { store, fsMod } = memFs();
  const file = '/x/mem/prompt.md';
  store.set(file, '已有记忆\n<!-- user-model:start -->\n旧内容\n<!-- user-model:end -->\n');
  mergeUserModelIntoPrompt(file, '', fsMod);
  assert.equal(store.get(file), '已有记忆\n');
});
