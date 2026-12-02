// src/cua/win32.js — Windows 桌面操作底层（koffi FFI）
//
// 用 koffi 直调 Win32 API 实现：截图（GDI BitBlt + CAPTUREBLT，含分层/透明窗口）、
// SendInput 鼠标键盘、顶层窗口枚举与前台切换。全部为 Windows 平台标准 API 的组合，
// 独立实现（仅 API 声明是 Win32 平台的客观事实，与任何第三方项目无关）。
//
// 坐标约定：物理像素、虚拟屏幕坐标；主显示器左上角为 (0,0)，其左侧/上方的显示器为负。
// 模块加载时先把进程声明为 per-monitor DPI aware (v2)，因此这里任何 API 都不返回缩放值。
//
// 本模块只在桌面会话（有显示器/交互式桌面）下有意义；服务会话或无显示器环境调用会失败，
// 由上层捕获并返回错误。
import koffi from 'koffi';

const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');
const kernel32 = koffi.load('kernel32.dll');
const dwmapi = koffi.load('dwmapi.dll');

koffi.alias('HANDLE', 'void *');
koffi.alias('HWND', 'HANDLE');

// —— 结构体 ——
const POINT = koffi.struct('POINT', { x: 'long', y: 'long' });
const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const BITMAPINFOHEADER = koffi.struct('BITMAPINFOHEADER', {
  biSize: 'uint32_t', biWidth: 'int32_t', biHeight: 'int32_t', biPlanes: 'uint16_t', biBitCount: 'uint16_t',
  biCompression: 'uint32_t', biSizeImage: 'uint32_t', biXPelsPerMeter: 'int32_t', biYPelsPerMeter: 'int32_t',
  biClrUsed: 'uint32_t', biClrImportant: 'uint32_t',
});
const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'long', dy: 'long', mouseData: 'uint32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t',
});
const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', { uMsg: 'uint32_t', wParamL: 'uint16_t', wParamH: 'uint16_t' });
const INPUT = koffi.struct('INPUT', { type: 'uint32_t', u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }) });
const MONITORINFOEXW = koffi.struct('MONITORINFOEXW', {
  cbSize: 'uint32_t', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32_t', szDevice: koffi.array('char16_t', 32, 'String'),
});
const MonitorEnumProc = koffi.proto('bool __stdcall MonitorEnumProc(HANDLE monitor, HANDLE dc, void *rect, intptr_t data)');
const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(HWND hwnd, intptr_t lParam)');

// —— 函数 ——
const SetProcessDpiAwarenessContext = user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr_t value)');
const EnumDisplayMonitors = user32.func('bool __stdcall EnumDisplayMonitors(HANDLE dc, void *clip, MonitorEnumProc *cb, intptr_t data)');
const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(HANDLE monitor, _Inout_ MONITORINFOEXW *info)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)');
const GetDC = user32.func('HANDLE __stdcall GetDC(HWND hwnd)');
const ReleaseDC = user32.func('int __stdcall ReleaseDC(HWND hwnd, HANDLE dc)');
const CreateCompatibleDC = gdi32.func('HANDLE __stdcall CreateCompatibleDC(HANDLE dc)');
const CreateCompatibleBitmap = gdi32.func('HANDLE __stdcall CreateCompatibleBitmap(HANDLE dc, int w, int h)');
const SelectObject = gdi32.func('HANDLE __stdcall SelectObject(HANDLE dc, HANDLE obj)');
const DeleteObject = gdi32.func('bool __stdcall DeleteObject(HANDLE obj)');
const DeleteDC = gdi32.func('bool __stdcall DeleteDC(HANDLE dc)');
const BitBlt = gdi32.func('bool __stdcall BitBlt(HANDLE dst, int x, int y, int w, int h, HANDLE src, int sx, int sy, uint32_t rop)');
const GetDIBits = gdi32.func('int __stdcall GetDIBits(HANDLE dc, HANDLE bmp, uint32_t start, uint32_t lines, void *bits, _Inout_ BITMAPINFOHEADER *bmi, uint32_t usage)');
const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t count, INPUT *inputs, int size)');
const EnumWindows = user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(HWND hwnd)');
const IsIconic = user32.func('bool __stdcall IsIconic(HWND hwnd)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(HWND hwnd, _Out_ uint16_t *buf, int max)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(HWND hwnd, _Out_ RECT *rect)');
const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(HWND hwnd, int index)');
const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(HWND hwnd, _Out_ uint32_t *pid)');
const OpenProcess = kernel32.func('HANDLE __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(HANDLE process, uint32_t flags, _Out_ uint16_t *name, _Inout_ uint32_t *size)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(HANDLE handle)');
const GetForegroundWindow = user32.func('HWND __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND hwnd)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(HWND hwnd, int cmd)');
const BringWindowToTop = user32.func('bool __stdcall BringWindowToTop(HWND hwnd)');
const DwmGetWindowAttributeInt = dwmapi.func('long __stdcall DwmGetWindowAttribute(HWND hwnd, uint32_t attr, _Out_ int *value, uint32_t size)');
const DwmGetWindowAttributeRect = dwmapi.func('long __stdcall DwmGetWindowAttribute(HWND hwnd, uint32_t attr, _Out_ RECT *value, uint32_t size)');

// —— 常量 ——
const SRCCOPY = 0x00cc0020;
const CAPTUREBLT = 0x40000000;
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const MOUSEEVENTF = { LEFTDOWN: 0x2, LEFTUP: 0x4, RIGHTDOWN: 0x8, RIGHTUP: 0x10, MIDDLEDOWN: 0x20, MIDDLEUP: 0x40, WHEEL: 0x800, HWHEEL: 0x1000 };
const MONITORINFOF_PRIMARY = 1;
const KEYEVENTF = { EXTENDEDKEY: 0x1, KEYUP: 0x2, UNICODE: 0x4 };
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;
const SW_RESTORE = 9;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

// per-monitor DPI aware (v2)：模块加载即声明，之后所有坐标都是物理像素。
SetProcessDpiAwarenessContext(-4);

// —— 显示器 ——
export function displays() {
  const out = [];
  EnumDisplayMonitors(null, null, (monitor) => {
    const info = {
      cbSize: koffi.sizeof(MONITORINFOEXW),
      rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 },
      rcWork: { left: 0, top: 0, right: 0, bottom: 0 },
      dwFlags: 0,
      szDevice: '',
    };
    if (!GetMonitorInfoW(monitor, info)) return true;
    const r = info.rcMonitor;
    out.push({ id: info.szDevice, primary: (info.dwFlags & MONITORINFOF_PRIMARY) !== 0, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top });
    return true;
  }, 0);
  return out;
}

// —— 截图 ——
/** 截虚拟屏幕的 (x, y, width, height) 区域，返回自顶向下的 BGRA 像素。 */
export function captureRegion(x, y, width, height) {
  const screen = GetDC(null);
  if (!screen) throw new Error('GetDC 失败（无桌面会话？）');
  const mem = CreateCompatibleDC(screen);
  const bmp = CreateCompatibleBitmap(screen, width, height);
  const old = SelectObject(mem, bmp);
  try {
    if (!BitBlt(mem, 0, 0, width, height, screen, x, y, SRCCOPY | CAPTUREBLT)) throw new Error('BitBlt 失败');
    const bgra = Buffer.alloc(width * height * 4);
    const header = {
      biSize: koffi.sizeof(BITMAPINFOHEADER), biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32,
      biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0,
    };
    const lines = GetDIBits(mem, bmp, 0, height, bgra, header, 0);
    if (lines !== height) throw new Error(`GetDIBits 只读出 ${lines}/${height} 行`);
    return { width, height, bgra };
  } finally {
    SelectObject(mem, old);
    DeleteObject(bmp);
    DeleteDC(mem);
    ReleaseDC(null, screen);
  }
}

// —— 鼠标 ——
export function cursorPos() {
  const p = { x: 0, y: 0 };
  GetCursorPos(p);
  return p;
}

export function moveMouse(x, y) {
  if (!SetCursorPos(Math.round(x), Math.round(y))) throw new Error(`SetCursorPos 失败 (${Math.round(x)}, ${Math.round(y)})`);
}

const BUTTON_FLAGS = {
  left: [MOUSEEVENTF.LEFTDOWN, MOUSEEVENTF.LEFTUP],
  right: [MOUSEEVENTF.RIGHTDOWN, MOUSEEVENTF.RIGHTUP],
  middle: [MOUSEEVENTF.MIDDLEDOWN, MOUSEEVENTF.MIDDLEUP],
};

function mouseInput(dwFlags, dx = 0, dy = 0, mouseData = 0) {
  return { type: INPUT_MOUSE, u: { mi: { dx, dy, mouseData, dwFlags, time: 0, dwExtraInfo: 0 } } };
}

function send(inputs) {
  const sent = SendInput(inputs.length, inputs, koffi.sizeof(INPUT));
  if (sent !== inputs.length) throw new Error(`SendInput 只发送了 ${sent}/${inputs.length} 个事件`);
}

export function buttonDown(button) {
  const f = BUTTON_FLAGS[button];
  if (!f) throw new Error(`未知鼠标键「${button}」`);
  send([mouseInput(f[0])]);
}

export function buttonUp(button) {
  const f = BUTTON_FLAGS[button];
  if (!f) throw new Error(`未知鼠标键「${button}」`);
  send([mouseInput(f[1])]);
}

/** 滚轮：down 向下格数（正数向文档末尾）、right 向右格数；一格外 = 120。 */
export function wheel(downNotches, rightNotches) {
  const inputs = [];
  if (downNotches) inputs.push(mouseInput(MOUSEEVENTF.WHEEL, 0, 0, (-downNotches * 120) >>> 0));
  if (rightNotches) inputs.push(mouseInput(MOUSEEVENTF.HWHEEL, 0, 0, (rightNotches * 120) >>> 0));
  if (inputs.length) send(inputs);
}

// —— 键盘 ——
function keyInput(vk, up, extended) {
  return { type: INPUT_KEYBOARD, u: { ki: { wVk: vk, wScan: 0, dwFlags: (up ? KEYEVENTF.KEYUP : 0) | (extended ? KEYEVENTF.EXTENDEDKEY : 0), time: 0, dwExtraInfo: 0 } } };
}

/** 按下 vks 再逆序释放。vks = [{vk, extended}]。 */
export function pressKeys(vks) {
  send([...vks.map((k) => keyInput(k.vk, false, k.extended)), ...[...vks].reverse().map((k) => keyInput(k.vk, true, k.extended))]);
}

/** 以 Unicode 事件打字，与键盘布局/输入法无关；\n 转回车，\r 忽略。 */
export function typeText(text) {
  const inputs = [];
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (text[i] === '\n') { inputs.push(keyInput(0x0d, false, false), keyInput(0x0d, true, false)); continue; }
    if (text[i] === '\r') continue;
    inputs.push({ type: INPUT_KEYBOARD, u: { ki: { wVk: 0, wScan: unit, dwFlags: KEYEVENTF.UNICODE, time: 0, dwExtraInfo: 0 } } });
    inputs.push({ type: INPUT_KEYBOARD, u: { ki: { wVk: 0, wScan: unit, dwFlags: KEYEVENTF.UNICODE | KEYEVENTF.KEYUP, time: 0, dwExtraInfo: 0 } } });
  }
  if (inputs.length) send(inputs);
}

// 常用虚拟键码（Win32 VK）。组合键/单键都用它解析。
const VK = {
  backspace: 0x08, tab: 0x09, enter: 0x0d, shift: 0x10, ctrl: 0x11, alt: 0x12, pause: 0x13,
  capslock: 0x14, esc: 0x1b, space: 0x20, pageup: 0x21, pagedown: 0x22, end: 0x23, home: 0x24,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, insert: 0x2d, delete: 0x2e,
  0: 0x30, 1: 0x31, 2: 0x32, 3: 0x33, 4: 0x34, 5: 0x35, 6: 0x36, 7: 0x37, 8: 0x38, 9: 0x39,
  a: 0x41, b: 0x42, c: 0x43, d: 0x44, e: 0x45, f: 0x46, g: 0x47, h: 0x48, i: 0x49, j: 0x4a, k: 0x4b, l: 0x4c, m: 0x4d,
  n: 0x4e, o: 0x4f, p: 0x50, q: 0x51, r: 0x52, s: 0x53, t: 0x54, u: 0x55, v: 0x56, w: 0x57, x: 0x58, y: 0x59, z: 0x5a,
  win: 0x5b, f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
  ';': 0xba, '=': 0xbb, ',': 0xbc, '-': 0xbd, '.': 0xbe, '/': 0xbf, '`': 0xc0, '[': 0xdb, '\\': 0xdc, ']': 0xdd, "'": 0xde,
};
// 需要 EXTENDEDKEY 标志的键（方向键、编辑键、右 Ctrl/Alt、Pause、Win 等）
const EXTENDED_KEYS = new Set(['left', 'up', 'right', 'down', 'insert', 'delete', 'home', 'end', 'pageup', 'pagedown', 'pause', 'win']);

/** 把 "ctrl+s" / "alt+f4" / "enter" 之类的组合键字符串解析成 [{vk, extended}]。 */
export function parseCombo(combo) {
  const parts = String(combo).toLowerCase().split(/[\s+]+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const vk = VK[p];
    if (vk === undefined) throw new Error(`未知按键「${p}」`);
    out.push({ vk, extended: EXTENDED_KEYS.has(p) });
  }
  if (!out.length) throw new Error('组合键为空');
  return out;
}

// —— 窗口 ——
function frameRect(hwnd) {
  const r = { left: 0, top: 0, right: 0, bottom: 0 };
  if (DwmGetWindowAttributeRect(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, r, koffi.sizeof(RECT)) !== 0) GetWindowRect(hwnd, r);
  return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
}

function processName(pid) {
  const process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!process) return null;
  try {
    const buf = new Uint16Array(1024);
    const size = [buf.length];
    if (!QueryFullProcessImageNameW(process, 0, buf, size)) return null;
    const path = String.fromCharCode(...buf.subarray(0, size[0]));
    return path.slice(path.lastIndexOf('\\') + 1);
  } finally {
    CloseHandle(process);
  }
}

// 上次枚举的窗口句柄，focus 从这里按 handle 取回真实 HWND。
const knownWindows = new Map();

/** 可见、有标题、未 cloaked 的顶层窗口，按 z 序（最前在前）。 */
export function listWindows() {
  knownWindows.clear();
  const fg = GetForegroundWindow();
  const out = [];
  const buf = new Uint16Array(512);
  EnumWindows((hwnd) => {
    if (!IsWindowVisible(hwnd)) return true;
    if (Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) & WS_EX_TOOLWINDOW) return true;
    const cloaked = [0];
    if (DwmGetWindowAttributeInt(hwnd, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0] !== 0) return true;
    const n = GetWindowTextW(hwnd, buf, buf.length);
    if (n <= 0) return true;
    const title = String.fromCharCode(...buf.subarray(0, n));
    const pid = [0];
    GetWindowThreadProcessId(hwnd, pid);
    const handle = String(hwnd);
    knownWindows.set(handle, hwnd);
    out.push({
      handle, title, pid: pid[0], process: processName(pid[0]),
      rect: frameRect(hwnd), minimized: IsIconic(hwnd), foreground: hwnd === fg,
    });
    return true;
  }, 0);
  return out;
}

export function foregroundWindow() {
  const hwnd = GetForegroundWindow();
  if (!hwnd) return null;
  const buf = new Uint16Array(512);
  const n = GetWindowTextW(hwnd, buf, buf.length);
  const pid = [0];
  GetWindowThreadProcessId(hwnd, pid);
  return { title: String.fromCharCode(...buf.subarray(0, n)), process: processName(pid[0]), rect: frameRect(hwnd) };
}

/** 还原并抬起一个窗口；Windows 只允许前台进程让出焦点，所以先按一次 Alt 再请求前台。 */
export function focusWindow(handle) {
  if (!knownWindows.has(handle)) listWindows();
  const hwnd = knownWindows.get(handle);
  if (!hwnd) return false;
  if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
  pressKeys([{ vk: VK.alt, extended: false }]);
  const ok = SetForegroundWindow(hwnd);
  BringWindowToTop(hwnd);
  return ok;
}
