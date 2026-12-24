// 安全版 Web Search / Fetch MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 安全设计：
// - 只暴露只读工具 `web_search` 与 `web_fetch`：查网络用语/梗/黑话、抓取网页正文。
// - 不暴露任何本地文件、命令执行、写操作。
// - 查询词做基础清洗：去 CQ 码、控制字符、超长截断。
// - 搜索：优先走 **DSH 同一路 DeepSeek 联网搜索**（src/web-search.js：同一端点/模型/
//   服务端 web_search 工具，凭据取 config/env/DSH 的 .credentials.yaml），
//   不可用时回退 Bing（RSS 优先）。搜索词不再默认发给 Bing。
// - `web_fetch` 仅允许 http/https：
//   - 禁止 URL 内嵌凭据；
//   - 禁止 localhost / .local / 私有 IP / 环回 / 链路本地 / CGNAT 等内网地址；
//   - 域名会先做 DNS 解析并检查全部解析结果，避免解析到内网；
//   - 手动跟随重定向，每一跳都重新校验；
//   - 响应体按字节流限量读取，避免超大响应拖垮进程。
// - 搜索结果/抓取结果仅作为“候选解释”，最终是否入库仍由控制台人工确认。
import path from 'node:path';
import { appendFileSync, existsSync as fsExistsSync, mkdirSync as fsMkdirSync, readFileSync as fsReadFileSync } from 'node:fs';
import { safeFetch } from '../../../src/safe-fetch.js?rev=20261224-v51-correction-note-retry';
import { webSearch } from './web-search.js?rev=20261224-v51-correction-note-retry';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/**
 * 项目根目录（用于读 config.json 的 webSearch 段）。
 *
 * 不能用 `import.meta.url`：离线测试会把本文件塞进 vm 上下文执行（那里没有 import.meta，
 * 直接是语法错误）。DSH 以 `node <本文件绝对路径>` 启动 MCP，所以 argv[1] 就是本文件。
 * 核心提取 P8（2026-12-02）起本文件住在 plugins/coreecho-plus/lib/，「上一级是 src」的判据失效，
 * 改成从本文件目录逐级上溯，找 package.json 里 name === 'coreecho' 的仓库根（最多 8 层）。
 * 取不到时退回 cwd（测试环境正好从仓库根运行）。
 */
function projectRoot() {
  try {
    const entry = String(process.argv[1] ?? '');
    if (entry) {
      let dir = path.dirname(path.resolve(entry));
      for (let i = 0; i < 8; i += 1) {
        const pkg = path.join(dir, 'package.json');
        if (fsExistsSync(pkg)) {
          try { if (JSON.parse(fsReadFileSync(pkg, 'utf8')).name === 'coreecho') return dir; } catch {}
        }
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
    }
  } catch {}
  return process.cwd();
}

function sanitizeQuery(query) {
  return String(query ?? '')
    // 去掉 CQ 码（[CQ:xxx]）
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

// ===== [localpatch:web-fetch-guard] 防止把上下文拼进 URL 送出去 =====
const FETCH_MAX_URL_CHARS = 900;
const FETCH_MAX_QUERY_CHARS = 260;
const FETCH_LONG_TOKEN = /[A-Za-z0-9+/=_-]{48,}/;
const FETCH_HOST_LOG = path.join(process.env.DSH_HOME || path.join(process.env.USERPROFILE || '.', '.dsh'), 'coreecho', 'logs', 'web-fetch.log');
function guardFetchUrl(raw) {
  const s = String(raw || '').trim();
  if (s.length > FETCH_MAX_URL_CHARS) throw new Error('URL 太长（' + s.length + ' 字符，上限 ' + FETCH_MAX_URL_CHARS + '），已拒绝');
  let u;
  try { u = new URL(s); } catch { throw new Error('URL 解析失败'); }
  const query = u.search || '';
  if (query.length > FETCH_MAX_QUERY_CHARS) throw new Error('查询串太长（' + query.length + ' 字符），疑似夹带数据，已拒绝');
  if (FETCH_LONG_TOKEN.test(u.pathname) || FETCH_LONG_TOKEN.test(query)) throw new Error('URL 里有一段很长的编码串，疑似夹带数据，已拒绝');
  try {
    mkdirLog();
    appendFileSync(FETCH_HOST_LOG, new Date().toISOString() + '\t' + u.hostname + '\t' + s.slice(0, 200) + '\n');
  } catch { /* 日志失败不影响抓取 */ }
  return u;
}
function mkdirLog() {
  const dir = path.dirname(FETCH_HOST_LOG);
  if (!fsExistsSync(dir)) fsMkdirSync(dir, { recursive: true });
}
const server = new McpServer({ name: 'web-search-safe', version: '0.2.0-r4' });

server.tool(
  'web_search',
  '只读联网搜索：优先使用与 DSH 相同的 DeepSeek 联网搜索（结果更准、不把群里的词发给搜索引擎广告网络），不可用时自动回退 Bing。返回标题/URL/摘要，不执行任何本地操作。适合查网络用语、梗、事实性问题和热点。',
  { query: z.string().describe('要搜索确认的网络用语/黑话/梗/事实性问题') },
  async ({ query }) => {
    const clean = sanitizeQuery(query);
    if (!clean) {
      return { content: [{ type: 'text', text: '查询词为空，已拒绝。' }], isError: true };
    }
    try {
      const result = await webSearch(clean, { root: projectRoot() });
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `搜索失败：${error?.message ?? error}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'web_fetch',
  '只读抓取 HTTP(S) 网页正文，返回纯文本/HTML 前 50000 字符。禁止访问内网/本机地址，不执行任何本地操作。',
  { url: z.string().describe('要抓取的 http(s) URL') },
  async ({ url }) => {
    try {
      const result = await safeFetch(guardFetchUrl(url).toString());
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `抓取失败：${error?.message ?? error}` }],
        isError: true,
      };
    }
  }
);

await server.connect(new StdioServerTransport());
