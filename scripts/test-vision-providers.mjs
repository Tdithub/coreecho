// 看图候选「跟着 DSH 供应商配置走」的契约测试（src/vision-providers.js）。
//
// 起因 2026-12-03：bridge.js 里钉着一张三家候选常量表（dashscope / a6api 的 gpt-6.1-sol、terra），
// 而 DSH 的供应商早已换成 api.ideastead.com（apiKeyEnv GPT_API_KEY）。dodo 两家读的 DODO_API_KEY
// 在 ~/.dsh/.credentials.yaml 里根本不存在 → 每条图都在 \`if (!key) continue\` 处静默跳过，
// 用户看到的是「三个视觉供应商全失败」，其实一个都没被调用。
//
// 这个文件钉四件事：
//   1. patch 解析：providers/baseURL/apiKeyEnv/models[].input 能读出来，没声明 input = 不吃图；
//   2. 候选顺序：对话当前模型 → 同家其它 image 模型 → 其它家 image 模型，最多 4 个；
//   3. 跳过要留原因（unknown-provider / model-not-in-provider / not-image / no-base-url / no-key）；
//   4. 接线：bridge.js 与 VM harness 都得真的用上它（harness 会删顶层 import，漏注入就是全 500）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VISION_PROVIDERS_VERSION,
  MAX_DESCRIBE_CANDIDATES,
  joinChatEndpoint,
  parseProviderConfig,
  mergeProviders,
  findProfileDir,
  bundlePatchFiles,
  loadProviders,
  planDescribeCandidates,
} from '../src/vision-providers.js?rev=20261206-v14';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { failed += 1; console.log('  ✗ ' + name + '：' + (e?.message ?? e)); }
}
function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vision-providers-' + tag + '-'));
}

// 和 ~/.dsh/profiles/desktop/cordis.patch.yml 同构的片段（真实的那个 16KB，这里只留结构）
const PATCH = [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      oc-go:',
  '        apiKeyEnv: OPENCODE_GO_API_KEY',
  '        api: openai-completions',
  '        baseURL: https://opencode.ai/inference/go/openai/v1',
  '        models:',
  '          - id: oc-text-only',
  '            name: 只吃文字',
  '            input:',
  '              - text',
  '          - id: oc-vision',
  '            name: 能吃图',
  '            input:',
  '              - text',
  '              - image',
  '      gpt:',
  '        apiKeyEnv: GPT_API_KEY',
  '        baseURL: https://api.ideastead.com/v1',
  '        headers:',
  '          X-Trace: on',
  '        models:',
  '          - id: gpt-6.1-sol',
  '            input: [text, image]',
  '          - id: gpt-6.1-text',
  '            name: 文字模型',
  '          - id: gpt-6.2-sol',
  '            input:',
  '              - text',
  '              - image',
  '          - id: gpt-6.2-astra',
  '            input:',
  '              - image',
  '          - id: gpt-6-astra',
  '            input:',
  '              - text',
  '              - image',
  '          - id: gpt-extra-1',
  '            input:',
  '              - text',
  '              - image',
  '- id: something-else',
  '  config:',
  '    unrelated: true',
].join('\n');

console.log('§1 joinChatEndpoint');
check('补 /chat/completions', () => {
  assert.equal(joinChatEndpoint('https://api.ideastead.com/v1'), 'https://api.ideastead.com/v1/chat/completions');
});
check('已经带全的原样返回（去尾斜杠）', () => {
  assert.equal(joinChatEndpoint('https://x/v1/chat/completions'), 'https://x/v1/chat/completions');
  assert.equal(joinChatEndpoint('https://x/v1/chat/completions/'), 'https://x/v1/chat/completions');
});
check('尾斜杠 / 空值', () => {
  assert.equal(joinChatEndpoint('https://x/v1/'), 'https://x/v1/chat/completions');
  assert.equal(joinChatEndpoint(''), '');
  assert.equal(joinChatEndpoint(undefined), '');
  assert.equal(joinChatEndpoint('   '), '');
});

console.log('§2 parseProviderConfig');
const providers = parseProviderConfig(PATCH);
check('只认 providers 段，其它顶层块不混进来', () => {
  assert.deepEqual(providers.map((p) => p.id), ['oc-go', 'gpt']);
});
check('provider 字段读全', () => {
  const gpt = providers.find((p) => p.id === 'gpt');
  assert.equal(gpt.apiKeyEnv, 'GPT_API_KEY');
  assert.equal(gpt.baseURL, 'https://api.ideastead.com/v1');
  assert.equal(gpt.api, '');
  assert.equal(gpt.headers['X-Trace'], 'on');
  const oc = providers.find((p) => p.id === 'oc-go');
  assert.equal(oc.api, 'openai-completions');
});
check('模型与 image 能力：一行式与列表式都要认', () => {
  const gpt = providers.find((p) => p.id === 'gpt');
  assert.deepEqual(gpt.models.map((m) => m.id), ['gpt-6.1-sol', 'gpt-6.1-text', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-extra-1']);
  assert.equal(gpt.models.find((m) => m.id === 'gpt-6.1-sol').image, true); // input: [text, image] 一行式
  assert.equal(gpt.models.find((m) => m.id === 'gpt-6.2-sol').image, true); // 列表式
  assert.equal(gpt.models.find((m) => m.id === 'gpt-6-astra').image, true);
});
check('没声明 input 的模型 = 不吃图', () => {
  const gpt = providers.find((p) => p.id === 'gpt');
  const textOnly = gpt.models.find((m) => m.id === 'gpt-6.1-text');
  assert.equal(textOnly.image, false);
  assert.deepEqual(textOnly.inputs, []);
  assert.equal(textOnly.name, '文字模型');
});
check('只有 text 的模型也不吃图', () => {
  const oc = providers.find((p) => p.id === 'oc-go');
  assert.equal(oc.models.find((m) => m.id === 'oc-text-only').image, false);
  assert.equal(oc.models.find((m) => m.id === 'oc-vision').image, true);
});
check('空文本 / 没有 providers 段 → 空数组', () => {
  assert.deepEqual(parseProviderConfig(''), []);
  assert.deepEqual(parseProviderConfig('foo: bar\n  baz: 1\n'), []);
  assert.deepEqual(parseProviderConfig(null), []);
});

console.log('§3 mergeProviders');
check('同 id 后者覆盖前者', () => {
  const merged = mergeProviders(
    [{ id: 'gpt', baseURL: 'old', models: [] }],
    [{ id: 'oc-go', baseURL: 'x', models: [] }],
    [{ id: 'gpt', baseURL: 'new', models: [] }],
  );
  assert.deepEqual(merged.map((p) => p.id), ['gpt', 'oc-go']);
  assert.equal(merged[0].baseURL, 'new');
});
check('脏输入不炸', () => {
  assert.deepEqual(mergeProviders(null, undefined, [null], 'x'), []);
});

console.log('§4 planDescribeCandidates');
const keys = { GPT_API_KEY: 'sk-gpt', OPENCODE_GO_API_KEY: 'sk-oc' };
const credentialValue = (name) => keys[name] || '';
function planWith(preferred, extra = {}) {
  return planDescribeCandidates({ providers, preferred, credentialValue, env: {}, ...extra });
}
check('对话模型排第一，且 preferred=true / 超时 30s', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' });
  assert.equal(plan.candidates[0].name, 'gpt/gpt-6.1-sol');
  assert.equal(plan.candidates[0].preferred, true);
  assert.equal(plan.candidates[0].timeoutMs, 30000);
  assert.equal(plan.candidates[0].endpoint, 'https://api.ideastead.com/v1/chat/completions');
  assert.equal(plan.candidates[0].key, 'sk-gpt');
  assert.equal(plan.candidates[0].headers['X-Trace'], 'on');
});
check('同家其它 image 模型次之，然后才换家', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' });
  assert.deepEqual(plan.candidates.map((c) => c.name), [
    'gpt/gpt-6.1-sol', 'gpt/gpt-6.2-sol', 'gpt/gpt-6.2-astra', 'gpt/gpt-6-astra',
  ]);
  assert.ok(plan.candidates.slice(1).every((c) => c.preferred === false && c.timeoutMs === 45000));
});
check('对话模型不能吃图时，仍从同家其它模型里挑（不静默放弃）', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-text' });
  assert.equal(plan.candidates[0].name, 'gpt/gpt-6.1-sol'); // 模型列表的第一个 image 模型
  assert.ok(plan.skipped.some((s) => s.name === 'gpt/gpt-6.1-text' && s.reason === 'not-image'));
});
check('对话模型不在该 provider 里 → 记 model-not-in-provider', () => {
  const plan = planWith({ provider: 'gpt', model: 'ghost' });
  assert.ok(plan.skipped.some((s) => s.name === 'gpt/ghost' && s.reason === 'model-not-in-provider'));
  assert.equal(plan.candidates[0].preferred, false); // 没有第一个候选被标成 preferred
});
check('provider 根本不认识 → unknown-provider，仍能选出其它家', () => {
  const plan = planWith({ provider: 'dodo', model: 'deepseek-v4-pro-0813' });
  assert.ok(plan.skipped.some((s) => s.name === 'dodo/deepseek-v4-pro-0813' && s.reason === 'unknown-provider'));
  assert.equal(plan.candidates.length, 4);
});
check('换家候选的 key 用各自 apiKeyEnv', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' }, { maxCandidates: 8 });
  const oc = plan.candidates.find((c) => c.provider === 'oc-go');
  assert.equal(oc.key, 'sk-oc');
});
check('没 key 的 provider 整家跳过，原因写 no-key', () => {
  const plan = planDescribeCandidates({
    providers, preferred: { provider: 'gpt', model: 'gpt-6.1-sol' },
    credentialValue: (name) => (name === 'GPT_API_KEY' ? 'sk-gpt' : ''), env: {},
    maxCandidates: 8, // 上限 4 时 gpt 自己就占满了，轮不到 oc-go
  });
  assert.ok(plan.candidates.every((c) => c.provider === 'gpt'));
  assert.ok(plan.skipped.some((s) => s.name === 'oc-go/oc-vision' && s.reason === 'no-key'));
});
check('credentialValue 拿不到时回落进程环境变量', () => {
  const plan = planDescribeCandidates({
    providers, preferred: { provider: 'gpt', model: 'gpt-6.1-sol' },
    credentialValue: () => '', env: { GPT_API_KEY: 'from-env' },
  });
  assert.equal(plan.candidates[0].key, 'from-env');
});
check('没 baseURL → no-base-url', () => {
  const plan = planDescribeCandidates({
    providers: [{ id: 'gpt', apiKeyEnv: 'GPT_API_KEY', baseURL: '', models: [{ id: 'm', image: true, inputs: ['image'] }] }],
    preferred: { provider: 'gpt', model: 'm' }, credentialValue, env: {},
  });
  assert.equal(plan.candidates.length, 0);
  assert.deepEqual(plan.skipped, [{ name: 'gpt/m', reason: 'no-base-url' }]); // 同一模型只记一条
});
check('上限 4：够数就停，第 5 个 image 模型根本不试（省超时）', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' });
  assert.equal(plan.candidates.length, MAX_DESCRIBE_CANDIDATES);
  // gpt 有 5 个 image 模型，第 5 个（gpt-extra-1）既不在候选里，也不该进 skipped
  assert.ok(!plan.skipped.some((s) => s.name === 'gpt/gpt-extra-1'));
});
check('上限可调，且最多取 maxCandidates 个', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' }, { maxCandidates: 2 });
  assert.equal(plan.candidates.length, 2);
});
check('不重复：preferred 不会同时出现在「同家其它」里', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' }, { maxCandidates: 8 });
  const names = plan.candidates.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
});
check('headers 是拷贝，不共享引用', () => {
  const plan = planWith({ provider: 'gpt', model: 'gpt-6.1-sol' });
  plan.candidates[0].headers['X-Trace'] = 'mutated';
  assert.equal(providers.find((p) => p.id === 'gpt').headers['X-Trace'], 'on');
});
check('空 providers / 空 preferred 都不炸', () => {
  const empty = planDescribeCandidates({ providers: [], preferred: {}, credentialValue, env: {} });
  assert.deepEqual(empty.candidates, []);
  const none = planDescribeCandidates();
  assert.deepEqual(none.candidates, []);
});
check('版本号与上限是契约', () => {
  assert.equal(VISION_PROVIDERS_VERSION, 1);
  assert.equal(MAX_DESCRIBE_CANDIDATES, 4);
});

console.log('§5 目录发现与 bundle patch 合并（临时目录）');
const home = tmpdir('home');
const profileDir = path.join(home, 'profiles', 'desktop');
fs.mkdirSync(profileDir, { recursive: true });
fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), PATCH, 'utf8');
check('findProfileDir 找到带 cordis.patch.yml 的 profile', () => {
  assert.equal(findProfileDir({ dshHome: home }), profileDir);
});
check('同目录有壳 profile（无 providers）时仍挑带 providers 的那个', () => {
  // 2026-12-21 线上：profiles 下同时有 acp/tui（217B 壳）与 desktop（真 providers），
  // 桥接没带 DSH_PROFILE，自动挑都是按目录名先撞到 acp，providers 为空，看图全挂。
  const shell = path.join(home, 'profiles', 'aaa-shell');
  fs.mkdirSync(shell, { recursive: true });
  fs.writeFileSync(path.join(shell, 'cordis.patch.yml'), '- id: x\n', 'utf8');
  assert.equal(findProfileDir({ dshHome: home }), profileDir);
  // 显式指定壳 profile 时仍尊重指定（不偷换）
  assert.equal(findProfileDir({ dshHome: home, profile: 'aaa-shell' }), shell);
});
check('profile 参数优先', () => {
  const other = path.join(home, 'profiles', 'other');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'cordis.patch.yml'), '- id: x\n', 'utf8');
  assert.equal(findProfileDir({ dshHome: home, profile: 'other' }), other);
});
check('一个都没有 → 空串（不抛）', () => {
  assert.equal(findProfileDir({ dshHome: path.join(home, 'nope') }), '');
  assert.equal(findProfileDir({}), '');
});
check('bundlePatchFiles 认 patch 字段是字符串与数组两种形状', () => {
  const bundles = ['pkg-string', 'pkg-array', 'pkg-nopatch'];
  fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles } } }), 'utf8');
  for (const [name, patch] of [['pkg-string', 'patch.yml'], ['pkg-array', ['a.yml', 'b.yml']], ['pkg-nopatch', null]]) {
    const dir = path.join(profileDir, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(patch ? { dsh: { bundle: { patch } } } : {}), 'utf8');
    if (Array.isArray(patch)) for (const p of patch) fs.writeFileSync(path.join(dir, p), 'providers:\n', 'utf8');
    else if (patch) fs.writeFileSync(path.join(dir, patch), 'providers:\n', 'utf8');
  }
  const files = bundlePatchFiles(profileDir).map((f) => path.basename(f));
  assert.deepEqual(files.sort(), ['a.yml', 'b.yml', 'patch.yml']);
});
check('loadProviders = cordis.patch.yml + 各 bundle patch（后者覆盖同 id）', () => {
  fs.writeFileSync(path.join(profileDir, 'node_modules', 'pkg-string', 'patch.yml'), [
    'providers:',
    '  gpt:',
    '    apiKeyEnv: GPT_API_KEY',
    '    baseURL: https://overridden.example/v1',
    '    models:',
    '      - id: only-here',
    '        input:',
    '          - image',
  ].join('\n'), 'utf8');
  const loaded = loadProviders(profileDir);
  const gpt = loaded.find((p) => p.id === 'gpt');
  assert.equal(gpt.baseURL, 'https://overridden.example/v1');
  assert.deepEqual(gpt.models.map((m) => m.id), ['only-here']);
  assert.ok(loaded.some((p) => p.id === 'oc-go'));
});
check('loadProviders 空目录 → []', () => {
  assert.deepEqual(loadProviders(''), []);
  assert.deepEqual(loadProviders(path.join(home, 'nope')), []);
});

console.log('§6 bridge.js / harness 接线（读源码文本断言）');
const bridgeSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
const harnessSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs'), 'utf8');
check('bridge 用 planner 生成候选，key 直接来自候选', () => {
  // 名字顺序/成员会随接线增加（[localpatch:wake-model] 又加了 joinChatEndpoint 给云模型一路），
  // 所以只钉「这三个核心导出来自 vision-providers.js」。
  assert.match(bridgeSrc, /import \{[^}]*\bfindProfileDir\b[^}]*\bloadProviders\b[^}]*\bplanDescribeCandidates\b[^}]*\} from '\.\/vision-providers\.js\?rev=/);
  assert.match(bridgeSrc, /const describeCandidates = describePlan\(\);/);
  assert.match(bridgeSrc, /for \(const cand of describeCandidates\)/);
  assert.match(bridgeSrc, /const key = cand\.key;/);
  assert.ok(!/DODO_API_KEY/.test(bridgeSrc));
});
check('看图跟着会话实际选中的模型（取 DSH 回执，不读配置）', () => {
  assert.match(bridgeSrc, /describePreferredSelection = \{ provider: selectedProvider, model: selectedModel \};/);
  assert.match(bridgeSrc, /return describePreferredSelection/);
});
check('供应商配置 60s 缓存（改设置不用重启）', () => {
  assert.match(bridgeSrc, /now - describeProvidersCache\.at < 60000/);
});
check('VM harness 必须注入 vision-providers（否则描述图全 ReferenceError）', () => {
  assert.match(harnessSrc, /import \* as visionProviders from '\.\.\/src\/vision-providers\.js';/);
  assert.match(harnessSrc, /\.\.\.visionProviders/);
});

console.log(`\nvision-providers: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
