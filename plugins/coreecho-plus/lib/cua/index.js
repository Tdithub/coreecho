// src/cua/index.js — CUA 工具层：把 MCP 工具的入参映射到 win32 调用，截图编码成 PNG。
//
// 坐标模型（供 MCP 工具描述引用）：
//   · 所有坐标都是「虚拟屏幕物理像素」，主显示器左上角为 (0,0)。
//   · cua_screenshot 返回的图片是 1:1 原始像素，图内 (px,py) 对应的屏幕坐标 =
//     (screenshot.originX + px, screenshot.originY + py)。
//   · 单显示器时 originX/originY 恒为 0，图内坐标 = 屏幕坐标，无需换算。
import zlib from 'node:zlib';
import * as win32 from './win32.js';

// ===== PNG 编码（BGRA → RGBA → PNG，无外部依赖）=====
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** 把 BGRA 像素编码成 PNG（RGBA，8bit，无交错）。 */
export function encodePng(width, height, bgra) {
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    rgba[o] = bgra[o + 2];
    rgba[o + 1] = bgra[o + 1];
    rgba[o + 2] = bgra[o];
    rgba[o + 3] = bgra[o + 3];
  }
  // 每行前加 filter byte 0
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

// ===== 工具 handler =====

/** 截屏：截指定显示器（默认主屏），或截虚拟屏幕的指定区域。 */
export function screenshot({ displayIndex = 0, region = null } = {}) {
  const ds = win32.displays();
  if (!ds.length) throw new Error('没有检测到显示器');
  let x, y, width, height;
  if (region) {
    const rx = Math.round(Number(region.x ?? 0));
    const ry = Math.round(Number(region.y ?? 0));
    const rw = Math.round(Number(region.width ?? 0));
    const rh = Math.round(Number(region.height ?? 0));
    if (!rw || !rh) throw new Error('region 需要 width 和 height');
    x = rx; y = ry; width = rw; height = rh;
  } else {
    const d = ds[Math.min(Number(displayIndex) || 0, ds.length - 1)];
    x = d.x; y = d.y; width = d.width; height = d.height;
  }
  const cap = win32.captureRegion(x, y, width, height);
  const png = encodePng(cap.width, cap.height, cap.bgra);
  return {
    image: png.toString('base64'),
    mimeType: 'image/png',
    originX: x,
    originY: y,
    width: cap.width,
    height: cap.height,
    displays: ds,
    cursor: win32.cursorPos(),
    foreground: win32.foregroundWindow(),
  };
}

export function displays() {
  return win32.displays();
}

export function windows() {
  return win32.listWindows();
}

export function click({ x, y, button = 'left', clicks = 1 } = {}) {
  win32.moveMouse(x, y);
  const b = String(button || 'left');
  const n = Math.max(1, Math.min(5, Number(clicks) || 1));
  for (let i = 0; i < n; i++) {
    win32.buttonDown(b);
    win32.buttonUp(b);
  }
  return { x: Math.round(Number(x)), y: Math.round(Number(y)), button: b, clicks: n };
}

export function move({ x, y } = {}) {
  win32.moveMouse(x, y);
  return { x: Math.round(Number(x)), y: Math.round(Number(y)) };
}

export function drag({ fromX, fromY, toX, toY, button = 'left' } = {}) {
  const b = String(button || 'left');
  win32.moveMouse(fromX, fromY);
  win32.buttonDown(b);
  win32.moveMouse(toX, toY);
  win32.buttonUp(b);
  return { fromX: Math.round(Number(fromX)), fromY: Math.round(Number(fromY)), toX: Math.round(Number(toX)), toY: Math.round(Number(toY)), button: b };
}

export function mouseDown({ button = 'left' } = {}) {
  win32.buttonDown(String(button || 'left'));
  return { button: String(button || 'left'), state: 'down' };
}

export function mouseUp({ button = 'left' } = {}) {
  win32.buttonUp(String(button || 'left'));
  return { button: String(button || 'left'), state: 'up' };
}

export function scroll({ down = 0, right = 0 } = {}) {
  win32.wheel(Number(down) || 0, Number(right) || 0);
  return { down: Number(down) || 0, right: Number(right) || 0 };
}

export function type({ text } = {}) {
  const s = String(text ?? '');
  if (!s) throw new Error('text 为空');
  if (s.length > 2000) throw new Error(`text 太长（${s.length} 字符，上限 2000）`);
  win32.typeText(s);
  return { length: s.length };
}

export function key({ combo } = {}) {
  const vks = win32.parseCombo(combo);
  win32.pressKeys(vks);
  return { combo: String(combo), keys: vks.length };
}

export function focus({ handle } = {}) {
  const ok = win32.focusWindow(String(handle ?? ''));
  return { handle: String(handle ?? ''), ok };
}
