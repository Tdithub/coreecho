# 桌宠桌面端方案（Phase 4–5 · 参考 Coopanion）

> 2026-12-04。把 CoreEcho 从「无 UI 的 desktop 宿主 + 表面适配器」升级成真正的桌面伙伴。
> 参考 [Coopanion](https://coo.palailab.org/)（[GitHub](https://github.com/Pal-AI-Lab/Coopanion)，AGPL-3.0），
> **参考其交互范式与能力清单，不搬代码**（AGPL 强 copyleft，见 §2）。

---

## 0. 结论（TL;DR）

```text
现有 desktop/main.mjs（宿主） + surface/adapters/pet.js（表面）已经「判断」全通，缺「看得见」的壳。
方案：不重写宿主，只在 desktop/ 上加一个 Electron UI 壳（托盘 + 窗口 + Live2D + 气泡），
把「说什么」接上模型（compose），「操作电脑」落到 cua 执行器。分四阶段，每阶段可独立上线回退。
```

## 1. 现状（已有什么）

| 层 | 已有 | 缺口 |
| --- | --- | --- |
| 宿主 | `desktop/main.mjs`：锁 / 时钟 / 维护 / 优雅退出 | 无 UI |
| 表面 | `surface/adapters/pet.js`：读脑线→决策→出动作（dryRun） | 不能真发（缺 UI 通道） |
| 决策 | queryCore → cognize → decideWake → assistant | 「说什么」没接模型（跑出来 wait） |
| 记忆 | core + src + runtime 全套（三层存储 / 脑线 / 用户卡） | 无 |
| 工具 | agent-toolbox 15 + tool-registry（含 `cua` 类别） | cua 无真实执行器 |

## 2. Coopanion 参考点 + 许可证边界

**参考（交互/能力，安全）：**

| Coopanion 功能 | 借鉴点 | 我们对应 |
| --- | --- | --- |
| 聊天 | 气泡对话 + 快捷回复 | assistant 决策② |
| 给你选项 | 主动给 2–3 个可点选项 | decision 带 options（待加） |
| 定闹钟 | 托盘提醒 | 复用 intent.alarm（桌面端自建） |
| 操作电脑 | 截图+点击的 computer use | tool-registry 的 `cua`（补执行器） |
| 自定义 | Live2D 外观可换 | companion-adapt 思路 + 本地模型文件夹 |

**边界（硬约束）：**

```text
Coopanion = AGPL-3.0（强 copyleft）：抄代码 → 衍生品必须 AGPL 开源。
本仓库协议见根 LICENSE（非 AGPL）→ 只参考「做什么 / 交互长什么样」，实现自己写。
Live2D Cubism SDK 另有官方授权（SDK 需 Live2D 许可；模型各自协议）→ 渲染层选型见 §7。
```

## 3. 架构：不重写，只加壳

```text
┌──────────────── desktop/（Electron 壳，新增）────────────────┐
│  Tray 托盘 │ 窗口 + Live2D 渲染 │ 气泡对话 │ 通知 │ 命令总线  │
└──────────────────────────┬──────────────────────────────────┘
                           │ 只读契约（surface/contract.js）
┌──────────────────────────┴──────────────────────────────────┐
│  surface/adapters/pet.js（已有）  →  决策终端（queryCore/cognize） │
│  decideWake → assistant → 工具层（agent-toolbox + tool-registry） │
└──────────────────────────┬──────────────────────────────────┘
                           │
        runtime/（记忆卡 / 脑线 / 三层存储，已有）
```

**原则（沿用现有纪律）：**

1. 判断归核心，表面/UI 只执行 —— UI 不替她造句。
2. UI 是「皮肤」，不碰记忆写路径（写统一走宿主 `runtime.tick`）。
3. 每阶段 config 门控 + 可回退（沿用现有默认关的纪律）。

## 4. 功能清单（分四阶段）

### Phase 4：壳（托盘 + 窗口 + 气泡）—— 先「看得见」

| 项 | 内容 |
| --- | --- |
| 托盘 | 常驻图标 + 右键菜单（状态 / 暂停 / 退出） |
| 主窗口 | 透明无边框 + 置顶可选 + 可拖拽（复用 cases 里 pet-drag 教训） |
| 气泡对话 | 她说话显示气泡；点击展开聊天输入 |
| 通道 | `--surface pet` 从 dryRun 升级为真发（UI 通道注入 `send`） |

### Phase 5：活起来（Live2D + 通知 + 命令总线）

| 项 | 内容 |
| --- | --- |
| Live2D 渲染 | pixi.js + pixi-live2d-display（社区，MIT），模型可换 |
| 情绪映射 | 决策链的情绪（V⁺V⁻/A/R）→ 表情/动作（待定映射表） |
| 通知 | 醒/闹钟/她主动找你 → 系统通知 |
| 命令总线 | UI ↔ 宿主 事件（IPC），沿用 surface contract |

### Phase 6：能动手（选项 + CUA + 本地模型）

| 项 | 内容 |
| --- | --- |
| 给你选项 | decision 加 `options`（2–3 个可点项） |
| 操作电脑 | `cua` 执行器：截图 + 点击（先只读截图，再逐步放写） |
| 本地模型 | 桌宠跑本地 27B（`buildLocalComplete`），对话全离线 |
| 外观自定义 | Live2D 模型热替换 + 导入包 |

## 5. 交互范式（对齐 Coopanion，但按我们纪律改写）

```text
唤醒：托盘常驻 → 她按 decideWake 决定「醒不醒」→ 醒了才出气泡/动作
对话：气泡短句（她的话）+ 可点选项（decision.options）
主动：purpose-engine 提炼「想弄明白什么」→ 通知里主动找你（不轰炸）
沉默：她可以 wait（宁可不动手，不替她造句）——这是和 Coopanion「always-on 说话」的最大差异
```

## 6. 与实时决策链的衔接（本次已落地，直接复用）

```text
消息/事件 → resolveInfoFlow（场景+时间）→ queryCore（感知）
          → cognize（世界模型三支柱）→ decideWake（本地/云 LLM，醒不醒）
          → assistant（醒了怎么回 / 调工具）→ filterToolsByScene（按场景切工具）
          → surface 执行 → 回写三层存储
```

桌面端的场景 = `pet`（全开工具），醒/睡用本地模型做快判断（local-models 已备好）。

## 7. 技术选型

| 项 | 选择 | 理由 |
| --- | --- | --- |
| 桌面框架 | Electron | 全仓已是 node/JS，零重写；托盘/通知/窗口现成 |
| Live2D | pixi.js + pixi-live2d-display | MIT，避开 Cubism SDK 官方授权 |
| 进程模型 | 主进程（宿主/记忆）+ 渲染进程（Live2D/UI） | 记忆写路径留在主进程，UI 只读 |
| CUA 执行 | 先 robotjs（键鼠）再考虑截图 agent | 阶段化，先只读后放写 |
| 本地模型 | 复用 buildLocalComplete → 27B | 已落地 |

## 8. 风险与回退

| 风险 | 对策 |
| --- | --- |
| AGPL 传染 | 不抄 Coopanion 代码，只参考功能清单 |
| Live2D SDK 授权 | 用 pixi-live2d-display（MIT），模型用户自备 |
| Electron 体积 | 桌面端本就独立安装，可接受；不做进手机包 |
| 拖拽/置顶 bug | 复用 cases/ 里 pet-drag 两次教训 |
| UI 越权写记忆 | UI 只读，写统一走宿主入口 |

## 9. 下一步

```text
1. 定 Phase 4 范围（托盘 + 窗口 + 气泡，先不接 Live2D）
2. 桌面宿主把 --surface pet --live 的「真发」接到 UI 通道（先 dryRun 打印）
3. 接模型补「说什么」（compose → decision.say）
```

> 详细交互/映射表待 Phase 5 开工时再细化（`docs/cases/2026-12-02-surface-pet-adapter.md` 有先例）。
