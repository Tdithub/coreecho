# 2026-12-22 观察台账轮转指纹修复

## 现象
第 14 张快照之后，观察工具读取 `state/bridge.log` 的窗口计数明显低于真实日志：台账记录 cognition/core/rest/prompt 为 11/11/17/3，但从旧卷与当前卷拼接复核为 32/32/43/8。

## 根因
`C:\Users\Muxi\coreecho-observe\snapshot.mjs` 原先只用 `currentSize < previousOffset` 判断轮转。日志轮转后新文件可以比旧偏移更大，因此会把新文件前半段误当成已读，既不标 `rotated` 也不告警。旧偏移 239622，新文件已长到 441163，正好触发了这个静默漏计。

## 修法
观察工具在 `state.json` 额外保存 bridge/plugin 文件前 4096 字节的 SHA-256 短指纹。下一次快照同时比较偏移和指纹：文件变短或头指纹变化都从 0 重新读，并在 `uncertainty` 显形为轮转。原有按 byte offset 增量读取与部分行处理不变；这是观察侧修复，不改运行时配置、不重启桥接。

## 取舍
保留纯只读增量方案，而不是每次全量扫描或依赖文件名/mtime：全量扫描成本高，mtime 不能区分内容重写；4096 字节指纹开销固定、回滚只需恢复观察工具文件。极小概率是轮转后新文件头恰好相同，但比 size-only 静默漏计更可见、更可复核。

## 验证
- `node C:\Users\Muxi\coreecho-observe\snapshot.mjs --selfcheck`：5 条全过。
- 隔离临时目录：基线后替换为更大的新文件，下一次快照输出 `bridge.log 轮转过` 与 `plugin.log 轮转过`，并从 0 读取 7002B；通过。
- 真实第 14 窗口只读复核：旧卷与当前卷拼接后 bridge 计数 11→32、core 11→32、rest 17→43、prompt 3→8、anchors 3→7，与桥接启动记录吻合。
- 日报修复：通过控制台 JSON `POST /api/restart`（先试无 Content-Type 请求返回 415，按接口契约改为 `Content-Type: application/json` + `{}` 后 200），10:34:07 新桥接已启动，运行进程加载 `45bc4d9` 后的代码。

## 残余
日报的跨午夜/迟到标题仍需真实触发或调试接口证据；观察工具改动位于 `C:\Users\Muxi\coreecho-observe`，该目录不是 coreecho Git 仓库，需按部署方式保留/同步，不能伪装成 coreecho 提交。真实 20000 行轮转尚未达到，当前 bridge.log 约 4596 行，新上限未实测轮转边界。

## 交接块
```text
观察台账已修复 size-only 轮转漏计：snapshot.mjs 现在保存并比较 bridge/plugin 文件头指纹，轮转后从 0 读取并写 uncertainty；selfcheck 5/5，隔离轮转夹具通过。第14窗真实复核为 bridge cognition/core/rest/prompt 32/32/43/8（旧台账漏成11/11/17/3）。日报修复已通过控制台 JSON 重启，10:34:07 新桥接加载；跨午夜标题仍待真实证据。不要把 coreecho-observe 改动当作 coreecho Git 提交，它是独立目录。```