# 1.2.0：把 feat/emotion-v50 并入 dev（17 处冲突怎么解的）

## 链路和问题

`feat/emotion-v50` 从 `ed6dc61` 切出，之后 `dev` 走了 38 个提交——其中最大的一坨是**核心提取**
（`src/xxx.js` → `plugins/coreecho-plus/lib|host/`，见 `docs/CORE-EXTRACTION-PLAN.md`）。
情绪补全分支自己也改了大量 `?rev=` 令牌，于是两边在 17 个文件上撞车。

这些冲突有一个共同性质：**一边搬了路径、另一边只换了令牌**。
所以在解冲突时必须把两类改动分开——纯令牌/路径的按搬家后的路径取远端，
带真实语义的逐块手工留下来，否则会静默丢掉整条接线。

## 机制及取舍

1. **14 个纯「搬家 + 令牌」冲突 → 取 dev 侧**（`desktop/main.mjs`、`plugins/coreecho-plus/host/{billing,coopanion,scheduler}.js`、
   `plugins/coreecho-plus/lib/{bili-card,bili-memory,billing-report,forward,mcp-snowluma-safe,mcp-web-search-safe,slang-learner,sticker-lib,web-search}.js`、`plugins/coreecho/lib/store.js`）。
   逐个用 `git diff ed6dc61 ff3607c -- <旧路径>` 核对过「改动行里有没有非 `?rev=` 的内容」。
2. **例外一个**：`desktop/main.mjs` 里有 QQ `--live` 的拒绝语义（`be45019` 的 QQ 安全发送门面），
   不是令牌。取 dev 侧后把三处重新贴回：用法注释两行、`printHelp` 一行、「缺少会话授权」的拒绝理由与 `qq.session-token-missing` 日志键。
3. **`plugins/coreecho/lib/index.js` 三处冲突 → 取 dev 侧**：该文件在情绪分支只有令牌替换（`git diff` 逐行确认 22 行全是 `?rev=`）。
4. **`docs/cases/README.md` 两侧都是新增行 → 并集**：情绪 6 行 + 核心提取 14 行，用临时 node 脚本按行切开拼接（`edit` 直接匹配整行文本会因长行失败）。
5. **`src/bridge.js` 七处冲突 → 逐块取 dev 侧**，但**不能整文件 `git checkout --theirs`**：
   那会把情绪分支在别处自动合并好的真实接线一起清掉（`createLlmLine` / `createReviewLine` /
   `kgFromJSON` / `personaStanceSection` / `POST /api/memory/review` 全在文件中部）。
   做法：`git checkout -m -- src/bridge.js` 恢复冲突标记，再用脚本只丢 `<<<<<<<` 那一段，保留 `=======`/`>>>>>>>` 之间的内容。
   这一步是本轮唯一的真坑——第一次整文件取 theirs，`grep createLlmLine` 立刻暴露丢线。
6. **`?rev=` 令牌统一为 `20261203-v12-memory`**（原值 `20261125-fullmd-32mb` / `20261202-extinction-revival` / `20261202-llm-line-1`，
   一次性替换 102 文件 316 处），`test-core-rev-sync` 与 `test-core-boundary` 双双通过。

## 影响、验证与回滚

| 验证 | 结果 |
| --- | --- |
| `node scripts/test-core-boundary.mjs` | 8 节全过（27 模块 / rev `20261203-v12-memory`） |
| `test-forgetting-curve` / `test-memory-card` | 34 / 65 全绿 |
| `test-llm-line` / `test-knowledge-graph` / `test-review-line` / `test-cognition-line` | 17 / 10 / 14 / 12 全绿 |
| `test-qq-console-send` | 7 全绿 |
| `npm run test:audit` | 241/254 通过、13 跳过、零 FAILED |

回滚：冲突处理全部在合并提交 `f689a54` 里，`git reset --hard 82848e4` 即回到合并前；
令牌替换只影响缓存破坏后缀，回滚令牌不会动任何逻辑。

## 发布交接

1.2.0 的完整发版动作见 `docs/RELEASE.md` §八（版本号 / CHANGELOG / 清单 / tag / 推送四步）。