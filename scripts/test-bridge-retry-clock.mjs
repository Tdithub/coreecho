import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { createStagePending } from '../src/bridge/stage-pending.js';

const source = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
function isolated(signature, indent, deps) {
  const start = source.indexOf(signature);
  const end = source.indexOf('\n' + indent + '}', start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext('(' + source.slice(start, end) + '\n})', deps);
}

test('混合回执：只移除明确成功项，失败、异常、无回执可按新编号重试', async t => {
  const h = await bridgeHarness();
  t.after(() => h.close());
  const ids = ['a', 'b', 'c', 'd'];
  const calls = [];
  let retry = false;
  const pending = createStagePending({ fs, path, stateDir: h.temp,
    readStageDemotions: () => ({ notices: ids.map(id => ({ id, kind: 'proposed', gist: 'item-' + id, pendingSince: 500, to: 'quantum' })) }),
    ownerKey: () => 'private:12345', sendToQQ: async () => {}, backlogAllowed: () => true,
    now: () => 1000000, log() {}, appendBridgeLog() {},
    applyAction: async (action, { id }) => {
      calls.push([action, id]);
      if (retry || id === 'a') return { ok: true };
      if (id === 'b') return { ok: false };
      if (id === 'c') throw Error('offline');
      return {};
    },
  });
  assert.equal((await pending.maybeAsk()).asked, 4);
  const result = await pending.handleReply('1 留着 2 放了吧 3 留着 4 放了吧');
  assert.match(result.reply, /3 条未确认成功/);
  assert.match(result.reply, /1\. item-b/);
  assert.doesNotMatch(result.reply, /item-a/);
  retry = true;
  calls.length = 0;
  await pending.handleReply('1 放了吧 2 留着 3 放了吧');
  assert.deepEqual(calls, [['keep','c'], ['let-go','b'], ['let-go','d']]);
  assert.equal((await pending.handleReply('都留着')).handled, false);
});

test('插件操作成功但本地状态写失败：明确提示先核对，不能盲目重放', async t => {
  const h = await bridgeHarness();
  t.after(() => h.close());
  let applies = 0;
  const pending = createStagePending({ fs, path, stateDir: h.temp,
    readStageDemotions: () => ({ notices: [{ id:'a', kind:'proposed', gist:'item-a', pendingSince:500, to:'quantum' }] }),
    ownerKey: () => 'private:12345', sendToQQ: async () => {}, backlogAllowed: () => true,
    now: () => 1000000, log() {}, appendBridgeLog() {},
    applyAction: async () => { applies++; return { ok:true }; },
  });
  assert.equal((await pending.maybeAsk()).asked, 1);
  const originalRename = fs.renameSync;
  fs.renameSync = () => { throw Error('disk full'); };
  try {
    const result = await pending.handleReply('1 留着');
    assert.equal(result.stateSaved, false);
    assert.match(result.reply, /本地待答状态没写进去/);
    assert.match(result.reply, /暂勿重试/);
    assert.equal(applies, 1);
  } finally { fs.renameSync = originalRename; }
});

test('本地午夜换日，预览不消耗提醒，八点不重复', () => {
  let now = +new Date(2026, 11, 22, 23, 59);
  const localDayKey = isolated('function localDayKey(', '', {});
  const cue = isolated('function diaryRolloverCueLine(', '', {
    Date: class extends Date { static now() { return now; } }, localDayKey,
    readReviewPagesForDigest: () => [], dayRolloverDiaryCue: () => ({ cue: true, line: 'cue' }),
    saveSocialV2State() {}, log() {},
  });
  const st = {};
  assert.match(cue(st), /cue/);
  now += 120000;
  assert.match(cue(st, { consume: false }), /cue/);
  assert.equal(st.diaryCueDay, '2026-12-22');
  assert.match(cue(st), /cue/);
  now += 8 * 3600000;
  assert.equal(cue(st), '');
});

test('跨午夜实际拼装的摘要标题有记录，预览和正文不记', async t => {
  let now = +new Date(2026, 0, 1, 23, 59);
  const h = await bridgeHarness({ globals: { Date: class extends Date { static now() { return now; } } },
    files: { 'home/.dsh/coreecho/characters/char-mw5te5m9/memory/digests/2026-01-01-daily.json': { period:'2025-12-31', line:'正文不入诊断日志' } } });
  t.after(() => h.close());
  h.setMode('reserved2');
  h.buildWakePromptV2('group:456', 'debug');
  h.buildWakePromptV2('group:456', 'question');
  now += 120000;
  h.buildWakePromptV2('group:456', 'question');
  const lines = fs.readFileSync(path.join(h.temp,'state','bridge.log'),'utf8').match(/\[digest\] wake .*/g);
  assert.deepEqual(lines, ['[digest] wake label=昨天 period=2025-12-31','[digest] wake label=日摘要 period=2025-12-31']);
});

test('取图和识别阶段分开记，不带地址、异常原文或正文', async () => {
  const logs = [];
  const describe = isolated('async function describeMediaToText(', '  ', {
    fetchFaceMedia: async () => null,
    fetchOneBotImage: async m => { if (!m.bytes) throw Error('private'); return { buffer: Buffer.from(m.bytes) }; },
    describeImageForModel: async b => b.toString() === 'ok' ? '正文' : '', log: msg => logs.push(msg),
  });
  await describe({ kind:'face' });
  await describe({ kind:'https://private' });
  await describe({ kind:'sticker', bytes:'bad' });
  assert.equal(await describe({ bytes:'ok' }), '正文');
  assert.deepEqual(logs, ['[media] kind=face stage=fetch result=empty', '[media] kind=image stage=fetch result=exception', '[media] kind=sticker stage=vision result=no-description']);
});
