/**
 * scripts/test-coopanion.mjs — coreecho → Coopanion 指令桥单测
 *
 * 覆盖三段：
 *  A. registerCoopanion 工具：开关 / 注册字段 / execute（send mock 注入）/ 空 message / 发送失败 / 超时。
 *  B. sendToCoo 协议：连 WS 发 hello+msg / 收 Coo 回复（from 区分 + 忽略 history）/ 超时 / error / 空消息。
 *  C. 执行回执追踪：coopanion-alarms 纯函数（readAlarms/diffNewAlarmIds/pending/splitFired）
 *     + registerCoopanion 的 alarms 追踪（execute 前后 diff 记 pending）+ 轮询触发 onReceipt。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerCoopanion } from '../plugins/coreecho-plus/host/coopanion.js';
import { sendToCoo, COOPANION_CONSOLE_URL } from '../plugins/coreecho-plus/lib/coopanion-bridge.js';
import { diffNewAlarmIds, loadPending, readAlarms, savePending, splitFired } from '../plugins/coreecho-plus/lib/coopanion-alarms.js';

let passed = 0;
let failed = 0;
const failures = [];

function ok(name, cond) {
  if (cond) { passed += 1; } else { failed += 1; failures.push(name); }
}

async function throwsCode(name, fn, code) {
  try {
    await fn();
    ok(name, false);
  } catch (e) {
    ok(name, e?.code === code);
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ── A. registerCoopanion ────────────────────────────────────────────────

function makeHarness(enabled, { send, alarmsFile, pendingFile, pollIntervalMs, onReceipt } = {}) {
  const state = { tools: [], disposers: [], sent: [], receipts: [] };
  const ctx = {
    get(name) {
      if (name === 'tools') {
        return {
          register(tool) { state.tools.push(tool); return () => {}; },
        };
      }
      return undefined;
    },
    effect(gen) {
      const it = gen();
      let r = it.next();
      while (!r.done) {
        if (typeof r.value === 'function') state.disposers.push(r.value);
        r = it.next();
      }
      return () => {};
    },
  };
  const mockSend = send ?? (async (text, opts) => { state.sent.push({ text, opts }); return { sent: true, reply: '好的', timedOut: false }; });
  const disposer = registerCoopanion(ctx, {
    enabled, log: () => {},
    send: mockSend,
    alarmsFile, pendingFile, pollIntervalMs,
    onReceipt: onReceipt ?? ((alarm) => { state.receipts.push(alarm); }),
  });
  state.disposers.push(disposer);
  return { ctx, state };
}

async function testRegister() {
  // 1. 开关：enabled=false 不注册。
  {
    const { state } = makeHarness(false);
    ok('disabled 不注册工具', state.tools.length === 0);
  }

  // 2. enabled=true：注册 coopanion_send 工具，字段齐全。
  {
    const { state } = makeHarness(true);
    ok('enabled 注册 1 个工具', state.tools.length === 1);
    const tool = state.tools[0];
    ok('工具名 coopanion_send', tool?.name === 'coopanion_send');
    ok('parameters 是 object-rooted', tool?.parameters?.type === 'object');
    ok('message 必填', Array.isArray(tool?.parameters?.required) && tool.parameters.required.includes('message'));
    ok('output.render 是函数', typeof tool?.output?.render === 'function');
    ok('output.schema 是对象', tool?.output?.schema && typeof tool.output.schema === 'object');
    ok('execute 是函数', typeof tool?.execute === 'function');
    ok('description 非空', typeof tool?.description === 'string' && tool.description.length > 10);
  }

  // 3. execute：空 message 报 COOPANION_NO_MESSAGE。
  {
    const { state } = makeHarness(true);
    const tool = state.tools[0];
    await throwsCode('空 message 报 COOPANION_NO_MESSAGE', () => tool.execute({ message: '  ' }), 'COOPANION_NO_MESSAGE');
  }

  // 4. execute：正常转发 + 返回 reply。
  {
    const { state } = makeHarness(true);
    const tool = state.tools[0];
    const out = await tool.execute({ message: '明天 8 点提醒我' });
    ok('转发 1 次', state.sent.length === 1);
    ok('转发原文正确', state.sent[0]?.text === '明天 8 点提醒我');
    ok('带 timeoutMs', typeof state.sent[0]?.opts?.timeoutMs === 'number' && state.sent[0].opts.timeoutMs > 0);
    ok('返回 sent:true', out?.sent === true);
    ok('返回 reply', out?.reply === '好的');
    ok('返回 timedOut:false', out?.timedOut === false);
  }

  // 5. execute：send 失败报 COOPANION_SEND_FAILED。
  {
    const { state } = makeHarness(true, {
      send: async () => ({ sent: false, reply: null, timedOut: false, error: 'websocket error' }),
    });
    const tool = state.tools[0];
    await throwsCode('发送失败报 COOPANION_SEND_FAILED', () => tool.execute({ message: 'x' }), 'COOPANION_SEND_FAILED');
  }

  // 6. execute：超时（sent:true, timedOut:true）不抛错，正常返回。
  {
    const { state } = makeHarness(true, {
      send: async () => ({ sent: true, reply: null, timedOut: true }),
    });
    const tool = state.tools[0];
    const out = await tool.execute({ message: 'x' });
    ok('超时 sent:true', out?.sent === true);
    ok('超时 reply:null', out?.reply === null);
    ok('超时 timedOut:true', out?.timedOut === true);
  }

  // 7. renderResult：返回 text block（JSON 字符串）。
  {
    const { state } = makeHarness(true);
    const tool = state.tools[0];
    const blocks = tool.output.render({ message: 'x' }, { sent: true });
    ok('renderResult 返回 1 个 text block', blocks?.length === 1 && blocks[0]?.type === 'text');
    ok('renderResult 是 JSON 字符串', blocks[0]?.text === JSON.stringify({ sent: true }));
  }
}

// ── B. sendToCoo（mock 全局 WebSocket）──────────────────────────────────

class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = {};
  }
  addEventListener(ev, cb) { (this.listeners[ev] ??= []).push(cb); }
  emit(ev, payload) { for (const cb of this.listeners[ev] ?? []) cb(payload); }
  send(data) { this.sent.push(data); }
  close() {}
}

async function testSendToCoo() {
  const realWS = globalThis.WebSocket;

  // 1. 空消息：不发 WS，直接失败。
  {
    const out = await sendToCoo('   ');
    ok('空消息 sent:false', out?.sent === false);
    ok('空消息 error', typeof out?.error === 'string' && out.error.length > 0);
  }

  // 2. open 后发 hello + msg；收 Coo 回复（from !== name）。
  {
    const sockets = [];
    globalThis.WebSocket = class extends FakeWebSocket {
      constructor(url) { super(url); sockets.push(this); }
    };
    const frames = [];
    const p = sendToCoo('帮我设提醒', { name: 'core', onFrame: (f) => frames.push(f) });
    const ws = sockets[0];
    ok('连的是 console URL', ws.url === COOPANION_CONSOLE_URL);
    ws.emit('open', {});
    ok('发了 2 条帧（hello+msg）', ws.sent.length === 2);
    ok('hello 帧正确', JSON.parse(ws.sent[0]).type === 'hello' && JSON.parse(ws.sent[0]).name === 'core');
    ok('msg 帧正确', JSON.parse(ws.sent[1]).type === 'msg' && JSON.parse(ws.sent[1]).text === '帮我设提醒');
    ws.emit('message', { data: JSON.stringify({ type: 'msg', from: '旧', text: '历史', history: true }) });
    ws.emit('message', { data: JSON.stringify({ type: 'msg', from: 'core', text: '帮我设提醒' }) });
    ws.emit('message', { data: JSON.stringify({ type: 'msg', from: '小回音', text: '好，明早 8 点叫你' }) });
    const out = await p;
    ok('收到 Coo 回复', out?.sent === true && out?.reply === '好，明早 8 点叫你' && out?.timedOut === false);
    ok('onFrame 收到 3 帧', frames.length === 3);
  }

  // 3. 超时：open 后无 Coo 回复，timedOut=true。
  {
    const sockets = [];
    globalThis.WebSocket = class extends FakeWebSocket {
      constructor(url) { super(url); sockets.push(this); }
    };
    const p = sendToCoo('慢', { name: 'core', timeoutMs: 10 });
    sockets[0].emit('open', {});
    const out = await p;
    ok('超时 sent:true + timedOut:true', out?.sent === true && out?.timedOut === true && out?.reply === null);
  }

  // 4. error：连接出错 sent:false。
  {
    const sockets = [];
    globalThis.WebSocket = class extends FakeWebSocket {
      constructor(url) { super(url); sockets.push(this); }
    };
    const p = sendToCoo('x', { name: 'core' });
    sockets[0].emit('error', {});
    const out = await p;
    ok('error sent:false', out?.sent === false && out?.error === 'websocket error');
  }

  globalThis.WebSocket = realWS;
}

// ── C. 执行回执追踪 ─────────────────────────────────────────────────────

async function testAlarms() {
  const tmp = mkdtempSync(join(tmpdir(), 'coopanion-alarms-'));
  try {
    // readAlarms：文件不存在 → null。
    ok('readAlarms 文件不存在 null', readAlarms(join(tmp, 'none.json')) === null);
    // readAlarms：损坏 JSON → null。
    writeFileSync(join(tmp, 'bad.json'), '{oops', 'utf8');
    ok('readAlarms 损坏 null', readAlarms(join(tmp, 'bad.json')) === null);
    // readAlarms：正常。
    const alarmsFile = join(tmp, 'alarms.json');
    writeFileSync(alarmsFile, JSON.stringify({ next: 3, alarms: [
      { id: 'a1', at: 1, note: '一', daily: false },
      { id: 'a2', at: 2, note: '二', daily: true },
    ] }), 'utf8');
    const r = readAlarms(alarmsFile);
    ok('readAlarms 正常 next', r?.next === 3);
    ok('readAlarms 正常 2 条', r?.alarms?.length === 2);

    // diffNewAlarmIds：新增 id。
    const before = { alarms: [{ id: 'a1' }, { id: 'a2' }] };
    const after = { alarms: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] };
    ok('diff 新 id = a3', JSON.stringify(diffNewAlarmIds(before, after)) === JSON.stringify(['a3']));
    ok('diff 无新增 = []', diffNewAlarmIds(before, before).length === 0);
    ok('diff before null 全算新', JSON.stringify(diffNewAlarmIds(null, after)) === JSON.stringify(['a1', 'a2', 'a3']));

    // loadPending/savePending roundtrip。
    const pendingFile = join(tmp, 'pending.json');
    ok('loadPending 初始 []', loadPending(pendingFile).length === 0);
    savePending(pendingFile, [{ alarmId: 'a3', at: 3, note: '三', setAt: 0 }]);
    const loaded = loadPending(pendingFile);
    ok('savePending/loadPending roundtrip', loaded.length === 1 && loaded[0].alarmId === 'a3');

    // splitFired。
    const pending = [{ alarmId: 'a2' }, { alarmId: 'a3' }];
    const { fired, remaining } = splitFired(pending, new Set(['a2']));
    ok('splitFired fired=a3', fired.length === 1 && fired[0].alarmId === 'a3');
    ok('splitFired remaining=a2', remaining.length === 1 && remaining[0].alarmId === 'a2');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function testAlarmsTracking() {
  const tmp = mkdtempSync(join(tmpdir(), 'coopanion-track-'));
  const alarmsFile = join(tmp, 'alarms.json');
  const pendingFile = join(tmp, 'pending.json');
  const before = [{ id: 'a1', at: Date.now() + 999999, note: '旧提醒', daily: false }];
  writeFileSync(alarmsFile, JSON.stringify({ next: 2, alarms: before }), 'utf8');
  try {
    // execute 转发后 diff 出新 alarm a2 → trackedAlarms + pending。
    const send = async () => {
      // 模拟 Coo 设了新提醒 a2（写进 alarms.json）。
      writeFileSync(alarmsFile, JSON.stringify({ next: 3, alarms: [
        ...before,
        { id: 'a2', at: Date.now() + 999999, note: '明天8点起床', daily: false },
      ] }), 'utf8');
      return { sent: true, reply: '已设 a2', timedOut: false };
    };
    const { state } = makeHarness(true, { send, alarmsFile, pendingFile, pollIntervalMs: 10 });
    const tool = state.tools[0];
    const out = await tool.execute({ message: '明天8点提醒我起床' });
    ok('trackedAlarms 含 a2', Array.isArray(out?.trackedAlarms) && out.trackedAlarms.includes('a2'));
    const pendingOnDisk = JSON.parse(readFileSync(pendingFile, 'utf8'));
    ok('pending 记录了 a2', pendingOnDisk.length === 1 && pendingOnDisk[0].alarmId === 'a2' && pendingOnDisk[0].note === '明天8点起床');

    // 轮询：a2 从 alarms.json 消失（已触发）→ onReceipt 被调。
    writeFileSync(alarmsFile, JSON.stringify({ next: 3, alarms: before }), 'utf8');
    await sleep(50);
    ok('onReceipt 收到 a2', state.receipts.length === 1 && state.receipts[0].alarmId === 'a2' && state.receipts[0].note === '明天8点起床');
    // pending 清空（a2 已回执移除）。
    const pendingAfter = JSON.parse(readFileSync(pendingFile, 'utf8'));
    ok('回执后 pending 清空', pendingAfter.length === 0);

    // 清理定时器。
    for (const d of state.disposers) { try { d?.(); } catch {} }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  await testRegister();
  await testSendToCoo();
  await testAlarms();
  await testAlarmsTracking();

  console.log(`\n${passed}/${passed + failed} passed`);
  if (failed > 0) {
    console.error('FAILED:', failures.join(', '));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('test-coopanion 崩了：', e);
  process.exit(1);
});
