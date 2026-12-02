// Embedding 包接线：核心/插件/API/UI/运行时存在，且安装清单不含权重。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clientSourceText } from './lib/client-sources.mjs'; // 真源聚合：不读构建产物（拆分后产物会换包/陈旧）

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('核心包逻辑：manifest/校验/安装/卸载导出齐全', () => {
  const core = read('src/embedding-packs.js');
  for (const name of ['validatePackManifest', 'verifyPackFiles', 'installPackFromDirectory', 'uninstallPack', 'listEmbeddingPacks', 'resolveInstalledPack', 'safePackRelativePath']) {
    assert.match(core, new RegExp(`export (async )?function ${name}\\(`), `缺少 ${name}`);
  }
  assert.match(core, /pack\.file-verify-failed/);
  assert.match(core, /pack\.exists/);
  assert.match(core, /quarantine/i);
});

test('插件/API/UI：安装包路由、启动停止、云端配置、未安装态', () => {
  const index = read('plugins/coreecho/lib/index.js');
  assert.match(index, /from '\.\/embedding-packs\.js'/);
  // 2026-12-01：路由注册搬进 api-dispatch.js 派发表（index.js 不再逐个写 pathname === ...）。
assert.match(fs.readFileSync('plugins/coreecho/lib/api-dispatch.js', 'utf8'), /'embedding-packs': 'embeddingPacks'/);
  assert.match(index, /startEmbeddingPackInstall/);
  assert.match(index, /startEmbeddingRuntime/);
  assert.match(index, /saveCloudPackConfig/);
  // 砍网盘（2026-12-02，用户 m07971）：open-share 动作与 openEmbeddingShare 已删；
  // 这里翻成墓碑，守「别再长回来」（PITFALLS #143：墓碑钉要查调用形态，别命中注释）。
  assert.match(index, /砍网盘/);
  assert.ok(!index.includes("action === 'open-share'"), 'open-share 动作应已随网盘删除');
  assert.ok(!index.includes('openEmbeddingShare'), 'openEmbeddingShare 应已随网盘删除');
  const client = clientSourceText();
  assert.match(client, /function EmbeddingPackPanel/);
  assert.match(client, /Embedding 功能（可选安装）/);
  assert.match(client, /向量记忆使用说明（人话版）/);
  assert.match(client, /导入文件：/);
  assert.match(client, /下载并安装/);
  assert.match(client, /云端模型/);
  assert.match(client, /CLOUD_PROVIDERS/);
  assert.match(client, /keyOnce/);
  assert.match(client, /只显示一次/);
  assert.match(client, /usageTab === "local"/);
  assert.match(client, /usageCloudProvider/);
  assert.match(client, /配置步骤/);
  assert.match(client, /bge-m3@1024-cloud-v1/);
  assert.match(client, /允许远程 provider/);
  assert.match(client, /一键启动 runtime \+ 选中模型/);
  assert.match(client, /一键启动 runtime \+ 云端/);
  assert.match(client, /packTab === "local"/);
  assert.match(client, /name: "embedding-local-model"/);
  assert.match(client, /bge-small-zh-v1.5\.zip/);
  assert.match(client, /browseNative\("file", `选择 \$\{file\}`, "embedding-pack"\)/);
  assert.match(index, /filterKey === 'embedding-pack'/);
  const server = read('plugins/coreecho/lib/embedding-packs.js');
  assert.match(server, /installPackFromDirectory/);
  assert.match(server, /startEmbeddingRuntime/);
  assert.match(server, /readCloudPackFile/);
  // 2026-12-03：装机的 runtime 包是 SURFCORE_EMBED_* 老代命名，插件必须两套前缀都发，
  // 否则云端 endpoint/model/space/key 全丢 → 服务退回 ollama、向量整理永远 model-space-mismatch。
  // 行为细节见 scripts/test-embedding-cloud-env.mjs。
  assert.match(server, /COREECHO_EMBED_\$\{suffix\}/);
  assert.match(server, /SURFCORE_EMBED_\$\{suffix\}/);
  assert.match(server, /export function cloudRuntimeEnv/);
});

test('运行时：Node 服务 + run.bat/stop.bat，不依赖 Python', () => {
  const service = read('plugins/coreecho/runtime/embedding-service.mjs');
  const server = read('plugins/coreecho/lib/embedding-packs.js');
  assert.match(service, /\/v1\/embeddings/);
  assert.match(service, /\/health/);
  assert.match(service, /COREECHO_EMBED_OLLAMA_URL/);
  assert.match(service, /COREECHO_EMBED_API_KEY/);
  assert.match(service, /writeDiscovery/);
  assert.match(service, /BUNDLED_OLLAMA/);
  assert.match(service, /ensureOllama/);
  assert.match(service, /OLLAMA_MODELS/);
  assert.match(server, /registerModelWithBundledOllama/);
  assert.match(server, /ollamaTagFor/);
  assert.match(server, /'create', tag, '-f'/);
  assert.doesNotMatch(service, /from ['"]coreecho_embedding|python(3)?\.exe|python -m/i);
  assert.ok(fs.existsSync(path.join(root, 'plugins/coreecho/runtime/run.bat')));
  assert.ok(fs.existsSync(path.join(root, 'plugins/coreecho/runtime/stop.bat')));
});

test('安装清单不包含 embedding-packs 权重/运行时', () => {
  const manifest = JSON.parse(read('release/install-manifest.json'));
  const bad = Object.keys(manifest.files ?? {}).filter((file) => file.startsWith('state/embedding-packs/') || file.endsWith('.gguf'));
  assert.deepEqual(bad, []);
});
