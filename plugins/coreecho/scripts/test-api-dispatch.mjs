import assert from 'node:assert/strict';
import { createApiDispatcher } from '../lib/api-dispatch.js';

const calls = [];
const errors = [];
const handlers = new Proxy({}, { get: (_target, name) => async (...args) => calls.push({ name, args }) });
const dispatch = createApiDispatcher({
  apiPrefix: '/dsh-coreecho/api',
  handlers,
  json: (res, status, body) => errors.push({ res, status, body }),
});
const req = (url, method = 'GET') => ({ url, method });
const res = {};

for (const [path, expected] of [
  ['/overview', 'overview'], ['/memory-card/full', 'memoryCardFull'], ['/memory-card', 'memoryCard'],
  // 陈旧钉修正（2026-12-01 砍链收尾顺带）：/snowluma/* 两条早已随 QQ 详设迁到
  // extensions/qq/index.js 的 ROUTES（api.registerApi 直挂宿主路由），不走 dispatcher。
  // 主检出 dev 上这两条同样红（本次核对过），属于历史搬迁没同步本表，不是 dispatcher 的回归。
  ['/purpose/state', 'purpose'], ['/purposeful', 'purpose'], ['/voice/packs', 'voice'],
  // /bili/notify 同 snowluma：已迁 extensions/bili/index.js ROUTES，直挂宿主，不走 dispatcher。
  ['/dsh/repair', 'dshRepair'],
]) {
  await dispatch(req(`/dsh-coreecho/api${path}`), res);
  assert.equal(calls.at(-1).name, expected, `${path} dispatches to ${expected}`);
  assert.equal(calls.at(-1).args[0].method, 'GET');
  assert.equal(calls.at(-1).args[1], res);
  assert.equal(calls.at(-1).args[2].pathname, `/dsh-coreecho/api${path}`);
}

await dispatch(req('/dsh-coreecho/api/unknown'), res);
assert.equal(errors.at(-1).status, 404);
assert.deepEqual(errors.at(-1).body, { ok: false, error: '未知接口：/dsh-coreecho/api/unknown' });
assert.equal(calls.length, 7, 'unknown paths do not invoke handlers');

// 2026-11-25：桌宠板块已拆除，/pet 不再有任何处理器（应落 404，而不是转给别的前缀）。
await dispatch(req('/dsh-coreecho/api/pet/status'), res);
assert.equal(errors.at(-1).status, 404);
assert.equal(calls.length, 7, '/pet 不再触发处理器');
console.log('api-dispatch tests OK');
