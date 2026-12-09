/**
 * plugins/coreecho-plus/host/diary.js — 日记本的两支「笔」（write_diary / read_diary）
 *
 * 设计（docs/guides/MEMORY-ARCHITECTURE.md §16 / CHANGELOG 1.3.0 / RELEASE v1.3.0）：
 *   日记本只给「本子和笔」——写不写、写什么、写多少，全由她自己决定；
 *   系统**不设**「什么时候写」的定时任务，动机来自已有机理（purpose / spontaneity / 冲动）。
 *   动作就是 agent-toolbox 里那两支笔（15 工具 = 13 通用 + 2 日记），宿主注入 fs / diaryDir / now。
 *
 * 本文件就是「宿主」这一侧：把 runTool('write_diary'|'read_diary') 包成 DSH 工具，
 * 目录取当前角色的记忆目录（`<char>/memory/diary.jsonl`，与 full 档案同目录）。
 *
 * 接线：registerOptionalTools({ ... , registerDiary })；配置 `diary.enabled` 关掉她才没有笔
 * （默认开——v1.3.0 交付的就是这两支笔）。
 */
import fs from 'node:fs';
import { runTool } from '../../../src/agent-toolbox.js?rev=20261211-v10';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261211-v10';

const WRITE_DESCRIPTION =
  '写日记：这是你自己的本子，写不写、写什么、写多少都由你决定。'
  + '写你经历的事、心里的感觉、想留住的瞬间；不是事件流水，也不是工作日志。'
  + '已经有人替你记着「发生了什么」，这里只需要「你怎么看」。';

const READ_DESCRIPTION =
  '翻自己的日记：看看以前写过的东西。想不起当时怎么想、或者想接上次那口气时用。';

const WRITE_PARAMETERS = {
  type: 'object',
  properties: {
    text: { type: 'string', description: '这一篇的正文（你自己的话）' },
    mood: { type: 'string', description: '写这篇时的心情，几个字（可选）' },
    tags: { type: 'array', items: { type: 'string' }, description: '标签，最多 8 个（可选）' },
  },
  required: ['text'],
};

const READ_PARAMETERS = {
  type: 'object',
  properties: {
    limit: { type: 'integer', description: '读最近几篇，默认 10' },
    maxChars: { type: 'integer', description: '最多返回多少字，默认 2000' },
  },
};

/** 当前角色记忆目录；没有角色系统时回退旧布局（设计里日记与 full 档案同目录）。 */
function diaryDir() {
  try {
    return String(activeMemoryPaths().dir ?? '');
  } catch {
    return '';
  }
}

function render(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
}

/**
 * 注册日记本的两支笔。
 * @param {object} ctx  coreecho 插件 ctx（apply 传入）
 * @param {object} opts { enabled: boolean, log: (msg) => void }
 * @returns {() => void} 同步 disposer
 */
export function registerDiary(ctx, { enabled, log, diaryDir: dirOverride } = {}) {
  if (enabled !== true) return () => {};
  const tools = ctx?.get?.('tools');
  if (!tools) {
    log?.('[diary] 未找到 tools 服务，日记本两支笔未注册');
    return () => {};
  }

  const disposers = [];
  const register = (tool) => {
    try {
      const dispose = tools.register(tool);
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (e) {
      log?.(`[diary] ${tool.name} 注册失败：${e?.message ?? e}`);
    }
  };

  const deps = () => {
    const dir = String(dirOverride ?? diaryDir());
    return { fs, diaryDir: dir, now: Date.now(), workspaceRoot: dir };
  };

  register({
    name: 'write_diary',
    description: WRITE_DESCRIPTION,
    parameters: WRITE_PARAMETERS,
    output: { schema: {}, render },
    async execute(args) {
      const out = await runTool('write_diary', args, deps());
      if (!out.ok) throw Object.assign(new Error(out.error), { code: 'DIARY_WRITE_FAILED' });
      return out.result;
    },
  });

  register({
    name: 'read_diary',
    description: READ_DESCRIPTION,
    parameters: READ_PARAMETERS,
    output: { schema: {}, render },
    async execute(args) {
      const out = await runTool('read_diary', args, deps());
      if (!out.ok) throw Object.assign(new Error(out.error), { code: 'DIARY_READ_FAILED' });
      return out.result;
    },
  });

  log?.('[diary] 已注册 write_diary / read_diary（她自己的本子）');
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* 忽略 */ }
    }
  };
}
