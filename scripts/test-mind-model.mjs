/**
 * test-mind-model.mjs —— src/mind-model.js 的单测
 * 覆盖：知识图传递推理 / 认知闭环三支柱咬合；情感对象化（likingByLabel）在 liking 侧测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KnowledgeGraph, cognize, templateExtract, llmExtract, DEFAULT_RELATIONS } from '../src/mind-model.js';
import { liking, likingByLabel } from '../src/liking.js';
import { leanWithStance, deriveStanceFromPersona, situationalStances, updateStanceBaseline, createDynamicStanceState, addStanceSignal, decayDynamicStance, composeDynamicStance } from '../src/stance.js';

test('知识图：三元组 + 传递推理（烧鸡能吃 / 老王能说话 / 烧鸡不能飞）', () => {
  const kg = new KnowledgeGraph();
  kg.add('食物', '可以', '吃').add('水', '可以', '喝');
  kg.add('老王', '是一种', '人').add('人', '可以', '说话');
  kg.add('烧鸡', '是一种', '食物');
  assert.ok(kg.can('烧鸡', '吃'), '烧鸡→食物→吃');
  assert.ok(kg.can('老王', '说话'), '老王→人→说话');
  assert.ok(!kg.can('烧鸡', '飞'), '图里没有就不瞎猜');
  assert.deepEqual(kg.infer('烧鸡', '是一种'), ['食物'], '传递闭包');
});

test('填图：模板兜底 + learn + LLM 抽取', () => {
  // 模板抽取
  assert.deepEqual(templateExtract('烧鸡是一种食物'), { subj: '烧鸡', rel: '是一种', obj: '食物' });
  assert.deepEqual(templateExtract('老王是人'), { subj: '老王', rel: '是一种', obj: '人' });
  assert.equal(templateExtract('没头没尾的一句话'), null, '认不出就不瞎填');
  // learn 走模板兜底填图
  const kg = new KnowledgeGraph();
  kg.add('食物', '可以', '吃');
  const t = kg.learn('烧鸡是一种食物');
  assert.deepEqual(t, { subj: '烧鸡', rel: '是一种', obj: '食物' });
  assert.ok(kg.can('烧鸡', '吃'), '学进去后本地可推理');
  // LLM 抽取（注入 complete，不真联网）
  const complete = () => '{"subj":"工作","rel":"是一种","obj":"谋生"}';
  assert.deepEqual(llmExtract('工作是一种谋生', { complete }), { subj: '工作', rel: '是一种', obj: '谋生' });
  const t2 = kg.learn('工作是一种谋生', { extractFn: (x) => llmExtract(x, { complete }) });
  assert.deepEqual(t2, { subj: '工作', rel: '是一种', obj: '谋生' });
  assert.ok(kg.get('工作', '是一种').includes('谋生'));
  // 未配置 LLM 时 llmExtract 返回 null
  assert.equal(llmExtract('x'), null);
});

test('关系词可配置（英文关系）', () => {
  const kg = new KnowledgeGraph({ isA: 'is-a', can: 'can' });
  kg.add('food', 'can', 'eat').add('chicken', 'is-a', 'food');
  assert.ok(kg.can('chicken', 'eat'), '英文关系下传递推理');
  assert.equal(DEFAULT_RELATIONS.isA, '是一种', '默认仍是中文关系');
});

test('情感对象化（likingByLabel）：per-label 多情绪并存 + 主导', () => {
  const mems = [
    { id: 'a', tags: ['owner'], weight: 5, confidence: 0.8, eLabel: 'fear', eIntensity: 0.8, eValencePos: 0, eValenceNeg: 0.8 },
    { id: 'b', tags: ['owner'], weight: 5, confidence: 0.8, eLabel: 'joy', eIntensity: 0.7, eValencePos: 0.7, eValenceNeg: 0 },
  ];
  const byLabel = likingByLabel('owner', mems);
  assert.ok(byLabel.dims.fear > 0 && byLabel.dims.joy > 0, 'fear 与 joy 并存');
  assert.equal(byLabel.dominant, 'fear', '强度最大的主导');
  // 双效价网：负面略压过正面 → net < 0
  const lk = liking('owner', mems);
  assert.ok(lk.Lp > 0 && lk.Ln > 0, 'L⁺/L⁻ 双效价都非零');
  assert.ok(lk.net < 0, '负面略压过正面，net 为负');
});

test('人格卡自动推导：显式数值优先，关键词有证据，无命中回到中立', () => {
  const explicit = deriveStanceFromPersona('# 示例\n\n## 价值立场\n- 忠诚：0.9\n- 关怀：0.8\n- 创造：0.7\n- 风险厌恶：0.6');
  assert.equal(explicit.source, 'explicit');
  assert.equal(explicit.stance.values.loyalty, 0.9);
  assert.equal(explicit.stance.values.care, 0.8);
  assert.equal(explicit.stance.values.creativity, 0.7);
  assert.equal(explicit.stance.riskAversion, 0.6);

  const inferred = deriveStanceFromPersona('# 小咪\n\n她很体贴、善解人意，也喜欢探索和创新。');
  assert.equal(inferred.source, 'keyword');
  assert.ok(inferred.stance.values.care > 0.5);
  assert.ok(inferred.stance.values.creativity > 0.5);
  assert.ok(inferred.evidence.care.includes('体贴'));

  const neutral = deriveStanceFromPersona('# 角色\n\n她喜欢喝茶。');
  assert.equal(neutral.source, 'neutral');
  assert.equal(neutral.stance.values.care, 0.5);
});

test('人格立场支持可选标题、拒绝否定线索', () => {
  const parsed = deriveStanceFromPersona('## 价值立场（可选）\n- care: 0.8\n- creativity: 0.7');
  assert.equal(parsed.source, 'explicit');
  assert.equal(parsed.stance.values.care, 0.8);
  assert.equal(parsed.stance.values.creativity, 0.7);
  const negative = deriveStanceFromPersona('她并不体贴，也不喜欢探索');
  assert.equal(negative.stance.values.care, 0.5);
  assert.equal(negative.stance.values.creativity, 0.5);
});

test('cognize 默认从人格卡推导立场，显式 stance 可覆盖', () => {
  const kg = new KnowledgeGraph();
  const memories = [{ id: 'm', gist: '失约', weight: 1, confidence: 1, eValencePos: 0.4, eValenceNeg: 0.6 }];
  const personaText = '# 角色\n\n## 价值立场\n- safety: 1';
  const automatic = cognize('继续吗', 'decide', memories, null, null, { kg, personaText });
  const forced = cognize('继续吗', 'decide', memories, null, null, { kg, personaText, stance: { riskAversion: 0 } });
  assert.equal(automatic.stanceSource, 'explicit');
  assert.equal(automatic.stance.values.safety, 1);
  assert.equal(forced.stanceSource, 'explicit-override');
  assert.equal(forced.stance.riskAversion, 0);
});

test('认知闭环：知识+意志+情感 咬合，决策倾向回避', () => {
  const kg = new KnowledgeGraph();
  kg.add('owner', '是一种', '人').add('人', '可以', '借钱');
  const memories = [
    { id: 'm1', gist: '主人借钱不还', tags: ['owner'], weight: 5, confidence: 0.8, eValencePos: 0, eValenceNeg: 0.8, eLabel: 'fear', eIntensity: 0.8 },
    { id: 'm2', gist: '主人请吃饭', tags: ['owner'], weight: 5, confidence: 0.8, eValencePos: 0.7, eValenceNeg: 0, eLabel: 'joy', eIntensity: 0.7 },
  ];
  const out = cognize('该不该借主人钱', 'decide', memories, null, 'owner', { kg });
  assert.ok(out.knowledge && out.knowledge['是一种'].includes('人'), '知识给上下文');
  assert.equal(out.recalled[0], '主人借钱不还', '意志按决策目的回想风险');
  assert.ok(out.mood.net < 0, '情感反哺成负面好感');
  assert.equal(out.mood.dominant, 'fear', '多情绪并存主导是恐惧');
  assert.equal(out.lean, '回避', '综合倾向回避');
});

test('目标记忆隔离，缺失证据不作判断', () => {
  const memories = [
    { id: 'other', senderId: '456', weight: 2, eValenceNeg: 1 },
    { id: 'mine', senderId: '123', weight: 2, eValencePos: 0.8 },
  ];
  const result = cognize('合作', 'decide', memories, null, 'qq:123');
  assert.deepEqual(result.recalled, ['mine']);
  assert.deepEqual(result.impression.evidenceIds, ['mine']);
  const empty = cognize('合作', 'decide', memories, null, 'qq:789');
  assert.equal(empty.lean, '证据不足');
  assert.deepEqual(empty.recalled, []);
});

test('角色立场不同：同一证据可以得出不同倾向', () => {
  const kg = new KnowledgeGraph();
  const memories = [
    { id: 'risk', gist: '对方失约', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0.4, eValenceNeg: 0.6, eLabel: '混合', eIntensity: 0.7 },
  ];
  const cautious = cognize('要不要继续合作', 'decide', memories, null, 'owner', {
    kg, stance: { riskAversion: 1, values: { safety: 1, loyalty: 0 } },
  });
  const loyal = cognize('要不要继续合作', 'decide', memories, null, 'owner', {
    kg, stance: { riskAversion: 0.1, values: { safety: 0, loyalty: 1 } },
  });
  assert.equal(cautious.lean, '回避', '重安全的角色倾向回避');
  assert.equal(loyal.lean, '趋近', '重关系的角色倾向继续');
  assert.notEqual(cautious.decision.score, loyal.decision.score, '分数反映立场差异');
});

test('关怀与创造价值会改变决策分数', () => {
  const careFirst = leanWithStance({ positive: 0.2, negative: 0.2, care: 1 }, { values: { care: 1 } });
  const cold = leanWithStance({ positive: 0.2, negative: 0.2, care: 1 }, { values: { care: 0 } });
  const creative = leanWithStance({ positive: 0.2, negative: 0.2, creative: 1 }, { values: { creativity: 1 } });
  const conventional = leanWithStance({ positive: 0.2, negative: 0.2, creative: 1 }, { values: { creativity: 0 } });
  assert.ok(careFirst.score > cold.score, '高关怀会提高关怀证据的权重');
  assert.ok(creative.score > conventional.score, '高创造会提高探索证据的权重');
});

test('情境允许复数立场并存，冲突不被压成单一答案', () => {
  const frame = situationalStances({
    baseline: { values: { care: 0.8, loyalty: 0.8 } },
    context: { hour: 23 },
    signals: { tired: true, loyalty: 0.75, unfinished: true },
  });
  const ids = frame.candidates.map((x) => x.id);
  assert.ok(ids.includes('care') && ids.includes('loyalty'), '关怀和忠诚同时存在');
  assert.ok(ids.includes('responsibility'), '未完成事项产生责任候选');
  assert.ok(frame.candidates.every((x) => Array.isArray(x.support) && 'uncertainty' in x));
});

test('动态立场全局情绪随时间衰减，渠道私有信号不泄漏', () => {
  let state = createDynamicStanceState('whale', 0);
  let added = addStanceSignal(state, { dimension: 'tired', value: 1, scope: 'global', source: 'mood', evidence: '疲惫', confidence: 0.95, at: 0, ttlMs: 100000 });
  state = added.state;
  added = addStanceSignal(state, { dimension: 'care', value: 1, scope: 'qq-private', source: 'private-chat', evidence: '私聊内容', confidence: 1, at: 0, ttlMs: 100000 });
  state = added.state;
  const pet = composeDynamicStance({ baseline: { values: { care: 0.6, loyalty: 0.7 } }, state, channel: 'pet', context: { hour: 23, signals: { loyalty: 0.75 } }, now: 0 });
  const qq = composeDynamicStance({ baseline: { values: { care: 0.6, loyalty: 0.7 } }, state, channel: 'qq-private', context: { hour: 23, signals: { loyalty: 0.75 } }, now: 0 });
  assert.equal(pet.globalSignals.tired, 1);
  assert.equal(pet.visibleEvidence.some((x) => x.source === 'private-chat'), false, '桌宠看不到 QQ 私聊事件');
  assert.equal(qq.visibleEvidence.some((x) => x.source === 'private-chat'), true, 'QQ 私聊本渠道可见');
  assert.ok(pet.candidates.some((x) => x.id === 'care'), '全局疲惫状态允许激活关怀候选');
  assert.ok(pet.candidates.some((x) => x.id === 'loyalty'), '人格基线允许忠诚候选并存');
  const later = decayDynamicStance(state, 6 * 60 * 60 * 1000);
  assert.ok(later.signals.tired < 1, '全局暂态按半衰期衰减');
  assert.equal(state.signals.tired, 1, '纯函数不修改原状态');
});

test('创造性动态信号可在 B站本渠道激活候选', () => {
  const result = addStanceSignal(createDynamicStanceState('x', 0), {
    dimension: 'creative', value: 0.8, scope: 'bili', source: 'scenario', confidence: 0.9, at: 0, ttlMs: 86400000,
  });
  assert.equal(result.accepted, true);
  const frame = composeDynamicStance({ state: result.state, channel: 'bili', context: { hour: 12 }, now: 0 });
  assert.ok(frame.candidates.some((x) => x.id === 'creativity' && x.activation >= 0.5));
});

test('公平、自主、好奇、传统、长期主义由各自情境信号触发', () => {
  const frame = situationalStances({ baseline: { values: { fairness: 0.9, autonomy: 0.8, curiosity: 0.7, tradition: 0.6, longTermism: 0.9 } }, context: {}, signals: {
    fairness: 0.8, autonomy: 0.9, curiosity: 0.7, tradition: 0.6, longTermism: 0.85,
  } });
  const ids = new Set(frame.candidates.map((x) => x.id));
  for (const id of ['fairness', 'autonomy', 'curiosity', 'tradition', 'longTermism']) assert.ok(ids.has(id), `${id} 候选应激活`);
  const empty = situationalStances({ baseline: { values: { fairness: 1, autonomy: 1, curiosity: 1, tradition: 1, longTermism: 1 } }, context: {}, signals: {} });
  assert.ok(!empty.candidates.some((x) => ['fairness', 'autonomy', 'curiosity', 'tradition', 'longTermism'].includes(x.id)), '只有人格高基线而无情境证据时不生成这些候选');
  const conflict = situationalStances({ context: { evidence: { fairness: ['两人分配明显不同'] } }, signals: { fairness: 0.8, fairnessConflict: 0.6, fairnessUncertainty: 0.3 } }).candidates.find((x) => x.id === 'fairness');
  assert.deepEqual(conflict.support, ['两人分配明显不同']);
  assert.equal(conflict.conflictStrength, 0.6);
  assert.equal(conflict.uncertainty, 0.3);
});

test('公平、自主、好奇、传统、长期主义由情境证据激活', () => {
  const dimensions = ['fairness', 'autonomy', 'curiosity', 'tradition', 'longTermism'];
  const signals = Object.fromEntries(dimensions.map((key) => [key, 0.8]));
  const frame = situationalStances({ baseline: { values: Object.fromEntries(dimensions.map((key) => [key, 0.9])) }, context: {}, signals });
  const ids = new Set(frame.candidates.map((x) => x.id));
  for (const key of dimensions) assert.ok(ids.has(key), `${key} 有情境证据时应生成候选`);
  const noEvidence = situationalStances({ baseline: { values: Object.fromEntries(dimensions.map((key) => [key, 1])) }, context: {}, signals: {} });
  for (const key of dimensions) assert.ok(!noEvidence.candidates.some((x) => x.id === key), `${key} 不能只靠基线自动触发`);
});

test('明确拒绝触发自主立场候选，不自动压成服从或控制', () => {
  const frame = situationalStances({ baseline: { values: { autonomy: 0.9, care: 0.8 } }, context: {}, signals: { autonomy: 0.95 } });
  const autonomy = frame.candidates.find((x) => x.id === 'autonomy');
  assert.ok(autonomy && autonomy.activation > 0.5);
  assert.equal(autonomy.status, 'candidate');
});

test('普通渠道私有信号不能提升为全局状态', () => {
  const state = createDynamicStanceState('whale', 10);
  const result = addStanceSignal(state, { dimension: 'care', value: 1, scope: 'bili', source: 'bili-event', confidence: 1, at: 10 });
  assert.equal(result.accepted, true);
  assert.equal(result.state.signals.care, undefined);
  assert.equal(result.reason, 'channel-local-signal');
});

test('长期立场只有显式高置信证据才能更新', () => {
  const base = { values: { care: 0.5 } };
  const rejected = updateStanceBaseline(base, { dimension: 'care', value: 1, confidence: 0.8, explicit: true });
  assert.equal(rejected.applied, false);
  const applied = updateStanceBaseline(base, { dimension: 'care', value: 0.9, confidence: 0.95, explicit: true });
  assert.equal(applied.applied, true);
  assert.equal(applied.stance.values.care, 0.9);
});

test('负面回想只产生主观印象，不改写知识图', () => {
  const kg = new KnowledgeGraph();
  const memories = [
    { id: 'm1', gist: '主人借钱不还', tags: ['owner'], weight: 5, confidence: 0.8, eValencePos: 0, eValenceNeg: 0.9, eLabel: 'fear', eIntensity: 0.9 },
    { id: 'm2', gist: '主人背后说我坏话', tags: ['owner'], weight: 5, confidence: 0.8, eValencePos: 0, eValenceNeg: 0.8, eLabel: 'anger', eIntensity: 0.8 },
  ];
  const out = cognize('该不该信主人', 'decide', memories, null, 'owner', { kg });
  assert.equal(out.lean, '回避');
  assert.equal(out.impression.kind, 'subjective-affect');
  assert.deepEqual(out.impression.evidenceIds, ['m1', 'm2']);
  assert.equal(out.learned, undefined);
  assert.deepEqual(kg.triples, [], '情绪不应被写成客观知识');
});

test('relationship 用净好感：又爱又恨 ≠ 纯喜欢，好感还能反哺回想', () => {
  // 又爱又恨：vp=0.8 vn=0.7 → net 接近 0，不该被 loyalty 当成「亲近」
  const mixed = [
    { id: 'm1', gist: '他帮过我', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0.8, eValenceNeg: 0.7, eLabel: 'mixed', eIntensity: 0.8 },
  ];
  const pure = [
    { id: 'm2', gist: '他对我很好', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0.8, eValenceNeg: 0.0, eLabel: 'joy', eIntensity: 0.8 },
  ];
  const loyal = { values: { loyalty: 1 } };
  const mixedOut = cognize('要不要继续来往', 'decide', mixed, null, 'owner', { stance: loyal });
  const pureOut = cognize('要不要继续来往', 'decide', pure, null, 'owner', { stance: loyal });
  // 又爱又恨的 relationship（净好感）应显著小于纯喜欢的
  const mixedRel = mixedOut.decision?.signals?.relationship ?? 0;
  const pureRel = pureOut.decision?.signals?.relationship ?? 0;
  assert.ok(pureRel > mixedRel, `纯喜欢 relationship(${pureRel}) 应大于又爱又恨(${mixedRel})`);

  // 好感反哺回想：喜欢时正面记忆排前（κ>0 开启）
  const cands = [
    { id: 'good', gist: '他请我吃饭', tags: ['owner'], weight: 5, confidence: 0.8, eValencePos: 0.9, eValenceNeg: 0 },
    { id: 'bad', gist: '他失约过', tags: ['owner'], weight: 5, confidence: 0.8, eValencePos: 0, eValenceNeg: 0.9 },
  ];
  const liked = cognize('想他', 'answer', cands, null, 'owner', { kappaLike: 0.5, likingCfg: { minStrength: 0 } });
  assert.equal(liked.recalled[0], '他请我吃饭', '好感反哺后，喜欢的人正面记忆排前');
});

test('决策覆盖全目的：answer/regulate/predict 也输出 lean + conclusion', () => {
  const good = [
    { id: 'g', gist: '他请我吃饭', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0.8, eValenceNeg: 0 },
  ];
  const bad = [
    { id: 'b', gist: '他失约过', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0, eValenceNeg: 0.8 },
  ];
  // answer：正面记忆 → conclusion.direction 正面 + lean 有值
  const ans = cognize('他怎么样', 'answer', good, null, 'owner');
  assert.ok(['趋近', '回避'].includes(ans.lean), 'answer 也应输出 lean');
  assert.equal(ans.conclusion.direction, '正面', 'answer 正面记忆 → 正面');
  // regulate：负面记忆（共情）→ conclusion.direction 共情
  const reg = cognize('我很难受', 'regulate', bad, null, 'owner');
  assert.equal(reg.conclusion.direction, '共情', 'regulate 负面回想 → 共情');
  // predict：正面 → 乐观
  const pre = cognize('以后会怎样', 'predict', good, null, 'owner');
  assert.equal(pre.conclusion.direction, '乐观', 'predict 正面回想 → 乐观');
  // 无证据：所有目的都「证据不足」
  const empty = cognize('在吗', 'answer', [], null, 'owner');
  assert.equal(empty.lean, '证据不足');
  assert.equal(empty.conclusion.direction, '证据不足');
});

test('立场 12 维 + 心境进决策：fairness 高 → 偏公正，V_cur 正 → 更趋近', () => {
  const mem = [
    { id: 'm', gist: '他借东西总不还', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0.3, eValenceNeg: 0.3, eLabel: 'mixed', eIntensity: 0.5 },
  ];
  // 心境好（V_cur=+0.8）比心境差（V_cur=-0.8）更趋近
  const good = cognize('怎么样', 'decide', mem, 0.8, 'owner', { stance: { values: { fairness: 1 } } });
  const bad = cognize('怎么样', 'decide', mem, -0.8, 'owner', { stance: { values: { fairness: 1 } } });
  assert.ok(good.decision.score > bad.decision.score, '心境好应比心境差分高');
  // fairness 信号进了 signals
  assert.ok('fairness' in good.decision.signals, 'signals 应含 fairness');
  assert.ok('mood' in good.decision.signals, 'signals 应含 mood');
  // 心境能把倾向翻过来：相同证据，心情好趋近、心情差回避
  assert.equal(good.lean, '趋近', '心情好趋近');
  assert.equal(bad.lean, '回避', '心情差回避');
});

test('[归属] recalledRefs 与 recalled 等长，且每条都标出「谁说的 / 我自己」', () => {
  const mem = [
    { id: 'q1', gist: '先把钱还了', speaker: '土豆', weight: 5, confidence: 0.9, tags: [] },
    { id: 'q2', gist: '算了别催他', isSelf: true, weight: 5, confidence: 0.9, tags: [] },
  ];
  // target 传空：这一条只测「归属字段」，不测按对象过滤（过滤会让两条都落空，长度 0=0 也算过）
  const out = cognize('要不要提', 'answer', mem, 0, null, {});
  assert.ok(Array.isArray(out.recalledRefs), 'recalledRefs 必须是数组（渲染侧靠它带名字）');
  assert.equal(out.recalledRefs.length, out.recalled.length, '两句一组，长度必须一致');
  const byText = new Map(out.recalledRefs.map((r) => [r.text, r.who]));
  for (const t of out.recalled) assert.ok(byText.has(t), `recalled 里的「${t}」在 refs 里要有对应`);
  assert.ok([...byText.values()].includes('土豆'), '别人说的要带名字');
  assert.ok([...byText.values()].every((w) => w !== ''), '自己/对方的话都要有归属，不许留空');
});
