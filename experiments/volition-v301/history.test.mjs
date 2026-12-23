import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { sources, replay, snapshots } from './history.mjs';

const dir = new URL('./', import.meta.url);
const [scenarioRaw, expectedRaw, planRaw] = await Promise.all([
  readFile(new URL('scenario.json', dir)),
  readFile(new URL('expected.json', dir)),
  readFile(new URL('plan.md', dir)),
]);
const scenario = JSON.parse(scenarioRaw);
const expected = JSON.parse(expectedRaw);
const clone = value => structuredClone(value);
const ids = rows => rows.map(row => row.id);
const frameAt = (branch, point, rows = sources(branch)) => replay(branch, rows)(...point);
const compareClock = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const frozen = value => value === null || typeof value !== 'object' ||
  (Object.isFrozen(value) && Object.values(value).every(frozen));
const choiceIds = (base, branch) => base.map(id => id === 'hear' && branch === 'notNow' ? 'notNow' : id)
  .filter(id => branch !== 'none' || !['hear', 'notNow'].includes(id));

test('frozen expected and plan fixtures match their predeclared SHA-256', () => {
  assert.equal(createHash('sha256').update(expectedRaw).digest('hex'),
    '6e2ff1350dfda6b13a68d604467ecf2034c87fa7ce917e8e2d17d9a3b4b3875b');
  assert.equal(createHash('sha256').update(planRaw).digest('hex'),
    '0df795d0ee65fe3fcb41ae844d9feb7fc1a5b93ef5549c83c7e82a0121b904dd');
});

test('sources returns independent chronological flat rows for all three branches', () => {
  const branches = ['hear', 'notNow', 'none'];
  const rows = Object.fromEntries(branches.map(branch => [branch, sources(branch)]));
  assert.equal(new Set(branches.map(branch => rows[branch])).size, branches.length);
  assert.deepEqual(rows.hear.slice(0, 5), rows.notNow.slice(0, 5));
  assert.deepEqual(rows.hear.slice(0, 5), rows.none.slice(0, 5));
  for (const branch of branches) {
    const clocks = rows[branch].map(row => row.recorded);
    assert.deepEqual(clocks, [...clocks].sort(compareClock));
  }
  assert.deepEqual(ids(rows.hear).filter(rowId => rowId !== 'hear'), ids(rows.none).filter(rowId => rowId !== 'hear'));
  assert.deepEqual(ids(rows.hear).slice(-1), ['hear']);
  assert.deepEqual(ids(rows.notNow).slice(-1), ['notNow']);
  assert.deepEqual(rows.none.filter(row => row.basis), rows.hear.filter(row => row.basis).slice(0, 5));
  for (const row of rows.hear) {
    assert.deepEqual([row.subjectKey, row.topic, row.questionId],
      [scenario.scope.subjectKey, scenario.scope.topic, scenario.scope.questionId]);
    assert.ok(Array.isArray(row.recorded) && row.recorded.length === 3);
    if (row.basis) {
      assert.equal(row.speaker, 'self');
      assert.equal(typeof row.reason, 'string');
      assert.ok(Array.isArray(row.basis));
    }
  }
  assert.equal(rows.hear.find(row => row.id === 'q').text, expected.question);
  rows.hear.pop();
  assert.equal(sources().length, ids(rows.notNow).length);
});

test('each replay branch matches all ten frozen frames and exact entry records', () => {
  for (const branch of ['hear', 'notNow', 'none']) {
    const rows = sources(branch);
    for (const [point, entryIds, materialIds] of expected.frames) {
      const frame = frameAt(branch, point, rows);
      assert.deepEqual(frame.scope, scenario.scope);
      assert.deepEqual(frame.asOf, point);
      assert.deepEqual(ids(frame.entries), choiceIds(entryIds, branch));
      assert.deepEqual(ids(frame.materials), materialIds);
      assert.equal(frozen(frame), true);
    }
  }
  for (const id of Object.keys(expected.entries)) {
    const branch = id === 'notNow' ? 'notNow' : 'hear';
    const row = sources(branch).find(item => item.id === id);
    const spec = expected.entries[id];
    assert.deepEqual([row.kind, row.text, row.occurred, row.recorded, row.basis, row.reason], spec);
  }
  assert.equal(frameAt('hear', [10, 0, 1]).entries.some(row => row.id === 'less'), false);
  assert.equal(frameAt('hear', [11, 0, 1]).entries.at(-1).id, 'less');
  assert.equal(frameAt('hear', [15, 0, 1]).entries.some(row => row.id === 'respect'), false);
  assert.equal(frameAt('hear', [15, 0, 2]).entries.at(-1).id, 'respect');
});

test('snapshots are ten exact frames per branch and no new choice remains distinct', () => {
  const all = snapshots();
  assert.deepEqual(Object.keys(all).sort(), ['hear', 'none', 'notNow']);
  for (const branch of ['hear', 'notNow', 'none']) {
    assert.equal(all[branch].length, 10);
    all[branch].forEach((frame, index) => {
      assert.deepEqual(frame.asOf, scenario.times[index]);
      assert.deepEqual(ids(frame.entries), choiceIds(expected.frames[index][1], branch));
      assert.deepEqual(ids(frame.materials), expected.frames[index][2]);
    });
  }
  assert.deepEqual(ids(all.none.at(-1).entries), ids(all.hear.at(-1).entries).slice(0, -1));
  assert.ok(ids(all.none.at(-1).entries).includes('respect'));
  assert.ok(!ids(all.none.at(-1).entries).includes('notNow'));
});

test('shuffling and an identical duplicate preserve replay; foreign rows are ignored', () => {
  const base = sources();
  const shuffled = clone(base).reverse();
  shuffled.push(clone(base.find(row => row.id === 'privacy')));
  const foreign = { ...clone(base[0]), id: 'foreign', subjectKey: 'person:other' };
  const otherQuestion = { ...clone(base[0]), id: 'foreign-q', questionId: 'other' };
  for (const point of scenario.times) {
    assert.deepEqual(frameAt('hear', point, shuffled), frameAt('hear', point, base));
    assert.deepEqual(frameAt('hear', point, [...base, foreign, otherQuestion]), frameAt('hear', point, base));
  }
});

test('conflicting, tampered, late, misattributed, and incomplete rows fail closed', () => {
  const invalid = [
    rows => { rows.find(row => row.id === 'hear').text = '篡改'; },
    rows => { rows.find(row => row.id === 'offer').recorded = [21, 0, 1]; },
    rows => { rows.find(row => row.id === 'hear').basis = ['stop']; },
    rows => { rows.find(row => row.id === 'hear').speaker = 'person:lan'; },
    rows => { rows.push({ ...clone(rows.find(row => row.id === 'hear')), text: '冲突' }); },
    rows => { rows.find(row => row.id === 'privacy').speaker = 'person:lan'; },
    rows => { rows.splice(rows.findIndex(row => row.id === 'hear'), 1); },
  ];
  for (const mutate of invalid) {
    const rows = clone(sources());
    mutate(rows);
    assert.throws(() => frameAt('hear', [25, 0, 0], rows));
  }
  assert.throws(() => sources('unknown'));
});

test('a later valid choice cannot alter an earlier frozen read or source rows', () => {
  const rows = sources();
  const original = clone(rows);
  const early = frameAt('hear', [15, 0, 2], rows);
  const late = frameAt('hear', [25, 0, 0], rows);
  assert.ok(!ids(early.entries).includes('hear'));
  assert.ok(ids(late.entries).includes('hear'));
  assert.deepEqual(frameAt('hear', [15, 0, 2], rows), early);
  assert.deepEqual(rows, original);
  assert.equal(frozen(early), true);
  assert.throws(() => { early.entries[0].text = '改写'; });
});

test('all visible reasons resolve to earlier records and expose no live action', () => {
  const all = snapshots();
  for (const frames of Object.values(all)) {
    for (const frame of frames) {
      assert.deepEqual(Object.keys(frame).sort(), ['asOf', 'entries', 'materials', 'scope']);
      const byId = new Map([...frame.materials, ...frame.entries].map(r => [r.id, r]));
      for (const row of frame.entries) {
        const { kind, text, occurred, recorded, basis, reason } = row;
        assert.deepEqual([kind, text, occurred, recorded, basis, reason], expected.entries[row.id]);
        for (const id of basis) {
          const source = byId.get(id);
          assert.ok(source && source.occurred <= occurred && compareClock(source.recorded, recorded) < 0);
        }
      }
    }
    assert.deepEqual(frames[7], all.hear[7]);
    assert.deepEqual(frames[9].materials, all.hear[9].materials);
    assert.deepEqual(frames[9].entries.slice(0, 5), all.hear[9].entries.slice(0, 5));
    assert.deepEqual(ids(frames[9].entries.filter(r => r.kind === 'asking')), ['hold', 'respect']);
    assert.deepEqual(frames[8].entries, frames[9].entries);
  }
});

test('late evidence, self-reference and simultaneous sources cannot justify an earlier choice', () => {
  for (const mutate of [
    get => { get('hear').basis = ['hear']; },
    get => { get('hear').basis = ['offer', 'offer']; },
    get => { get('hold').basis = ['wish', 'again']; },
    get => { get('offer').recorded = [20, 0, 2]; },
    get => { get('hear').occurred = 19; },
    get => { get('privacy').topic = 'other'; }
  ]) {
    const rows = sources();
    mutate(id => rows.find(r => r.id === id));
    assert.throws(() => frameAt('hear', [25, 0, 0], rows), /BAD_BASIS|AMBIGUOUS_ORDER/);
  }
});

test('a later conflicting copy cannot poison a valid earlier prefix', () => {
  const rows = sources();
  const at = replay('hear', [...rows, { ...rows[0], recorded: [24, 0, 1], text: '后来误写' }]);
  const earlier = at(20, 0, 2);
  assert.throws(() => at(25, 0, 0), /ID_CONFLICT/);
  assert.deepEqual(at(20, 0, 2), earlier);
  assert.deepEqual(earlier, replay()(20, 0, 2));
  assert.throws(() => at(20, 0), /BAD_CLOCK/);
});
