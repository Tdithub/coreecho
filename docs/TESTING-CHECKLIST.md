# 测试清单（2026-12-04 · rev 20261204-v13）

> 本会话功能开发侧的完整回归清单。维护/调试侧拿这份做基线，发版前逐条核对。
> 真机验证矩阵（哪些环境闸用例在哪个环境验过）按 `docs/RELEASE.md` 的「一·六」填。

## 一、全量审计（命令：`node scripts/test-audit.mjs`）

| 项 | 数量 |
| --- | --- |
| 脚本总数 | 283 |
| 通过 | 258 |
| 环境闸跳过（⏭） | 12 |
| 环境-only 失败 | 13（见下方「环境闸」） |
| 退出码 | 0（环境-only 失败不计为 FAILED） |

## 二、硬门禁（每次发版必跑，全绿才算过）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| rev 同步 | `node scripts/test-core-rev-sync.mjs` | ✅ 通过 |
| core 边界（core 不 import src） | `node scripts/test-core-boundary.mjs` | ✅ 8 节全过（28 模块） |

## 三、本会话新增/改动的模块测试

| 测试文件 | 覆盖 | 结果 |
| --- | --- | --- |
| test-memory-card.mjs | 记忆卡核心（含 §13 选择性编码、边④调制白名单） | 65/65 |
| test-encode-modulation-wiring.mjs | 边④ 身份+好感→R/A 编码 | 4/4 |
| test-selective-encoding.mjs | §13 选择性编码 | ✅ |
| test-year-scale.mjs | 一年多模拟（淡忘/残底/归层/归档） | 3/3 |
| test-compact-policy.mjs | 容量淘汰（挤旧不拒新 + 保护 pinned） | 2/2 |
| test-emergency-switch.mjs | 安全总闸（手动全断 + 自动熔断） | 4/4 |
| test-degradation-log.mjs | 静默降级日志 | 3/3 |
| test-wake-local.mjs | 醒/睡 LLM 门控 + 本地模型 complete | 4/4 |
| test-info-flow.mjs | 信息流入口（场景+时间+工具策略） | 4/4 |
| test-tool-registry.mjs | 统一工具注册表（按名字归类） | 4/4 |
| test-vector-tier.mjs | 向量低活跃层（tier 透传 + 检索过滤） | 4/4 |
| test-memory-tier.mjs | W 分层（active/vector/archive + 永久恒 active） | 3/3 |
| test-memory-orchestration.mjs | 编排门面（场景→人物→安全→调制→分层） | ✅ |
| test-scene / person-archive / security-gate / retrieval-layers / encode-modulation | 外层联动纯模块 | ✅ |
| test-agent-toolbox / agent-loop / agent-runtime | 行动层/工具层 | ✅ |
| test-attention-gate / timeline / diary | 注意力门控/时间链/日记本 | ✅ |

## 四、环境闸（13 条环境-only 失败，非功能回归）

| 类别 | 说明 |
| --- | --- |
| koffi 原生 | `ERR_DLOPEN_FAILED`（node_modules 用 `--ignore-scripts` 装，无原生二进制） |
| MCP 服务 | cua 连接关闭、SnowLuma/OneBot 不可达、真实 QQ 桥接需 `COREECHO_LIVE=1` |
| 网络 | 网盘/远程清单下载超时 |
| 平台 | `start.bat` CRLF（Windows 真机才验） |

> 这 13 条需在 **Windows 真机** 上重跑才算真正验证过，按 `docs/RELEASE.md` 一·六 填矩阵。

## 五、手动验证项（config 开关，默认关，逐条开启观察）

| 开关 | 作用 | 预期现象 |
| --- | --- | --- |
| `memoryCard.orchestration.enabled` | 外层联动编排影子 | 场景→人物→安全→调制→分层全链路出结果 |
| `memoryCard.tier.enabled` | W 分流渲染 | 提示词只含 active 层，vector/archive 排除 |
| `memoryCard.selectiveEncoding.enabled` | §13 选择性编码 | 低重要度消息不落卡 |
| `memoryCard.encodeModulation.enabled` | 边④ 三维编码 | 亲近/好感影响 R，负好感影响 A |
| `socialV2.wakeDecision.enabled` | 醒/睡 LLM 决策 | shadow 档看 `[wake-decision]` 日志；shadow=false 转否决闸 |
| `vectorMemory.tier` | 向量低活跃层 | 配 `'vector'` 后向量只检索低活跃层 |
| `emergency.manualOff` | 安全总闸一键全断 | 出事时立即停止维护 |
| `userModel.enabled` | 用户认知卡 | 跨会话聚合主人画像 |

## 六、交接项（需真机在 bridge catch 处接线）

| 项 | 位置 |
| --- | --- |
| embedding 降级日志 | `vector.model-space-mismatch` catch → `recordDegradation` |
| 紧急熔断事件计数 | OOM/泄露 → `recordDegradation(kind:'oom'/'sensitive-leak')` |

详见 `docs/handoffs/2026-12-04-wiring-points.md`。
