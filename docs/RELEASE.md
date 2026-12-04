# 发布流程（RELEASE）

> 用途：把「改代码」和「发版本」拆成两件事，避免发布会话依赖记忆、或把半成品发出去。
> 本文件是唯一权威；任何会话发布前都必须重读这里 + 现读仓库状态。

## 一、会话分工（硬约束）

> **2026-11-01 起：dev/main 双分支（用户拍板 A 方案）**
>
> - `dev`：集货区。所有日常修复/功能/文档都提交到这里；**不 bump、不打 tag、不发 Release、不推公开仓库**。
> - `main`：稳定线，只放已发布状态。只接受「发布会话从 dev 合并」和「hotfix」两类提交。
> - 发布会话：`git checkout main` → `git merge --no-ff dev` → 跑三条门禁 → bump/commit/tag/Release
>   → **把 main 合回 dev**（`git checkout dev && git merge --no-ff main`）。
> - 公开仓库/镜像**只同步 main**；zip 用户不会拿到半成品。需要志愿者测试时发 **GitHub Pre-release**
>   （`/releases/latest` 天然忽略 prerelease，不打扰稳定用户）。

| 会话 | 负责 | 禁止 |
| --- | --- | --- |
| **发布会话**（本会话） | 合并 dev→main、定版本号、写 CHANGELOG、同步公开仓库、打 tag、发 Release、验证线上、发完把 main 合回 dev | 不在没测绿、没提交时发布 |
| **编辑会话** | 改代码、加测试、写 `docs/cases/*.md`、提交到 **`dev`** | **不改 `package.json` 的 `version`**、不打 tag、不推公开仓库、不跑发布脚本、不直接提交到 `main` |

编辑会话完成一个修复后，向发布会话交接（**每次改动都要有，不能只在对话里说**）：

```
改了哪些文件 / 测过什么、结果如何 / 建议 patch 还是 minor / case 文档路径 /
改动层级（实现层还是接口层；接口是否向后兼容）/ 完整逻辑与爆炸半径（case 里「完整逻辑」段）/
失败路径（用户看到什么、下一步点什么、有没有失败分支测试）/ 还有什么没验证
```


### dev 构建（测试通道，2026-11-01）

- 在 `dev` 分支上运行：`GH_TOKEN=... node scripts/publish-dev.mjs --yes`；
- 版本规则：stable `0.8.6` 不变；dev 构建是 `0.8.6-dev.1 / dev.2 …`（同号下**低于**正式版）；
- 只创建 **Pre-release** + `dev` 分支 + tag；`/releases/latest` 忽略 Pre-release，稳定用户零打扰；
- 测试机在「检查更新」下面单选 **dev**；切回 **main** 会清掉旧检查结果，不会再被 dev 弹窗打扰；
- dev 构建同样要过清单门禁（脚本内部 `--verify-ref HEAD`）。

## 一·五、防复发门禁（2026-10-30，每次发版必跑）

发布链路出过三次同类事故：清单与发布物不同源 → 用户下载的包永远校验失败 →
自动更新 100% 不可用、弹窗反复出现。以下三条是**硬门禁**：

| # | 门禁 | 命令 | 通过标准 |
| --- | --- | --- | --- |
| 1 | 清单由 git blob 生成 | `node scripts/release-manifest.mjs` | 工作区干净；输出 `source=git HEAD` |
| 2 | 清单与提交逐字节一致 | `node scripts/release-manifest.mjs --verify-ref HEAD` | `问题 0 个` |
| 3 | 发布物与清单一致 | 下载 tag 归档 → `node scripts/release-manifest.mjs --verify <dir>` | `不符 0 / 缺失 0` |
| 3b | 归档下载不可达时的备用核对 | `GH_TOKEN=... node scripts/verify-remote-manifest.mjs <repo> vX.Y.Z` | `一致 504 / 不符 0 / 缺失 0` |

**发布脚本纪律**：`scripts/publish-via-api.mjs` 必须用 `git show HEAD:<path>` 取内容上传；
禁止读工作区文件（Windows CRLF → 远端仓库 CRLF → 校验必失败）。

**镜像同步纪律**：`sync_mirror.py` 从 git 对象写字节，不复制工作区文件；dotfiles（`.gitignore`）
必须在白名单里。

**失败排查口径**：用户报"点了更新版本不变"时，先看 `lastApplyFailure.code`：
`verify.staging-mismatch` = 发布侧问题（别让用户重试，手动下载 + 修链路）；
`evidence-insufficient` = 缺安装证据；`download.*` = 网络/镜像。

## 一·六、验证矩阵（2026-12-04，每次发版必填）

`test:audit` 的「0 FAILED」不等于全覆盖：**环境闸跳过的用例等于从来没真跑过**。发版记录里必须附一张
「验证矩阵」，把每条环境闸用例标清楚是在哪个环境验的，不得用「0 FAILED」含糊带过。

| 用例 | 类别 | 环境 | 结果 |
| --- | --- | --- | --- |
| test-bili-memory | 环境闸（需 live B站素材） | Windows 真机 / 未验 | ✅ / ⏭ |
| test-bili-dynamics | 环境闸（需基线 state） | … | … |
| test-mcp-safe | 环境闸（需真实 QQ 桥接） | … | … |
| test-mcp-exec | 环境闸（需 config.json + 服务） | … | … |
| test-mcp-servers-stdio | 环境闸（需 SnowLuma/cua 服务） | … | … |
| …（其余环境闸用例） | | | |

三档环境：**Windows 真机**（SnowLuma + QQ + B站 全通）、**本机离线**（无网，纯逻辑回归）、**未验**。
凡标「未验」的，CHANGELOG 的「测试与门禁」里必须写清「此用例未在任何环境验证」，不能只写「跳过」。

## 二、发布前检查（发布会话逐条做，不许凭记忆）

```bash
cd D:\deepseekwork\coreecho
git status --porcelain          # 必须干净，或有明确列出的待发文件
git log --oneline -5            # 确认最近提交都是要发的
node -e "console.log(require('./package.json').version)"   # 当前版本
npm run test:audit              # 必须全绿（当前 95/95；新增/删除测试后同步这个数）
cd plugins/coreecho && npm test # 必须 0 失败
```

然后向用户确认：**版本号 + 发布范围（哪些仓库）**。

## 二·五、命名规则（2026-10-31 用户反馈）

**GitHub Release 的 title 只写版本号，不带括号描述**：

```
✅ CoreEcho v0.8.0
❌ CoreEcho v0.8.0（群分层 + 人格语气 + 智能拆分 + …）
```

- 具体改了什么写在 Release 的 **body** 与 CHANGELOG，不要塞进标题；
- tag 名固定 `vX.Y.Z`；
- 本地提交信息可以是 `release: vX.Y.Z`，不要堆功能清单。

## 三、发布步骤

0. **先提交、再生成清单**（2026-10-30 事故）：
   ```bash
   git status --porcelain        # 必须干净
   node scripts/release-manifest.mjs   # 只列 git 跟踪文件；工作区脏时脚本会报错退出
   ```
   清单必须与 GitHub 归档内容一致，否则客户端校验会失败、自动更新全部不可用。

1. **bump**（用户给定版本号时，检查是否与 `version.mjs` 建议一致）：
   ```bash
   node scripts/version.mjs bump patch   # 或 minor
   ```
2. **写 CHANGELOG**：`## [x.y.z] - YYYY-MM-DD`，`### 修复 / 新增 / 变更`，
   末尾加 `> 调查记录：[标题](docs/cases/xxx.md)`。
3. **提交本地**：`git add -A && git commit -m "release: vX.Y.Z（一句话）"`。
4. **同步公开仓库** `D:\deepseekwork\opensource\coreecho`：
   逐个 `cp` 本次改动的文件（不要整目录覆盖），提交、`git tag -a vX.Y.Z`。
5. **推送**（`github.com:443` 常不通，用 GitHub Data API）：
   ```bash
   GH_TOKEN=... node /tmp/pub.mjs Tdithub/coreecho D:/deepseekwork/opensource/coreecho \
     --since <上次公开仓库 commit> --message "release: vX.Y.Z（...）"
   ```
   注意：`/tmp/pub.mjs` 是 `scripts/publish-via-api.mjs` 的副本；中文路径必须 `core.quotePath=false`（脚本已处理）。
6. **打 tag + 发 Release**（`api.github.com` 可用）：tag ref → release JSON（写在文件里，**不要用 bash 反引号**）。
7. **验证**：`releases/latest` 返回新版本；`main` 的 commit 与本地一致；`git status` 干净。
8. **记录**：在下面「发布记录」表里加一行。

## 四、发布记录

| 版本 | 日期 | 仓库 | main | Release |
| --- | --- | --- | --- | --- |
| v1.3.0 | 2026-12-04 | coreecho | 见 §九（tag 提交本体，`git rev-list -n1 v1.3.0`） | https://github.com/Tdithub/coreecho/releases/tag/v1.3.0 |
| v1.2.0 | 2026-12-03 | coreecho | 见 §八（tag 提交本体，`git rev-list -n1 v1.2.0`） | 推送后补 Release 链接（§八） |
| v1.1.0 | 2026-12-02 | coreecho | 见 §七（tag 提交本体，`git rev-list -n1 v1.1.0`） | 待补：远端 `Tdithub/coreecho` 返回 404（见 §七 交接），确认目标仓库后补 tag/Release |
| v0.6.22 | 2026-10-28 | coreecho / surfvoicelocal / surfvoicecloud | d7f6b33 / d739c30 / f0d94d7 | https://github.com/Tdithub/coreecho/releases/tag/v0.6.22 |
| v0.6.21 | 2026-10-28 | coreecho / surfvoicelocal / surfvoicecloud | e2bae36 / a1e24be / e914462 | https://github.com/Tdithub/coreecho/releases/tag/v0.6.21 |
| v0.6.20 | 2026-10-28 | coreecho | 12975a3 | https://github.com/Tdithub/coreecho/releases/tag/v0.6.20 |
| v0.6.19 | 2026-10-28 | coreecho | 28346fd | https://github.com/Tdithub/coreecho/releases/tag/v0.6.19 |

> 更早版本见 GitHub Releases 页；本表只记最近几次，避免无限增长。

## 七、交接：v1.1.0 已就绪，远端仓库待确认（2026-12-02）

> 本节所述的「仓库不可见」已于当日晚间解除（线上版本被清空、仓库重建后恢复）；
> `feat/emotion-v50` 已并入 `dev`，本节的第 5 步不再需要单独推那条备份分支。后续见 §八。

**本地已完成**：版本 1.1.0（根 + 插件 package.json + README 版本行）、CHANGELOG `[1.1.0]`、
三条清单门禁（生成 / `--verify-ref HEAD` / `--verify-ref v1.1.0` 全为「问题 0 个」）、
annotated tag `v1.1.0` → 打在本节所在提交（tag 提交本体，不另记哈希以免自我指涉失效；
当前值用 `git rev-list -n1 v1.1.0` 查）。main 与 dev 同一状态，工作树干净。

**卡住的一步**：`https://github.com/Tdithub/coreecho.git` 对当前凭据返回
`remote: Repository not found`。核对过：

| 检查 | 结果 |
| --- | --- |
| `api.github.com` 连通性 | 通（`rate_limit` 正常返回，剩余配额充足） |
| 令牌身份 | `Tdithub`，scopes `gist, repo, workflow` |
| 该账号可见仓库（REST + GraphQL 双向核对） | 只有 `Tdithub/dsh-Test-Connection`（public），**没有 coreecho** |
| 同名仓库搜索（REST 全局搜索 + 网页） | 只有三个无关同名仓库，无本项目 |
| 该仓库历史 URL（releases / tags / codeload / git ls-remote） | 全部 404 / Not Found |
| `github.com` 网页抓取 | 返回 404 页面（不是限流页、不是封禁页） |

也就是说：**不是网络问题，也不是令牌权限问题**，是该仓库对这把令牌（乃至匿名访问）
都不可见——可能已被改名、转私有到别的账号、或删除。本地 remote 的 URL 还停在旧路径。

**恢复时要做的（按序）**：

1. 确认目标仓库的当前 `owner/name`（GitHub 网页上查，或问用户）。
2. `git remote set-url origin <新地址>`；`git fetch origin` 确认能看到 `origin/main`。
3. `git push origin main`（若 443 被墙，用 `scripts/publish-via-api.mjs` 走 Data API，
   注意它需要能访问 token 的仓库）。
4. `git push origin v1.1.0` 或用 api.github.com 建 tag ref + Release（title 写 `CoreEcho v1.1.0`）。
5. `git push origin feat/emotion-v50`（1.2.0 的备份分支，不打 tag）。
6. 验证 `releases/latest` 与 main 上的 commit 与本地一致，再回来把本节与 §四 那一行改实。

**回滚**：本地什么都没推出去，只需要确认远端无人依赖此版本；本地 tag 与提交保留即可。

## 八、交接：v1.2.0（核心提取 + 情绪补全，2026-12-03）

**这一车带什么**：`CHANGELOG.md` 的 `[1.2.0]` 一节——核心提取落地（外围统合进 `coreecho-plus`，
语音留在核心）、无意识层的出口、统一模型注入点 `llm-line`、角色卡审阅与可还原压缩接线、
知识图落卡 + 睡眠期学习、人格卡立场小节兜底、两个只读探针、QQ 安全发送门面。

**本地已完成的发版动作**：

| 动作 | 结果 |
| --- | --- |
| 版本号 | 根 `package.json` + `plugins/coreecho/package.json` + `README.md` 版本行 = `1.2.0` |
| CHANGELOG | 新增 `## [1.2.0] - 2026-12-03`（新增 / 变更 / 修复 / 测试与门禁 + 19 条调查记录链接） |
| `?rev=` 令牌 | 全仓统一 `20261203-v12-memory`（102 文件 316 处），`test-core-rev-sync` / `test-core-boundary` 通过 |
| 门禁 | `npm run test:audit` 241/254 通过、13 条环境闸跳过、零 FAILED |
| 发布清单 | `node scripts/release-manifest.mjs` 生成 `release/install-manifest.json`，`--verify-ref HEAD` 问题 0 个 |

**与 v1.1.0 的关系**：`feat/emotion-v50` 已并入 `dev`（合并提交带完整冲突处理记录），
1.1.0 那批（12-01/12-02 的接线与修复）仍在本车历史里，tag `v1.1.0` 未改。

**推送步骤**（远端仓库已确认为 `Tdithub/coreecho`，此前 404 的原因是线上版本被清空、仓库重建后恢复正常）：

1. `git push origin main dev`（本地 main / dev 同一提交）。
2. `git push origin v1.2.0`（annotated tag）。
3. 需要 Release 页时用 `api.github.com` 建 release（`tag_name: v1.2.0`、`name: CoreEcho v1.2.0`，body 取 CHANGELOG 该节）。
4. 验证 `releases/latest` 与 `main` 上的提交与本地一致，再把 §四 那行的「推送后补」改成实链。

**回滚**：本车是**新增提交**，不改历史；回退只需 `git reset --hard v1.1.0` 后重置远端分支，
或把 `?rev=` 令牌与版本号回滚到 1.1.0 那套（`20261202-...` 令牌已随本车统一）。
## 九、交接：v1.3.0（日记本 / 行动层 / 外层联动 / 影子体检，2026-12-04）

**这一车带什么**：`CHANGELOG.md` 的 `[1.3.0]` 一节——日记本（`src/diary.js` + 两支笔 + 冲动软信号）、
用户认知卡（`src/user-model.js`）、行动层与注意力门控（`src/agent-toolbox.js` / `agent-loop.js` /
`attention-gate.js`）、外层联动六个纯模块 + 编排门面 + 逐会话渲染过滤、时间链（`core/timeline.js`）、
记忆架构文档补三段；修复面：影子体检（脱敏漏分组卡号 / `collect()` 死循环 / attend-shadow 额度因子与
反事实样本）、看图跟着对话模型走、云端 embedding 前缀、25 处 `windowsHide`、任务计划闪控制台窗、
两处跨平台测试。

**本地已完成的发版动作**：

| 动作 | 结果 |
| --- | --- |
| 版本号 | 根 `package.json` + `package-lock.json` + `plugins/coreecho/package.json` + `README.md` 版本行 = `1.3.0` |
| CHANGELOG | 把 `[未发布]` 段并入 `## [1.3.0] - 2026-12-04`（新增 10 / 变更 5 / 修复 12 / 测试与门禁 4） |
| 门禁 | `npm run test:audit` 261/274 通过、13 条环境闸跳过、零 FAILED、exit 0 |
| 发布清单 | `node scripts/release-manifest.mjs` 生成 `release/install-manifest.json`，`--verify-ref HEAD` / `--verify-ref v1.3.0` 问题 0 个 |

**注意：本车有两个新开关默认关**（`config.userModel.enabled`、`config.orchestration.enabled`），
其中「逐会话渲染安全过滤」一旦打开是**真过滤**（群场景可见条数 2000 → 21），不是影子。

**推送步骤**：github.com:443 被墙时用 Data API 回放（blob → tree(base_tree=远端父树) → commit →
PATCH `/git/refs/heads/main`，逐笔核对 `treeMatch`；令牌从 `git credential fill` 取，不落文件）。
tag 用 api.github.com 建 `refs/tags/v1.3.0`，Release 的 body 取 CHANGELOG 该节。

**回滚**：本车只新增提交，不改历史；回退 `git reset --hard v1.2.0` 即可（新开关默认关，回退不会留半截状态）。

## 五、已知坑（发布相关）

1. **`github.com:443` 常被墙**：`git push` 会超时；用 `api.github.com`（Data API）推送，见上。
2. **中文文件名**：`git diff --name-status` 默认转义路径 → 发布脚本必须 `-c core.quotePath=false`。
3. **zip 通道更新是覆盖式**：`robocopy /MIR` 会删掉本地多出来的代码文件；用户本地修复必须先导出补丁。
4. **git 通道是 `merge --ff-only`**：用户本地有提交/改动会被拦，必须先 `stash` 或 `reset --hard`。
5. **token 不落文件**：`GH_TOKEN` 只在命令行环境变量里用，不写进任何提交或文档。
6. **不要用 bash 反引号写 Release body**：反引号会被 shell 执行；把 JSON 写文件再传。
7. **发布后必须验证线上**：只看到“推送成功”不算，要查 `releases/latest` 和 raw 文件。

## 六、出错怎么回滚

| 情况 | 处理 |
| --- | --- |
| 发错版本号、还没推送 | 本地 `git reset --hard HEAD~1`，重新 bump |
| 已推送错误 tag | 删远端 tag + 重新打；Release 删除后重建 |
| 公开仓库与本地不一致 | 以本地为准重新同步；不要反向覆盖本地 |
| 用户升级出问题 | 先让用户回退到上一版 zip；定位后 hotfix 出下一版，不改旧 tag |
