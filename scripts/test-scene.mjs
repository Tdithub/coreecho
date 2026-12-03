import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveScene, scenePrivacyRank, sceneVisible, SCENE_PRIVACY } from '../src/scene.js';

test('场景解析：key/平台/私聊 → 场景对象', () => {
  assert.equal(resolveScene({ key: 'private:123' }).venue, 'qq-private');
  assert.equal(resolveScene({ key: 'group:456' }).venue, 'qq-group');
  assert.equal(resolveScene({ platform: 'bili' }).venue, 'bili');
  assert.equal(resolveScene({ platform: 'pet' }).venue, 'pet');
  assert.equal(resolveScene({ isDesktop: true }).venue, 'desktop');
});

test('隐私档与可见性', () => {
  assert.equal(resolveScene({ key: 'group:1' }).privacy, 'semi-public');
  assert.ok(scenePrivacyRank({ privacy: 'private' }) > scenePrivacyRank({ privacy: 'public' }));
  assert.equal(sceneVisible({ private: true }, { privacy: 'private' }), true);
  assert.equal(sceneVisible({ private: true }, { privacy: 'semi-public' }), false, '私密记录不进群');
  assert.equal(SCENE_PRIVACY.pet, 'private');
});
