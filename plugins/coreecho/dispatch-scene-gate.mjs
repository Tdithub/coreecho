// dispatch-scene-gate — 只读调度子 agent 的场景守卫（声明式场地：venue='dispatch'）。
//
// 为什么这条单独一个文件：dispatch 子 agent 是「她」为了让另一个 agent 去查资料/看视频而起的
// spawn 子会话，它 **没有 QQ 会话 key**，`/api/sessions` 里也查不到自己的 agentId。
// 用 QQ 那套「反查会话 → 判场地」在这里只会永远查不到 → 永远放行 → 一条样本都不落。
// 2026-12-10 的核对正是卡在这：B站/搜索类调用的主场地不在采样范围内。
//
// 声明场地后：判定走同一份 `sceneToolPolicy`，`venue='dispatch'` 落在缺省分支（全部放行），
// 所以**行为零变化**——唯一变化是样本文件里开始出现 `venue: "dispatch"` 的行，
// 让「要不要真拦」「深夜该不该让她刷 B站」这类问题第一次有数据可依。
//
// 场地口径：venue=dispatch、channel=dispatch（不是 group/private——它不属于任何聊天场地）。

import { makeSceneGatePlugin } from './scene-gate-guard.mjs';

const plugin = makeSceneGatePlugin({ name: 'dispatch-scene-gate', venue: 'dispatch', channel: 'dispatch' });

export const name = plugin.name;
export const inject = plugin.inject;
export const apply = plugin.apply;
