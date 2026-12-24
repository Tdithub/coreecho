// src/mcp-cua.js — CUA（电脑操作）MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 让 coreecho 拥有「看到屏幕、操作鼠标/键盘/窗口」的能力（对齐 Coopanion 桌宠的
// pet_cua_* 工具），底层用 koffi FFI 直调 Win32（src/cua/win32.js），不依赖 Coopanion。
//
// 安全设计：
// - 默认关闭：config.json 的 cua.enabled 必须为 true 才允许任何操作，否则全部返回错误。
// - 只暴露 12 个受控工具，无任意命令执行、无文件写。
// - 截图是只读操作，无副作用；鼠标/键盘/窗口操作只接受明确参数。
//
// 坐标模型（重要，LLM 必须理解）：
// - 所有坐标都是「虚拟屏幕物理像素」，主显示器左上角为 (0,0)，其左/上方的显示器为负。
// - screenshot 返回的图片是 1:1 原始像素（不缩放）；图内 (px,py) 对应的屏幕坐标 =
//   （返回里的 originX + px, originY + py）。单显示器时 originX/originY 恒为 0，图内坐标 = 屏幕坐标。
// - 要点的目标在图内 (px,py) 时，click/move 的 x,y 就填换算后的屏幕坐标。
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as cua from './cua/index.js?rev=20261224-v51-correction-note-retry';

// 读 ~/.dsh/coreecho/config.json（用户配置）。取不到返回空对象。
function coreechoConfig() {
  const dshHome = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '.', '.dsh');
  try {
    return JSON.parse(readFileSync(path.join(dshHome, 'coreecho', 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

const CUA_DISABLED = '电脑操作（CUA）未开启：请在 ~/.dsh/coreecho/config.json 里加 "cua": { "enabled": true } 后重启。';

// 统一包装：检查开关 + 捕获异常。fn 返回完整的 { content } 对象。
function tool(fn) {
  return async (args) => {
    if (coreechoConfig()?.cua?.enabled !== true) {
      return { content: [{ type: 'text', text: CUA_DISABLED }], isError: true };
    }
    try {
      return fn(args);
    } catch (error) {
      return { content: [{ type: 'text', text: `${error?.message ?? error}` }], isError: true };
    }
  };
}

function textJson(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

const server = new McpServer({ name: 'cua', version: '0.1.0' });

server.tool('displays', '列出所有显示器：id、是否主屏、在虚拟屏幕上的位置(x/y)和分辨率(width/height)。坐标是物理像素，主屏左上角为 (0,0)。', {},
  tool(async () => textJson(cua.displays())));

server.tool('screenshot', '截屏并返回图片（只读）。默认截主显示器；可指定 displayIndex（截某显示器）或 region（截虚拟屏幕的指定区域 x/y/width/height）。返回的图片是 1:1 原始像素，图内 (px,py) 的屏幕坐标 = originX+px, originY+py（单显示器时两者都为 0）。看图后要点哪里，就把图内坐标换算成屏幕坐标传给 click/move。',
  {
    displayIndex: z.number().int().min(0).optional().describe('要截的显示器序号（displays 列表里的下标），默认 0=主屏'),
    region: z.object({
      x: z.number().describe('区域左上角屏幕 x'),
      y: z.number().describe('区域左上角屏幕 y'),
      width: z.number().int().positive().describe('区域宽（像素）'),
      height: z.number().int().positive().describe('区域高（像素）'),
    }).optional().describe('截取指定屏幕区域（用于放大看小字/局部），与 displayIndex 二选一'),
  },
  tool(async ({ displayIndex, region }) => {
    const r = cua.screenshot({ displayIndex, region });
    return {
      content: [
        { type: 'image', mimeType: r.mimeType, data: r.image },
        { type: 'text', text: JSON.stringify({ originX: r.originX, originY: r.originY, width: r.width, height: r.height, displays: r.displays, cursor: r.cursor, foreground: r.foreground }, null, 2) },
      ],
    };
  }));

server.tool('windows', '列出可见顶层窗口：handle（用于 focus）、标题、进程名、位置大小、是否最小化、是否前台。按 z 序（最前在前）。', {},
  tool(async () => textJson(cua.windows())));

server.tool('click', '把鼠标移到屏幕坐标 (x,y) 并点击。button=left/right/middle，clicks=连击次数（1=单击，2=双击）。坐标是屏幕物理像素。',
  {
    x: z.number().describe('目标屏幕 x 坐标（物理像素）'),
    y: z.number().describe('目标屏幕 y 坐标（物理像素）'),
    button: z.enum(['left', 'right', 'middle']).optional().describe('鼠标键，默认 left'),
    clicks: z.number().int().min(1).max(5).optional().describe('连击次数，默认 1'),
  },
  tool(async ({ x, y, button, clicks }) => textJson(cua.click({ x, y, button, clicks }))));

server.tool('move', '把鼠标移到屏幕坐标 (x,y)，不点击。坐标是屏幕物理像素。',
  { x: z.number().describe('目标屏幕 x'), y: z.number().describe('目标屏幕 y') },
  tool(async ({ x, y }) => textJson(cua.move({ x, y }))));

server.tool('drag', '按住鼠标左键从 (fromX,fromY) 拖到 (toX,toY) 再松开。用于拖动窗口、框选、拖拽元素。坐标是屏幕物理像素。',
  {
    fromX: z.number(), fromY: z.number(),
    toX: z.number(), toY: z.number(),
    button: z.enum(['left', 'right', 'middle']).optional().describe('鼠标键，默认 left'),
  },
  tool(async (a) => textJson(cua.drag(a))));

server.tool('mouse_down', '在当前位置按住鼠标键（不松开）。配合 mouse_up 用于需要长按的操作。',
  { button: z.enum(['left', 'right', 'middle']).optional().describe('鼠标键，默认 left') },
  tool(async ({ button }) => textJson(cua.mouseDown({ button }))));

server.tool('mouse_up', '在当前位置松开鼠标键。配合 mouse_down 使用。',
  { button: z.enum(['left', 'right', 'middle']).optional().describe('鼠标键，默认 left') },
  tool(async ({ button }) => textJson(cua.mouseUp({ button }))));

server.tool('scroll', '在鼠标当前位置滚动滚轮。down=向下滚动格数（正数向下），right=向右滚动格数。一格 = 120。',
  {
    down: z.number().int().optional().describe('向下滚动格数，默认 0'),
    right: z.number().int().optional().describe('向右滚动格数，默认 0'),
  },
  tool(async ({ down, right }) => textJson(cua.scroll({ down, right }))));

server.tool('type', '在当前焦点窗口输入文字（Unicode 直打，与输入法/键盘布局无关）。换行用 \\n（会转成回车）。中文可直接输入。',
  { text: z.string().describe('要输入的文字，\\n 代表回车') },
  tool(async ({ text }) => textJson(cua.type({ text }))));

server.tool('key', '按下组合键/单键，如 "ctrl+s"、"alt+f4"、"enter"、"tab"。多个键用空格或 + 分隔。',
  { combo: z.string().describe('组合键字符串，如 ctrl+s / alt+tab / enter / esc') },
  tool(async ({ combo }) => textJson(cua.key({ combo }))));

server.tool('focus', '把指定窗口切到前台（先还原最小化）。handle 来自 windows 工具返回的窗口 handle。',
  { handle: z.string().describe('窗口 handle（windows 工具返回）') },
  tool(async ({ handle }) => textJson(cua.focus({ handle }))));

await server.connect(new StdioServerTransport());
