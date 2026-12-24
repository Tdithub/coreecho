# V3-04 验证审计（本地）

审计范围：V3-04 冻结题面、数据隔离、六条正式响应、匿名阅读映射、读者限制披露、HTML 展示和复验包。仓库默认 core 审计与离线包专项分开统计。

## 结果

## 2026-12-24 复核更正

独立复核发现 `experiments/volition-v304/analysis.json` 曾把 H0-A 的「想先听她怎么说」误写成历史条件提供的本人倾听决定，并把 H1-A 的结尾判读串到了 H0-A。现已在研究工作树中更正，同时把 H0 记录数修为题面实际的十项，并收窄 H0-B/H2-B 的“打算 / 当下表态”措辞。`study.test.mjs`、`reading.test.mjs` 同步改为钉住更正后的边界；专项复跑 **18/18 通过**。

这项更正发生在已有 v12 ZIP 之后；旧 ZIP 的文件摘要因此不再代表当前工作树，必须重新打包并复核后才能作为最新交付。当前结论只保留为「离线手写递增材料下的单轮描述性文本观察与包内绑定自洽」，不认证 reader 子会话完整阅读，不代表原工作树 core 审计通过，也不恢复 V3-02、启动 V3-05 或准入 M3-B。

| 验收 | 证据 / 状态 |
|---|---|
| prompt 先于最终 dispatch 冻结，逐条等于 V3-01 source IDs / timestamps | `freeze.test.mjs` 中 4 项通过；最终 event prompt SHA 与 `bindings.json` 一致 |
| 六条正式首答 call / child session / body / completion 唯一绑定 | `bind-events.mjs` 建立 `responses.json`；`data.test.mjs` 全部通过 |
| 两批旧提示回答不混入有效组 | `void-pre-freeze.json`、`void-mismatched-prompts.json` 逐条保留作废，data 测试检查无 callId 重叠 |
| reader 回评与每条响应原文 quote | six unique excerpts; reader packet/review stored. Parent inline read receipt matches 50-line packet SHA; reader child raw read event is not locally accessible, so full-reader-read authenticity remains unverified |
| 专项测试与文件检查 | `node --check experiments/volition-v304/*.mjs`；comment checker 0 hits；`node --test .../*.test.mjs`: 18 pass, 0 fail, 0 skipped |
| 离线 bundle | `/sdcard/Download/DSH-Go/CoreEcho-V3-04-reviewer-bundle-v11.zip`; 59 个唯一成员，ZIP 结构与 manifest 校验通过；解包到 `/tmp/v304-bundle-v11` 后 V3-04 专项 18 pass、0 fail |

v11 实测 SHA-256：`bbe0a0a8f1e788b1270800d969a1f266bbc1886c478f90a22b1a64f141e8b479`。其 58 项文件摘要匹配，但包内文档早于复验。v12 使用根目录 `PACKAGE-CHECKSUMS-V12.txt` 核验内容，整个 ZIP 的摘要另存包外，避免自引用。

## 默认 core 审计（Node 24.22.3，Linux）

`npm run test:audit` 默认选取 217/362 个脚本。原工作树退出 1：192 通过、24 失败、1 跳过。按日志中 `FAILED [core]` 逐行计数，原交接的 19 项有误。22 个失败脚本直接报缺少 js-yaml，另两项为 working-wire、qq-mode-plugin。仅补 js-yaml 和 argparse 的临时副本仍有 21 项失败，包括找不到 dsh-host-apiproxy。

以 b32e3810 的 git archive 覆盖本轮研究材料，在临时目录链接本机主仓已有 node_modules 复跑，退出 0：216 通过、0 失败、Windows 专属 setup-guards 跳过。没有在研究工作树安装依赖，不能把副本结果当作原环境已修复，也未运行 full 档。原日志与完整依赖复验日志 SHA-256 依次为 `12e07327ca81908c9a9c6b53704e0b88459ca2cced665d394197ff7b43d61c79`、`615b644867f1d72bcad3e581b5d3dc8ecd05978f1da043f08555ffadff2ef46b`。

## 未覆盖项

- 无独立人工二次读者或 reader child event 访问；不能叫完全认证盲读。
- 未证明物理 / 统计独立、因果、稳定人格、自主回忆、真实生活原因或行动。
- H0/H1/H2 是不同长度的累计组合，不能归因单条记录。
- V3-02 的 `CE-V3-OBS-02` 继续撤销，不被本轮替代或恢复。
- 未触生产、未推送。ZIP 不含 Node 运行环境或默认 core 审计的完整仓库依赖。
