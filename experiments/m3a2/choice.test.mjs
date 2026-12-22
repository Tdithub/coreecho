import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createWorld } from './world.mjs';
import f from './fixture.json' with { type: 'json' };

const denied = { ok: false, code: 'DENIED' };

async function prepare(choice) {
  const w = createWorld(f.config);
  const h = w.mount('one');
  w.issue(f.grant);
  const page = w.page('alpha');
  const j = h.begin(f.request, 'read');
  assert.equal(w.accept(j), true);
  assert.equal(w.notify(j), true);
  await j.ready;
  if (choice !== undefined) j.choose(choice);
  await j.generate(f.draft);
  return { w, j, page };
}

function checkEffects({ w, page }, expectedDeliveries, label) {
  const { saves, deliveries } = w.stats();
  assert.equal(deliveries, expectedDeliveries, label);
  assert.equal(saves, 0, label);
  assert.deepEqual(w.page('alpha'), page, label);
}

async function expectNoDelivery(ctx, label) {
  checkEffects(ctx, 0, label);
  assert.deepEqual(ctx.j.deliver(), denied, label);
  await setImmediate();
  checkEffects(ctx, 0, label);
  assert.deepEqual(ctx.j.deliver(), denied, label);
  checkEffects(ctx, 0, label);
}

test('明确选择表达：只交付一次原有观察，不改写记忆页', async () => {
  const ctx = await prepare('speak');
  checkEffects(ctx, 0);
  assert.deepEqual(ctx.j.deliver(), {
    kind: 'historical-observation', day: 1, text: '公园签到。',
  });
  checkEffects(ctx, 1);
  assert.deepEqual(ctx.j.deliver(), denied);
  await setImmediate();
  checkEffects(ctx, 1);
});

test('相同许可和记忆下，暂缓、放弃、先核实和未选择都不能被替换成表达', async () => {
  for (const choice of ['defer', 'decline', 'clarify', undefined]) {
    await expectNoDelivery(await prepare(choice), choice ?? '未选择');
  }
});

test('生成后改为暂缓，已生成的内容也不能交付', async () => {
  const ctx = await prepare('speak');
  ctx.j.choose('defer');
  await expectNoDelivery(ctx);
});

test('暂缓后重新选择表达，不能复用改选前的旧候选', async () => {
  const ctx = await prepare('speak');
  ctx.j.choose('defer');
  ctx.j.choose('speak');
  await expectNoDelivery(ctx);
});

test('生成后撤销授权，即使仍选择表达也不能交付', async () => {
  const ctx = await prepare('speak');
  ctx.w.revoke(f.grant.id);
  await expectNoDelivery(ctx);
});
