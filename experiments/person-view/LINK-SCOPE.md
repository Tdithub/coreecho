# M2 第三轮：补充关联与修订重算范围（离线候选）

已核验、直接、无撤销名单的普通 supplement 只提供回查指向，不再把两个事件强制并入同一个重算组。来源原文和关系仍保留，公开投影的限制不变。counter 与 corroborate 仍按证据关联处理；纠正、派生、反思、转述以及不明链接保守处理。按事件定位、证据根去重及纠正授权规则不变。缓存 v3 使用新的分组；有独立校验值的本地 v2 缓存只读取原始行后重建，不复用位置引用，也不继承公开授权。

## 复跑

Node 24.22.3，使用虚构数据。解压后在根目录运行：

```sh
node --test --test-reporter=spec offline-m2/*.test.mjs *.test.mjs
node mutations.mjs
node --max-old-space-size=384 verify-mixed.mjs
node scale-dense.mjs
```

旧版离线包 SHA-256：`3f9c20bba325eba312779f44ea88109122bc2b4e9f839ade3ffdae4bc2d75efb`。
新增测试 link-scope.test.mjs 实现前 SHA-256：`74e2d456c030a9f14a89c7e6123e3bf6ac57a6a55bf9f6c2cc33a754974c9b58`。旧版通过 2 项、失败 3 项；修改后 5 项通过。
旧版 scale-dense.mjs SHA-256：`5d966164bc86b3e93bb3a9d66c51828249cbf385fa8d9ede74dd4be8ab288f10`。本轮保持输入生成和各档 25 秒预算，更新对内部重算组数和复用范围的预期，新增逐条核对 supplement 的来源号与目标号。历史测量见 dense-after.jsonl，各轮旧说明保留，仅 links-v3.jsonl 是本轮实测。

万条 linked 是 10,000 条操作（含 1,000 次回想）再补一条，含 1,000 条 supplement，不是 10,000 层撤销链。单次样本建索引 1653.31 ms、扩展 243.29 ms、同版本完整重建 1685.10 ms、比对 9159.51 ms。复用 8,982 条，另算 19 条。比较包括当前判断、公开历史与 9,001 条修订。200 条另与 strictView 对照；大规模逐条比较的双方共用事实处理，实现并非完全独立。真正互相依赖的长纠正链、单事件超大历史及真实设备生产路径均未在此验证。实验不涉及生产、远端或真实人物。
