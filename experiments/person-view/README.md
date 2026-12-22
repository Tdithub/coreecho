# CoreEcho 人物认知离线研究

本地研究分支，非生产入口。只允许合成输入；不向实验传入真实人物、真实数据库、聊天凭据或实际授权。无需启动 QQ、DSH 或桥接。Node.js 24.22.3，Linux，测试用临时目录需要支持硬链接。

## 导入范围

- [M0.4.1 基线](../../docs/cases/CE-M0-ACCEPT-041.md)已在基线提交中。`m0-042/` 保留勘误候选原文与独立样例，不替换原验收。旧勘误材料有历史口径，M2 中已采用更严格的关联错指整次拒绝。
- [M1.5.1](offline-m1-151/README.md) 是仅追加、历史回看和回退实验，不是生产存储选型。`check-v1.mjs` 只使用模拟文件系统。
- M2 [首轮](CE-M2-ACCEPT-01.md)、[第二轮](CE-M2-ACCEPT-02.md)限定离线通过；第三轮从 [关系范围](LINK-SCOPE.md) 反向查阅 [局部更新](LOCAL-UPDATE.md)、[混合历史](MIXED.md) 和 [检查点](CHECKPOINT.md)。旧文档的路径及数据属于当时版本，当前复跑以本页为准。
- `ARCHIVES.sha256` 对应外部历史包；`BASELINE.sha256` 锁定导入快照，不包括后续研究新增的用例与说明。归档中的历史耗时不作验收阈值。

## 在本目录复验

```sh
sha256sum -c BASELINE.sha256
node --test m0-042/scripts/test-m042.mjs
node --test offline-m1-151/*.test.mjs
node offline-m1-151/check-v1.mjs ../..
node --test offline-m2/*.test.mjs *.test.mjs
node mutations.mjs
node --max-old-space-size=384 verify-mixed.mjs
```

在完整仓库根目录另跑 `TZ=Asia/Shanghai npm run test:audit`。目录内的历史协议、来源标注和模拟授权不可直接用于真实回复。异常时核对摘要与 Node 版本；不要用运行输出覆盖预期。没有启用 M3。

## 真正的纠正链（增补实验）

`node --test deep-chain.test.mjs` 单独运行 8 项，已包含在上面的 M2 通配符中。先冻结 [deep-cases.json](deep-cases.json)，再编写测试，脚本启动时核验 SHA-256。九个截面检查同一事件连续 256 次实际撤销；若缺第 128 环，则第 127 环仍有效，后续 128 次申请均因无目标拒绝。只有补齐原始记录，才能在新批次重新计算；旧批次不改写。这是功能测试，不是万层纠正性能结论。
