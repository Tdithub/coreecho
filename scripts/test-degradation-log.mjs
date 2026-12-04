import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordDegradation, recentDegradations, resolveDegradationPath } from '../src/degradation-log.js';
import { planDescribeCandidates } from '../src/vision-providers.js';

function memFs() {
  const store = new Map();
  return {
    store,
    fs: {
      readFileSync: (f) => { if (!store.has(f)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return store.get(f); },
      writeFileSync: (f, d) => store.set(f, d),
      appendFileSync: (f, d) => store.set(f, (store.get(f) ?? '') + d),
      mkdirSync: () => {},
    },
  };
}

test('降级日志：记一笔 + 读回', () => {
  const { fs } = memFs();
  const dir = '/state';
  assert.equal(recordDegradation(dir, { kind: 'embedding-fallback-ollama', detail: '云端不可用' }, fs, 1700000000000).ok, true);
  const out = recentDegradations(dir, fs, { limit: 10 });
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].kind, 'embedding-fallback-ollama');
  assert.equal(recentDegradations('/nope', fs, { limit: 10 }).events.length, 0, '文件不存在返回空');
});

test('看图目标不可用 → 触发降级回调（不再静默）', () => {
  const degradations = [];
  const providers = [
    {
      id: 'p1', baseURL: 'https://x/v1', apiKeyEnv: 'K1',
      models: [{ id: 'text-only', image: false }], // preferred 不是看图模型
    },
    {
      id: 'p2', baseURL: 'https://y/v1', apiKeyEnv: 'K2',
      models: [{ id: 'vision', image: true }],
    },
  ];
  planDescribeCandidates({
    providers,
    preferred: { provider: 'p1', model: 'text-only' },
    credentialValue: () => 'key',
    onDegradation: (e) => degradations.push(e),
  });
  assert.equal(degradations.length, 1, 'preferred 不可用应记降级');
  assert.equal(degradations[0].kind, 'vision-follows-conversation-model');
});

test('看图目标可用 → 不记降级', () => {
  const degradations = [];
  const providers = [
    { id: 'p1', baseURL: 'https://x/v1', apiKeyEnv: 'K1', models: [{ id: 'vision', image: true }] },
  ];
  planDescribeCandidates({
    providers,
    preferred: { provider: 'p1', model: 'vision' },
    credentialValue: () => 'key',
    onDegradation: (e) => degradations.push(e),
  });
  assert.equal(degradations.length, 0);
});
