// 一键启动/停止的接线契约：UI 入口、语音分支、结构化失败码必须同时存在。
// 只读源码，不启动任何服务（真正的启动行为由集成环境手测）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// esbuild 把非 ASCII 转义成 \uXXXX（PITFALLS #134），所以任何中文文本钉都必须先还原。
const unescapeUnicode = (s) => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const readProduct = (rel) => unescapeUnicode(fs.readFileSync(path.join(root, rel), 'utf8'));
const index = fs.readFileSync(path.join(root, 'plugins/coreecho/lib/index.js'), 'utf8');
const client = readProduct('plugins/coreecho/lib/client.js');

for (const action of ['start-selected', 'stop-selected']) {
  assert.ok(index.includes(action), `后端必须支持 ${action}`);
}
assert.ok(index.includes('NO_COMPONENTS'), '空选择必须返回结构化错误');
assert.ok(index.includes('VOICE_BRIDGE_DOWN'), '语音依赖桥接必须返回可行动错误');
assert.ok(index.includes('PLATFORM_DISABLED'), '平台开关关闭必须返回结构化错误');
assert.ok(index.includes("'QQ（含 SnowLuma）'"), '启动项标签必须包含 SnowLuma');
assert.ok(index.includes("stopSchedulerNow"), '一键停止必须能停 B站生物钟');
assert.ok(index.includes("['voice', 'qq', 'bili', 'vector']"), '停止顺序必须先语音后桥接，向量记忆独立停');
assert.ok(index.includes("'vector'") && index.includes("'向量记忆'"), '一键启动项包含向量记忆');
assert.ok(index.includes('vectorPack') && index.includes('VECTOR_SELF_TEST_FAILED'), '向量记忆必须支持选模型并拒绝自检失败切换');
// 平台排版 v2（2026-11-30 用户 m04347「一键启动那排可以砍掉，其他的并入扩展」）之后，
// 前端这一半的落点全变了，但**能力一条没少**，所以钉子按「能力还在不在」重锚：
//   · 聚合启停整组从概览搬进「扩展」板块（plugins/coreecho/client-src/tabs/ToolDependencies.js），
//     并且它是该板块的第一个可见组（原来靠 order:-1 抢概览首位，现在靠组顺序）；
//   · 向量模型的选择不属于启动卡，它是记忆页 Embedding 面板的一部分
//     （client-src/cards/embedding-pack.js:305/:332 的「一键启动 runtime + 选中模型 / + 云端」，
//      本地模型列表与云端服务商都在那个面板里选），所以旧钉 launch.vector?.models/providers
//     换成断言这两个入口；
//   · 语音的本地/云端分支在语音页（client-src/tabs/VoiceTab.js:552-555 的 name:"voicePick"），
//     从来不是启动卡的功能，所以 voiceBranch/语音分支 换成 voicePick；
//   · 勾选项只剩两个渠道（语音/向量不再勾，启停在各自页）。
// 后端一半（startComponent 的 vector 分支与 vectorPack 参数）**保持原样**：宿主仍支持
// 通过 start-selected 带 vector 启动并写 memory.mode，只是前端不再提供那个勾。
assert.ok(client.includes('一键启动 runtime + 选中模型') && client.includes('一键启动 runtime + 云端'),
  '向量记忆的启动入口必须在记忆页的 Embedding 面板里（v2 起它不再挂在启动卡上）');
assert.ok(client.includes('voicePick'), '语音必须有本地/云端分支选择（v2 起在语音页自己那里）');
// SnowLuma 的账号检测/加载路由在拆分 P2-2c 之后由 QQ 渠道扩展注册（extensions/qq/index.js:24-25），
// 不在 lib/index.js 里 —— 这根钉原来读 lib/index.js，**dev 基线本来就是红的**（早于本轮）。
// 重锚到真实落点：扩展侧注册 + 客户端侧调用，两边都要在。
const qqExt = fs.readFileSync(path.join(root, 'plugins/coreecho-plus/extensions/qq/index.js'), 'utf8');
assert.ok(qqExt.includes('/snowluma/accounts') && qqExt.includes('/snowluma/load') && index.includes('X-SnowLuma-Token'),
  '插件必须有 SnowLuma WebUI 账号检测/加载接口（路由在 QQ 渠道扩展里注册）');
assert.ok(client.includes('加载 QQ 账号') && client.includes('loadSnowAccount') && client.includes('SnowLuma WebUI 访问密码'), '一键启动后要弹账号选择窗口并支持密码');
// v2 起聚合启停是「扩展」板块的第一个可见组（原来靠 order:-1 抢概览首位），整宽仍然要跨满。
assert.ok(client.includes('gridColumn: "1 / -1"'), '聚合启停卡必须跨满整宽');
assert.ok(index.includes('hideConsoles') && client.includes('隐藏启动后的命令行黑框'), '一键启动必须有隐藏命令行窗口的选项');
assert.ok(index.includes('nodePathEnv'), 'SnowLuma 启动脚本必须能找到 node（不依赖系统 PATH）');
// SnowLuma 的**字段表**（webuiPort / launchMode）随 QQTab 一起搬进了 coreecho-qq（拆分 P2-2c），
// 所以这两根钉要读渠道产物 —— 只读宿主产物会在「拆分已并入 dev」之后一直红（dev 基线就是这种红）。
const clientQq = readProduct('plugins/coreecho-qq/lib/client.js');
assert.ok(index.includes("['config', 'runtime.json']") && index.includes('cfg.webuiPort') && clientQq.includes('snowluma.webuiPort'), 'SnowLuma WebUI 端口必须读 config/runtime.json，并支持显式覆盖');
assert.ok(client.includes('读不到 SnowLuma 控制台') && client.includes('和 QQ 有没有启动无关'), '账号弹窗不能把控制台错误误报成 QQ 没启动');
assert.ok(index.includes('spawnSnowLumaDetached') && index.includes('WScript.Shell') && index.includes('explorer+vbs'), 'SnowLuma 默认必须隐藏并脱离 DSH 进程树');
assert.ok(clientQq.includes('snowluma.launchMode'), '设置页必须能切回 legacy 启动方式（字段在 QQ 渠道详设里）');
assert.ok(index.includes("'stop-snowluma'") && index.includes('stopSnowLuma'), '孤儿 SnowLuma 必须能在插件里关闭');
assert.ok(client.includes('关闭 SnowLuma'), 'SnowLuma 设置卡必须有「关闭 SnowLuma」按钮');

for (const text of ['一键启动 CoreEcho', '一键停止（全部）', 'voicePick', '向量模型']) {
  assert.ok(client.includes(text), `前端必须有聚合启停 / 语音分支 / 向量模型入口：${text}`);
}
assert.ok(!client.includes('voiceBranch'), '旧的 voiceBranch 应随概览启动卡一起删掉（分支选择在语音页 voicePick）');
assert.ok(!client.includes('语音分支'), '启动组里不该再有「语音分支」这个勾（语音启停在语音页）');
assert.ok(client.includes('launchErr'), '启动失败必须显示在界面上');
assert.ok(client.includes('it.hint'), '失败项必须展示下一步建议');

console.log('✅ 一键启动/停止接线通过');
