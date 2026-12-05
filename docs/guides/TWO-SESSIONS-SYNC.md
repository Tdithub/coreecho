# 两侧同步：PC 落地 ↔ 手机 开发（2026-12-05 用户拍板）

> 用户原话（2026-12-05 16:34）：「这台机器的两个会话，一个是 pc 的会话，一个是手机上的会话」
> 「这边进行落地，另一边进行开发」「运行时数据两边同步」「**框架要同步**」。

一句话：**同一个仓库、两条会话、一个远端。框架（代码/文档/清单）走 git 同步；运行时数据不靠 git，各自留在本机。**

---

## 1. 分工

| 侧 | 干什么 | 主战场 | 典型路径 |
| --- | --- | --- | --- |
| **PC 会话（落地）** | 接线、跑真机、验插件、修桥接 | 本仓 + `~/.dsh` | `src/bridge.js`、`plugins/`、`runtime/`、`dsh/`（preset） |
| **手机 会话（开发）** | 写逻辑、写测试、写文档 | 同一仓库（clone/工作树） | `core/`、`src/`（除 `bridge.js`）、`docs/guides/`、`docs/handoffs/`、`scripts/test-*.mjs` |

两边**都不改**对方的专属路径；改到边界文件（如 `src/tool-registry.js`）就当场说一句，让对方等你这笔推完。

配套：`docs/COORDINATION.md` §0.0 的三条纪律（小步快推 / 先 rebase 再 push / main 是唯一真相，禁 merge 分叉）。

## 2. 每轮固定动作

```bash
# ① 开工前：先对账（只看，不改）
npm run sync:status

# ② 拉别人推的（线性，别 merge）
git fetch origin && git switch main && git rebase origin/main

# ③ 干活、跑测试（改完必测）
npm run test:audit          # 碰协议/桥接再加：npm run test:regressions
node scripts/test-sync-status.mjs   # 只测本机制

# ④ 推送（小步：一批一件事）
git push origin main

# ⑤ 记账（谁来跟、跟到哪一笔）
npm run sync:status -- --mark pc     # 或 --mark phone
```

## 3. `sync-status` 读什么、判什么

```
npm run sync:status              # 人读：分支/HEAD/ahead/behind/脏文件分侧/建议
npm run sync:status -- --json    # 机器读（CI 或脚本）
npm run sync:status -- --offline # 不 fetch（断网时只看本地已知的 origin/main）
npm run sync:status -- --mark pc # 往 docs/SYNC-LEDGER.md 追加一行
```

退出码（刚性，便于 CI）：

| 码 | 含义 | 下一步 |
| --- | --- | --- |
| 0 | 对齐，可以干活 | — |
| 1 | 需要动作（behind>0 / 两侧都有脏文件） | 先 rebase；或先跟对方打招呼 |
| 2 | git 本身失败（不在仓库里、没 origin 等） | 看错误行 |

分类表（顺序敏感，`landing` 在前）：

| 归类 | 路径 |
| --- | --- |
| `landing`（PC） | `src/bridge.js`、`plugins/**`、`runtime/**`、`dsh/**` |
| `dev`（手机） | `src/**`（除 bridge）、`core/**`、`docs/guides/**`、`docs/handoffs/**`、`docs/cases/**`、`scripts/test-*` |
| `other` | 其余：双方都可改，撞车时以先推的为准 |

> 坑：`git status --porcelain` 不带 `-uall` 会把整个未跟踪目录折叠成 `?? src/`，分类会退化成 `other`——脚本里已经带上了。

## 4. 运行时数据（**不走 git**）

`state/` 在 `.gitignore:6` 里，`~/.dsh/coreecho/` 现在是 **2.96 GB / 20 个子目录**（characters、bili、memory、pet、home、backups…，含 6.3MB 的 `memory-card.json`、20 份 `config.json.bak-*`）。这类东西同步的成本远大于收益，所以：

- **框架同步**：代码 + 文档 + `release/install-manifest.json`（每批改动最后一笔重算，`node scripts/release-manifest.mjs`）。
- **数据**：各机各留。真要长得一样，用**显式清单**（哪几个文件、单向还是双向、要不要脱敏），不做整目录镜像。
- **密钥/令牌**：`config.json`、`state/` 里的 token 永不进 git、不进日志（输出前打 `********`）。

## 5. 撞车与回滚

1. 对账报「两侧都有脏文件」→ 停手，先说清各自在改什么；同一文件以先推者为准，后者 rebase 后重放。
2. rebase 冲突不许 `--ours`/`--theirs` 盲合：逐个文件看 diff，跑 `npm run test:audit` 再 `git rebase --continue`。
3. 推错了要回退：`git revert <sha>` 再推；**不要** `reset --hard` 已推的历史。
4. 网络不通（`Recv failure` / `Failed to connect to github.com:443 after 20s`）时：先 `git fetch` 确认远端状态，禁止用 REST 盲重放；`api.github.com` 通但 `github.com` 不通是本机常态，换链路再试。

## 6. 文件与登记

| 文件 | 作用 |
| --- | --- |
| `scripts/sync-status.mjs` | 对账脚本（零依赖，退出码即结论） |
| `scripts/test-sync-status.mjs` | 11 条断言钉住分类/推拉/撞车/记账 |
| `docs/SYNC-LEDGER.md` | 同步台账（`--mark` 追加） |
| `docs/COORDINATION.md` | 两条会话的纪律与分工 |
