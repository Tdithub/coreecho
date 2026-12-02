// [localpatch:coopanion-alarms]
// Coopanion 唤醒器（alarms.json）的读取与「执行回执」追踪 —— 纯函数、零依赖、可独立测试。
//
// 回执原理（见 docs/cases/2026-11-20-coopanion-bridge.md）：
//   Coopanion 的 Alarms 类到点触发提醒时（takeDue），一定会把那个 alarm 从 alarms.json
//   里移除（非 daily 直接删 / daily 的 at 重算为下次）并写盘。所以「设提醒后，自己记下的
//   alarm id 从 alarms.json 里消失了」就是「提醒已触发」的确定回执信号（比解析 Coo 回复
//   文案可靠，模型措辞会变）。
//
// 追踪方式：转发指令前读一次 alarms.json 的 id 集合 S1 → Coo 设完后再读 S2 → 新 id =
//   S2 - S1 记为 pending → 后台轮询 alarms.json，pending 里某个 id 消失 = 已触发 → 回执。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * 读 Coopanion 的 alarms.json。
 * @param {string} alarmsFile 绝对路径
 * @returns {{next:number, alarms:Array<{id:string, at:number|null, note:string, daily:boolean}>}|null}
 *          文件不存在 / JSON 解析失败 / 结构不对 → null
 */
export function readAlarms(alarmsFile) {
  try {
    if (!alarmsFile || !existsSync(alarmsFile)) return null;
    const parsed = JSON.parse(readFileSync(alarmsFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.alarms)) return null;
    return {
      next: typeof parsed.next === 'number' ? parsed.next : 0,
      alarms: parsed.alarms.filter((a) => a && typeof a === 'object'),
    };
  } catch {
    return null;
  }
}

/**
 * 前后 diff：after 里有、before 没有的 alarm id（即这一轮新设的）。
 * @returns {string[]} 新 alarm id 列表（保持 after 里的顺序）
 */
export function diffNewAlarmIds(before, after) {
  const beforeIds = new Set((before?.alarms ?? []).map((a) => a?.id).filter((v) => typeof v === 'string' && v));
  return (after?.alarms ?? [])
    .map((a) => a?.id)
    .filter((id) => typeof id === 'string' && id && !beforeIds.has(id));
}

/**
 * 读 pending 文件（coreecho 自己维护的「待回执 alarm」列表）。
 * @returns {Array<{alarmId:string, at:number|null, note:string, setAt:number}>}
 */
export function loadPending(pendingFile) {
  try {
    if (!pendingFile || !existsSync(pendingFile)) return [];
    const parsed = JSON.parse(readFileSync(pendingFile, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p) => p && typeof p.alarmId === 'string');
  } catch {
    return [];
  }
}

/** 写 pending 文件（容错：写失败静默忽略，不影响主流程）。 */
export function savePending(pendingFile, pending) {
  try {
    if (!pendingFile) return;
    mkdirSync(dirname(pendingFile), { recursive: true });
    writeFileSync(pendingFile, JSON.stringify(pending, null, 2), 'utf8');
  } catch {
    /* 状态文件写失败不影响转发，下次轮询会重试 */
  }
}

/**
 * 判断哪些 pending alarm 已经触发（id 从当前 alarms.json 里消失了）。
 * 注意：daily 闹钟触发后 id 不变（at 重算为下次），不会被判为「已触发」——MVP 只追踪一次性提醒。
 * @param {Array} pending 待回执列表
 * @param {Set<string>} currentIds 当前 alarms.json 里的 id 集合
 * @returns {{fired:Array, remaining:Array}} fired=已触发（回执要写），remaining=仍在等
 */
export function splitFired(pending, currentIds) {
  const fired = [];
  const remaining = [];
  for (const p of pending) {
    if (currentIds.has(p.alarmId)) remaining.push(p);
    else fired.push(p);
  }
  return { fired, remaining };
}
