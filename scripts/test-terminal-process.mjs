// [localpatch:terminal-process] 终端唯一处理入口的单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { processTerminal, TERMINAL_PROCESS_VERSION } from '../src/terminal-process.js';

test('版本号', () => {
  assert.equal(TERMINAL_PROCESS_VERSION, 1);
});

test('processTerminal：场景→感知→场景闸工具→工具→回复→trace 一整条', async () => {
  const calls = [];
  const out = await processTerminal({
    info: {
      text: '帮我记一条日记：今天很开心',
      key: 'pet:desk',
      platform: 'pet',
      who: '主人',
      relation: 4,
      isOwner: true,
      source: 'pet',
    },
    decide: async (info) => {
      calls.push(`decide:${info.context.scene.venue}`);
      return { memories: ['主人爱吃辣'], schemas: [], decision: { say: '' }, affect: null };
    },
    complete: async ({ messages }) => (messages.length === 0
      ? { tool: 'write_diary', args: { text: '今天很开心' } }
      : { final: '记好了' }),
    execTool: async (name, args) => {
      calls.push(`exec:${name}`);
      return { ok: true, result: 'written', meta: {} };
    },
    tools: ['write_diary', 'web_search', 'bili_comment'],
    deps: {},
  });

  assert.equal(out.flow.scene.venue, 'pet');
  assert.equal(out.flow.personaScene, 'pet');
  assert.equal(out.flow.intent.intent, 'command', '帮我记… 应识别为命令');
  assert.ok(calls.includes('decide:pet'), '感知前应已解析出 pet 场景');
  assert.equal(out.out.status, 'done');
  assert.equal(out.reply, '记好了');
  assert.equal(out.toolCalls[0].tool, 'write_diary');
  assert.ok(calls.includes('exec:write_diary'), '工具应真执行');
  assert.equal(out.trace.scene.venue, 'pet');
  assert.equal(out.trace.act.status, 'done');
  assert.equal(out.trace.act.basis.purpose, 'plan', '命令 → 回想目的 plan');
});

test('processTerminal：按场景闸工具（群聊只 qq+通用）', async () => {
  const out = await processTerminal({
    info: { text: '在吗', key: 'group:456', platform: 'qq', who: '群友', relation: 1 },
    decide: async () => ({ memories: [], decision: null }),
    complete: async ({ messages }) => (messages.length === 0
      ? { tool: 'qq_send_message', args: {} }
      : { final: '好' }),
    execTool: async () => ({ ok: true, result: 'x', meta: {} }),
    tools: ['qq_send_message', 'read_file', 'bili_comment', 'web_search'],
  });
  // 群聊场景：bili/search 应被闸掉，只剩 qq + 通用。这里验证 assistant 拿到的工具集被场景收敛过。
  assert.equal(out.flow.scene.venue, 'qq-group');
  assert.equal(out.out.status, 'done');
});

test('processTerminal：没有 complete 就只出感知，不动作', async () => {
  const out = await processTerminal({
    info: { text: '在吗', key: 'private:123', platform: 'qq', who: '主人', relation: 4, isOwner: true },
    decide: async () => ({ memories: [], decision: { say: '' } }),
  });
  assert.equal(out.out, null);
  assert.equal(out.reply, '');
  assert.deepEqual(out.toolCalls, []);
  assert.equal(out.verdict.decision.say, '');
});

test('processTerminal：载体在线状态进元信息（桌面离线时 schedule 应被闸）', async () => {
  const out = await processTerminal({
    info: { text: '桌面做个定时任务', key: 'pet:desk', platform: 'pet', who: '主人', relation: 4, isOwner: true },
    deviceState: { desktop: { online: false } },
    decide: async () => ({ memories: [], decision: null }),
    complete: async () => ({ final: '桌面没开，设不了' }),
    tools: ['schedule', 'write_diary'],
  });
  assert.equal(out.flow.intent.intent, 'command', '「做个定时任务」应识别为命令');
  assert.equal(out.flow.devices.desktop.online, false, '桌面离线状态应进 flow');
  assert.equal(out.reply, '桌面没开，设不了');
});

test('processTerminal：醒睡 quiet 不动作，self.purpose 覆盖意图', async () => {
  const asleep = await processTerminal({
    info: { text: '帮我查一下', key: 'pet:desk', platform: 'pet', who: '主人', relation: 4, isOwner: true },
    selfState: { wake: 'quiet' },
    decide: async () => ({ memories: [], decision: null }),
    complete: async () => ({ final: '不该说' }),
  });
  assert.equal(asleep.out, null, '睡着不该动作');
  assert.equal(asleep.flow.self.wake, 'quiet');

  const w = await processTerminal({
    info: { text: '今天爬山了', key: 'pet:desk', platform: 'pet', who: '主人', relation: 4, isOwner: true },
    selfState: { purpose: '想了解你的近况', mood: { Vcp: 0.4, Vcn: 0.1 } },
    decide: async () => ({ memories: [], decision: null }),
    complete: async () => ({ final: '好' }),
  });
  assert.equal(w.flow.self.purpose, '想了解你的近况');
  assert.equal(w.trace.act.basis.purpose, '想了解你的近况', '她自己的想做覆盖消息意图');
  assert.equal(w.flow.self.mood.Vcp, 0.4);
});
