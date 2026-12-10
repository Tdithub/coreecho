# 场景守卫铺到第二块场地（scene-gate 通用化 + dispatch 挂载）· 2026-12-10

> 来龙去脉：我上一轮用影子样本「824 条里 816 条来自 QQ、非 QQ 只有 3 条且是人工探针」得出
> 「不需要真拦」，被另一会话驳回。核对后结论是：**判据没问题，执行点缺了一块**——
> B站/搜索的主场地（只读调度子 agent）根本没挂守卫，所以那两类永远只有 QQ 的样本。
> 用户裁定：`shadow` 先不切真拦（没写矩阵就切 = 自锁），**先把守卫抽成通用、铺到其他通道攒样本**，看到「可以做」后开工。

## 现象

- 守卫只有一个文件 `plugins/coreecho/qq-scene-gate.mjs`，只被两个 QQ preset 挂载
  （`dsh/agent-presets/qq-chat`、`qq-chat-v2` 的 `agent.cordis.yml` 各一行）。
- `coreecho-dispatch`（只读调度子 agent：`bili_watch` / `bili_video` / `web_search` 的主场地）
  只挂 `dispatch-tool-restrict.mjs`（**静态**白名单），**没有场景守卫**。
- 采样文件 `~/.dsh/surfcore/scene-gate-shadow.jsonl` 824 行里，非 QQ 的 3 行是 2026-12-05 的
  人工探针（老格式，无 `allowed` / `decision` 字段），不能当覆盖证据。
- 而基础策略（`core/src` 侧 `sceneToolPolicy`）本来就判：`qq-group` 的 bili/cua/search **deny**、
  `qq-private` 的 **bili deny**。也就是说「深夜群里刷 B站」**早就判 deny 了，只是 shadow 从不拦**。

## 根因（三层，都不是「哪行写错了」）

1. **实现与挂载点被名字绑死**：判据一直是 core 的纯函数（`src/scene-tool-gate.js` 的 `decideSceneTool`），
   但插件名、文档、测试全写着「QQ」，于是「给别的通道也挂一份」看起来像「改坏 QQ」。
2. **判据要求会话 key**：`decideSceneTool` 的早返回里有一句「没有 sessionKey 就放行」，而 dispatch 子 agent
   在桥接 `/api/sessions` 里查不到自己 → 永远放行、永远 0 样本。**「抽样没异常」因此被误读成「不需要拦」**。
3. **shadow 语义**：`shadow:true` 只采样不拦。所以「把 shadow 切成 false 就好了」是错的——
   矩阵为空时切过去等于把工具全禁掉（自锁）。

## 修法

| 层 | 改动 |
| --- | --- |
| 判据 | `src/scene-tool-gate.js`：`decideSceneTool({ …, venue, channel })` 支持**声明式场地**；`channel` 缺省仍按 key 推；早返回改为 `(!sessionKey && !declaredVenue)`；`policyScene = { ...flow.scene, venue: declaredVenue }` |
| 守卫 | 新 `plugins/coreecho/scene-gate-guard.mjs` 工厂 `makeSceneGatePlugin({ name, venue, channel, sampleFile, stateDir })`；`qq-scene-gate.mjs` 退化成薄壳（保住 `name`/`inject`/`apply`/`pickSceneGateConfig` 契约） |
| 挂载点 | 新 `plugins/coreecho/dispatch-scene-gate.mjs`（`venue: 'dispatch'` / `channel: 'dispatch'`）+ 壳 `dsh/agent-presets/coreecho-dispatch/scene-gate.mjs` + 该 preset 的 `agent.cordis.yml` 在 `dispatch-tool-restrict` 之后挂一行 |
| 导出 | `plugins/coreecho/package.json` 的 `exports` / `files` 加两个新文件（否则装完 preset 指向空气） |
| 生成器 | `scripts/build-agent-preset-patches.mjs` 的 `RELATIVE_ROW_REWRITES` 与 `scripts/test-agent-preset-patches.mjs` 的期望都加 `'./scene-gate.mjs' → 'coreecho/dispatch-scene-gate.mjs'`；重生成 `plugins/coreecho/presets/coreecho-dispatch.patch.yml` |

**为什么按「声明场地」而不是「给 dispatch 造一个假会话 key」**：
后者要把只读子 agent 塞进桥接的会话表，等于给它一个「群聊身份」，后续所有按 venue 判的规则都会误判；
声明场地的成本是一个两行参数，判据仍是同一份 core 实现，样本里也能一眼看出是哪块场地。

## 验证

```bash
node scripts/test-dispatch-scene-gate.mjs   # 4/4
node scripts/test-scene-tool-gate.mjs       # OK（含 &sect;4b 声明式场地 4 组断言）
node scripts/test-agent-preset-patches.mjs  # 契约通过
node scripts/test-core-rev-sync.mjs         # 一致（rev 已 bump 到 20261211-v12）
npm run test:audit                          # 见提交说明里的通过数
```

`test-dispatch-scene-gate.mjs` 四条钉的是：①没有会话 key 也采样（`venue/key/channel/category` 四个字段对得上）；
②矩阵规则能命中声明式场地；③真拦返回 `{ reason, info.code: 'SCENE_TOOL_DENIED' }` 且原因里带规则原文；
④`enabled:false` 时一行样本都不写。

## 真机验证：不用重启就生效了（2026-12-10 10:17）

之前的判断是「preset 是 bundle patch 里的 loader 行，DSH 启动时装载，所以必须重启」。
**实测是错的**：插件副本（`~/.dsh/plugins/coreecho/`）在 09:43 同步后，DSH 的 HMR 把 bundle patch 热载了，
本会话（启动早于 09:43）里她的调度子 agent 直接就挂上了守卫。

证据：让脑调一次 `coreecho_dispatch` 查资料，`~/.dsh/surfcore/scene-gate-shadow.jsonl` 立刻出现 12 条

```json
{"venue":"dispatch","channel":"dispatch","band":"day","speakerRole":"guest","key":"",
 "tool":"mcp__web-search-safe__web_fetch","category":"search",
 "allowed":true,"decision":"policy-allow","shadow":true}
```

三个结论：
1. **声明式场地这条路走通了**：`key` 是空串，靠声明的 `venue` 才判得出来（旧逻辑对这种调用会早返回、采不到样本）。
2. 这 12 条全是 `search` 类，**`bili` 一格还没被真跑过**——她那次查的是网页。
3. `speakerRole` 落到 `guest`（dispatch 里没有主人身份），所以 QQ 那四条按 `speakerRole` 的规则不会命中它。

## 裁定（2026-12-10 用户）：dispatch 不写 `matrix`，继续攒样本

用户明确选了「不动」：

- **不给 dispatch 加任何 matrix 规则** —— 它是只读研究子 agent，被深夜禁令拦下等于工具坏了；
  QQ 那套「深夜不刷 B站 / 不动桌面」不往它头上搬。
- **`shadow` 继续 `true`** —— 什么都不拦，只落样本。
- 想要 B站 那一格的真实分布，得等她自己派一次「看 B站 视频」的调度；等到了再看要不要补规则。

## 踩到的坑（写进代码注释了）

1. **模块级路径常量会把 `DSH_HOME` 冻在 import 那一刻**：测试里换临时 home 后，守卫读不到配置 →
   `enabled` 变成 false → **静默全放行**（表现为「样本文件一直是旧的」）。改成 `DSH_HOME_OF()` / `stateDirOf()` 延迟计算。
2. **`core.autocrlf=true` + 没有 eol 规则**：新工作树 checkout 出来的 `.yml` 是 CRLF，而老断言只写 `\n`
   → 在干净的第二个工作树里假红（main 里恰好是 LF 才一直绿）。断言改成 `\r?\n`。
3. 守卫**必须同步返回**（`string | ToolGuardDenial | undefined`）；返回 Promise 会被 DSH 当成「永远拒绝」。
4. 放行也落样本——只看被拦的，看不到放行侧分布，矩阵就没法调。

## 残余与回滚

- **`shadow` 仍是 `true`**，所以这次上线**什么都不拦**，只是开始出现 `venue:"dispatch"` 的样本。
  等这几类攒够分布再写 `matrix`、再切 `shadow:false`（用户已定顺序）。
- ~~生效需要重启~~ **实测：不用重启**（2026-12-10 10:17 真机验证，见下节）。
- 回滚：删 `coreecho-dispatch/agent.cordis.yml` 里那 3 行 + 两个新文件与 `package.json` 两行；
  或配置 `tools.sceneGate.enabled: false`（零开销，连守卫都不装）。
- 未做的相邻事：`memory.qqToBili` 仍是 `false`、`updates` 关闭——与本次无关，别顺手改。
