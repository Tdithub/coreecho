# CoreEcho 人物认知离线研究

本地研究分支，非生产入口。只允许合成输入；不向实验传入真实人物、真实数据库、聊天凭据或实际授权。无需启动 QQ、DSH 或桥接。Node.js 24.22.3，Linux，测试用临时目录需要支持硬链接。

## 导入范围

- [M0.4.1 基线](../../docs/cases/CE-M0-ACCEPT-041.md)已在基线提交中。`m0-042/` 保留勘误候选原文与独立样例，不替换原验收。旧勘误材料有历史口径，M2 中已采用更严格的关联错指整次拒绝。
- [M1.5.1](offline-m1-151/README.md) 是仅追加、历史回看和回退实验，不是生产存储选型。`check-v1.mjs` 只使用模拟文件系统。
- M2 [首轮](CE-M2-ACCEPT-01.md)、[第二轮](CE-M2-ACCEPT-02.md)限定离线通过；第三轮从 [关系范围](LINK-SCOPE.md) 反向查阅 [局部更新](LOCAL-UPDATE.md)、[混合历史](MIXED.md) 和 [检查点](CHECKPOINT.md)。旧文档的路径及数据属于当时版本，当前复跑以本页为准。
- `ARCHIVES.sha256` 对应外部历史包；`BASELINE.sha256` 对应 `ec42581d` 的导入快照，`PREFIX.sha256` 对应 `3f2a2457`，两份原清单不改动。`HISTORY.sha256` 用于 M2.3.1。归档中的历史耗时不作验收阈值。

## 在本目录复验

```sh
sha256sum -c HISTORY.sha256
node --test m0-042/scripts/test-m042.mjs
node --test offline-m1-151/*.test.mjs
node offline-m1-151/check-v1.mjs ../..
node --test offline-m2/*.test.mjs *.test.mjs
node mutations.mjs
node --max-old-space-size=384 verify-mixed.mjs
```

在完整仓库根目录另跑 `TZ=Asia/Shanghai npm run test:audit`。目录内的历史协议、来源标注和模拟授权不可直接用于真实回复。异常时核对摘要与 Node 版本；不要用运行输出覆盖预期。没有启用 M3。

## 历史资格补验（M2.3.1 / prefix-2）

`node --test history-eligibility.test.mjs` 单跑 H01–H07 和 E03 错指双向对照。原始样例 `extra.json` 不变。旧缓存须用可信摘要和原始行重建，公开凭据另行提供。`node mutations.mjs` 还会在临时副本中分别恢复末态过滤和无条件收录，两者必须由 H01 和 H05 的身份断言检出。见[原因、边界与验证](../../docs/cases/2026-12-22-history-eligibility.md)。

## 时间前缀复核（prefix-1）

单独运行 `node --test review-gaps.test.mjs target-history.test.mjs prefix-boundaries.test.mjs`。16 项已包含在 M2 通配符中。纠正及反思资格按当时已知的来源判断；后来的合法转述可以使当前同根材料不再独立，但不得抹去已生效的撤销或使先前无效的引用生效。缺少引用身份时，匹配授权也不能披露。`reviewSince` 标识最近作者版本的首次依据失效时刻；后来的证据变化不能替作者解除待复核。

`group` 是历史非干扰对照，不是当前可发布内容。旧日级接口仅用于原有受信样例，不能替代严格入口或 `express`。旧缓存只有在独立摘要匹配后才从原始行重建；未识别规则拒绝读取。此次不裁决原契约中的错指分支，也不承诺处理未标注自然语言。

## 真正的纠正链（增补实验）

`node --test deep-chain.test.mjs` 单独运行 8 项，已包含在上面的 M2 通配符中。先冻结 [deep-cases.json](deep-cases.json)，再编写测试，脚本启动时核验 SHA-256。九个截面检查同一事件连续 256 次实际撤销；若缺第 128 环，则第 127 环仍有效，后续 128 次申请均因无目标拒绝。只有补齐原始记录，才能在新批次重新计算；旧批次不改写。这是功能测试，不是万层纠正性能结论。
