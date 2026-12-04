// 场景：本地模型文件夹（<state>/local-models/models.json）接管「醒/睡」本地那一路
// 目的：换本地模型 = 改一个 JSON，不用改 config.json；配置里没登记时退回原样。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverLocalModels, localModelsDir } from '../src/local-models.js';
import { buildWakeComplete } from '../src/wake-model.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-local-models-'));
const stateDir = path.join(root, 'state');
const dir = localModelsDir(stateDir);
fs.mkdirSync(dir, { recursive: true });

// 1) 没注册文件：空列表，不炸
const empty = discoverLocalModels(dir, fs);
assert.equal(empty.ok, true);
assert.deepEqual(empty.models, []);
assert.equal(dir, path.join(stateDir, 'local-models'));

// 2) 注册表：按名字登记，endpoint + model 齐全
fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify([
  { name: 'qwen2.5-1.5b', endpoint: 'http://127.0.0.1:18901/v1/chat/completions', model: 'qwen2.5-1.5b' },
  { name: 'qwen3-27b', endpoint: 'http://127.0.0.1:18902/v1/chat/completions', model: 'qwen3:27b' },
  { name: '占位但没端口' },
]), 'utf8');
const found = discoverLocalModels(dir, fs);
assert.equal(found.ok, true);
assert.equal(found.models.length, 3);
assert.equal(found.models[1].model, 'qwen3:27b');

// 3) 复算 bridge 的合并语义：名字命中注册表 → 用注册表的 endpoint/model
const merge = (base, models) => {
  const local = { ...(base.local ?? {}) };
  const want = String(local.model ?? '').trim();
  const hit = want ? models.find((m) => m.name === want || m.model === want) : (models.length === 1 ? models[0] : null);
  if (!hit || !hit.endpoint || !(hit.model || hit.name)) return base;
  return { ...base, local: { ...local, endpoint: hit.endpoint, model: hit.model || hit.name } };
};
const merged = merge({ local: { model: 'qwen3-27b', timeoutMs: 9000 } }, found.models);
assert.equal(merged.local.endpoint, 'http://127.0.0.1:18902/v1/chat/completions');
assert.equal(merged.local.model, 'qwen3:27b');
assert.equal(merged.local.timeoutMs, 9000, '其余字段必须原样保留');
assert.equal(merge({ local: { model: '没登记的' } }, found.models).local.endpoint, undefined, '没登记就退回原样');
assert.equal(merge({ local: { model: '占位但没端口' } }, found.models).local.endpoint, undefined, '没端口的登记只当占位');

// 4) 真跑一遍：合并后的配置确实把请求打到注册表那个口
const calls = [];
const fetchImpl = async (url, init) => {
  calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '醒' } }] }) };
};
const complete = buildWakeComplete({
  config: merged,
  providers: [],
  credentialValue: () => null,
  joinChatEndpoint: (u) => u,
  fetchImpl,
});
const answer = await complete({ system: 's', text: 't' });
assert.equal(String(answer).includes('醒'), true);
assert.equal(calls.length, 1);
assert.equal(calls[0].url, 'http://127.0.0.1:18902/v1/chat/completions');
assert.equal(calls[0].body.model, 'qwen3:27b');

// 5) 接线形状：bridge 里必须有这段接线，且走的是 wakeDecisionConfig()
const src = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
assert.ok(src.includes('[wiring:local-models]'), 'bridge 里应有 local-models 接线标记');
assert.ok(src.includes('const dir = process.env.COREECHO_LOCAL_MODELS_DIR || localModelsDir(STATE_DIR);'), '目录要可被环境变量覆盖（测试/迁移用）');
assert.ok(src.includes('      config: wakeDecisionConfig(),'), '醒/睡判定必须读合并后的配置');

fs.rmSync(root, { recursive: true, force: true });
console.log('local-models wiring OK');
