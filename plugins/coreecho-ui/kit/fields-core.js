// 字段描述原语 —— 拆分 P2-2a 从 coreecho/client-src/fields.js 上移进公共 kit，逐块搬运，逻辑零改动。
// 为什么在 kit 而不是某个渠道包：F() 在 fields.js 里被用近 300 次，QQ 段与 B站 段都靠它搭，
// 它是「怎么描述一个字段」的原语，不属于任何一个渠道。
// 注意 kit 被 coreecho 与各渠道 bundle 的 esbuild 各打一份 —— 这里只能是纯函数，
// 不放模块级可变状态（跨 bundle 共享状态走 cordis 服务，见 coreecho 的 client-src/store.js）。

import { p } from "./utils.js";

// ── 字段描述 ────────────────────────────────────────────────────────────
// 成本标签 + 重启标记（2026-11-06 用户第 6、13 条）：
// 每个会影响 token 花费的设置项，在界面上直接标出来（💰 数量=影响档位），
// 需要重启 DSH 才生效的，badge 里写成"改完需重启 DSH"。
export const FIELD_META = {
  "socialV2.engine.mode": { cost: 3, why: "机器模式最省" },
  "socialV2.cost.peakOffload": { cost: 1 },
  "socialV2.wait.mode": { cost: 2 },
  "socialV2.context.wakeMaxChars": { cost: 3 },
  "socialV2.context.wakeMessageLimit": { cost: 2 },
  "socialV2.context.wakeRecentLimit": { cost: 1 },
  "socialV2.context.rolloverContextTokens": { cost: 3 },
  "socialV2.context.rolloverTurns": { cost: 2 },
  "socialV2.wake.batchWindowMs": { cost: 2 },
  "socialV2.wake.batchWindowPrivateMs": { cost: 2 },
  "socialV2.wake.batchWindowDirectMs": { cost: 1 },
  "socialV2.wake.localFilterEnabled": { cost: 1, why: "省 token" },
  "socialV2.wake.localFilterRateMax": { cost: 1 },
  "socialV2.wake.recommendedProbability": { cost: 3 },
  "socialV2.proactive.enabled": { cost: 3 },
  "socialV2.proactive.probability": { cost: 3 },
  "socialV2.sticker.includeInPrompt": { cost: 2 },
  "socialV2.sticker.promptMaxStickers": { cost: 2 },
  "socialV2.sticker.matchEveryNWakes": { cost: 2 },
  "socialV2.vision.imageInput": { cost: 3, restart: true },
  "socialV2.voice.enabled": { cost: 1, restart: true },
  "slang.enabled": { cost: 2 },
  "purpose.gapMinMs": { cost: 3 },
  "purpose.dailyMax": { cost: 3 },
  "biliBridge.dynamics.enabled": { cost: 2 },
  "biliBridge.share.enabled": { cost: 2 },
  "biliBridge.share.times": { cost: 2 },
};
export const costBadgeOf = (pathStr, extra) => {
  if (extra && extra.badge) return extra.badge;
  let meta = FIELD_META[pathStr];
  if (!meta && /^socialV2\.tools\./.test(pathStr)) meta = { cost: 2, restart: true };
  if (!meta) return undefined;
  const coins = meta.cost ? "💰".repeat(meta.cost) : "";
  const tail = meta.restart ? "改完需重启 DSH" : (meta.why ?? "");
  return [coins, tail].filter(Boolean).join(" · ") || undefined;
};
export const F = (path, label, hint, kind = "text", extra = {}) => {
  const key = Array.isArray(path) ? path.join(".") : String(path);
  const badge = costBadgeOf(key, extra);
  return { path: p(path), label, hint, kind, ...extra, ...(badge ? { badge } : {}) };
};
