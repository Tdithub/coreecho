/**
 * 记忆卡（插件宿主侧）—— 唯一维护者。
 *
 * 分工：
 *   · QQ 桥接（独立进程）只做两件事：把「主人消息 / 直接对她说的话 / 有情绪的公开发言」
 *     追加到 `memory-inbox.jsonl`；把 `memory-card-prompt-qq.md` 注入 QQ 提示词。
 *   · 本插件（DSH 宿主进程）定时摄取 inbox + `state/bili-memory.json`，跑每日遗忘整理、
 *     容量压缩，写 memory-card.json / .md / 两份 prompt 文件，并在 80/90/100% 时告警。
 *   · B站调度器每次醒来读 `memory-card-prompt-bili.md`。
 *
 * 只有本模块写记忆卡（单进程内用 promise 链串行化）；桥接只 append 不写卡，避免并发覆盖。
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { BACKUP_DIR, QQ_CONFIG, QQ_STATE_DIR, STATE_DIR, maskPath } from './paths.js';
import {
  activeMemoryPaths, activePlatformStateDir,
} from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
// [localpatch:self-model] 伙伴「自我」shadow：tick 里算一份（只算不注入），落观测行看「她对自己的认知」。
import { buildSelfModel } from '../../../src/self-model.js?rev=20261224-v51-correction-note-retry';
// [localpatch:review-schema] 她的整理稿并进「稳定认知」再预生成 prompt（交接单 §3，路线 D）
import { withReviewSchemas } from '../../../src/review-schema.js?rev=20261224-v51-correction-note-retry';
import { REVIEW_STORE_FILE } from '../../../src/bridge/review-store.js?rev=20261224-v51-correction-note-retry';
import { backupFile, listBackups, readJson, readUnified, writeJsonAtomic, writeTextAtomic } from './store.js';
import {
  DEFAULT_MEMORY_CARD_CONFIG, addManualMemory, addMemoryRecord, archiveDecayedToFull, clearFirstMeeting,
  compactMemoryCard, createEmptyCard, designateFirstMeeting, fullMemoryCardStatus, loadMemoryCard,
  markOwnerNotified, memoryCardStatus, mergeMemories, normalizeMemoryCardConfig,
  readAllFullRecords, recallFullMemory, refreshInitialState, renderFullMemoryCard, renderMemoryCard,
  saveFullMemoryCard, saveMemoryCardOutputs, shouldNotifyOwner,
} from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { inboxGenerations, inboxLockPath, withLock } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
// [localpatch:low-info-sample] 2026-12-12：低信息闸的「被拦样本」走 core 的模块级 sink。
import { memoryCard as coreMemoryCard } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { readMoodValence } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { maintainUserModel, mergeUserModelIntoPrompt } from '../../../src/user-model-maintain.js?rev=20261224-v51-correction-note-retry';
import { mineUserEntries } from '../../../src/user-model-miner.js?rev=20261224-v51-correction-note-retry';
import { diaryImpulse, diaryPromptHint } from '../../../src/diary.js?rev=20261224-v51-correction-note-retry';
import { emergencyState } from '../../../src/emergency-switch.js?rev=20261224-v51-correction-note-retry';
import { recentDegradations } from '../../../src/degradation-log.js?rev=20261224-v51-correction-note-retry';
import { orchestrateMemory, securityRecordFilter, tierRecordFilter } from '../../../src/memory-orchestration.js?rev=20261224-v51-correction-note-retry';
// [localpatch:memory-stage-keep] 记忆自主权（keep / letGo）与分层盘点：一律走 core/index.js 门面
// （直连 src/memory-*.js 会被 test-core-rev-sync 判为跨层裸 import）。
import { keepMemoryRecord, letGoMemoryRecord, postponeDemotion } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
// [localpatch:memory-correction] 第四支笔：纠正（保留原文 + 记正确说法 + 降可信度）
import { correctMemoryRecord, listMemoryCorrections } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { stageInventory, stageOf, pendingDemotions, stageDigest, countReadyToRise, silenceAgeDays } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { createCoreRuntime } from '../../../runtime/index.js';
import { DSH_HOME } from './paths.js';

/**
 * 读 bridge 落的高危/降级事件账本（[localpatch:degradation-log]）。
 *
 * 目录用 STATE_DIR（= <DSH_HOME>/coreecho），与 bridge 的 COREECHO_DIR 是同一个物理目录；
 * 两边都指向这里才有意义。读失败一律返回 []：诊断读不到不该把整轮维护搞挂，
 * 更不能因为读不到就误判成「一切正常」——所以失败时也会留一行 warn。
 *
 * 只取最近 200 条（窗口内够用），at 原样交给 emergencyState 归一。
 */
function readRecentDegradations() {
  try {
    const out = recentDegradations(STATE_DIR, fs, { limit: 200 });
    return Array.isArray(out?.events) ? out.events : [];
  } catch (e) {
    try { console.warn('[emergency] 读降级事件失败（按无事件处理）：', e?.message ?? e); } catch {}
    return [];
  }
}

/**
 * 当前心境的双效价投影（§29 情绪滤镜 / §32 自发回想的输入）。
 *
 * 为什么在插件侧读、而不是桥接侧：prompt 文件是**插件**预渲染的（桥接只读文件），
 * 所以检索时的「此刻心境」必须由写文件的一方提供，否则渲染出来的永远是「没有 V_cur」的
 * 退化成纯 weight 排序——这正是修复前的状况：spontaneous 的 moodStrength 恒为 0，
 * 开不开 spontaneity.enabled 都等于没有情绪滤镜。
 *
 * mood.json 在 `<DSH_HOME>/coreecho/state/mood.json`（bridge.js 的 STATE_DIR 同源）。
 * 失败一律返回 null（滤镜/自发回想退回各自的安全默认），不让心境读不到把整轮维护搞挂。
 */
function currentMoodValence(now = Date.now()) {
  try {
    // readMoodValence 的候选依次是 `<dir>/state/mood.json` 和 `<dir>/mood.json`；
    // 传 COREECHO_DIR（~/.dsh/coreecho）两种布局都能命中。
    const v = readMoodValence(DSH_HOME + path.sep + 'coreecho', fs, null, now);
    return v ?? null;
  } catch {
    return null;
  }
}

const EMPTY_CONFIG = normalizeMemoryCardConfig({});
// 记忆卡维护节拍：1 分钟一次摄取（主人说完话到记忆卡生效的延迟从 ~70 分钟降到 ~20 分钟）。
// 2026-11-25 桌宠板块拆除：不再有「桌宠那边每 15 分钟同步一次」这一节拍依据。
const TICK_MS = 60 * 1000;

/** 当前角色的记忆路径；没有角色系统时回退旧布局。每次调用都重新解析（切换角色后立即生效）。 */
function pathsNow() {
  const p = activeMemoryPaths();
  // [localpatch:low-info-sample] 2026-12-12：被拦样本写到当前角色的记忆目录，
  // 跟着 pathsNow 走——切角色就自动改道，不用额外钩子。
  try { coreMemoryCard.setLowInfoSampleFile(path.join(p.dir, 'low-info-skipped.jsonl')); } catch { /* core 没这接口就只计数 */ }
  return p;
}

/** 当前角色的 B站 行为目录；旧布局回退到仓库 state/。 */
function biliStateDir() {
  return activePlatformStateDir(QQ_STATE_DIR);
}

function biliMemoryFile() {
  return path.join(biliStateDir(), 'bili-memory.json');
}

function normalizeIdList(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,，;；]+/);
  return [...new Set(list.map((item) => String(item ?? '').trim()).filter((item) => /^\d{4,15}$/.test(item)))];
}

/**
 * 私聊读群记忆的运行时边界：白名单/黑名单/主人 QQ 只在这里读，不落进 unified config。
 * 这样用户在设置页只保存“开关 + 可选群号 + 条数”，群清单始终跟 QQ 白名单同步。
 */
export function memoryCardRuntimeSharing() {
  let qq = {};
  try { qq = readJson(QQ_CONFIG, {}) ?? {}; } catch {}
  let unified = {};
  try { unified = readUnified().config ?? {}; } catch {}
  const ownerQQ = String(qq.ownerQQ ?? unified.admin?.qq ?? '').replace(/^private:/i, '').trim();
  // [localpatch:memory-orchestration] 逐会话渲染的安全过滤：开启编排后注入 sectionize，
  // 私密/桌宠记录不进公开场景（B站/群聊）。默认关 = 无 recordFilter = 行为不变。
  const orchestrationOn = unified?.memoryCard?.orchestration?.enabled === true;
  // [localpatch:memory-tier] W 分流：开启后只让 active 层进提示词，vector/archive 层留给向量检索/归档。
  const tierOn = unified?.memoryCard?.tier?.enabled === true;
  let recordFilter = null;
  if (orchestrationOn || tierOn) {
    const sec = orchestrationOn ? securityRecordFilter() : null;
    const tier = tierOn ? tierRecordFilter(unified?.memoryCard?.tier ?? {}) : null;
    recordFilter = (record, ctx) => {
      if (sec && !sec(record, ctx)) return false;
      if (tier && !tier(record, ctx)) return false;
      return true;
    };
  }
  return {
    ownerPrivateKey: /^\d{5,12}$/.test(ownerQQ) ? `private:${ownerQQ}` : '',
    privateAllowedGroups: normalizeIdList(qq.allow?.groups),
    privateDeniedGroups: normalizeIdList(qq.deny?.groups),
    allowAllWhenEmpty: qq.allowAllWhenEmpty === true,
    ...(recordFilter ? { recordFilter } : {}),
  };
}

let chain = Promise.resolve();
let promptCache = new Map();

function serialize(task) {
  const next = chain.then(task, task);
  chain = next.catch(() => {});
  return next;
}

/** 切换角色前等这里清空：保证没有半截维护/压缩正在写旧角色的卡。 */
export function memoryCardIdle() {
  return chain.catch(() => {});
}

export function memoryCardConfig(unified = readUnified().config) {
  return normalizeMemoryCardConfig(unified?.memoryCard ?? EMPTY_CONFIG);
}
/**
 * [localpatch:review-schema] 生成 prompt 之前，把她的整理稿并进「稳定认知」。
 * 只在渲染副本上合并：不落盘、不改 card、平台可见性过滤照旧；review.enabled !== true 时原样返回。
 * 权重由 core 算（一次整理封顶 2.5 份），这里不许手抬。
 */
function cardForPrompt(card, config, now) {
  try {
    const review = readUnified().config?.review ?? {};
    return withReviewSchemas(card, {
      dir: path.dirname(pathsNow().json),
      reviewConfig: review,
      schemaTopN: config?.schema?.schemaTopN,
      now,
    });
  } catch {
    return card;
  }
}
/** [localpatch:review-schema] 空转维护不会重写输出（saveMemoryCardOutputs 的 changed 闸门），
 *  所以「只写了整理」这一路以前要等到下次记忆变化才进得了「稳定认知」。
 *  判据很笨但够用：整理稿比 prompt 文件新，就重渲染一次。 */
export function shouldRefreshForReview({ pagesMtimeMs = 0, promptMtimeMs = 0 } = {}) {
  const pages = Number(pagesMtimeMs) || 0;
  const prompt = Number(promptMtimeMs) || 0;
  if (!pages) return false;
  return prompt <= pages;
}

function refreshPromptForReview(now = Date.now(), config = memoryCardConfig()) {
  try {
    const dir = path.dirname(pathsNow().json);
    let pagesMtimeMs = 0;
    try {
      pagesMtimeMs = fs.statSync(path.join(dir, REVIEW_STORE_FILE)).mtimeMs;
    } catch {
      return { ok: true, skipped: 'no-pages' };
    }
    let promptMtimeMs = 0;
    try {
      promptMtimeMs = fs.statSync(pathsNow().promptQq).mtimeMs;
    } catch {}
    if (!shouldRefreshForReview({ pagesMtimeMs, promptMtimeMs })) return { ok: true, skipped: 'fresh' };
    const card = readCardSafe();
    const merged = cardForPrompt(card, config, now);
    if (merged === card) return { ok: true, skipped: 'no-review-schema' };
    saveMemoryCardOutputs(pathsNow(), merged, config, now, memoryCardRuntimeSharing(), currentMoodValence(now));
    promptCache = new Map();
    return { ok: true, refreshed: true, schemas: merged.schemas?.length ?? 0 };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

export function memoryCardPaths() {
  return { ...pathsNow() };
}

function todayKey(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 备份节流的「上次备份日」，**由备份自己拥有**，不再借用 `card.lastDecayDate`。
 *
 * 为什么不能借：旧实现写的是
 *     if (before && (forceDecay || before.lastDecayDate !== todayKey(now))) backupFile(...)
 * 它假设「每天衰减一次」会让 `lastDecayDate` 前进一天。但衰减那两个函数都被
 * `cfg.legacyDecay === true` 挡着（[localpatch:no-legacy-decay] 改成由遗忘曲线接管），
 * 而这个键**不在 DEFAULT_MEMORY_CARD_CONFIG 里**，线上 config 也没有 → 恒 undefined →
 * 衰减永不跑 → `lastDecayDate` 冻在上一次的值（线上实测冻了 11 天）→ 守卫恒真 →
 * **每 60 秒备份一份 5.8MB 的卡**，backups 涨到 761 文件 / 467MB。
 * 教训：把「节流」建在别人的副作用上，开关一改就静默失效。
 *
 * 所以现在按「备份目录里当前角色组最新一份文件的日期」判断，不写进卡片：
 *   · 卡片是数据，不该为了记「我备份过没有」而每分钟变脏；
 *   · 角色用目录路径哈希隔离，避免 A 角色今天备份后 B 角色被误认为已经备份；
 *   · 正常卡与损坏卡共用该角色当天的同一个名额：坏卡先留原始快照，修好之后
 *     再拷一份就等于一天两份，「每天最多一份」的承诺就废了。
 * compact / pre-catchup 等操作性备份不参与日常节流。
 */
function lastCardBackupDay(cardPaths) {
  try {
    const suffix = crypto.createHash('sha256').update(path.resolve(cardPaths.dir)).digest('hex').slice(0, 10);
    const scopedRe = new RegExp(`^memory-card-${suffix}-(?:corrupt-)?(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z)\\.json$`);
    let latest = 0;
    for (const name of fs.readdirSync(BACKUP_DIR)) {
      const match = scopedRe.exec(name);
      if (!match) continue;
      const stamp = Date.parse(match[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));
      if (Number.isFinite(stamp) && stamp > latest) latest = stamp;
    }
    return latest ? todayKey(latest) : '';
  } catch {
    // 目录还不存在 / 读不了：当成「今天没备份过」，让调用方备份一次（失败自身会打日志）。
    return '';
  }
}

function readBiliEntries() {
  try {
    const raw = JSON.parse(fs.readFileSync(biliMemoryFile(), 'utf8'));
    return Array.isArray(raw?.entries) ? raw.entries : [];
  } catch {
    return [];
  }
}

// [localpatch:preperceive] §13「感知在记忆写入之前」的前置感知（Option A）。
// 分工：salience 由脑线（perceive）算，但**必须在 ingest 之前**；桥接进程写 inbox 时
// 还没到脑线（observe 是摄取之后才跑的），所以只能在本进程算——上一条留下的脑线流当历史。
// 算得出来才把字段写回该行；算不出来（脑线关着 / 空文本）原样返回，闸门 fail-open。
const inboxSalienceCache = new Map(); // 行指纹 -> salience|null
const INBOX_SALIENCE_CACHE_MAX = 8000;
let inboxSalienceProvider = null;

/** 宿主注入前置感知函数：item（解析后的 inbox 行）→ salience(0~1) 或 null。 */
export function setInboxSalienceProvider(fn) {
  inboxSalienceProvider = typeof fn === 'function' ? fn : null;
}

/**
 * 给 inbox 原始行（JSON 文本）补 salience 字段。
 * @param {string[]} lines
 * @param {Function} [salienceOf]
 * @param {Map} [cache]
 * @returns {string[]} 与输入等长的行数组（能算的已带 salience，其余原样）
 */
export function applyInboxSalience(lines, salienceOf = inboxSalienceProvider, cache = inboxSalienceCache) {
  const list = Array.isArray(lines) ? lines : [];
  if (typeof salienceOf !== 'function' || !list.length) return list;
  return list.map((line) => {
    if (typeof line !== 'string' || !line.trim()) return line;
    let item = null;
    try { item = JSON.parse(line); } catch { return line; }
    if (!item || typeof item !== 'object' || Number.isFinite(Number(item.salience))) return line;
    // 指纹用「会话 + 时间 + 消息号 + 正文前 40 字」：同一行跨 tick 复用，不必重算。
    const key = `${item.conversationKey ?? ''}|${item.at ?? ''}|${item.messageId ?? ''}|${String(item.text ?? '').slice(0, 40)}`;
      let value;
    if (cache.has(key)) {
      value = cache.get(key);
    } else {
      let raw;
      try { raw = salienceOf(item); } catch { raw = null; }
      // Number(null) === 0 的坑：null/undefined/'' 一律当「算不出来」，不能变成 0 这条「合法信号」。
      if (raw === null || raw === undefined || raw === '') {
        value = null;
      } else {
        const n = Number(raw);
        // salience 是 0~1 的概率量；超出范围说明给了别的量纲（例如 importance 37~100），宁可丢也不猜。
        value = Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
      }
      // 上限只是防内存慢慢长；到顶就整体清空，代价是重算一轮（可接受）。
      if (cache.size >= INBOX_SALIENCE_CACHE_MAX) cache.clear();
      cache.set(key, value);
    }
    if (value == null) return line;
    return JSON.stringify({ ...item, salience: value });
  });
}

// [localpatch:encode-modulation] 边④ 身份/好感注入：与 salience 同模式，
// item → { relationTier(0~4), likingNet(-1~1) }，算得出才写回该行，否则原样（闸门 fail-open）。
let inboxPersonProvider = null;

/** 宿主注入「身份/好感」函数：item（解析后的 inbox 行）→ { relationTier, likingNet } 或 null。 */
export function setInboxPersonProvider(fn) {
  inboxPersonProvider = typeof fn === 'function' ? fn : null;
}

/** 给 inbox 原始行补 relationTier / likingNet 字段（能算的才补，其余原样）。 */
export function applyInboxPerson(lines, personOf = inboxPersonProvider) {
  const list = Array.isArray(lines) ? lines : [];
  if (typeof personOf !== 'function' || !list.length) return list;
  return list.map((line) => {
    if (typeof line !== 'string' || !line.trim()) return line;
    let item = null;
    try { item = JSON.parse(line); } catch { return line; }
    if (!item || typeof item !== 'object') return line;
    // 已有合法字段（宿主/桥接已算好）就不覆盖
    if (Number.isFinite(Number(item.relationTier)) || Number.isFinite(Number(item.likingNet))) return line;
    let got = null;
    try { got = personOf(item); } catch { got = null; }
    if (!got || typeof got !== 'object') return line;
    const rt = Number(got.relationTier);
    const ln = Number(got.likingNet);
    const hasRt = Number.isFinite(rt) && rt >= 0 && rt <= 4;
    const hasLn = Number.isFinite(ln) && ln >= -1 && ln <= 1;
    if (!hasRt && !hasLn) return line;
    const patch = {};
    if (hasRt) patch.relationTier = rt;
    if (hasLn) patch.likingNet = ln;
    return JSON.stringify({ ...item, ...patch });
  });
}

function readInboxLines() {
  const lines = [];
  // [localpatch:inbox-lock] 桥接在 1MB 时保留两代（inbox → .1 → .2）。维护器按「老 → 新」
  // 读 .2 + .1 + 当前：即使两次轮转都发生在两次整理之间，内容也还在 .2 里，不会丢。
  // （inboxSeen 会去重，读多不会重复入库。）读取本身也在锁内进行，免得读到「改名一半」。
  const inbox = pathsNow().inbox;
  const readAll = () => {
    for (const file of inboxGenerations(inbox)) {
      try {
        const text = fs.readFileSync(file, 'utf8');
        for (const line of text.split('\n')) if (line.trim()) lines.push(line);
      } catch {}
    }
  };
  // 拿不到锁也照读（锁只是避免改名竞争，读多由 inboxSeen 兜）；不阻塞整理。
  withLock(inboxLockPath(inbox), readAll, { opts: { retries: 2, intervalMs: 30 }, fallback: undefined }) ?? readAll();
  return applyInboxPerson(applyInboxSalience(lines.slice(-4000)));
}

function readCardSafe() {
  return loadMemoryCard(pathsNow()) || createEmptyCard();
}

function fullPathsSummary() {
  return {
    jsonl: maskPath(pathsNow().fullJsonl),
    stats: maskPath(pathsNow().fullStats),
    markdown: maskPath(pathsNow().fullMarkdown),
    legacyJson: maskPath(pathsNow().fullJson),
  };
}

/** 读盘 + 状态（只读，不写）。 */
export function memoryCardStatusNow(config = memoryCardConfig()) {
  const card = readCardSafe();
  const status = memoryCardStatus(card, config);
  // 全量卡状态按 JSONL 文件大小/统计计数算，不渲染整份档案（否则 10GB 档案会直接卡死）。
  const full = fullMemoryCardStatus(pathsNow(), config);
  return {
    ...status,
    enabled: config.enabled !== false,
    alertLevel: Math.max(status.level, Number(card.alerts?.level) || 0),
    acknowledgedLevel: Number(card.alerts?.acknowledgedLevel) || 0,
    // 明确告诉界面：日常加载的是衰减卡；全量卡只存档。
    loaded: 'decayed',
    loadedLabel: '衰减记忆卡（日常加载）',
    full,
    paths: {
      json: maskPath(pathsNow().json),
      markdown: maskPath(pathsNow().markdown),
      promptQq: maskPath(pathsNow().promptQq),
      promptBili: maskPath(pathsNow().promptBili),
      inbox: maskPath(pathsNow().inbox),
      ...fullPathsSummary(),
    },
  };
}

/** 给控制台：状态 + 全文 + 最近记录 + 备份。 */
export function memoryCardSnapshot(config = memoryCardConfig(), runtimeSharing = memoryCardRuntimeSharing()) {
  const card = readCardSafe();
  const now = Date.now();
  const status = memoryCardStatus(card, config);
  const records = [...card.records]
    // 初次相遇永远第一；其次置顶；同为置顶按最近活动/重要度排。
    .sort((a, b) => {
      const first = (b.firstMet ? 1 : 0) - (a.firstMet ? 1 : 0);
      if (first) return first;
      const pin = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pin) return pin;
      if (a.pinned && b.pinned) {
        const seen = (Date.parse(b.lastSeenAt) || 0) - (Date.parse(a.lastSeenAt) || 0);
        if (seen) return seen;
      }
      return (b.importance - a.importance) || (Date.parse(b.createdAt) - Date.parse(a.createdAt));
    })
    .slice(0, 80)
    .map((record) => ({
      id: record.id,
      date: record.createdAt,
      platform: record.platform,
      scope: record.scope,
      kind: record.kind,
      title: record.title,
      text: record.text.slice(0, 240),
      importance: record.importance,
      clarity: record.clarity,
      pinned: record.pinned,
      tags: record.tags,
      speaker: record.speaker,
      botReply: record.botReply || '',
      isSelf: record.isSelf === true,
      conversationKey: record.conversationKey || '',
      groupId: record.groupId || '',
      groupName: record.groupName || '',
      private: record.private === true,
      isInitial: record.isInitial === true,
      initialTier: record.initialTier || '',
      initialProbability: record.initialProbability || 0,
      firstMet: record.firstMet === true,
    }));
  return {
    ok: true,
    enabled: config.enabled !== false,
    config,
    // 「现在提示词里加载的是哪张卡」——控制台顶部要一眼看到。
    loaded: 'decayed',
    loadedLabel: '衰减记忆卡（日常加载）',
    status: {
      ...status,
      enabled: config.enabled !== false,
      alertLevel: status.level > 0 ? Math.max(status.level, Number(card.alerts?.level) || 0) : 0,
      acknowledgedLevel: Number(card.alerts?.acknowledgedLevel) || 0,
      loaded: 'decayed',
      loadedLabel: '衰减记忆卡（日常加载）',
      paths: {
        json: maskPath(pathsNow().json),
        markdown: maskPath(pathsNow().markdown),
        promptQq: maskPath(pathsNow().promptQq),
        promptBili: maskPath(pathsNow().promptBili),
        inbox: maskPath(pathsNow().inbox),
        ...fullPathsSummary(),
      },
    },
    markdown: renderMemoryCard(card, { config, full: true, now }),
    promptQq: renderMemoryCard(card, { config, platform: 'qq', maxChars: config.injectMaxChars.qq, now }),
    promptBili: renderMemoryCard(card, { config, platform: 'bili', maxChars: config.injectMaxChars.bili, now }),
    firstMet: (() => {
      const record = card.records.find((item) => item.id === String(card.meta.firstMetEventId ?? ''))
        ?? card.records.find((item) => item.firstMet)
        ?? null;
      return {
        source: card.meta.firstMetSource || 'auto',
        at: card.meta.firstMetAt || card.meta.firstOwnerAt || null,
        recordIds: Array.isArray(card.meta.firstMetRecordIds) ? card.meta.firstMetRecordIds : [],
        eventId: card.meta.firstMetEventId || null,
        title: record?.title || '（自动：最早一条主人互动）',
        preview: record?.text?.slice(0, 200) || '',
        mergedCount: Array.isArray(card.meta.firstMetRecordIds) ? card.meta.firstMetRecordIds.length : 0,
      };
    })(),
    records,
    backups: listBackups(80).filter((item) => item.name.startsWith('memory-card-')
      && !item.name.startsWith('memory-card-full')
      && !item.name.startsWith('memory-card-prompt')),
  };
}

/** 全量卡专用快照：状态 + md 预览（小档案）+ 关键词召回结果。 */
export function fullMemoryCardSnapshot({ q = '', limit = 40, config = memoryCardConfig(), now = Date.now() } = {}) {
  const status = fullMemoryCardStatus(pathsNow(), config, now);
  const recalled = recallFullMemory(pathsNow(), q, { limit });
  let markdown = '';
  let truncated = false;
  if (status.bytes <= config.fullMarkdownMaxBytes) {
    const records = readAllFullRecords(pathsNow(), { maxBytes: config.fullMarkdownMaxBytes }) ?? [];
    markdown = renderFullMemoryCard(records, { now });
  } else {
    markdown = [
      '# 记忆卡（全量存档）',
      '',
      `> 档案 ${(status.bytes / 1024 / 1024).toFixed(1)} MB，超过 md 预览阈值；完整内容见 memory-card-full.jsonl。`,
      '> 用关键词搜索或 recallFullMemory() 读取，不要一次加载整份档案。',
    ].join('\n');
    truncated = true;
  }
  return {
    ok: true,
    loaded: 'decayed',
    loadedLabel: '衰减记忆卡（日常加载）',
    fullLoaded: false,
    note: '全量记忆卡只存档，不参与 QQ / B站 的日常提示词；需要时可按关键词召回。',
    status,
    markdownPreview: markdown.length > 60_000 ? `${markdown.slice(0, 60_000)}\n\n（已截断）` : markdown,
    markdownChars: status.chars,
    markdownTruncated: truncated,
    query: String(q ?? ''),
    records: recalled.map((record) => ({
      id: record.id,
      date: record.createdAt,
      platform: record.platform,
      scope: record.scope,
      kind: record.kind,
      title: record.title,
      text: record.text,
      speaker: record.speaker,
      importance: record.importance,
      tags: record.tags,
      groupId: record.groupId || '',
      groupName: record.groupName || '',
      private: record.private === true,
      conversationKey: record.conversationKey || '',
      archivedAt: record.archivedAt,
      matchScore: record.matchScore,
      botReply: record.botReply || '',
      isSelf: record.isSelf === true,
      isInitial: record.isInitial === true,
      firstMet: record.firstMet === true,
    })),
    corrupt: false,
    paths: fullPathsSummary(),
  };
}

/**
 * [localpatch:forgetting-shadow] 把「假如开了会怎样」写成一行 JSONL（一天一行）。
 *
 * 边界：① 只写聚合数字 + 3 条样例的 id/权重，**不写正文**；② 1MB 滚动成 .1，只留一份历史；
 * ③ 写失败只记日志不抛（观察档不许影响维护主流程）。
 */
function appendForgettingShadow(would, now) {
  try {
    const file = path.join(pathsNow().dir, 'forgetting-shadow.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > 1024 * 1024) {
        try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
        fs.renameSync(file, `${file}.1`);
      }
    } catch {}
    const row = {
      v: 1,
      at: new Date(now).toISOString(),
      records: would.records,
      decayed: would.decayed,
      fading: would.fading,
      forgotten: would.forgotten,
      permanent: would.permanent,
      retained: would.retained,
      minWeight: would.minWeight,
      samples: would.samples,
    };
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (e) {
    console.warn('[forgetting-shadow] 观测写入失败（已忽略）：', e?.message ?? e);
  }
}

/**
 * [localpatch:memory-stage-keep] 维护前后 stage 差 → 掉层提示（与 core 的 demotionNotices 等价）。
 *
 * 为什么要在这里复算一遍，而不是直接用 core 的 notices：
 *   refreshMemoryStages 内部确实产出了 notices，但 maintainMemoryCard 没把它放进返回值——
 *   要拿现成的就得改 core/memory-card.js，而改 core/*.js 必须全仓 bump `?rev=`（模块实例分裂守卫）。
 *   插件手上有维护前（before）和维护后（result.card）两张卡，按同 id 比 stage 是等价的，
 *   而且**只读**：不写卡、不参与结算，跟核心口径一致（只有往下掉才提示，一条 40 字，最多 8 条）。
 */
export function diffStageDemotions(beforeCard, afterCard, { maxItems = 8, maxChars = 40 } = {}) {
  const prev = new Map();
  for (const rec of beforeCard?.records || []) prev.set(rec?.id, stageOf(rec));
  const notices = [];
  const counts = { staging: 0, long: 0, quantum: 0, archive: 0 };
  for (const rec of afterCard?.records || []) {
    const to = stageOf(rec);
    if (counts[to] != null) counts[to] += 1;
    const from = prev.get(rec?.id);
    if (!from || from === to || to === 'long') continue; // 晋升不是提示对象
    if (notices.length >= maxItems) continue; // 计数走完全部记录，只是不再收提示（别用 break，否则 counts 被截断）
    notices.push({
      id: rec?.id ?? null,
      gist: String(rec?.gist ?? rec?.text ?? '').trim().slice(0, maxChars),
      from,
      to,
      weight: Math.round((Number(rec?.weight) || 0) * 100) / 100,
    });
  }
  return { notices, counts };
}

/** 按层数一遍（只读；盘点接口用，跟 diffStageDemotions 的 counts 同口径）。 */
export function stageCountsOf(card) {
  const counts = { staging: 0, long: 0, quantum: 0, archive: 0 };
  for (const rec of card?.records || []) {
    const stage = stageOf(rec);
    if (counts[stage] != null) counts[stage] += 1;
  }
  return counts;
}

/**
 * [localpatch:memory-stage-obs] 掉层观测落盘（2026-12-08 用户定：jsonl append，同 ops-log 纪律）。
 *
 * 为什么是 append 而不是每轮覆盖快照：被覆盖的快照只有「现在」——她掉过什么、掉了多少次、
 * 第一波欠账跟第二天稳态的差别，全都会被下一次维护冲掉。append 才有序列。
 * 每行一条事件，字段就是认知块要显示的那几样：{id, gist, from, to, reason, weight} + 时间戳。
 *
 * 边界（同 appendForgettingShadow）：① 只写结构摘要（id + ≤40 字 gist），不写记忆正文；
 * ② 1MB 滚动成 .1（留一代，够复盘一轮）；③ 写失败只 warn 不抛 —— 观察档不许影响维护主流程。
 */
function appendStageDemotions(notices, now) {
  if (!Array.isArray(notices) || notices.length === 0) return 0;
  const file = path.join(pathsNow().dir, 'stage-demotions.jsonl');
  const at = new Date(now).toISOString();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > 1024 * 1024) {
        try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
        fs.renameSync(file, `${file}.1`);
      }
    } catch {}
    const rows = notices.map((n) => JSON.stringify({
      v: 1,
      at,
      // [localpatch:stage-pending] 双事件口径（3e 契约）：proposed=挂起提议，bridge 攒批问她；
      //   confirmed=已落档。旧行没有 kind → 按 confirmed 读（历史上的都是真掉档，不该被当待办重复问）。
      kind: n?.kind === 'proposed' ? 'proposed' : 'confirmed',
      id: n?.id ?? null,
      gist: String(n?.gist ?? '').trim().slice(0, 40),
      from: n?.from ?? '',
      to: n?.to ?? '',
      reason: String(n?.reason ?? ''),
      weight: Math.round((Number(n?.weight) || 0) * 100) / 100,
      // 提议挂起的时间点：桥接靠它算「这条问过多久了」，不用自己维护状态。
      pendingSince: Number(n?.pendingSince) > 0 ? Number(n.pendingSince) : undefined,
    }));
    fs.appendFileSync(file, `${rows.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
    return rows.length;
  } catch (e) {
    console.warn('[memory-stage-obs] 掉层观测写入失败（已忽略）：', e?.message ?? e);
    return 0;
  }
}

/**
 * [localpatch:memory-stage-obs] 档位分布快照（设计稿验收 T9 的「一致性」那一半）。
 *
 * 为什么要单独留一份 .json：`.jsonl` 是事件流（append-only，只回答「谁掉下来了」），
 * 想知道「现在各档各多少人」得自己扫全表重算。这份快照就是那个数的一行答案。
 *
 * 2026-12-09 之前这份 .json **没有任何写入者**——它是 jsonl 迁移前留下的旧快照，
 * 一直停在 12-07 的数字上（staging 640/long 0，而卡片真实是 1152/87）。清单拿它比对，
 * 看着像「下沉机制从没跑过」，其实只是没人写。补上写入端，旧文件才不再是谎话。
 */
function writeStageCountsSnapshot(counts, pending, now) {
  const file = path.join(pathsNow().dir, 'stage-demotions.json');
  const tmp = `${file}.tmp`;
  const body = {
    v: 1,
    counts: counts || {},
    // 还在等她表态的提议条数。**按卡片数**，不是按「本轮 notices」——
    // 安静的一轮里 notices 是空的，可卡上明明还挂着十几条待表态，读的人会以为清空了。
    pending: Number(pending) > 0 ? Number(pending) : 0,
    updatedAt: new Date(now).toISOString(),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(body)}\n`, { encoding: 'utf8', mode: 0o600 });
    // 原子替换：半截文件比旧数字更糟（读的人分不清是坏了还是没更新）
    fs.renameSync(tmp, file);
    return body;
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    console.warn('[memory-stage-obs] 档位快照写入失败（已忽略）：', e?.message ?? e);
    return null;
  }
}

/**
 * [localpatch:self-model] 伙伴「自我」shadow 观测：一天一行，只记聚合 + 摘要，不记正文。
 * 边界同 forgetting-shadow：① 只写结构摘要（世界观/价值观/状态），不写记忆正文；② 1MB 滚动 .1；
 * ③ 写失败只记日志不抛（观察档不影响维护主流程）。
 */
function appendSelfModelShadow(model, now) {
  try {
    const file = path.join(pathsNow().dir, 'self-model-shadow.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > 1024 * 1024) {
        try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
        fs.renameSync(file, `${file}.1`);
      }
    } catch {}
    const row = {
      v: 1,
      at: new Date(now).toISOString(),
      role: String(model?.identity?.role ?? ''),
      persona: String(model?.identity?.persona ?? '').slice(0, 80),
      values: (model?.values ?? []).slice(0, 4).map((v) => `${v.label}${v.direction === '回避' ? '↓' : '↑'}`),
      worldviewCount: (model?.worldview ?? []).length,
      worldviewTop: (model?.worldview ?? []).slice(0, 3).map((w) => w.text),
      mood: model?.state?.mood ?? null,
      purposes: model?.state?.purposes ?? [],
      text: String(model?.text ?? '').slice(0, 400),
    };
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (e) {
    console.warn('[self-model-shadow] 观测写入失败（已忽略）：', e?.message ?? e);
  }
}

/**
 * 日记冲动提示（MEMORY-ARCHITECTURE §16 / CHANGELOG 1.3.0）：
 * 冲动是**软信号**——算出来只往提示词里递一句「想写就写」，不替她写，也不定时逼她写。
 * 递法是单独一个小文件（diary-hint.md），由桥接拼提示词时追加；不碰 prompt-qq.md 的节流契约。
 */

/** 上一次写日记的时间（diary.jsonl 最后一条的 at；读不到就看文件 mtime）。 */
export function lastDiaryAt(diaryFile) {
  try {
    const raw = String(fs.readFileSync(diaryFile, 'utf8') ?? '');
    const lines = raw.split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const at = Date.parse(JSON.parse(lines[i])?.at);
        if (Number.isFinite(at)) return at;
      } catch { /* 坏行跳过 */ }
    }
  } catch { /* 没有日记文件 = 从没写过 */ }
  try {
    return fs.statSync(diaryFile).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 日记提示单独落一个小文件（`<char>/memory/diary-hint.md`），由桥接拼提示词时追加。
 * 为什么不写进 prompt-qq.md：那份文件是「空转不许重写」的节流契约（mtime 不能当心跳），
 * 冲动分每天都会变一点，混进去会让节流失效；单独文件按内容比较，没变就不碰磁盘。
 */
export function diaryHintFile(dir) {
  return dir ? path.join(dir, 'diary-hint.md') : '';
}

/** 写日记提示；hint 为空删文件；内容没变就不写。 */
export function writeDiaryHint(dir, hint, fsMod) {
  const file = diaryHintFile(dir);
  if (!file || !fsMod) return { ok: false, reason: 'missing-dir-or-fs' };
  const next = String(hint ?? '').trim();
  let prev = null;
  try { prev = String(fsMod.readFileSync(file, 'utf8') ?? '').trim(); } catch { prev = null; }
  if (!next) {
    if (prev === null) return { ok: true, unchanged: true };
    try { fsMod.rmSync ? fsMod.rmSync(file, { force: true }) : fsMod.unlinkSync(file); return { ok: true }; } catch (e) { return { ok: false, reason: String(e?.message ?? e) }; }
  }
  if (prev === next) return { ok: true, unchanged: true };
  try {
    fsMod.mkdirSync?.(dir, { recursive: true });
    fsMod.writeFileSync(file, `${next}\n`, 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}

/**
 * [localpatch:review-anchor-memory] 读记忆锚点页给 core 同步标题记录。
 * 读失败只返回错误，不阻断记忆卡维护（锚点页坏了不该把整张卡搞挂）。
 */
function readReviewPages() {
  // review 关掉时不再把旧页同步回来（已经进卡的锚点按普通记忆继续过日子，本身不删）。
  try {
    if (readUnified().config?.review?.enabled !== true) return { pages: [], error: '' };
  } catch {}
  const file = path.join(pathsNow().dir, REVIEW_STORE_FILE);
  try {
    if (!fs.existsSync(file)) return { pages: [], error: '' };
    const body = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { pages: Array.isArray(body?.pages) ? body.pages : [], error: '' };
  } catch (e) {
    return { pages: [], error: String(e?.message ?? e) };
  }
}

/** 真正跑一次维护；并发调用会排队，不会互相覆盖。 */
export function runMemoryCardMaintenance({ forceDecay = false, config = memoryCardConfig(), now = Date.now(), runtimeSharing = memoryCardRuntimeSharing() } = {}) {
  return serialize(async () => {
    // [localpatch:emergency-switch] 安全总闸：一键全断。出事（manualOff）时清空注入块并停止维护，
    // 与「关掉记忆卡」同待遇——桥接只认文件，留着旧文件等于「总闸关了但提示词还在」。
    // 事件来自 bridge 写的 degradation-log（同一份账本）：OOM / 疑似泄露 / 崩溃循环。
    // 修之前这里是 events: []，autoTrip 永远数出 0 —— 熔断器是个摆设（2026-12-04 审计确认）。
    // at 在磁盘上是 ISO 字符串，countHighRisk 现在两种都认（见 src/emergency-switch.js eventTimeMs）。
    const emergencyEvents = readRecentDegradations();
    const emergency = emergencyState({ config: (readUnified().config ?? {}).emergency ?? {}, events: emergencyEvents, now });
    if (emergency.off) {
      try { writeTextAtomic(pathsNow().promptQq, ''); } catch {}
      try { writeTextAtomic(pathsNow().promptBili, ''); } catch {}
      // 群块也必须清：reserved2 下桥接只要读到 map 就直接用、不回退全局块
      // （src/bridge.js 的 groups-prompt 分支）。漏这一步等于「总闸关了但群里还在注入旧记忆」。
      try {
        writeTextAtomic(path.join(pathsNow().dir, 'memory-card-prompt-qq-groups.json'),
          `${JSON.stringify({ version: 1, updatedAt: new Date(now).toISOString(), blocks: {} }, null, 2)}\n`);
      } catch {}
      promptCache = new Map();
      return { ok: true, emergencyOff: true, reason: emergency.reason, highRisk: emergency.highRisk, status: memoryCardStatusNow(config) };
    }
    if (config.enabled === false) {
      // 关掉记忆卡时要清空注入块：桥接只认文件，留着旧文件等于「设置关了但提示词还在」。
      try { writeTextAtomic(pathsNow().promptQq, ''); } catch {}
      try { writeTextAtomic(pathsNow().promptBili, ''); } catch {}
      try {
        writeTextAtomic(path.join(pathsNow().dir, 'memory-card-prompt-qq-groups.json'),
          `${JSON.stringify({ version: 1, updatedAt: new Date(now).toISOString(), blocks: {} }, null, 2)}\n`);
      } catch {}
      promptCache = new Map();
      return { ok: true, disabled: true, status: memoryCardStatusNow(config) };
    }
    fs.mkdirSync(pathsNow().dir, { recursive: true });
    const before = loadMemoryCard(pathsNow());
    // 坏卡不能静默覆盖：先留一份原始文件（load 失败时 before=null），但每天只保留一次原始快照。
    const hasCardFile = fs.existsSync(pathsNow().json);
    const corrupt = !before && hasCardFile;
    const needsDailyBackup = lastCardBackupDay(pathsNow()) !== todayKey(now);
    if (hasCardFile && needsDailyBackup) {
      const scope = crypto.createHash('sha256').update(path.resolve(pathsNow().dir)).digest('hex').slice(0, 10);
      const label = `memory-card-${scope}${corrupt ? '-corrupt' : ''}`;
      try { backupFile(pathsNow().json, label, now); } catch {}
    }
    // 全量卡是 append-only JSONL，不做整份备份；每天备份很小的 stats 文件即可。
    try {
      const stat = fs.statSync(pathsNow().fullStats);
      if (new Date(stat.mtimeMs).toLocaleDateString('sv-SE') !== todayKey(now)) {
        backupFile(pathsNow().fullStats, 'memory-card-full-stats');
      }
    } catch {}
    // ── 维护委托给 runtime（Layer 1.5）───────────────────────────────────────
    // 为什么不再自己按顺序调 core：那四步（摄取→重判→重巩固→好感重算）就是「核心怎么跑起来」，
    // 已经从插件壳抽到 runtime/ 了。插件在这里只提供**宿主才知道**的东西：收件箱怎么读
    // （多代轮转 + 锁）、B站条目从哪来、私聊读群记忆的共享策略、此刻心境。
    // 这样桌面宿主与插件宿主跑的是同一份 tick 顺序，不会两边慢慢长歪。
    const runtime = createCoreRuntime({
      memoryPaths: pathsNow(),
      config: { memoryCard: config },
      now: () => now,
      readInboxLines,
      readBiliEntries,
      runtimeSharing,
      refineEmotion: true,
    });
    const reviewPagesRead = readReviewPages();
    const tick = await runtime.tick({ forceDecay, mood: currentMoodValence(now), reviewPages: reviewPagesRead.pages });
    if (!tick.ok) {
      // 主流程失败：保持旧语义——抛给调用方，带上 code/hint，日志里能直接看到原因。
      const failure = new Error(tick.error || '记忆卡维护失败');
      failure.code = tick.code;
      failure.hint = tick.hint;
      throw failure;
    }
    const result = tick.raw;
    if (reviewPagesRead.error) result.reviewAnchorReadError = reviewPagesRead.error;
    result.refinedEmotion = tick.refined;
    result.affectUpdated = tick.affectUpdated;
    result.reconUpdated = tick.reconsolidated;
    // 三步微调的失败不中断维护（runtime 也是这样定的），但必须挂在结果上，不许静默。
    if (tick.errors?.refine) result.refineError = tick.errors.refine;
    if (tick.errors?.reconsolidate) result.reconError = tick.errors.reconsolidate;
    if (tick.errors?.affect) result.affectError = tick.errors.affect;
    if (tick.errors?.save) result.saveError = tick.errors.save;
    promptCache = new Map();
    // [localpatch:memory-stage-keep] 掉层观测（3b 的「读」侧）：落盘给桥接进程看的 jsonl。
    //   纪律同 ops-log / forgetting-shadow：append-only、一条事件一行、1MB 滚动 .1、0600、
    //   写失败只记日志不抛（观察档不许挂维护主流程），但错误要挂在 result 上（失败必须可见）。
    //   数据源是 core 新放出来的 result.stage.notices（带 reason，白名单见 core/memory-card.js 的 stage 段）；
    //   只有 core 还是旧模块（拿不到 notices）时才退回 diffStageDemotions，并把 reason 标成 unknown 以免骗人。
    try {
      const stageSnapshot = diffStageDemotions(before, result.card);
      const fromCore = Array.isArray(result.stage?.notices) ? result.stage.notices : null;
      // [localpatch:stage-pending] 双事件透传（3e 契约）：core 的 notices 已带 kind
      //   'proposed'（挂起提议，等她表态）/ 'confirmed'（超时落档）。这里只补「提议的年龄」，
      //   让桥接能算「她多久没理这条」——不补的话同一提议每跳都被当成新事件重复问。
      const pendAt = new Map();
      for (const rec of result.card?.records || []) {
        const p = rec?.pendingDemotion;
        if (p && rec?.id) pendAt.set(String(rec.id), Number(p.at) || 0);
      }
      const notices = (fromCore ?? stageSnapshot.notices.map((n) => ({ ...n, reason: 'unknown' })))
        .map((n) => (n.kind === 'proposed' && n.id && pendAt.get(String(n.id))
          ? { ...n, pendingSince: pendAt.get(String(n.id)) }
          : n));
      appendStageDemotions(notices, now);
      result.stageNotices = notices;
      result.stageCounts = stageSnapshot.counts;
      // 档位分布快照：让「现在各档多少人」有个直接读的地方，不用每次扫 1239 条记录。
      // 待表态条数按卡片数（安静的一轮 notices 为空，但卡上可能还挂着提议）。
      const pendingCount = (result.card?.records || []).filter((r) => r?.pendingDemotion).length;
      result.stageCountsSnapshot = writeStageCountsSnapshot(result.stageCounts, pendingCount, now);
    } catch (e) {
      result.stageNoticesError = String(e?.message ?? e);
    }
    // [localpatch:forgetting-shadow] 观察档一行/天：只记聚合数字与 3 条样例（id/权重，无正文）。
    // 这行是**宿主审计**（写进插件的数据目录），不属于核心，所以留在插件侧。
    try {
      const fg = tick.forgetting;
      if (fg && fg.shadow === true && fg.skipped !== true && fg.would) {
        appendForgettingShadow(fg.would, now);
        result.forgettingShadow = fg.would;
      }
    } catch (e) {
      result.forgettingShadowError = String(e?.message ?? e);
    }
    // [localpatch:self-model] 伙伴「自我」shadow：只算不注入（不碰提示词、不改行为）。
    // 默认关（config.selfModel.enabled !== true 时零开销）；开启后把「她对自己的认知」落观测行。
    // persona 文本暂从 character-persona 读不到就传空——价值观/人格摘要留待接 persona 后再补。
    try {
      if (config?.selfModel?.enabled === true) {
        const sm = buildSelfModel({
          schemas: result.card?.schemas ?? [],
          stance: null,          // 暂用 DEFAULT_STANCE（中立）；接 persona 后再 deriveStanceFromPersona
          personaText: '',
          mood: currentMoodValence(now),
          // [localpatch:intent-log] 意图已落盘（bridge 的 STATE_DIR/intentions.jsonl）；
          // 这里暂空——待 bridge 与插件 STATE_DIR 路径统一后，再读最近意图喂进来。
          purposes: [],
        });
        appendSelfModelShadow(sm, now);
        result.selfModel = sm;
      }
    } catch (e) {
      result.selfModelError = String(e?.message ?? e);
    }
    // [localpatch:user-model] 定期重算“她自己写的用户认知卡”并注入提示词。
    // 默认关（config.userModel.enabled !== true 时零开销）；开启后从跨会话记录重算、
    // 原子写 user-model.json，并把渲染块幂等合并进 QQ / B站 提示词文件。
    let userModel = null;
    try {
      if (config?.userModel?.enabled === true) {
        // 生产者：从跨会话记录里挖「明确说法」（喜欢/讨厌/住在/别…），只出带逐字引文的条目。
        // 挖到的先按 id 合并进卡，再由 maintainUserModel 统一评级——stable 要有 ≥2 条证据且跨 ≥7 天。
        let mined = null;
        try {
          mined = mineUserEntries({ records: result.card?.records ?? [], config: config?.userModel ?? {}, now });
        } catch (e) {
          result.userModelMineError = String(e?.message ?? e);
        }
        const um = maintainUserModel({ paths: pathsNow(), card: result.card, config, now, fsMod: fs, minedEntries: mined?.entries ?? null });
        if (um.ok) {
          mergeUserModelIntoPrompt(pathsNow().promptQq, um.qqBlock, fs);
          mergeUserModelIntoPrompt(pathsNow().promptBili, um.biliBlock, fs);
          userModel = { entries: um.entries, changed: um.changed, mined: mined?.stats ?? null };
        }
      }
    } catch (e) {
      result.userModelError = String(e?.message ?? e);
    }
    // [localpatch:diary-hint] 日记本：只递「想写就写」的软提示，不替她写、不定时（设计 §16）。
    // 笔在 agent-toolbox（write_diary / read_diary），由 registerOptionalTools 挂成 DSH 工具；
    // 这里只算冲动分（强情绪 / 今天有重要事件 / 距上次 ≥6h / 夜深），worthWriting 才进提示词。
    let diaryHint = null;
    try {
      const diaryCfg = config?.diary ?? {};
      if (diaryCfg.enabled !== false && diaryCfg.hint !== false) {
        const diaryFile = path.join(pathsNow().dir, 'diary.jsonl');
        const impulse = diaryImpulse({
          mood: currentMoodValence(now),
          recentRecords: result.card?.records ?? [],
          lastDiaryAt: lastDiaryAt(diaryFile),
          now,
          config: diaryCfg.impulse,
        });
        const hint = impulse?.worthWriting ? diaryPromptHint(impulse) : '';
        const written = writeDiaryHint(pathsNow().dir, hint, fs);
        diaryHint = {
          worthWriting: impulse?.worthWriting === true,
          score: impulse?.score ?? 0,
          reasons: impulse?.reasons ?? [],
          hintChanged: written?.unchanged !== true,
        };
      }
    } catch (e) {
      result.diaryHintError = String(e?.message ?? e);
    }
    if (diaryHint) result.diaryHint = diaryHint;
    // [localpatch:memory-orchestration] 外层联动编排（诊断/影子模式）。
    // 默认关（config.orchestration.enabled !== true 时零开销）。开启后按主人 + 私聊场景
    // 跑一遍 场景→人物→安全→调制→分层→归层，把结果挂到返回值供日志/诊断，暂不改渲染行为。
    let orchestration = null;
    try {
      if (config?.orchestration?.enabled === true) {
        const records = (result.card?.records ?? []).map((r) => {
          const t = r.createdAt ? Date.parse(r.createdAt) : NaN;
          return {
            id: r.id, weight: r.weight, private: r.private === true, scope: r.scope,
            ageDays: Number.isFinite(t) ? Math.max(0, (now - t) / 86400000) : 0,
          };
        });
        orchestration = orchestrateMemory({
          config: { enabled: true, tier: config.orchestration.tier, budget: config.orchestration.budget },
          sceneInput: { key: 'private:1', isPrivate: true },
          personInput: { name: config.ownerLabel ?? '土豆', isOwner: true, relationTier: 4, likingNet: 1 },
          records,
        });
      }
    } catch (e) {
      result.orchestrationError = String(e?.message ?? e);
    }
    return {
      ok: true,
      changed: tick.changed,
      refinedEmotion: tick.refined,
      affectUpdated: tick.affectUpdated,
      reconUpdated: tick.reconsolidated,
      addedBili: result.bili,
      addedQq: result.qq,
      addedPet: result.pet ?? 0,
      // [localpatch:low-salience-count] 本轮被选择性编码挡下的条数 + 当时的阈值（只用于日志说明）。
      skippedLowSalience: result.skippedLowSalience ?? 0,
      // [localpatch:low-info-count] 2026-12-12：同一个坑再踩一次——这个手写映射会静默丢字段，
      //   丢了以后日志不会报错，只是永远不响（和 stage 那次一模一样）。
      skippedLowInfo: result.skippedLowInfo ?? 0,
      selectiveEncodingTheta: normalizeMemoryCardConfig(config).selectiveEncoding?.theta,
      addedFull: result.full?.added ?? 0,
      status: memoryCardStatusNow(config),
      fullStatus: result.full?.status ?? fullMemoryCardStatus(pathsNow(), config, now),
      userModel,
      orchestration,
      card: result.card,
      // [localpatch:t9-observability] 分层结算必须**带出**返回值：以前这里漏了 stage，
      //   计时器那侧 `stageDigest(result.stage)` 永远拿到 undefined → 日志天天写
      //   「[stage] disabled（stage.enabled 不是 true）」，看着像配置没开，实际是字段没传出来。
      //   2026-12-11 点火时抓到：core 明明返回了 stage（enabled:true），插件这层把它丢了。
      stage: result.stage ?? { enabled: false },
      stageNotices: result.stageNotices ?? [],
      stageCounts: result.stageCounts ?? null,
      stageCountsSnapshot: result.stageCountsSnapshot ?? null,
      // 观测落盘失败也别静默（#168）：失败原因要能顺管道回到日志/返回值。
      stageNoticesError: result.stageNoticesError ?? null,
    };
  });
}

/** 手动压缩到目标比例（默认 80%）。 */
export function compactMemoryCardNow({ targetRatio = 0.8, config = memoryCardConfig(), now = Date.now(), runtimeSharing = memoryCardRuntimeSharing() } = {}) {
  return serialize(async () => {
    const card = readCardSafe();
    try { backupFile(pathsNow().json, 'memory-card-before-compact'); } catch {}
    const archived = archiveDecayedToFull(pathsNow(), card, config, now);
    const steps = compactMemoryCard(card, config, { targetRatio, now });
    card.lastMaintenanceAt = new Date(now).toISOString();
    const saved = saveMemoryCardOutputs(pathsNow(), cardForPrompt(card, config, now), config, now, runtimeSharing, currentMoodValence(now));
    saveFullMemoryCard(pathsNow(), config, now);
    promptCache = new Map();
    return { ok: true, steps, archived, ...saved, status: memoryCardStatusNow(config) };
  });
}

/** 置顶 / 取关置顶 / 忘记 / 确认告警 / 手动加一条。 */
export function applyMemoryCardAction(action, payload = {}, { config = memoryCardConfig(), now = Date.now(), runtimeSharing = memoryCardRuntimeSharing() } = {}) {
  return serialize(async () => {
    const card = readCardSafe();
    // 忘记前先归档：刚加进来还没被维护器扫到的记录，也不能因为「忘记」而丢失全量副本。
    let archived = archiveDecayedToFull(pathsNow(), card, config, now);
    let changed = false;
    let outcome = {};
    if (action === 'pin') {
      const record = card.records.find((item) => item.id === String(payload.id ?? ''));
      if (!record) return { ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新记忆卡后重试' };
      record.pinned = payload.pinned !== false;
      // firstMet 是锚点标记，不随用户取消置顶而丢失；pinned 才是用户选择。
      record.anchor = record.firstMet ? true : record.pinned;
      changed = true;
    } else if (action === 'forget') {
      const id = String(payload.id ?? '');
      const before = card.records.length;
      card.records = card.records.filter((item) => item.id !== id);
      if (card.records.length === before) {
        return { ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新记忆卡后重试；如果它已被自动清理，不用重复操作' };
      }
      // 删除的可能是初次相遇；让下一条最早的主人互动接管，避免 meta 指向不存在的记录。
      refreshInitialState(card);
      card.stats.forgotten = (Number(card.stats.forgotten) || 0) + 1;
      changed = true;
    } else if (action === 'ack') {
      const level = Math.max(0, Math.min(3, Number(payload.level) || Number(card.alerts?.level) || 0));
      card.alerts.acknowledgedLevel = level;
      card.alerts.acknowledgedAt = new Date(now).toISOString();
      changed = true;
    } else if (action === 'add') {
      const result = addManualMemory(card, {
        text: String(payload.text ?? ''),
        title: String(payload.title ?? ''),
        importance: payload.importance,
        scope: payload.scope,
        tags: Array.isArray(payload.tags) ? payload.tags : [],
      }, config, now);
      if (!result.added) return { ok: false, error: '内容为空或重复' };
      changed = true;
    } else if (action === 'ingest-record') {
      // [localpatch:purpose-cooled-link] 3g-3：桥接送来一条「已经算好情绪」的记录，走正式入库口径。
      // 与 add 的区别：不算手工添加、不重判情绪（input.emotion 由调用方按规则给），
      // 去重按 sourceId —— 同一话题一天只沉淀一条，重复只刷新 lastSeenAt。
      const record = payload?.record && typeof payload.record === 'object' ? payload.record : null;
      if (!record || !String(record.text ?? '').trim()) return { ok: false, error: '记录为空' };
      const result = addMemoryRecord(card, record, config, now);
      if (!result.record) return { ok: true, added: false, skipped: String(result.skipped ?? '') };
      outcome = {
        added: result.added === true,
        deduped: result.added === false,
        recordId: result.record.id ?? null,
      };
      changed = true;
    } else if (action === 'set-first-meet') {
      // 归档已在方法开头做过：多选合并时原记录可以从衰减卡安全移除。
      const result = designateFirstMeeting(card, payload.ids, { now });
      if (!result.ok) return result;
      outcome = { merged: result.merged, removed: result.removed, eventId: result.event?.id };
      changed = true;
    } else if (action === 'keep') {
      // [localpatch:memory-stage-keep] 主动保留：W += boost、沉默钟归零、keepCount+1，量子层浮回感时。
      const result = keepMemoryRecord(card, String(payload.id ?? ''), { boost: Number(payload.boost) || 1, now });
      if (!result.kept) {
        return { ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新记忆卡后重试；已被自动清理的记录留不住' };
      }
      outcome = { kept: result };
      changed = true;
    } else if (action === 'let-go') {
      // [localpatch:memory-stage-letgo] 主动放手：down（默认，降一档+压 W）/ suppress（压抑）/ archive（真忘）。
      const result = letGoMemoryRecord(card, String(payload.id ?? ''), { mode: String(payload.mode ?? 'down'), now });
      if (!result.letGo) {
        return { ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新记忆卡后重试；它可能已经被自动清理了' };
      }
      outcome = { letGo: result };
      changed = true;
    } else if (action === 'correct') {
      // [localpatch:memory-correction] 她发现记错了：原文不动、可信度下降、
      // 给了正确说法就另存一条记忆（corrects 指回原文）。
      const result = correctMemoryRecord(card, String(payload.id ?? ''), {
        note: String(payload.note ?? ''),
        correctedText: String(payload.text ?? ''),
        now,
      });
      if (!result.ok) {
        if (result.reason === 'not-found') return { ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新记忆卡后重试；它可能已经被自动清理了' };
        if (result.reason === 'empty-correction') return { ok: false, code: 'CORRECTION_EMPTY', error: '纠正必须带一句说明或正确说法', hint: '填写 note 或正确说法后重试' };
        return { ok: false, code: 'CORRECTION_WRITE_FAILED', error: result.error || '纠正未保存', hint: result.hint || '原记忆保持不变；检查容量或重复内容后重试' };
      }
      outcome = { correction: result };
      changed = true;
    } else if (action === 'corrections') {
      // 回看纠正史（只读，不改卡）：原文 + 每次纠正的说明与正确说法
      const result = listMemoryCorrections(card, String(payload.id ?? ''));
      if (!result.ok) {
        return { ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新记忆卡后重试' };
      }
      return { ok: true, changed: false, outcome: { corrections: result }, card };
    } else if (action === 'postpone') {
      // [localpatch:stage-postpone] 「再看看」：挂起的降档提议往后推 days 天（默认 3），上限 2 次。
      // 拒绝/超时都由 core 结算；这里只负责把窗口顺延，第三次必须表态。
      const result = postponeDemotion(card, String(payload.id ?? ''), { days: Number(payload.days) || 3, now });
      if (!result.postponed) {
        const limit = result.note === 'limit-reached';
        return {
          ok: false,
          code: limit ? 'POSTPONE_LIMIT' : 'NOT_PENDING',
          error: limit ? '这条已经推过两次了' : '这条没有待表态的提议',
          hint: limit ? '这回得给个准话了：回「留着」或「放了吧」' : '它可能已经表态过或超时落档了，不用再推',
        };
      }
      outcome = { postponed: result };
      changed = true;
    } else if (action === 'inventory') {
      // [localpatch:memory-stage-inventory] 盘点（只读）：按层列摘要，不写卡、不进 changed。
      return {
        ok: true,
        stage: String(payload.stage ?? 'long'),
        items: stageInventory(card, {
          stage: String(payload.stage ?? 'long'),
          maxItems: Math.max(1, Math.min(50, Number(payload.maxItems) || 20)),
          maxChars: Math.max(8, Math.min(120, Number(payload.maxChars) || 40)),
          now,
        }),
        counts: stageCountsOf(card),
      };
    } else if (action === 'pending') {
      // [localpatch:stage-pending-query] 挂起提议查询（只读）：core 的 stamp.notices 只在那一跳有，
      // 桥接攒批唤醒（可能隔天）要拿全清单就得现查。查询不结算，也不改卡。
      return {
        ok: true,
        items: pendingDemotions(card, {
          now,
          maxItems: Math.max(1, Math.min(50, Number(payload.maxItems) || 8)),
          cfg: config?.stage ?? {},
        }),
      };
    } else if (action === 'clear-first-meet') {
      const result = clearFirstMeeting(card);
      if (!result.ok) return result;
      changed = true;
    } else if (action === 'merge-memories') {
      // 归档已在方法开头做过：多选合并后原记录从衰减卡移除是安全的。
      const result = mergeMemories(card, payload.ids, {
        title: String(payload.title ?? ''),
        pinned: payload.pinned !== false,
        now,
      });
      if (!result.ok) return result;
      outcome = { merged: result.merged, removed: result.removed, eventId: result.event?.id };
      changed = true;
    } else {
      return { ok: false, error: `未知 action：${action}` };
    }
    if (changed) {
      archived += archiveDecayedToFull(pathsNow(), card, config, now);
      card.updatedAt = new Date(now).toISOString();
      saveMemoryCardOutputs(pathsNow(), cardForPrompt(card, config, now), config, now, runtimeSharing, currentMoodValence(now));
      saveFullMemoryCard(pathsNow(), config, now);
      promptCache = new Map();
    }
    return { ok: true, archived, status: memoryCardStatusNow(config), record: payload.id ?? null, ...outcome };
  });
}

/** 恢复某份备份，然后重渲染所有输出。 */
export function restoreMemoryCardBackup(name, { config = memoryCardConfig(), now = Date.now(), runtimeSharing = memoryCardRuntimeSharing() } = {}) {
  return serialize(async () => {
    const base = path.basename(String(name ?? ''));
    if (!base.startsWith('memory-card-') || base !== String(name)) return { ok: false, error: '备份名非法' };
    if (base.startsWith('memory-card-full')) return { ok: false, error: '这是全量卡的备份，不能恢复到衰减卡' };
    const source = path.join(BACKUP_DIR, base);
    const resolved = path.resolve(source);
    if (!fs.existsSync(resolved)) return { ok: false, error: '备份不存在' };
    try { backupFile(pathsNow().json, 'memory-card-before-restore'); } catch {}
    fs.copyFileSync(resolved, pathsNow().json);
    const card = readCardSafe();
    archiveDecayedToFull(pathsNow(), card, config, now);
    saveMemoryCardOutputs(pathsNow(), cardForPrompt(card, config, now), config, now, runtimeSharing, currentMoodValence(now));
    saveFullMemoryCard(pathsNow(), config, now);
    promptCache = new Map();
    return { ok: true, status: memoryCardStatusNow(config) };
  });
}

/** B站调度器 / 调试用：读现成的 B站 注入块（mtime 缓存，避免每次重复读盘）。 */
export function memoryCardPromptBlock(platform = 'bili') {
  const paths = pathsNow();
  const file = platform === 'bili' ? paths.promptBili : paths.promptQq;
  const cacheKey = `${platform}:${paths.dir}`;
  try {
    const stat = fs.statSync(file);
    const hit = promptCache.get(cacheKey);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.text;
    const text = fs.readFileSync(file, 'utf8').trim();
    promptCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, text });
    return text;
  } catch {
    return '';
  }
}

/** 容量告警：同一档 12 小时只通知一次；只私聊管理员，不发群。 */
export function notifyOwnerIfNeeded({ callBridge, log = () => {}, config = memoryCardConfig(), now = Date.now() } = {}) {
  // 和写卡共用同一条串行链：通知成功后会写 alerts.lastNotified，
  // 不能拿「通知前读到的旧卡」覆盖掉期间维护新增的记忆。
  return serialize(async () => {
    if (config.notifyOwner === false) return { ok: true, skipped: 'disabled' };
    const card = readCardSafe();
    const status = memoryCardStatus(card, config, now);
    const level = Math.max(status.level, Number(card.alerts?.level) || 0);
    if (!level) return { ok: true, skipped: 'no-alert' };
    if (!shouldNotifyOwner(card, level, now)) return { ok: true, skipped: 'cooldown' };
    if (typeof callBridge !== 'function') return { ok: false, error: '桥接控制不可用' };
    const result = await callBridge('/api/memory-card/notify', {
      method: 'POST',
      body: { level, chars: status.chars, maxChars: status.maxChars, percent: status.percent },
    });
    if (!result.ok) {
      log(`记忆卡告警通知失败：${result.data?.error ?? result.error ?? `HTTP ${result.status}`}`);
      return { ok: false, error: result.data?.error ?? result.error ?? `HTTP ${result.status}` };
    }
    markOwnerNotified(card, level, now);
    card.alerts.notifiedAt = new Date(now).toISOString();
    writeJsonAtomic(pathsNow().json, card);
    log(`记忆卡告警已私聊管理员：${level} 档，${status.percent}%`);
    return { ok: true, notified: true, level, result: result.data };
  });
}

/**
 * 插件启动时挂上：启动 8 秒后先整理一次，之后每 10 分钟一次。
 * 每日衰减由 maintainMemoryCard 自己按 dailyHour 判断，不需要单独定时器。
 */
export function startMemoryCardTimer({ log = () => {}, callBridge, onIngested } = {}) {
  if (process.env.COREECHO_DISABLE_MEMORY_TIMER === '1') {
    return { stop() {}, started: false };
  }
  let stopped = false;
  let interval = null;
  let initial = null;
  // [localpatch:quiet-heartbeat] changed=false 时以前完全静默：整天没有「记忆卡已整理」，
  // 看着像定时器死了（2026-12-04 排查过一次）。改成每 30 分钟留一行心跳，
  // 内容只写条数/占比，不进卡、不额外读文件。
  const QUIET_HEARTBEAT_MS = 30 * 60 * 1000;
  let lastQuietLogAt = 0;
  // [localpatch:t9-observability] 分层抖动的采样节拍（超阈值的那一轮不受它约束）。
  let stageTicks = 0;
  const tick = async () => {
    if (stopped) return;
    try {
      // 摄取的「增量」要能被观测到（[localpatch:core-shadow]）：记下整理前的条数，
      // 整理后把**新进来的那些记录**交给 onIngested。为什么在计时器里做而不是
      // 在 appendMemoryInboxEvent 里做——inbox 由另一个进程（QQ 桥接）写，本进程
      // 只是「定期摄取」；shadows 观测必须挂在真正发生摄取的地方，才有真实节拍。
      const beforeIds = new Set((loadMemoryCard(pathsNow())?.records ?? []).map((r) => r.id));
      const result = await runMemoryCardMaintenance();
      if (result.disabled) return;
      // [localpatch:review-schema] 只写了整理、卡没变时也要让「稳定认知」看得到：整理稿比 prompt 新就重写一次。
      const reviewRefresh = refreshPromptForReview(Date.now());
      if (reviewRefresh.refreshed) log('整理稿已并入「稳定认知」：重写注入文件');
      else if (reviewRefresh.ok === false) log(`整理稿并入失败：${reviewRefresh.error}`);
      if (result.changed) {
        // maxChars 为 0 表示「不限」，直接印 0 会让日志永远显示「162977/0 字」，像卡坏了。
        log(`记忆卡已整理：新增 B站 ${result.addedBili ?? 0} 条 / QQ ${result.addedQq ?? 0} 条${result.addedPet ? ` / 桌宠 ${result.addedPet} 条` : ''}，当前 ${result.status.percent}%（${result.status.chars}/${result.status.maxChars || '不限'} 字）`);
        lastQuietLogAt = Date.now();
      } else if (Date.now() - lastQuietLogAt >= QUIET_HEARTBEAT_MS) {
        // 心跳：证明「定时器还活着 + 这一轮确实什么都没有」，而不是死了。
        lastQuietLogAt = Date.now();
        const counts = result.status?.counts ?? {};
        log(`记忆卡维护：无变化（${counts.total ?? '?'} 条，${result.status?.percent ?? '?'}%）`);
      }
      // [localpatch:low-salience-count] 被选择性编码挡下的条数单独记一行：只在真挡了东西时打，
      // 默认（selectiveEncoding 关）永远不出现。以前这类丢弃完全静默，用户只能猜「为什么这句没进记忆」。
      if (result.skippedLowSalience > 0) {
        log(`记忆卡跳过低显著性：${result.skippedLowSalience} 条（salience 低于 selectiveEncoding.theta=${result.selectiveEncodingTheta ?? '?'}）`);
      }
      // [localpatch:low-info-count] 2026-12-12 开闸（unified memoryCard.minInfoChars=5）：
      //   拦了要看得见一行，否则「新增 N 条」永远不解释「为什么那句没进记忆」。
      if (result.skippedLowInfo > 0) {
        log(`记忆卡跳过无信息短句：${result.skippedLowInfo} 条（短于 minInfoChars 且情绪弱；被拦样本见记忆目录 low-info-skipped.jsonl）`);
      }
      // [localpatch:t9-observability] 分层抖动观测（T9 的数据源）。判据全在 core 的 stageDigest：
      //   超阈值（promoted>10% / demoted>20%）立刻一行；平时每 20 轮维护采样一行——
      //   纯静默会让「升降抖没抖」永远没有基线，跟 T1 那条同一个道理。
      //   records 用本轮落盘后的条数，和 core 里 promoted/records 的除数是同一个分母。
      //   真机补丁（2026-12-10 17:42）：维护大多是「无变化」，纯按 20 轮采样 = 启动后 20 分钟才出第一行，
      //   验收窗口里等于还是没有数据。改成「启动后第一轮给一条基线 + 有升降立刻打 + 其余每 20 轮」。
      try {
        stageTicks += 1;
        // [localpatch:t9-head] staging 里最高的 W（离晋升门槛多远）也喂进去：
        //   promoted=0 有两种可能——「安静，没人够得着 1.6」和「过线了却没晋升」。
        //   只有 head 在场才分得清；真机上 head=1.589/1.6 那一行说明是前者（2026-12-11）。
        const cardRecords = result.card?.records || [];
        // [localpatch:t9-head-age] 2026-12-11：head 必须连年龄一起给——
        //   第一版只给 W，真机上刚入库 1.7 小时的新记忆（w=1.88）立刻被报成
        //   「过线没晋升，像链路断了」，其实是规则在等它满 minAgeDays。
        //   年龄口径与晋升判据同一把尺（silenceAgeDays：lastSeenAt，没有就 createdAt）。
        let headW = 0;
        let headAgeDays = null;
        for (const r of cardRecords) {
          if (!r || r.stage !== 'staging') continue;
          const w = Number(r.weight) || 0;
          if (w <= headW) continue;
          headW = w;
          headAgeDays = silenceAgeDays(r);
        }
        const stageCfg = memoryCardConfig().stage ?? {};
        const readyCount = countReadyToRise(result.card, { cfg: stageCfg });
        const digest = stageDigest(
          // [localpatch:t9-ready-wire] 2026-12-11：开发侧拍板「阈值先不动，先观测 readyToRise」。
          //   countReadyToRise 在 core 里写好了、也有测试，但**没人调用**——插件不喂，
          //   stageDigest 那行里的 ready=N 就不会出现（他们的口径是从 stamp 读 st.readyToRise）。
          { ...(result.stage || {}), readyToRise: readyCount.ready },
          { records: cardRecords.length, headW, headAgeDays },
        );
        const readyNote = readyCount.near > 0 ? `（差一点的 ${readyCount.near} 条）` : '';
        const moved = result.stage?.changed === true
          || Number(result.stage?.promoted) > 0
          || Number(result.stage?.demoted) > 0;
        if (digest.over || moved || stageTicks === 1 || stageTicks % 20 === 0) log(digest.line + readyNote);
      } catch (e) {
        log(`分层观测失败：${e?.message ?? e}`);
      }
      // [localpatch:sleep-product-injection] 睡眠巩固以前没有任何出口，跑没跑只能翻卡文件；
      // 真跑过的那一次单独记一行，方便回看「今晚有没有整理记忆、重放了几条」。
      if (result.sleep?.ran) {
        log(`睡眠巩固：重放 ${result.sleep.replayed} 条 / 继续衰减 ${result.sleep.decayed} 条（空闲 ${Math.round((result.sleep.idleMs || 0) / 60000)} 分钟）`);
      }
      // shadow 观测：只喂真实新入库的记录，且**绝不影响**上面的整理流程。
      if (typeof onIngested === 'function') {
        try {
          const fresh = (result.card?.records ?? []).filter((r) => !beforeIds.has(r.id));
          if (fresh.length) onIngested(fresh);
        } catch (error) {
          log('[core-shadow] 观测回调失败（已忽略）：', String(error?.message ?? error).slice(0, 160));
        }
      }
      await notifyOwnerIfNeeded({ callBridge, log });
    } catch (error) {
      log('记忆卡整理失败：', error?.message ?? error);
    }
  };
  initial = setTimeout(() => { void tick(); }, 8_000);
  initial.unref?.();
  interval = setInterval(() => { void tick(); }, TICK_MS);
  interval.unref?.();
  return {
    started: true,
    stop() {
      stopped = true;
      if (initial) clearTimeout(initial);
      if (interval) clearInterval(interval);
    },
  };
}

export const MEMORY_CARD_DEFAULTS = DEFAULT_MEMORY_CARD_CONFIG;
