# Phase 5 第二波前置：副作用黄金样本（golden-guards）

日期：2026-11-21
分支：feat/core-contract
状态：新测试工具，零运行时侵入

---

## 1. 交付

**为什么需要它**：第一波留下的守门网 `scripts/golden-wake.mjs` 只比对 `buildWakePromptV2` 的**输出文本**。但第二波要搬的三块（门控 / 鱼群 / token 防爆破）几乎全是**副作用**：

| 副作用 | 落点 | golden-wake 能看到吗 |
| --- | --- | --- |
| 写 `st.fishGuard` + `fishGuardLog` | `social-v2.json` | ❌ 不进提示词 |
| `saveSocialV2State()` 落盘 | `STATE_DIR/social-v2.json` | ❌ |
| `gateEvents.record()` 限流审计 | `COREECHO_DIR/gate-events.jsonl` | ❌ |
| 占额度 `st.tokenTurnSent` | 内存 → 下次落盘 | ❌ |
| `appendAttendShadow()` 影子档 | `STATE_DIR/attend-shadow.jsonl` | ❌ |

也就是说：**搬第二波时如果只有 golden-wake，函数行为被改坏也照样"绿"**。这一波先补上副作用快照，再动 guards。

**新增**：`scripts/golden-guards.mjs`（约 200 行）+ `scripts/golden/guards-side-effects.json`（基线快照）
**接线**：`package.json` 加 `"test:golden-guards": "node scripts/golden-guards.mjs"`

---

## 2. 机制

```
FIXED_NOW = 2026-11-21T10:00:00.000Z
class FixedDate extends Date        // 无参构造 → FIXED_NOW；static now() → FIXED_NOW
  ↓ 通过 bridgeHarness({ globals: { Date: FixedDate } }) 注入 VM
每个场景：
  bridgeHarness({config, globals:{Date:FixedDate}})
  → drive(h) 默认走真实唤醒/发送编排
  → 抓三样：返回值 + st 相关键 + 落盘文件内容
  → canonicalize（只抹 UUID 与 ISO 时间戳）
  → sha256 + 存基线
```

**为什么用假时钟**：鱼群冷却 `until`、token 日界、`at` 时间戳全是 `Date.now()` 派生。不固定时钟，每次跑都漂移，样本就成了噪声。`FixedDate` 覆盖 VM 内所有 `Date` 使用点。

**只抹两类浮动量**（其余逐字比对）：

- UUID：`[0-9a-f]{8}-[0-9a-f]{4}-…` → `<UUID>`（`gate-events` 每条带 `randomUUID()`）
- ISO 时间戳：`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z` → `<ISO>`

st 里的时间是 `FixedDate` 派生的**数字毫秒**，是确定值，故意不抹——这样"冷却时长从 10 分钟改成 20 分钟"能被抓到。

**四个场景**：

| 场景 | 构造 | 抓什么 |
| --- | --- | --- |
| `fish-count-block` | 6 条不同"鱼"发言（阈值 5） | `blocked:true` + `reason:'fish-count'` + 完整计数字段 + st.fishGuard + gate-events 审计行 |
| `fish-owner-bypass` | 同样 6 条鱼，但管理员开口 | `bypass:true` + `blocked:false`（豁免通路不能被搬坏） |
| `token-wake-cap` | `tokenGuard{maxWakesPerDay:1}` + 今天已醒 1 次 | 唤醒被拦的 reason + 预算字段 |
| `token-send-limit` | `tokenGuard{maxOutboundPerTurn:1}` + `st.tokenTurnSent:1` | 超发拦截 + 额度占用状态 |

---

## 3. 验证

**沙盒**：`npm run test:golden-guards` → 4 场景全绿；`--record` 连跑两次自检一致才写盘。

**负向验证（关键，证明这工具不是摆设）**：
把 `src/fish-guard.js` 的 `cooldownMs: 10 * 60 * 1000` 改成 `20 * 60 * 1000` → `test:golden-guards` 立即报 `fish-count-block` 漂移：

```
until  1795255800000 → 1795256400000
文案   「10 分钟」   → 「20 分钟」
exit 1
```

还原后 4 场景恢复全绿。**这正是 golden-wake 抓不到的盲区**：改冷却时长不影响提示词一个字，但改变了灰产保护行为。

**全套**：core 12 个测试全绿（contract / service-wiring / shadow / rev-sync / core-line / golden-wake / perceive / brainline / brainline-bugfix / forever / gist / memory-consolidation）；`npm run test:audit` = **155/180**，25 个失败全属基线子集（含 flaky 的 `test-cua`），零新增回归。

---

## 4. 踩坑

### 4.1 转义引号：canonicalize 匹配不到 `at`

第一版写 `/"at":"\d{4}-…Z"/g`，一条都替换不掉。原因：`gate-events.jsonl` 的内容是被 `JSON.stringify` 成**字符串值**嵌进快照的，引号已经转义成 `\"at\":\"…\"`。改成直接匹配 ISO 本体（不锚定引号）解决。

**教训**：抹浮动量时匹配"值本体"，不要匹配"带引号的 JSON 片段"——嵌套 stringify 会改写引号形态。

### 4.2 假时钟只覆盖 VM 内

`gate-events.js` 是在**主进程** import 的（`createGateEventStore` 内部 `now = () => Date.now()`），VM 的 `FixedDate` 管不到它。第一次 `--record` 直接报"两次录制不一致"——**正是自检把它抓出来的**。

处理：ISO 时间戳进 canonicalize（抹成 `<ISO>`），UUID 同理。**教训**：固定时钟只能覆盖被注入的那个 realm；跨 realm 的时间源必须进规范化，不能指望假时钟。

### 4.3 PowerShell 改 JSON 会静默毁掉中文（严重）

先按老习惯用 `Get-Content -Raw | ConvertFrom-Json | ConvertTo-Json` 改 `package.json`，结果 PowerShell 5 按 ANSI 读无 BOM 的 UTF-8，把 `↔` / `—` / `站` 解码成乱码再写回固化：

```diff
-"description": "CoreEcho — QQ ↔ DeepSeek Harness bridge + QQ/B站 merged plugin: …"
+"description": "CoreEcho 鈥?QQ 鈫?DeepSeek Harness bridge + QQ/B绔?merged plugin: …"
```

**修法**（已固化为规矩）：node 脚本 `execFileSync('git',['show','HEAD:package.json'])` 拿**原始字节** → 精确 `replace` 插入一行 → 校验 `description` 还原 → 写回。最终 diff 干净（+2/-1）。

**以后改 `package.json` 一律走 node + git 原始字节，禁止 PowerShell 管道改 JSON。**

---

## 5. 爆炸半径

- 只新增测试脚本 + 基线 JSON + 一条 npm script；**src/ 一行未改**，运行时行为零变化。
- 不需要重启 QQ 桥接。

---

## 6. 回滚

删 `scripts/golden-guards.mjs`、`scripts/golden/guards-side-effects.json` 与 `package.json` 里那行 script 即可。无数据迁移、无配置变更。

---

## 7. 残余

- **guards.js 本体还没动**。这一波只把安全网补上（第二波的前置条件）。
- 探明第二波的真实结构：**设计稿 §7.1 的假设不成立**——纯判定逻辑早就在独立模块（`src/fish-guard.js` / `src/token-guard.js` / `src/token-budget.js` / `src/attend-gate.js`），bridge.js 里剩的全是**带副作用的编排胶水**（12+ 私有函数 + 4 个共享 Map/闭包 + 服务实例），不是「输入 state 输出 {allow, reason}」的纯函数。已把这条纠正写进设计稿 §7.1。
- `attend-shadow.jsonl` 目前只覆盖了路径，暂无场景（attendGate 走 shadow 档才写）；等第二波搬门控时再补场景。
