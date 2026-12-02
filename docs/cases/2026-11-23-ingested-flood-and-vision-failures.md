# 2026-11-23 stats.ingested 疯涨：inboxSeen 容量小于读入行数导致重放

## 现象
- 真实卡 stats.ingested = 6,008,866（5 小时后 6,139,220，+13 万）；60 秒采样 ingested +435 / fromQq +432 / fromPet +3，每分钟都在涨，纯空气。
- 卡内 records 恒 2000（顶格），forgotten 6,134,902 同源虚高。

## 环境
- C:\Users\Muxi\coreecho（src/memory-card.js）；线上卡 ~/.dsh/surfcore/characters/char-mw5te5m9/memory/memory-card.json
- inbox 轮转保留两代（src/inbox-lock.js：.2 + .1 + 当前，1MB/代 ≈ 2900 行/代）

## 根因（完整逻辑）
1. `ingestInboxLines`（src/memory-card.js:3377）对每行算 `inboxKey = hash(dateOnly(at)|senderId|text, 20)` 存入 `card.meta.inboxSeen` 去重（:3392）。
2. 读入端 `readInboxLines` 读 `.2 + .1 + 当前` 三代，`lines.slice(-4000)`——单次最多 4026 行（实测）。
3. 尾部 `card.meta.inboxSeen = [...seen].slice(-3000)`（原 :3596）。
4. 读入 4026 > 上限 3000 → 每次维护约 1000 个最老 key 被挤掉 → 下次读同批行时判「新」→ 已被容量淘汰的记录文本重新 addMemoryRecord → stats.ingested +1 → 又被淘汰 → 无尽循环。
5. 验证：真实卡 4026 行中仅 2761 命中 inboxSeen（1265 miss）；records 里 97 组文本重复（「🎞️ B站视频解析」×8）。normalizeCard 的 load 夹是 slice(-5000)（:1024），也低于读入上限。

## 修法
- `src/memory-card.js:3596` slice(-3000) → slice(-12000)，注释 [localpatch:inbox-seen-full]。
- 不变式：**inboxSeen 上限必须 ≥ inbox 所有代总行数**（.2+.1+当前 ≈ 9000），取 12000 留余量。
- 代价：卡体积 +240KB（12000×20 字符），可接受。

## 验证
- node --check OK；test-memory-card 56/56 pass。
- （线上观察待做：桥接重启后 ingested 增速应归零。）

## 遗留
- 虚高计数器未清零（6.1M 历史空气，语义失真但无害；可加一次性校准）。
- 桥接进程还跑旧代码，需重启才生效。

## 附：看图三视觉接口「全挂」排查（同日）
- 全天成功 128 / 空结果 7 / 失败 15（5 组三连失败：22:13、22:50、06:48、07:59、08:03）。每组三接口同秒全挂、下一张图立即恢复——离散整组失败，非持续。
- `src/bridge.js:10951` DESCRIBE_CANDIDATES 顺序 fallback（dashscope qwen3-vl-plus → apapi deepseek-v4.1-flash → apaisub gpt-6.1-sol）；dashscope 恒 400、apapi/apaisub 恒 403（请求被拒非超时）。疑似同 key 频控 + 图过大/格式触发上游拒收。05:00 后未再出现，观察项。
