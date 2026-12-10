// 插件 → 核心模块引用的一致性回归（零运行时副作用，只读文件）。
//
// 背景（PITFALLS #68）：插件跑在 DSH 宿主进程里，热重载只重新加载插件自己的文件，
// 不会让 core/*.js 重新求值，于是「改了引擎却还在用旧引擎」。
// 绕法是对说明符挂缓存破坏后缀 `?rev=<值>`。
//
// Stage A 已把 21 个核心模块搬进 core/（src 留 re-export shim）；
// Stage B 把插件对核心的引用收口到 core/index.js 门面。
// 本测试现在钉三条（对齐方案 §8 Stage B「路径存在 + 无跨层裸 import」）：
//   1. 无跨层裸 import：已迁入 core/ 的模块，插件必须走 core/index.js 门面，不得直接指 src/X.js；
//   2. 路径存在：插件 import 的每条 src/X.js 必须真实存在（防路径漂移）；
//   3. core 内部 ?rev= 单值（模块级状态才不分裂）——privacy 是无 rev 例外（跨 core 与 plugins/lib 双域）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIB = path.join(ROOT, 'plugins', 'coreecho', 'lib');
const SRC = path.join(ROOT, 'src');
const CORE = path.join(ROOT, 'core');

let failures = 0;
let internalRevs = new Set();
const ok = (cond, label) => {
  if (cond) console.log(`✅ ${label}`);
  else { failures += 1; console.error(`❌ ${label}`); }
};

const files = fs.readdirSync(LIB).filter((f) => f.endsWith('.js'));
const SPEC_RE = /from\s+'([^']+)'/g;

const srcImports = [];   // { file, line, name, rev } —— 直接指 ../../../src/X.js 的
const facadeUses = [];   // { file, line } —— 走 ../../../core/index.js 门面的
const coreDirect = [];   // { file, line, name } —— 直接指 ../../../core/X.js（非 index.js，绕过门面）的

for (const file of files) {
  const full = path.join(LIB, file);
  const lines = fs.readFileSync(full, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const match of line.matchAll(SPEC_RE)) {
      const spec = match[1];
      if (spec.startsWith('../../../src/')) {
        const rel = spec.slice('../../../src/'.length);
        const [name, query = ''] = rel.split('?');
        const rev = /(?:^|&)rev=([^&]*)/.exec(query)?.[1] ?? '';
        srcImports.push({ file, line: index + 1, name, rev });
      } else if (spec.startsWith('../../../core/')) {
        const rel = spec.slice('../../../core/'.length);
        const [name, query = ''] = rel.split('?');
        const rev = /(?:^|&)rev=([^&]*)/.exec(query)?.[1] ?? '';
        if (name === 'index.js') facadeUses.push({ file, line: index + 1, rev });
        else coreDirect.push({ file, line: index + 1, name });
      }
    }
  });
}

console.log('## 1. 清单');
console.log(`   插件 lib 对 src/ 的直接引用 ${srcImports.length} 条；走 core/index.js 门面 ${facadeUses.length} 条；直指 core/X.js（非门面）${coreDirect.length} 条`);
ok(srcImports.length + facadeUses.length > 0, '本测试有对象');

console.log('## 2. 无跨层裸 import：已迁 core 的模块必须走 core/index.js 门面');
{
  const movedIntoCore = (name) =>
    fs.existsSync(path.join(CORE, name)) || fs.existsSync(path.join(CORE, 'support', name));
  const moved = srcImports.filter((i) => movedIntoCore(i.name));
  const direct = moved.map((i) => `${i.file}:${i.line} → ${i.name}`);
  ok(direct.length === 0,
    `没有插件直指已迁入 core/ 的模块${direct.length ? `（${direct.length} 条：${direct.slice(0, 8).join('; ')}${direct.length > 8 ? ' …' : ''}）` : '（核心 import 全部走门面）'}`);
  // privacy 是唯一合法的「直指 core/X.js」：它是跨 core 与 plugins/lib 双域的单实例特殊通道，
  // plugins/coreecho/lib/privacy.js 是 shim，必须转发到 core/support/privacy.js（无 rev），
  // 不能走 core/index.js —— 门面对 privacy 是命名空间（import * as privacy），不是模块实例本身，走了会 rev 分裂。
  const bad = coreDirect.filter((i) => !(i.name === 'support/privacy.js')).map((i) => `${i.file}:${i.line} → ${i.name}`);
  ok(bad.length === 0, `没有插件直指 core/X.js（privacy 单实例通道除外）${bad.length ? `（${bad.join('; ')}）` : ''}`);
}

console.log('## 3. 路径存在：插件 import 的每条 src/X.js 必须真实存在');
{
  const missing = [...new Set(srcImports.map((i) => i.name))].filter((n) => !fs.existsSync(path.join(SRC, n)));
  ok(missing.length === 0, `所有 src 引用路径存在${missing.length ? `（缺失：${missing.join(', ')}）` : ''}`);
  ok(fs.existsSync(path.join(CORE, 'index.js')), 'core/index.js 门面存在');
}

console.log('## 4. core 内部 ?rev= 单值（防模块级状态分裂）');
{
  const revs = new Map();
  const bare = [];
  for (const dir of [CORE, path.join(CORE, 'support')]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const full = path.join(dir, f);
      const lines = fs.readFileSync(full, 'utf8').split('\n');
      lines.forEach((line, index) => {
        for (const m of line.matchAll(/from\s+'(\.\/[^'?]+\.js)(\?rev=([^&']*))?'/g)) {
          const [, spec, , rev = ''] = m;
          if (!rev) { bare.push(`${f}:${index + 1} → ${spec}`); continue; }
          const list = revs.get(rev) ?? [];
          list.push(`${f}:${index + 1}`);
          revs.set(rev, list);
        }
      });
    }
  }
  // privacy 是无 rev 例外：它跨 core 与 plugins/coreecho/lib 双域，靠无 rev 才能和
  // src 的 `../plugins/coreecho/lib/privacy.js`（也是无 rev）拿到同一个实例。
  const realBare = bare.filter((b) => !b.includes('privacy.js'));
  ok(realBare.length === 0,
    `core 内部没有裸相对 import（privacy 除外）${realBare.length ? `（${realBare.length} 条：${realBare.slice(0, 5).join('; ')}）` : ''}`);
  ok(revs.size <= 1, `core 内部 ?rev= 取值只有一种（实际 ${revs.size} 种：${[...revs.keys()].join(' | ') || '无'}）`);
  internalRevs = new Set(revs.keys());
}

console.log('## 4b. 插件对 core/index.js 门面的引用必须挂 ?rev=（否则热重载仍拿旧 core）');
{
  // 2026-11-25 事故：插件 lib 的 `import ... from '../../../core/index.js'` 没有 rev，
  // DSH 宿主进程启动时按裸 URL 求值并缓存；之后 plugin_manager 关/开只重评插件文件，
  // 门面仍命中旧实例 → 线上「全量卡月归档」新代码永不生效。给门面加 rev 才算真正热重载。
  const bareFacade = facadeUses.filter((i) => !i.rev).map((i) => `${i.file}:${i.line}`);
  ok(bareFacade.length === 0,
    `插件门面 import 全部带 ?rev= ${bareFacade.length ? `（裸露 ${bareFacade.length} 条：${bareFacade.slice(0, 8).join('; ')}${bareFacade.length > 8 ? ' …' : ''}）` : `（${facadeUses.length} 条）`}`);
  const facadeRevs = new Set(facadeUses.map((i) => i.rev).filter(Boolean));
  ok(facadeRevs.size <= 1, `插件门面 ?rev= 取值只有一种（实际 ${facadeRevs.size} 种：${[...facadeRevs].join(' | ') || '无'}）`);
  const srcRevs = new Set(srcImports.map((i) => i.rev).filter(Boolean));
  const all = new Set([...facadeRevs, ...srcRevs, ...internalRevs]);
  ok(all.size <= 1,
    `插件门面 / src shim / core 内部 rev 全仓同值（实际 ${all.size} 种：${[...all].join(' | ') || '无'}）`);
}

console.log('## 4c. src 内部 import 也必须与 core 同 rev（防 src 侧漂移）');
{
  // 2026-12-07：发现 bridge.js 里 `./attend-gate.js?rev=v16`、`./bridge/config-read.js?rev=v7-v1`
  // 两处漂移——旧测试只查 core 内部 + 插件门面，漏了 src→src。这里补上：src/*.js 里所有
  // `from './X.js?rev='`（src 内部，./ 前缀；../core、../plugins 跨层由 §2/§4b 管）取值必须与 core 同值。
  const srcInternalRevs = new Set();
  const drift = [];
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.js'))) {
    const full = path.join(SRC, f);
    const lines = fs.readFileSync(full, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const m of line.matchAll(/from\s+'(\.\/[^']+\.js)(\?rev=([^&']*))?'/g)) {
        const [, spec, , rev = ''] = m;
        if (!rev) { drift.push(`${f}:${index + 1} → ${spec}`); continue; }
        srcInternalRevs.add(rev);
      }
    });
  }
  const coreRev = [...internalRevs][0] ?? null;
  const off = coreRev ? [...srcInternalRevs].filter((r) => r !== coreRev) : [...srcInternalRevs];
  ok(drift.length === 0, `src 内部 import 全部带 rev ${drift.length ? `（${drift.length} 条：${drift.slice(0, 5).join('; ')}）` : ''}`);
  ok(off.length === 0, `src 内部 rev 与 core 同值${off.length ? `（漂移：${off.join(' | ')}）` : ''}`);
}

console.log('## 5. 提醒：改 core/*.js 之后要 bump 全局 rev 并重载插件');
{
  const rev = [...new Set(srcImports.map((i) => i.rev).filter(Boolean))][0] ?? '(无)';
  console.log(`   当前 src 侧 rev = ${rev}`);
  console.log('   改 core/*.js 的正确姿势：');
  console.log('     1. 全仓库同时替换 core/ 里的 ?rev= 值（一个字面量，全仓同值；src shim 与插件 lib 的 core/index.js 门面引用也同步）');
  console.log('     2. node scripts/test-core-rev-sync.mjs');
  console.log('     3. plugin_manager set_plugin include:coreecho（关再开）触发插件重载');
  console.log('   只重启桥接没用：记忆维护跑在 DSH 宿主进程（plugins/coreecho/lib/index.js 的 timer）。');
  ok(true, '清单已打印');
}

console.log('## 6. core 内容指纹：改了 core 没 bump rev 直接红（2026-12-08 点火抖动的账）');
{
  // PITFALLS #161：core 改了、rev 没跟 → 宿主进程加载旧 core → 行为没变 → 被当灵异抖动。
  // 堵法：bump-rev 写 scripts/rev-fingerprint.json（rev + core 文件 sha1），
  // 这里重算对比：指纹对不上 = 有人改了 core 没 bump——红，并给出修法。
  const fpPath = path.join(ROOT, 'scripts', 'rev-fingerprint.json');
  if (!fs.existsSync(fpPath)) {
    ok(false, 'scripts/rev-fingerprint.json 不存在（跑 node scripts/bump-rev.mjs --fingerprint-only 生成基线）');
  } else {
    const manifest = JSON.parse(fs.readFileSync(fpPath, 'utf8'));
    const list = manifest.files || [];
    if (!Array.isArray(list) || list.length === 0) {
      ok(false, '指纹基线为空（重跑 node scripts/bump-rev.mjs --fingerprint-only）');
    } else {
      const crypto = (await import('node:crypto')).default ?? await import('node:crypto');
      // 行尾归一：指纹要认「内容」，不认 checkout 的换行风格。基线是在 LF 工作区生成的；
      // 在 core.autocrlf=true 的 clone 上按原始字节算，同一个 blob 会算成另一个 sha1，
      // 于是「没人改 core」也报过期（2026-12-10 在 CRLF worktree 里实测踩到，一处误判
      // 让整条 §6 看着像代码被改过）。bump-rev.mjs 用同一套归一，两边才可比。
      const sha1 = (f) => crypto.createHash('sha1')
        .update(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'))
        .digest('hex').slice(0, 16);
      const cur = new Map();
      const walk = (dir) => {
        for (const name of fs.readdirSync(dir).sort()) {
          const full = path.join(dir, name);
          if (fs.statSync(full).isDirectory()) { walk(full); continue; }
          if (!name.endsWith('.js')) continue;
          cur.set(path.relative(ROOT, full).replace(/\\/g, '/'), sha1(full));
        }
      };
      walk(CORE);
      walk(path.join(CORE, 'support'));
      const stale = [];   // 基线里有、现在 hash 变了
      const fresh = [];   // 现在有、基线里没有（新文件没进基线）
      for (const { file, hash } of list) {
        const now = cur.get(file);
        if (now === undefined) continue; // 已删除的文件不算
        if (now !== hash) stale.push(file);
      }
      for (const file of cur.keys()) {
        if (!list.some((x) => x.file === file)) fresh.push(file);
      }
      ok(stale.length === 0,
        `core 内容与 rev ${manifest.rev} 的指纹基线一致${stale.length ? `（过期 ${stale.length} 个：${stale.slice(0, 5).join(', ')}）` : ''}`);
      ok(fresh.length === 0,
        `core 没有基线外的新文件${fresh.length ? `（未入基线 ${fresh.length} 个：${fresh.slice(0, 5).join(', ')}）` : ''}`);
      if (stale.length || fresh.length) {
        console.error('   ❗ 改了 core 没 bump rev：宿主进程会加载旧 core，行为不生效还会被当灵异抖动。');
        console.error('   ❗ 修法：node scripts/bump-rev.mjs <新rev>，然后【重启 DSH 宿主】（插件无热重载，PITFALLS #161）。');
        failures += 0; // 上面 ok() 已计
      }
    }
  }
}

console.log(failures === 0 ? '\n✅ 核心引用一致性通过' : `\n❌ ${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);