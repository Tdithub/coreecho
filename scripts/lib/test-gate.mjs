// [localpatch:live-gate] 2026-12-02
// 「环境不在」和「行为不对」必须分得开。
//
// 背景：sweep 出 52 条从不进 audit 的测试时，其中 11 条一跑就红，但红的原因全是环境
// （DSH 没在跑 / SnowLuma 网关没起 / 没装 Playwright / config 里的模型不是多模态 /
// state 里没有 live B站 基线）。这些红如果挂进 audit，会变成「随机红」——而随机红比
// 没有测试更坏：它教会所有人忽略红。
//
// 所以约定三件事：
//   1. **跳过用专门的退出码 77**（`SKIP_EXIT`），不用 exit 0 冒充通过。
//      scripts/test-audit.mjs 会把 77 记成「跳过」，既不算 passed 也不算 failed。
//   2. **跳过必须打印原因**，而且原因要能指导人去准备环境（`hint`）。
//   3. **跳过是显式开关**：需要真实环境的测试默认不跑，`COREECHO_LIVE=1` 才跑。
//      「静默跳过」不在这套设计里——那才是假绿。
import net from 'node:net';

export const SKIP_EXIT = 77;

export function liveEnabled() {
  return process.env.COREECHO_LIVE === '1';
}

/** 打印「跳过 + 原因 + 怎么开启」并退出 77。绝不用 0 退出。 */
export function skip(name, reason, hint = '') {
  console.log(`⏭ 跳过 ${name}：${reason}`);
  if (hint) console.log(`   ${hint}`);
  process.exit(SKIP_EXIT);
}

/** 需要真实环境（DSH / 桥接 / 网关 / 外网）的测试：默认跳过，COREECHO_LIVE=1 才跑。 */
export function requireLive(name, reason, hint = '') {
  if (!liveEnabled()) {
    skip(name, `${reason}（默认不跑：设 COREECHO_LIVE=1 才跑）`, hint);
  }
}

/** 需要某个 npm 包存在（如 playwright）：缺了就跳过，别让 ENOENT 冒充产品缺陷。 */
export function requireModule(name, spec, hint = '') {
  try {
    // createRequire 在 ESM 里解析裸说明符，解析不到会抛 ERR_MODULE_NOT_FOUND
    const require = process.getBuiltinModule
      ? process.getBuiltinModule('node:module').createRequire(import.meta.url)
      : null;
    if (!require) throw new Error('node 版本太低，拿不到 createRequire');
    require.resolve(spec);
  } catch {
    skip(name, `缺少依赖 ${spec}`, hint || `npm install --no-save ${spec}`);
  }
}

/**
 * 需要某个包能真的 import 成功（不只是存在）：缺 dist 构建产物时 require.resolve 会过、
 * 但内部子路径 import 会 ERR_MODULE_NOT_FOUND（2026-12-08 test-bridge-boot / @snowluma 撞过）。
 * 用动态 import 试一次，失败就跳过——这类是环境问题，不该冒充产品缺陷。
 */
export async function requireImportable(name, spec, hint = '') {
  try {
    await import(spec);
  } catch (err) {
    const why = String(err?.code || err?.message || '未知').slice(0, 90);
    skip(name, `依赖 ${spec} 无法加载（${why}）`, hint || `重新安装/构建该依赖后再跑（npm rebuild ${spec}）`);
  }
}

/** 需要 Windows（start.bat CRLF / chcp 等只在 Windows 有意义的断言）：非 Windows 跳过。 */
export function requireWindows(name, why = '') {
  if (process.platform !== 'win32') {
    skip(name, `Windows 专属${why ? `（${why}）` : ''}，当前平台 ${process.platform}`);
  }
}

/** 需要仓库根的 config.json（线上配置不入库，只在真机有）：没有就跳过。 */
export function requireRepoConfig(name) {
  const fs = process.getBuiltinModule('node:fs');
  if (!fs.existsSync(new URL('../../config.json', import.meta.url))) {
    skip(name, '仓库根没有 config.json（线上配置不入库，只在真机有）');
  }
}

/**
 * 能不能连上某个本地端口（看服务在不在）。
 * 用途：把「服务没起」和「服务起了但行为不对」分开——前者跳过，后者红。
 */
export function canConnect(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = net.connect({ port: Number(port), host });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}