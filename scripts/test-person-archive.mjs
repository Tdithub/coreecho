import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePersonId, pickPersonArchive, buildPersonArchive, personCardView, cognitionView } from '../src/person-archive.js';

const aliases = {
  owner: { qq: '111', bili: '222', names: ['土豆'] },
  friend: { qq: '333', names: ['老王'] },
};

test('身份归一：QQ/B站/名字都认到同一个人', () => {
  assert.equal(resolvePersonId({ qqUin: '111', aliases }), 'owner');
  assert.equal(resolvePersonId({ biliUid: '222', aliases }), 'owner');
  assert.equal(resolvePersonId({ name: '土豆', aliases }), 'owner');
  assert.equal(resolvePersonId({ name: '老王', aliases }), 'friend');
  assert.equal(resolvePersonId({ name: '陌生人', aliases }), '陌生人');
});

test('按需加载：只挑对应 personId 的档案', () => {
  const archives = { owner: { personId: 'owner' }, friend: { personId: 'friend' } };
  assert.equal(pickPersonArchive('owner', archives).personId, 'owner');
  assert.equal(pickPersonArchive('nobody', archives), null);
});

test('人物卡 / 认知卡两张视图', () => {
  const archive = buildPersonArchive({ personId: 'owner', identity: { qq: '111' }, relations: { tier: '自己人' }, cognition: { stable: ['不吃辣'] } });
  assert.equal(personCardView(archive).personId, 'owner');
  assert.equal(personCardView(archive).cognition, undefined, '人物卡视图不含认知卡');
  assert.deepEqual(cognitionView(archive), { stable: ['不吃辣'] });
});
