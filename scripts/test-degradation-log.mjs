import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordDegradation, recentDegradations, resolveDegradationPath, DEGRADATION_KINDS } from '../src/degradation-log.js';
import { HIGH_RISK_KINDS, countHighRisk } from '../src/emergency-switch.js';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';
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

test('降级账本与安全总闸共用一本账：高危 kind 必须被 countHighRisk 认到', () => {
  // 回归点：DEGRADATION_KINDS 里原来只有 4 个「软降级」类别，HIGH_RISK_KINDS 的
  // oom/sensitive-leak/crash-loop 根本没登记 —— recordDegradation 虽然不校验 kind，
  // 但读取端与文档都以为账本里只会有那 4 类，接线时很容易写成「不在清单就不记」。
  for (const kind of HIGH_RISK_KINDS) {
    assert.ok(DEGRADATION_KINDS.includes(kind), `${kind} 必须登记在 DEGRADATION_KINDS`);
  }
  const { fs } = memFs();
  const dir = '/state';
  const now = 1700000000000;
  for (const kind of HIGH_RISK_KINDS) recordDegradation(dir, { kind, detail: 'x' }, fs, now);
  const { events } = recentDegradations(dir, fs, { limit: 10 });
  assert.equal(events.length, HIGH_RISK_KINDS.length);
  // 落盘是 ISO 字符串，读回来直接喂 countHighRisk 必须数得出来（曾经的静默 0 坑）
  assert.equal(countHighRisk(events, { windowMs: 3600 * 1000, now }), HIGH_RISK_KINDS.length);
});

test('桥接降级记账：写进 COREECHO_DIR、同 kind 限速、详情脱敏', async () => {
  const h = await bridgeHarness();
  try {
    // 第一次记成功；紧接着同 kind 再记被限速挡掉（上游 catch 每轮都踩，不限速会把账本刷爆）
    assert.equal(h.noteDegradation('oom', 'rss=99999MB'), true);
    assert.equal(h.noteDegradation('oom', 'rss=99999MB'), false);
    // 不同 kind 不受影响
    assert.equal(h.noteDegradation('crash-loop', 'uncaughtException: boom', 0), true);
    // 敏感内容不能原样落盘（detail 会走 redactSensitiveText）
    assert.equal(h.noteDegradation('sensitive-leak', 'key=private:123 token=sk-abcdefghijklmnopqrstuvwxyz012345', 0), true);

    const file = path.join(h.temp, 'dsh', 'coreecho', 'degradation-log.jsonl');
    const raw = fs.readFileSync(file, 'utf8');
    const events = raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(events.length, 3, `应当正好 3 条，实际 ${events.length}`);
    assert.deepEqual(events.map((e) => e.kind), ['oom', 'crash-loop', 'sensitive-leak']);
    // 账本落在插件读得到的那一处（<DSH_HOME>/coreecho），不是 bridge 自己的 STATE_DIR
    assert.match(file, /[\\/]dsh[\\/]coreecho[\\/]degradation-log\.jsonl$/);
    assert.equal(events.some((e) => raw.includes('sk-abcdefghijklmnopqrstuvwxyz012345')), false, '密钥不得原样落盘');
    // at 是 ISO 字符串（bridge 与插件共用的约定），且窗口内数得到
    assert.equal(new Date(events[0].at).getTime() > 0, true);
    assert.equal(countHighRisk(events, { windowMs: 3600 * 1000, now: Date.now() }), 3);
  } finally { await h.close(); }
});
