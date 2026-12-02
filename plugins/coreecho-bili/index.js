/**
 * coreecho-bili —— 宿主半边（P3-B 空壳，与 coreecho-qq/index.js 同构）
 *
 * 这一版刻意什么都不做：B站 的后端路此刻仍住在 coreecho 宿主里
 * （extensions/bili 经 api.registerApi 挂在 /dsh-coreecho/api/* 这些绝对路径上），
 * 所以本包先只提供「一个能被 loader 解析的宿主 entry」，让 patch 行成立、
 * 让客户端半边有宿主可挂。
 *
 * ⚠️ 行名必须解析到本包自身（coreecho-bili），不能落回 coreecho 客户端包：
 *    cordis 的 Registry 以 callback 函数本体为 identity key，同一个模块标识符
 *    被两个 loader 源解析成两份会报 "multiple Loader sources" 并 fatal。
 *
 * 真正的搬迁在后面几个阶段：P3 把 bili.* 的写门面与路由实现从 coreecho 的
 * lib/index.js + lib/extensions.js 移进本包，届时这里会 provide 出 bili 的 Service。
 */
export function apply() {}
