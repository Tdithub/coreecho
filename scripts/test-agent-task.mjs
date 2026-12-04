import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAgentSystem, registerAgentTask, resolveAgentComplete, userModelFacts } from '../plugins/coreecho-plus/host/agent-task.js';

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

// ⑦ 世界模型拼进 system：知识（一种/可以）+ 记的几件事 + 输出契约。
// 注意 targetOf：记忆卡里的目标只有 'owner' / 'self' / `qq:<id>`，所以好感/回想要用这些名字。
{
  const records = [
    { id: 'r1', gist: '主人昨天说想安静两天', text: '主人昨天说想安静两天', tags: ['owner'], createdAt: '2026-12-01T10:00:00Z', importance: 70, eValencePos: 0.2, eValenceNeg: 0.6, weight: 2 },
    { id: 'r2', gist: '主人让我别半夜找他', text: '主人让我别半夜找他', tags: ['owner'], createdAt: '2026-12-02T10:00:00Z', importance: 60, eValencePos: 0.3, eValenceNeg: 0.4, weight: 1.5 },
  ];
  const built = buildAgentSystem({ request: '帮主人看看今天的日程', target: 'owner', records, now: Date.parse('2026-12-04T12:00:00Z') });
  assert.ok(built.system.includes('【输出】'), 'system 必须带输出契约');
  assert.ok(built.system.includes('你记得的几件事'), `应该带回想的记忆：${built.system}`);
  assert.ok(built.system.includes('【你对owner的感觉】'), `应该带对目标的感觉：${built.system}`);

  // 知识那一段来自记忆卡里的三元组（「X是一种Y」「X可以Y」）。
  const kgRecords = [
    { id: 'k1', gist: '小满是一种猫', text: '小满是一种猫', createdAt: '2026-12-01T10:00:00Z' },
    { id: 'k2', gist: '小满可以坐电梯', text: '小满可以坐电梯', createdAt: '2026-12-02T10:00:00Z' },
  ];
  const known = buildAgentSystem({ request: '小满呢', target: '小满', records: kgRecords, now: Date.parse('2026-12-04T12:00:00Z') });
  assert.ok(known.cognition?.knowledge, '有 target 时应算出知识快照');
  assert.ok(known.cognition.knowledge.是一种.includes('猫'), `应推出「小满是一种猫」：${JSON.stringify(known.cognition.knowledge)}`);
  assert.ok(known.system.includes('小满是一种猫'), `system 里要出现这条知识：${known.system}`);

  // 抽不出三元组时也不能崩：只少一段，不丢契约。
  const bare = buildAgentSystem({ request: '随便看看', records: [] });
  assert.ok(bare.system.includes('【输出】'));
  assert.equal(bare.cognition?.knowledge ?? null, null);

  // 用户认知卡：稳定的说法进「我知道的关于你」，从磁盘读（user-model.json）。
  const umDir = path.join(tmp, 'um');
  fs.mkdirSync(umDir, { recursive: true });
  fs.writeFileSync(path.join(umDir, 'user-model.json'), JSON.stringify({
    version: 1,
    subject: { id: 'owner', name: '主人' },
    updatedAt: '2026-12-04T00:00:00.000Z',
    entries: [
      { id: 'um-preference-a', kind: 'preference', label: '喜欢门德尔松', statement: '喜欢门德尔松', status: 'stable', confidence: 0.8, evidenceIds: ['r1'], occurrences: 2, spanDays: 18, quote: '我最近很喜欢听门德尔松的钢琴曲' },
      { id: 'um-dislike-b', kind: 'dislike', label: '不喜欢太吵', statement: '不喜欢太吵', status: 'recent', confidence: 0.7, evidenceIds: ['r3'], occurrences: 1, spanDays: 0, quote: '我不喜欢太喧闹的场合' },
      { id: 'um-hyp', kind: 'fact', label: '也许是程序员', statement: '也许是程序员', status: 'hypothesis', confidence: 0.4, evidenceIds: [], occurrences: 0, spanDays: 0, quote: '' },
    ],
    tensions: [],
  }), 'utf8');
  const facts = userModelFacts(6, umDir);
  assert.equal(facts.length, 2, `只取 stable/recent（假设不生效），实际 ${JSON.stringify(facts)}`);
  assert.equal(facts[0], '喜欢门德尔松', 'stable 排前面');
  const withFacts = buildAgentSystem({ request: '放首歌', target: 'owner', records: [], facts, now: 0 });
  assert.ok(withFacts.system.includes('【我知道的关于你】'), withFacts.system);
  assert.ok(withFacts.system.includes('- 喜欢门德尔松'));
  assert.ok(!withFacts.system.includes('也许是程序员'), '假设不进提示词');
  const noFacts = buildAgentSystem({ request: '放首歌', records: [], facts: [] });
  assert.ok(!noFacts.system.includes('【我知道的关于你】'), '没有事实时不留空标题');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('agent task wiring OK');
