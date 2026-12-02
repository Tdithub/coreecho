/**
 * plugins/coreecho-plus/host/cua.js（P7f 自核心宿主 lib/ 迁入） — coreecho 侧 CUA backend + 注册层（Windows）
 *
 * 让 coreecho 成为 DSH 原生 computerUse 的 provider（填 Windows 无 backend 的空白）。
 * 深度收口：不 import @deepseek-ai/dsh-cua（npm 版本与 DSH 内置 0.2.2-rc.3 错配），
 * 直接走 DSH 注入的 Cordis Service（computerUse / tools / systemPrompt / attachments），
 * helper 协议对齐 dsh-cua 的 native-client（JSONL stdin/stdout 帧）。
 *
 * 接线：
 *   ctx.get('computerUse').register('coreecho-cua')  —— 独占 provider slot（标记/协调）
 *   ctx.get('tools').register(tool)                   —— 单工具 "cua"
 *   ctx.get('systemPrompt').section(prompt)           —— 注入 guidance
 *   ctx.get('attachments').saveImages(...)            —— 截图走 durable attachment
 *
 * helper 是独立进程（findNodeExe + src/cua/helper.js），koffi 在 helper 进程里加载，
 * 与 DSH 宿主进程隔离；JSONL client 用 pending Map 按 id 匹配响应（helper 顺序处理）。
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { findNodeExe, QQBOT_ROOT } from '../../coreecho/lib/paths.js';

// 核心提取 P8（2026-12-02）：CUA 实现搬进统合插件 coreecho-plus。
const HELPER = path.join(QQBOT_ROOT, 'plugins', 'coreecho-plus', 'lib', 'cua', 'helper.js');

const METHODS = [
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'activate', 'show', 'listWindows',
  'mouseMove', 'click', 'drag', 'scroll', 'typeText', 'pressKey', 'sendKeyEvent', 'paste',
  'screenshot',
];

const TOOL_DESCRIPTION =
  'Inspect desktop access, list applications and windows, capture screenshots or dispatch mouse and keyboard input. ' +
  'Use appHandle from getApp; verify actions by capturing fresh screenshots. ' +
  'Coordinates are screen physical pixels with the primary display top-left at (0,0); a pixel inside a screenshot maps 1:1 to the same screen coordinate.';

// raw JSON Schema（直接给 tools.register，不走 defineTool 的 property-map 编译）。
const PARAMETERS = {
  type: 'object',
  properties: {
    method: { type: 'string', enum: METHODS, description: '要执行的操作' },
    appHandle: { type: 'string', description: '应用标识（来自 getApp / listApps 的 name）' },
    windowId: { type: 'integer', description: '窗口序号（来自 listWindows，1-based；缺省取该应用第一个可见窗口）' },
    x: { type: 'number', description: '屏幕 x 坐标（物理像素）' },
    y: { type: 'number', description: '屏幕 y 坐标（物理像素）' },
    fromX: { type: 'number', description: 'drag 起点 x' },
    fromY: { type: 'number', description: 'drag 起点 y' },
    toX: { type: 'number', description: 'drag 终点 x' },
    toY: { type: 'number', description: 'drag 终点 y' },
    text: { type: 'string', description: '要输入（typeText）/ 粘贴（paste）的文字' },
    key: { type: 'string', description: '按键名，如 "enter"、"f4"、"ctrl+s"' },
    query: { type: 'string', description: 'findApps 的搜索词（匹配进程名）' },
    selector: { type: 'string', description: 'getApp 的应用名片段' },
    mouseButton: { type: 'string', enum: ['left', 'right', 'middle'], description: '鼠标键，默认 left' },
    clickCount: { type: 'integer', description: '点击次数，默认 1' },
    holdMs: { type: 'integer', description: '按住毫秒数，默认 0' },
    deltaLinesX: { type: 'number', description: 'scroll 横向滚动行数' },
    deltaLinesY: { type: 'number', description: 'scroll 纵向滚动行数（正=向下）' },
    modifiers: { type: 'array', items: { type: 'string', enum: ['control', 'command', 'option', 'shift', 'fn'] }, description: 'pressKey 的修饰键（command/control 都映射到 Ctrl，option 映射 Alt）' },
    direction: { type: 'string', enum: ['down', 'up'], description: 'sendKeyEvent 的按键方向' },
    relative: { type: 'boolean', description: '是否千分位相对坐标（当前不支持，会报错）' },
  },
  required: ['method'],
};

// 非截图：只回 text；截图：metadata 走 text，图片本体走 attachment（DSH model content 的 image 块）。
function renderResult(args, value) {
  if (args?.method !== 'screenshot') {
    return [{ type: 'text', text: JSON.stringify(value) }];
  }
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value ?? {};
  return [
    { type: 'text', text: JSON.stringify(metadata) },
    { type: 'image', attachment },
  ];
}

// —— JSONL client：spawn helper，按 id 匹配响应 ——
function createNativeClient(nodeExe, helperPath, cwd, log) {
  let child = null;
  let rl = null;
  let nextId = 1;
  const pending = new Map();

  function ensureSpawned() {
    if (child && !child.killed && child.stdin?.writable) return;
    child = spawn(nodeExe, [helperPath], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let frame;
      try { frame = JSON.parse(line); } catch { return; }
      const p = pending.get(frame.id);
      if (!p) return;
      pending.delete(frame.id);
      if (frame.error) {
        p.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }));
      } else {
        p.resolve(frame.result);
      }
    });
    child.on('error', (err) => {
      for (const [, p] of pending) p.reject(err);
      pending.clear();
    });
    child.on('exit', () => {
      for (const [, p] of pending) p.reject(new Error('CUA helper 进程已退出'));
      pending.clear();
      child = null;
      rl = null;
    });
    if (child.stderr) child.stderr.on('data', (d) => log?.(`[cua] helper stderr: ${String(d).trim()}`));
  }

  function request(method, params, signal) {
    ensureSpawned();
    const id = String(nextId++);
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const onAbort = () => {
        if (pending.get(id)) { pending.delete(id); reject(new Error('CUA 请求已取消')); }
      };
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n', (err) => {
        if (err && pending.get(id)) { pending.delete(id); reject(err); }
      });
    });
  }

  function dispose() {
    for (const [, p] of pending) p.reject(new Error('CUA client 已释放'));
    pending.clear();
    if (child) { try { child.kill(); } catch {} }
    child = null;
    rl = null;
  }

  return { request, dispose };
}

/**
 * 注册 coreecho 的 CUA 工具与 computerUse provider。
 * @param {object} ctx   coreecho 插件 ctx（apply 传入）
 * @param {object} opts  { enabled: boolean, log: (msg)=>void }
 * @returns {() => void} 同步 disposer（供 apply 的 ctx.effect 清理）
 */
export function registerCua(ctx, { enabled, log }) {
  if (enabled !== true) return () => {};

  const client = createNativeClient(findNodeExe(), HELPER, QQBOT_ROOT, log);

  const tool = {
    name: 'cua',
    description: TOOL_DESCRIPTION,
    parameters: PARAMETERS,
    output: { schema: {}, render: renderResult },
    async execute(args, execution) {
      const { method, ...params } = args ?? {};
      if (!method || !METHODS.includes(method)) {
        throw Object.assign(new Error(`无效的 cua method「${method}」`), { code: 'NATIVE_UNKNOWN_METHOD' });
      }
      const result = await client.request(method, params, execution?.signal);
      if (method !== 'screenshot') return result;
      const attachments = ctx.get('attachments');
      if (!attachments) {
        throw Object.assign(new Error('DSH 未提供 attachments 服务，无法返回截图'), { code: 'ATTACHMENTS_UNAVAILABLE' });
      }
      const refs = await attachments.saveImages([
        { data: new Uint8Array(Buffer.from(result.data, 'base64')), mediaType: result.mimeType ?? 'image/png' },
      ]);
      return { ...result, attachment: refs[0] };
    },
  };

  const prompt = {
    name: 'computer-use:coreecho-cua',
    order: ctx.get('systemPrompt')?.getSectionOrder('TOOL_COMPUTER_USE') ?? 3000,
    text:
      'Desktop control (CUA): use the "cua" tool to capture screenshots, move/click the mouse, type text, and list/focus windows. ' +
      'Coordinates are screen physical pixels, primary display top-left is (0,0); a pixel inside a screenshot is the same screen coordinate. ' +
      'Use getApp/listApps to resolve an appHandle, listWindows to pick a windowId, and re-capture a screenshot to verify each action.',
  };

  // generator effect：yield 每个 disposer，Cordis 在插件卸载时逆序清理。
  ctx.effect(function* () {
    const computerUse = ctx.get('computerUse');
    if (computerUse) {
      try {
        yield computerUse.register('coreecho-cua');
      } catch (e) {
        log?.(`[cua] computerUse provider 注册失败（可能已被占用）：${e?.message}`);
      }
    }
    const tools = ctx.get('tools');
    if (tools) {
      try {
        yield tools.register(tool);
      } catch (e) {
        log?.(`[cua] tools 注册失败：${e?.message}`);
      }
    } else {
      log?.('[cua] 未找到 tools 服务，CUA 工具未注册');
    }
    const systemPrompt = ctx.get('systemPrompt');
    if (systemPrompt) {
      try {
        yield systemPrompt.section(prompt);
      } catch (e) {
        log?.(`[cua] systemPrompt section 注册失败：${e?.message}`);
      }
    }
    yield () => client.dispose();
  }, 'coreecho.cua');

  log?.('[cua] 已注册 computerUse provider（coreecho-cua）+ cua 工具（懒启动 helper）');
  return () => {};
}
