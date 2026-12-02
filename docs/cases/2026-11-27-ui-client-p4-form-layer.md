# P4 设置页表单层：脏判定精确化 + JSON 硬失败 + 长任务超时可见

> 用户请求：m02254「跑」（承接 m00002「将 coreecho ui 前端进行重构」，方案 `docs/UI-CLIENT-REFACTOR-PLAN.md` §P4）
> 前一步：P3 页签数据表（提交 `9f81ff7`）
> 本阶段三个提交：`7140965`（P4a）、`1c2c9b1`（P4b）、P4c 见下方发布交接块

## 一、现象

三条都是「用户看得见、但看不明白」的问题，全部来自 `docs/guides/UI-AND-CONSOLE.md` §四 的清单：

1. **#13 脏判定误报**：什么都没改，底部也一直显示「● 有改动还没保存」；点「撤销改动」也没用。反过来的情况同样存在——改了一个字段但保存后仍显示有改动。
2. **#5 JSON 静默失败**：`unified` 一类 JSON 字段里手写错一个逗号，输入框下面出现红字，但**「保存」按钮照样能点**。点下去配置写的是**上一份合法值**，用户刚敲的内容静默消失，且没有任何提示说明「你这次的输入没进去」。
3. **#14 长任务静默超时**：语音包安装（依赖阶段可能几十分钟）轮询 240 次 × 1.5s = **6 分钟**后退出循环，但界面仍停在「⏳ 还在安装…」，进度条定格。用户以为还在装，实际早已不再轮询。

## 二、环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows 11 / Node v24.12.0 |
| 仓库 | `C:\Users\Muxi\coreecho`，本阶段工作树 `C:\Users\Muxi\coreecho-ui-client-refactor` |
| 分支 | `refactor/tab-registry`，基线 `9f81ff7`（P3 提交） |
| 备份 | `_backups/`（`.gitignore:71` 忽略），阶段内未做整目录备份——本次改动逐条可回滚，且提交前状态在 `9f81ff7` |
| 闸门 | `npm run build:client` / `test:client-render` / `test-client-contract` / `test-ui-contrast` / `npm run test:audit` |

## 三、根因

### #13：拿整串 JSON 当脏判据

`client-src/index.js` 原写法：

```js
const [saved, setSaved] = useState("");
// …
setSaved(JSON.stringify({ qq: r.qq ?? {}, bili: r.bili ?? {}, unified: r.unified ?? {} }));  // loadConfig / save 成功时
const dirty = qq && bili && unified && (JSON.stringify({ qq, bili, unified }) !== saved || biliToQqToggle !== null);
```

问题在于**比较的对象是「服务端回写的整份配置」和「当前草稿的整份配置」**：

- 服务端 `POST /config` 会回写归一化后的配置（补默认值、数字/字符串互转、键序重排）。回写结果与原草稿**逐字节不同但语义相同** → `dirty` 永久为真。
- 反过来，视图里没被渲染到的键（服务端新增的默认值）也会参与比较，与用户意图无关。

`docs/guides/UI-AND-CONSOLE.md:618` 已经把这条记为历史遗留问题（原文：「整串 `JSON.stringify` 比较（`client.js:4170`），服务端回写只要键序或数字格式有差异就会一直显示「有改动还没保存」；没有字段级回滚」）。

### #5：JSON 解析失败只做了「显示红字」

`client-src/components.js` 的 `JsonCell` 原写法：

```js
onChange: (e) => {
  const next = e.target.value;
  setText(next);
  try { onChange(JSON.parse(next)); setErr(""); }
  catch (error) { setErr("JSON 语法错误：" + error.message); }
}
```

`onChange`（真正写草稿的那个回调）**只在解析成功时被调用**。解析失败时草稿里保留的是旧值，`err` 只是本地 state，**保存路径完全不知道有字段处于非法状态**。于是「保存」成功、提示「✓ 已保存」、用户以为改好了。

### #14：轮询超时后没人告诉用户

`client-src/tabs/VoiceTab.js`：

```js
const poll = useCallback(async (id, tries = 240) => {
  for (let i = 0; i < tries; i += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    // …成功/失败则提前 return "ok" / "failed"
  }
  return "timeout";      // ← 6 分钟后走到这里
}, []);

// 调用侧
const done = await poll(id);
setMsg({ [id]: /* ok */ … : done === "failed" ? "✗ 安装失败…" : "⏳ 还在安装（依赖阶段可能要几十分钟）；卡住可以点「取消安装」再来" });
```

`timeout` 被当成「还在装」处理。同时 `useEffect` 里的 `setInterval(load, 1500)` 也只在 `p.import` 活跃时才跑，与 `install` 无关——所以超时后连进度都不会再刷新。

## 四、完整逻辑

### 链路（三个问题的位置）

```
用户输入 → Field/JsonCell → onChange → setQqPath/setBiliPath/setUnifiedPath → 草稿 state
                                                        ↓
                                            dirty 判定 → 页脚文案 / 保存按钮 disabled
                                                        ↓
                                             save() → POST /token-budget(已删) → POST /config
```

三条修复分别落在：`dirty` 判据（P4a）、`JsonCell → Context → save 守卫`（P4b）、`poll 返回值 → 界面状态`（P4c）。

### P4a 机制：字段级 touched 集合

不再比较整串 JSON，而是**记录「用户动过哪些字段路径」**：

```js
const [touched, setTouched] = useState(() => new Set());
const markTouched = (path) => {
  const key = Array.isArray(path) ? path.join(".") : String(path);
  setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
};
// 三个 setter 都先 markTouched(path)
const setQqPath = (path, value) => { markTouched(path); setQq(/* … */); };
const dirty = !!(qq && bili && unified && (touched.size > 0 || biliToQqToggle !== null));
```

清空点三处：`loadConfig` 成功、`save` 成功、`reset`。`saved` 仍然保留——它还有两个用途：`reset` 时还原草稿、`save` 里判断 rollover 开关「从关到开」的基线。只是不再参与 `dirty`。

页脚文案也跟着变：「● 已改 N 处，还没保存（改了不点保存 = 没生效）」，让用户知道到底改了几处。

**为什么不用「拿草稿和基线做深比较（逐叶子键）」**：那要求归一化两侧的键序与数值格式，而归一化逻辑在服务端（`store.js`），客户端复制一份必然漂移。touched 是**意图**，不是**差异**——用户没动过就是没改，与服务端回写成什么样无关。代价：程序性改动（比如某个按钮批量改多个键）需要显式调 setter 才被记为脏，这一点本代码库成立（所有写草稿的地方都走三个 setter）。

### P4b 机制：把「非法」上报给保存路径

`JsonCell` 通过 SettingsCtx 上报：

```js
const { markInvalid } = useSettings() ?? {};
// 解析失败
setErr(`⚠️ JSON 语法错误（code: invalid.json-syntax）：${error.message}。修好之前不能保存。`);
markInvalid?.(fieldKey, { code: "invalid.json-syntax", message: error.message });
// 解析成功 / 外部 value 变回合法 / 组件卸载
markInvalid?.(fieldKey, null);
```

`fieldKey` 由 `FieldGroups` 生成：`` `${active.group}#${f.path.join(".")}` ``——要能区分「哪个组的哪个 JSON 字段」，否则两个字段轮流报错会互相清标记。

壳里维护 `invalidFields`（对象，key=fieldKey）：

```js
const markInvalid = (key, info) => setInvalidFields((prev) => {
  if (!info) { if (!(key in prev)) return prev; const next = { ...prev }; delete next[key]; return next; }
  if (prev[key] && prev[key].code === info.code && prev[key].message === info.message) return prev;  // 幂等，避免无限重渲染
  return { ...prev, [key]: info };
});
```

`save()` 开头守卫：

```js
const invalidKeys = Object.keys(invalidFields);
if (invalidKeys.length) {
  const first = invalidFields[invalidKeys[0]];
  setErr(`无法保存：有 ${invalidKeys.length} 个 JSON 字段语法错误（code: ${first.code}；hint: 先把标红的 JSON 改对，或点「重新读取」还原）`);
  notify("✗ 已阻止保存：JSON 语法错误");
  return;
}
```

配套：两个保存按钮 `disabled` 加 `Object.keys(invalidFields).length > 0`（title 提示先改对）；页身显示拦截横幅；`dirty` 也算脏（否则按钮明明因非法而禁用、页脚却说「已保存」，自相矛盾）；`loadConfig`/`save` 成功/`reset` 三处清空。

**为什么用 Context 而不是让 JsonCell 直接抛**：渲染期抛错会整页崩；`onChange` 里抛错会被 React 事件系统吞掉成 console 噪音。上报到壳里是唯一能在「保存」那一刻拦住的地方。

### P4c 机制：超时升级为显式失败

`poll` 的 `"timeout"` 不再被当作「还在装」：

```js
const [installTimeout, setInstallTimeout] = useState({});
// act() 里
const done = await poll(id);
if (done === "timeout") setInstallTimeout((t) => ({ ...t, [id]: { code: "voice.install-timeout", at: Date.now() } }));
// msg 三元的最后一支改成
"✗ 安装超时（code: voice.install-timeout）：6 分钟没有进展，可点「重试安装」或「取消安装」后重来"
```

包卡片里渲染横幅 + 重试按钮：

```js
installTimeout[p.id]
  ? h("div", { className: "qbw-err" },
      `✗ 安装超时（code: ${installTimeout[p.id].code}；hint: 进度条 6 分钟没进展，多半是依赖下载卡住 —— 先「取消安装」再重试，或换镜像源）`,
      h("div", null, h(Btn, { onClick: () => act(p.id, "install") }, "重试安装")))
  : null
```

`load()` 每次刷新会顺手清掉**已不再安装/已完成/已失败**的包的标记（用户重试成功或取消后横幅自动消失），`act()` 开头也清该 id——避免点了重试还挂着上一次的超时横幅。

**为什么是 6 分钟而不是更长**：240×1.5s 是既有常量，本次不调（改时长属于行为调整，需单独评估）。依赖阶段确实可能几十分钟，但那是「有进展」；`poll` 只在 6 分钟内**一次都没成功拿到 packs** 时才超时——真正的长安装会因 `load()` 的 1.5s 轮询持续刷新进度条。所以 6 分钟无响应的语义是「轮询本身挂了」或「后端卡死」，报失败是对的。

### 爆炸半径

| 改动 | 影响面 | 风险 |
| --- | --- | --- |
| `dirty` 判据 | 只影响页脚文案与两个保存按钮的 `disabled`；`save()` 本身的 payload 未变 | 低。最坏情况是按钮该亮没亮——用户点「重新读取」可恢复 |
| `JsonCell` 上报 | 影响所有 `kind: "json"` 字段的保存能力（本代码库里只有 Field 的 json 分支） | 中。守卫出错会**完全挡住保存**，故留了「重新读取」逃生口 |
| 安装超时横幅 | 只在 VoiceTab 的包卡片里 | 低。纯增量渲染 |

**没有改**：`save()` 的请求体、`/config` 的归一化、服务端 `store.js`、`api()` 地址、任何 `qbw-*` 类名。

## 五、修法

### 文件改动

| 文件 | 改动 |
| --- | --- |
| `plugins/coreecho/client-src/index.js` | 加 `touched`/`markInvalid`/`invalidFields` state；三个 setter 记 touched；`dirty` 改字段级；save 加拦截守卫；三处清空；ctx 加 `invalidFields`/`markInvalid`/`dirtyCount`；页脚文案；页身拦截横幅；两个保存按钮 disabled/title |
| `plugins/coreecho/client-src/components.js` | `Field` 加 `fieldKey` 透传；`JsonCell` 加 `fieldKey` prop + `useSettings().markInvalid` + 卸载清理 + 错误文案带 code |
| `plugins/coreecho/client-src/tabs/VoiceTab.js` | `installTimeout` state；`poll` 超时登记；`act` 清理与重试；`load` 自动清理；包卡片超时横幅 + 重试按钮 |
| `plugins/coreecho/lib/client.js` | esbuild 重建产物 |
| `plugins/coreecho/scripts/test-client-contract.mjs` | P4a 4 条断言、P4b 3 条断言、P4c 3 条断言 |

### 新增断言（钉住失败路径的 `code`/`hint`）

```js
// P4a
assert.ok(source.includes("const dirty = !!(qq && bili && unified && (touched.size > 0 || biliToQqToggle !== null || Object.keys(invalidFields).length > 0))"), …);
assert.ok(!source.includes("JSON.stringify({ qq, bili, unified }) !== saved"), …);
// P4b
assert.ok(source.includes('markInvalid?.(fieldKey, { code: "invalid.json-syntax"'), …);
assert.ok(source.includes("if (invalidKeys.length)") && source.includes("已阻止保存"), …);
assert.ok(source.includes("code: ${first.code}") && source.includes("hint: 先把标红的 JSON 改对"), …);
// P4c
assert.ok(source.includes('code: "voice.install-timeout"'), …);
assert.ok(source.includes("重试安装"), …);
assert.ok(!source.includes("⏳ 还在安装"), …);   // 禁止把超时糊过去
```

## 六、验证

| 闸门 | 结果 |
| --- | --- |
| `npm run build:client` | 602.x kb，无 import 警告 |
| `npm run test:client-render` | `client render smoke OK（13 个组件，11 个页面模块）` |
| `node plugins/coreecho/scripts/test-client-contract.mjs` | `client contract tests OK` |
| `node plugins/coreecho/scripts/test-ui-contrast.mjs` | `✅ 界面可见性检查通过` |
| `node scripts/test-eol-policy.mjs` | `eol-policy: 8 passed` |
| `npm run test:audit` | 相对 main 基线新增失败 0（见发布交接块的具体数字） |

**没验证到的部分**：真浏览器里的人肉点击（真 Edge CDP 的 `ui:tabs`/`ui:audit` 未跑——需要图形桌面）。具体未验的三条：① 服务端故意回写不同键序时页脚是否真的不再误报；② JSON 非法时按钮置灰的视觉效果；③ 真等 6 分钟看超时横幅出现。三条都只是「常量/条件已在代码与断言行里钉住」，不是端到端证明。

## 七、遗留

1. **字段级撤销**（方案 §P4 原话「支持字段级撤销」）：本阶段只做了字段级**脏判定**，撤销仍是整体回滚（`reset()` 用 `saved` 还原三份草稿）。字段级撤销需要维护每字段的基线快照，比 touched 集合重得多，留到 P5 之后再评估——当前收益不高（用户要么全撤销、要么重新读取）。
2. **超时时长可配**：240×1.5s 是硬编码。若实测发现依赖阶段经常 6 分钟无响应（后端 `packs` 接口卡住），需调大或改成「最近一次成功响应距今多久」。
3. **`saved` 可进一步瘦身**：现在还兼「reset 还原 + rollover 基线」两职，P5 样式收敛后可以拆成 `baseline`（对象）与 `rolloverWasOn`（布尔）。

## 八、发布交接块

```
分支：refactor/tab-registry（基线 9f81ff7 = P3 提交）
提交：7140965 refactor(client): 设置页脏判定改为字段级（P4a）
      1c2c9b1 fix(client): JSON 字段语法错误时拦截保存并给 code/hint（P4b）
      d81be48 fix(client): 语音包安装轮询超时改为显式失败并给重试（P4c）
      80d4a3f docs(cases): P4 表单层案例与索引
      8257fda docs(cases): P4 案例补齐提交清单与审计口径
      bc975b3 / e544233 chore(release): 重新生成 release/install-manifest.json（1012 files）
产物：plugins/coreecho/lib/client.js 已重建（build:client 无警告）
回滚：git revert 上述提交；或 git checkout 9f81ff7 -- plugins/coreecho/client-src plugins/coreecho/lib/client.js
      （阶段内没有整目录备份，因为 9f81ff7 本身就是完整可回退点）
闸门：4 个 client 门禁全绿 + eol-policy 8 passed + test-release-manifest ✅
审计：最终 test:audit = **159/180，21 个 FAILED，与 main 基线逐名一致、新增失败 0**（脚本总数 180 不变）
      ——中间一次 158/180 是「提交带了代码却没带清单」的暂态，清单重生成后消失
      （教训：manifest 必须在最后一个代码/文档提交之后再生成，否则它列的是旧哈希）
不碰：版本号、release/install-manifest.json（发布环节统一重生成）、api 地址、qbw-* 类名
需要人工确认：真浏览器点一遍三条失败路径（见「没验证到的部分」）
```
