// qq-scene-gate — QQ 会话的场景守卫（薄壳）。判定/采样/拦截全在 scene-gate-guard.mjs，这里只声明「场地按会话归属反查」。
//
// 保留文件名与导出形状（`name` / `inject` / `apply` / `pickSceneGateConfig`）是硬约束：
//   · 两个 QQ preset 的 agent.cordis.yml 各有一行 `- id: qq-scene-gate` + `name: ./qq-scene-gate.mjs`
//   · 各自的壳文件 `dsh/agent-presets/<preset>/qq-scene-gate.mjs` 指回本文件（唯一实现）
//   · plugins/coreecho/package.json 的 exports/files 里也有它
// 改名会让上面三处同时失效，且 back-compat 没有收益——所以只是把实现搬走，名字不动。
//
// 为什么 QQ 这条不声明 venue：QQ 的场地（群/私 × 时段 × 谁在说）必须按**当前会话**判，
// 靠桥接 `/api/sessions` 把 `exec.agent.id` 反查成 `group:123` / `private:456`。
// 声明式场地（`venue: 'dispatch'`）只用于没有 QQ 会话 key 的通道，见 dispatch-scene-gate.mjs。

import { makeSceneGatePlugin, pickSceneGateConfig } from './scene-gate-guard.mjs';

const plugin = makeSceneGatePlugin({ name: 'qq-scene-gate' });

export const name = plugin.name;
export const inject = plugin.inject;
export const apply = plugin.apply;
export { pickSceneGateConfig };
