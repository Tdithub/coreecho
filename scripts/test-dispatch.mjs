/**
 * scripts/test-dispatch.mjs — coreecho 调度中枢工具（coreecho_dispatch）单测
 *
 * 覆盖：开关 / 工具注册（name+parameters+output）/ execute 起子 agent / 结果写 memory-inbox（注入 mock）/ 无 goal / 无 agent。
 * 用 mock ctx（subagents/tools 注入），不真起子 agent、不真写 memory-inbox。
 */
import { registerDispatch } from '../plugins/coreecho-plus/host/dispatch.js';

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

function makeHarness(enabled, { result } = {}) {
  const state = { tools: [], activations: [], memory: [], disposers: [] };
  const ctx = {
    get(name) {
      if (name === 'tools') {
        return {
          register(tool) {
            state.tools.push(tool);
            return () => {};
          },
        };
      }
      if (name === 'subagents') {
        return {
          async startActivation(spec) {
            state.activations.push(spec);
            return {
              result: Promise.resolve(result ?? {
                output: [{ type: 'text', text: '查到的结果文本' }],
                stopReason: 'completed',
              }),
              async dispose() {},
            };
          },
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
  const writeMemory = (goal, text) => { state.memory.push({ goal, text }); };
  const disposer = registerDispatch(ctx, { enabled, log: () => {}, writeMemory });
  state.disposers.push(disposer);
  return { ctx, state };
}

async function main() {
  // 1. 开关：enabled=false 不注册任何工具。
  {
    const { state } = makeHarness(false);
    ok('disabled 不注册工具', state.tools.length === 0);
    ok('disabled 不起子 agent', state.activations.length === 0);
  }

  // 2. enabled=true：注册 coreecho_dispatch 工具，字段齐全。
  {
    const { state } = makeHarness(true);
    ok('enabled 注册 1 个工具', state.tools.length === 1);
    const tool = state.tools[0];
    ok('工具名 coreecho_dispatch', tool?.name === 'coreecho_dispatch');
    ok('parameters 是 object-rooted', tool?.parameters?.type === 'object');
    ok('goal 必填', Array.isArray(tool?.parameters?.required) && tool.parameters.required.includes('goal'));
    ok('output.render 是函数', typeof tool?.output?.render === 'function');
    ok('output.schema 是对象', tool?.output?.schema && typeof tool.output.schema === 'object');
    ok('execute 是函数', typeof tool?.execute === 'function');
    ok('description 非空', typeof tool?.description === 'string' && tool.description.length > 10);
  }

  // 3. execute：无 goal 报 DISPATCH_NO_GOAL。
  {
    const { state } = makeHarness(true);
    const tool = state.tools[0];
    await throwsCode('无 goal 报 DISPATCH_NO_GOAL', () => tool.execute({}, { agent: {} }), 'DISPATCH_NO_GOAL');
  }

  // 4. execute：无 agent 报 DISPATCH_NO_AGENT。
  {
    const { state } = makeHarness(true);
    const tool = state.tools[0];
    await throwsCode('无 agent 报 DISPATCH_NO_AGENT', () => tool.execute({ goal: '查天气' }, {}), 'DISPATCH_NO_AGENT');
  }

  // 5. execute：正常起 spawn 子 agent + 拿结果 + 写 memory + 返回。
  {
    const agent = { id: 'agent-1' };
    const { state } = makeHarness(true, {
      result: { output: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }], stopReason: 'completed' },
    });
    const tool = state.tools[0];
    const out = await tool.execute({ goal: '查 XX' }, { agent, signal: { aborted: false } });

    ok('起 1 个子 agent', state.activations.length === 1);
    const spec = state.activations[0];
    ok('provider=spawn', spec?.provider === 'spawn');
    ok('agentPreset=coreecho-dispatch', spec?.agentPreset === 'coreecho-dispatch');
    ok('parent=当前 agent', spec?.parent === agent);
    ok('prompt 含目标', spec?.prompt?.[0]?.type === 'text' && spec.prompt[0].text === '查 XX');
    ok('返回 goal', out?.goal === '查 XX');
    ok('返回 stopReason', out?.stopReason === 'completed');
    ok('多 text 块拼接', out?.text === 'AB');
    ok('写 memory 1 次', state.memory.length === 1);
    ok('memory 含目标+结果', state.memory[0]?.goal === '查 XX' && state.memory[0]?.text === 'AB');
  }

  // 6. execute：结果为空文本不写 memory。
  {
    const agent = { id: 'agent-2' };
    const { state } = makeHarness(true, {
      result: { output: [{ type: 'text', text: '   ' }], stopReason: 'completed' },
    });
    const tool = state.tools[0];
    const out = await tool.execute({ goal: '空结果' }, { agent });
    ok('空结果不写 memory', state.memory.length === 0);
    ok('空结果 text 为空串', out?.text === '');
  }

  // 7. renderResult：返回 text block（JSON 字符串）。
  {
    const { state } = makeHarness(true);
    const tool = state.tools[0];
    const blocks = tool.output.render({ goal: 'x' }, { a: 1 });
    ok('renderResult 返回 1 个 text block', blocks?.length === 1 && blocks[0]?.type === 'text');
    ok('renderResult 是 JSON 字符串', blocks[0]?.text === JSON.stringify({ a: 1 }));
  }

  console.log(`\n${passed}/${passed + failed} passed`);
  if (failed > 0) {
    console.error('FAILED:', failures.join(', '));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('test-dispatch 崩了：', e);
  process.exit(1);
});
