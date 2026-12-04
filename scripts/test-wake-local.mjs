import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideWake, buildWakePrompt, parseWakeAnswer, normalizeWakeDecisionConfig } from '../src/wake-decision.js';
import { discoverLocalModels, buildLocalComplete } from '../src/local-models.js';

test('醒/睡门控：LLM 说醒 → wake=true；说不醒 → false；说别的 → null', async () => {
  assert.equal(parseWakeAnswer('醒'), true);
  assert.equal(parseWakeAnswer('不醒'), false);
  assert.equal(parseWakeAnswer('今天天气不错'), null);

  const on = await decideWake({ message: 'hi', config: { enabled: true, shadow: false }, complete: async () => '醒' });
  assert.equal(on.wake, true);
  const off = await decideWake({ message: 'hi', config: { enabled: true, shadow: false }, complete: async () => '不醒' });
  assert.equal(off.wake, false);
});

test('醒/睡门控：默认关 / 无模型 → wake=null', async () => {
  const disabled = await decideWake({ message: 'hi' });
  assert.equal(disabled.wake, null);
  assert.equal(disabled.reason, 'disabled');
  const noModel = await decideWake({ message: 'hi', config: { enabled: true } });
  assert.equal(noModel.reason, 'no-model');
});

test('prompt 拼装：含场景/语气/记忆/世界模型，不含敏感正文', () => {
  const p = buildWakePrompt({
    message: '在吗', scene: { venue: 'qq-private', privacy: 'private' }, tone: { tone: '闲聊' },
    memories: [{ title: '一起修电脑' }], cognition: { kg: ['主人=土豆'], will: '想知道今天', feel: '亲近' },
  });
  assert.match(p, /qq-private/);
  assert.match(p, /一起修电脑/);
  assert.match(p, /主人=土豆/);
});

test('本地模型文件夹：发现 models.json + 生成 complete', async () => {
  const fs = {
    readdirSync: () => ['models.json', 'x.gguf'],
    readFileSync: (f) => (f.endsWith('models.json') ? JSON.stringify([{ name: 'qwen27b', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5-27b' }]) : ''),
  };
  const found = discoverLocalModels('/state/local-models', fs);
  assert.equal(found.models.length, 1);
  assert.equal(found.models[0].name, 'qwen27b');

  const complete = buildLocalComplete(found.models[0], {
    fetchFn: async (url, opts) => {
      assert.equal(url, 'http://127.0.0.1:11434/v1/chat/completions');
      const body = JSON.parse(opts.body);
      assert.equal(body.model, 'qwen2.5-27b');
      return { ok: true, json: async () => ({ choices: [{ message: { content: '醒' } }] }) };
    },
  });
  assert.equal(await complete({ system: 'sys', text: '在吗' }), '醒');
});
