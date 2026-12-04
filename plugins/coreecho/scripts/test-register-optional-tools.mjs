import assert from 'node:assert/strict';
import path from 'node:path';
import { registerOptionalTools } from '../lib/register-optional-tools.js';

const ctx = {};
const pluginLog = () => {};
const qqbotRoot = path.join('test-root', 'coreecho');
const configs = {
  cua: { enabled: true },
  dispatch: { enabled: false },
  coopanion: { enabled: true, alarmsFile: 'custom-alarms.json', pendingFile: 'custom-pending.json', pollIntervalMs: 1234 },
};
const calls = {};
const readUnified = () => ({ config: configs });

registerOptionalTools({
  ctx,
  readUnified,
  pluginLog,
  registerCua: (...args) => { calls.cua = args; },
  registerDispatch: (...args) => { calls.dispatch = args; },
  registerCoopanion: (...args) => { calls.coopanion = args; },
  registerDiary: (...args) => { calls.diary = args; },
  qqbotRoot,
});

assert.equal(calls.cua[0], ctx);
assert.equal(calls.cua[1].enabled, true);
assert.equal(typeof calls.cua[1].log, 'function');
assert.equal(calls.dispatch[0], ctx);
assert.equal(calls.dispatch[1].enabled, false);
assert.equal(typeof calls.dispatch[1].log, 'function');
assert.equal(calls.coopanion[0], ctx);
assert.deepEqual({ ...calls.coopanion[1], log: undefined }, {
  enabled: true,
  log: undefined,
  alarmsFile: 'custom-alarms.json',
  pendingFile: 'custom-pending.json',
  pollIntervalMs: 1234,
});
assert.equal(typeof calls.coopanion[1].log, 'function');

// 日记本：配置里没写 diary 键时默认给笔（v1.3.0 交付的本子就是给她用的）。
assert.equal(calls.diary[0], ctx);
assert.equal(calls.diary[1].enabled, true);
assert.equal(typeof calls.diary[1].log, 'function');

// 显式关掉就收回。
configs.diary = { enabled: false };
registerOptionalTools({
  ctx,
  readUnified,
  pluginLog,
  registerCua: () => {},
  registerDispatch: () => {},
  registerCoopanion: () => {},
  registerDiary: (...args) => { calls.diaryOff = args; },
  qqbotRoot,
});
assert.equal(calls.diaryOff[1].enabled, false);

console.log('optional tool registration wiring OK');
