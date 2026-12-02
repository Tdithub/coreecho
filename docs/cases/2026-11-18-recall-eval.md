# 召回评测集：本地、离线、确定性地量「记得住吗」（P1）

## 现象

- 用户看到什么（原话尽量保留）：不是 bug 报告，是从「AstrBot 记忆插件 vs CoreEcho」对比里定下的 P1——
  > P1 补召回评测集
- 真实痛点：记忆系统的三类召回（向量召回 `rankVectorMemories` / 全量档案关键词 `recallFullMemory` / 记忆卡分节取舍 `renderMemoryCard`）
  一直没有**可回归的期望值**。改权重、改阈值、改分节顺序之后，只能靠翻 `memory-card.json` 用肉眼判断「好像还记得」，说不清是变好还是变坏。
  AstrBot 那套插件有 `eval_cases.jsonl` + `run_recall_evaluation`；我们对着代码改动却没有一把尺子。
- 复现步骤：`npm run eval:recall`（工作树内）。
- 影响面：只读、只碰系统临时目录，不写角色目录、不连网、不花 token。没有它 = 每次动记忆权重都靠感觉；有它 = 权重/阈值/分节的改动会当场把 hit@k / MRR 的位移摆出来。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH Desktop（`DeepSeek Harness.exe`） |
| CoreEcho 版本 | 0.8.9（工作树 `C:\Users\Muxi\coreecho-person-card`，分支 `feat/person-card`） |
| 安装方式 | git（junction：`~/.dsh/plugins/coreecho` → 仓库 `plugins/coreecho`） |
| 其它相关版本 | Node v24.12.0（`node:test` + `node:assert/strict`） |

## 根因

- 代码位置（文件:行）：
  - `src/vector-memory.js` `rankVectorMemories`：`score = 0.55*cos + 0.30*lex + 0.05*importance/100 + 0.10*recency`，`minScore` 默认 0.4、`topK` 默认 4（`DEFAULT_VECTOR_MEMORY_CONFIG` 第 48-49 行）。
  - `src/memory-card.js:1582` `recallFullMemory`：中文二字词命中，每命中一个 token 加 `min(4, token.length)`（二字词 = +2），全不中才整串 `includes` 给 1；空 query 走 `tailFullRecords`（从文件尾部倒着读）。
  - `src/memory-card.js:2604` `sectionize` + `2684` `renderMemoryCard`：分节占位顺序 + 每节上限（qq：firstMet 1 / anchors 5 / initial 4 / owner 7 / recent 12 / bili 4 / qq 7 / pet 4 / fuzzy 3 / revival 5）。
- 问题链条（为什么会导致上面的现象）：三条召回路径都是**确定性纯函数**（没有模型参与打分），却谁都没有一组「这条必须召回 / 这条必须不召回」的断言——
  于是每次改记忆相关代码，「有没有退化」只能靠读代码推理，测试只覆盖到「函数不抛错」，覆盖不到「该进前 k 的进了吗」。
- 为什么之前没发现（测试盲区）：既有测试（`test-memory-card.mjs` / `test-vector-memory*.mjs`）测的是**单点行为**（某条记录该不该被过滤、某节上限是多少），
  没有一个从「一句 query」走到「前 k 名是谁」的**排序级**断言。排序级恰恰是权重一改就最容易悄悄坏掉的地方。

## 完整逻辑（给用户看的那一遍）

- **链路**：`scripts/eval-recall.mjs`（CLI）→ `src/recall-eval.js`（纯模块）→ 三个真实入口：
  `rankVectorMemories`（向量）/ `recallFullMemory`（全量档案，先往系统临时目录写一份 `memory-card-full.jsonl`，跑完删目录）/ `renderMemoryCard`（记忆卡，case 自带 `card.records`，先过 `normalizeCard` 再渲染）。
  下游没有别人读它；case 素材全部写在 `scripts/fixtures/recall-cases.jsonl` 里，评测**不碰** `~/.dsh/coreecho` 的真实角色数据（只有 `--live` 会只读真数据，且不作断言）。
- **机制**：评测的「三道路」就是三种召回语义，谁也不替谁：
  - `vector`：按 `docs` 造一份与 `readVectorIndex` 同形状的索引，**用桩向量**（`stubEmbed`：FNV-1a 哈希进 64 维桶 + L2 归一化）——量的是**排序口径**（字面重合 vs 新近/重要、敏感过滤、同文本去重、平台 scope、阈值截断），**不是**量 embedding 模型质量。
  - `full`：关键词打分与时间兜底。
  - `card`：分节取舍与隐私可见性（`platform='qq'` 注入版 vs `platform='all'` 完整卡）。
  - `expect`/`forbid` 在 `vector`/`full` 按 **doc id** 比对（谁排前谁排后与位次绑定）；`card` 按正文子串比对，位次 = **第几条记忆行**（`- ` 开头的行；表头与分节标题不算，否则 hit@1 永远被表头吃掉）。
  - 每条 case 自带 `now`（`2026-11-18T12:00:00+08:00`）并且**会覆盖调用方的 now** → 结果不随「今天是哪天」漂移。
  - 指标只统计「有 expect」的 case：`hit@1 / hit@3 / hit@k / MRR`；`expect` 为空的 case 算**护栏**（一条都不该召回），单独报 `guards/guardPassed`，不混进命中率里充数。
- **爆炸半径**：0 个进程 × 0 个读者（评测模块只被 CLI 和测试 import，不接进桥接）= 3 分往下（最低档）；不碰用户数据、不碰密钥、不花钱。
  唯一副作用是往系统临时目录写一个目录，`finally` 里删掉，测试里专门断言「跑完不留垃圾」。
- **取舍**：备选路线 A = 用真 embedding 服务跑评测（能量到模型质量，但要起服务、花时间、结果随模型版本漂）；B = 桩向量（本次选的）。
  选 B 的理由：**确定性、零成本、可进 audit**——它量的是「排序与过滤口径」，这恰恰是我们每次改权重时真正会弄坏的东西；模型质量另有 `test-embedding-*` 那组覆盖。回滚 = 删掉 4 个新文件 + 从 `test-audit.mjs` 清单里去掉一行，不动任何现有代码路径。
- **生效与重启**：不需要重启任何进程。它是开发期工具（`npm run eval:recall` / `npm run test:recall`），不进 `src/bridge.js`，不影响线上角色的记忆注入。

## 修法

- 改了什么（关键片段）：
  - 新增 `src/recall-eval.js`（纯模块）：`recallTokens`（与 vector 的 `tokenize` 同口径）、`stubEmbed`、`buildIndexFromDocs`、`validateRecallCase`/`parseRecallCases`（JSONL，跳空行与 `//`，**逐行报错、不整份作废**，报错必须带行号与字段名）、`runVectorCase`/`runFullCase`/`runCardCase`/`runRecallCase`、`summarizeRecall`、`formatRecallReport`、`runRecallEval`。
  - 新增 `scripts/fixtures/recall-cases.jsonl`：13 条（vector 5 / full 4 / card 4），每条都钉着 `now` 与期望。
  - 新增 `scripts/eval-recall.mjs`：`--cases= --surface= --json --live --conversationKey= --platform=`；有失败退出码 1。`--live` 只读真角色数据打印卡片实际浮上来的内容。
  - 新增 `scripts/test-recall-eval.mjs`：13 条单测（桩向量确定性、切词口径、索引形状 `Float32Array`、坏 case 报错文案、三表面各正/反例、指标算术、报告可读性、fixture 全过 + 指标快照、同一条 case 跑两遍结果一致）。
  - 注册：`scripts/test-audit.mjs` 清单加 `test-recall-eval.mjs`；`package.json` 加 `test:recall` / `eval:recall`。
- 为什么选这个方案（有没有更简单的？为什么没选）：更简单的做法是「写几条断言直接调 `renderMemoryCard`」——那不叫评测集，改动一次就要重写断言，也报不出 hit@k/MRR。
  用 case 文件把「素材 + 期望 + 阈值」与代码分开，才能做到「加一条 case 不动代码」。
- 回滚方式：`git revert` 本次提交（或删 4 个新文件 + 撤 `test-audit.mjs`/`package.json` 两行），运行期零影响。

## 验证

- 自动化：`npm run eval:recall`（13/13，exit 0）、`npm run test:recall`（13/13）、`npm run test:audit`（工作树 **147/157**；基线 live 树 147/156，多出来的 1 个就是本次新增的 `test-recall-eval.mjs`）。
- 失败路径（用户看到什么 / 下一步 / 失败分支断言）：case 写错时评测**不静默**——`validateRecallCase` 报 `第 N 行 ...` 并指出字段；排序不达标时报「期望的 X 没进前 k：实际 …」；护栏 case 被击穿时报出召回了哪一条。
  单元测试锁住这些文案（含坏 JSON、未知 surface、forbid 不在 docs 里的 id）。
- 手工/集成验证（贴关键输出）：

```
| 表面 | case | 通过 | 有期望 | hit@1 | hit@3 | hit@k | MRR | 护栏 |
| vector | 5 | 5 | 3 | 100.0% | 100.0% | 100.0% | 1.000 | 2/2 |
| full | 4 | 4 | 4 | 100.0% | 100.0% | 100.0% | 1.000 | 0/0 |
| card | 4 | 4 | 4 | 75.0% | 100.0% | 100.0% | 0.875 | 0/0 |
合计：13/13 条 case 通过
```

  `--live` 只读实测（`node scripts/eval-recall.mjs --live --conversationKey=private:2021116102`）：
  读到 `C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-card.json`（801 条记录），卡片正常渲染出「初次相遇 / 永远不会忘的 / 忽然想起来的 / 最近记得的」四节。
- 没验证到的部分（老实写）：
  - `card` 的 hit@1 是 **75%**，差的 0.25 不是 bug：`card-group-news-only-owner-private` 这条的期望记录落在「## 群里的近况（仅主人私聊可见）」块，而**这块按设计追加在正文之后**，所以它是第 2 条记忆行。这是如实记录的分节顺序，不是掩盖。
  - 桩向量**不代表**真 embedding 的检索质量；`stubEmbed` 只保证「可复现」。
  - `--live` 只打印、不断言：真数据每天都在变，把它写进断言只会得到随机红。

## 遗留 / 后续

- 需要补的测试：`--live` 的端到端目前靠人看；若要自动化，需要固定的真数据快照（等 P2 注入可观测日志落地后，可以用日志回放代替）。
- 需要改的文档：`docs/guides/RECALL_EVAL.md`（已写）；以后动记忆权重/阈值时，**先把 `eval:recall` 跑一遍再改**，改完再跑一遍对比。
