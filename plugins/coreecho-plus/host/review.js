/**
 * plugins/coreecho-plus/host/review.js — 会话整理的两支笔（review_write / review_open）
 *
 * 设计（docs/cases/2026-12-09-review-anchor.md，用户原话：「让她睡前可以给自己整理记忆……
 * 这段记忆是以锚点出现在记忆系统里，只有一个标题，类似超链接打开才能看到上下文。」）：
 *   整理稿只以一行标题挂进记忆；正文一个字都不进注入，要看就打开。
 *   打开一次就记一次（openCount / lastOpenedAt）——少记这个，退后规则永远不生效。
 *
 * 判据住 core（core/review-anchor.js），文件 I/O 住 src/bridge/review-store.js，
 * 这里只把两支笔包成 DSH 工具。接线：registerOptionalTools({ ... , registerReview })；
 * 配置 `review.enabled === true` 才注册（灰度：夜里那轮整理由唤醒侧的候选清单发起）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { runTool } from '../../../src/agent-toolbox.js?rev=20261221-v47';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261221-v47';
import { createReviewStore } from '../../../src/bridge/review-store.js?rev=20261221-v47';
import { reviewAnchor } from '../../../core/index.js?rev=20261221-v47';
import { callBridge } from '../../coreecho/lib/bridge.js?rev=20261221-v47';

const WRITE_DESCRIPTION =
  '写一段记忆锚点：把刚才那段对话里你真正留下的理解，写成一篇你自己的叙述。'
  + '标题会作为一条普通记忆进短时记忆，跟别的记忆一样有自己的权重和沉浮；正文和这段对话的原文参考会单独存在锚点页里，'
  + '随时能用标题打开看。写了，这段对话就以锚点留下；不写也没关系，它才会作为普通记忆慢慢淡下去。不必总结，也不必交代清楚。';

const READ_DESCRIPTION =
  '打开你自己写过的一篇记忆锚点看正文。只记得标题里的几个字也行；'
  + '正文后面如果附了当时那段对话的原文参考，也会一起给出来。一次只取一段，不会一次倒出整本。';

const WRITE_PARAMETERS = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '标题，越像你自己说话越好（24 字内），例：「和土豆修电脑那晚」' },
    body: { type: 'string', description: '正文：你自己的叙述，可以分段（1500 字内更耐读）' },
    period: { type: 'string', description: '这段讲的是哪段时间，例：12-08 或 12-08~12-09（可选）' },
    memberIds: { type: 'array', items: { type: 'string' }, description: '挑中的记忆条目 id（可选）' },
    scene: { type: 'string', description: '场景，只有你自己想标才写（可选，系统不推断）' },
    persons: { type: 'array', items: { type: 'string' }, description: '涉及的人，只有你自己想标才写（可选）' },
  },
  required: ['title', 'body'],
};

const READ_PARAMETERS = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '标题（或标题里的几个字）' },
    id: { type: 'string', description: '记忆锚点 id（知道的话更准，可选）' },
    offset: { type: 'integer', description: '从第几个字开始（看后半段时用，默认 0）' },
    limit: { type: 'integer', description: '这次最多取多少字（默认 4000）' },
  },
};

const START_DESCRIPTION =
  '自己发起一轮记忆锚点整理：不用等对话收尾或静默到点，你现在心里想把这段留下，就用它。'
  + '整理会在你现在这个 DSH 会话里进行，写下的东西进记忆锚点；这一轮对 QQ 完全不可见——'
  + '轮内不要调用任何 QQ 发送/语音/表情/拍一拍工具，也没有人会看到。';

const START_PARAMETERS = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

function reviewDir() {
  try {
    return String(activeMemoryPaths().dir ?? '');
  } catch {
    return '';
  }
}

function render(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
}

function reviewError(out, fallbackCode) {
  const error = new Error(out.error);
  error.code = out.code || fallbackCode;
  if (out.hint) error.hint = out.hint;
  return error;
}

/**
 * 注册会话整理的两支笔。
 * @param {object} ctx  coreecho 插件 ctx（apply 传入）
 * @param {object} opts { enabled: boolean, log: (msg) => void, dir?: string }
 * @returns {() => void} 同步 disposer
 */
export function registerReview(ctx, { enabled, log, dir: dirOverride, startRound } = {}) {
  if (enabled !== true) return () => {};
  const tools = ctx?.get?.('tools');
  if (!tools) {
    log?.('[review] 未找到 tools 服务，记忆锚点工具未注册');
    return () => {};
  }

  const disposers = [];
  const register = (tool) => {
    try {
      const dispose = tools.register(tool);
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (e) {
      log?.(`[review] ${tool.name} 注册失败：${e?.message ?? e}`);
    }
  };

  /** 读记忆卡里的记录（只为判「这页跨了几个场地」；读不到就返回空，不提示、也不打断写页）。 */
  const readRecords = (dir) => {
    try {
      const raw = fs.readFileSync(path.join(dir, 'memory-card.json'), 'utf8');
      const card = JSON.parse(raw);
      return Array.isArray(card?.records) ? card.records : [];
    } catch {
      return [];
    }
  };

  const deps = () => {
    const dir = String(dirOverride ?? reviewDir());
    return {
      reviewStore: createReviewStore({
        fs, path, memoryDir: dir, log,
        core: {
          normalizeReviewPage: reviewAnchor.normalizeReviewPage,
          recordReviewOpen: reviewAnchor.recordReviewOpen,
          selectReviewAnchors: reviewAnchor.selectReviewAnchors,
          expandReviewAnchor: reviewAnchor.expandReviewAnchor,
          reviewPagesToDocs: reviewAnchor.reviewPagesToDocs,
        },
      }),
      // [localpatch:review-venue-hint] 跨场地的整理稿注入时会被丢掉 → 写的时候就告诉她（不放宽过滤）。
      reviewVenueHint: (memberIds) => reviewAnchor.reviewVenueHint(
        reviewAnchor.reviewVenueMismatch(memberIds, readRecords(dir)),
      ),
      now: Date.now(),
      workspaceRoot: dir,
    };
  };

  register({
    name: 'review_write',
    description: WRITE_DESCRIPTION,
    parameters: WRITE_PARAMETERS,
    output: { schema: {}, render },
    async execute(args, exec) {
      // 请求身份只来自宿主。缺一项时仍按独立写入处理，不能按内容猜测重试。
      const sessionId = exec?.agent?.id;
      const callId = exec?.callId;
      const injected = deps();
      if (typeof sessionId === 'string' && sessionId.trim() && typeof callId === 'string' && callId.trim()) {
        injected.reviewRequest = { sessionId, callId };
      }
      const out = await runTool('review_write', args, injected);
      if (!out.ok) throw reviewError(out, 'REVIEW_WRITE_FAILED');
      return out.result;
    },
  });

  register({
    name: 'review_open',
    description: READ_DESCRIPTION,
    parameters: READ_PARAMETERS,
    output: { schema: {}, render },
    async execute(args) {
      const out = await runTool('review_open', args, deps());
      if (!out.ok) throw reviewError(out, 'REVIEW_OPEN_FAILED');
      return out.result;
    },
  });

  register({
    name: 'review_start',
    description: START_DESCRIPTION,
    parameters: START_PARAMETERS,
    output: { schema: {}, render },
    async execute(_args, context) {
      const sessionId = String(context?.agent?.id ?? '').trim();
      if (!sessionId) {
        throw Object.assign(new Error('整理轮需要当前 DSH 会话'), { code: 'REVIEW_START_FAILED' });
      }
      if (typeof startRound === 'function') return startRound(sessionId);
      const res = await callBridge('/api/socialV2/review/start', {
        method: 'POST',
        body: { sessionId },
      });
      if (!res?.ok || res?.data?.ok === false) {
        throw Object.assign(
          new Error(res?.data?.error || res?.error || '整理轮发起失败，请确认桥接和当前会话都还在'),
          { code: 'REVIEW_START_FAILED', status: res?.status },
        );
      }
      return res.data ?? {};
    },
  });

  log?.('[review] 已注册 review_write / review_open / review_start（她自己的记忆锚点本子）');
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* 忽略 */ }
    }
  };
}
