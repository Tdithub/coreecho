/**
 * plugins/coreecho-plus/host/notes.js — 全局注入段：最近两天的日记 + 整理稿锚点
 *
 * 为什么有这一支（用户 2026-12-10 m01533）：
 *   「这个目前只在QQ生效吗，应该是全局端的，在其他场景和会话都可以用」
 *   设计稿 `2026-12-09-diary-positioning.md` §四 标题本来就是「PC 端要接的」，
 *   §七 末条还写了顺序：日记 → 整理稿锚点。所以这两块本该在 DSH 侧有一份，
 *   而不是只躺在 QQ 桥接那份 prompt 里。
 *
 * 落到哪个口子：DSH 的 `systemPrompt.section`
 *   - `text` 允许是函数，agent loop 每个 step 装配时求一次 → 天然「每轮重算」，不用缓存。
 *   - 必须 `interpolate: false`：默认会对 `{{x}}` 做插值，未知引用会让整段 prompt 组装抛错；
 *     她写的日记/标题里出现 `{{` 就会炸掉整轮。
 *   - `name` 要唯一，重复注册直接抛错，所以失败只记日志不重试。
 *
 * **分场景（用户 m01917「记得我们要分场景」→ m01979 选定 A）**
 *   全局段对所有会话都生效，但同一段内容不该给所有地方：
 *     · qq-group / qq-private（公开场合）→ 日记压缩到 ≤420 字，**不给**锚点
 *     · qq-owner（主人私聊）、dsh（她自己的房间）→ 日记 ≤600 字 + 锚点
 *     · dispatch（coreecho_dispatch 的只读子 agent）→ 整段不给，它们只该看到任务
 *   场景靠 `lib/prompt-scenes.js` 那本登记本认（`AssembleContext` 只给 `agent.id`，
 *   scope 是不透明对象，没办法从上下文里读场景）。
 *
 * 单一来源：桥接那份已经把锚点（reviewPromptBlock 的 out.text）与日记摘要（diaryPromptLine）
 * 退掉，见 docs/cases/2026-12-09-review-anchor.md。
 */
import fs from 'node:fs';
import path from 'node:path';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { parseDiaryMarkdown } from '../../../src/diary-md.js?rev=20261224-v51-correction-note-retry';
import { renderDiaryDigest, dayKeyOf } from '../../../core/self-memory.js?rev=20261224-v51-correction-note-retry';
// [localpatch:day-digest] 写日记的参照：当天的 QQ 私聊 + 群聊摘要 + B 站流水（用户 2026-12-18 拍板）。
import { renderDayDigest } from '../../../core/day-digest.js?rev=20261224-v51-correction-note-retry';
// [localpatch:anchors-unified] 2026-12-11 用户拍板「都分开吧，全局统一，要不每个都得改」：
//   内容只由 core 的 composeAnchorLines 一处生成（两个块、两个抬头都由它给），
//   这里和桥接都只是**采纳点**——以后改口径/改阈值只动 core，不用逐场景改。
//   selectReviewAnchors 保留：dev 侧用它挑「整理稿」这一半，勾子那半走 composeAnchorLines。
import { selectReviewAnchors, composeAnchorLines, normalizeReviewConfig, anchorDensityDigest } from '../../../core/review-anchor.js?rev=20261224-v51-correction-note-retry';
import { resolveMemoryCardPaths } from '../../../src/memory-card.js?rev=20261224-v51-correction-note-retry';
import { REVIEW_STORE_FILE } from '../../../src/bridge/review-store.js?rev=20261224-v51-correction-note-retry';
import { readPromptScene, SCENES } from '../lib/prompt-scenes.js?rev=20261224-v51-correction-note-retry';
// 日记本真身的口径只有一份（`<char>/bili/whale-diary.md`，没有 bili 层落 memory），
// 这里复用 host/diary.js 的实现，避免第三处分叉。
import { diaryFileOf } from './diary.js';

/** 段的位置：在她的人格/技能之后、工具说明之前那一带（不抢 persona 的位置）。 */
export const NOTES_ORDER = 1450;

/** 日记摘要：最多两天（设计稿给的是 1~2 天 / ≤800，这里留余量给锚点）。 */
export const NOTES_DIARY_DAYS = 2;
export const NOTES_DIARY_CHARS = 600;
/** 公开场合（群聊 / 非主人私聊）的压缩额度：每次醒来都带一份，不能太长。
 *  [localpatch:diary-digest-fit] 2026-12-18：420 放不下两天（12-16 + 12-17 要 ~505），调到 520；
 *  按天均分后两天都能出现，不再是长的那天把短的那天挤掉。 */
export const NOTES_DIARY_CHARS_PUBLIC = 520;
/** 记忆索引块（两个块合计）的字数上限：与桥接 review 档同口径。 */
export const NOTES_ANCHOR_CHARS = 1200;
/** 密度日志采样：第 1 次 + 每 20 次（与 promptBudget / stage 同一套「超阈值立打 + 平时采样」）。 */
let NOTES_ANCHOR_TICKS = 0;

/**
 * 每个场景给什么。改动这里就等于改「她在哪个地方看得见什么」，动之前先看设计稿 §四。
 * `anchors: false` = 不出现记忆索引块（整理稿标题 + 原文钩子）。
 * `dayDigest: true` = 今天日记还没写时，附上「今天的消息」（私聊 + 群聊摘要 + B 站流水）。
 *   只给主人私聊和她自己的房间（DSH）；公开场合/只读子 agent 不给。
 * `skip: true`     = 整段不出。
 * [2026-12-11 全局统一] 用户要「都分开吧，全局统一，要不每个都得改」：
 *   两个块在各场景**一律都给**（群里也给，她自己看得见自己的稿子），
 *   不再按场景各写一套口径；差异只留在「给不给」这一个布尔上。
 */
export const NOTES_SCENE_RULES = Object.freeze({
  [SCENES.QQ_GROUP]: { diaryDays: NOTES_DIARY_DAYS, diaryChars: NOTES_DIARY_CHARS_PUBLIC, anchors: true },
  [SCENES.QQ_PRIVATE]: { diaryDays: NOTES_DIARY_DAYS, diaryChars: NOTES_DIARY_CHARS_PUBLIC, anchors: true },
  [SCENES.QQ_OWNER]: { diaryDays: NOTES_DIARY_DAYS, diaryChars: NOTES_DIARY_CHARS, anchors: true, dayDigest: true },
  [SCENES.DSH]: { diaryDays: NOTES_DIARY_DAYS, diaryChars: NOTES_DIARY_CHARS, anchors: true, dayDigest: true },
  [SCENES.DISPATCH]: { skip: true },
});

export function sceneRule(scene) {
  return NOTES_SCENE_RULES[String(scene ?? '')] ?? NOTES_SCENE_RULES[SCENES.DSH];
}

const DIARY_HEADER = '【最近两天的日记】';

/**
 * 拼全局段正文。失败一律返回空串（注入是锦上添花，不能因为读不到日记把轮次搞挂）。
 *
 * [localpatch:silent-degradation] 但**降级不等于静默**（docs/PITFALLS.md #168）：
 *   `log` 是给「本该有、却取不到」那类失败留痕的通道（读失败 / JSON 坏 / 目录不对）；
 *   「本来就没有」（文件不存在）仍然一句话不说——这两件事必须能分开，否则又退回到
 *   「日记段消失了但日志干净」的老坑。
 * @param {{memoryDir?: string, reviewConfig?: object, scene?: string, now?: number, log?: (m: string) => void, stateDir?: string}} opts
 * @returns {string}
 */
export function renderNotes({ memoryDir, reviewConfig = {}, scene = SCENES.DSH, now = Date.now(), log = () => {}, person = null, ownerId = '', stateDir = '' } = {}) {
  const rule = sceneRule(scene);
  if (rule.skip) return '';
  const dir = String(memoryDir ?? '');
  const blocks = [];

  // 1) 日记：最近两天（公开场合压到 520 字；按天均分预算，按段落收）
  let diaryEntries = null;
  try {
    const file = diaryFileOf(dir);
    if (file && fs.existsSync(file)) {
      diaryEntries = parseDiaryMarkdown(fs.readFileSync(file, 'utf8'));
      const digest = renderDiaryDigest(diaryEntries, {
        days: rule.diaryDays,
        maxChars: rule.diaryChars,
        now,
      });
      if (digest?.text) blocks.push(`${DIARY_HEADER}\n${digest.text}`);
    } else {
      diaryEntries = [];
    }
  } catch (e) { log(`[notes] 日记取不到（dir=${dir}）：${e?.message ?? e}`); }

  // 2) [localpatch:day-digest] 今天的消息：写日记的参照（只给 qq-owner / dsh，且今天日记还没写）。
  //    为什么放日记后面：她先看到前两天的日记，再看到今天发生了什么——写的时候知道「哪句是今天的」。
  //    读文件失败要留痕（#168），文件不存在算「本来就没有」（静默）。
  if (rule.dayDigest && diaryEntries) {
    const today = dayKeyOf(now);
    const writtenToday = diaryEntries.some((e) => e && e.day === today);
    if (!writtenToday) {
      try {
        const stateDirStr = String(stateDir ?? '');
        if (!stateDirStr) log('[notes] 今天的消息：没有 stateDir，私聊/群聊摘要跳过');
        const socialFile = stateDirStr ? path.join(stateDirStr, 'social-v2.json') : '';
        let social = null;
        if (socialFile && fs.existsSync(socialFile)) {
          try { social = JSON.parse(fs.readFileSync(socialFile, 'utf8')); }
          catch (e) { log(`[notes] 今天的消息：social-v2 读不了（${socialFile}）：${e?.message ?? e}`); }
        }
        const biliFile = path.join(path.dirname(dir), 'bili', 'whale-log.jsonl');
        let biliLog = [];
        if (fs.existsSync(biliFile)) {
          try {
            let bad = 0;
            biliLog = fs.readFileSync(biliFile, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
              try { return JSON.parse(l); } catch { bad += 1; return null; }
            }).filter(Boolean);
            if (bad) log(`[notes] 今天的消息：B站流水有 ${bad} 行坏了（${biliFile}）`);
          } catch (e) { log(`[notes] 今天的消息：B站流水读不了（${biliFile}）：${e?.message ?? e}`); }
        }
        const digest = renderDayDigest({ social, biliLog, day: today, now });
        if (digest?.text) blocks.push(digest.text);
      } catch (e) { log(`[notes] 今天的消息拼装失败（dir=${dir}）：${e?.message ?? e}`); }
    }
  }

  // 3) 记忆索引（两个块，都由 core 一处生成）：
  //    【我整理过的】她的稿子标题 / 【这几件还记得】原文钩子。
  //    [2026-12-11 全局统一] 以前整理稿只有 DSH 会话看得见、钩子只有 QQ 看得见，
  //    两边各写一套口径和抬头——同一个需求要改两处（用户原话：「要不每个都得改」）。
  //    现在两处都调 composeAnchorLines，区别只剩「给不给」这一个开关。
  // [2026-12-11] 读文件在开关之前：坏了要留痕（#168），开关关着也不能把坏文件咽掉
  if (rule.anchors) {
    const pagesFile = path.join(dir, REVIEW_STORE_FILE);
    try {
      let pages = [];
      if (fs.existsSync(pagesFile)) {
        const body = JSON.parse(fs.readFileSync(pagesFile, 'utf8'));
        pages = Array.isArray(body?.pages) ? body.pages : [];
      }
      let records = [];
      try {
        const cardFile = resolveMemoryCardPaths(dir).json;
        if (fs.existsSync(cardFile)) {
          const card = JSON.parse(fs.readFileSync(cardFile, 'utf8'));
          records = Array.isArray(card?.records) ? card.records : [];
        }
      } catch (e) { log(`[notes] 记忆卡取不到（${resolveMemoryCardPaths(dir).json}）：${e?.message ?? e}`); }
      // 开关关着就别算了（读文件已经做过、坏文件已经留痕）
      if (!normalizeReviewConfig(reviewConfig).enabled) return blocks.join('\n\n');
      // 注意：config 必须原样传，`{}` 会被 normalizeReviewConfig 判成 enabled:false → 永远空
      // [localpatch:person-key] 2026-12-11 三把钥匙：认人 + 私密（场景这把已由 NOTES_SCENE_RULES 承担）。
      //   privacy 从 scene 推导：qq-group 是公开场合，其余（私聊/DSH/桌宠）不过筛不标记。
      //   她知道但不说（不是硬筛）——私事单独一组带规则句，主人例外（身份全局公开）。
      const privacy = scene === SCENES.QQ_GROUP ? 'public' : '';
      // [localpatch:review-anchor-memory] 记忆锚点现在是记忆卡里的普通短时记忆：
      //   QQ 场景的记忆卡 prompt 已经会列出【记忆锚点】，notes 这边不再重复列一份；
      //   DSH 场景没有另注记忆卡 prompt，仍由 notes 从记忆卡记录里把锚点标题带上。
      //   还没同步成记录的新页在 DSH 侧仍可由 composeAnchorLines 兜底。
      const qqScene = String(scene).startsWith('qq-');
      const supersededRecordIds = new Set(records
        .filter((r) => r && (Number(r.correctedAt) > 0 || (Array.isArray(r.corrections) && r.corrections.length > 0)))
        .map((r) => String(r.id ?? '').trim()).filter(Boolean));
      for (const r of records) {
        if (r?.source === 'correction') {
          const correctedId = String(r.corrects ?? '').trim();
          if (correctedId) supersededRecordIds.add(correctedId);
        }
      }
      const currentRecords = records.filter((r) => !supersededRecordIds.has(String(r?.id ?? '').trim())
        && !(Number(r?.correctedAt) > 0)
        && !(Array.isArray(r?.corrections) && r.corrections.length > 0));
      // 旧页即便其记忆卡标题已被纠正，也仍算“已同步”；不要把它当未同步页兜底复活。
      const anchorRecords = records.filter((r) => r && (r.source === 'review-anchor' || r.kind === 'review-anchor'));
      const anchorIds = new Set(anchorRecords.map((r) => String(r.sourceId ?? '').trim()).filter(Boolean));
      const correctedAnchorIds = new Set(anchorRecords
        .filter((r) => supersededRecordIds.has(String(r.id ?? '').trim()))
        .map((r) => String(r.sourceId ?? '').trim()).filter(Boolean));
      // QQ 的记忆卡 prompt 已经列了锚点，notes 不重复；还没被插件同步成记录的新页用标题兜底，
      // 免得宿主插件没重载或刚写完那一小段时间里，锚点从提示里消失。已同步过的页不兜底——
      // 即使它沉下去/归档了，也要按记忆卡的生命周期来，不能被旧页捞回来。
      const unsyncedPages = pages.filter((pg) => !anchorIds.has(String(pg?.id ?? '')));
      const currentPages = pages.filter((pg) => !correctedAnchorIds.has(String(pg?.id ?? '').trim()));
      const noteRecords = reviewConfig?.hooks === false
        ? []
        : (qqScene
          ? currentRecords.filter((r) => r?.source !== 'review-anchor' && r?.kind !== 'review-anchor')
          : currentRecords);
      const out = composeAnchorLines({
        pages: qqScene ? unsyncedPages.filter((pg) => !correctedAnchorIds.has(String(pg?.id ?? '').trim())) : currentPages,
        records: noteRecords,
        config: reviewConfig, now, maxChars: NOTES_ANCHOR_CHARS,
        person, privacy, ownerId,
      });
      const lines = Array.isArray(out?.lines) ? out.lines : [];
      // [localpatch:anchor-density] 密度观测跟着出生地走（以前在桥接里打，
      //   现在两块都从这儿出，就该在这儿打；否则 DSH 会话没有任何密度数字）。
      NOTES_ANCHOR_TICKS += 1;
      const dens = anchorDensityDigest(out, {});
      if (dens.over || NOTES_ANCHOR_TICKS % 20 === 1) log(`[notes] ${dens.line}`);
      if (lines.length) blocks.push(lines.join('\n'));
    } catch (e) {
      // 痕迹要能看出是哪一段、去哪找（#168：降级可以，静默不行）
      log(`[notes] 整理稿取不到（${pagesFile}）：${e?.message ?? e}`);
    }
  }

  return blocks.join('\n\n');
}

/** `AssembleContext.agent.id` 可能是字符串或字符串子类型，统一成串再查登记本。 */
function sessionIdOf(context) {
  const id = context?.agent?.id;
  return id === undefined || id === null ? '' : String(id);
}

/**
 * 挂全局段。返回 dispose（插件卸载时调）。
 * @param {any} ctx DSH 插件上下文
 * @param {{enabled?: boolean, log?: (m: string) => void, getReviewConfig?: () => object, memoryDir?: (() => string)|string, stateDir?: string}} opts
 */
export function registerNotes(ctx, { enabled = true, log = () => {}, getReviewConfig, memoryDir, sceneFile, stateDir = '' } = {}) {
  if (!enabled) {
    log('[notes] 关闭');
    return () => {};
  }
  const systemPrompt = ctx.get?.('systemPrompt');
  if (!systemPrompt?.section) {
    log('[notes] 未找到 systemPrompt 服务，全局段未挂');
    return () => {};
  }
  // #168：同一条失败只报一次——注入文本每轮都拼，去重后才不会把日志刷成墙。
  const warned = new Set();
  const warnOnce = (msg) => {
    if (warned.has(msg)) return;
    warned.add(msg);
    log(msg);
  };
  try {
    const dispose = systemPrompt.section({
      name: 'coreecho:notes',
      order: NOTES_ORDER,
      interpolate: false,
      text: (context) => renderNotes({
        memoryDir: typeof memoryDir === 'function' ? memoryDir() : (memoryDir ?? activeMemoryPaths().dir),
        reviewConfig: typeof getReviewConfig === 'function' ? (getReviewConfig?.() ?? {}) : {},
        scene: readPromptScene(sessionIdOf(context), sceneFile ? { file: sceneFile } : {}),
        now: Date.now(),
        log: warnOnce,
        stateDir: typeof stateDir === 'function' ? stateDir() : stateDir,
      }),
    });
    log('[notes] 已挂全局段：最近两天的日记 + 记忆索引（两个块，按场景只开关不重写）');
    return () => {
      try { dispose?.(); } catch { /* ignore */ }
    };
  } catch (e) {
    log(`[notes] 全局段注册失败：${e?.message ?? e}`);
    return () => {};
  }
}
