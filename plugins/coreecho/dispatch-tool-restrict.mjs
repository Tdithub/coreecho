// coreecho 调度子 agent 的安全硬边界：只允许「查资料/看视频」的只读工具。
//
// 与 qq-tool-restrict.mjs 的区别：
//   qq-tool-restrict 的白名单是「前缀」——mcp__snowluma__* 全部放行（含 QQ 消息工具）；
//   调度子 agent 没有任何 QQ 消息工具，所以这里白名单**精确到 4 个只读工具**，
//   不是前缀匹配，多一个都不会放行。
//
// 危险工具名单（RESTRICTED_TOOL_NAMES）复用 qq-tool-restrict.mjs 的导出，
// 避免两份名单漂移（test-preset-local-tools.mjs 会对账）。

export const name = 'dispatch-tool-restrict'

export const inject = ['tools']

import { RESTRICTED_TOOL_NAMES } from './qq-tool-restrict.mjs'

// 只读白名单（精确到工具名）。web_fetch 是 web_search 的搭档（搜到后读正文）。
const SAFE_EXACT = new Set([
  'mcp__web-search-safe__web_search',
  'mcp__web-search-safe__web_fetch',
  'mcp__snowluma__bili_watch',
  'mcp__snowluma__bili_video',
])

export const SAFE_DISPATCH_TOOLS = Object.freeze([...SAFE_EXACT])

export function apply(ctx) {
  // 1) 把已知危险全局工具从 schema 隐藏（复用 qq-tool-restrict 的名单）。
  const restricted = new Set()
  function restrictAvailable() {
    const skipped = []
    for (const name of RESTRICTED_TOOL_NAMES) {
      if (restricted.has(name)) continue
      restricted.add(name)
      try {
        ctx.tools.restrict({ deny: [name] })
      } catch {
        restricted.delete(name)
        skipped.push(name)
      }
    }
    return skipped
  }
  restrictAvailable()
  ctx.on?.('tools/change', () => {
    try { restrictAvailable() } catch { /* 晚注册的全局工具执行期仍会被白名单拒绝 */ }
  })

  // 2) 执行期白名单：只允许 4 个只读工具。
  ctx.tools.guard((exec) => {
    const name = exec?.name
    if (typeof name !== 'string' || name.length === 0) return '工具名无效，已拒绝'
    if (SAFE_EXACT.has(name)) return
    return `工具 "${name}" 不在调度白名单内，已拒绝（调度子 agent 只允许只读工具 web_search / web_fetch / bili_watch / bili_video）`
  })
}
