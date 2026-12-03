import { test } from 'node:test';
import assert from 'node:assert/strict';
import { securityDecision, recordVisible } from '../src/security-gate.js';
import { resolveScene } from '../src/scene.js';

test('私聊 + 主人 → private，可记敏感', () => {
  const d = securityDecision({ scene: resolveScene({ key: 'private:1' }), isOwner: true });
  assert.equal(d.privacy, 'private');
  assert.equal(d.allowSensitive, true);
});

test('群聊 + 群友 → 不可记敏感', () => {
  const d = securityDecision({ scene: resolveScene({ key: 'group:1' }), isOwner: false, relationTier: 0 });
  assert.equal(d.privacy, 'semi-public');
  assert.equal(d.allowSensitive, false);
});

test('私密记录只在私密场景可见', () => {
  const priv = securityDecision({ scene: resolveScene({ key: 'private:1' }), isOwner: true });
  const group = securityDecision({ scene: resolveScene({ key: 'group:1' }), isOwner: false });
  const rec = { private: true, scope: 'private' };
  assert.equal(recordVisible(rec, priv), true);
  assert.equal(recordVisible(rec, group), false);
});
