/**
 * agent-toolbox.js — 助手工具层（设计稿 v46–v48）：13 个通用工具 + 安全执行器。
 *
 * 定位：给「心智」装「手」。core/ 是纯记忆/情绪机制，不碰 IO；本模块是工程层，
 * 所有副作用都走依赖注入（fs / exec / fetchFn / complete / scheduler），可单测、可复现。
 *
 * 安全硬规则（不是配置）：
 *   · 文件类工具只能落在 workspaceRoot 内（拒绝路径穿越）；
 *   · run_command 危险命令默认拦截（rm -rf / sudo / mkfs / dd / format / shutdown…）；
 *   · 网络工具复用 safe-fetch（SSRF 内网拦截）。
 *
 * 每个工具返回 { ok, result?, error?, meta }；失败不抛（交给 Agent 循环读 error 继续）。
 */
import path from 'node:path';
import { safeFetch } from './safe-fetch.js?rev=20261221-v47';
import { writeDiaryTool, readDiaryTool } from './diary.js?rev=20261221-v47';

export const AGENT_TOOLBOX_VERSION = 1;

/** 工具分类 → 权限级别。Agent 循环按 level 决定是否允许。 */
export const TOOL_LEVELS = Object.freeze({
  read: 'read',       // 只读文件/目录
  write: 'write',     // 写/改文件
  terminal: 'terminal', // 执行命令
  network: 'network',   // 出网
  json: 'read',       // JSON 解析（无副作用）
  llm: 'llm',         // 调用子模型
  schedule: 'schedule', // 定时
});

/** 13 个工具的定义表（name + 参数 + 权限级 + 一句话说明）。 */
export const TOOL_LIST = Object.freeze([
  { name: 'read_file', level: 'read', category: 'generic', desc: '读取文件内容', params: ['path'] },
  { name: 'write_file', level: 'write', category: 'generic', desc: '写入文件（覆盖）', params: ['path', 'content'] },
  { name: 'edit_file', level: 'write', category: 'generic', desc: '替换文件中的字面文本', params: ['path', 'old', 'new'] },
  { name: 'append_file', level: 'write', category: 'generic', desc: '追加文本到文件', params: ['path', 'content'] },
  { name: 'list_dir', level: 'read', category: 'generic', desc: '列出目录条目', params: ['path'] },
  { name: 'grep_file', level: 'read', category: 'generic', desc: '按正则搜索文件内容', params: ['path', 'pattern'] },
  { name: 'run_command', level: 'terminal', category: 'generic', desc: '执行终端命令', params: ['command'] },
  { name: 'web_fetch', level: 'network', category: 'generic', desc: '抓取网页文本', params: ['url'] },
  { name: 'http_request', level: 'network', category: 'generic', desc: '发 HTTP 请求', params: ['url', 'method', 'body'] },
  { name: 'parse_json', level: 'read', category: 'generic', desc: '解析 JSON 字符串', params: ['text'] },
  { name: 'write_json', level: 'write', category: 'generic', desc: '把对象序列化后写文件', params: ['path', 'value'] },
  { name: 'call_llm', level: 'llm', category: 'generic', desc: '调用子模型处理子任务', params: ['prompt'] },
  { name: 'schedule', level: 'schedule', category: 'generic', desc: '创建定时任务', params: ['when', 'message'] },
  // [localpatch:diary] 她的日记本（自我叙述）：写不写由她自己决定，系统只挂两支「笔」。
  { name: 'write_diary', level: 'write', category: 'generic', desc: '写日记（她决定写什么、写多少）', params: ['text', 'mood'] },
  { name: 'read_diary', level: 'read', category: 'generic', desc: '读自己的日记', params: ['limit', 'since', 'until'] },
  // [localpatch:review-anchor] 会话整理的两支笔（2026-12-09 用户设计：整理稿只以标题挂进记忆，
  // 正文按需打开）。参数只有她能自己决定的东西，系统不替她推断场景/人物。
  { name: 'review_write', level: 'write', category: 'generic', desc: '写一段记忆锚点（标题作为普通记忆进短时记忆，正文另存、按需打开）', params: ['title', 'body', 'period'] },
  { name: 'review_open', level: 'read', category: 'generic', desc: '打开自己写过的一篇记忆锚点看正文（含原文参考）', params: ['title', 'offset', 'limit'] },
]);

// 工具箱的分类映射（info-flow 的 sceneToolPolicy 按 category 判场景）。
// 今天这 15 件都是本地通用工具，一律 generic；QQ/B站 的平台工具进来时各自标 qq / bili，
// 场景闸才有东西可拦（qq-group 只放 qq+generic、bili 只放 bili+generic）。
export const TOOL_CATEGORY_BY_NAME = Object.freeze(
  Object.fromEntries(TOOL_LIST.map((tool) => [tool.name, tool.category])),
);

export function categoryOf(name) {
  return TOOL_CATEGORY_BY_NAME[name] ?? 'generic';
}

export const TOOL_NAMES = Object.freeze(TOOL_LIST.map((t) => t.name));
export const TOOL_LEVEL_BY_NAME = Object.freeze(Object.fromEntries(TOOL_LIST.map((t) => [t.name, t.level])));

/** 危险命令：默认拦截。宁可误拦，不放过破坏性操作。 */
export const DANGEROUS_COMMAND_RE = /\b(rm\s+-[a-z]*r|rm\s+-rf|sudo\b|mkfs|dd\s+if|format\s+[a-z]:|shutdown|reboot|halt|:\(\)\s*\{|fork\s*bomb|chmod\s+-R\s+777|>\/dev\/sd|mkfs\.|\bcurl\b.*\|\s*sh)\b/i;

/** 把用户给的相对/绝对路径安全地解析到 workspaceRoot 内；越界返回 null。 */
export function resolveSafePath(workspaceRoot, input) {
  const root = String(workspaceRoot ?? process.cwd());
  const p = String(input ?? '');
  const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(root, p);
  const normRoot = path.resolve(root);
  if (abs !== normRoot && !abs.startsWith(normRoot + path.sep)) return null;
  return abs;
}

function okResult(result, meta = {}) {
  return { ok: true, result, meta };
}
function errResult(error, meta = {}) {
  return { ok: false, error: String(error), meta };
}

const asText = (v, max = 50000) => String(v ?? '').slice(0, max);
const asArgs = (args) => (args && typeof args === 'object' && !Array.isArray(args) ? args : {});

/**
 * 执行一个工具。deps 全部注入：
 *   { fs, exec, fetchFn, complete, scheduler, workspaceRoot }
 * 返回 { ok, result?, error?, meta? }；绝不 throw（异常转 error）。
 */
export async function runTool(name, args, deps = {}) {
  const tool = TOOL_LIST.find((t) => t.name === name);
  if (!tool) return errResult(`未知工具: ${name}`, { name });
  const a = asArgs(args);
  const fsMod = deps.fs;
  const root = String(deps.workspaceRoot ?? process.cwd());
  const safePath = (key) => {
    const rp = resolveSafePath(root, a[key]);
    if (!rp) return { error: `路径越界: ${a[key]}` };
    return { rp };
  };
  try {
    switch (name) {
      case 'read_file': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod) return errResult('缺少 fs 注入');
        const text = fsMod.readFileSync(p.rp, 'utf8');
        return okResult(text, { chars: text.length, path: p.rp });
      }
      case 'write_file': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod) return errResult('缺少 fs 注入');
        const content = asText(a.content, 200000);
        fsMod.mkdirSync?.(path.dirname(p.rp), { recursive: true });
        const tmp = `${p.rp}.tmp-${process.pid}-${Date.now()}`;
        fsMod.writeFileSync(tmp, content, 'utf8');
        if (fsMod.renameSync) fsMod.renameSync(tmp, p.rp); else fsMod.writeFileSync(p.rp, content, 'utf8');
        return okResult({ path: p.rp, chars: content.length });
      }
      case 'edit_file': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod) return errResult('缺少 fs 注入');
        const old = String(a.old ?? '');
        const next = String(a.new ?? '');
        if (old === '') return errResult('edit_file: old 不能为空');
        const text = fsMod.readFileSync(p.rp, 'utf8');
        if (!text.includes(old)) return errResult('edit_file: 未找到目标文本');
        const replaced = text.replace(old, next);
        fsMod.writeFileSync(p.rp, replaced, 'utf8');
        return okResult({ path: p.rp, replaced: true });
      }
      case 'append_file': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod) return errResult('缺少 fs 注入');
        const content = asText(a.content, 200000);
        if (fsMod.appendFileSync) fsMod.appendFileSync(p.rp, content, 'utf8');
        else fsMod.writeFileSync(p.rp, fsMod.readFileSync(p.rp, 'utf8') + content, 'utf8');
        return okResult({ path: p.rp, appended: content.length });
      }
      case 'list_dir': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod?.readdirSync) return errResult('缺少 fs.readdirSync 注入');
        const entries = fsMod.readdirSync(p.rp, { withFileTypes: true }).map((e) => ({
          name: e.name, type: e.isDirectory ? 'dir' : (e.isFile ? 'file' : 'other'),
        }));
        return okResult(entries, { count: entries.length });
      }
      case 'grep_file': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod) return errResult('缺少 fs 注入');
        const pattern = String(a.pattern ?? '');
        if (!pattern) return errResult('grep_file: pattern 不能为空');
        const re = new RegExp(pattern, 'g');
        const text = fsMod.readFileSync(p.rp, 'utf8');
        const lines = text.split('\n');
        const matches = [];
        lines.forEach((line, i) => { if (re.test(line)) matches.push({ line: i + 1, text: line.slice(0, 200) }); });
        return okResult(matches.slice(0, 100), { count: matches.length });
      }
      case 'run_command': {
        if (!deps.exec) return errResult('缺少 exec 注入');
        const command = String(a.command ?? '').trim();
        if (!command) return errResult('run_command: command 不能为空');
        if (DANGEROUS_COMMAND_RE.test(command)) return errResult('危险命令已拦截', { command });
        const out = await deps.exec(command, { cwd: root, timeout: a.timeout ?? 30000 });
        return okResult({ stdout: asText(out?.stdout, 20000), stderr: asText(out?.stderr, 20000), code: out?.code ?? 0 });
      }
      case 'web_fetch': {
        const url = String(a.url ?? '');
        if (!url) return errResult('web_fetch: url 不能为空');
        const text = deps.fetchFn ? await deps.fetchFn(url, { maxChars: 50000 }) : await safeFetch(url, 50000);
        return okResult(text, { chars: text.length });
      }
      case 'http_request': {
        const url = String(a.url ?? '');
        if (!url) return errResult('http_request: url 不能为空');
        if (!deps.fetchFn) return errResult('缺少 fetchFn 注入');
        const method = String(a.method ?? 'GET').toUpperCase();
        const body = a.body ?? null;
        const res = await deps.fetchFn(url, { method, body, headers: a.headers ?? {} });
        return okResult(res);
      }
      case 'parse_json': {
        const text = String(a.text ?? '');
        const parsed = JSON.parse(text);
        return okResult(parsed);
      }
      case 'write_json': {
        const p = safePath('path'); if (p.error) return errResult(p.error);
        if (!fsMod) return errResult('缺少 fs 注入');
        const json = JSON.stringify(a.value ?? null, null, 2);
        fsMod.mkdirSync?.(path.dirname(p.rp), { recursive: true });
        fsMod.writeFileSync(p.rp, json, 'utf8');
        return okResult({ path: p.rp, chars: json.length });
      }
      case 'call_llm': {
        if (!deps.complete) return errResult('缺少 complete 注入');
        const prompt = String(a.prompt ?? '');
        if (!prompt) return errResult('call_llm: prompt 不能为空');
        const text = await deps.complete({ system: '你是子任务助手，直接给结果，不要寒暄。', text: prompt });
        return okResult(text, { chars: text.length });
      }
      case 'schedule': {
        if (!deps.scheduler) return errResult('缺少 scheduler 注入');
        const when = String(a.when ?? '');
        const message = String(a.message ?? '');
        if (!when || !message) return errResult('schedule: when/message 必填');
        const created = await deps.scheduler({ when, message });
        return okResult(created);
      }
      case 'write_diary': {
        const dir = String(deps.diaryDir ?? deps.workspaceRoot ?? '');
        const file = deps.diaryFile ? String(deps.diaryFile) : '';
        const out = await writeDiaryTool(a, { dir, file, fs: deps.fs, now: deps.now });
        return out.ok ? okResult(out.result, out.meta) : errResult(out.error, out.meta);
      }
      case 'read_diary': {
        const dir = String(deps.diaryDir ?? deps.workspaceRoot ?? '');
        const file = deps.diaryFile ? String(deps.diaryFile) : '';
        const out = await readDiaryTool(a, { dir, file, fs: deps.fs });
        return out.ok ? okResult(out.result, out.meta) : errResult(out.error, out.meta);
      }
      case 'review_write': {
        if (!deps.reviewStore) return errResult('缺少 reviewStore 注入');
        // 记忆锚点只写她有主意的那几个字段：标题 / 正文 / 时段 / 挑中的成员。
        // 场景、人物、关系一律不推断——推断错了她没处说理（锚点是她自己的本子）。
        // 写这段印象时的对话原文由宿主在写成功后附在页下作参考。
        const receiptHint = () => {
          try { return String(deps.reviewVenueHint?.(a.memberIds) ?? ''); }
          catch { return ''; }
        };
        const out = deps.reviewStore.write({
          id: a.id,
          title: a.title,
          body: a.body ?? a.text,
          period: a.period,
          memberIds: a.memberIds,
          scene: a.scene,
          persons: a.persons,
          relation: a.relation,
          tags: a.tags,
        }, { now: deps.now, ...(deps.reviewRequest ? { request: deps.reviewRequest, receiptHint } : {}) });
        if (!out.ok && out.code) return { ...errResult(out.error || out.reason), code: out.code, hint: out.hint };
        if (!out.ok) return errResult(`记忆锚点没写成：${out.reason ?? '未知原因'}`);
        const receipt = {
          id: out.id, title: out.title, chars: out.chars,
          pages: out.pages, updated: out.updated === true,
        };
        // 有身份的请求把首次场地提示和页面一起保存；重放时不能按现在的记忆卡重算。
        const venueHint = deps.reviewRequest ? out.hint : receiptHint();
        if (out.replayed === true) receipt.replayed = true;
        return okResult(venueHint ? { ...receipt, hint: venueHint } : receipt);
      }
      case 'review_open': {
        if (!deps.reviewStore) return errResult('缺少 reviewStore 注入');
        const out = deps.reviewStore.open({
          id: a.id, title: a.title, offset: a.offset, limit: a.limit,
        }, { now: deps.now });
        if (!out.ok) {
          const message = out.reason === 'ambiguous'
            ? `有好几篇都对得上，挑一篇：${(out.candidates ?? []).map((c) => `「${c.title}」`).join('、')}`
            : (out.reason === 'not-found' ? '没有这一篇记忆锚点（按标题里的一两个字再试，或先 review_write）' : out.error || `打不开：${out.reason}`);
          return out.code ? { ...errResult(message), code: out.code, hint: out.hint } : errResult(message);
        }
        return okResult({
          title: out.title, text: out.text, offset: out.offset,
          nextOffset: out.nextOffset, totalChars: out.totalChars,
          sourceChars: out.sourceChars ?? 0, hasSource: out.hasSource === true,
          openCount: out.openCount, revived: out.revived === true,
        });
      }
      default:
        return errResult(`未实现: ${name}`);
    }
  } catch (error) {
    return errResult(error?.message ?? error, { name });
  }
}
