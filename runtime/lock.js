// [localpatch:single-writer] 同一数据目录只许一个写者。
//
// 为什么要这把锁：记忆卡的铁律是「唯一写者」（runtime 文件头第 2 条），但那只是代码层的自觉——
// 一旦桌宠常驻和 `--once` 定时任务、或者插件宿主和桌面宿主同时跑，两个进程会各自读到旧卡、
// 各自写回，后写的把前写的记忆整段抹掉，而且不会有任何报错。这不是理论风险：
// `--once` 天生适合挂计划任务，而托管常驻进程的人也不会想到「先看有没有人开着」。
//
// 锁的形态：一个 JSON 文件（pid / 启动时间 / 宿主名），用 `wx` 独占创建——不用 flock，
// 因为 Windows 上 Node 没有可靠的跨进程 flock；`wx` + 存活探测的组合在每个平台行为一致。
// 陈旧锁（持有者已死）会被接管，不需要人手动删文件——但接管会写日志，免得「悄悄接管」掩盖了崩溃。
//
// 它不保证：不给网络文件系统兜底（SMB 上的 `wx` 语义各家不一），也不阻止绕过 runtime 的野生写者。

import fs from 'node:fs';
import path from 'node:path';

export const LOCK_VERSION = 1;

/** 默认存活探测：pid 活着 = true；已退出 = false；权限不足（EPERM）= 活着。 */
function defaultIsAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * 拿锁。
 *
 * @param {string} lockFile 锁文件路径（放 state/ 下）
 * @param {object} [opts]
 * @param {string} [opts.host] 谁在拿（'desktop' / 'plugin' / 'cli'），写进锁里方便排查
 * @param {number} [opts.pid]
 * @param {() => number} [opts.now]
 * @param {(pid:number) => boolean} [opts.isAlive] 注入点：测试里用来伪造「已死的持有者」
 * @param {(message:string) => void} [opts.log]
 * @returns {{ok:true, release:()=>void, info:object, replaced:boolean}
 *          |{ok:false, code:string, error:string, hint:string, holder:object|null}}
 */
export function acquireLock(lockFile, opts = {}) {
  const host = String(opts.host ?? 'unknown');
  const pid = Number(opts.pid ?? process.pid);
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const isAlive = typeof opts.isAlive === 'function' ? opts.isAlive : defaultIsAlive;
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  } catch (error) {
    // 父目录本身是个文件、或者盘是只读的——都归「写不了」，别让调用方以为拿到了锁。
    return {
      ok: false,
      code: 'lock.unwritable',
      error: String(error?.message ?? error),
      hint: `检查 ${path.dirname(lockFile)} 是否可写`,
      holder: null,
    };
  }
  const payload = { version: LOCK_VERSION, pid, host, startedAt: new Date(now()).toISOString() };

  const writeExclusive = () => {
    const fd = fs.openSync(lockFile, 'wx');
    try {
      fs.writeFileSync(fd, `${JSON.stringify(payload)}\n`, { encoding: 'utf8' });
    } finally {
      fs.closeSync(fd);
    }
  };

  const readHolder = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  const release = () => {
    // 只删自己的锁：万一锁已被接管（我们进程活太久+别人接管了），别把别人的锁删掉。
    const holder = readHolder();
    if (holder && Number(holder.pid) !== pid) return;
    try { fs.unlinkSync(lockFile); } catch {}
  };

  try {
    writeExclusive();
    return { ok: true, release, info: payload, replaced: false };
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      return {
        ok: false,
        code: 'lock.unwritable',
        error: String(error?.message ?? error),
        hint: `检查 ${path.dirname(lockFile)} 是否可写`,
        holder: null,
      };
    }
  }

  // 已存在：是活着的别人，还是上一个进程的尸体？
  const holder = readHolder();
  const holderPid = Number(holder?.pid) || 0;
  const alive = holderPid ? isAlive(holderPid) : false;
  if (holderPid && alive && holderPid !== pid) {
    return {
      ok: false,
      code: 'lock.busy',
      error: `另一个宿主正在使用这个数据目录（pid ${holderPid}，${holder?.host ?? '?'}，起于 ${holder?.startedAt ?? '?'}）`,
      hint: '先停掉它；如果确认它已经不在了，删掉 state/core.lock 再试',
      holder,
    };
  }
  if (!holderPid) {
    log(`锁文件内容不可读（可能上次被杀时写坏了），接管：${lockFile}`);
  } else if (!alive) {
    log(`接管陈旧锁：pid ${holderPid} 已不存在（起于 ${holder?.startedAt ?? '?'}）`);
  } else {
    log(`锁被自己（pid ${holderPid}）持有，按接管处理`);
  }

  // 接管：先删再独占创建。删失败（被别的进程抢先）就老实报忙。
  try { fs.unlinkSync(lockFile); } catch {}
  try {
    writeExclusive();
    return { ok: true, release, info: payload, replaced: true };
  } catch (error) {
    return {
      ok: false,
      code: 'lock.busy',
      error: `锁刚被别的进程抢走：${error?.message ?? error}`,
      hint: '稍后重试',
      holder: readHolder(),
    };
  }
}