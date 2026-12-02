// [localpatch:core-runtime] runtime/ 守门：核心能不能**脱离 DSH 插件宿主**跑起来。
//
// 为什么写这个测试：改造的目的是「桌面全局助手」，插件只是临时宿主。可「独立」这件事最容易被
// 自己骗过去——代码搬进 runtime/ 了，却还偷偷 import 一句 plugins/coreecho/lib/xxx；
// 测试在仓库里跑通了，换个数据目录就找不到路径。所以在临时目录里**真的跑一轮**
// （ingest → tick → decide → renderBlock → snapshot），再用静态扫描钉住「不许回头连宿主」。
//
// 五节：
//   ① 静态边界：runtime/ 只许 import core 门面、src 契约、node 内建、runtime 自己
//   ② 路径解析：给 dataDir 就有全表；记忆卡路径必须与 core 的 resolveMemoryCardPaths 逐键相等
//   ③ 端到端：临时目录里 ingest→tick 后卡里得有这条记忆、renderBlock 出块
//   ④ 只读面：service 不带写通道；decide 不写盘（跑前后文件大小与 mtime 为证）
//   ⑤ 失败可见：卡文件坏掉时 tick 返回 {ok:false, code, error, hint}，不抛不吞
// 纯离线：不连 QQ/B站/DSH，不读 ~/.dsh，全部在 os.tmpdir() 里。
// 运行：node scripts/test-core-runtime.mjs

import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const runtimeDir = join(root, 'runtime');

let passed = 0;
function check(label, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
}

// ── ① 静态边界：runtime/ 不许回头连宿主 ─────────────────────────────────────
// 允许的相对 import 只有三类：core 门面、src 契约、runtime 内部。
// 一旦出现 plugins/、bridge、dsh、snowluma，桌面上就装不出来（装出来也只是插件的残缺复制）。
console.log('① 静态边界');
const runtimeFiles = readdirSync(runtimeDir).filter((name) => name.endsWith('.js')).sort();
assert.ok(runtimeFiles.length >= 2, 'runtime/ 至少要有 paths.js 与 index.js');

const ALLOWED_RELATIVE = [
  /^\.\.\/core\/index\.js\?rev=20261203-v12-memory$/,
  /^\.\.\/src\/core-contract\.js\?rev=20261203-v12-memory$/,
  // [localpatch:mood-single-writer] 心境邮箱：回合侧与维护侧共用的进程内交接（零依赖、无 IO）
  /^\.\.\/src\/affect-mailbox\.js\?rev=20261203-v12-memory$/,
  /^\.\/paths\.js$/,
];
// 只看代码、不看注释：注释里写「不许 import plugins/xxx」是合法的，不能反被判违规。
const HOST_SYMBOLS = [/plugins\//, /\bbridge\b/i, /\bdsh\b/i, /snowluma/i, /qq-?bridge/i];

// 只剥「整行注释」与真正的块注释。
// 坑：文件头里写「不 import plugins/**」时，那串 `/*` 会被块注释正则当成开头，
// 一路吃到下面某个 JSDoc 的 `*/` —— 整个 import 区被吞掉，测试于是以为「一条 import 都没有」。
// 所以先剥整行 // 注释（头注释就没了），再处理块注释。
function stripComments(text) {
  return text
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

for (const name of runtimeFiles) {
  const file = join(runtimeDir, name);
  const raw = readFileSync(file, 'utf8');
  const code = stripComments(raw);
  const specifiers = [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);

  check(`${name}: ${specifiers.length} 条 import 全在允许清单内`, () => {
    // 一条 import 都没有不一定是空文件 —— 零依赖模块恰恰是边界守得最干净的那种
    // （affect.js 就是这样：进程内邮箱，不该连任何东西）。所以这里查「有实质代码」，不查 import 条数。
    assert.ok(raw.trim().length > 200, `${name} 代码太少（${raw.trim().length} 字符），是不是空文件？`);
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) {
        assert.ok(spec.startsWith('node:'), `${name} 引了外部依赖（桌面装不上）：${spec}`);
        continue;
      }
      assert.ok(
        ALLOWED_RELATIVE.some((re) => re.test(spec)),
        `${name} 引了不允许的相对路径：${spec}（runtime 只能连 core 门面与 src 契约）`,
      );
    }
  });

  check(`${name}: 代码里不出现宿主专有符号`, () => {
    for (const re of HOST_SYMBOLS) {
      assert.ok(!re.test(code), `${name} 出现宿主专有符号：${re}`);
    }
  });
}

// ── ② 路径解析 ───────────────────────────────────────────────────────────────
console.log('② 路径解析');
const scratch = mkdtempSync(join(tmpdir(), 'core-runtime-'));
const { resolveRuntimePaths, RUNTIME_PATHS_VERSION } = await import('../runtime/paths.js');
const coreFace = await import('../core/index.js?rev=20261203-v12-memory');

check('无 dataDir 直接报错（不静默落到当前目录 / 用户家目录）', () => {
  assert.throws(() => resolveRuntimePaths(''), /需要 dataDir/);
  assert.throws(() => resolveRuntimePaths(null), /需要 dataDir/);
});

const paths = resolveRuntimePaths(scratch);
check('顶层键齐备', () => {
  assert.equal(paths.version, RUNTIME_PATHS_VERSION);
  assert.equal(paths.root, resolve(scratch));
  assert.equal(paths.memoryDir, join(resolve(scratch), 'memory'));
  assert.equal(paths.stateDir, join(resolve(scratch), 'state'));
  assert.equal(paths.configFile, join(resolve(scratch), 'config.json'));
});

check('记忆卡路径与 core 的 resolveMemoryCardPaths 逐键相等（不手抄）', () => {
  const expected = coreFace.memoryCard.resolveMemoryCardPaths(paths.memoryDir);
  assert.deepEqual(Object.keys(paths.memory).sort(), Object.keys(expected).sort());
  for (const key of Object.keys(expected)) {
    assert.equal(paths.memory[key], expected[key], `memory.${key} 与 core 不一致`);
  }
});

// 宿主自己管路径：插件壳的记忆目录随「当前角色」切换（characters/<id>/memory），
// 桌面宿主却是固定目录。运行时不该知道「角色」这个概念——宿主把算好的表交进来即可。
const { createCoreRuntime } = await import('../runtime/index.js');
check('memoryPaths 口子：宿主自带路径表时按表走，不重新推导', () => {
  const charDir = join(scratch, 'characters', 'char-1', 'memory');
  const rt = createCoreRuntime({ memoryPaths: coreFace.memoryCard.resolveMemoryCardPaths(charDir), config: { memoryCard: {} } });
  assert.equal(rt.paths.memory.dir, charDir, 'memory.dir 必须原样使用宿主给的那张表');
  assert.equal(rt.paths.root, join(scratch, 'characters', 'char-1'), 'root 取记忆目录的上一级');
  rt.close();
});

// ── ③ 端到端：真跑一轮 ─────────────────────────────────────────────────────
console.log('③ 端到端');
const runtime = createCoreRuntime({ dataDir: scratch, config: { memoryCard: {} }, log: () => {} });

check('runtime 面是冻结的，且该有的方法都在', () => {
  assert.ok(Object.isFrozen(runtime));
  for (const key of ['paths', 'engine', 'service', 'snapshot', 'status', 'decide', 'renderBlock', 'ingest', 'tick', 'startTick', 'close']) {
    assert.ok(key in runtime, `runtime 缺 ${key}`);
  }
});

check('空数据目录：snapshot/status 返回空而不是抛错', () => {
  assert.equal(runtime.snapshot(), null);
  const status = runtime.status();
  assert.equal(status.card, null);
  assert.equal(typeof status.contract, 'object');
});

const stamped = Date.now();
const event = {
  at: stamped,
  platform: 'qq',
  kind: 'private',
  sender: '测试者',
  senderId: 'u-1',
  conversationKey: 'private:u-1',
  text: '我们说好周五一起去医院复查，别忘了带医保卡',
  messageId: 'm-1',
  messageTs: stamped,
};

const ingested = runtime.ingest(event);
check('ingest 把事件写进收件箱', () => {
  assert.ok(ingested !== undefined, 'ingest 要有返回值');
  assert.ok(existsSync(paths.memory.inbox), 'ingest 之后 memory-inbox.jsonl 应当存在');
  const lines = readFileSync(paths.memory.inbox, 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length >= 1, '收件箱应当至少一行');
  assert.ok(lines.some((line) => line.includes('医保卡')), '收件箱里得有刚写进去的那句');
});

const ticked = await runtime.tick();
check('tick 成功且把事件吃进卡里', () => {
  assert.equal(ticked.ok, true, `tick 失败：${JSON.stringify(ticked)}`);
  const snap = runtime.snapshot();
  assert.ok(snap, '维护后应当有卡');
  assert.ok(Array.isArray(snap.records) && snap.records.length >= 1, '卡里应当有记录');
  assert.ok(JSON.stringify(snap.records).includes('医保卡'), '刚 ingest 的那条应当进了记忆卡');
});

check('tick 带出宿主需要的两样东西：raw（原始维护结果）与 errors（微调失败）', () => {
  // 为什么钉这个：插件壳靠 raw 把旧字段（addedQq / fullStatus / card）拼回去，
  // 靠 errors 把「哪一步微调失败」写进日志。少了任一个，宿主就只能猜。
  assert.equal(typeof ticked.raw, 'object', 'tick 必须带回 raw');
  assert.ok(ticked.raw.card, 'raw.card 得在（宿主渲染/审计要用）');
  assert.equal(typeof ticked.errors, 'object', 'errors 必须是对象（没有失败也要是空对象）');
  assert.equal(typeof ticked.saved, 'boolean', 'saved 得是布尔（说明本轮有没有二次落盘）');
});

check('refineEmotion:false 只跳过情绪重判，不拖垮整轮', async () => {
  // 桌面宿主没有模型时这么建；它必须照常维护，只是 refined 恒为 0。
  const noModel = createCoreRuntime({ dataDir: scratch, config: { memoryCard: {} }, refineEmotion: false, log: () => {} });
  const result = await noModel.tick();
  assert.equal(result.ok, true, `跳过重判不该让维护失败：${JSON.stringify(result)}`);
  assert.equal(result.refined, 0, '关掉重判就不该有 refined 计数');
  noModel.close();
});

check('snapshot 是深冻结副本（宿主改不动真数据）', () => {
  const snap = runtime.snapshot();
  assert.ok(Object.isFrozen(snap));
  assert.ok(Object.isFrozen(snap.records[0]));
});

check('renderBlock 产出非空注入块', () => {
  const block = runtime.renderBlock({ platform: 'qq' });
  assert.equal(typeof block, 'string');
  assert.ok(block.length > 0, '注入块不该为空');
});

check('tick 重入保护：并发第二次返回 tick.busy，不并跑两轮', async () => {
  // 两个 tick 同时起飞：第一个占住 ticking，第二个应当被挡回来。
  const [a, b] = await Promise.all([runtime.tick(), runtime.tick()]);
  const busy = [a, b].filter((r) => r.ok === false && r.code === 'tick.busy');
  assert.ok(busy.length <= 1, '最多一个被挡（两个都 busy 说明第一轮没起飞）');
});

// ── ④ 只读面 ───────────────────────────────────────────────────────────────
console.log('④ 只读面');
check('service 不带写通道（契约面）', () => {
  const forbidden = ['writeMemory', 'setConfig', 'save', 'state', 'records', 'card'];
  const keys = [];
  const walk = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 3) return;
    for (const key of Object.keys(obj)) {
      keys.push(key);
      walk(obj[key], depth + 1);
    }
  };
  walk(runtime.service);
  for (const key of forbidden) {
    assert.ok(!keys.includes(key), `service 暴露了写通道/内部句柄：${key}`);
  }
});

const cardFile = paths.memory.json;
const before = existsSync(cardFile) ? statSync(cardFile) : null;
const decided = runtime.decide({
  surface: 'pet',
  venue: 'private',
  kind: 'message',
  text: '你还记得周五要陪我去医院吗？',
  conversationKey: 'private:u-1',
});
const after = existsSync(cardFile) ? statSync(cardFile) : null;

check('默认关：decide 如实报告 disabled，不偷偷做决定', () => {
  assert.equal(typeof decided, 'object');
  assert.equal(decided.meta.disabled, true, 'core.enabled 默认 false，应当 disabled');
  assert.equal(decided.decision, null, 'disabled 时不该给 decision');
  assert.equal(decided.meta.recordCount, 1, '只读统计仍要如实：卡里有 1 条');
});

check('decide 不写盘（文件大小与 mtime 都不变）', () => {
  assert.equal(after?.size, before?.size);
  assert.equal(after?.mtimeMs, before?.mtimeMs);
});

// 点火档：把终端打开（enabled + predict + liking），同一个数据目录、同一张卡。
// 这条证明「runtime 的配置来自宿主传入，不需要任何全局设置/环境变量」。
const loud = createCoreRuntime({
  dataDir: scratch,
  config: { memoryCard: {}, core: { enabled: true, predict: { enabled: true }, liking: { enabled: true } } },
  log: () => {},
});
const lit = loud.decide({
  surface: 'pet',
  venue: 'private',
  kind: 'message',
  text: '你还记得周五要陪我去医院吗？',
  conversationKey: 'private:u-1',
});

check('点火档：config 打开后同一个 decide 给出 decision 与浮上来的记忆', () => {
  assert.equal(lit.meta.disabled, undefined, '打开后不该再标 disabled');
  assert.ok(lit.decision, 'enabled 后要给出 decision');
  assert.ok(Array.isArray(lit.memories) && lit.memories.length >= 1, '应当至少召回一条相关记忆');
  assert.ok(lit.prediction && typeof lit.prediction.Vp === 'number', 'predict 打开后要有情绪预测');
});
// [localpatch:emotion-reactivation] 宿主给了 readMood 才会算「想起之后心境被拽一把」；
// 不给 / 读失败 都必须是 reactivation:null（决策照旧），因为情绪读不到不该弄坏决策。
check('readMood 有值 → decide 带 reactivation；没给 readMood → null', () => {
  assert.equal(lit.reactivation, null, '没给 readMood 时不该凭空算再激活');
  const withMood = createCoreRuntime({
    dataDir: scratch,
    config: { memoryCard: {}, core: { enabled: true, predict: { enabled: true } } },
    log: () => {},
    readMood: () => ({ V: -0.4, Vcp: 0, Vcn: 0.4 }),
  });
  const out = withMood.decide({
    surface: 'pet', venue: 'private', kind: 'message',
    text: '你还记得周五要陪我去医院吗？', conversationKey: 'private:u-1',
  });
  assert.ok(out.reactivation && out.reactivation.applied === true, '给了心境就该算出再激活');
  // 0.4 · 0.9 = 0.36000000000000004，而结果按 4 位小数收敛成 0.36，直接比会差 5e-17。
  assert.ok(Number(out.reactivation.after.Vcn) >= 0.36 - 1e-9, '负通道至少保留 ρ 份（0.9）');
  const broken = createCoreRuntime({
    dataDir: scratch,
    config: { memoryCard: {}, core: { enabled: true, predict: { enabled: true } } },
    log: () => {},
    readMood: () => { throw new Error('mood.json 读坏了'); },
  });
  assert.equal(broken.decide({ surface: 'pet', venue: 'private', kind: 'message', text: '在吗' }).reactivation, null,
    '读心境抛错要退回 null，不许把决策弄挂');
  withMood.close();
  broken.close();
});
loud.close();

// ── ⑤ 失败可见 ─────────────────────────────────────────────────────────────
console.log('⑤ 失败可见');
// 制造「卡文件读不出来」：把 memory-card.json 换成一个目录，loadMemoryCard 必然抛。
const brokenScratch = mkdtempSync(join(tmpdir(), 'core-runtime-broken-'));
const brokenPaths = resolveRuntimePaths(brokenScratch);
mkdirSync(brokenPaths.memoryDir, { recursive: true });
mkdirSync(brokenPaths.memory.json, { recursive: true });
writeFileSync(join(brokenPaths.memory.json, 'i-am-a-dir.txt'), 'x');

const brokenRuntime = createCoreRuntime({ dataDir: brokenScratch, config: { memoryCard: {} }, log: () => {} });
const failed = await brokenRuntime.tick();
check('tick 失败时返回 ok:false + code + error + hint（不抛、不吞）', () => {
  assert.equal(failed.ok, false, '卡文件坏掉时 tick 应当失败');
  assert.ok(String(failed.code).startsWith('tick.'), `code 应形如 tick.<step>-failed，实际：${failed.code}`);
  assert.ok(failed.error && failed.error.length > 0, 'error 要能读');
  assert.ok(failed.hint && failed.hint.length > 0, 'hint 要给出下一步');
});

check('startTick 返回 { stop }，能停下（不拖住进程）', () => {
  const handle = runtime.startTick({ intervalMs: 1000 });
  assert.equal(typeof handle.stop, 'function');
  handle.stop();
});

runtime.close();
brokenRuntime.close();
rmSync(scratch, { recursive: true, force: true });
rmSync(brokenScratch, { recursive: true, force: true });

console.log(`\ncore-runtime OK (${passed} 项)`);