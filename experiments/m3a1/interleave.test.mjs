import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGate } from './project.mjs';

const contract = JSON.parse(readFileSync(new URL('../m3a/contract.json', import.meta.url), 'utf8'));
const { expected } = contract;
const denied = { ok: false, code: 'DENIED' };

function setup() {
  const { page, scope, rows, authorEntries, releases, group, write } = structuredClone(contract);
  const { cutoff, ...context } = group;
  const route = { session: 's1', visitor: group.person, ...context };
  const gate = createGate({ bindings: [{ page, scope, rows, authorEntries, releases }] });
  gate.enable(true);
  gate.advance(10);
  gate.activate(route);

  function issue(n) {
    const request = {
      id: `req${n}`, subject: scope.subjectKey, topic: scope.topic, pageId: page.id, cutoff: [...cutoff],
    };
    gate.issue({ id: `g${n}`, route, request, page, release: releases[0], issued: 10, expires: 20 });
    return request;
  }

  function counts(openCount) {
    const { writes, opens, saves } = gate.snapshot();
    assert.deepEqual([writes, opens, saves], [1, openCount, 1 + openCount]);
  }

  return { gate, route, issue, counts, write };
}

test('I01: overlapping opens of one page can project independently in reverse order', async () => {
  const { gate, route, issue, counts, write } = setup();
  const first = issue(1);
  const saved = await gate.begin(first, 'review_write', write);
  assert.deepEqual(saved.legacy, expected.write);
  const second = issue(2);
  const pending = gate.begin(second, 'review_open', { id: 'alpha' });
  const third = issue(3);
  const [a, b] = await Promise.all([pending, gate.begin(third, 'review_open', { id: 'alpha' })]);
  assert.deepEqual([a.legacy.result.openCount, b.legacy.result.openCount], [1, 2]);
  const results = [gate.public(b.ticket, route, third), gate.public(a.ticket, route, second),
    gate.public(saved.ticket, route, first)];
  for (const value of results) {
    assert.deepEqual(value, expected.public[0]);
    assert.deepEqual(Reflect.ownKeys(value).sort(), ['day', 'kind', 'text']);
  }
  assert.equal(new Set(results).size, 3);
  counts(2);
});

test('I02: swapping request IDs consumes only the presented ticket', async () => {
  const { gate, route, issue, counts, write } = setup();
  const first = issue(1);
  const a = await gate.begin(first, 'review_write', write);
  const second = issue(2);
  const b = await gate.begin(second, 'review_open', { id: 'alpha' });
  assert.deepEqual(gate.public(a.ticket, route, second), denied);
  assert.deepEqual(gate.public(a.ticket, route, first), denied);
  assert.deepEqual(gate.public(b.ticket, route, second), expected.public[0]);
  counts(1);
});

test('I03: duplicate begins while pending and after use do not repeat either tool', async () => {
  const { gate, route, issue, counts, write } = setup();
  const request = issue(1);
  const [first, duplicate] = await Promise.all([
    gate.begin(request, 'review_write', write),
    gate.begin(structuredClone(request), 'review_write', write),
  ]);
  assert.equal(duplicate, null);
  assert.deepEqual(first.legacy, expected.write);
  assert.deepEqual(gate.public(first.ticket, route, request), expected.public[0]);
  assert.equal(await gate.begin(structuredClone(request), 'review_open', { id: 'alpha' }), null);
  counts(0);
});

test('I04: two queued consumers of one ticket see exactly one synchronous success', async () => {
  const { gate, route, issue, counts, write } = setup();
  const request = issue(1);
  const { ticket } = await gate.begin(request, 'review_write', write);
  const results = [];
  const consume = () => results.push(gate.public(ticket, route, request));
  await Promise.all([Promise.resolve().then(consume), Promise.resolve().then(consume)]);
  assert.deepEqual(results, [expected.public[0], denied]);
  counts(0);
});

test('I05: correcting a denied audience needs a fresh request and grant', async () => {
  const { gate, route, issue, counts, write } = setup();
  const first = issue(1);
  const a = await gate.begin(first, 'review_write', write);
  assert.deepEqual(gate.public(a.ticket, { ...route, audience: 'room:2' }, first), denied);
  assert.deepEqual(gate.public(a.ticket, route, first), denied);
  const second = issue(2);
  const b = await gate.begin(second, 'review_open', { id: 'alpha' });
  assert.deepEqual(gate.public(b.ticket, route, second), expected.public[0]);
  counts(1);
});

for (const pending of [false, true]) {
  test(`I0${pending ? 7 : 6}: A → B → A does not revive a ${pending ? 'pending' : 'completed'} request`, async () => {
    const { gate, route, issue, counts, write } = setup();
    const first = issue(1);
    const operation = gate.begin(first, 'review_write', write);
    if (!pending) await operation;
    gate.activate({ ...route, person: 'person:B', visitor: 'person:B' });
    gate.activate(route);
    const second = issue(2);
    const old = await operation;
    assert.deepEqual(old.legacy, expected.write);
    assert.deepEqual(gate.public(old.ticket, route, first), denied);
    assert.equal(await gate.begin(first, 'review_write', write), null);
    const current = await gate.begin(second, 'review_open', { id: 'alpha' });
    assert.deepEqual(gate.public(current.ticket, route, second), expected.public[0]);
    counts(1);
  });
}
