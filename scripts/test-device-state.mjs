// [localpatch:device-state] 载体在线状态单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEVICE_STATE_VERSION, DEVICE_TYPES, normalizeDeviceState, isDeviceOnline,
  deviceOfTool, deviceAvailable, filterToolsByDevice,
} from '../src/device-state.js';

test('版本号 + 载体类型', () => {
  assert.equal(DEVICE_STATE_VERSION, 1);
  assert.deepEqual([...DEVICE_TYPES], ['desktop', 'qq', 'bili', 'phone']);
});

test('normalizeDeviceState：没给的载体一律离线', () => {
  const s = normalizeDeviceState({ desktop: { online: true, lastSeenAt: 1700000000000 } });
  assert.equal(s.desktop.online, true);
  assert.equal(s.qq.online, false);
  assert.equal(s.bili.online, false);
  assert.equal(s.phone.online, false);
});

test('isDeviceOnline：online 标记 + lastSeenAt 太旧算掉线', () => {
  const now = 1700000000000;
  const fresh = { desktop: { online: true, lastSeenAt: now - 1000 } };
  const stale = { desktop: { online: true, lastSeenAt: now - 10 * 60 * 1000 } };
  const noTime = { desktop: { online: true } };
  assert.equal(isDeviceOnline(fresh, 'desktop', { now }), true);
  assert.equal(isDeviceOnline(stale, 'desktop', { now }), false, 'lastSeenAt 太旧应算掉线');
  assert.equal(isDeviceOnline(noTime, 'desktop', { now }), true, '没给 lastSeenAt 只信 online');
  assert.equal(isDeviceOnline(fresh, 'unknown', { now }), false);
});

test('deviceOfTool：定时任务/命令→desktop，qq/bili 各自，其余 local', () => {
  assert.equal(deviceOfTool('schedule'), 'desktop');
  assert.equal(deviceOfTool('run_command'), 'desktop');
  assert.equal(deviceOfTool('qq_send_message'), 'qq');
  assert.equal(deviceOfTool('bili_comment'), 'bili');
  assert.equal(deviceOfTool('write_diary'), 'local');
});

test('deviceAvailable + filterToolsByDevice：桌面离线时 schedule 不可用', () => {
  const state = { desktop: { online: false } };
  assert.equal(deviceAvailable(state, 'write_diary').available, true);
  assert.equal(deviceAvailable(state, 'schedule').available, false);
  const left = filterToolsByDevice(state, ['write_diary', 'schedule', 'run_command', 'read_file']);
  assert.deepEqual(left, ['write_diary', 'read_file']);
});

test('桌面在线时 schedule/run_command 可用', () => {
  const state = { desktop: { online: true } };
  assert.equal(deviceAvailable(state, 'schedule').available, true);
  assert.equal(deviceAvailable(state, 'run_command').available, true);
});
