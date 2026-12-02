// 云端 embedding 的环境变量契约：插件侧必须同时发 COREECHO_EMBED_* 与 SURFCORE_EMBED_* 两套前缀。
// 2026-12-03 事故：装的 runtime 包（service.mjs，2026-11-24）只读 SURFCORE_EMBED_*，插件只发 COREECHO_EMBED_*，
// 云端 endpoint/model/space/key 全被丢掉 → 服务退回本地 ollama、返回 bge-m3@1024-f16-v1，而配置期望
// bge-m3@1024-cloud-v1 → 每次向量整理都 vector.model-space-mismatch（向量召回等于没生效）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-cloud-env-'));
const dsh = path.join(temp, 'dsh');
fs.mkdirSync(path.join(dsh, 'coreecho'), { recursive: true });
process.env.DSH_HOME = dsh;

const packs = await import('../plugins/coreecho/lib/embedding-packs.js?test=cloudenv');

const PREFIXES = ['COREECHO_EMBED_', 'SURFCORE_EMBED_'];
const expectBoth = (env, suffix, value, label) => {
  for (const prefix of PREFIXES) {
    assert.equal(env[prefix + suffix], String(value), `${label || suffix} 必须同时以 ${prefix} 发出去`);
  }
};
const expectNeither = (env, suffix) => {
  for (const prefix of PREFIXES) {
    assert.equal(env[prefix + suffix], undefined, `${prefix}${suffix} 不该凭空出现`);
  }
};

// 1) 纯函数可用、不碰真机 state
assert.equal(typeof packs.cloudRuntimeEnv, 'function', 'cloudRuntimeEnv 必须导出，便于不碰 state 地测');

// 2) 完整云端 profile：两套前缀逐项一致
const profile = {
  provider: 'siliconflow',
  endpoint: 'https://api.siliconflow.cn/v1/embeddings',
  model: 'BAAI/bge-m3',
  modelSpace: 'bge-m3@1024-cloud-v1',
  apiKey: 'sk-unit-test',
  allowRemote: true,
};
const env = packs.cloudRuntimeEnv(profile, { KEEP_ME: 'base-value' });
const expected = [
  ['CLOUD_ENDPOINT', profile.endpoint],
  ['CLOUD_MODEL', profile.model],
  ['CLOUD_SPACE', profile.modelSpace],
  ['CLOUD_DIMENSION', '1024'], // 由 modelSpace 里的 @1024- 解析出来
  ['API_KEY', profile.apiKey],
];
for (const [suffix, value] of expected) expectBoth(env, suffix, value);
expectBoth(env, 'ALLOW_REMOTE', 'true');
assert.equal(env.COREECHO_EMBED_CLOUD_ENDPOINT, 'https://api.siliconflow.cn/v1/embeddings');
assert.equal(env.SURFCORE_EMBED_CLOUD_MODEL, 'BAAI/bge-m3');
assert.equal(env.COREECHO_EMBED_CLOUD_DIMENSION, '1024');
assert.equal(env.SURFCORE_EMBED_CLOUD_DIMENSION, '1024');

// 3) 基础环境必须保留（spawn 子进程还要靠 PATH / APPDATA 之类）
assert.equal(env.KEEP_ME, 'base-value', '不能把传入的 base 环境整个替换掉');
assert.equal(profile.apiKey, 'sk-unit-test', '不要就地改调用方对象');
assert.equal(Object.keys(profile).includes('COREECHO_EMBED_API_KEY'), false);

// 4) 老包/新包各自能读到自己那套前缀（模拟两个 runtime 版本的读取方式）
const oldPackView = (e) => ({ endpoint: e.SURFCORE_EMBED_CLOUD_ENDPOINT, model: e.SURFCORE_EMBED_CLOUD_MODEL, space: e.SURFCORE_EMBED_CLOUD_SPACE, key: e.SURFCORE_EMBED_API_KEY, remote: e.SURFCORE_EMBED_ALLOW_REMOTE });
const newPackView = (e) => ({ endpoint: e.COREECHO_EMBED_CLOUD_ENDPOINT, model: e.COREECHO_EMBED_CLOUD_MODEL, space: e.COREECHO_EMBED_CLOUD_SPACE, key: e.COREECHO_EMBED_API_KEY, remote: e.COREECHO_EMBED_ALLOW_REMOTE });
assert.deepEqual(oldPackView(env), newPackView(env), '两代 runtime 读到的云端配置必须完全同值');
assert.equal(oldPackView(env).space, 'bge-m3@1024-cloud-v1');

// 5) discovery / 端口 / 默认模型：显式给上，直连 js 入口也不依赖 run.bat
assert.equal(env.COREECHO_EMBED_PORT, '18765');
assert.equal(env.SURFCORE_EMBED_PORT, '18765');
assert.equal(env.COREECHO_EMBED_DEFAULT_MODEL, 'bge-m3');
assert.ok(env.COREECHO_EMBED_DISCOVERY.endsWith(path.join('coreecho', 'embedding-service.json')), env.COREECHO_EMBED_DISCOVERY);
assert.equal(env.COREECHO_EMBED_DISCOVERY, env.SURFCORE_EMBED_DISCOVERY);

// 6) 已有 DISCOVERY/PORT 从 base 继承（容器里可能预置）
const inherited = packs.cloudRuntimeEnv({ endpoint: 'http://127.0.0.1:9/v1/embeddings', model: 'm' }, { COREECHO_EMBED_PORT: '19001', SURFCORE_EMBED_DISCOVERY: 'D:/tmp/d.json' });
assert.equal(inherited.COREECHO_EMBED_PORT, '19001');
assert.equal(inherited.SURFCORE_EMBED_PORT, '19001', '前缀互为回退：base 里只有一套也要同步到另一套');
assert.equal(inherited.COREECHO_EMBED_DISCOVERY, 'D:/tmp/d.json');

// 7) 没配云端：不发云端键，但仍给端口/默认模型这类兜底值
const empty = packs.cloudRuntimeEnv({}, {});
for (const suffix of ['CLOUD_ENDPOINT', 'CLOUD_MODEL', 'CLOUD_SPACE', 'API_KEY', 'ALLOW_REMOTE']) expectNeither(empty, suffix);
expectBoth(empty, 'PORT', '18765');
expectBoth(empty, 'DEFAULT_MODEL', 'bge-m3');
expectBoth(empty, 'CLOUD_DIMENSION', '1024', '没给 modelSpace 时维度兜底 1024');

// 8) 维度从 modelSpace 解析，不是写死
expectBoth(packs.cloudRuntimeEnv({ modelSpace: 'bge-small-zh-v1.5@512-f16-v1' }), 'CLOUD_DIMENSION', '512');
expectBoth(packs.cloudRuntimeEnv({ modelSpace: 'x@384-anything' }), 'CLOUD_DIMENSION', '384');
expectBoth(packs.cloudRuntimeEnv({ modelSpace: '' }), 'CLOUD_DIMENSION', '1024');

// 9) allowRemote 只有明确 true 才发（false/缺省都不发，避免误开远程）
const notRemote = packs.cloudRuntimeEnv({ endpoint: 'http://127.0.0.1:9/v1/embeddings', model: 'm', allowRemote: false });
expectNeither(notRemote, 'ALLOW_REMOTE');
expectNeither(packs.cloudRuntimeEnv({ endpoint: 'http://127.0.0.1:9/v1/embeddings', model: 'm' }), 'ALLOW_REMOTE');

// 10) 空值不发（不要把 undefined 写成字符串 'undefined' 塞给子进程）
const blanks = packs.cloudRuntimeEnv({ endpoint: '', model: null, apiKey: undefined, modelSpace: undefined });
for (const suffix of ['CLOUD_ENDPOINT', 'CLOUD_MODEL', 'API_KEY', 'CLOUD_SPACE']) expectNeither(blanks, suffix);

// 11) 不抛：调用方传 null / 非对象也不该炸
assert.equal(packs.cloudRuntimeEnv(null, {}).COREECHO_EMBED_PORT, '18765');
assert.equal(packs.cloudRuntimeEnv(undefined, undefined).SURFCORE_EMBED_PORT, '18765');

// 12) 源码里两套前缀都得是「真的发出去」，不是只有注释提到
const source = fs.readFileSync(new URL('../plugins/coreecho/lib/embedding-packs.js', import.meta.url), 'utf8');
assert.match(source, /COREECHO_EMBED_\$\{suffix\}/);
assert.match(source, /SURFCORE_EMBED_\$\{suffix\}/);
assert.match(source, /export function cloudRuntimeEnv/);

fs.rmSync(temp, { recursive: true, force: true });
console.log('test-embedding-cloud-env: 全部通过');
