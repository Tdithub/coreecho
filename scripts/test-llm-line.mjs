// 全注入、零真实请求：fetch / 凭据 / 配置 / 时钟都由测试提供。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LLM_CANDIDATES, LLM_LINE_VERSION, createLlmLine, parseJsonLoose } from '../src/bridge/llm-line.js';

const KEYS = { DODO_API_KEY: 'key-dodo-ABC', DASHSCOPE_API_KEY: 'key-dash-XYZ' };
const reply = (content, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => ({ choices: [{ message: { content }, finish_reason: content ? 'stop' : 'length' }] }),
});

function harness(opts = {}) {
  const state = {
    clock: 1_700_000_000_000,
    requests: [],
    logs: [],
    settings: { memoryCard: { llm: { ...(opts.llm || {}) } } },
    keys: { ...KEYS, ...(opts.keys || {}) },
  };
  const deps = {
    // 桥接里 appendBridgeLog 落文件、log 打控制台；测试只收一份，避免同一句被记两次。
    log: () => {},
    appendBridgeLog: (m) => state.logs.push(String(m)),
    readUnifiedMemorySettings: () => state.settings,
    credentialValue: (name) => state.keys[name] || '',
    now: () => state.clock,
    fetchImpl: opts.fetchImpl || (async (url, init) => { state.requests.push({ url, init, body: JSON.parse(init.body) }); return reply('hello from ' + (opts.model || 'model')); }),
  };
  const line = createLlmLine(deps);
  return { line, state, advance: (ms) => { state.clock += ms; } };
}

test('版本与候选顺序固定，候选都带引用的环境变量名', () => {
  assert.equal(LLM_LINE_VERSION, 1);
  assert.ok(LLM_CANDIDATES.length >= 2);
  for (const c of LLM_CANDIDATES) {
    assert.ok(c.name && c.endpoint.startsWith('https://') && c.model && /_API_KEY$/.test(c.keyVar));
  }
});

test('宽松解析：围栏、裸 JSON、前后废话、坏 JSON', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('结果如下：{"a":[1,2]} 完毕'), { a: [1, 2] });
  assert.equal(parseJsonLoose('这不是 JSON'), null);
  assert.equal(parseJsonLoose(''), null);
});

test('没有凭据时 available 为假，调用不发起请求', async () => {
  const { line, state } = harness({ keys: { DODO_API_KEY: '', DASHSCOPE_API_KEY: '' } });
  assert.equal(line.available(), false);
  assert.equal(await line.complete({ text: 'hi' }), null);
  assert.equal(state.requests.length, 0);
});

test('enabled=false 时即使有凭据也零请求', async () => {
  const { line, state } = harness({ llm: { enabled: false } });
  assert.equal(line.available(), false);
  assert.equal(await line.complete({ text: 'hi' }), null);
  assert.equal(state.requests.length, 0);
});

test('正常调用：请求体形状正确，返回文本', async () => {
  const { line, state } = harness();
  const out = await line.complete({ system: '你是审阅者', text: '看看这段', maxTokens: 128, tag: 'persona' });
  assert.equal(out, 'hello from model');
  assert.equal(state.requests.length, 1);
  const { body } = state.requests[0];
  assert.equal(body.model, LLM_CANDIDATES[0].model);
  assert.equal(body.max_tokens, 128);
  assert.equal(body.temperature, 0);
  assert.deepEqual(body.messages, [{ role: 'system', content: '你是审阅者' }, { role: 'user', content: '看看这段' }]);
});

test('无 system 时只发一条 user；messages 直传时过滤掉无 role 的项', async () => {
  const a = harness();
  await a.line.complete({ text: 'only user' });
  assert.deepEqual(a.state.requests[0].body.messages, [{ role: 'user', content: 'only user' }]);
  const b = harness();
  await b.line.complete({ messages: [{ role: 'user', content: 'x' }, { content: 'bad' }, null] });
  assert.deepEqual(b.state.requests[0].body.messages, [{ role: 'user', content: 'x' }]);
});

test('空请求（无 text 无 messages）本地拒绝，零请求', async () => {
  const { line, state } = harness();
  assert.equal(await line.complete({ system: '只有 system' }), null);
  assert.equal(state.requests.length, 0);
  assert.ok(state.logs.some((m) => m.includes('空请求')));
});

test('401 进冷却，同一次调用里换下一家接棒', async () => {
  const seen = [];
  const { line } = harness({
    fetchImpl: async (url) => {
      seen.push(url);
      if (seen.length === 1) return { ok: false, status: 401, json: async () => ({}) };
      return reply('fallback ok');
    },
  });
  assert.equal(await line.complete({ text: 'hi' }), 'fallback ok');
  assert.equal(seen.length, 2);
  assert.ok(seen[0].includes('a6api'), '先打第一候选');
  assert.ok(seen[1].includes('dashscope'), '再接第二候选');
});

test('冷却期内不再尝试该家，只打剩下那家', async () => {
  const seen = [];
  const { line } = harness({
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.includes('a6api')) return { ok: false, status: 403, json: async () => ({}) };
      return reply('ok');
    },
  });
  await line.complete({ text: 'one' });
  const before = seen.filter((u) => u.includes('a6api')).length;
  await line.complete({ text: 'two' });
  assert.equal(seen.filter((u) => u.includes('a6api')).length, before, '冷却中不得重复打第一候选');
  assert.equal(line.stats().cooling.length, 1);
});

test('全部失败返回 null，失败日志 60s 只记一条', async () => {
  const { line, state } = harness({ fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) });
  for (let i = 0; i < 3; i++) assert.equal(await line.complete({ text: 'x', tag: 'probe' }), null);
  const failLines = state.logs.filter((m) => m.includes('调用失败'));
  assert.equal(failLines.length, 1, '60s 内只记一条失败日志');
  assert.equal(line.stats().failures, 6, '两家各失败三次');
});

test('窗口配额满后安静跳过，不再发请求', async () => {
  const { line, state } = harness({ llm: { maxPerWindow: 1 } });
  assert.equal(await line.complete({ text: 'a' }), 'hello from model');
  const n = state.requests.length;
  assert.equal(await line.complete({ text: 'b' }), null);
  assert.equal(state.requests.length, n, '配额满不得再发请求');
});

test('窗口过期后配额恢复', async () => {
  const h = harness({ llm: { maxPerWindow: 1, windowMs: 60_000 } });
  await h.line.complete({ text: 'a' });
  h.advance(61_000);
  assert.equal(await h.line.complete({ text: 'b' }), 'hello from model');
  assert.equal(h.state.requests.length, 2);
});

test('超时当失败处理，返回 null 且日志点明超时', async () => {
  const { line, state } = harness({
    fetchImpl: async () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; },
  });
  assert.equal(await line.complete({ text: 'slow', timeoutMs: 1000 }), null);
  assert.ok(state.logs.some((m) => m.includes('超时')));
  assert.equal(line.stats().cooling.length, 0, '超时不进冷却');
});

test('返回空内容视为失败并尝试下一家', async () => {
  const seen = [];
  const { line } = harness({
    fetchImpl: async (url) => { seen.push(url); return seen.length === 1 ? reply('') : reply('second'); },
  });
  assert.equal(await line.complete({ text: 'x' }), 'second');
  assert.equal(seen.length, 2);
});

test('completeJson 解析围栏 JSON；坏 JSON 返回 null 不抛', async () => {
  const ok = harness({ fetchImpl: async () => reply('```json\n{"verdict":"keep","score":0.8}\n```') });
  assert.deepEqual(await ok.line.completeJson({ text: 'q' }), { verdict: 'keep', score: 0.8 });
  const bad = harness({ fetchImpl: async () => reply('我觉得还行') });
  assert.equal(await bad.line.completeJson({ text: 'q' }), null);
});

test('describe 只报有没有 key，绝不回显 key 内容', async () => {
  const { line } = harness();
  const info = line.describe();
  assert.equal(info.enabled, true);
  assert.equal(info.candidates.length, LLM_CANDIDATES.length);
  for (const c of info.candidates) assert.equal(c.hasKey, true);
  const dump = JSON.stringify([info, line.stats()]);
  for (const v of Object.values(KEYS)) assert.ok(!dump.includes(v), '不得泄露凭据');
});

test('自定义候选可覆盖默认列表，非法项被忽略', async () => {
  const { line, state } = harness({
    llm: {
      candidates: [
        { name: 'mine', endpoint: 'https://example.invalid/v1/chat/completions', model: 'm1', keyVar: 'DODO_API_KEY' },
        { endpoint: 'no-model' },
        null,
      ],
    },
  });
  assert.equal(await line.complete({ text: 'x' }), 'hello from model');
  assert.equal(state.requests[0].url, 'https://example.invalid/v1/chat/completions');
  assert.equal(state.requests[0].body.model, 'm1');
});
