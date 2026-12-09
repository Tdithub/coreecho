// [localpatch:boot-once-guard] 静态钉住「注入了却没说它是谁」这一类事故。
//
// 背景（2026-12-09 事故）：`b7092cf` 把档位口径统一到 core 后，桥接里
//   createCoreLine({ …, relationTierOfPoints })
// 传了这个依赖，但 import 只写了 relationSlotOf。core-line 构造期校验「必须是函数」，
// 于是桥接一启动就 TypeError 秒崩；而 `test:audit` 全绿——因为
//   · 启动冒烟（test-bridge-boot.mjs）只跑到 outbox 初始化就退出，
//     而 createCoreLine 是**在拼提示词时才构造**的（src/bridge.js:13309），根本不在那之前；
//   · `node --check` 只看语法，看不见未定义的标识符。
//
// 这条测试补的就是这个缝：core-line / cognition-line 的依赖对象是一份**硬契约**
// （少一个就抛），所以逐个检查「这个对象字面量里当值用的裸名字，在文件里有没有声明」。
// 它不查全文件的 no-undef（那要上 eslint），只盯这两处契约——小、确定、不误报。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = path.join(ROOT, 'src', 'bridge.js');

const GLOBALS = new Set([
  'console', 'process', 'globalThis', 'Math', 'JSON', 'Date', 'Promise', 'Set', 'Map', 'WeakMap',
  'Number', 'String', 'Boolean', 'Array', 'Object', 'Symbol', 'BigInt', 'RegExp', 'Error', 'TypeError',
  'undefined', 'null', 'true', 'false', 'Buffer', 'URL', 'URLSearchParams', 'Intl', 'structuredClone',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'TextEncoder',
  'TextDecoder', 'queueMicrotask', 'require', 'module', 'exports', '__dirname', '__filename',
]);

const ID = '[A-Za-z_$][\\w$]*';

/** 收集文件里所有「声明过的名字」：import 绑定 / const·let·var / function / class。 */
export function declaredNames(src) {
  const names = new Set(GLOBALS);
  for (const m of src.matchAll(new RegExp(`import\\s+([\\s\\S]*?)\\s+from\\s+['"]`, 'g'))) {
    const spec = m[1];
    for (const d of spec.matchAll(new RegExp(`^(${ID})\\s*(?:,|$)`, 'g'))) names.add(d[1]);
    for (const d of spec.matchAll(new RegExp(`\\*\\s*as\\s+(${ID})`, 'g'))) names.add(d[1]);
    for (const d of spec.matchAll(/\{([\s\S]*?)\}/g)) {
      for (const part of d[1].split(',')) {
        const id = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim();
        if (id && new RegExp(`^${ID}$`).test(id)) names.add(id);
      }
    }
  }
  for (const m of src.matchAll(new RegExp(`\\b(?:const|let|var)\\s+(${ID})`, 'g'))) names.add(m[1]);
  // 注意：这里**故意不**解析 `const { a, b } = …` 这种解构。
  // 试过一版「从 { 到 ] = 中间全收名字」，跨行时会连 import 语句里的名字一起收进来，
  // 于是「把 import 删掉」的反向测试永远是绿的——一条不会响的检查比没有更糟。
  for (const m of src.matchAll(new RegExp(`\\bfunction\\s*\\*?\\s*(${ID})`, 'g'))) names.add(m[1]);
  for (const m of src.matchAll(new RegExp(`\\bclass\\s+(${ID})`, 'g'))) names.add(m[1]);
  return names;
}

/** 从 `factory(` 起截出平衡括号内的实参文本。 */
function callArgs(src, factory) {
  const at = src.indexOf(`${factory}(`);
  if (at < 0) return null;
  const start = src.indexOf('(', at);
  let depth = 0;
  for (let j = start; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, j);
    }
  }
  return null;
}

/** 按深度 0 的逗号切段（对象字面量里一行可能塞好几个依赖）。 */
function splitTop(segments) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of segments) {
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * 依赖对象里「当值用的裸名字」：
 *   foo,                 → foo
 *   foo: bar,            → bar（键名不算依赖，值才算）
 *   foo: () => x,        → 跳过（内联实现，不依赖外部名字；它自己的引用交给运行期）
 *   ...spread / 'str': x → 跳过
 */
export function usedNames(objText) {
  const out = new Set();
  // 实参是 `({ … })`——先把最外层那对花括号脱掉，否则 splitTop 一进去就 depth=1，
  // 里面所有逗号都在「深层」、永远不切段，整段被当成一个非标识符丢掉（检查会变成永远绿的）。
  let body = String(objText).trim();
  if (body.startsWith('{') && body.endsWith('}')) body = body.slice(1, -1);
  // 再把行注释抹掉：依赖常写成
  //     // 说明两句
  //     relationTierOfPoints,
  // 留着注释就会把整段当成「以 // 开头」，于是这条依赖被跳过——2026-12-09 那行正是这种写法。
  const clean = body.replace(/\/\/[^\n]*/g, '');
  for (const seg of splitTop(clean)) {
    const s = seg.trim().replace(/\n/g, ' ').trim();
    if (!s || s.startsWith('//') || s.startsWith('...')) continue;
    if (new RegExp(`^${ID}$`).test(s)) { out.add(s); continue; }
    const kv = s.match(new RegExp(`^(${ID})\\s*:\\s*(${ID})$`));
    if (kv) out.add(kv[2]);
  }
  return out;
}

export function offenders(src) {
  const declared = declaredNames(src);
  const missing = [];
  for (const factory of ['createCoreLine', 'createCognitionLine']) {
    const args = callArgs(src, factory);
    if (!args) continue;
    for (const name of usedNames(args)) {
      if (!declared.has(name)) missing.push(`${factory}: ${name}`);
    }
  }
  return missing;
}

test('core-line / cognition-line 的依赖：用了就必须在老远的地方声明过（否则拼提示词时秒崩）', () => {
  const src = fs.readFileSync(BRIDGE, 'utf8');
  assert.deepEqual(offenders(src), [], '这些名字被当依赖传进去，但文件里没有 import/声明 —— 构造期就会 TypeError');
});

test('这条检查真的会响：把 import 拿掉必须报出来（别设成永远绿的假检查）', () => {
  const src = fs.readFileSync(BRIDGE, 'utf8');
  const line = "import { relationSlotOf, relationTierOfPoints } from '../core/support/venue-gate.js";
  const broken = src.replace(line, "import { relationSlotOf } from '../core/support/venue-gate.js");
  assert.notEqual(broken, src, '这条测试依赖 2026-12-09 那行 import 的原文，桥接重构后请同步改这里');
  assert.deepEqual(offenders(broken), ['createCoreLine: relationTierOfPoints']);
});
