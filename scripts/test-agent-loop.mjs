import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAgentResponse, runAgentLoop, assistant } from '../src/agent-loop.js';

test('解析 LLM 返回：final / tool / 围栏 / 裸字符串', () => {
  assert.deepEqual(parseAgentResponse('{"final":"好了"}'), { final: '好了' });
  assert.deepEqual(parseAgentResponse('{"tool":"read_file","args":{"path":"a"}}'), { tool: 'read_file', args: { path: 'a' } });
  assert.deepEqual(parseAgentResponse('```json\n{"final":"ok"}\n```'), { final: 'ok' });
  assert.deepEqual(parseAgentResponse('直接回答'), { final: '直接回答' });
});

test('单步直接给最终回答', async () => {
  const out = await runAgentLoop({ request: '你好', complete: async () => ({ final: '你好！' }) });
  assert.equal(out.status, 'done');
  assert.equal(out.answer, '你好！');
  assert.equal(out.steps.length, 0);
});

test('多步：想→做→看→再做，直到最终回答', async () => {
  const calls = [];
  const out = await runAgentLoop({
    request: '把 a.txt 读出来',
    tools: ['read_file'],
    deps: { fs: { readFileSync: () => '内容XYZ' }, workspaceRoot: '/ws' },
    complete: async ({ messages }) => {
      calls.push(messages.length);
      if (messages.length === 0) return { tool: 'read_file', args: { path: 'a.txt' } };
      return { final: '内容是XYZ' };
    },
  });
  assert.equal(out.status, 'done');
  assert.equal(out.answer, '内容是XYZ');
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].tool, 'read_file');
  assert.equal(out.steps[0].result.result, '内容XYZ');
});

test('越权工具被拒绝并继续（不执行）', async () => {
  const out = await runAgentLoop({
    request: 'run',
    tools: ['run_command'],
    allowedLevels: ['read'], // 默认不含 terminal
    deps: { exec: async () => ({ stdout: 'x', stderr: '', code: 0 }), workspaceRoot: '/ws' },
    complete: async ({ messages }) => {
      if (messages.length === 0) return { tool: 'run_command', args: { command: 'ls' } };
      return { final: '被拒后我改口了' };
    },
  });
  assert.equal(out.status, 'done');
  assert.equal(out.steps[0].denied, 'terminal');
});

test('步数上限 / 模型不可用', async () => {
  const max = await runAgentLoop({ request: 'x', maxSteps: 2, complete: async () => ({ tool: 'parse_json', args: { text: '{}' } }) });
  assert.equal(max.status, 'max-steps');
  const none = await runAgentLoop({ request: 'x' });
  assert.equal(none.status, 'model-unavailable');
});

test('assistant 与 cognize 咬合', async () => {
  const out = await assistant({
    request: '该不该信主人', purpose: 'decide', memories: [], V_cur: 0, target: 'owner',
    complete: async () => ({ final: '证据不足，先不判断' }),
  });
  assert.equal(out.status, 'done');
  assert.ok(out.cognition, '有认知结果');
});

test('assistant 带 basis：purpose + recalled（做了依据，供审计追意图/记忆）', async () => {
  const out = await assistant({
    request: '帮我记一条日记', purpose: 'answer', memories: [], V_cur: 0,
    complete: async ({ messages }) => (messages.length === 0
      ? { tool: 'write_diary', args: { text: '今天很开心' } }
      : { final: '记好了' }),
  });
  assert.equal(out.status, 'done');
  assert.ok(out.basis, '应有 basis 依据');
  assert.equal(out.basis.purpose, 'answer');
  assert.ok(Array.isArray(out.basis.recalled), 'recalled 应是数组');
  // 每条步骤也带着「做了什么」；basis 里是「为什么做 + 依据哪些记忆」。
  assert.ok(out.steps.length >= 1, '有工具步骤');
  assert.equal(out.steps[0].tool, 'write_diary');
});
