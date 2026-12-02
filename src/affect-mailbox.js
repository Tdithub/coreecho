/**
 * 心境邮箱（[localpatch:mood-single-writer]）—— 回合与维护之间的**进程内**交接。
 *
 * 为什么需要它：回想闭环第④步算出的是**回合内**的 `reactivation.after`（V_cur 的新值），
 * 而落盘只允许在维护环（`core/memory-card.js` 的 maintainMemoryCard）里发生一次 —— 那是全仓
 * 唯一写 `card.moodValence` 的地方。两边不在同一个调用栈里：
 *   · 桥接（src/bridge.js）在收到消息、重排记忆时算出 after，却从不写卡；
 *   · 插件维护器（plugins/coreecho/lib/memory-card.js → runtime.tick）每 60 秒才跑一次。
 * 于是把 after 塞进这个邮箱，等下一次 tick 取走落盘。**邮箱不是存储**：进程退出就没了，
 * 而卡里那份才是唯一真相；丢了最多是「这一轮的余味没记上」，不会让状态分叉。
 *
 * 位置说明：放在 src/ 而不是 runtime/，因为它的两个使用者分别在「回合侧」（bridge）与
 * 「维护侧」（runtime.tick），而 runtime 的依赖方向是 runtime → src → core。邮箱零依赖、
 * 无 IO，谁都能 import，不构成反向依赖。
 *
 * 键 = 记忆目录（`resolveMemoryCardPaths(dir).dir`）。用目录而不是角色 id：切角色会换目录，
 * 邮箱天然按角色隔离，不用管角色生命周期。
 *
 * 三条纪律：
 *   ① 只收 `applied === true` 的再激活结果（没想起东西的那一轮不改心境 ── 那是睡眠衰减的事）；
 *   ② 同一个键只留**最后**一次（回合一多，中间那几轮的余味没有意义，最新的一轮才是「现在」）；
 *   ③ 容量有上限（默认 64 个键），防止长期运行的宿主把几百个已删角色的目录攒在内存里。
 */

/** 邮箱容量：正常只有当前角色 + 偶尔切换的残留，几十个足够。 */
export const AFFECT_MAILBOX_CAP = 64;

const mailbox = new Map();

/**
 * 记一轮回想的结果，等下一次维护取走落盘。
 * @param {string} key 记忆目录（resolveMemoryCardPaths().dir）
 * @param {{applied?:boolean,after?:{Vcp?:number,Vcn?:number}}} affect recall-rerank / core-terminal 的 reactivation
 * @returns {boolean} 是否收下
 */
export function noteAffect(key, affect) {
  const k = String(key ?? '');
  if (!k || !affect || typeof affect !== 'object' || affect.applied !== true) return false;
  const after = affect.after && typeof affect.after === 'object' ? affect.after : null;
  if (!after) return false;
  const Vcp = Number(after.Vcp);
  const Vcn = Number(after.Vcn);
  if (!Number.isFinite(Vcp) && !Number.isFinite(Vcn)) return false;
  const value = {
    Vcp: Number.isFinite(Vcp) ? Vcp : 0,
    Vcn: Number.isFinite(Vcn) ? Vcn : 0,
    count: Math.max(0, Math.round(Number(affect.count) || 0)),
  };
  // 重新插入 → Map 的迭代顺序就是「最近写入」，淘汰时从最旧的开始。
  mailbox.delete(k);
  mailbox.set(k, value);
  while (mailbox.size > AFFECT_MAILBOX_CAP) {
    const oldest = mailbox.keys().next();
    if (oldest.done) break;
    mailbox.delete(oldest.value);
  }
  return true;
}

/**
 * 取走某个键的心境（取完即清：一次 only-once 交接，避免同一轮回味被落盘两次）。
 * @param {string} key
 * @returns {{Vcp:number,Vcn:number,count:number}|null}
 */
export function takeAffect(key) {
  const k = String(key ?? '');
  if (!k) return null;
  const value = mailbox.get(k);
  if (!value) return null;
  mailbox.delete(k);
  return { ...value };
}

/** 只看不取（诊断用）。 */
export function peekAffect(key) {
  const value = mailbox.get(String(key ?? ''));
  return value ? { ...value } : null;
}

/** 清空（测试与角色删除用）；不传键 = 全清。 */
export function clearAffect(key = '') {
  if (!key) mailbox.clear();
  else mailbox.delete(String(key));
}

/** 当前邮箱里有多少个键（诊断用）。 */
export function affectMailboxSize() {
  return mailbox.size;
}