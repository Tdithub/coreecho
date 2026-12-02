// [core-support] 非设计稿机制：收件箱文件锁与轮转，纯工程件（文稿 锁 0 命中）。
/**
 * [localpatch:inbox-lock] inbox 交接锁：桥接进程（写）与插件进程（轮转/读）之间
 * 唯一的一处跨进程竞争点，用一个 O_EXCL 锁文件串起来。
 *
 * 为什么需要（2026-11-22，按主人拍板的存储加固方案）：
 *   原来 inbox 靠「轮转式交接」——桥接 1MB 时 `rm .1; rename(inbox → .1)`，
 *   维护器同时读 `.1 + inbox` 再靠 inboxSeen 去重。单次轮转不丢行，
 *   但**两次轮转之间维护器没读到**就会丢：第二次轮转的 `rm .1` 会把上一代
 *   还没被消费的内容直接删掉（群里刷屏 + 维护器卡住的组合）。
 *
 * 现在两条一起改：
 *   ① 轮转保留**两代**（inbox → .1 → .2），读取端读 `.2 + .1 + inbox`，
 *      所以即使两次轮转都发生在两次整理之间，内容也还在 .2 里；
 *   ② 轮转与读取都拿同一把锁文件（`<inbox>.lock`），避免「读到一半被改名」。
 *
 * 锁的语义是「尽力而为」：拿不到就降级（轮转跳过本轮、读取照读），
 * 绝不因为锁而丢数据或阻塞桥接发送。
 */
import fs from 'node:fs';

/** 锁文件路径（与 inbox 同目录，跟随角色切换）。 */
export function inboxLockPath(inboxPath) {
  return `${inboxPath}.lock`;
}

/**
 * 抢锁。成功返回 release()，失败返回 null（调用方降级）。
 * @param {string} lockPath
 * @param {{retries?:number, intervalMs?:number, staleMs?:number, now?:()=>number}} [opts]
 */
export function acquireLock(lockPath, { retries = 3, intervalMs = 50, staleMs = 30_000, now = Date.now } = {}) {
  const payload = `${process.pid} ${new Date(now()).toISOString()}\n`;
  let attempt = 0;
  // 上限只为防死循环：正常路径下 stale 分支不消耗重试次数。
  for (let guard = 0; guard <= retries + 4; guard += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try { fs.writeSync(fd, payload); } catch {}
      fs.closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try { fs.rmSync(lockPath, { force: true }); } catch {}
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') return null;
      // 陈旧锁（持锁进程崩了）：超过 staleMs 直接接管，避免永久卡死。
      // 注意：接管**不消耗**重试次数——重试次数是留给「有人在正常持锁」的场景的，
      // 用掉一次会让 retries:0 的调用方在刚好遇到陈旧锁时失败（2026-11-22 测试抓到）。
      let stale = false;
      try {
        const stat = fs.statSync(lockPath);
        stale = now() - stat.mtimeMs > staleMs;
      } catch {
        // 锁刚被别人释放：直接重取，不消耗重试。
        continue;
      }
      if (stale) {
        try { fs.rmSync(lockPath, { force: true }); } catch {}
        continue;
      }
      attempt += 1;
      if (attempt > retries) return null;
      sleepSync(intervalMs);
    }
  }
  return null;
}

/** 同步小睡（桥接的 append 是同步路径，不能 await）。 */
function sleepSync(ms) {
  try {
    // 不用 Atomics.wait 之外的花招：进程只睡几十毫秒，阻塞可接受。
    const shared = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(shared, 0, 0, Math.max(0, Number(ms) || 0));
  } catch {
    const end = Date.now() + Math.max(0, Number(ms) || 0);
    while (Date.now() < end) { /* spin */ }
  }
}

/**
 * 拿锁执行 fn；拿不到锁返回 fallback（默认 null），**不执行 fn**。
 * @template T
 * @param {string} lockPath
 * @param {() => T} fn
 * @param {{opts?:object, fallback?:any}} [extra]
 * @returns {T|any}
 */
export function withLock(lockPath, fn, { opts = {}, fallback = null } = {}) {
  const release = acquireLock(lockPath, opts);
  if (!release) return fallback;
  try {
    return fn();
  } finally {
    release();
  }
}

/** inbox 家族的三个文件名（读取端按「老 → 新」顺序消费）。 */
export function inboxGenerations(inboxPath) {
  return [`${inboxPath}.2`, `${inboxPath}.1`, inboxPath];
}

/**
 * 轮转：保留两代。调用方必须已持锁。
 * @returns {boolean} 是否真的轮转过
 */
export function rotateInboxGenerations(inboxPath, { maxBytes = 1024 * 1024 } = {}) {
  let size = 0;
  try { size = fs.statSync(inboxPath).size; } catch { return false; }
  if (!(size > maxBytes)) return false;
  try { fs.rmSync(`${inboxPath}.2`, { force: true }); } catch {}
  try {
    if (fs.existsSync(`${inboxPath}.1`)) fs.renameSync(`${inboxPath}.1`, `${inboxPath}.2`);
  } catch {}
  try {
    fs.renameSync(inboxPath, `${inboxPath}.1`);
    return true;
  } catch {
    return false;
  }
}
