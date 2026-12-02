/**
 * scripts/test-cua-service.mjs — coreecho CUA backend + 注册层 的离线/集成测试
 *
 * 覆盖：
 *   1. 开关：cua.enabled=false 时 registerCua 完全不注册（无 provider/tool/prompt）。
 *   2. 注册：enabled=true 时注册 computerUse provider('coreecho-cua') + 工具 'cua' + prompt。
 *   3. execute：真实 spawn helper，验证 getCapabilities / listWindows / screenshot 往返。
 *   4. renderResult：非截图回 text；截图回 text(metadata) + image(attachment)。
 *
 * 运行：node scripts/test-cua-service.mjs
 */
import assert from 'node:assert/strict';
import { registerCua } from '../plugins/coreecho-plus/host/cua.js';

let passed = 0;
function ok(name) { passed += 1; console.log(`  ✓ ${name}`); }

const cleanups = [];

// —— mock ctx + services ——
function makeHarness({ enabled }) {
  const state = {
    provider: null,
    tool: null,
    prompt: null,
    disposers: [],
    saveImagesCalls: [],
  };
  const services = {
    computerUse: {
      register(name) { state.provider = name; return () => {}; },
    },
    tools: {
      register(def) { state.tool = def; return () => {}; },
    },
    systemPrompt: {
      getSectionOrder() { return 3000; },
      section(p) { state.prompt = p; return () => {}; },
    },
    attachments: {
      async saveImages(inputs) {
        state.saveImagesCalls.push(inputs);
        return inputs.map((_, i) => ({ attachmentId: `sha256:test-${i}`, name: `shot-${i}.png`, width: 2048, height: 1152, mediaType: 'image/png', bytes: 12345 }));
      },
    },
  };
  const ctx = {
    get(name) { return services[name]; },
    effect(gen) {
      const it = gen();
      let r = it.next();
      while (!r.done) { state.disposers.push(r.value); r = it.next(r.value); }
      return () => { for (const d of state.disposers) { try { d?.(); } catch {} } };
    },
  };
  registerCua(ctx, { enabled, log: () => {} });
  cleanups.push(() => { for (const d of state.disposers) { try { d?.(); } catch {} } });
  return { ctx, state };
}

// —— 1. 开关：disabled ——
{
  const { state } = makeHarness({ enabled: false });
  assert.equal(state.provider, null, 'disabled 时不应注册 provider');
  assert.equal(state.tool, null, 'disabled 时不应注册 tool');
  assert.equal(state.prompt, null, 'disabled 时不应注册 prompt');
  ok('开关：enabled=false 完全不注册');
}

// —— 2. 注册：enabled ——
{
  const { state } = makeHarness({ enabled: true });
  assert.equal(state.provider, 'coreecho-cua', 'provider 名');
  assert.equal(state.tool?.name, 'cua', '工具名');
  assert.equal(state.prompt?.name, 'computer-use:coreecho-cua', 'prompt 名');
  assert.ok(state.tool?.parameters?.type === 'object', 'parameters 是 object-rooted schema');
  assert.ok(state.tool?.parameters?.required?.includes('method'), 'method 必填');
  assert.ok(Array.isArray(state.tool?.parameters?.properties?.method?.enum), 'method 有 enum');
  assert.equal(typeof state.tool?.output?.render, 'function', 'output.render 是函数');
  assert.equal(typeof state.tool?.execute, 'function', 'execute 是函数');
  ok('注册：provider + tool + prompt 齐全');
}

// —— 3+4. execute 集成 + renderResult ——
{
  const { state } = makeHarness({ enabled: true });
  const { execute, output } = state.tool;

  const caps = await execute({ method: 'getCapabilities' }, {});
  assert.equal(caps.platform, 'win32', 'getCapabilities.platform');
  assert.equal(caps.coordinateSpace, 'screenshot-pixels', 'coordinateSpace');
  assert.ok(Array.isArray(caps.methods) && caps.methods.includes('screenshot'), 'methods 含 screenshot');
  ok('execute getCapabilities 往返');

  const wins = await execute({ method: 'listWindows', appHandle: 'coopanion.exe' }, {});
  assert.ok(Array.isArray(wins), 'listWindows 返回数组');
  if (wins.length) {
    assert.ok(Number.isInteger(wins[0].windowId), 'windowId 是整数');
    assert.ok(typeof wins[0].title === 'string', 'title 是字符串');
  }
  ok('execute listWindows 往返');

  const shot = await execute({ method: 'screenshot' }, {});
  assert.equal(shot.mimeType, 'image/png', 'screenshot.mimeType');
  assert.ok(shot.attachment, 'screenshot 有 attachment');
  assert.equal(shot.attachment.attachmentId, 'sha256:test-0', 'attachmentId');
  assert.equal(state.saveImagesCalls.length, 1, 'saveImages 调用一次');
  assert.ok(state.saveImagesCalls[0][0].data instanceof Uint8Array, 'saveImages 收到 Uint8Array');
  assert.equal(state.saveImagesCalls[0][0].mediaType, 'image/png', 'saveImages mediaType');
  ok('execute screenshot 走 attachments.saveImages');

  const rendered = output.render({ method: 'screenshot' }, shot);
  assert.equal(rendered.length, 2, 'screenshot render 两个 block');
  assert.equal(rendered[0].type, 'text', '第一个是 text');
  assert.equal(rendered[1].type, 'image', '第二个是 image');
  assert.equal(rendered[1].attachment, shot.attachment, 'image block 携带 attachment');
  assert.ok(!('data' in JSON.parse(rendered[0].text)), 'metadata 不含 data');
  assert.ok(!('mimeType' in JSON.parse(rendered[0].text)), 'metadata 不含 mimeType');
  ok('renderResult 截图 = text + image');

  const nonShot = await execute({ method: 'listApps' }, {});
  const renderedNon = output.render({ method: 'listApps' }, nonShot);
  assert.equal(renderedNon.length, 1, '非截图 render 单 block');
  assert.equal(renderedNon[0].type, 'text', '非截图是 text');
  ok('renderResult 非截图 = text');

  // 未知 method 报错
  await assert.rejects(
    () => execute({ method: 'getState' }, {}),
    (e) => e.code === 'NATIVE_UNKNOWN_METHOD' || /无效|cua method/.test(e.message),
    '未知 method 应报错',
  );
  ok('execute 未知 method 报错');
}

for (const fn of cleanups) { try { fn(); } catch {} }
console.log(`\ntest-cua-service: ${passed} passed`);
