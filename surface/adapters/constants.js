// surface/adapters/constants.js · 各表面的能力子集
//
// 为什么每个表面要有自己的一份：`surface/contract.js` 的 `SURFACE_ACTION_TYPES` 是**全集**
// （所有表面加起来能做的事），而一个具体表面只能做其中一小撮——桌宠会发文字，但不会点赞、
// 不会发弹幕。适配器拿全集去校验就永远「支持」了它其实做不到的动作，那是假能力。
//
// 这些子集必须是全集的子集，`scripts/test-surface-contract.mjs` 会静态钉住这一点。

/** 桌宠（Coopanion）：把核心要说的话交给 Coo 执行。只有这一种。 */
export const PET_ACTION_TYPES = Object.freeze(['send_text']);

/**
 * QQ：今天也只有「发一条文字」。
 *
 * 为什么没登记 `reply` / `send_image`：草稿里不是不想要，而是**现在还做不到**——
 *   - `reply`（引用回复）要 `message_id`，而脑线记录的 KEEP_KEYS 里没有它，
 *     适配器拿不到引用目标就只可能编一个；
 *   - `send_image` 要图片素材，QQ 侧目前没有素材来源。
 * 把做不到的动作登记进来，等于向契约宣称「QQ 表面会引用回复」——假能力比没能力更坏。
 * 等真能做了再往这里加一行，加一行就要过测试。
 */
export const QQ_ACTION_TYPES = Object.freeze(['send_text']);

/** 各表面能力子集（按 id 索引；将来 bili 适配器加进来时在这里登记）。 */
export const SURFACE_ACTION_SUBSETS = Object.freeze({
  pet: PET_ACTION_TYPES,
  qq: QQ_ACTION_TYPES,
});