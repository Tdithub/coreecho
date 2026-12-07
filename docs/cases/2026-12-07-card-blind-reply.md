# 2026-12-07 · 卡片盲回：先发话、后读卡，读卡还 401

> 用户原话：「群里刚刚说话了，但是感觉是把心里话发出来了，没有在脑子过一遍，事后才补救」。

## 1. 现象与时间线

| 时刻（本地） | 发生了什么 | 证据 |
| --- | --- | --- |
| 10:30:10 | 群里出现一张卡（B站小程序分享《守望先锋》官宣联动《猪猪侠》） | `get_group_msg_history` 段 `type:'json'` |
| 10:30:16 | `bootstrap` 唤醒，投递 | `state/events.jsonl` `evt:wake` |
| 10:30:49 | 唤醒投递超时 | 同上 `唤醒投递失败 … aborted due to timeout` |
| **10:31:02.019** | **先发言**：`qq_send_message`「卡片甩过来一个字不带，指望我自己拆？」… | `state/tool-calls.jsonl` |
| 10:31:02.022 | **才去读卡**：`qq_open_card` → `OneBot get_msg 失败：HTTP 401 retcode=1401 unauthorized` | 同上 |
| 10:31:06.964 | 补救：「等一下，我重说」「这卡片我这边拆不开，直接说内容吧」 | 同上 |

## 2. 两个根因（都在代码里，不是"没想清楚"）

### 2.1 桥接把卡片渲染成五个字（信息在，但没进提示词）

`src/bridge.js` 的段落渲染里：

```js
case 'json': out.push('[卡片消息]'); break;
```

而卡片的真实内容就在 `segment.data.data` 那个 JSON 字符串里：`prompt`、`meta.detail_1.{title,desc,qqdocurl}`。
等于把「标题 + 描述 + 链接」全丢了，只留一个占位符 —— 模型只能按上下文脑补。

### 2.2 `qq_open_card` 拿错账号的令牌 → 401

`scripts/qq-image-mcp/server.mjs` 的 `resolveOneBot()` 原来按 **mtime 最新** 挑 `config/onebot_<uin>.json`。
本机 `C:\Users\Muxi\SnowLuma2\config\` 里有两个：

| 文件 | mtime | http token | 与 SurfCore `snowluma.accessToken` |
| --- | --- | --- | --- |
| `onebot_2021116102.json` | 2026-11-23（更新） | len 43 | **不一致**（别的账号残留） |
| `onebot_230058168.json` | 2026-11-07 | len 64 | 一致（蓝色小鲸鱼） |

实测（只读）：

```
onebot_2021116102.json  tokenLen=43  HTTP 401 retcode 1401
onebot_230058168.json   tokenLen=64  HTTP 200 retcode 0  nick=蓝色小鲸鱼
```

所以：选的配置 mtime 更新、账号不是她 → 所有鉴权接口（`get_msg` / `get_group_msg_history`）都 401。
`state/tool-calls.jsonl` 里 9 条 `qq_open_card` 调用，结果全是 401。

## 3. 修法

| 改动 | 文件 | 说明 |
| --- | --- | --- |
| 卡片摘要 | `src/bridge/card-summary.js`（新） | `cardSummary(payload)`：解析嵌套 JSON → `[卡片消息：<描述>（<来源>）<链接>]`；**取不到返回 `null`**，绝不编内容 |
| 接入 | `src/bridge.js:9` + `case 'json'` | 用摘要替换占位符，解析失败仍回 `[卡片消息]` |
| 端点选择 | `scripts/qq-image-mcp/server.mjs` | `oneBotCandidates()`：**令牌与 `snowluma.accessToken` 一致者优先**，其余按 mtime 兜底；`oneBotAction()` 遇 401/1401 **自动换下一个候选重试** |
| 自检入口 | 同上 `--onebot-selftest` | 一条命令打印候选排序（令牌打码），出事不用再猜 |
| 流程约束 | `dsh/agent-presets/qq-chat-v2/agent.cordis.yml` | 12 条后加：按摘要理解、摘要不全先 `qq_open_card`、读不到就说拆不开，**不许先发两句再补救** |
| 入库 | `scripts/qq-image-mcp/*`（新） | 这份 MCP 以前只活在 `~/.dsh/coreecho/scripts/` 里，仓库没有；连同 5 个依赖一起入库（不含 40 个 `.bak`） |

## 4. 验证

```bash
node scripts/test-card-summary.mjs         # 6/6
node src/bridge.js 的语法           node --check src/bridge.js          # 0
node --check scripts/qq-image-mcp/server.mjs                              # 0
node scripts/qq-image-mcp/server.mjs --onebot-selftest                    # 选中 onebot_230058168
```

只读端点验证：`get_login_info` 200 / `get_group_msg_history` 200（5 条），旧令牌 401。

## 5. 生效与回滚

- 卡片摘要：桥接进程（`bridge.js` 由 supervisor 启动）→ **重启桥接**生效。
- 端点选择：MCP 是 DSH 的子进程（pid 会变）→ **重启 DSH / 重开会话**才换新代码。
- 预设规则：会话创建时读取 → 新会话生效。
- 回滚：`src/bridge/card-summary.js` 与 `src/bridge.js` 两处均可 `git revert`；MCP 原件备份在
  `C:\Users\Muxi\.dsh\_backups\qq-image-mcp-server-20261207-1130.mjs`。

## 6. 残余与未验证

- 卡片摘要只覆盖 `json` 段；`ark` / `xml` 段仍无内容（本机没见过，先不猜）。
- 401 的**另一条**根治办法是清掉 SnowLuma 里 `onebot_2021116102.json` 这个残留账号配置 —— 那是用户数据，未动。
- 预设规则改的是"以后新建的会话"，老会话不会自动带上。
- 端点重试只在 401/1401 时换候选；其它错误码（如 502）仍直接失败，这是有意的（别把网络故障当成令牌问题）。
