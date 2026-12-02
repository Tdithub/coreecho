// [localpatch:brainline] gist 生成式概括：把长内容压成「她心里那句话」。
// 设计见 docs/BRAINLINE-SKELETON.md §2.4（用户 m01730 定）。
//
// 与「机械抽句」的区别（用户原话「比如说让她几句话内概括，可以接入前面的变量，让她心里改变这句话」）：
//   · 输入 = 原文 + 前面的变量（近邻事件 / 当时 e 情绪 / 好感档位 / 情境）
//   · 输出 = 2~5 句她的主观概括 → 写事件 `gist`，**不覆盖 text**
//   · 与 refineEmotionWeights（src/memory-card.js:4133）同构：入库先落原文、后台异步补判
//
// 失败边界（刚性）：模型不可用/超时/输出不合规 → gist 留空，text 照常在。
//   概括是增强不是依赖，绝不阻塞入站。
//
// 本模块不 import memory-card.js（?rev= 双实例坑），模型调用走依赖注入 callModel。

import http from 'node:http';
import https from 'node:https';
import { sanitizeText } from '../core/support/privacy.js';

export const GIST_VERSION = 1;

export const DEFAULT_GIST_CONFIG = Object.freeze({
  enabled: false,      // 默认关：与脑线同灰度纪律，先离线跑
  minChars: 120,       // 短于这个不概括（本来就一句话，加了反而绕）
  maxChars: 4000,      // 喂给模型的原文上限（防超长文字稿）
  minSentences: 2,
  maxSentences: 5,
  maxGistChars: 300,
  batch: 8,            // 每次后台最多处理几条
  timeoutMs: 20000,
  // 复用记忆卡判断情绪的本地模型端点（同一台 llama.cpp / vLLM）
  endpoint: 'http://127.0.0.1:18901/v1/chat/completions',
  model: 'qwen2.5-1.5b',
});

function normalizeConfig(input = {}) {
  const c = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_GIST_CONFIG;
  const num = (v, fb, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
  };
  return {
    enabled: c.enabled === true,
    minChars: Math.round(num(c.minChars, d.minChars, 1)),
    maxChars: Math.round(num(c.maxChars, d.maxChars, 1)),
    minSentences: Math.round(num(c.minSentences, d.minSentences, 1, 10)),
    maxSentences: Math.round(num(c.maxSentences, d.maxSentences, 1, 20)),
    maxGistChars: Math.round(num(c.maxGistChars, d.maxGistChars, 10)),
    batch: Math.round(num(c.batch, d.batch, 1, 50)),
    timeoutMs: Math.round(num(c.timeoutMs, d.timeoutMs, 1000, 120000)),
    endpoint: typeof c.endpoint === 'string' && c.endpoint ? c.endpoint : d.endpoint,
    model: typeof c.model === 'string' && c.model ? c.model : d.model,
  };
}

/**
 * 挑出「值得概括但还没有 gist」的事件（纯函数）。
 * 判据：gist 空 + 原文够长 + 没被脱敏丢弃（丢了就没原文可概括）。
 * 排序：注意力高分优先，其次新的优先。取 batch 条。
 */
export function collectGistQueue(events, config = {}) {
  const cfg = normalizeConfig(config);
  if (!cfg.enabled || !Array.isArray(events)) return [];
  return events
    .filter((ev) => ev && typeof ev.text === 'string' && ev.text.length >= cfg.minChars)
    .filter((ev) => !ev.gist && !ev.textDropped)
    .sort((a, b) => {
      const pa = Number(a?.attn?.p) || 0;
      const pb = Number(b?.attn?.p) || 0;
      if (pb !== pa) return pb - pa;
      return (Number(b?.ts) || 0) - (Number(a?.ts) || 0);
    })
    .slice(0, cfg.batch)
    .map((ev) => ({
      id: String(ev.id ?? ''),
      text: String(ev.text ?? '').slice(0, cfg.maxChars),
      e: ev.e ?? {},
      who: String(ev.who ?? ''),
      venue: String(ev.venue ?? ''),
      relation: Number.isInteger(ev.relation) ? ev.relation : null,
      ts: Number(ev.ts) || 0,
    }))
    .filter((item) => item.id && item.text);
}

const TIER_WORDS = ['刚认识', '有点眼熟', '算熟', '亲近', '自己人'];

/**
 * 构造送给模型的 prompt（纯函数，可测）。
 * @param {object} item  collectGistQueue 的一项
 * @param {object} [ctx] { neighbors: string[], mood: {label,V}, situation: string }
 */
export function buildGistPrompt(item, ctx = {}) {
  const e = item?.e ?? {};
  const label = typeof e.label === 'string' && e.label ? e.label : '中性';
  const nums = [
    typeof e.V === 'number' ? `效价 ${e.V.toFixed(2)}` : '',
    typeof e.A === 'number' ? `唤醒 ${e.A.toFixed(2)}` : '',
    typeof e.I === 'number' ? `强度 ${e.I.toFixed(2)}` : '',
  ].filter(Boolean).join('，');
  const tier = Number.isInteger(item?.relation) ? (TIER_WORDS[item.relation] ?? '') : '';
  const neighbors = Array.isArray(ctx.neighbors) ? ctx.neighbors.slice(0, 3).filter(Boolean) : [];
  const mood = ctx.mood?.label ? `此刻的心气：${ctx.mood.label}` : '';
  const situation = typeof ctx.situation === 'string' && ctx.situation ? `当时的场合：${ctx.situation}` : '';

  const system = [
    '你是她的内心。把下面这段经历在心里过一遍，用她自己的口吻记下来。',
    '要求：第一人称；2~5 句；像自己在心里嘀咕，不是在复述别人说了什么。',
    '可以带情绪和判断（她怎么想这件事），但不要编造没发生的事实。',
    '只输出这几句话本身，不要解释、不要标题、不要引号。',
  ].join('\n');

  const user = [
    '【这段经历】',
    String(item?.text ?? '').slice(0, 4000),
    '',
    `【当时的心情】${label}${nums ? `（${nums}）` : ''}`,
    item?.who ? `【说话的人】${item.who}${tier ? `（关系：${tier}）` : ''}` : '',
    situation,
    mood,
    neighbors.length ? `【前面刚发生过】\n${neighbors.map((n) => `- ${n}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');

  return { system, user };
}

/** 按中文句末标点分句（保留标点）。 */
export function splitSentences(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const parts = s.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) ?? [];
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * 校验并清洗模型输出（纯函数）。
 * 不合规返回 null（调用方据此保留 gist 空）。
 */
export function parseGist(raw, config = {}) {
  const cfg = normalizeConfig(config);
  let text = String(raw ?? '').trim();
  if (!text) return null;
  // 去代码块围栏（小模型常加）
  text = text.replace(/^```[a-zA-Z]*\s*|\s*```$/g, '').trim();
  // 去常见前缀
  text = text.replace(/^(?:她心里想|心里想|她想|回答|输出)[：:]\s*/, '').trim();
  // 隐私闸：模型可能复述原文里的 PII，这层必须过
  const safe = sanitizeText(text, { dropUnsafeLines: true, maxChars: cfg.maxGistChars });
  if (!safe.ok) return null;
  const clean = safe.text;
  const sentences = splitSentences(clean);
  if (sentences.length < cfg.minSentences) return null;
  const kept = sentences.slice(0, cfg.maxSentences).join('');
  const out = kept.length > cfg.maxGistChars ? `${kept.slice(0, cfg.maxGistChars)}…` : kept;
  return out.trim() || null;
}

/** 默认模型调用：极简 POST（同 memory-card 的 httpRequestJson，零依赖）。失败一律 null。 */
export function createHttpModelCaller(config = {}) {
  const cfg = normalizeConfig(config);
  return function callModel({ system, user }) {
    const body = JSON.stringify({
      model: cfg.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.4,
      max_tokens: 220,
    });
    return new Promise((resolve) => {
      try {
        const u = new URL(cfg.endpoint);
        if (!/^https?:$/.test(u.protocol)) { resolve(null); return; }
        const isHttps = u.protocol === 'https:';
        const mod = isHttps ? https : http;
        const data = Buffer.from(body, 'utf8');
        const chunks = [];
        let done = false;
        const finish = (v) => { if (!done) { done = true; resolve(v); } };
        const req = mod.request({
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length },
        }, (res) => {
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            if (!raw) { finish(null); return; }
            try { finish(JSON.parse(raw)?.choices?.[0]?.message?.content ?? null); } catch { finish(null); }
          });
        });
        req.on('error', () => finish(null));
        req.setTimeout(cfg.timeoutMs, () => { try { req.destroy(); } catch { /* ignore */ } finish(null); });
        req.write(data);
        req.end();
      } catch { resolve(null); }
    });
  };
}

/**
 * 后台批量概括（async）。返回 { gists: {id: text}, refined, failed }。
 * callModel 依赖注入：生产用 createHttpModelCaller，测试传假函数。
 * 单条失败不影响其它条；全失败返回空 map（不抛）。
 */
export async function refineGists(queue, { config = {}, callModel, contextFor, now = Date.now } = {}) {
  const cfg = normalizeConfig(config);
  if (!cfg.enabled || !Array.isArray(queue) || !queue.length) return { gists: {}, refined: 0, failed: 0 };
  if (typeof callModel !== 'function') return { gists: {}, refined: 0, failed: queue.length };
  const gists = {};
  let refined = 0;
  let failed = 0;
  for (const item of queue) {
    try {
      const ctx = typeof contextFor === 'function' ? (contextFor(item) ?? {}) : {};
      const prompt = buildGistPrompt(item, ctx);
      const raw = await callModel(prompt);
      const gist = parseGist(raw, cfg);
      if (!gist) { failed += 1; continue; }
      gists[item.id] = gist;
      refined += 1;
    } catch {
      failed += 1; // 模型抛错也只算这条失败，不打断整批
    }
  }
  return { gists, refined, failed };
}
