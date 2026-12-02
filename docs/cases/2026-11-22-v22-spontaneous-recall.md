# Case · 2026-11-22 · v22 §32 自发回想（spontaneous_recall）

## 现象
v21 对齐（同日同分支上一个 case）合并后，用户给出 v22 设计文稿，只加一句话要求：**「加上自发回想」**。

对照 grep（改动前）：`spontaneous_recall` / `SPONT_PROB` / `SPONT_MOOD_GAIN` / `SPONT_CTX_GAIN` /
`spontaneousRecall` 在 coreecho 全仓 **0 命中**。也就是说，回想此前只有一条通道：**给线索才想起来**。

## 环境
- 沙盒 worktree `C:\Users\Muxi\coreecho-v21-alignment`（分支 `fix/v21-alignment`，base = local `8c3d6b2` + v21 提交 `d725fa7`）。
- node_modules 是 Junction 指向主仓（不进 git）；config.json 已复制（被 .gitignore 忽略）。
- 权威参照：`D:\Downloads\emotion_memory_system(3).py`（v22，2254 行）+ `情绪加权记忆与遗忘系统-设计文稿(2).md`（551 行，v22 §1–§32）。
- 运行时数据/配置（`~/.dsh/surfcore`）全程未碰。

## 根因
不是 bug，是**设计增量**。v22 §32 原文（文稿 :534-547）：

```
spontaneous_recall(memories, V_cur, ctx=None)
触发概率 ∝ (1 + 心境强度)
分布 = W · (1 + SPONT_MOOD_GAIN·mood·cong) · (1 + SPONT_CTX_GAIN·cos(vec, ctx))
```

设计意图（文稿原话）：*「回想不再只由线索触发（被动）。无外部线索时，情绪强度/语境/闯入性让记忆自己冒出来……
开心时好事先冒出来，低落时负面闯入，平静时按重要性。回想由此变双通道：被动（线索驱动）+ 主动（自发）。」*

coreecho 里 `retrieve`/`renderMemoryCard` 全都是「有 cue 才动」，没有任何无线索通路。

## 完整逻辑

### 1. 链路
- **上游**：`renderMemoryCard`（`src/memory-card.js`）的分层注入块。它本来就在每轮对话里跑一次（`memoryCardPromptBlock` 读预渲染文件），是最自然的「每轮一次机会」位置。
- **本模块**：`src/spontaneity.js` 的 `spontaneousRecall()` —— 纯函数，吃内存态记录数组，出 `{picked, audit}`，**不写盘、不读盘**。
- **下游**：`picked` 进 `## 忽然想起` 小节（拼在「浮上来的」之后、图式块之前）；`audit` 进 `report.spontaneous` → `appendInjectionLog` 的注入日志。
- **谁读这个 report**：`renderMemoryCard` 的调用方（bridge 注入链 + 测试 + 30 天模拟）。日志落 `state/injection-log.jsonl`，可回查「那次为什么想起这条」。

### 2. 机制
- **触发闸**：`prob = SPONT_PROB·(1 + mood_strength)`，`mood_strength = Vcp + Vcn`（心境强度，与符号无关）。`roll < prob` 才往下走。
  → 平静（strength=0）时 `prob=0.2`；极度激动/极度低落（strength≈1）时 `prob=0.4`。**情绪越强越容易走神**，符合直觉。
- **抽哪一条**（轮盘赌）：`w = W · max(0, 1 + SPONT_MOOD_GAIN·strength·cong) · (ctx ? max(0, 1 + SPONT_CTX_GAIN·sim) : 1)`
  - `cong = rvp·Vcp + rvn·Vcn`，`rvp/rvn` 是**经 §30 回溯性再评价重染后**的效价（不是原始存储值）——所以「现在喜欢的人，过去的好事更容易冒出来」。
  - 注意：`rvp, rvn` 与 `Vcp, Vcn` 四项**全部非负**，所以 `cong ≥ 0`，心境滤镜**只会放大匹配的情绪、不会把不匹配的压成 0**。开心时好事权重 2.8×、坏事 1×（原权重）——是「增强」不是「封杀」。
- **与 py 的两处有意偏离**（都写进了代码注释）：
  1. py 允许 `w` 变负、`total ≤ 0` 时硬塞 `pool[-1]`（最后一条）。这违反不变式②（进 W 的量全非负）且语义上等于「随机塞一条」。这里改为**夹 0**，全零时返回 `null` + `reason:'zero-weight'`（宁可不回想，也不塞垃圾）。
  2. py 内部直接调 `recalled_valence(m, pool)` 并用全局 `random`。这里 `rng` 可注入、效价由调用方预重染（纯函数可在测试里复现）。
- **不重复**：抽中后从分层 `pool` 里 `splice` 剔除，避免同一句话既在「忽然想起」又在「浮上来的（重要 + 情绪强）」里各出现一次。

### 3. 爆炸半径
进程 1（bridge 主进程）× 读者 2（注入链 + 注入日志）× 静默权重 3 = **6 分**。
不碰用户数据、不碰密钥、不花钱。抽中只是多拼一个小节（最多一行记忆文本）；默认 `enabled:false`，生产行为**零变化**。

### 4. 取舍
- **A（选它）**：在 `renderMemoryCard` 的分层注入块里做，复用已有的 `candidates`/`pool`/`scoreBaseOf`/`recalledValence`。代价：多一次 O(n) 轮盘赌（n = 可见候选数，一般 ≤ 几十）。收益：不需要新建调度器，每轮注入天然就是「一次机会」。
- **B（否决）**：独立定时器周期性触发（比如每 30 分钟一次）。否决理由：要让「闯入性」真实存在，必须并入模型正在读的那段 prompt；独立定时器只能往日志里写，无法影响当轮输出，等于自娱自乐。
- **C（否决）**：挂在 `bridge.js` 的 tick 上。否决理由：perceive→brainline 那条链是「感知事件账本」，不持有记忆卡检索上下文，跨进程取 card 要重新读盘，成本远高于 A。

### 5. 生效与重启
改的是 `src/spontaneity.js`（纯函数）+ `src/memory-card.js`（接线）。两者都被 bridge 主进程 import。
**要生效必须重启 QQ 桥接**（`npm run restart:bridge` 或对应服务）。`enabled:false` 时重启也无行为变化。

### 6. 验证
```bash
cd C:\Users\Muxi\coreecho-v21-alignment
node scripts/test-spontaneity.mjs     # 32/32 pass（新增 8 条 §32 断言）
node scripts/test-memory-card.mjs     # 52/52 pass（新增 1 条端到端）
npm run test:v19-engine               # 13 套件 exit=0
npm run sim:30d                       # PASS，且打印「自发回想：机会=30 触发=8（prob-miss=22 recalled=8）」
npm run stress:v19                    # 6/6 PASS
node scripts/test-audit.mjs           # 155/180，与基线 25 个既有失败 Compare-Object 无差异
```
模拟里那条统计是**故意加的**：概率事件 30 天可能一次都不中，不断言，但必须打印——否则「开了跟没开一样」根本看不出来。

### 7. 回滚与残余
- 回滚：`git revert <merge-commit>`；或把 `memoryCard.spontaneity.enabled` 设回 `false`（立竿见影，不需回滚代码）。
- 残余（没验证到的）：
  - **未重启任何进程**，改动没在真实桥接里跑过。
  - 生产配置里 `spontaneity.enabled` 仍为 `false`——**打开它属于行为变更，需用户拍板**（本次只做实现 + 默认关）。
  - `ctx` 语境滤镜已实现（`ctxSimOf` 回调）但检索链没有传 ctx：记忆卡侧没有「当前语境向量」，只能靠 `cong` 的情绪滤镜。真要用需要先有上下文 embedding。
  - 与既有 `maybeLeap`（联想跳跃）是两套东西：leap 在**已检索出的池子里**跳，spontaneous 是**无线索从池子里冒**。两者都跑时可能同一轮既跳又冒，目前没有互斥约束。

## 修法（文件清单）
- `src/spontaneity.js`：`SPONT_PROB=0.2` / `SPONT_MOOD_GAIN=2.0` / `SPONT_CTX_GAIN=1.0` 导出；`DEFAULT_SPONTANEITY` 加三字段；`normalizeSpontaneityConfig` 收口（prob 夹 0..1、增益拒负）；`spontaneousRecall(memories,{mood,config,rng,ctxSimOf})`。
- `src/memory-card.js`：import `spontaneousRecall`；`let spontaneousRec` 声明；分层注入块后调用（含 `report.spontaneous` 与 pool 去重）；组装 `## 忽然想起` 小节；`appendInjectionLog` 写 `spontaneous` 字段；关闭/无候选时产出 shadow 审计（`reason:'disabled'|'no-candidates'`），**不付 O(n) 效价计算**。
- `scripts/test-spontaneity.mjs`：23 → **32**。
- `scripts/test-memory-card.mjs`：51 → **52**。
- `scripts/simulate-v19-30d.mjs`：CONFIG 加 `spontaneity:{enabled:true}`；每日统计 `metrics.spontaneous`；汇总打印机会/触发/原因分布。

## 踩坑记录（写进 PITFALLS 的教训）
1. **py 的 `cong` 是「增强」不是「压制」**：我最初写了两条断言「异号心境把对方压成 0 → 绝对胜出」，跑出 2 fail。因为 `rvp/ rvn/ Vcp/ Vcn` 四项全非负，异号时 `cong=0` 只是**回到原权重**，不是归零。改成相对权重断言后全绿。
2. **全局 replace 误伤**：给 §32 测试补 `let card` 时用全局替换，把 §17.3 RIF 测试的 `let card` 也改成了 `const`，报 `TypeError: Assignment to constant variable`。教训：批量替换必须限定行范围，改完立刻跑全套。
3. **disable 路径也要有审计**：最初 `if (enabled)` 才写 `report.spontaneous`，导致「默认关」的端到端断言取 `.reason` 直接 crash。现在 `else` 分支也塞一条 shadow（但不做逐条效价计算）。
4. PowerShell 内联中文正则容易解析炸（`'…' | node -e`），改文件内容一律走 node 一次性脚本或 write 工具。
