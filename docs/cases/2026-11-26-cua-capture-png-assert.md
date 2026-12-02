# CUA 截图断言跟着桌面颜色变红：纯色区域压缩后 PNG 不到 100 字节

## 现象

`node scripts/test-audit.mjs` 里 `test-cua.mjs` 报：

```
❌ captureRegion 截图 16×16 成功: PNG 非空
```

其余 6 条 CUA 断言全绿。同一份代码、同一天，有时绿有时红。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows（2048×1152，主屏 DISPLAY1） |
| DSH 版本 | 当前 checkout |
| CoreEcho 版本 | main @ 519dd35 |
| 安装方式 | git（real 仓库 `C:\Users\Muxi\coreecho`） |
| 其它 | git 2.56.0.windows.4；桌面壁纸在左上角是纯色（实测像素 `f6a400ff`） |

## 根因

代码位置：`scripts/test-cua.mjs:71-79`

```js
const cap = win32.captureRegion(d.x, d.y, 16, 16);
const png = cua.encodePng(cap.width, cap.height, cap.bgra);
assert.ok(png.length > 100, 'PNG 非空');   // ← 问题在这
```

**问题链条**：

1. 测试截主屏左上角 `(0,0)` 起 16×16 区域。
2. 该区域是纯色（单像素值，`unique pixels = 1`）。
3. PNG 的 IDAT 用 zlib 压缩，16×16 纯色图压缩后 **只有 82 字节**（实测）。
4. 断言要求 `> 100` 字节 → 红。

**为什么这断言会随环境变**：`png.length > 100` 是「截图有内容」的**弱代理**，真实决定因素是**被截区域的颜色多样性**——有窗口/图标/文字时压缩率低（> 100），纯色壁纸或纯色窗口时压缩率极高（几十字节）。所以看到的是「同一个测试今天红明天绿」，而且和代码改动毫无关系。

**为什么之前没被发现**：这条断言从 2026-11-20 CUA 落地起就存在（`e33d49b`），一直靠桌面碰巧不是纯色才绿；2026-11-24 的 case 里也记过一次「环境 flaky test-cua」，但当时只归因于环境、没修断言本身。

## 完整逻辑

**链路**：`test-audit.mjs` → spawn `scripts/test-cua.mjs` → `win32.captureRegion(0,0,16,16)`（GDI BitBlt）→ `cua.encodePng(w,h,bgra)`（手写 PNG 编码：IHDR + 逐行 filter 0 + zlib deflate + IDAT + IEND）→ 断言。

**写侧/读侧**：只读。测试不写任何文件、不发网络、不碰生产 QQ/DSH 状态（`QQ_BRIDGE_TEST_LIVE=0`）。

**爆炸半径**：进程数 1 × 读者数 0 × 静默 0 = **0 分**。纯测试脚本，只在 `npm run test:audit` / `npm test` 里跑；不影响任何运行时行为。唯一代价是**告警噪音**——一个永远可能变红的断言会让整套 audit 结果不可信（149/180、154/180 这类数字里混着它）。

**取舍**：为什么不干脆删掉这条断言？因为「captureRegion 能真的截到图」是有价值的守门（GDI/koffi 链路坏掉时应该红）。正确做法是**换成与像素内容无关的结构断言**：

- PNG magic 8 字节必须是 `89 50 4E 47 0D 0A 1A 0A`；
- IHDR 里宽高必须是 16×16；
- 解 IDAT 回原始扫描行，长度必须 `16 × (1 + 16×4) = 1040`（每行 1 字节 filter + 16 像素 ×4 通道）。

这样「截到的是不是一张合法、尺寸正确、能解码的 16×16 PNG」被钉死，而颜色不影响结果。

**生效与重启**：改的是测试脚本，无需重启任何服务；`node scripts/test-cua.mjs` 立即生效。

## 修法

改 `scripts/test-cua.mjs` 的 `captureRegion` 断言：

- 删掉 `assert.ok(png.length > 100, 'PNG 非空')`；
- 改为校验 PNG magic + IHDR 宽高 + `zlib.inflateSync(IDAT)` 解码长度 `16 * (1 + 16*4)`；
- 加一行注释说明「为什么不能用 png.length 下限」（防止以后有人加回来）。

**为什么选这个方案**：结构断言与桌面内容正交，且在 GDI 截图链路真的坏掉时仍然会红（拿不到 16×16 BGRA → 前面的 `cap.width/height/bgra.length` 断言先红；PNG 编码坏掉 → magic/IHDR/解码断言红）。

**回滚方式**：`git revert <commit>` 即恢复旧断言（旧断言在纯色桌面下会继续 flaky，不建议回滚）。

## 验证

**自动化**：

- `node scripts/test-cua.mjs` → **7 项全绿，exit 0**（改动前稳定 exit 1，连跑 3 次均红）；
- 在**全新 worktree**（`C:\Users\Muxi\coreecho-cua-capture`，检出即 LF，验证了 `.gitattributes` 在新检出上生效）里跑同样绿；
- 改动只碰 `scripts/test-cua.mjs` 一个文件，`src/cua/*` 一字未动。

**失败路径**（改动后仍然可见的部分）：

- 无桌面会话：`hasDesktop()` 为 false 时整段只读实测跳过并打印提示（原有行为，未改）；
- 截图链路坏：`cap.width !== 16` / `cap.bgra.length !== 1024` 先红；
- 编码坏：magic / IHDR / inflate 长度断言红。

**没验证到的部分**：没有在「非纯色桌面」下回归对比（但结构断言与内容无关，理论上不会再受影响）。

## 遗留后续

- `docs/cases/README.md` 已登记本条；`docs/PITFALLS.md` 已加「别拿输出字节数当『非空』断言」条目。
- 同类隐患排查建议：全仓检索其他用 `length > N` / `byteLength > N` 当「非空」的断言（尤其截屏、编码、压缩类），后续可写一条契约测试统一禁掉。