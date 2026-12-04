import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWakeComplete, normalizeWakeModelConfig, planCloudCandidates, planWakeCandidates,
  DEFAULT_LOCAL_ENDPOINT, DEFAULT_LOCAL_MODEL,
} from '../src/wake-model.js';

// [localpatch:wake-model] 「醒/不醒」判定的两路模型：本地小模型优先 + DSH 云模型兜底。
// 这些用例钉住三件事：① 缺省不再指向 11434（那是 embedding 口，没有生成模型）；
// ② 本地失败/超时会自动落到云；③ 两家都没凭据时候选为空，调用方据此跳过而不是每轮刷失败日志。

const fakeProviders = [
  {
    id: 'chengxuji', apiKeyEnv: 'CHENGXUJI_API_KEY', baseURL: 'https://chengxuji.space/v1',
    models: [{ id: 'deepseek-v4.1-flash', input: ['text', 'image'] }, { id: 'deepseek-v4-pro', input: ['text'] }],
  },
  {
    id: 'dashscope', apiKeyEnv: 'DASHSCOPE_API_KEY', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [{ id: 'qwen-plus', input: ['text'] }],
  },
];
const credentials = { CHENGXUJI_API_KEY: 'sk-test', DASHSCOPE_API_KEY: 'sk-dash' };
const credentialValue = (name) => credentials[name] || '';
const joinChatEndpoint = (base) => String(base || '').replace(/\/+$/, '') + '/chat/completions';

test('两路模型：缺省落点是本机 18901 的 llama-server，不是 11434', () => {
  const cfg = normalizeWakeModelConfig({ enabled: true });
  assert.equal(cfg.local.endpoint, DEFAULT_LOCAL_ENDPOINT);
  assert.equal(cfg.local.model, DEFAULT_LOCAL_MODEL);
  assert.match(DEFAULT_LOCAL_ENDPOINT, /:18901\//);
  assert.doesNotMatch(DEFAULT_LOCAL_ENDPOINT, /11434/);
});

test('两路模型：旧配置的顶层 endpoint/model 仍然被当成「本地那一路」', () => {
  const cfg = normalizeWakeModelConfig({ enabled: true, endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5-27b' });
  assert.equal(cfg.local.endpoint, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(cfg.local.model, 'qwen2.5-27b');
});

test('两路模型：本地在前、云在后；云只看凭据不看 image 声明', () => {
  const plan = planWakeCandidates({
    config: { enabled: true, cloud: { provider: 'chengxuji', model: 'deepseek-v4.1-flash' } },
    providers: fakeProviders, preferred: { provider: 'chengxuji', model: 'deepseek-v4.1-flash' },
    credentialValue, joinChatEndpoint,
  });
  assert.equal(plan.lanes[0].lane, 'local');
  const cloud = plan.lanes.filter((l) => l.lane === 'cloud');
  assert.equal(cloud[0].name, 'chengxuji/deepseek-v4.1-flash');
  // deepseek-v4-pro / qwen-plus 只有 text，纯文本判定一样能用
  assert.ok(cloud.some((l) => l.name === 'chengxuji/deepseek-v4-pro'));
  assert.ok(cloud.some((l) => l.name === 'dashscope/qwen-plus'));
  assert.equal(cloud[0].endpoint, 'https://chengxuji.space/v1/chat/completions');
  assert.equal(cloud[0].key, 'sk-test');
});

test('两路模型：云一路不点名时跟着对话当前模型走', () => {
  const plan = planWakeCandidates({
    config: { enabled: true, cloud: { enabled: true } },
    providers: fakeProviders,
    preferred: { provider: 'chengxuji', model: 'deepseek-v4.1-flash' },
    credentialValue, joinChatEndpoint,
  });
  const cloud = plan.lanes.filter((l) => l.lane === 'cloud');
  assert.equal(cloud[0].name, 'chengxuji/deepseek-v4.1-flash');
});

test('两路模型：云一路最多试 3 家（本地挂了不能把几十个模型全试一遍）', () => {
  const many = [{ id: 'big', apiKeyEnv: 'K', baseURL: 'https://x/v1', models: Array.from({ length: 20 }, (_, i) => ({ id: 'm' + i })) }];
  const plan = planCloudCandidates({ config: { cloud: { enabled: true } }, providers: many, credentialValue: () => 'k', joinChatEndpoint });
  assert.equal(plan.candidates.length, 3);
  assert.equal(plan.candidates[0].model, 'm0');
  assert.ok(plan.skipped.some((s) => s.reason.startsWith('over-cap')));
});

test('两路模型：没凭据的供应商进 skipped，不占落点', () => {
  const only = [fakeProviders[0], { id: 'nokey', baseURL: 'https://x/v1', models: [{ id: 'm' }] }];
  const plan = planCloudCandidates({ config: { cloud: { enabled: true } }, providers: only, credentialValue: (n) => (n === 'CHENGXUJI_API_KEY' ? 'sk' : ''), joinChatEndpoint });
  assert.deepEqual(plan.skipped.map((s) => s.reason), ['no-key']);
  assert.ok(plan.candidates.every((c) => c.provider === 'chengxuji'));
});

test('两路模型：本地答了就不叫云；本地失败才落到云', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('18901')) return { ok: false, status: 503 };
    return { ok: true, json: async () => ({ choices: [{ message: { content: '不醒' } }] }) };
  };
  const complete = buildWakeComplete({
    config: { enabled: true, cloud: { provider: 'chengxuji', model: 'deepseek-v4.1-flash' } },
    providers: fakeProviders, preferred: { provider: 'chengxuji', model: 'deepseek-v4.1-flash' },
    credentialValue, joinChatEndpoint, fetchImpl,
  });
  assert.equal(await complete({ system: 'sys', text: '在吗' }), '不醒');
  assert.equal(calls[0].includes('18901'), true);
  assert.equal(calls[1].includes('chengxuji.space'), true);
  assert.equal(complete.lastLane, 'cloud/chengxuji/deepseek-v4.1-flash');
});

test('两路模型：本地通了就不碰云', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '醒' } }] }) };
  };
  const complete = buildWakeComplete({ config: { enabled: true }, providers: fakeProviders, credentialValue, joinChatEndpoint, fetchImpl });
  assert.equal(await complete({ system: 'sys', text: '在吗' }), '醒');
  assert.equal(calls.length, 1);
  assert.equal(complete.lastLane, 'local/qwen2.5-1.5b');
});

test('两路模型：全部落点失败时抛错（decideWake 会接住并放行）', async () => {
  const complete = buildWakeComplete({
    config: { enabled: true },
    providers: [], credentialValue: () => '', joinChatEndpoint,
    fetchImpl: async () => ({ ok: false, status: 502 }),
  });
  await assert.rejects(() => complete({ system: 's', text: 't' }), /全部落点失败/);
});

test('两路模型：两家都关就一个落点都没有（调用方据此静默跳过）', () => {
  const plan = planWakeCandidates({ config: { enabled: true, local: { enabled: false }, cloud: { enabled: false } } });
  assert.equal(plan.lanes.length, 0);
  const complete = buildWakeComplete({ config: { enabled: true, local: { enabled: false }, cloud: { enabled: false } } });
  assert.equal(complete.describe().lanes.length, 0);
});
