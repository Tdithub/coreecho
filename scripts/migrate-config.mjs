/**
 * [localpatch:config-drift] 把宿主配置里「跟设计稿默认值不一致」的叶子找出来（并且可以就地清掉）。
 *
 * 现象：`~/.dsh/coreecho/config.json` 是几个月前存下来的整份快照 —— 那时候 core 的默认值还是旧的
 * （SLEEP_EMO_DECAY 0.05 / FLASH_DECAY_FACTOR 0.3 / labelG 老表 / consolidation.lambda0 0.02 /
 * maxSteps 365）。**显式配置覆盖代码默认值**，于是「默认值回设计稿」那笔提交在实际运行的进程里
 * 一点效果都没有：卡上照样写着 0.05、访闯照样按老表算。
 *
 * 修法：不让用户在几十个文件里手改，而是拿「代码里的默认值」当唯一权威（设计稿），
 * 逐叶子比对宿主配置，**把漂移的叶子删掉**（删掉 = 回落到代码默认值 = 设计稿现值）。
 * 用户自己拍过板的值（W 相关：lambda0 / forgetting.enabled）不进漂移名单，永远保留。
 *
 * 用法：
 *   node scripts/migrate-config.mjs                # 只看（默认 dry-run）
 *   node scripts/migrate-config.mjs --write        # 备份后清掉漂移项
 *   node scripts/migrate-config.mjs --config <路径> --write
 *   node scripts/migrate-config.mjs --json         # 机器可读，给别的脚本接
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { memoryCard, coreTerminal } from '../core/index.js?rev=20261203-v12-memory';

const DEFAULT_CONFIG_PATH = join(homedir(), '.dsh', 'coreecho', 'config.json');

/** 用户拍过板、绝不能被「回设计稿」抹掉的值（口径见 docs/ROADMAP.md 与 spec-sync case）。 */
const LOCKED = [
  'memoryCard.forgetting.lambda0', // 用户 2026-11 拍板 0.01（设计稿是 0.02，这里故意不一样）
  'memoryCard.forgetting.enabled', // 用户拍板：遗忘默认开
  'memoryCard.consolidation.enabled', // 同上：睡眠巩固跟着遗忘一起开
  'memoryCard.maxRecords', // 容量上限是运行参数（不是设计稿常量），2000 是现场实测值
];

/**
 * 只清这些键 —— 它们是**设计稿里的常量**，写死在 config 里等于把设计稿钉在旧版本。
 * 其余键一律不动：`quarantine.enabled` / `memoryRoute.enabled` / `schema.enabled` / `warnChars` /
 * `injectMaxChars` / `retrieval.kappa` / `metacognition.sourceConf` 这些是**用户按现场调出来的运行
 * 参数**，跟设计稿默认值不同是正常的。把它们一起「回默认」= 悄悄关掉隔离区、关掉记忆路由，
 * 那不是迁移，是破坏（AGENTS §1.3「不补屎山」的反面）。
 */
const SPEC_KEYS = [
  'memoryCard.forgetting.flashDecayFactor',
  'memoryCard.forgetting.maxSteps',
  'memoryCard.forgetting.labelG',
  'memoryCard.consolidation.flashDecayFactor',
  'memoryCard.consolidation.replayBoost',
  'memoryCard.consolidation.sleepEmoDecay',
  'memoryCard.consolidation.lambda0',
];

/** key 是否在 SPEC_KEYS 里（支持整棵子树：labelG 下的每个标签都算）。 */
const isSpecKey = (dotted) => SPEC_KEYS.some((k) => dotted === k || dotted.startsWith(`${k}.`));

const args = process.argv.slice(2);
const wantWrite = args.includes('--write');
const wantJson = args.includes('--json');
const configPath = (() => {
  const i = args.indexOf('--config');
  if (i >= 0 && args[i + 1]) return resolve(args[i + 1]);
  const eq = args.find((a) => a.startsWith('--config='));
  if (eq) return resolve(eq.slice('--config='.length));
  return DEFAULT_CONFIG_PATH;
})();

/** 打平成 { 'a.b.c': leaf }（只下探普通对象；数组当叶子，别去比 [0]）。 */
function flatten(obj, prefix = '', out = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    if (prefix) out[prefix] = obj;
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

/** 按 'a.b.c' 删掉一个叶子；删完如果父对象空了，顺手把空对象也删掉（免得留一堆 {}）。 */
function dropPath(root, dotted) {
  const parts = dotted.split('.');
  const stack = [];
  let node = root;
  for (const p of parts.slice(0, -1)) {
    if (!node || typeof node !== 'object' || !(p in node)) return false;
    stack.push([node, p]);
    node = node[p];
  }
  const last = parts[parts.length - 1];
  if (!node || typeof node !== 'object' || !(last in node)) return false;
  delete node[last];
  // 自底向上清空壳
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const [parent, key] = stack[i];
    const child = parent[key];
    if (child && typeof child === 'object' && !Array.isArray(child) && Object.keys(child).length === 0) delete parent[key];
  }
  return true;
}

if (!existsSync(configPath)) {
  console.log(`没找到配置：${configPath}（不需要迁移，代码默认值已经在生效）`);
  process.exit(0);
}

let raw;
try {
  raw = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (e) {
  console.error(`配置读不出来：${configPath}\n  ${e.message}`);
  console.error('  先修好 JSON 再迁移（这个脚本不改坏数据，所以直接退出）');
  process.exit(1);
}

const specDefaults = {
  'memoryCard': flatten(memoryCard.DEFAULT_MEMORY_CARD_CONFIG),
  'core': flatten(coreTerminal.DEFAULT_CORE_TERMINAL_CONFIG),
};

const drift = [];
const same = [];
const locked = [];
const tuning = [];
const unknown = [];

for (const [section, defaults] of Object.entries(specDefaults)) {
  const user = raw[section];
  if (!user || typeof user !== 'object') continue;
  for (const [leafPath, userValue] of Object.entries(flatten(user))) {
    const dotted = `${section}.${leafPath}`;
    const specValue = defaults[leafPath];
    if (specValue === undefined) { unknown.push({ path: dotted, value: userValue }); continue; }
    if (LOCKED.includes(dotted)) { locked.push({ path: dotted, value: userValue, spec: specValue }); continue; }
    if (JSON.stringify(userValue) === JSON.stringify(specValue)) { same.push({ path: dotted, value: userValue }); continue; }
    // 跟默认值不一样、但不在 SPEC_KEYS 里 = 用户按现场调出来的运行参数，不动它。
    if (!isSpecKey(dotted)) { tuning.push({ path: dotted, value: userValue, spec: specValue }); continue; }
    drift.push({ path: dotted, value: userValue, spec: specValue });
  }
}

const report = { configPath, write: wantWrite, drift, locked, tuning, unknown, sameCount: same.length };

if (wantJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`配置：${configPath}`);
  console.log(`设计稿默认值一致的叶子：${same.length} 个（不用管）`);
  console.log(`用户拍板保留：${locked.length} 个`);
  for (const l of locked) console.log(`  · 保留 ${l.path} = ${JSON.stringify(l.value)}（设计稿是 ${JSON.stringify(l.spec)}）`);
  console.log(`漂移（显式旧值盖住了设计稿常量）：${drift.length} 个`);
  for (const d of drift) console.log(`  ✗ ${d.path}: 配置 ${JSON.stringify(d.value)} → 设计稿 ${JSON.stringify(d.spec)}`);
  if (tuning.length) {
    console.log(`现场调出来的运行参数：${tuning.length} 个（跟默认值不同，但**不动**）`);
    for (const t of tuning.slice(0, 8)) console.log(`  · ${t.path} = ${JSON.stringify(t.value)}（默认 ${JSON.stringify(t.spec)}）`);
    if (tuning.length > 8) console.log(`  … 还有 ${tuning.length - 8} 个（--json 看全量）`);
  }
  if (unknown.length) {
    console.log(`配置里有、代码里没有的键：${unknown.length} 个（不动它，可能属于别的模块）`);
    for (const u of unknown.slice(0, 12)) console.log(`  ? ${u.path} = ${JSON.stringify(u.value)}`);
    if (unknown.length > 12) console.log(`  … 还有 ${unknown.length - 12} 个`);
  }
}

if (!drift.length) {
  if (!wantJson) console.log('\n没有漂移，收工。');
  process.exit(0);
}

if (!wantWrite) {
  if (!wantJson) console.log('\n（dry-run，什么也没改。要真清掉：加 --write）');
  process.exit(0);
}

// ── 写回：先备份，再删漂移叶子 ──
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backup = `${configPath}.bak-${stamp}`;
copyFileSync(configPath, backup);
const next = JSON.parse(JSON.stringify(raw));
let dropped = 0;
for (const d of drift) if (dropPath(next, d.path)) dropped += 1;
// 校验：删完还得是合法 JSON，且漂移全部消失（不然是脚本自己算错了路径）
for (const d of drift) {
  const still = flatten(next[d.path.split('.')[0]] ?? {});
  if (Object.prototype.hasOwnProperty.call(still, d.path.split('.').slice(1).join('.'))) {
    console.error(`内部错误：${d.path} 没删掉，放弃写回（原文未动）`);
    process.exit(1);
  }
}
writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
if (!wantJson) {
  console.log(`\n已备份：${backup}`);
  console.log(`已清掉 ${dropped} 个漂移键 —— 它们现在回落到代码默认值（= 设计稿现值）。`);
  console.log('要让新默认值真正生效：重载插件（plugin_manager set_plugin include:coreecho）或重启宿主。');
}