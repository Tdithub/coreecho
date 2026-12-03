import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orchestrateMemory, normalizeOrchestrationConfig, securityRecordFilter } from '../src/memory-orchestration.js';

const aliases = { owner: { qq: '111', bili: '222', names: ['土豆'] } };

test('默认关：零开销返回 enabled:false', () => {
  const out = orchestrateMemory({ config: {} });
  assert.deepEqual(out, { enabled: false });
});

test('编排链：场景→人物→安全→调制→分层→归层', () => {
  const out = orchestrateMemory({
    config: { enabled: true },
    sceneInput: { key: 'private:1' },
    personInput: { qqUin: '111', aliases, isOwner: true, relationTier: 4, likingNet: 0.8 },
    records: [
      { id: 'a', weight: 3, ageDays: 1, private: true, scope: 'private' },
      { id: 'b', weight: 0.1, ageDays: 40, scope: 'qq' },
    ],
    emotion: { A: 0.2, I: 0.3, R: 0.2 },
    stable: ['人格', '图式'],
    recent: ['最近'],
  });
  assert.equal(out.enabled, true);
  assert.equal(out.scene.venue, 'qq-private');
  assert.equal(out.personId, 'owner');
  assert.equal(out.decision.allowSensitive, true);
  assert.equal(out.visible.length, 2);
  assert.ok(out.modulated.R > out.modulated.original.R, '亲近+好感高 → R 增强');
  assert.equal(out.layers.stableBlock, '人格\n\n图式');
  assert.equal(out.tiers.active.length, 1);
  assert.equal(out.tiers.archive.length, 1);
});

test('群聊 + 群友：私密记录被安全过滤掉', () => {
  const out = orchestrateMemory({
    config: { enabled: true },
    sceneInput: { key: 'group:1' },
    personInput: { isOwner: false, relationTier: 0 },
    records: [
      { id: 'priv', weight: 3, ageDays: 1, private: true, scope: 'private' },
      { id: 'pub', weight: 3, ageDays: 1, scope: 'qq' },
    ],
  });
  assert.equal(out.scene.venue, 'qq-group');
  assert.equal(out.visible.length, 1);
  assert.equal(out.visible[0].id, 'pub');
});

test('securityRecordFilter：私密记录不进公开场景（B站/群聊）', () => {
  const filter = securityRecordFilter();
  const priv = { id: 'p', private: true, scope: 'private' };
  const pet = { id: 'pet', scope: 'pet' };
  const pub = { id: 'pub', scope: 'qq' };
  assert.equal(filter(priv, { platform: 'bili' }), false, '私密不进 B站');
  assert.equal(filter(pet, { platform: 'bili' }), false, '桌宠不进 B站');
  assert.equal(filter(pub, { platform: 'bili' }), true);
  assert.equal(filter(priv, { platform: 'qq', conversationKey: 'group:1' }), false, '私密不进群聊');
  assert.equal(filter(priv, { platform: 'qq', conversationKey: 'private:1' }), true, '私密在私聊可见');
});
