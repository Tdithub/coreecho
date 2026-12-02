# 看图跟着「对话当前模型」走（2026-12-03）

## 一、链路和问题

她在 QQ 里收到图片时的链路是：

```
QQ 图片 → 桥接 fetchMediaData → describeImageForModel(buffer, mimeType)
        → 逐个候选 POST 到视觉接口，把画面写成两句中文 → 塞进上下文 → 图本身也照旧附上
```

2026-12-03 用户报「看图完全不能用」，`state/bridge.log` 里每张图都是三家全失败：

```
[media] 看图失败(dashscope) HTTP 401：{"code":"InvalidApiKey"...}
[media] 看图失败(dodo-sol) HTTP 403：insufficient_user_quota
```

先查到的表象是「三个供应商都挂了」，但真正的毛病更深：**日志里 dodo 那两条根本不该出现，
它们压根没发出请求**。第一版排查时把 dodo 的失败当成余额问题，其实循环连 key 都没拿到。

## 二、根因：常量表腐烂

`src/bridge.js` 里钉着一张候选常量表（2026-11-24 写的）：

```js
const DESCRIBE_CANDIDATES = [
  { name: 'dashscope',  endpoint: 'https://dashscope.aliyuncs.com/...', model: 'qwen3-vl-plus', keyVar: 'DASHSCOPE_API_KEY' },
  { name: 'dodo-sol',   endpoint: 'https://api.a6api.vip/v1/chat/completions', model: 'gpt-6.1-sol',   keyVar: 'DODO_API_KEY' },
  { name: 'dodo-terra', endpoint: 'https://api.a6api.vip/v1/chat/completions', model: 'gpt-6.1-terra', keyVar: 'DODO_API_KEY' },
];
for (const cand of DESCRIBE_CANDIDATES) {
  const key = credentialValue(cand.keyVar);
  if (!key) continue;   // ← 这里静默跳过
  ...
}
```

而 DSH 的供应商在这之后已经整体换成另外两家（`~/.dsh/profiles/desktop/cordis.patch.yml`）：

| provider | baseURL | apiKeyEnv | 能吃图的模型 |
| --- | --- | --- | --- |
| `oc-go` | `https://opencode.ai/inference/go/openai/v1` | `OPENCODE_GO_API_KEY` | 23 / 28 |
| `gpt` | `https://api.ideastead.com/v1` | `GPT_API_KEY` | 7 / 32 |

`~/.dsh/.credentials.yaml` 里**没有 `DODO_API_KEY` 这个键**，所以 dodo 两家每次都在第一行被
`continue` 掉；dashscope 那把是短期令牌，过期后 401。于是「三个候选 = 一个过期 + 两个不存在」，
看起来像上游全挂，实际上是**代码里的常量表跟配置脱钩**了——这类事故不会报错，只会安静地降级成
「图片没有描述」。

同一条链路上还有第二个隐患：`detectImageInput()` 依赖 `session.modelCatalog`，而目录 RPC
**不返回 `inputModalities`**（只给 id/name/reasoning），所以除了默认 provider 之外一律被判成
「不吃图」，图片在进上下文之前就被换成文字标签。

## 三、机制及取舍

### 3.1 候选从配置现读（新模块 `src/vision-providers.js`）

`VISION_PROVIDERS_VERSION = 1`，纯函数 + 一次文件读，不碰网络：

- `parseProviderConfig(text)`：一个**缩进栈**解析器，只认 DSH 这套 patch 结构
  （`providers:` → `<id>:` → `apiKeyEnv / baseURL / headers / models:` → `- id:` + `input:`）。
  不引 yaml 依赖：这段结构的形状是稳定的，而多一个依赖就多一条装不上的环境。
  没声明 `input` 的模型按「不吃图」处理（与 DSH 侧默认一致）。
- `loadProviders(profileDir)`：`cordis.patch.yml` + 每个 bundle 自带的 patch，后者覆盖同 id。
- `planDescribeCandidates({ providers, preferred, credentialValue, env })` 产出候选，顺序是：

  1. **对话当前选用的模型**（`preferred`，DSH 回执里的 `result.selected`，不是配置字面量）；
  2. 同一家其它声明了 `image` 的模型；
  3. 其它家声明了 `image` 的模型。

  key 按 provider 的 `apiKeyEnv` 从凭据文件取，进程环境变量兜底；最多 4 个候选
  （`MAX_DESCRIBE_CANDIDATES`），够数就不再试——每多一个候选就是一张图多等一次超时。
  跳过要留原因：`unknown-provider / model-not-in-provider / not-image / no-base-url / no-key`，
  下次再出事，日志能直接指出是「配置里没这个模型」还是「key 没配」。

### 3.2 为什么是「对话当前模型」而不是「挑一个最强的视觉模型」

用户的原话是「按对话里选用的模型」。这条口径本身是对的，理由是**一致性**：她用哪个模型说话，
就用哪个模型看图，判断与语气才不会打架（不同家对同一张图的解读差异很大）。
换家只当兜底（余额、超时），最后才是文字标签。

`preferred` 取的是 `ensureChatModel` 里 `selectModel` 的**回执**，不是 `config.json`：
配置可能被 DSH 拒绝或降级，回执才是这条会话实际在用的模型。

### 3.3 缓存与逃生口

- 供应商配置 60 秒缓存：改设置不用重启桥接，也不会每张图都读一遍文件。
- `cfg.socialV2.vision.model` 可手动钉 `"provider/model"`：自动挑选选错时的逃生口。
- 配置一个 provider 都读不出来时，退回旧常量（只留 dashscope 一家），日志写明跳过了什么。
- 保留了 401/402/403 冷却 30 分钟、5xx/429 重试、空 content 的 `finish_reason` 诊断。

### 3.4 VM harness 必须同步注入

`scripts/audit-bridge-harness.mjs` 会把 `src/bridge.js` 顶层的 import **整段删掉**再用
`vm.createContext` 注入模块符号。新增顶层 import 而不注入，VM 里就是 `ReferenceError`，
所有请求一律 500（P4b-1 已经踩过一次）。所以 harness 里加了
`import * as visionProviders from '../src/vision-providers.js';` 并展开进注入块。

## 四、影响、验证与回滚

### 影响面

- 只动看图这一条支路：`describeImageForModel` 的候选来源、`ensureChatModel` 成功后记一行
  `describePreferredSelection`。会话、发送、记忆、向量都没碰。
- 配置改完即生效（60s 内），不要求重启 DSH。
- 未声明 `input: [image]` 的模型不会被误用（以前是「试了才知道」，现在是「配置里没写就不试」）。

### 验证（真机，非 mock）

同一张本地图（`~/.dsh/coreecho/imports/memory-curve.png`，73928 B，含中文标题与图例）：

| 候选（按对话模型排序） | 结果 | 耗时 |
| --- | --- | --- |
| `gpt/deepseek-v4.1-flash`（对话模型） | 正确描述出标题、横轴「10分→5年」、红线标注「1年未命中 → 淘汰」 | 8121 ms |
| `gpt/gpt-6-astra` | 正确，含 `vivid/clear/fuzzy/trace` 四档 | 5558 ms |
| `gpt/gpt-6.1-sol` | 正确，文字最全（227 字） | 6132 ms |
| `gpt/gpt-6.2-astra` | 正确 | 4792 ms |

- `scripts/test-vision-providers.mjs`：36 项（解析器 / 候选顺序 / key 回落 / 跳过原因 / 上限 /
  临时目录里的 patch 合并 / bridge 与 harness 接线），全绿。
- `scripts/test-vision-guard.mjs` 的接线断言同步改口径：从「候选里应有 dodo」改成
  「候选里不该再有 dodo 常量、应走 planner」。
- 全量 `npm run test:audit`：242 → 243 条脚本，零 FAILED。

### 回滚

`git revert` 这一个提交即可；`src/vision-providers.js` 是纯新增文件，删掉不影响其它模块。
退回到旧常量表之前确认两件事：`~/.dsh/.credentials.yaml` 里有 `DODO_API_KEY`、
`api.a6api.vip` 还有余额——按 2026-12-03 的现状这两个都不成立。

### 追加：目录查不到能力时，问供应商配置本身（2026-12-03 晚）

修完候选表之后还剩一个反向坑：`detectImageInput()` 判断「当前模型吃不吃图」时只看 DSH 的模型目录
RPC（`inputModalities`），而目录 RPC 实际只返回 `id/name/reasoning`——**查不到是常态**。
旧逻辑把「查不到 + 不是默认 provider」一律当成「不支持」，于是图在进上下文之前就被替换成文字标签。
切到 `chengxuji/deepseek-v4.1-flash` 时撞上：它在供应商配置里明明声明了 `input: [text, image]`。

修法：新增 `declaredImageInput(provider, model)`，按 `describeProviders()` 的结果查
`providers.<id>.models[].image`；`support === null` 时先问它，仍为 `null` 才走旧的默认 provider 兜底。
断言进 `scripts/test-vision-guard.mjs`（24 项）。
