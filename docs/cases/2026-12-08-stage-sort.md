# 注入排序按分层优先（stage-sort，2026-12-08）

> 触发：她本人反馈「记忆卡还是按日期堆的，一分钟前的事和三周前的事挨着排，看着容易抓错重点」。
> 提交：`8aa24c5`（此文件补齐它缺的 case）。

## 一、根因

`core/memory-card.js` 的 `depthCompare`（节内排序）原来是：

```text
pinned → clarity → raw importance → 最近被想起
```

问题在第三级：**`raw importance` 大量记录是 0 或缺省**，于是排序实际退化成「按时间」——
这正是她说的「按日期堆」。而 `stage`（分层）与 `weight`（算出来的重要度）**完全没参与**。

## 二、改法

```text
pinned → stage(long>staging>quantum>archive) → W(Δ≥0.05)
       → clarity → raw importance → 最近被想起
```

- **分层优先**：长期层的重点永远在前，感时层近事次之，量子层模糊的靠后；
- **W 而非 raw importance**：W 是算出来的量（`computeWeight0` + 回冲 + 重放），raw 经常是空的；
- **时间只做同层同权重的 tiebreak**：不再让「一分钟前」压过「三周前但很重要」；
- 老数据无 `stage` → 按 `W≥1.6` 推断（与 `memory-stage.stageOf` 同口径），不倒退。

## 三、验证

```text
test-memory-stage 新增：
· 长期层的旧事排在量子层的新事之前（cross-stage 优先于时间）
· 同层内 W 高的在前
构造注意：两条记录用相同 createdAt，避免被 recent 视图拆到不同节造成假失败。
```

## 四、与其他批次的衔接

```text
· 分层本身由 memory-stage 决定（晋升/掉出/沉没）——本批次只改「怎么排」
· 排序权重用 W；检索排序分用 retrievalScore（W × satiationScale），两者不同层：
  注入块排序看「谁重要」，检索看「谁现在更值得想起」
· 注入总量控制见 docs/cases/2026-12-08-injection-audit.md（prompt-budget）
```

## 五、遗留

无。注入内容本身的体积（记忆卡 9,376 字节 / 14%）由 prompt-budget 的 memory 块预算管。
