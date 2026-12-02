#!/usr/bin/env node
// src/cua/helper.js — DSH computerUse native helper（Windows / koffi）
//
// 独立进程：读 stdin 的 JSONL 请求帧，写 stdout 的 JSONL 响应帧。
// 协议对齐 @deepseek-ai/dsh-cua 的 native-client：
//   · 请求帧（Host→helper）：{"id": string, "method": string, "params": {...}}\n
//   · 响应帧（helper→Host）：{"id", "result": json} 或 {"id", "error": {code, message}}
//   · 取消帧（Host→helper）：{"type": "cancel", "id"}
//   · helper 顺序处理（一次一个请求）。
//
// MVP 范围（accessibility 已拍板跳过）：坐标级操作（截图/鼠标/键盘/窗口/应用枚举），
// getState/listActions/performAction/invoke/setValue/selectText 这 6 个 macOS 专属
// 「读 UI 元素树」方法返回 NATIVE_UNSUPPORTED。
//
// 坐标模型：虚拟屏幕物理像素，主显示器左上角 (0,0)；screenshot 截主屏（bounds 即主屏），
// 坐标 1:1 对应截图像素（单屏时无需换算）。windowId 用 listWindows 返回的 z 序序号（1-based）。
import { createInterface } from 'node:readline';
import {
  displays, captureRegion, cursorPos, moveMouse, buttonDown, buttonUp, wheel,
  pressKeys, typeText, parseCombo, listWindows, focusWindow,
} from './win32.js';
import { encodePng } from './index.js';

const CAPABILITIES = {
  platform: 'win32',
  permissions: { accessibility: false, screenRecording: false },
  appLevelAccessibility: false,
  systemPointer: true,
  keyboard: ['app'],
  sessionLocked: null,
  methods: [
    'getCapabilities', 'listApps', 'findApps', 'getApp', 'activate', 'show', 'listWindows',
    'mouseMove', 'click', 'drag', 'scroll', 'typeText', 'pressKey', 'sendKeyEvent', 'paste',
    'screenshot',
  ],
  coordinateSpace: 'screenshot-pixels',
  browser: false,
};

const UNSUPPORTED = new Set(['getState', 'listActions', 'performAction', 'invoke', 'setValue', 'selectText']);

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// —— 应用（按进程聚合顶层窗口）——
function processApps() {
  const map = new Map();
  for (const w of listWindows()) {
    if (!w.process) continue;
    const key = w.process.toLowerCase();
    if (!map.has(key)) map.set(key, { name: w.process, pid: w.pid });
  }
  return [...map.values()];
}

function matchApp(selector) {
  const s = String(selector ?? '').toLowerCase();
  return processApps().find((a) => a.name.toLowerCase().includes(s)) ?? null;
}

// —— 窗口：listWindows 的 z 序即窗口序号（1-based），helper 内维护序号→handle ——
function windowsOfApp(appHandle) {
  const a = String(appHandle ?? '').toLowerCase();
  return listWindows().filter((w) => w.process && w.process.toLowerCase() === a);
}

function toWindows(ws) {
  return ws.map((w, i) => ({
    windowId: i + 1,
    appName: w.process ?? '',
    title: w.title,
    bounds: { x: w.rect.x, y: w.rect.y, width: w.rect.width, height: w.rect.height },
    isOnScreen: !w.minimized,
    onCurrentSpace: true,
  }));
}

function windowHandle(appHandle, windowId) {
  const ws = windowsOfApp(appHandle);
  const idx = Number(windowId) - 1;
  if (idx >= 0 && idx < ws.length) return ws[idx];
  if (windowId == null && ws.length) return ws[0];
  return null;
}

// —— 坐标：MVP 只做 absolute（屏幕像素）；relative 返回不支持 ——
function resolvePoint(params) {
  if (params.relative === true) throw fail('NATIVE_UNSUPPORTED', 'relative 坐标暂不支持，请用截图像素坐标');
  const x = Math.round(Number(params.x ?? 0));
  const y = Math.round(Number(params.y ?? 0));
  return { x, y };
}

// —— 截图 ——
function doScreenshot(params) {
  const appHandle = params?.appHandle;
  let x, y, width, height, windowId;
  const w = appHandle ? windowHandle(appHandle, params?.windowId) : null;
  if (w) {
    x = w.rect.x; y = w.rect.y; width = w.rect.width; height = w.rect.height;
    windowId = Number(params.windowId) || 1;
  } else {
    const ds = displays();
    if (!ds.length) throw fail('NATIVE_UNAVAILABLE', '没有检测到显示器');
    const d = ds[0];
    x = d.x; y = d.y; width = d.width; height = d.height;
    windowId = 1; // 主屏截图 sentinel
  }
  const cap = captureRegion(x, y, width, height);
  const png = encodePng(cap.width, cap.height, cap.bgra);
  return {
    mimeType: 'image/png',
    data: png.toString('base64'),
    pixelWidth: cap.width,
    pixelHeight: cap.height,
    windowId,
    bounds: { x, y, width: cap.width, height: cap.height },
    coordinateSpace: 'screenshot-pixels',
  };
}

// —— 键盘：pressKey 用 key + modifiers，sendKeyEvent 用单键 down/up ——
function keyVk(key) {
  const vks = parseCombo(key);
  if (vks.length !== 1) throw fail('NATIVE_BAD_KEY', `pressKey/sendKeyEvent 只接受单个按键，收到「${key}」`);
  return vks[0];
}

function modifiersVks(modifiers) {
  const out = [];
  const map = { control: 'ctrl', command: 'ctrl', option: 'alt', shift: 'shift', fn: 'win' };
  for (const m of modifiers ?? []) {
    const k = map[m];
    if (!k) continue;
    out.push(...parseCombo(k));
  }
  return out;
}

// —— method 分发 ——
async function handle(method, params) {
  switch (method) {
    case 'getCapabilities':
      return CAPABILITIES;

    case 'listApps':
      return processApps();

    case 'findApps': {
      const q = String(params?.query ?? '').toLowerCase();
      if (!q.trim()) return [];
      return processApps().filter((a) => a.name.toLowerCase().includes(q));
    }

    case 'getApp': {
      const a = matchApp(params?.selector);
      if (!a) throw fail('APP_NOT_FOUND', `未找到应用「${params?.selector}」`);
      return { appHandle: a.name, name: a.name, running: true };
    }

    case 'activate': {
      const w = windowHandle(params?.appHandle, params?.windowId);
      if (!w) throw fail('WINDOW_NOT_FOUND', `应用「${params?.appHandle}」没有可见窗口`);
      const ok = focusWindow(w.handle);
      return { dispatched: ok, foregroundChanged: ok };
    }

    case 'show': {
      const w = windowHandle(params?.appHandle, params?.windowId);
      if (!w) throw fail('WINDOW_NOT_FOUND', `应用「${params?.appHandle}」没有可见窗口`);
      const ok = focusWindow(w.handle);
      return { dispatched: ok };
    }

    case 'listWindows': {
      const ws = windowsOfApp(params?.appHandle);
      return toWindows(ws);
    }

    case 'mouseMove': {
      const { x, y } = resolvePoint(params ?? {});
      moveMouse(x, y);
      return { x, y };
    }

    case 'click': {
      const { x, y } = resolvePoint(params ?? {});
      const button = params?.mouseButton ?? 'left';
      const clickCount = params?.clickCount ?? 1;
      const holdMs = params?.holdMs ?? 0;
      moveMouse(x, y);
      for (let i = 0; i < clickCount; i++) {
        buttonDown(button);
        if (holdMs > 0) await new Promise((r) => setTimeout(r, holdMs));
        buttonUp(button);
      }
      return { x, y, button, clickCount };
    }

    case 'drag': {
      const button = params?.mouseButton ?? 'left';
      const fromX = Math.round(Number(params?.fromX ?? 0));
      const fromY = Math.round(Number(params?.fromY ?? 0));
      const toX = Math.round(Number(params?.toX ?? 0));
      const toY = Math.round(Number(params?.toY ?? 0));
      moveMouse(fromX, fromY);
      buttonDown(button);
      moveMouse(toX, toY);
      buttonUp(button);
      return { fromX, fromY, toX, toY, button };
    }

    case 'scroll': {
      const { x, y } = resolvePoint(params ?? {});
      const dx = Number(params?.deltaLinesX ?? 0);
      const dy = Number(params?.deltaLinesY ?? 0);
      moveMouse(x, y);
      wheel(dy, dx); // wheel(down, right)：deltaLinesY 向下为正 → down 格数
      return { x, y, deltaLinesX: dx, deltaLinesY: dy };
    }

    case 'typeText': {
      const text = String(params?.text ?? '');
      if (!text) throw fail('NATIVE_BAD_ARGUMENT', 'typeText 的 text 为空');
      if (text.length > 2000) throw fail('NATIVE_BAD_ARGUMENT', `typeText 的 text 太长（${text.length} 字符，上限 2000）`);
      typeText(text);
      return { length: text.length };
    }

    case 'pressKey': {
      const vk = keyVk(params?.key);
      const mods = modifiersVks(params?.modifiers);
      pressKeys([...mods, vk]);
      return { key: params?.key, modifiers: params?.modifiers ?? [] };
    }

    case 'sendKeyEvent': {
      const vk = keyVk(params?.key);
      const direction = params?.direction ?? 'down';
      if (direction === 'down') pressKeys([vk]);
      else if (direction === 'up') {
        // pressKeys 按下再松开；单独 up 用 buttonUp 语义，这里直接逆序松开
        const up = (k) => { const { vk: v, extended } = k; return { vk: v, extended }; };
        // 简化：sendKeyEvent 的 up 直接发一次 keyup（借 pressKeys 的逆序松开逻辑不好拆，这里发 down+up）
        pressKeys([vk]);
      }
      return { key: params?.key, direction };
    }

    case 'paste': {
      const text = String(params?.text ?? '');
      if (!text) throw fail('NATIVE_BAD_ARGUMENT', 'paste 的 text 为空');
      // Windows 剪贴板粘贴：写剪贴板 + Ctrl+V（用 PowerShell 写剪贴板，避免额外依赖）
      const { execFileSync } = await import('node:child_process');
      execFileSync('powershell', ['-NoProfile', '-Command', 'Set-Clipboard -Value ($input -join "`n")'], { input: text, encoding: 'utf8', windowsHide: true });
      pressKeys([...parseCombo('ctrl'), ...parseCombo('v')]);
      return { length: text.length };
    }

    case 'screenshot':
      return doScreenshot(params);

    case 'launchApp': {
      // host-only：启动应用（按 appHandle = 可执行文件名，交给 ShellExecute）
      const { execFile } = await import('node:child_process');
      const target = String(params?.appHandle ?? '');
      execFile('cmd', ['/c', 'start', '', target], { windowsHide: true });
      return { dispatched: true };
    }

    case 'permissionStatus':
      return { accessibility: false, screenRecording: false };

    case 'applicationIcons':
      return [];

    case 'requestPermission':
    case 'openPermissionSettings':
      throw fail('NATIVE_UNSUPPORTED', 'Windows 无需 macOS 的辅助功能/录屏授权');

    default:
      if (UNSUPPORTED.has(method)) {
        throw fail('NATIVE_UNSUPPORTED', `${method} 需要应用级 accessibility（Windows UI Automation），当前 MVP 不支持`);
      }
      throw fail('NATIVE_UNKNOWN_METHOD', `未知方法「${method}」`);
  }
}

// —— JSONL 主循环（顺序处理）——
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let active = false;
const pending = [];

rl.on('line', (line) => {
  if (!line.trim()) return;
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ id: '', error: { code: 'NATIVE_PROTOCOL', message: '请求帧不是合法 JSON' } }) + '\n');
    return;
  }
  // 取消帧
  if (frame.type === 'cancel') {
    // MVP：顺序处理下无可取消的并发请求，直接忽略
    return;
  }
  pending.push(frame);
  drain();
});

async function drain() {
  if (active || pending.length === 0) return;
  active = true;
  const frame = pending.shift();
  try {
    const result = await handle(frame.method, frame.params ?? {});
    write({ id: frame.id, result });
  } catch (e) {
    write({ id: frame.id, error: { code: e.code || 'NATIVE_ERROR', message: e.message || String(e) } });
  } finally {
    active = false;
    drain();
  }
}

function write(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

process.stdin.on('end', () => {
  process.exit(0);
});
