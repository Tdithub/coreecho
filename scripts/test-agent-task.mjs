import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerAgentTask, resolveAgentComplete } from '../plugins/coreecho-plus/host/agent-task.js';

// 设计（世界模型三段式的第二段）：醒/睡交给小模型二分类，行动交给 agent-loop 的多步循环。
// 这一层只负责「挂成工具 + 权限分级 + 影子拦截」，模型由宿主注入（这里注入假 complete）。
// 断言六件事：默认关不注册、没模型会报错、影子不执行、真执行会执行、权限分级挡住 write、注入优先。

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-agent-task-'));
const shadowFile = path.join(tmp, 'agent-task-shadow.jsonl');

const makeCtx = () => {
  const registered = [];
  return {
    registered,
    ctx: { get: (name) => (name === 'tools' ? { register: (tool) => { registered.push(tool); return () => {}; } } : undefined) },
  };
};

// ① 默认关：不注册、返回 disposer。
{
  const { registered, ctx } = makeCtx();
  const dispose = registerAgentTask(ctx, { enabled: false, log: () => {} });
  assert.equal(registered.length, 0, 'agent.enabled 不为 true 时不应该注册 agent_task');
  assert.equal(typeof dispose, 'function');
}

// ② 无模型：注册了但调用时报 AGENT_TASK_NO_MODEL（modelsDir 指空目录）。
{
  const { registered, ctx } = makeCtx();
  const emptyDir = path.join(tmp, 'no-models');
  fs.mkdirSync(emptyDir, { recursive: true });
  const dispose = registerAgentTask(ctx, { enabled: true, modelsDir: emptyDir, shadowFile, log: () => {} });
  const tool = registered.find((t) => t.name === 'agent_task');
  assert.ok(tool, 'agent.enabled=true 时应注册 agent_task');
  await assert.rejects(() => tool.execute({ request: '看看桌面有什么' }), /没有可用的行动模型/);
  dispose();
}

// ③ 影子：模型想调 read_file，循环里的 execTool 被换成「只记录不执行」。
{
  const { registered, ctx } = makeCtx();
  const calls = [];
  const complete = async ({ messages }) => {
    calls.push(messages.length);
    if (calls.length === 1) return JSON.stringify({ tool: 'read_file', args: { path: 'notes.txt' } });
    return JSON.stringify({ final: '文件里是三行待办。' });
  };
  const dispose = registerAgentTask(ctx, { enabled: true, complete, shadow: true, maxSteps: 3, shadowFile, log: () => {} });
  const tool = registered.find((t) => t.name === 'agent_task');
  const out = await tool.execute({ request: '看看 notes.txt 写了什么' });

  assert.equal(out.shadow, true);
  assert.equal(out.status, 'done');
  assert.equal(out.answer, '文件里是三行待办。');
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].tool, 'read_file');
  assert.equal(out.steps[0].result?.notExecuted, true, '影子模式下工具调用必须是「未执行」');

  const rows = fs.readFileSync(shadowFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].shadow, true);
  assert.deepEqual(rows[0].intended, [{ tool: 'read_file', args: { path: 'notes.txt' } }]);
  dispose();
}

// ④ 真执行：shadow:false 时真的读盘（用临时目录里的文件验证）。
{
  const { registered, ctx } = makeCtx();
  const noteFile = path.join(tmp, 'real.txt');
  fs.writeFileSync(noteFile, '真的读到了', 'utf8');
  let step = 0;
  const complete = async () => {
    step += 1;
    if (step === 1) return JSON.stringify({ tool: 'read_file', args: { path: noteFile } });
    return JSON.stringify({ final: '读到了。' });
  };
  const dispose = registerAgentTask(ctx, { enabled: true, complete, shadow: false, maxSteps: 3, shadowFile, workspaceRoot: tmp, log: () => {} });
  const tool = registered.find((t) => t.name === 'agent_task');
  const out = await tool.execute({ request: `读 ${noteFile}` });
  assert.equal(out.shadow, false);
  assert.equal(out.steps[0].result?.ok, true, '真执行应该拿到工具结果');
  assert.ok(String(out.steps[0].result?.result ?? '').includes('真的读到了'), '真执行应该读到文件内容');
  dispose();
}

// ⑤ 权限分级：allowedLevels 只有 read 时，模型挑 write_file 会被拒（denied 记在步骤里）。
{
  const { registered, ctx } = makeCtx();
  let step = 0;
  const complete = async () => {
    step += 1;
    if (step === 1) return JSON.stringify({ tool: 'write_file', args: { path: 'x.txt', content: 'hi' } });
    return JSON.stringify({ final: '没权限，我放弃。' });
  };
  const dispose = registerAgentTask(ctx, { enabled: true, complete, shadow: false, maxSteps: 2, allowedLevels: ['read'], shadowFile, log: () => {} });
  const tool = registered.find((t) => t.name === 'agent_task');
  const out = await tool.execute({ request: '写个文件' });
  assert.equal(out.steps[0].denied, 'write', 'write 级工具在只读白名单下必须被拒');
  assert.equal(fs.existsSync(path.join(process.cwd(), 'x.txt')), false, '被拒的工具不能真的执行');
  dispose();
}

// ⑥ 注入优先于注册表。
{
  const injected = async () => JSON.stringify({ final: 'ok' });
  const resolved = resolveAgentComplete({ complete: injected });
  assert.equal(resolved.source, 'injected');
  assert.equal(resolved.complete, injected);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('agent task wiring OK');
