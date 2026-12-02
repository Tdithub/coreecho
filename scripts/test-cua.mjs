// CUA（电脑操作）测试：纯函数段（PNG 编码、组合键解析）无条件跑；
// 只读桌面能力（显示器/截图/窗口/鼠标位置）在无桌面会话时容错跳过，不判失败。
import assert from 'node:assert';
import zlib from 'node:zlib';
import * as cua from '../plugins/coreecho-plus/lib/cua/index.js';
import * as win32 from '../plugins/coreecho-plus/lib/cua/win32.js';

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`✅ ${name}`); }
  catch (error) { failures++; console.error(`❌ ${name}: ${error?.message ?? error}`); }
}

// —— 纯函数：PNG 编码 ——
check('encodePng 输出合法 PNG（magic/IHDR 尺寸/IDAT/IEND）', () => {
  const w = 3, h = 2;
  const bgra = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { bgra[i * 4] = 255; bgra[i * 4 + 1] = 0; bgra[i * 4 + 2] = 0; bgra[i * 4 + 3] = 255; } // 全红
  const png = cua.encodePng(w, h, bgra);
  assert.deepStrictEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG magic');
  assert.strictEqual(png.toString('ascii', 12, 16), 'IHDR', 'IHDR 块');
  assert.strictEqual(png.readUInt32BE(16), w, 'IHDR width');
  assert.strictEqual(png.readUInt32BE(20), h, 'IHDR height');
  assert.strictEqual(png.toString('ascii', 37, 41), 'IDAT', 'IDAT 块');
  assert.strictEqual(png.toString('ascii', png.length - 8, png.length - 4), 'IEND', 'IEND 块');
});

check('encodePng 完成 BGRA→RGBA 转换（首像素红↔蓝互换）', () => {
  // 首像素 BGRA = [10, 20, 30, 255]（B=10,G=20,R=30）→ PNG RGBA 应为 [30, 20, 10, 255]
  const bgra = Buffer.from([10, 20, 30, 255, 0, 0, 0, 255]);
  const png = cua.encodePng(2, 1, bgra);
  // 找到 IDAT 的 data 长度并解回 raw，验证 filter + RGBA 顺序。
  const len = png.readUInt32BE(33);
  const idatData = png.subarray(41, 41 + len);
  const raw = zlib.inflateSync(idatData);
  assert.strictEqual(raw[0], 0, 'filter byte 0');
  assert.deepStrictEqual([...raw.subarray(1, 5)], [30, 20, 10, 255], 'RGBA 顺序');
});

// —— 纯函数：组合键解析 ——
check('parseCombo 解析 ctrl+s / alt+f4 / enter，未知键报错', () => {
  const ctrlS = win32.parseCombo('ctrl+s');
  assert.strictEqual(ctrlS.length, 2, 'ctrl+s = 2 键');
  assert.strictEqual(ctrlS[0].vk, 0x11, 'ctrl VK');
  assert.strictEqual(ctrlS[1].vk, 0x53, 's VK');
  const altF4 = win32.parseCombo('alt+f4');
  assert.strictEqual(altF4[1].vk, 0x73, 'f4 VK');
  const enter = win32.parseCombo('enter');
  assert.strictEqual(enter.length, 1, 'enter = 1 键');
  assert.throws(() => win32.parseCombo('不存在的键'), /未知按键/, '未知键应报错');
  assert.throws(() => win32.parseCombo(''), /组合键为空/, '空组合应报错');
});

// —— 只读桌面能力（无桌面会话容错跳过）——
function hasDesktop() {
  try { return win32.displays().length > 0; } catch { return false; }
}

if (hasDesktop()) {
  check('displays 返回至少一个显示器', () => {
    const ds = win32.displays();
    assert.ok(ds.length >= 1, '至少 1 个显示器');
    for (const d of ds) {
      assert.strictEqual(typeof d.x, 'number');
      assert.strictEqual(typeof d.y, 'number');
      assert.ok(d.width > 0 && d.height > 0, '分辨率为正');
      assert.strictEqual(typeof d.primary, 'boolean');
    }
  });

  check('captureRegion 截图 16×16 成功', () => {
    const d = win32.displays()[0];
    const cap = win32.captureRegion(d.x, d.y, 16, 16);
    assert.strictEqual(cap.width, 16);
    assert.strictEqual(cap.height, 16);
    assert.strictEqual(cap.bgra.length, 16 * 16 * 4, 'BGRA 4 字节/像素');
    const png = cua.encodePng(cap.width, cap.height, cap.bgra);
    // 不断言 png.length 的下限：截图区域若是纯色（例如纯色壁纸、纯色窗口），
    // 压缩后的 PNG 可以只有几十字节，用「> 100」判非空会随桌面内容随机变红。
    // 这里改断言 PNG 结构合法 + 解码回的原始像素行数/字节数正确，与截图内容无关。
    assert.deepStrictEqual(
      [...png.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      'PNG magic',
    );
    assert.strictEqual(png.toString('ascii', 12, 16), 'IHDR', 'IHDR 块');
    assert.strictEqual(png.readUInt32BE(16), 16, 'IHDR width');
    assert.strictEqual(png.readUInt32BE(20), 16, 'IHDR height');
    const idatLen = png.readUInt32BE(33);
    const raw = zlib.inflateSync(png.subarray(41, 41 + idatLen));
    assert.strictEqual(raw.length, 16 * (1 + 16 * 4), '解码后 = 16 行 × (filter + 16 像素 RGBA)');
  });

  check('listWindows 返回窗口（含 handle/title/process）', () => {
    const ws = win32.listWindows();
    assert.ok(ws.length >= 1, '至少 1 个窗口');
    for (const w of ws) {
      assert.strictEqual(typeof w.handle, 'string', 'handle 是字符串');
      assert.strictEqual(typeof w.title, 'string');
      assert.strictEqual(typeof w.process, 'string', 'process 是字符串');
      assert.strictEqual(typeof w.foreground, 'boolean');
    }
  });

  check('cursorPos 返回数字坐标', () => {
    const p = win32.cursorPos();
    assert.strictEqual(typeof p.x, 'number');
    assert.strictEqual(typeof p.y, 'number');
  });
} else {
  console.log('ℹ️ 无桌面会话，跳过显示器/截图/窗口/鼠标的只读实测');
}

console.log(failures === 0 ? '\nCUA 测试通过' : `\n${failures} 项失败`);
process.exitCode = failures ? 1 : 0;
