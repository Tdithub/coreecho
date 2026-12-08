# 桥接启动 ReferenceError：接线时吞掉两行 import（补 boot smoke 回归）

- 时间：2026-12-08 15:44
- 分支：`main`
- 事故提交：`e98cd71`（3d 记忆意图接线）
- 修复文件：`src/bridge.js`、`scripts/test-bridge-boot.mjs`（新）、`scripts/test-audit.mjs`

## 一、现象

DSH 于 15:35 重启后，QQ 桥接静默失联：控制台端口 `3100` 不监听、无 `node src/bridge.js` 进程。
`~/.dsh/coreecho/bridge-supervisor.log` 只有一行「已请求启动 bridge.js（pid 48668，DSH=http://127.0.0.1:51188）」，
之后再无成功/失败记录（spawn 用了 `stdio:'ignore'`，崩溃栈被丢掉）。

`state/bridge.log` 留下误导性的尾巴：旧进程（13:04 启动、跑的是 `e98cd71` 之前的代码）在 DSH 重启时
连续三次「DSH 事件流已结束（本次收到 0 帧）」，随后被 supervisor 停掉（pid 42148），换成新进程 48668。

## 二、根因（机制）

`e98cd71` 在 import 区插入两行 memory-intent 导入时，把同一块里的两行也一起删掉了：

```diff
-import { catalogChoices, findCatalogModel, pickCatalogFallback } from './model-options.js?rev=20261208-v7';
-import { createOutbox } from './outbox.js?rev=20261208-v7';
+import { createMemoryIntentWire } from './bridge/memory-intent-wire.js?rev=20261208-v7';
+import { detectMemoryIntent } from './memory-intent.js?rev=20261208-v7';
```

`createOutbox` 在 `src/bridge.js:7467` 使用 → 启动即 `ReferenceError: createOutbox is not defined`，
`main()` 直接死掉。三件 `model-options` 导入同样在用（`5789/5876/8672`），即使躲过第一处也会在之后炸。

**为什么测试全绿**：单测都 `import` 子模块（`outbox.js`、`stage-pending.js`…），没有任何测试真正
启动 `src/bridge.js`；`node --check` 只查语法，查不出「用了但没定义」。全量审计 305/318 全绿也没用。

## 三、爆炸半径

- 进程：桥接整体不可用（QQ 收发全停），插件/DSH 不受影响；端口 3100 关闭是唯一外部信号。
- 用户数据：无写入/删除；崩溃发生在 outbox 初始化，`state/outbox.json` 未动。
- 花钱：不调模型。
- 静默程度：静默 3 —— spawn `stdio:'ignore'` + supervisor 只记「已请求启动」，没有失败行。

## 四、修法

1. 补回两行 import（rev 跟当前 `20261208-v8`）。
2. 加启动冒烟：`COREECHO_BRIDGE_BOOT_SMOKE=1` 时，`main()` 跑到 outbox 初始化即打印
   `boot-smoke-ok` 并 `exit(0)`；冒烟模式跳过实例锁（否则审计机上有真桥接在跑时会被「已有实例」挡掉）。
3. 新增 `scripts/test-bridge-boot.mjs`：真 spawn `src/bridge.js`（不连 QQ/DSH），断言
   `exit=0`、输出含 `boot-smoke-ok`、stderr 无 `ReferenceError`；挂进 `test-audit.mjs` 硬编码清单。

## 五、生效与重启

- 桥接：重启即可（本次直接以 `node src/bridge.js` 拉起，pid 45344，端口 3100 已监听）。
- 插件：无插件改动，不需要重载。
- 审计：`node scripts/test-bridge-boot.mjs` 建议进发布门禁（已进 `test:audit`）。

## 六、验证

```text
node scripts/test-bridge-boot.mjs
  ✅ 进程以 0 退出
  ✅ 跑到 outbox 初始化（boot-smoke-ok）
  ✅ stderr 无 ReferenceError
```

真机：15:40:56 启动 → 3100 监听 → SnowLuma 已连接 → `DSH 已就绪`；
15:43:05 日志出现「忽略未授权会话 group:702687519」= 事件流确实在收帧（不是 0 帧空转）。

## 七、回滚与残余

- 回滚：revert 本提交；注意**不能**只回滚 import 修复（那样桥接起不来）。
- 残余 1：`e98cd71` 的同一类「整块替换吞相邻行」风险——已用 boot smoke 覆盖启动期，但运行期
  未定义标识符仍只能靠真机日志发现。
- 残余 2：`npm run guard:check` 报 `unpatched`（app.asar 会话护栏补丁不在）。与本次失联无关，
  但按 AGENTS §4 升级后应重新安装；本次未动 app.asar。

## 发布交接块

```text
【hotfix】bridge 启动 ReferenceError（e98cd71 吞 import）
- 现象：DSH 重启后桥接起不来，QQ 静默失联；supervisor 只有「已请求启动」
- 根因：e98cd71 插入 memory-intent import 时删掉 createOutbox / model-options 两行 import
- 修复：补回 import；加 boot smoke（COREECHO_BRIDGE_BOOT_SMOKE=1）+ scripts/test-bridge-boot.mjs 进审计
- 验证：boot smoke 3 项全过；真机 3100 监听、DSH 已就绪、15:43:05 收到群消息事件
- 风险：低；只改启动期 import 与一个 env 分支，不影响任何消息语义
```
