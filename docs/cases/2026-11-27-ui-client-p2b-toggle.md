# P2b 设置页状态收敛（下）：哨兵键 `__biliToQqToggle` → 壳内显式 state

> 用户请求（m00002）「将 coreecho ui 前端进行重构」；用户（m00455）拍板「继续在这个分支上做 P2」。
> 方案见 `docs/UI-CLIENT-REFACTOR-PLAN.md` §P2；P2 拆两步：P2a（上一步）= 纯 Context 迁移，P2b（本 case）= 哨兵键 → 壳内显式 state。
> 上一步 P2a case：`docs/cases/2026-11-27-ui-client-p2a-context.md`。

## 现象

- P2b 目标：把「B站↔QQ 记忆互通」开关的草稿，从塞进 `unified.__biliToQqToggle` 这个魔法字段，迁成壳内的显式 `biliToQqToggle` state。
- 现状（P2a 之后）：MemoryTab 的开关 `onChange` 调 `setUnified(["__biliToQqToggle"], e.target.checked)`，把 UI 草稿写进用户配置对象 `unified`；保存时壳 `normalizedQq` 读它、`normalizedUnified` 再 `delete` 它——一条「MemoryTab 通过配置对象给 save 传话」的隐形地道。
- 影响面：MemoryTab（开关读写）+ index.js 壳（normalizedQq / normalizedUnified / dirty / save / reset / loadConfig）+ AdvancedTab（用了 `normalizedUnified`）+ contract 测试断言。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows + DSH 0.2.1-rc.5 |
| CoreEcho 版本 | 1.0.0（仓库根 package.json） |
| 安装方式 | git（real 在 `C:\Users\Muxi\coreecho`，main @ 78405f6） |
| 工作树 | `C:\Users\Muxi\coreecho-ui-client-refactor`，branch `feat/ui-client-refactor`（HEAD = a55c3f1 = P2a 提交） |
| 备份 | P1 的 `_backups/client-src-pre-P1-20261127-081951/` |

## 根因

- 代码位置（改动前）：
  - `client-src/tabs/MemoryTab.js`：`:151` `biliToQq = qq?.biliBridge?.memory?.enabled !== false && qq?.biliBridge?.enabled !== false`（读 normalizedQq 的有效值）；`:154` `biliToQqDraft = typeof unified?.__biliToQqToggle === "boolean" ? unified.__biliToQqToggle : biliToQq`（草稿优先）；`:270` checkbox `checked: biliToQqDraft, onChange: ... setUnified(["__biliToQqToggle"], e.target.checked)`。
  - `client-src/index.js` 壳：`:229-239` `normalizedQq` 读 `unified.__biliToQqToggle` 折进 `qq.biliBridge.memory.enabled`；`:238-243` `normalizedUnified` `delete next.__biliToQqToggle`（保存前摘掉脏字段）；`:245-303` `save` 传 `{ qq: normalizedQq, bili, unified: normalizedUnified, ... }`。
- 问题链条：
  1. 这个 toggle 的「真值」在 `qq.biliBridge.memory.enabled`，但「草稿」寄存在 `unified` 的一个魔法字符串字段上。
  2. `unified` 是**用户配置对象**，混入 `__biliToQqToggle` 这类非持久化 UI 草稿，是历史债：配置和 UI 状态边界不清，且草稿随 `unified` 到处流转，得靠 `normalizedUnified` 在保存前手动摘除。
- 为什么之前没做：P2a 先铺好 SettingsCtx（`setBiliToQqToggle` 有地方放），P2b 才把哨兵键迁成显式 state；把「碰保存语义」隔离到独立 commit 可独立回滚。

## 完整逻辑

- **链路**：MemoryTab 开关 `onChange` → `setBiliToQqToggle(e.target.checked)`（壳内 state，`null`=没动过）→ 壳 `normalizedQq`（`useMemo`，dep `[qq, biliToQqToggle]`）把 toggle 折进 `qq.biliBridge.memory.enabled` → `save` 直接 POST `unified`（不再需要 `normalizedUnified` 摘字段）→ 保存成功 / `reset` / `loadConfig` 都 `setBiliToQqToggle(null)` 重置草稿。
- **机制**：`biliToQqToggle` 是「未保存的开关草稿」，语义同 `limitDraft`（token 预算草稿）。`null` = 用户没碰开关（回落到 `normalizedQq` 的现值）；`true`/`false` = 用户改了但还没保存。`dirty = budgetDirty || biliToQqToggle !== null`——开关一动即标脏（修复方案 §四列 bug「脏判定误报」的一个铺垫）。
- **爆炸半径**：进程 = DSH 宿主 1（设置窗口 1 客户端）；读者 = MemoryTab + index.js 壳 + AdvancedTab + contract 断言 + audit 字符串耦合测试。碰用户数据 = **是**（save 的 `unified` 字段从「摘掉哨兵键后」变成「直接传」——行为等价：改前 `normalizedUnified` 就是 `delete` 掉哨兵键后的 `unified`，改后 `unified` 里本来就没有哨兵键了，POST 出去的字节一致）。评级：报错可见（build/render/contract 会红），**低风险**。
- **取舍**：
  - 路线 A（本方案）：显式 state `biliToQqToggle`，删 `normalizedUnified`。收益：删 1 条配置对象里的魔法字段 + 1 个 useMemo；成本：改 5 文件；风险：低。
  - 路线 B：保留哨兵键。成本：配置对象长期混入 UI 草稿，P4 字段级 draft 还要和它打架；否决。
- **生效与重启**：改 client-src 源码 + `npm run build:client` 重建 lib/client.js；DSH 设置窗口刷新即生效，无需重启桥接/插件进程。

## 修法

### 改动的文件

| 文件 | 改动 |
| --- | --- |
| `client-src/index.js` | 加 `const [biliToQqToggle, setBiliToQqToggle] = useState(null)`（:84）；`dirty` 加 `\|\| biliToQqToggle !== null`（:227）；`normalizedQq` 改读 `biliToQqToggle` state、dep `[qq, biliToQqToggle]`、`next.biliBridge.memory = { ...next.biliBridge.memory, enabled: biliToQqToggle }`（:229-239）；**删 `normalizedUnified` useMemo**；`save` 内 3 处 `normalizedUnified` → `unified`（:250 rollover 判定 / :275 api body / :292 nextSaved）；`loadConfig`（:185 后）/ `save` 成功（:293 后）/ `reset`（:308 后）各加 `setBiliToQqToggle(null)`；`ctx`（:398）删 `normalizedUnified`、加 `biliToQqToggle, setBiliToQqToggle` |
| `client-src/tabs/MemoryTab.js` | destructure（:14）加 `setBiliToQqToggle`；删 `biliToQqDraft`（:151-152 改注释「开关直接绑 normalizedQq 有效值，biliToQqToggle 草稿已由主组件折进 qq」）；`:270` `checked: biliToQq` + `setBiliToQqToggle(e.target.checked)`；`:274` `状态：${biliToQq ? ...}` |
| `client-src/tabs/AdvancedTab.js` | `:12` `normalizedUnified: unified` → `unified`（无别名） |
| `lib/client.js` | 重建（esbuild，663.3kb） |
| `scripts/test-client-contract.mjs` | `:366-368` 三处断言改：`const biliToQq =` / `checked: biliToQq,` / `setBiliToQqToggle(e.target.checked)` |

### 关键代码片段（改后）

```js
// index.js 壳内
const [biliToQqToggle, setBiliToQqToggle] = useState(null); // null = 用户没动过开关

const dirty = budgetDirty || biliToQqToggle !== null;

const normalizedQq = useMemo(() => {
  const next = { ...qq };
  const memory = { ...(next.biliBridge?.memory ?? {}) };
  if (biliToQqToggle !== null) memory.enabled = biliToQqToggle;
  next.biliBridge = { ...(next.biliBridge ?? {}), memory };
  return next;
}, [qq, biliToQqToggle]);   // 不再依赖 unified 的哨兵键
```

```js
// MemoryTab.js
<label ...>
  <input type="checkbox" checked={biliToQq}
         onChange={(e) => setBiliToQqToggle(e.target.checked)} />
  状态：{biliToQq ? "已互通" : "未互通"}
</label>
```

## 验证

- 自动化门禁全绿（exit 0）：
  - `npm run build:client` → 无警告，client.js 663.3kb。
  - `npm run test:client-render` → 「client render smoke OK（14 个组件，12 个页面模块）」。
  - `test-client-contract` → 「client contract tests OK」。
  - `test-ui-contrast` → 「✅ 界面可见性检查通过」。
- 验证 grep：`__biliToQqToggle` 仅剩 3 处注释（index.js:83、:229、MemoryTab.js:152），代码零引用；`biliToQqDraft` 零命中。
- `npm run test:audit` → **161/186 scripts passed，25 个 FAILED**。25 个失败名与 P2a 基线**逐名一致**（24 个字符串耦合测试 + 1 个 `test-release-manifest`，P1 遗留），**P2b 新增失败 0**。
- 失败路径：见「遗留」——24 个字符串耦合既有失败 + 1 个 release-manifest 遗留，均不在本 P2b 修。
- 没验证到的部分：未跑真 Edge CDP 的 `ui:tabs` / `ui:audit`（需图形桌面 + 真浏览器，属发布/集成阶段）；未逐 tab 人工点击回归（开关行为由 render 冒烟 + contract 断言覆盖，等价性靠「改前 normalizedUnified = delete 哨兵键后的 unified，改后直接传 unified」这条推导保证）。

## 遗留 / 后续

- **release-manifest 重新生成**（P1 遗留，发布准备）：`release/install-manifest.json` 仍停留在 main 78405f6，`node scripts/release-manifest.mjs`（需干净工作树）重新生成即可让 `test-release-manifest` 转绿。P1 遗留尾巴，非 P2 引入，交发布会话。
- P3–P5（见方案文档）：P3 TABS 数据表 + 扩展 slot；P4 修三条用户可见事故（脏判定误报 / JSON 静默失败 / 安装超时静默）——P2b 的 `dirty` 已为 P4 字段级 draft 铺路；P5 样式收敛 + 门禁升级。
- P2 整体完成：设置页状态收敛（SettingsCtx + 删全局 + 删哨兵键）到此闭环，P4 的字段级 draft 可直接挂在 Context 上。

---

## 发布交接块（给发布会话）

- **分支**：`feat/ui-client-refactor` @ main 78405f6，工作树 `C:\Users\Muxi\coreecho-ui-client-refactor`。P1 提交 1885ca5 + P2a 提交 a55c3f1 + 本 P2b 提交（见 git log）。合并方式由用户拍板；按 AGENTS §1.9 独立工作树、禁 `git add -A`，本次改动按路径精确 add。
- **产物已重建**：`lib/client.js` 已跟 client-src 一致（663.3kb）。发布前再跑一次 `npm run build:client` 确认无 diff。
- **test:audit 基线**：161/186（25 失败）= 24 字符串耦合（main 既有，勿在本轮修）+ 1 `test-release-manifest`（清单过时，**需 `node scripts/release-manifest.mjs` 重新生成后转绿**）。P2a、P2b 新增失败均 0。
- **不碰版本号**：CoreEcho 仍 1.0.0，版本发布/RELEASE-QUEUE 由发布会话负责。
- **备份位置**：`_backups/client-src-pre-P1-20261127-081951/`（P1 整目录，回滚 P1 用；P2a/P2b 的改动按 git 回滚，无需额外备份）。
