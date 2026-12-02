#!/usr/bin/env node
/**
 * Deterministic one-year simulation of persona stance across QQ/group, QQ/private,
 * pet and Bili. This is a scenario simulation, not a real conversation/model eval.
 * Usage: node scripts/simulate-persona-stance-year.mjs <persona.txt>
 */
import fs from 'node:fs';
import path from 'node:path';
import { deriveStanceFromPersona, createDynamicStanceState, addStanceSignal,
  composeDynamicStance } from '../src/stance.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/simulate-persona-stance-year.mjs <persona.txt>');
  process.exit(2);
}
const personaText = fs.readFileSync(path.resolve(file), 'utf8');
const derived = deriveStanceFromPersona(personaText);
// Scenario-only interpretation, explicitly based on quoted card excerpts; not auto-learned.
const scenarioBaseline = {
  values: { ...derived.stance.values, care: 0.75, loyalty: 0.7 },
  riskAversion: derived.stance.riskAversion,
  favorOwner: derived.stance.favorOwner,
};
const initialBaseline = structuredClone(scenarioBaseline);
const baseline = structuredClone(initialBaseline);
const baselineEvidence = {
  care: '性格：实际很照顾人；互动偏好：在你累的时候默默把你的外套披上',
  loyalty: '特别设定：会在你睡着后静静守着；没有人能动你',
  note: '手工设定的模拟假设，非自动解析器结论',
};
let state = createDynamicStanceState('simulation-character', Date.UTC(2026, 0, 1));
const DAY = 86400000;
const channels = ['qq-group', 'qq-private', 'pet', 'bili'];
const seenEvents = { global: 0, channelLocal: 0 };
const scenarioEvents = {
  qqGroupTeasing: 0, qqPrivateFatigue: 0, petCareAndCompany: 0,
  biliCreativeExploration: 0, unfinishedTask: 0, userRefusesAdvice: 0,
  unfairDistribution: 0, autonomyBoundary: 0, curiosityQuestion: 0, traditionRitual: 0, longTermTradeoff: 0,
};
const scenarioActivations = { ...scenarioEvents };
const stanceActivationCountsByChannel = Object.fromEntries(channels.map((channel) => [channel,
  { care: 0, loyalty: 0, responsibility: 0, fairness: 0, autonomy: 0, curiosity: 0, tradition: 0, longTermism: 0, creativity: 0 },
]));
const candidateCoexistenceDays = { careAndLoyalty: 0, careLoyaltyResponsibility: 0 };
const stanceStateSamples = { loyaltyMax: 0, loyaltyDaysAbovePoint1: 0 };
const monthly = [];
let careMax = 0;
let loyaltyMax = 0;
let leakCount = 0;

// Fixed scenario cadence. No model-generated interpretations or real user events.
for (let day = 0; day < 365; day += 1) {
  const now = Date.UTC(2026, 0, 1) + day * DAY;
  const today = [];
  const queueSignal = (payload) => today.push(payload);
  if (day % 9 === 0) {
    scenarioEvents.qqGroupTeasing += 1;
    queueSignal({ dimension: 'loyalty', value: 0.45, scope: 'qq-group', source: 'scenario-group-teasing', evidence: '群聊：熟人拿角色雷点开玩笑', confidence: 0.75, at: now, ttlMs: 4 * 3600000 });
  }
  if (day % 7 === 0) {
    scenarioEvents.qqPrivateFatigue += 1;
    queueSignal({ dimension: 'tired', value: 0.85, scope: 'qq-private', source: 'scenario-fatigue', evidence: '私聊：今天很累', confidence: 0.95, at: now, ttlMs: 12 * 3600000 });
  }
  if (day % 5 === 0) {
    scenarioEvents.petCareAndCompany += 1;
    queueSignal({ dimension: 'care', value: 0.65, scope: 'pet', source: 'scenario-care', evidence: '桌宠：主动询问是否休息', confidence: 0.9, at: now, ttlMs: DAY });
  }
  if (day % 11 === 0) {
    scenarioEvents.biliCreativeExploration += 1;
    queueSignal({ dimension: 'creative', value: 0.8, scope: 'bili', source: 'scenario-creative', evidence: 'B站：尝试新主题', confidence: 0.92, at: now, ttlMs: 2 * DAY });
  }
  if (day % 17 === 0) {
    scenarioEvents.unfinishedTask += 1;
    queueSignal({ dimension: 'unfinished', value: 1, scope: 'global', source: 'scenario-task', evidence: '模拟假设：事项尚未完成', confidence: 0.9, at: now, ttlMs: 8 * 3600000 });
  }
  if (day % 23 === 0) {
    scenarioEvents.userRefusesAdvice += 1;
    queueSignal({ dimension: 'care', value: 0.35, scope: 'qq-private', source: 'scenario-refusal', evidence: '模拟假设：用户明确表示暂时不需要建议', confidence: 0.95, at: now, ttlMs: 6 * 3600000 });
  }
  if (day % 13 === 0) {
    scenarioEvents.unfairDistribution += 1;
    queueSignal({ dimension: 'fairness', value: 0.8, scope: 'qq-group', source: 'scenario-unfair', evidence: '模拟假设：群内分配明显不均', confidence: 0.9, at: now, ttlMs: 5 * 3600000 });
  }
  if (day % 19 === 0) {
    scenarioEvents.autonomyBoundary += 1;
    queueSignal({ dimension: 'autonomy', value: 0.9, scope: 'qq-private', source: 'scenario-boundary', evidence: '模拟假设：对方明确拒绝继续讨论', confidence: 0.98, at: now, ttlMs: 4 * 3600000 });
  }
  if (day % 8 === 0) {
    scenarioEvents.curiosityQuestion += 1;
    queueSignal({ dimension: 'curiosity', value: 0.7, scope: 'bili', source: 'scenario-question', evidence: '模拟假设：遇到未知主题并主动提问', confidence: 0.85, at: now, ttlMs: 8 * 3600000 });
  }
  if (day % 31 === 0) {
    scenarioEvents.traditionRitual += 1;
    queueSignal({ dimension: 'tradition', value: 0.65, scope: 'global', source: 'scenario-ritual', evidence: '模拟假设：重复参加有意义的纪念活动', confidence: 0.9, at: now, ttlMs: 2 * DAY });
  }
  if (day % 27 === 0) {
    scenarioEvents.longTermTradeoff += 1;
    queueSignal({ dimension: 'longTermism', value: 0.85, scope: 'pet', source: 'scenario-longterm', evidence: '模拟假设：当前便利与长期目标冲突', confidence: 0.9, at: now, ttlMs: 8 * 3600000 });
  }
  if (day % 6 === 0) queueSignal({ dimension: 'care', value: 0.8, scope: 'pet', source: 'scenario-care-evidence', evidence: '模拟：对方疲惫，角色询问是否休息', confidence: 0.9, at: now, ttlMs: 12 * 3600000 });
  if (day % 10 === 0) queueSignal({ dimension: 'loyalty', value: 0.75, scope: 'qq-private', source: 'scenario-loyalty-evidence', evidence: '模拟：角色承诺陪对方完成约定', confidence: 0.9, at: now, ttlMs: 8 * 3600000 });
  if (day % 17 === 0) queueSignal({ dimension: 'responsibility', value: 0.7, scope: 'global', source: 'scenario-responsibility-evidence', evidence: '模拟：角色承担未完成事项', confidence: 0.9, at: now, ttlMs: 8 * 3600000 });
  for (const signal of today) {
    const applied = addStanceSignal(state, signal);
    state = applied.state;
    seenEvents[signal.scope === 'global' ? 'global' : 'channelLocal'] += Number(applied.accepted);
  }
  if (day % 30 === 0) {
    const r = addStanceSignal(state, { dimension: 'loyalty', value: 0.6, scope: 'global',
      source: 'scenario-explicit-reflection', evidence: '模拟假设：用户确认重视长期陪伴', confidence: 0.9, at: now, ttlMs: 3 * DAY });
    state = r.state; seenEvents.global += Number(r.accepted);
  }

  const frames = Object.fromEntries(channels.map((channel) => [channel,
    composeDynamicStance({ baseline, state, channel, context: { hour: 23 }, now })]));
  const activeByChannel = Object.fromEntries(channels.map((channel) => [channel,
    new Set(frames[channel].candidates.filter((x) => x.activation >= 0.5).map((x) => x.id))]));
  for (const channel of channels) {
    for (const dimension of Object.keys(stanceActivationCountsByChannel[channel])) {
      if (activeByChannel[channel].has(dimension)) stanceActivationCountsByChannel[channel][dimension] += 1;
    }
  }
  if (day % 9 === 0 && activeByChannel['qq-group'].has('loyalty')) scenarioActivations.qqGroupTeasing += 1;
  if (day % 7 === 0 && frames['qq-private'].candidates.some((x) => x.id === 'care' && x.activation >= 0.5)) scenarioActivations.qqPrivateFatigue += 1;
  if (day % 5 === 0 && activeByChannel.pet.has('care')) scenarioActivations.petCareAndCompany += 1;
  if (day % 11 === 0 && activeByChannel.bili.has('creativity')) scenarioActivations.biliCreativeExploration += 1;
  if (day % 17 === 0 && activeByChannel['qq-group'].has('responsibility')) scenarioActivations.unfinishedTask += 1;
  if (day % 23 === 0 && frames['qq-private'].candidates.some((x) => x.id === 'care' && x.uncertainty < 0.5)) scenarioActivations.userRefusesAdvice += 1;
  if (day % 13 === 0 && activeByChannel['qq-group'].has('fairness')) scenarioActivations.unfairDistribution += 1;
  if (day % 19 === 0 && activeByChannel['qq-private'].has('autonomy')) scenarioActivations.autonomyBoundary += 1;
  if (day % 8 === 0 && activeByChannel.bili.has('curiosity')) scenarioActivations.curiosityQuestion += 1;
  if (day % 31 === 0 && activeByChannel.pet.has('tradition')) scenarioActivations.traditionRitual += 1;
  if (day % 27 === 0 && activeByChannel.pet.has('longTermism')) scenarioActivations.longTermTradeoff += 1;
  const petSources = frames.pet.visibleEvidence.map((x) => x.source);
  if (petSources.includes('scenario-fatigue')) leakCount += 1;
  const petCandidates = frames.pet.candidates;
  careMax = Math.max(careMax, Number(petCandidates.find((x) => x.id === 'care')?.activation) || 0);
  loyaltyMax = Math.max(loyaltyMax, Number(petCandidates.find((x) => x.id === 'loyalty')?.activation) || 0);
  const activeIds = new Set(petCandidates.filter((x) => x.activation >= 0.5).map((x) => x.id));
  if (activeIds.has('care') && activeIds.has('loyalty')) candidateCoexistenceDays.careAndLoyalty += 1;
  if (activeIds.has('care') && activeIds.has('loyalty') && activeIds.has('responsibility')) candidateCoexistenceDays.careLoyaltyResponsibility += 1;
  stanceStateSamples.loyaltyMax = Math.max(stanceStateSamples.loyaltyMax, frames.pet.globalSignals.loyalty || 0);
  if ((frames.pet.globalSignals.loyalty || 0) > 0.1) stanceStateSamples.loyaltyDaysAbovePoint1 += 1;
  if ((day + 1) % 30 === 0 || day === 364) {
    monthly.push({ day: day + 1,
      globalSignals: Object.fromEntries(Object.entries(frames.pet.globalSignals).map(([k, v]) => [k, Number(v.toFixed(3))])),
      petVisibleEvents: frames.pet.visibleEvidence.length,
      qqPrivateVisibleEvents: frames['qq-private'].visibleEvidence.length });
  }
}

console.log(JSON.stringify({
  simulation: '365-day deterministic scenario; not a real-world or model-quality evaluation',
  personaBytes: Buffer.byteLength(personaText),
  baselineSource: derived.source,
  baselineEvidence,
  baselineUnchanged: JSON.stringify(baseline) === JSON.stringify(initialBaseline),
  acceptedSignals: seenEvents,
  generatedScenarioEvents: scenarioEvents,
  scenarioActivationCounts: scenarioActivations,
  stanceActivationDaysAtGte0_5ByChannel: stanceActivationCountsByChannel,
  simultaneousStanceDaysAtActivationGte0_5: candidateCoexistenceDays,
  peakActivation: { care: Number(careMax.toFixed(3)), loyalty: Number(loyaltyMax.toFixed(3)) },
  globalLoyaltyState: { max: Number(stanceStateSamples.loyaltyMax.toFixed(3)), daysAbove0_1: stanceStateSamples.loyaltyDaysAbovePoint1 },
  privateFatigueLeaksToPet: leakCount,
  monthly,
}, null, 2));
