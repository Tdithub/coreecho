# CoreEcho M0.4.1 离线终验记录

裁决编号 CE-M0-ACCEPT-041；来源 CE-HIVE-001 / a9，签署人金骏（Codex），整理人雀舌。M0 离线契约、参考回放与现有模型基线验收通过。M1 获准离线开发，生产验收未签署。

基线 a742085932a634f6758880283772a961f963f42b，Node.js 24.22.3。依据雀舌复跑和 m04-check 的独立静态审查，金骏未亲自读包或复跑。37 次真实调用复现；33 个逻辑编号，20 项参考测试和 6 项故障注入，26/26，退出 0。仅清空事实集合的反例在旧版误过两项，新版按事件和主张身份核对，N26、N29 均如期拒绝。仅 A–D、N26、N29 六组核心预期独立外置；其余沿用脚本断言，后续维护。真实模型独立事实采信不支持。

原候选包保持不变，名称中的 candidate 为历史标识，以下摘要绑定获批版本。首行为包本身，其余为包内文件（SHA-256）。

```
4793b86868a9f5b55f3afb2dbe7841ab2f1296c72b9110bee8975febd109f480  M0-v041-candidate.zip
77d27ca97c409848fe82a8ba2a99cdf54686000b2b09ec0205f769765adcfee3  scripts/test-person-view-m0-v041.mjs
79ab1c8a2c3d4dbd1f3610d9d0bb9e2ca3f93830f7f43e074ff1d8a61635752d  test/fixtures/person-view.m0.json
8cbd69f1e4c36f6bcdd1c0fbe0fd360f8f3c645a8917fbf4b4b83b14414c648c  docs/PERSON-VIEW-M0.md
b6fa18fbadbff25c168502b4550c04d875fdb4c7cf187efa140be3885b07bc7e  run.txt
38e994d807b82848742c34c9218f4e3d7ddafe6ecf8f79fc7638fbcb7346898d  negative-control.txt
```

M1 仅用虚构数据验证超过 200 页仍可回查、同 ID 版本保护、关联防环、幂等、重启恢复与回放。M2 处理证据重算、采信与强化隔离；M3–M4 处理私密派生输出保护。禁止迁移真实记忆、覆盖或删除历史、修改真机配置、接入 QQ、桥接或生产提示词及部署灰度。不可逆操作和重大存储架构变更另请用户决策。
