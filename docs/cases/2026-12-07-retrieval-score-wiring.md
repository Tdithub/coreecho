# 案例：`retrievalScore` 写了却零调用——新颖度打折从来没进过检索排序

- 日期：2026-12-07
- 范围：`core/memory-card.js`、`core/weight-effects.js`、`scripts/test-memory-card.mjs`、全仓 `?rev=` bump
- 版本：未发布（`main` 直推，随 v1.3.0 之后的开发线走）

## 现象

- 用户问「目前还有哪些开关没接上或者没点火」，只读排查发现：`satiationScale`（新颖度折扣）被算出来、写进卡里、也能读到，但**检索排序用的仍然是纯 `weight`**。
- 直接证据：全仓 `retrievalScore(` 只有 1 处命中，就是它自己的定义（`core/weight-effects.js:168`）；`applySatiationScale(` 也只被 `retrievalScore` 内部调用。
- 后果（不报错、只是悄悄不对）：
  - 同权重的两条记忆，无论「刚重复聊过（腻了）」还是「久未提起」，浮上来的顺序完全一样；
  - 用户以为「最近老聊的事会先退下去」，实际没有任何机制在让位；
  - `weight-effects.js` 的注释与设计文档都写着「检索排序时乘 retrievalScore」，**文档承诺的行为与运行行为不一致**。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH `0.2.2-rc.5`（`D:\软件\deepseek`） |
| CoreEcho 版本 | `1.3.0`（`main` 直推） |
| 安装方式 | git 工作区 `C:\Users\Muxi\coreecho` |
| 相关模块 | `core/memory-card.js`（5925 行）、`core/weight-effects.js` |

## 根因（七步逻辑）

1. **链路**：`renderMemoryCard()`（`core/memory-card.js:4785`）内部有 `scoreBaseOf(rec)`（`:4994` 起）——这是**唯一的检索打分器**。它算 `w = weight + 好感增量`，再乘抑制项、心境滤镜、好感因子、置信度，最后 `sort` 取 `retrieveTopK` 条进「现在浮上来的」一节。上游是 `src/bridge.js` 每轮唤醒调 `renderMemoryCard`；下游是提示词。
2. **机制**：`satiationScale` 在**编码期**写进记录（`memory-card.js:3024` `record.satiationScale = factor`），设计意图是「只影响想不想得起来」。`weight-effects.js:150-170` 提供了 `satiationShareOf` / `applySatiationScale` / `retrievalScore` 三个函数，注释明确写「唯一实现」。但 `scoreBaseOf` 里只用了 `Number(rec.weight)`——**没有任何一处调用这几个函数**，于是「计算」与「消费」之间断路。
3. **爆炸半径**：1 个进程（DSH 宿主里的记忆维护）+ 每次唤醒的提示词。影响是**静默的 3 级**（不报错、不丢数据、只有行为与文档不一致），所以此前所有测试与验收都没红。
4. **取舍**（三条路线）：
   - ① 在 `scoreBaseOf` 里乘 `applySatiationScale(...)`（**选这条**）：一处改动、复用唯一实现、老记录（无字段）按 1 不退化；
   - ② 把 `retrieveTopK` 之后的排序换成独立函数：要改排序契约，影响抽样路径（`retrieval.sampling`）与日志字段，收益一样但风险大；
   - ③ 干脆删掉 `satiationScale` 相关代码（承认不做）：省代码但丢掉已定的设计意图（§4.1 新颖度分家），且卡里已有该字段。
5. **生效与重启**：`core/*.js` 在 DSH 宿主进程里靠 `?rev=` 缓存破坏后缀保持单实例 → 改核心必须 `node scripts/bump-rev.mjs <新值>` 全仓一起 bump，**只重启桥接不生效**。本次 bump 到 `20261207-v15`（102 文件 / 342 处）。
6. **验证**：新增 `scripts/test-memory-card.mjs` §13f——同权重、`satiationScale` 分别为 1 与 0.4 的两条记录，「现在浮上来的」一节里不打折的那条必须在前；把两条折价互换，顺序必须翻转。**先确认这条断言在撤掉修复时会红**（`pass 74 / fail 1`），再确认恢复后 `75/75`。
7. **回滚与残余**：回滚 = 把 `scoreBaseOf` 里那行还原成 `(Number(rec.weight) || 0) + 好感增量`（一行）；`bump-rev` 不需要回滚（rev 只是缓存键）。残余：`purpose-engine.js:686` 等处仍按 `weight` 排序（那是「目的假设的候选」，不是记忆检索，本次未动，已记录）。

## 修法

```js
// core/memory-card.js —— scoreBaseOf 内
const w = applySatiationScale(
  (Number(rec.weight) || 0) + (likeIndex ? weightDelta(net, likeOut) : 0),
  rec,
);
```

- `applySatiationScale(w, rec)` = `min(W_MAX, w × satiationShareOf(rec))`，`satiationShareOf` 对坏值/缺省/≤0 返回 1（老记录不打折，也不会因为 0 而永远出不来）。
- 存储的 `weight` 不变：`tier`、遗忘曲线、注入门槛继续看重要度；只有「取哪些、排第几」看打折后的分。
- 顺带把 `applySatiationScale` 加进 `core/memory-card.js:40` 的 `weight-effects` import（此前只有 `export ... from` 再导出，没有本地绑定）。

## 验证

| 命令 | 预期 |
| --- | --- |
| `node --check core/memory-card.js` | 退出 0 |
| `node scripts/test-memory-card.mjs` | `75/75`（含新 §13f） |
| 撤掉修复再跑 | §13f 必须红（证明断言会咬） |
| `node scripts/bump-rev.mjs 20261207-v15` | `102 文件 / 342 处`，剩余分布只剩新值 |
| `node scripts/test-core-rev-sync.mjs` | `✅ 核心引用一致性通过` |
| `node scripts/test-selective-encoding.mjs` 等 7 个相关测试 | 全部 exit 0 |
| `node scripts/test-audit.mjs` | 见提交说明（本轮 0 失败） |

## 影响面 / 恢复

- 不碰用户数据、不碰密钥、不花钱；只改「哪条记忆先浮上来」的顺序。
- 老记录（无 `satiationScale`）行为**完全不变**（折扣按 1）。
- 回滚：还原一行 + 不必回滚 rev。

## 给未来的我

- 「写了唯一实现但没人调」这类缺口，**用调用点检索**（`retrievalScore(` / `applySatiationScale(`），别只 grep 定义；`export { x } from` 不算调用。
- 新增/修改 `core/*.js` 后必须 `bump-rev.mjs` + `test-core-rev-sync.mjs`，见 [`docs/PITFALLS.md`](../PITFALLS.md) #156。
- 断言要能「反证」：先让它红一次，再让它绿。

## 发布交接块（可直接转发给发布会话）

```
范围：core/memory-card.js（scoreBaseOf 接 applySatiationScale）+ scripts/test-memory-card.mjs（§13f）+ 全仓 rev bump 20261207-v15
行为变化：检索「现在浮上来的」排序 = 重要度 × 新颖度折扣（老记录不变）
验证：test-memory-card 75/75（含反证）；rev 一致性通过；test-audit 0 失败
回滚：还原 scoreBaseOf 那一行为纯 weight 相加
生效：需 bump-rev（已做）+ DSH 宿主重载插件（plugin_manager set_plugin include:coreecho）
```

## 连带发现：`bump-rev` 与边界测试各有一个「rev 漂移源」（已一起修）

接线时按不变式跑了 `node scripts/bump-rev.mjs 20261207-v15`（102 文件 / 342 处），`test-core-rev-sync` 通过，但全量审计红了一条：

- `FAILED test-core-boundary.mjs` → `CORE_REV 必须与 import 用的 rev 同值`（`CORE_REV='20261206-v14'` vs import v15）。
- 根因：`core/index.js:20` 的 `const REV` 是**门面常量**不是说明符，`bump-rev.mjs` 的正则抓不到它；
- 另一处：`test-core-boundary.mjs` 顶部 `const REV = '20261206-v14'` 是硬编码，每次 bump 都会假红一次。

两处都修了：`bump-rev.mjs` 现在会同步 `const REV`（找不到就 warn）；边界测试改成从 `src/memory-card.js` 的 `?rev=` 读当前值。记录在 [`docs/PITFALLS.md`](../PITFALLS.md) #157。
