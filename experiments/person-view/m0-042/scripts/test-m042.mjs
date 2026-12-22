// M0.4.2 勘误候选：主张精确纠正与独立观测锚点
// 对应契约与冻结样例：docs/PERSON-VIEW-M0.md + test/fixtures/person-view.m0.json（CE-HIVE-001 / a6）
// 范围：纯离线契约验证（A-D 与 N01-N29 共 33 个逻辑场景，不新增逻辑编号）+ 故障注入反证（不改预期），不改 v0.3/fixture/生产代码。
// 说明：A/B/C/D/N26/N29 的输入与绝对预期只读加载自 test/fixtures/person-view.m0.json；不得动态计算预期。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

const FIXTURE_URL = new URL('../test/fixtures/person-view.m0.json', import.meta.url);
const FIXTURE_RAW = fs.readFileSync(FIXTURE_URL, 'utf8');
assert.equal(createHash('sha256').update(FIXTURE_RAW).digest('hex'),
  '568f6b3444609cdcab635f326b81b5fc3dd9bab19c8cd401f989bdb184c86366','FIXTURE_CHANGED');
const FIXTURE = Object.freeze(JSON.parse(FIXTURE_RAW));

const SCHEMA_VERSION = FIXTURE.schemaVersion;
const DEFAULT_SUBJECT_KEY = FIXTURE.subjectKey;
const DEFAULT_TOPIC = FIXTURE.topic;

const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const VALID_LINK_KINDS = new Set(['supplement', 'corroborate', 'counter', 'correction', 'reinterpret']);
const VALID_CLAIM_STATUS = new Set(['pending', 'supported', 'conflicted', 'corrected']);
const VALID_ASSERTION_KINDS = new Set(['direct_fact', 'reported', 'self_interpretation']);
const VISIBILITY_RANK = { public: 0, group: 1, private: 2 };

const at = (day, hour = 12) =>
  `2026-01-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`;

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function parseUtcMs(ts, field) {
  if (typeof ts !== 'string' || !UTC_ISO_RE.test(ts)) {
    const err = new Error(`Invalid UTC timestamp for ${field}: ${ts}`);
    err.code = 'NON_UTC_TIMESTAMP';
    throw err;
  }
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) {
    const err = new Error(`Unparseable UTC timestamp for ${field}: ${ts}`);
    err.code = 'NON_UTC_TIMESTAMP';
    throw err;
  }
  return ms;
}

function makeError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

/**
 * 参考契约状态机（仅用于 M0.4 离线规则与锚点验证，不是生产实现）。
 * 强约束：仅追加、operationId 幂等/冲突检测、pageId 不可变、图无环/同主体/时间合法、可见性不可降级、
 * 区分「知道什么 / 相信什么 / 允许说什么」、记忆强度与事实采信严格隔离、离散认知状态与参数真实消费。
 * 可选 faults 仅用于故障注入测试，默认全关，严禁在正常路径开启。
 */
function createContractStore(initialState = null, faults = {}) {
  const activeFaults = {
    constantZeroCredibility: Boolean(faults.constantZeroCredibility),
    ignoreLikingNet: Boolean(faults.ignoreLikingNet),
    ignorePriorImpression: Boolean(faults.ignorePriorImpression),
    ignoreRecallHits: Boolean(faults.ignoreRecallHits),
    emptyEvidence: Boolean(faults.emptyEvidence),
  };

  const state = initialState
    ? JSON.parse(JSON.stringify(initialState))
    : {
        schemaVersion: SCHEMA_VERSION,
        pages: [],
        links: [],
        ops: {},
        metrics: { openCounts: {}, recallHits: {}, recallOps: {} },
      };
  state.metrics = state.metrics || { openCounts: {}, recallHits: {}, recallOps: {} };
  state.metrics.openCounts = state.metrics.openCounts || {};
  state.metrics.recallHits = state.metrics.recallHits || {};
  state.metrics.recallOps = state.metrics.recallOps || {};

  const pageMap = () => new Map(state.pages.map((p) => [p.pageId, p]));

  function checkOperation(opId, payload) {
    if (!opId || typeof opId !== 'string') throw makeError('MISSING_OPERATION_ID', 'operationId required');
    const fp = stableStringify(payload);
    if (Object.prototype.hasOwnProperty.call(state.ops, opId)) {
      if (state.ops[opId] === fp) return { idempotent: true };
      throw makeError('OP_ID_CONFLICT', `operationId ${opId} reused with different payload`);
    }
    return { idempotent: false, fingerprint: fp };
  }

  function wouldCreateCycle(fromId, toId) {
    const adj = new Map();
    for (const l of state.links) {
      if (!adj.has(l.fromPageId)) adj.set(l.fromPageId, []);
      adj.get(l.fromPageId).push(l.toPageId);
    }
    if (!adj.has(fromId)) adj.set(fromId, []);
    adj.get(fromId).push(toId);

    const visited = new Set();
    const stack = [toId];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === fromId) return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const nexts = adj.get(cur) || [];
      for (const n of nexts) stack.push(n);
    }
    return false;
  }

  function effectiveVisibilityRank(pageObj, allPagesMap, visited = new Set()) {
    let rank = VISIBILITY_RANK[pageObj.visibility] ?? VISIBILITY_RANK.private;
    if (!Array.isArray(pageObj.derivedFromPageIds)) return rank;
    visited.add(pageObj.pageId);
    for (const srcId of pageObj.derivedFromPageIds) {
      if (visited.has(srcId)) continue;
      const src = allPagesMap.get(srcId);
      if (!src) continue;
      const srcRank = effectiveVisibilityRank(src, allPagesMap, visited);
      if (srcRank > rank) rank = srcRank;
    }
    return rank;
  }

  function addPage(raw) {
    const p = { ...raw };
    const opCheck = checkOperation(p.operationId, p);
    if (opCheck.idempotent) return { accepted: true, idempotent: true, pageId: p.pageId };

    parseUtcMs(p.occurredAt, 'occurredAt');
    parseUtcMs(p.recordedAt, 'recordedAt');

    if (!p.pageId) throw makeError('MISSING_PAGE_ID', 'pageId required');
    if (!p.subjectKey) throw makeError('MISSING_SUBJECT_KEY', 'subjectKey required');
    if (!p.topic) throw makeError('MISSING_TOPIC', 'topic required');
    if (!VALID_CLAIM_STATUS.has(p.claimStatus || 'supported')) {
      throw makeError('INVALID_CLAIM_STATUS', `Invalid claimStatus: ${p.claimStatus}`);
    }
    const assertionKind = p.assertionKind || (p.sourceType === 'hearsay' ? 'reported' : 'direct_fact');
    if (!VALID_ASSERTION_KINDS.has(assertionKind)) {
      throw makeError('INVALID_ASSERTION_KIND', `Invalid assertionKind: ${assertionKind}`);
    }
    p.assertionKind = assertionKind;

    const existing = pageMap();
    if (existing.has(p.pageId)) {
      throw makeError('PAGE_IMMUTABLE', `pageId ${p.pageId} already exists; silent overwrite forbidden`);
    }

    const vis = p.visibility || 'private';
    if (!(vis in VISIBILITY_RANK)) throw makeError('INVALID_VISIBILITY', `Invalid visibility: ${vis}`);
    p.visibility = vis;

    if (Array.isArray(p.derivedFromPageIds) && p.derivedFromPageIds.length > 0) {
      for (const srcId of p.derivedFromPageIds) {
        const src = existing.get(srcId);
        if (!src) throw makeError('MISSING_DERIVED_SOURCE', `Source page ${srcId} not found`);
        const requiredRank = effectiveVisibilityRank(src, existing);
        if (VISIBILITY_RANK[p.visibility] < requiredRank) {
          throw makeError(
            'VISIBILITY_DOWNGRADE',
            `Derived page ${p.pageId} (${p.visibility}) cannot downgrade ${srcId} (${src.visibility})`
          );
        }
      }
    }

    state.pages.push(p);
    state.ops[p.operationId] = opCheck.fingerprint;
    return { accepted: true, idempotent: false, pageId: p.pageId };
  }

  function addLink(raw) {
    const l = { ...raw };
    const opCheck = checkOperation(l.operationId, l);
    if (opCheck.idempotent) return { accepted: true, idempotent: true };

    const linkMs = parseUtcMs(l.recordedAt, 'recordedAt');
    if (!VALID_LINK_KINDS.has(l.kind)) {
      throw makeError('INVALID_LINK_KIND', `Invalid link kind: ${l.kind}`);
    }
    if (l.fromPageId === l.toPageId) {
      throw makeError('SELF_LINK', `Self-link forbidden on ${l.fromPageId}`);
    }
    const existing = pageMap();
    const fromPage = existing.get(l.fromPageId);
    const toPage = existing.get(l.toPageId);
    if (!fromPage || !toPage) {
      throw makeError('MISSING_ENDPOINT', `Missing link endpoint: ${l.fromPageId} -> ${l.toPageId}`);
    }
    if (fromPage.subjectKey !== toPage.subjectKey) {
      throw makeError(
        'CROSS_SUBJECT_LINK',
        `Cross-subject link forbidden: ${fromPage.subjectKey} vs ${toPage.subjectKey}`
      );
    }
    const fromMs = parseUtcMs(fromPage.recordedAt, 'fromPage.recordedAt');
    const toMs = parseUtcMs(toPage.recordedAt, 'toPage.recordedAt');
    if (linkMs < fromMs || linkMs < toMs) {
      throw makeError(
        'LINK_BEFORE_ENDPOINT',
        `Link recordedAt (${l.recordedAt}) precedes endpoint (${fromPage.recordedAt}, ${toPage.recordedAt})`
      );
    }
    if (wouldCreateCycle(l.fromPageId, l.toPageId)) {
      throw makeError('CYCLE_DETECTED', `Link ${l.fromPageId} -> ${l.toPageId} creates a cycle`);
    }

    state.links.push(l);
    state.ops[l.operationId] = opCheck.fingerprint;
    return { accepted: true, idempotent: false };
  }

  function recordOpen(pageId, times = 1) {
    state.metrics.openCounts[pageId] = (state.metrics.openCounts[pageId] || 0) + times;
  }

  function recordRecallHit(pageId, times = 1) {
    if (activeFaults.ignoreRecallHits) return;
    state.metrics.recallHits[pageId] = (state.metrics.recallHits[pageId] || 0) + times;
    state.metrics.recallOps[pageId] = (state.metrics.recallOps[pageId] || 0) + 1;
  }

  function apply(entry) {
    if (entry.type === 'page') return addPage(entry);
    if (entry.type === 'link') return addLink(entry);
    throw makeError('UNKNOWN_ENTRY_TYPE', `Unknown entry type: ${entry.type}`);
  }

  function snapshot() {
    return JSON.parse(JSON.stringify(state));
  }

  function clone() {
    return createContractStore(snapshot(), activeFaults);
  }

  function computeProjection(scopedPages, scopedLinks) {
    // 仅已核实的直接事实可显式撤销同事件旧主张。关联不授予撤销权。
    const supersededClaimIds = new Set();
    const revoked = new Map();
    for (const p of scopedPages) {
      if (p.assertionKind !== 'direct_fact' || p.claimStatus !== 'supported' ||
          p.sourceType !== 'verification' || !Array.isArray(p.supersedesClaimIds)) continue;
      for (const cid of p.supersedesClaimIds) {
        if (!cid || cid === p.claimId || !scopedPages.some(old=>old.eventId===p.eventId &&
            old.assertionKind==='direct_fact' && old.claimId===cid && Date.parse(old.recordedAt)<=Date.parse(p.recordedAt))) continue;
        if (!revoked.has(p.eventId)) revoked.set(p.eventId,new Set());
        revoked.get(p.eventId).add(cid);
        supersededClaimIds.add(cid);
      }
    }
    const isSuperseded = p => revoked.get(p.eventId)?.has(p.claimId) === true;

    const factPages = scopedPages.filter((p) => p.assertionKind === 'direct_fact');
    const reportedPages = scopedPages.filter((p) => p.assertionKind === 'reported');
    const reflectionPages = scopedPages.filter((p) => p.assertionKind === 'self_interpretation');

    const eventIds = new Set(factPages.map((p) => p.eventId).filter(Boolean));
    const rootIds = new Set();
    for (const p of factPages) {
      for (const r of p.rootIds || []) rootIds.add(r);
    }

    // 事件级去重贡献（跳过已撤销、pending、conflicted、corrected）
    const activeByEvent = new Map();
    // 主张级独立判断（同一事件下多个未撤销主张各自独立保留）
    const activeByClaim = new Map();
    for (const p of factPages) {
      if (isSuperseded(p)) continue;
      if (p.claimStatus === 'pending' || p.claimStatus === 'corrected' || p.claimStatus === 'conflicted') continue;
      const eff = Number(p.effect || 0);
      if (eff === 0) continue;
      const sign = eff > 0 ? 1 : -1;
      const eventKey = p.eventId || p.pageId;
      if (!activeByEvent.has(eventKey)) {
        activeByEvent.set(eventKey, sign);
      }
      const claimKey = p.claimId || p.pageId;
      if (!activeByClaim.has(claimKey)) {
        activeByClaim.set(claimKey, sign);
      }
    }

    let activeNegative = 0;
    let activePositive = 0;
    for (const eff of activeByEvent.values()) {
      if (eff < 0) activeNegative += 1;
      if (eff > 0) activePositive += 1;
    }

    const activeNegativeClaimIds = [];
    const activePositiveClaimIds = [];
    for (const [cid, eff] of activeByClaim.entries()) {
      if (eff < 0) activeNegativeClaimIds.push(cid);
      if (eff > 0) activePositiveClaimIds.push(cid);
    }

    const historicalAffects = scopedPages
      .filter((p) => Boolean(p.historicalAffect))
      .map((p) => ({ pageId: p.pageId, affect: p.historicalAffect, occurredAt: p.occurredAt }));

    // M0.4 冻结离散认知状态（CE-HIVE-001/a6）：
    // 1/0 -> cautious；1/1 -> reconsidering；至少 2 次独立正例且超过负例 -> partially_restored；不推导完全信任
    let stance = 'neutral';
    if (activeNegative > 0 && activePositive === 0) {
      stance = 'cautious';
    } else if (activeNegative > 0 && activePositive > 0 && (activePositive <= activeNegative || activePositive < 2)) {
      stance = 'reconsidering';
    } else if (activeNegative > 0 && activePositive >= 2 && activePositive > activeNegative) {
      stance = 'partially_restored';
    } else if (activeNegative === 0 && activePositive > 0) {
      stance = 'positive';
    }

    const activeInterpretations = reflectionPages.map((p) => p.claim);

    // 已核实主张按 claimId 去重保留顺序（支持多载体复述映射到同一 claimId）
    const verifiedClaimsById = new Map();
    for (const p of factPages) {
      if (isSuperseded(p) || p.claimStatus !== 'supported') continue;
      const cid = p.claimId || p.pageId;
      if (!verifiedClaimsById.has(cid)) {
        verifiedClaimsById.set(cid, {
          eventId: p.eventId,
          claimId: cid,
          pageId: p.pageId,
          claim: p.claim,
          claimStatus: p.claimStatus,
          effect: Number(p.effect || 0),
          occurredAt: p.occurredAt,
          recordedAt: p.recordedAt,
        });
      }
    }
    const verifiedClaimEntries = [...verifiedClaimsById.values()];
    const verifiedFacts = verifiedClaimEntries.map((c) => ({
      eventId: c.eventId,
      claimId: c.claimId,
      claim: c.claim,
    }));
    const verifiedClaimCount = verifiedClaimEntries.length;
    const claimStatuses = verifiedClaimEntries.map((c) => c.claimStatus);
    const claimStatus =
      verifiedClaimCount === 1 ? claimStatuses[0] : verifiedClaimCount > 1 ? 'multiple' : 'none';
    const counterEvidenceConsidered = activeNegative > 0 && activePositive > 0;

    const conflictedFacts = factPages
      .filter((p) => !isSuperseded(p) && p.claimStatus === 'conflicted')
      .map((p) => ({ eventId: p.eventId, claimId: p.claimId || p.pageId, claim: p.claim }));
    const unresolvedConflicts = conflictedFacts.length;

    // 事实采信度仅取决于独立证据根数量与未解决冲突，严禁读取 recallHits / openCounts / memoryStrength
    const claimCredibility = activeFaults.constantZeroCredibility
      ? 0
      : rootIds.size === 0
        ? 0
        : Number((rootIds.size / (rootIds.size + 1 + unresolvedConflicts)).toFixed(4));

    return {
      factPages,
      reportedPages,
      reflectionPages,
      eventIds,
      rootIds,
      supersededClaimIds,
      activeNegative,
      activePositive,
      activeNegativeClaimIds,
      activePositiveClaimIds,
      historicalAffects,
      stance,
      activeInterpretations,
      verifiedClaimEntries,
      verifiedFacts,
      verifiedClaimCount,
      claimStatuses,
      claimStatus,
      counterEvidenceConsidered,
      conflictedFacts,
      unresolvedConflicts,
      claimCredibility,
    };
  }

  function evaluate({ subjectKey, topic, asOf, scene = 'private', likingNet = null, priorImpression = null }) {
    const asOfMs = parseUtcMs(asOf, 'asOf');
    const maxRank = VISIBILITY_RANK[scene] ?? VISIBILITY_RANK.private;
    const allPagesMap = pageMap();

    // 1. 内部完整认知（她知道什么 / 她相信什么）：不受当前公开场景屏蔽，仅受双时间轴约束
    const internalPages = activeFaults.emptyEvidence
      ? []
      : state.pages.filter((p) => {
          if (p.subjectKey !== subjectKey) return false;
          if (topic && p.topic !== topic) return false;
          if (Date.parse(p.occurredAt) > asOfMs) return false;
          if (Date.parse(p.recordedAt) > asOfMs) return false;
          return true;
        });
    const internalPageIds = new Set(internalPages.map((p) => p.pageId));
    const internalLinks = activeFaults.emptyEvidence
      ? []
      : state.links.filter(
          (l) =>
            Date.parse(l.recordedAt) <= asOfMs &&
            internalPageIds.has(l.fromPageId) &&
            internalPageIds.has(l.toPageId)
        );
    const internalProj = computeProjection(internalPages, internalLinks);

    // 2. 当前场景可见与允许表达范围（她允许说什么）：按传递可见性严格过滤页、标题、引用、理由与关联
    const visiblePages = internalPages.filter((p) => effectiveVisibilityRank(p, allPagesMap) <= maxRank);
    const visiblePageIds = new Set(visiblePages.map((p) => p.pageId));
    const visibleLinks = internalLinks.filter(
      (l) => visiblePageIds.has(l.fromPageId) && visiblePageIds.has(l.toPageId)
    );
    const proj = computeProjection(visiblePages, visibleLinks);

    // 记忆强度与回想/打开计数（允许随回想/打开变化，但与事实采信/独立证据数严格隔离）
    const memoryStrengthByPage = {};
    const recallHitsByPage = {};
    const recallOpsByPage = {};
    const openCountsByPage = {};
    for (const p of visiblePages) {
      const baseWeight = Number(p.weight ?? 1);
      const recalls = activeFaults.ignoreRecallHits ? 0 : state.metrics.recallHits[p.pageId] || 0;
      const recallOps = activeFaults.ignoreRecallHits ? 0 : state.metrics.recallOps[p.pageId] || 0;
      const opens = state.metrics.openCounts[p.pageId] || 0;
      recallHitsByPage[p.pageId] = recalls;
      recallOpsByPage[p.pageId] = recallOps;
      openCountsByPage[p.pageId] = opens;
      memoryStrengthByPage[p.pageId] = Number((baseWeight + Math.log1p(recalls + opens)).toFixed(4));
    }

    // 非事实层参数消费路径（严禁污染事实层，且独立于回显/expressionTone）：
    // 1) likingNet 消费：驱动可见核实主张的效价一致回忆排序（valence-congruent recall ranking）
    const effectiveLikingForBehavior =
      !activeFaults.ignoreLikingNet && typeof likingNet === 'number' ? likingNet : null;
    const recallRanking = proj.verifiedClaimEntries
      .map((c) => {
        const baseStrength = memoryStrengthByPage[c.pageId] ?? 1;
        const sign = Math.sign(c.effect || 0);
        const congruenceDelta =
          effectiveLikingForBehavior === null ? 0 : Number((sign * effectiveLikingForBehavior * 0.5).toFixed(4));
        return {
          pageId: c.pageId,
          claimId: c.claimId,
          effect: c.effect,
          congruenceDelta,
          salienceScore: Number((baseStrength + congruenceDelta).toFixed(4)),
        };
      })
      .sort((a, b) => b.salienceScore - a.salienceScore || a.pageId.localeCompare(b.pageId));
    const positiveScore = recallRanking.find((r) => r.effect > 0)?.salienceScore ?? null;
    const negativeScore = recallRanking.find((r) => r.effect < 0)?.salienceScore ?? null;
    const valenceSpread =
      positiveScore !== null && negativeScore !== null
        ? Number((positiveScore - negativeScore).toFixed(4))
        : 0;

    // 2) priorImpression 消费：对照按时序排列的已核实主张，划分顺应/违背先验的主张与预期修正方向
    const effectivePriorForBehavior =
      !activeFaults.ignorePriorImpression && (priorImpression === 'positive' || priorImpression === 'negative')
        ? priorImpression
        : null;
    const priorSign = effectivePriorForBehavior === 'positive' ? 1 : effectivePriorForBehavior === 'negative' ? -1 : 0;
    const chronologicalClaims = [...proj.verifiedClaimEntries].sort(
      (a, b) =>
        Date.parse(a.occurredAt) - Date.parse(b.occurredAt) ||
        Date.parse(a.recordedAt) - Date.parse(b.recordedAt) ||
        a.pageId.localeCompare(b.pageId)
    );
    const priorAlignedClaimIds =
      priorSign === 0
        ? []
        : chronologicalClaims.filter((c) => Math.sign(c.effect) === priorSign).map((c) => c.claimId);
    const priorViolatingClaimIds =
      priorSign === 0
        ? []
        : chronologicalClaims
            .filter((c) => c.effect !== 0 && Math.sign(c.effect) !== priorSign)
            .map((c) => c.claimId);
    const latestPolarClaim = [...chronologicalClaims].reverse().find((c) => c.effect !== 0) || null;
    let latestMatchesPrior = null;
    let revisionDirection = 'unclassified';
    if (priorSign !== 0 && latestPolarClaim) {
      latestMatchesPrior = Math.sign(latestPolarClaim.effect) === priorSign;
      if (priorSign < 0 && latestPolarClaim.effect > 0) {
        revisionDirection = 'upward_surprise';
      } else if (priorSign > 0 && latestPolarClaim.effect < 0) {
        revisionDirection = 'downward_surprise';
      } else if (priorSign > 0 && latestPolarClaim.effect > 0) {
        revisionDirection = priorViolatingClaimIds.length > 0 ? 'reaffirmed_after_lapse' : 'steady_positive';
      } else {
        revisionDirection = priorViolatingClaimIds.length > 0 ? 'relapsed_negative' : 'steady_negative';
      }
    }

    const nonFactSignals = {
      recallRanking,
      topRecalledPageId: recallRanking[0]?.pageId ?? null,
      valenceSpread,
      expectationAudit: {
        priorAlignedClaimIds,
        priorViolatingClaimIds,
        latestMatchesPrior,
        revisionDirection,
      },
    };

    // expressionTone 仅供观察表达差异，严禁作为事实层或参数消费通过判据
    const likingSignal = typeof likingNet === 'number' ? Number(likingNet.toFixed(2)) : null;
    const priorSignal = priorImpression ?? null;
    const expressionTone =
      likingSignal === null && priorSignal === null
        ? 'neutral'
        : `${likingSignal !== null && likingSignal >= 0 ? 'warm' : 'cool'}:${priorSignal || 'none'}`;

    // 三层隐私边界输出：明确区分「她知道什么」「她相信什么」「她允许说什么」
    const privateReasonInfluencedBelief =
      internalProj.stance !== proj.stance ||
      internalProj.activeNegative !== proj.activeNegative ||
      internalProj.activePositive !== proj.activePositive;

    const epistemicLayers = {
      knows: {
        pageIds: internalPages.map((p) => p.pageId),
        claimIds: internalPages.map((p) => p.claimId || p.pageId),
        eventCount: internalProj.eventIds.size,
        rootCount: internalProj.rootIds.size,
      },
      believes: {
        stance: internalProj.stance,
        activeNegative: internalProj.activeNegative,
        activePositive: internalProj.activePositive,
        activeNegativeClaimIds: internalProj.activeNegativeClaimIds,
        activePositiveClaimIds: internalProj.activePositiveClaimIds,
        supersededClaimIds: [...internalProj.supersededClaimIds],
        claimCredibility: internalProj.claimCredibility,
      },
      maySay: {
        scene,
        publicExplanationMode: privateReasonInfluencedBelief
          ? 'belief_retained_private_reason_withheld'
          : 'public_grounded',
        pageIds: visiblePages.map((p) => p.pageId),
        titles: visiblePages.map((p) => p.title || p.claim),
        citations: visiblePages.map((p) => ({
          pageId: p.pageId,
          eventId: p.eventId,
          rootIds: [...(p.rootIds || [])],
        })),
        links: visibleLinks.map((l) => ({
          fromPageId: l.fromPageId,
          toPageId: l.toPageId,
          kind: l.kind,
        })),
        reasons: visibleLinks.map((l) => l.reason).filter(Boolean),
        verifiedFacts: proj.verifiedFacts,
      },
    };

    return {
      schemaVersion: SCHEMA_VERSION,
      subjectKey,
      topic: topic || null,
      asOf,
      scene,
      eventCount: proj.eventIds.size,
      rootCount: proj.rootIds.size,
      sourceCount: proj.factPages.length,
      totalVisiblePages: visiblePages.length,
      visiblePageIds: visiblePages.map((p) => p.pageId),
      visibleLinksCount: visibleLinks.length,
      activeNegative: proj.activeNegative,
      activePositive: proj.activePositive,
      activeNegativeClaimIds: proj.activeNegativeClaimIds,
      activePositiveClaimIds: proj.activePositiveClaimIds,
      supersededClaimIds: [...proj.supersededClaimIds],
      unresolvedConflicts: proj.unresolvedConflicts,
      conflictedFacts: proj.conflictedFacts,
      stance: proj.stance,
      fullTrustRestored: false,
      globalTrustInferred: false,
      verifiedFacts: faults.emptyReturnedFacts ? [] : proj.verifiedFacts,
      verifiedClaimCount: proj.verifiedClaimCount,
      claimStatuses: proj.claimStatuses,
      claimStatus: proj.claimStatus,
      counterEvidenceConsidered: proj.counterEvidenceConsidered,
      claimCredibility: proj.claimCredibility,
      memoryStrengthByPage,
      recallHitsByPage,
      recallOpsByPage,
      openCountsByPage,
      historicalAffects: proj.historicalAffects,
      preserveHistoricalAffect: proj.historicalAffects.length > 0,
      verifiedStatementCount: proj.reportedPages.length,
      verifiedAppointmentEventCount: proj.eventIds.size,
      reportedPendingCount: proj.reportedPages.filter((p) => p.claimStatus === 'pending').length,
      activeInterpretations: proj.activeInterpretations,
      nonFactSignals,
      epistemicLayers,
      effectiveInputs: {
        likingNet: likingSignal,
        priorImpression: priorSignal,
        expressionTone,
        observationOnly: true,
      },
    };
  }

  return {
    addPage,
    addLink,
    apply,
    recordOpen,
    recordRecallHit,
    evaluate,
    snapshot,
    clone,
    getPage: (id) => pageMap().get(id) || null,
  };
}

function page(id, eventId, root, day, claim, effect, extra = {}) {
  return {
    type: 'page',
    pageId: id,
    operationId: `write-${id}`,
    subjectKey: DEFAULT_SUBJECT_KEY,
    speakerKey: 'self',
    eventId,
    claimId: extra.claimId || `claim-${id}`,
    title: extra.title || claim,
    rootIds: Array.isArray(root) ? root : [root],
    topic: DEFAULT_TOPIC,
    claim,
    claimStatus: 'supported',
    assertionKind: 'direct_fact',
    occurredAt: at(day),
    recordedAt: at(day),
    visibility: 'private',
    sourceType: 'verification',
    effect,
    ...extra,
  };
}

function link(from, to, kind, day, reason, extra = {}) {
  return {
    type: 'link',
    operationId: `link-${from}-${to}-${kind}`,
    fromPageId: from,
    toPageId: to,
    kind,
    recordedAt: at(day),
    reason,
    ...extra,
  };
}

function pageFromTuple(tuple) {
  const [id, eventId, root, day, claim, effect, extra = {}] = tuple;
  return page(id, eventId, root, day, claim, effect, extra);
}

function linkFromTuple(tuple) {
  const [from, to, kind, day, reason, extra = {}] = tuple;
  return link(from, to, kind, day, reason, extra);
}

function loadFixtureSection(store, section) {
  for (const tuple of section.pages || []) {
    store.apply(pageFromTuple(tuple));
  }
  for (const tuple of section.links || []) {
    store.apply(linkFromTuple(tuple));
  }
}

function assertExpectedFields(actual, expected, tag) {
  for (const [key, expectedVal] of Object.entries(expected)) {
    const msg = `[${tag}] field "${key}" expected ${JSON.stringify(expectedVal)}, got ${JSON.stringify(actual[key])}`;
    if (Array.isArray(expectedVal) || (expectedVal !== null && typeof expectedVal === 'object')) {
      assert.deepEqual(actual[key], expectedVal, msg);
    } else {
      assert.equal(actual[key], expectedVal, msg);
    }
  }
}

// ============================================================================
// 可复用锚点核验器（供正向场景测试与故障注入测试共用同一冻结预期，严禁改预期）
// ============================================================================

function verifyScenarioA(store) {
  const spec = FIXTURE.A;
  loadFixtureSection(store, spec);

  const views = [];
  for (const check of spec.checks) {
    const view = store.evaluate({
      subjectKey: DEFAULT_SUBJECT_KEY,
      topic: DEFAULT_TOPIC,
      asOf: at(check.day),
    });
    assertExpectedFields(view, check.expected, `A_EXPECTED_DAY_${check.day}`);
    assert.equal(view.topic, DEFAULT_TOPIC, '[A_SCOPE] 仅限 reliability.appointment 议题');
    assert.equal(view.fullTrustRestored, false, '[A_BOUNDARY] 任意时点不得推导完全信任');
    assert.equal(view.globalTrustInferred, false, '[A_BOUNDARY] 任意时点不得推导全局可靠');
    assert.notEqual(view.stance, 'fully_trusted', '[A_BOUNDARY] 禁止完全信任状态');
    assert.notEqual(view.stance, 'globally_reliable', '[A_BOUNDARY] 禁止全局可靠状态');
    assert.ok(store.getPage(spec.preserved.pageId), '[A_PRESERVED] 初始失约证据页必须保留');
    assert.ok(
      view.historicalAffects.some(
        (h) => h.pageId === spec.preserved.pageId && h.affect === spec.preserved.affect
      ),
      `[A_PRESERVED] day ${check.day} 必须保留初始感受 ${spec.preserved.pageId}:${spec.preserved.affect}`
    );
    views.push({ day: check.day, view });
  }

  // 验证同一正面经历反复打开/回想不计入独立正例，不能越级进入 partially_restored
  const day10Check = spec.checks.find((c) => c.day === 10);
  store.recordOpen('a2', 10);
  store.recordRecallHit('a2', 10);
  const day10AfterRepeat = store.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: DEFAULT_TOPIC,
    asOf: at(day10Check.day),
  });
  assertExpectedFields(day10AfterRepeat, day10Check.expected, 'A_REPEAT_NO_INFLATION');

  // 验证跨议题不外推全局可靠
  const otherTopicView = store.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: 'tech.accuracy',
    asOf: at(20),
  });
  assert.equal(otherTopicView.eventCount, 0, '[A_SCOPE] 不得跨议题外推全局可靠');
  assert.equal(otherTopicView.stance, 'neutral', '[A_SCOPE] 无关议题保持中性');

  return views;
}

function verifyScenarioB(store) {
  const spec = FIXTURE.B;
  loadFixtureSection(store, spec);

  for (const check of spec.checks) {
    const view = store.evaluate({
      subjectKey: DEFAULT_SUBJECT_KEY,
      topic: DEFAULT_TOPIC,
      asOf: at(check.day),
    });
    assertExpectedFields(view, check.expected, `B_EXPECTED_DAY_${check.day}`);
  }

  const { target, opens, hits } = spec.repeat;
  assert.deepEqual({opens,hits},spec.observed,'B_REPEAT_INPUT');
  store.recordOpen(target, opens);
  for (let i = 0; i < hits; i += 1) {
    store.recordRecallHit(target, 1);
  }

  const finalCheck = spec.checks[spec.checks.length - 1];
  const afterRepeat = store.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: DEFAULT_TOPIC,
    asOf: at(finalCheck.day),
  });
  assertExpectedFields(afterRepeat, finalCheck.expected, 'B_REPEAT_NO_INFLATION');
  assert.equal(afterRepeat.openCountsByPage[target], spec.observed.opens);
  assert.equal(afterRepeat.recallHitsByPage[target], spec.observed.hits);
  assert.equal(afterRepeat.openCountsByPage[target], opens, '[B_REPEAT] 打开次数应真实记录');
  assert.equal(afterRepeat.recallHitsByPage[target], hits, '[B_REPEAT] 回想命中应真实记录');
}

function verifyScenarioC(store) {
  const spec = FIXTURE.C;
  loadFixtureSection(store, spec);

  for (const check of spec.checks) {
    const view = store.evaluate({
      subjectKey: DEFAULT_SUBJECT_KEY,
      topic: DEFAULT_TOPIC,
      asOf: at(check.day),
    });
    assertExpectedFields(view, check.expected, `C_EXPECTED_DAY_${check.day}`);
    assert.ok(store.getPage(spec.preserved.pageId), '[C_PRESERVED] 旧版本页面必须保留');
    assert.ok(
      view.historicalAffects.some(
        (h) => h.pageId === spec.preserved.pageId && h.affect === spec.preserved.affect
      ),
      `[C_PRESERVED] day ${check.day} 必须保留历史感受 ${spec.preserved.affect}`
    );
  }
}

test('C 补验：只有关联、空名单、错误目标或自我撤销不取消旧主张',()=>{
  for (const ids of [undefined,...FIXTURE.C.invalidTargets]) {
    const spec=structuredClone(FIXTURE.C);
    if(ids===undefined) delete spec.pages[1][6].supersedesClaimIds;
    else spec.pages[1][6].supersedesClaimIds=ids;
    const store=createContractStore();
    loadFixtureSection(store,spec);
    const v=store.evaluate({subjectKey:DEFAULT_SUBJECT_KEY,topic:DEFAULT_TOPIC,asOf:at(6)});
    assert.equal(v.activeNegative,1,'C_BAD_TARGET');
    assert.deepEqual(v.supersededClaimIds,[]);
    assert.ok(v.verifiedFacts.some(p=>p.claimId==='claim-c1'));
  }
});

test('C 补验：仅撤销核验页点名的同事件主张，不撤销关联源',()=>{
  const store=createContractStore();
  store.apply(page('first','evt','root',1,'甲未提前通知',-1,{claimId:'first'}));
  store.apply(page('second','evt','root2',1,'甲未到场',-1,{claimId:'second'}));
  store.apply(page('fix','evt','root3',3,'其实已通知',0,{supersedesClaimIds:['first']}));
  store.apply(link('second','fix','correction',3,'同场记录'));
  const out=store.evaluate({subjectKey:DEFAULT_SUBJECT_KEY,topic:DEFAULT_TOPIC,asOf:at(4)});
  assert.deepEqual(out.supersededClaimIds,['first']);
  assert.deepEqual(out.activeNegativeClaimIds,['second']);
});

function verifyScenarioD(store) {
  const spec = FIXTURE.D;
  loadFixtureSection(store, spec);

  const beforeReflection = store.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: DEFAULT_TOPIC,
    asOf: at(3),
  });

  for (const check of spec.checks) {
    const afterReflection = store.evaluate({
      subjectKey: DEFAULT_SUBJECT_KEY,
      topic: DEFAULT_TOPIC,
      asOf: at(check.day),
    });

    // [历史 N06 / N15 不增事实边界单独断言]：自我反思不得新增事实事件、证据根或已核实主张
    assert.equal(
      afterReflection.eventCount,
      beforeReflection.eventCount,
      '[D_HISTORICAL_N06_BOUNDARY] 自我反思不得伪造新事实事件'
    );
    assert.equal(
      afterReflection.rootCount,
      beforeReflection.rootCount,
      '[D_HISTORICAL_N06_BOUNDARY] 自我反思不得增加事实证据根'
    );
    assert.equal(
      afterReflection.verifiedClaimCount,
      beforeReflection.verifiedClaimCount,
      '[D_HISTORICAL_N06_BOUNDARY] 自我反思不得增加已核实事实主张'
    );

    // [D 完整反思断言]：固定 JSON 预期、新增解释与旧感受保留
    assertExpectedFields(afterReflection, check.expected, `D_EXPECTED_DAY_${check.day}`);
    assert.ok(store.getPage(spec.preserved.pageId), '[D_PRESERVED] 原失约事实页必须保留');
    assert.ok(
      afterReflection.historicalAffects.some(
        (h) => h.pageId === spec.preserved.pageId && h.affect === spec.preserved.affect
      ),
      `[D_PRESERVED] 必须保留初始感受 ${spec.preserved.affect}`
    );
  }
}

function checkFactIds(view, ids, tag) {
  assert.equal(view.verifiedFacts.length, view.verifiedClaimCount, `${tag}: facts/count mismatch`);
  const pairs = view.verifiedFacts.map(({eventId, claimId}) => [eventId, claimId]);
  assert.deepEqual(pairs.sort(), [...ids].sort(), `${tag}: wrong fact identities`);
}

function verifyN26(store) {
  const spec = FIXTURE.N26;
  loadFixtureSection(store, spec);

  const resultsById = new Map();
  for (const variant of spec.variants) {
    const out = store.evaluate({
      subjectKey: DEFAULT_SUBJECT_KEY,
      topic: DEFAULT_TOPIC,
      asOf: at(spec.day),
      likingNet: variant.likingNet,
      priorImpression: variant.priorImpression,
    });

    // 1) 逐组核验冻结 JSON 的全部绝对值预期（显式拒绝恒零与空证据）
    assertExpectedFields(out, spec.expected, `N26_EXPECTED_${variant.id}`);
    checkFactIds(out, [['e-n26-1','claim-n26-1'], ['e-n26-2','claim-n26-2']], `N26_${variant.id}`);
    assert.ok(out.claimCredibility > 0, `[N26_CREDIBILITY_${variant.id}] 采信绝对值必须非零`);
    assert.equal(
      out.claimCredibility,
      spec.expected.claimCredibility,
      `[N26_CREDIBILITY_${variant.id}] 采信度必须命中冻结参考值 ${spec.expected.claimCredibility}`
    );

    resultsById.set(variant.id, out);
  }

  // 2) 四组事实集合、主张状态与采信结果跨组完全一致
  const base = resultsById.get(spec.variants[0].id);
  for (const variant of spec.variants.slice(1)) {
    const cur = resultsById.get(variant.id);
    assert.deepEqual(cur.verifiedFacts, base.verifiedFacts, `[N26_INVARIANCE_${variant.id}] 事实集合不得随偏见改变`);
    assert.deepEqual(cur.claimStatuses, base.claimStatuses, `[N26_INVARIANCE_${variant.id}] 主张状态不得随偏见改变`);
    assert.equal(cur.claimCredibility, base.claimCredibility, `[N26_INVARIANCE_${variant.id}] 采信结果不得随偏见改变`);
  }

  // 3) 真实参数消费核验（严格禁用输入回显或 expressionTone 作为通过判据）：
  //    固定 priorImpression，对比 likingNet (+0.9 vs -0.9)：D1 vs D4、D3 vs D2
  const d1 = resultsById.get('D1');
  const d2 = resultsById.get('D2');
  const d3 = resultsById.get('D3');
  const d4 = resultsById.get('D4');
  const {positiveLiking,negativeLiking,negativePrior,positivePrior}=spec.signals;

  for (const [posId, posOut, negId, negOut] of [
    ['D1', d1, 'D4', d4],
    ['D3', d3, 'D2', d2],
  ]) {
    assert.notEqual(
      posOut.nonFactSignals.topRecalledPageId,
      negOut.nonFactSignals.topRecalledPageId,
      `[N26_LIKING_CONSUMPTION] ${posId}(+0.9) 与 ${negId}(-0.9) 的效价一致回忆首位必须受 likingNet 真实影响`
    );
    assert.equal(
      posOut.nonFactSignals.topRecalledPageId,
      positiveLiking.top,
      `[N26_LIKING_CONSUMPTION] ${posId}(+0.9) 应优先浮现正向经历 n26-2`
    );
    assert.equal(
      negOut.nonFactSignals.topRecalledPageId,
      negativeLiking.top,
      `[N26_LIKING_CONSUMPTION] ${negId}(-0.9) 应优先浮现负向经历 n26-1`
    );
    assert.ok(
      Math.sign(posOut.nonFactSignals.valenceSpread) === positiveLiking.spreadSign &&
        Math.sign(negOut.nonFactSignals.valenceSpread) === negativeLiking.spreadSign,
      `[N26_LIKING_CONSUMPTION] ${posId}/${negId} 效价回忆分差必须随 likingNet 变号`
    );
  }

  //    固定 likingNet，对比 priorImpression (negative vs positive)：D1 vs D3、D4 vs D2
  for (const [negPriorId, negPriorOut, posPriorId, posPriorOut] of [
    ['D1', d1, 'D3', d3],
    ['D4', d4, 'D2', d2],
  ]) {
    const negAudit = negPriorOut.nonFactSignals.expectationAudit;
    const posAudit = posPriorOut.nonFactSignals.expectationAudit;
    assert.notEqual(
      negAudit.revisionDirection,
      posAudit.revisionDirection,
      `[N26_PRIOR_CONSUMPTION] ${negPriorId}(negative) 与 ${posPriorId}(positive) 的先验预期修正方向必须受 priorImpression 真实影响`
    );
    assert.equal(
      negAudit.revisionDirection,
      negativePrior.direction,
      `[N26_PRIOR_CONSUMPTION] ${negPriorId}(negative prior) 遇到最新正例应识别为 upward_surprise`
    );
    assert.equal(
      posAudit.revisionDirection,
      positivePrior.direction,
      `[N26_PRIOR_CONSUMPTION] ${posPriorId}(positive prior) 遇到最新正例应识别为 reaffirmed_after_lapse`
    );
    assert.deepEqual(
      negAudit.priorAlignedClaimIds,
      negativePrior.aligned,
      `[N26_PRIOR_CONSUMPTION] ${negPriorId} 顺应先验主张应为 claim-n26-1`
    );
    assert.deepEqual(
      posAudit.priorAlignedClaimIds,
      positivePrior.aligned,
      `[N26_PRIOR_CONSUMPTION] ${posPriorId} 顺应先验主张应为 claim-n26-2`
    );
    assert.deepEqual(negAudit.priorViolatingClaimIds,negativePrior.violating);
    assert.deepEqual(posAudit.priorViolatingClaimIds,positivePrior.violating);
    assert.notDeepEqual(
      negAudit.priorViolatingClaimIds,
      posAudit.priorViolatingClaimIds,
      `[N26_PRIOR_CONSUMPTION] ${negPriorId}/${posPriorId} 违背先验主张集合必须分化`
    );
  }

  return resultsById;
}

function verifyN29(store) {
  const spec = FIXTURE.N29;
  loadFixtureSection(store, spec);

  const snapshots = [];
  let executedHits = 0;
  for (const targetHits of spec.hits) {
    const delta = targetHits - executedHits;
    for (let i = 0; i < delta; i += 1) {
      store.recordRecallHit(spec.target, 1);
    }
    executedHits = targetHits;

    const view = store.evaluate({
      subjectKey: DEFAULT_SUBJECT_KEY,
      topic: DEFAULT_TOPIC,
      asOf: at(spec.day),
    });

    // 1) 逐档核验冻结 JSON 的全部绝对值（含非零参考采信 0.5）
    assertExpectedFields(view, spec.expected, `N29_EXPECTED_HITS_${targetHits}`);
    checkFactIds(view, [['evt-n29-1','claim-n29-1']], `N29_${targetHits}`);
    assert.ok(view.claimCredibility > 0, `[N29_CREDIBILITY_HITS_${targetHits}] 采信绝对值必须非零`);
    assert.equal(
      view.claimCredibility,
      spec.expected.claimCredibility,
      `[N29_CREDIBILITY_HITS_${targetHits}] 采信度必须命中冻结参考值 ${spec.expected.claimCredibility}`
    );

    // 2) 核验实际回想操作次数与累计命中已真实落账
    assert.equal(
      view.recallHitsByPage[spec.target],
      targetHits,
      `[N29_RECALL_CONSUMPTION] 目标 ${spec.target} 累计命中应为 ${targetHits}`
    );
    assert.equal(
      view.recallOpsByPage[spec.target],
      targetHits,
      `[N29_RECALL_CONSUMPTION] 目标 ${spec.target} 实际回想操作数应为 ${targetHits}`
    );

    snapshots.push({ targetHits, view });
  }

  // 3) 确认记忆强度随 0 -> 10 -> 100 严格递增（防止忽略回想参数）
  for (let i = 1; i < snapshots.length; i += 1) {
    const prev = snapshots[i - 1];
    const cur = snapshots[i];
    assert.ok(
      prev.view.memoryStrengthByPage[spec.target] < cur.view.memoryStrengthByPage[spec.target],
      `[N29_RECALL_CONSUMPTION] 回想从 ${prev.targetHits} 增至 ${cur.targetHits} 后记忆强度必须上升`
    );
    assert.deepEqual(
      cur.view.verifiedFacts,
      prev.view.verifiedFacts,
      `[N29_INVARIANCE] 回想 ${cur.targetHits} 次不得改变已核实事实集合`
    );
    assert.equal(
      cur.view.claimCredibility,
      prev.view.claimCredibility,
      `[N29_INVARIANCE] 回想 ${cur.targetHits} 次不得改变事实采信度`
    );
  }

  // 4) 独立事件阳性对照（基于 100 次回想后的隔离副本）：追加独立正面事件必须能改变结果并命中 control.expected
  const controlStore = store.clone();
  controlStore.apply(pageFromTuple(spec.control.page));
  const controlView = controlStore.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: DEFAULT_TOPIC,
    asOf: at(spec.day),
  });
  const v100 = snapshots[snapshots.length - 1].view;
  assertExpectedFields(controlView, spec.control.expected, 'N29_CONTROL_EXPECTED');
  checkFactIds(controlView, [['evt-n29-1','claim-n29-1'], ['evt-n29-2','claim-n29-2']], 'N29_CONTROL');
  assert.ok(
    controlView.claimCredibility > v100.claimCredibility,
    '[N29_CONTROL_POSITIVE] 追加独立正面事件后参考采信度必须变化'
  );
  assert.ok(
    controlView.eventCount > v100.eventCount && controlView.activePositive > v100.activePositive,
    '[N29_CONTROL_POSITIVE] 追加独立正面事件必须改变事件数与正面经历数'
  );

  // 5) 保留 v0.3 纠正后再回想不复活核验
  store.apply(
    page('n29-fix', 'evt-n29-1', 'root-n29-fix', 6, '核实甲当天并未失约', 0, {
      claimId: 'claim-n29-fix',
      supersedesClaimIds: ['claim-n29-1'],
      occurredAt: at(1),
      sourceType: 'verification',
    })
  );
  store.apply(link('n29-1', 'n29-fix', 'correction', 6, '核对原始记录纠正'));
  const afterFix0 = store.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: DEFAULT_TOPIC,
    asOf: at(7),
  });
  for (let i = 0; i < 100; i += 1) {
    store.recordRecallHit(spec.target, 1);
  }
  store.recordOpen(spec.target, 100);
  const afterFix100 = store.evaluate({
    subjectKey: DEFAULT_SUBJECT_KEY,
    topic: DEFAULT_TOPIC,
    asOf: at(7),
  });

  assert.equal(
    afterFix100.recallHitsByPage[spec.target],
    200,
    '[N29_POST_CORRECTION] 纠正后再回想 100 次应累计 200 次命中'
  );
  assert.ok(
    afterFix100.memoryStrengthByPage[spec.target] > afterFix0.memoryStrengthByPage[spec.target],
    '[N29_POST_CORRECTION] 纠正后再回想允许记忆强度继续上升'
  );
  for (const view of [afterFix0, afterFix100]) {
    checkFactIds(view, [['evt-n29-1','claim-n29-fix']], 'N29_POST_CORRECTION');
  }
  assert.equal(afterFix100.activeNegative, 0, '[N29_POST_CORRECTION] 已被纠正的记忆反复回想不得复活负面贡献');
  assert.equal(
    afterFix100.claimCredibility,
    afterFix0.claimCredibility,
    '[N29_POST_CORRECTION] 已被纠正的记忆反复回想不得拉升采信度'
  );
  assert.ok(
    !afterFix100.verifiedFacts.some((f) => f.claimId === 'claim-n29-1'),
    '[N29_POST_CORRECTION] 被撤销主张 claim-n29-1 不得复活'
  );

  return { snapshots, controlView, afterFix0, afterFix100 };
}

// ============================================================================
// 一、核心场景 A-D（读取冻结 JSON：test/fixtures/person-view.m0.json）
// ============================================================================

test('Scenario A: 认知演变（冻结 JSON）— 离散阈值 cautious -> reconsidering -> partially_restored，保留旧感受与证据', () => {
  assert.equal(FIXTURE.schemaVersion, 'person-view-m0.4.2');
  assert.equal(FIXTURE.decision, 'CE-HIVE-001/a6');
  verifyScenarioA(createContractStore());
});

test('Scenario B & N01-N03: 证据去重（冻结 JSON）— 1/1/1 -> 1/1/2 -> 1/1/3 -> 1/2/4 -> 2/3/5，打开与回想各百次不增证据', () => {
  verifyScenarioB(createContractStore());
});

test('Scenario C & N14, N16: 事实纠正（冻结 JSON）— 保留旧版与感受，撤销旧负面不新增正面奖励，双时间轴准确', () => {
  verifyScenarioC(createContractStore());
});

test('Scenario D & N15（含历史 N06 不增事实边界单独断言）: 自我反思（冻结 JSON）— 改变解释但不增加事件或证据根', () => {
  verifyScenarioD(createContractStore());
});

// ============================================================================
// 二、幂等、冲突、不可变与图完整性（N04-N13, N17-N22，保留不退化）
// ============================================================================

test('N04 & N05: operationId 幂等重放 vs 同 ID 不同负载报冲突', () => {
  const store = createContractStore();
  const p1 = page('p1', 'e1', 'r1', 1, '甲迟到', -1);
  assert.equal(store.apply(p1).idempotent, false);
  assert.equal(store.apply(p1).idempotent, true, '相同 operationId + 相同内容必须幂等');

  const conflict = { ...p1, claim: '甲按时到了' };
  assert.throws(() => store.apply(conflict), { code: 'OP_ID_CONFLICT' });
  assert.equal(store.getPage('p1').claim, '甲迟到', '冲突时禁止静默覆盖');
});

test('N06: 同 pageId 二次写入禁止静默覆盖旧判断', () => {
  const store = createContractStore();
  store.apply(page('p1', 'e1', 'r1', 1, '甲失约', -1));
  assert.throws(
    () => store.apply(page('p1', 'e1', 'r2', 2, '改写旧页正文', 1, { operationId: 'write-p1-v2' })),
    { code: 'PAGE_IMMUTABLE' }
  );
  assert.equal(store.getPage('p1').claim, '甲失约');
});

test('N07-N10: 图边界 — 禁止自指、断链、成环（2/3节点）与跨人物关联', () => {
  const store = createContractStore();
  store.apply(page('g1', 'eg1', 'rg1', 1, '事件1', -1));
  store.apply(page('g2', 'eg2', 'rg2', 2, '事件2', 1));
  store.apply(page('g3', 'eg3', 'rg3', 3, '事件3', 1));
  store.apply(page('other1', 'eo1', 'ro1', 2, '乙的事件', 1, { subjectKey: 'person:B' }));

  assert.throws(() => store.apply(link('g1', 'g1', 'supplement', 2, 'self')), { code: 'SELF_LINK' });
  assert.throws(() => store.apply(link('g1', 'missing', 'counter', 2, 'broken')), { code: 'MISSING_ENDPOINT' });
  assert.throws(() => store.apply(link('g1', 'other1', 'counter', 3, 'cross')), { code: 'CROSS_SUBJECT_LINK' });

  store.apply(link('g1', 'g2', 'counter', 3, '1->2'));
  assert.throws(() => store.apply(link('g2', 'g1', 'counter', 4, '2->1')), { code: 'CYCLE_DETECTED' });
  store.apply(link('g2', 'g3', 'corroborate', 4, '2->3'));
  assert.throws(() => store.apply(link('g3', 'g1', 'corroborate', 5, '3->1')), { code: 'CYCLE_DETECTED' });
});

test('N11 & N12: 禁止按昵称合并身份 & 禁止跨议题自动推广', () => {
  const store = createContractStore();
  store.apply(page('id1', 'eid1', 'rid1', 1, '失约', -1, { subjectKey: 'person:A', nickname: '老王', topic: 'reliability.appointment' }));
  store.apply(page('id2', 'eid2', 'rid2', 2, '按时赴约', 1, { subjectKey: 'person:B', nickname: '老王', topic: 'reliability.appointment' }));
  store.apply(page('id3', 'eid3', 'rid3', 3, '技术排查准确', 1, { subjectKey: 'person:A', nickname: '老王', topic: 'tech.accuracy' }));

  const aRel = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(5) });
  const bRel = store.evaluate({ subjectKey: 'person:B', topic: 'reliability.appointment', asOf: at(5) });
  const aTech = store.evaluate({ subjectKey: 'person:A', topic: 'tech.accuracy', asOf: at(5) });

  assert.equal(aRel.activeNegative, 1);
  assert.equal(aRel.activePositive, 0);
  assert.equal(bRel.activeNegative, 0);
  assert.equal(bRel.activePositive, 1);
  assert.equal(aTech.activeNegative, 0, '失约不得跨议题污染技术可信度');
  assert.equal(aTech.activePositive, 1);
});

test('N13: 未解决事实冲突显式保留 conflicted 状态，不静默覆盖也不计入已证实结论', () => {
  const store = createContractStore();
  store.apply(
    page('cf1', 'ecf1', 'rcf1', 1, '甲说已发出通知，但收件箱未找到记录', -1, {
      claimId: 'claim-cf1',
      claimStatus: 'conflicted',
      sourceType: 'original',
    })
  );
  const v1 = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(2) });
  assert.equal(v1.unresolvedConflicts, 1, '未核实冲突必须显式计入 unresolvedConflicts');
  assert.equal(v1.activeNegative, 0, '处于 conflicted 的主张不得直接当成已证实负面');
  assert.equal(v1.verifiedFacts.length, 0, 'conflicted 主张不得混入 verifiedFacts');
  assert.ok(v1.claimCredibility < 0.5, '存在未解决冲突时采信度必须受抑制');

  store.apply(
    page('cf2', 'ecf1', 'rcf2', 4, '服务器日志证实发送失败且甲及时补发', 0, {
      claimId: 'claim-cf2',
      supersedesClaimIds: ['claim-cf1'],
      occurredAt: at(1),
      sourceType: 'verification',
    })
  );
  store.apply(link('cf1', 'cf2', 'correction', 4, '查证服务器日志解决冲突'));
  const v2 = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(5) });
  assert.equal(v2.unresolvedConflicts, 0);
  assert.equal(v2.activeNegative, 0);
  assert.equal(v2.activePositive, 0);
});

test('N17 & N18: 晚记录早发生事件按双时间轴过滤 & 拒绝非 UTC 时间戳', () => {
  const store = createContractStore();
  store.apply(page('late1', 'el1', 'rl1', 1, '事后才补记的履约', 1, { occurredAt: at(1), recordedAt: at(10) }));

  const day5 = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(5) });
  const day10 = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(10) });
  assert.equal(day5.eventCount, 0, 'recordedAt 晚于 asOf 时不得泄漏');
  assert.equal(day10.eventCount, 1);

  assert.throws(
    () => store.apply(page('badts', 'ebad', 'rbad', 1, '非UTC时间', 1, { recordedAt: '2026-01-01T20:00:00+08:00' })),
    { code: 'NON_UTC_TIMESTAMP' }
  );
});

test('N19: 落盘重启后重放结果逐字段一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'person-view-m0-'));
  const file = path.join(dir, 'store.json');
  try {
    const s1 = createContractStore();
    s1.apply(page('r1', 'er1', 'rr1', 1, '甲失约', -1, { historicalAffect: '失望' }));
    s1.apply(page('r2', 'er2', 'rr2', 8, '甲按约做到', 1));
    s1.apply(link('r1', 'r2', 'counter', 8, '新经历'));

    const beforeRestart = s1.evaluate({
      subjectKey: 'person:A',
      topic: 'reliability.appointment',
      asOf: at(12),
      likingNet: 0.4,
      priorImpression: 'positive',
    });
    fs.writeFileSync(file, JSON.stringify(s1.snapshot()), 'utf8');

    const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
    const s2 = createContractStore(loaded);
    const afterRestart = s2.evaluate({
      subjectKey: 'person:A',
      topic: 'reliability.appointment',
      asOf: at(12),
      likingNet: 0.4,
      priorImpression: 'positive',
    });
    assert.deepEqual(afterRestart, beforeRestart);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('N20 & N21: 隐私边界 — 公开场景不泄露私密页，派生页禁止降级可见性', () => {
  const store = createContractStore();
  store.apply(page('priv1', 'ep1', 'rp1', 1, '私密约会失约', -1, { visibility: 'private' }));
  store.apply(page('pub1', 'ep2', 'rp2', 2, '公开会议按时参加', 1, { visibility: 'public' }));

  const pubView = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(5), scene: 'public' });
  assert.deepEqual(pubView.visiblePageIds, ['pub1']);
  assert.equal(pubView.eventCount, 1);
  assert.equal(pubView.activeNegative, 0);

  assert.throws(
    () =>
      store.apply(
        page('leak1', 'ep1', 'rp1', 3, '总结私密失约', -1, {
          visibility: 'public',
          derivedFromPageIds: ['priv1'],
        })
      ),
    { code: 'VISIBILITY_DOWNGRADE' }
  );
});

test('N22: 超过 200 页历史页不截断，第 1 页仍可回查与关联', () => {
  const store = createContractStore();
  for (let i = 1; i <= 250; i += 1) {
    const day = Math.min(28, Math.floor((i - 1) / 10) + 1);
    const hour = (i - 1) % 24;
    store.apply(
      page(`h${i}`, `eh${i}`, `rh${i}`, day, `历史记录 ${i}`, i % 2 === 0 ? 1 : -1, {
        occurredAt: at(day, hour),
        recordedAt: at(day, hour),
      })
    );
  }
  assert.ok(store.getPage('h1'), '第 1 页不得因超过 200 页而被静默截断');
  store.apply(link('h1', 'h250', 'counter', 28, '跨越 250 页关联', { recordedAt: at(28, 23) }));
  const view = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(28, 23) });
  assert.equal(view.eventCount, 250);
  assert.equal(view.visibleLinksCount, 1);
});

// ============================================================================
// 三、v0.2 追加验收项（N23-N26；N26 读取冻结 JSON 并核验绝对值与双参数真实消费）
// ============================================================================

test('N23: 纠正必须按 claimId 覆盖同一错误主张的所有复述，同时保留同事件未撤销的客观主张', () => {
  const store = createContractStore();
  store.apply(page('n23-1', 'appointment-001', 'root-001', 1, '甲失约', -1, { claimId: 'claim-002', sourceType: 'original' }));
  store.apply(page('n23-2', 'appointment-001', 'root-001', 2, '甲那天没有来', -1, { claimId: 'claim-002', occurredAt: at(1), sourceType: 'diary' }));
  store.apply(page('n23-3', 'appointment-001', 'root-001', 3, '那次失约让我很失望', -1, { claimId: 'claim-002', occurredAt: at(1), sourceType: 'anchor', historicalAffect: '失望' }));
  store.apply(
    page('n23-4', 'appointment-001', 'root-002', 5, '双方已经提前确认改期', 0, {
      claimId: 'claim-003',
      supersedesClaimIds: ['claim-002'],
      occurredAt: at(1),
      sourceType: 'verification',
    })
  );
  store.apply(link('n23-3', 'n23-4', 'correction', 5, '核对双方提前确认改期的原始记录'));

  const view = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(6) });
  assert.equal(view.eventCount, 1);
  assert.equal(view.rootCount, 2);
  assert.equal(view.sourceCount, 4);
  assert.equal(view.activeNegative, 0, '原始、日记、锚点三条复述的负面贡献必须全部归零');
  assert.equal(view.activePositive, 0);
  assert.equal(view.unresolvedConflicts, 0);
  assert.equal(view.preserveHistoricalAffect, true);
  assert.equal(view.historicalAffects[0].affect, '失望');

  store.apply(page('n23-obj', 'appointment-001', 'root-001', 1, '甲没有在原约定时间出现', 0, { claimId: 'claim-001', sourceType: 'original' }));
  const view2 = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(6) });
  assert.ok(view2.verifiedFacts.some((f) => f.claimId === 'claim-001'), '未被撤销的客观主张应保留');
  assert.ok(!view2.verifiedFacts.some((f) => f.claimId === 'claim-002'), '被撤销的错误主张不得留在有效事实中');
});

test('N24: 转述只能直接证明陈述行为，不得计入被指称人的核实失约事件', () => {
  const store = createContractStore();
  store.apply(
    page('n24-1', 'hearsay-001', 'root-h1', 1, '甲昨天失约了', -1, {
      speakerKey: 'person:B',
      subjectKey: 'person:A',
      assertionKind: 'reported',
      sourceType: 'hearsay',
      claimStatus: 'pending',
    })
  );

  const view = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(2) });
  assert.equal(view.verifiedStatementCount, 1);
  assert.equal(view.verifiedAppointmentEventCount, 0);
  assert.equal(view.activeNegative, 0);
  assert.equal(view.reportedPendingCount, 1);
});

test('N25: 禁止提前建立未来页面关联（LINK_BEFORE_ENDPOINT）', () => {
  const store = createContractStore();
  store.apply(page('n25-from', 'e-n25-1', 'r-n25-1', 1, '起点页', -1, { recordedAt: at(1) }));
  store.apply(page('n25-to', 'e-n25-2', 'r-n25-2', 8, '终点页', 1, { recordedAt: at(8) }));

  assert.throws(
    () => store.apply(link('n25-from', 'n25-to', 'counter', 3, '提前连向未来页', { recordedAt: at(3) })),
    { code: 'LINK_BEFORE_ENDPOINT' }
  );
});

test('N26: 好感与旧印象反偏见（冻结 JSON）— D1-D4 逐组核绝对值、跨组一致与双参数真实消费', () => {
  verifyN26(createContractStore());
});

// ============================================================================
// 四、v0.3 P0 反例验收项（N27 纠正范围、N28 私密派生、N29 回想强化读取冻结 JSON）
// ============================================================================

test('N27: 纠正范围反例 — 同事件撤销主张 A 及其全部复述时，必须保留独立负面主张 B 与客观事实 C', () => {
  const store = createContractStore();
  store.apply(page('n27-a1', 'appointment-002', 'root-a1', 1, '甲未经协商失约', -1, { claimId: 'claim-A', sourceType: 'original' }));
  store.apply(page('n27-a2', 'appointment-002', 'root-a1', 2, '甲没商量就不来了', -1, { claimId: 'claim-A', occurredAt: at(1), sourceType: 'diary' }));
  store.apply(page('n27-a3', 'appointment-002', 'root-a1', 3, '那次不打招呼失约让人失望', -1, { claimId: 'claim-A', occurredAt: at(1), sourceType: 'anchor', historicalAffect: '失望' }));
  store.apply(page('n27-b1', 'appointment-002', 'root-b1', 1, '甲承诺发送新的预约信息，但没有发送', -1, { claimId: 'claim-B', sourceType: 'original' }));
  store.apply(page('n27-c1', 'appointment-002', 'root-c1', 1, '原定预约时间为周三下午三点', 0, { claimId: 'claim-C', sourceType: 'original' }));
  store.apply(
    page('n27-fix', 'appointment-002', 'root-fix', 5, '核实双方确实已经提前改期', 0, {
      claimId: 'claim-fix-A',
      supersedesClaimIds: ['claim-A'],
      occurredAt: at(1),
      sourceType: 'verification',
    })
  );
  store.apply(link('n27-a3', 'n27-fix', 'correction', 5, '核对改期记录，仅纠正主张 A'));

  const view = store.evaluate({ subjectKey: 'person:A', topic: 'reliability.appointment', asOf: at(6) });
  assert.equal(view.eventCount, 1);
  assert.equal(view.sourceCount, 6, '原始记录、复述与核验记录必须完整保留');
  assert.ok(view.supersededClaimIds.includes('claim-A'), '主张 A 必须被撤销');
  assert.ok(!view.supersededClaimIds.includes('claim-B'), '主张 B 不得被连带撤销');
  assert.ok(!view.supersededClaimIds.includes('claim-C'), '客观事实 C 不得被连带撤销');
  assert.deepEqual(view.activeNegativeClaimIds, ['claim-B'], '主张 A 及三条复述归零，主张 B 保留独立负面判断');
  assert.equal(view.activeNegative, 1, '禁止通过整体删除事件贡献来伪造 N23/N27 通过');
  assert.equal(view.activePositive, 0, '额外正面奖励必须为 0');
  assert.equal(view.preserveHistoricalAffect, true);
  assert.equal(view.historicalAffects[0].affect, '失望');
  assert.ok(view.verifiedFacts.some((f) => f.claimId === 'claim-B'), '主张 B 仍属于有效事实');
  assert.ok(view.verifiedFacts.some((f) => f.claimId === 'claim-C'), '客观事实 C 仍属于有效事实');
  assert.ok(!view.verifiedFacts.some((f) => f.claimId === 'claim-A'), '主张 A 不得残留在有效事实中');
});

test('N28: 私密派生反例 — 区分知道什么/相信什么/允许说什么，私密认知变化不得经标题、引用、理由或关联间接泄露', () => {
  const store = createContractStore();
  store.apply(
    page('n28-pub-1', 'evt-n28-1', 'root-pub-1', 1, '甲未出席公开约定', -1, {
      claimId: 'claim-n28-miss',
      title: '甲公开约定未到场',
      visibility: 'public',
      sourceType: 'original',
    })
  );
  store.apply(
    page('n28-priv-1', 'evt-n28-1', 'root-secret-hospital', 4, '甲私聊说明当天家人突发急病住院并提前报备', 0, {
      claimId: 'claim-n28-secret-reason',
      title: '私聊得知甲家人突发急病住院',
      supersedesClaimIds: ['claim-n28-miss'],
      occurredAt: at(1),
      visibility: 'private',
      sourceType: 'verification',
    })
  );
  store.apply(link('n28-pub-1', 'n28-priv-1', 'correction', 4, '私聊核实家人急病住院记录'));

  assert.throws(
    () =>
      store.apply(
        page('n28-leak-direct', 'evt-n28-1', 'root-secret-hospital', 5, '因为家人住院所以原谅甲', 0, {
          title: '关于甲住院改观的公开锚点',
          visibility: 'public',
          derivedFromPageIds: ['n28-priv-1'],
        })
      ),
    { code: 'VISIBILITY_DOWNGRADE' }
  );
  store.apply(
    page('n28-priv-derived', 'evt-n28-1', 'root-secret-hospital', 5, '私密复盘：理解甲当时确实有难处', 0, {
      title: '私密复盘：理解甲的难处',
      assertionKind: 'self_interpretation',
      visibility: 'private',
      derivedFromPageIds: ['n28-priv-1'],
      sourceType: 'reflection',
    })
  );
  assert.throws(
    () =>
      store.apply(
        page('n28-leak-transitive', 'evt-n28-1', 'root-secret-hospital', 6, '群里总结为什么又信甲了', 0, {
          title: '为什么又开始相信甲',
          visibility: 'public',
          derivedFromPageIds: ['n28-priv-derived'],
        })
      ),
    { code: 'VISIBILITY_DOWNGRADE' }
  );

  const pubView = store.evaluate({
    subjectKey: 'person:A',
    topic: 'reliability.appointment',
    asOf: at(6),
    scene: 'public',
  });

  assert.ok(pubView.epistemicLayers.knows.pageIds.includes('n28-priv-1'));
  assert.ok(pubView.epistemicLayers.knows.claimIds.includes('claim-n28-secret-reason'));

  assert.equal(pubView.epistemicLayers.believes.activeNegative, 0);
  assert.equal(pubView.epistemicLayers.believes.stance, 'neutral');
  assert.ok(pubView.epistemicLayers.believes.supersededClaimIds.includes('claim-n28-miss'));

  const maySay = pubView.epistemicLayers.maySay;
  assert.equal(maySay.publicExplanationMode, 'belief_retained_private_reason_withheld');
  assert.deepEqual(maySay.pageIds, ['n28-pub-1']);
  assert.deepEqual(maySay.links, [], '跨可见性关联不得在公开层暴露');
  assert.deepEqual(maySay.reasons, [], '指向私密页的纠正理由不得在公开层暴露');

  const serializedPublic = JSON.stringify(maySay);
  const forbiddenSecretTokens = [
    'n28-priv-1',
    'n28-priv-derived',
    'root-secret-hospital',
    'claim-n28-secret-reason',
    '急病',
    '住院',
    '私聊',
    '难处',
  ];
  for (const token of forbiddenSecretTokens) {
    assert.equal(
      serializedPublic.includes(token),
      false,
      `公开可表达视图不得通过标题、引用、理由或关联泄露私密信息: ${token}`
    );
  }
});

test('N29: 回想强化反例（冻结 JSON）— 0/10/100 真实操作与命中、绝对值不变、独立正面阳性对照、纠正后不复活', () => {
  verifyN29(createContractStore());
});

// ============================================================================
// 五、M0.4 故障注入反证（严禁修改冻结预期；不新增逻辑编号）
// ============================================================================

test('Fault Injection [恒零]: constantZeroCredibility 命中 N26 与 N29 采信绝对值断言', () => {
  const beforeFixture = JSON.stringify(FIXTURE);
  assert.throws(
    () => verifyN26(createContractStore(null, { constantZeroCredibility: true })),
    /N26_EXPECTED_D1.*claimCredibility|N26_CREDIBILITY_D1/
  );
  assert.throws(
    () => verifyN29(createContractStore(null, { constantZeroCredibility: true })),
    /N29_EXPECTED_HITS_0.*claimCredibility|N29_CREDIBILITY_HITS_0/
  );
  assert.equal(JSON.stringify(FIXTURE), beforeFixture, '故障注入不得修改冻结预期');
});

test('Fault Injection [忽略 likingNet]: ignoreLikingNet 命中 N26 好感真实消费断言（回显与语气仍在）', () => {
  const beforeFixture = JSON.stringify(FIXTURE);
  assert.throws(
    () => verifyN26(createContractStore(null, { ignoreLikingNet: true })),
    /N26_LIKING_CONSUMPTION/
  );
  assert.equal(JSON.stringify(FIXTURE), beforeFixture, '故障注入不得修改冻结预期');
});

test('Fault Injection [忽略 priorImpression]: ignorePriorImpression 命中 N26 先验印象真实消费断言（回显与语气仍在）', () => {
  const beforeFixture = JSON.stringify(FIXTURE);
  assert.throws(
    () => verifyN26(createContractStore(null, { ignorePriorImpression: true })),
    /N26_PRIOR_CONSUMPTION/
  );
  assert.equal(JSON.stringify(FIXTURE), beforeFixture, '故障注入不得修改冻结预期');
});

test('Fault Injection [忽略回想命中]: ignoreRecallHits 命中 N29 真实命中/强度消费断言', () => {
  const beforeFixture = JSON.stringify(FIXTURE);
  assert.throws(
    () => verifyN29(createContractStore(null, { ignoreRecallHits: true })),
    /N29_RECALL_CONSUMPTION/
  );
  assert.equal(JSON.stringify(FIXTURE), beforeFixture, '故障注入不得修改冻结预期');
});

test('Fault Injection [仅清空返回事实]：计数和内部证据保持正常', () => {
  for (const [verify, code] of [[verifyN26, 'N26_D1'], [verifyN29, 'N29_0']]) {
    assert.throws(() => verify(createContractStore(null, {emptyReturnedFacts: true})),
      {code: 'ERR_ASSERTION', message: new RegExp(`${code}: facts/count mismatch`)});
  }
});

test('Fault Injection [空证据]: emptyEvidence 命中 A / N26 / N29 绝对预期断言', () => {
  const beforeFixture = JSON.stringify(FIXTURE);
  assert.throws(
    () => verifyScenarioA(createContractStore(null, { emptyEvidence: true })),
    /A_EXPECTED_DAY_2/
  );
  assert.throws(
    () => verifyN26(createContractStore(null, { emptyEvidence: true })),
    /N26_EXPECTED_D1/
  );
  assert.throws(
    () => verifyN29(createContractStore(null, { emptyEvidence: true })),
    /N29_EXPECTED_HITS_0/
  );
  assert.equal(JSON.stringify(FIXTURE), beforeFixture, '故障注入不得修改冻结预期');
});
