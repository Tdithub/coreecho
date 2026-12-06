// [localpatch:standalone-tool] 独立命令执行实测：createAgent（agent-runtime，DSH 无关）
// 注入真实 fs/diaryDir，验证 write_diary / read_diary 在独立进程里真执行（不是只接线）。
// 这是「桌宠 = 独立应用、独立跑命令」的关键验证：不依赖 DSH 引擎，工具也能真跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgent } from '../src/agent-runtime.js';
import { queryCore } from '../src/core-terminal.js';

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-agent-'));

test('独立命令执行：write_diary 真写文件，read_diary 读回', async () => {
  const dir = tmpdir();
  const agent = createAgent(
    { enabled: true, workspaceRoot: dir, allowedLevels: ['read', 'write'] },
    { fs, diaryDir: path.join(dir, 'memory'), now: () => new Date('2026-12-06T00:00:00Z') },
  );
  const w = await agent.tool('write_diary', { text: '独立命令执行实测', mood: 'calm' });
  assert.equal(w.ok, true, `写日记失败：${w.error}`);
  const r = await agent.tool('read_diary', { limit: 5 });
  assert.equal(r.ok, true, `读日记失败：${r.error}`);
  const blob = JSON.stringify(r.result);
  assert.ok(blob.includes('独立命令执行实测'), '日记内容应能读回');
});

test('独立命令执行：agent.run 决定调工具 → 工具真执行（mock complete）', async () => {
  const dir = tmpdir();
  const agent = createAgent(
    { enabled: true, workspaceRoot: dir, allowedLevels: ['read', 'write'] },
    {
      fs,
      diaryDir: path.join(dir, 'memory'),
      now: () => new Date('2026-12-06T00:00:00Z'),
      // complete 走 deps（run 用 deps.complete）；第一次回复让她调 write_diary，第二次收尾。
      complete: async ({ messages }) => (messages.length === 0
        ? { tool: 'write_diary', args: { text: '来自 run 的日记', mood: 'ok' } }
        : { final: '记好了' }),
    },
  );
  const out = await agent.run('帮我记一条日记');
  assert.equal(out.status, 'done', `run 应完成：${JSON.stringify(out)}`);
  const step = out.steps?.[0];
  assert.equal(step?.tool, 'write_diary', `第一步应调 write_diary：${JSON.stringify(step)}`);
  assert.ok(step?.result?.ok !== false, `工具应真执行成功：${JSON.stringify(step?.result)}`);
});

test('独立全链路：queryCore(感知) → assistant(醒睡+工具+说什么)', async () => {
  const dir = tmpdir();
  // 1. 感知/世界模型：拿回当前语境下的回忆
  const q = queryCore({
    message: '帮我记一条日记：今天很开心',
    context: { venue: 'private', surface: 'pet', who: '主人', kind: 'message' },
    card: null,
    config: {},
  });
  assert.ok(Array.isArray(q?.memories), 'queryCore 应返回 memories 数组');
  // 2. 醒睡 + 工具 + 说什么：把感知到的回忆喂给 agent，验证工具真执行
  const agent = createAgent(
    { enabled: true, workspaceRoot: dir, allowedLevels: ['read', 'write'] },
    {
      fs,
      diaryDir: path.join(dir, 'memory'),
      now: () => new Date('2026-12-06T00:00:00Z'),
      complete: async ({ messages }) => (messages.length === 0
        ? { tool: 'write_diary', args: { text: '今天很开心', mood: 'joy' } }
        : { final: '记好了' }),
    },
  );
  const out = await agent.run('帮我记一条日记：今天很开心', { memories: q.memories ?? [] });
  assert.equal(out.status, 'done', `全链路 run 应完成：${JSON.stringify(out)}`);
  assert.equal(out.steps?.[0]?.tool, 'write_diary', '第一步应调 write_diary');
  assert.ok(out.steps?.[0]?.result?.ok !== false, '工具应真执行');
});
