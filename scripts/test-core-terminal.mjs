// [localpatch:core-terminal] 测试：CORE 终端（只读合成入口，纯函数零 IO）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CORE_TERMINAL_VERSION,
  composeInnerStance,
  corePromptBlock,
  normalizeCoreTerminalConfig,
  queryCore,
} from '../src/core-terminal.js';

test('版本号', () => {
  // v6：[core-evidence-gate] 只读结果多 evidenceCount / affectMass（决策的证据口径）。
  // 版本号是「结果形状」的版本，形状变了就要 +1，否则宿主的形状断言会悄悄失效。
  assert.equal(CORE_TERMINAL_VERSION, 6);
});

test('normalizeCoreTerminalConfig 默认关 + 子块默认', () => {
  const d = normalizeCoreTerminalConfig({});
  assert.equal(d.enabled, false);
  assert.equal(d.venueGate.enabled, false);
  assert.equal(d.affect, true);          // 语气判定纯规则零成本，默认带
  assert.equal(d.predict.enabled, false);
  assert.equal(d.schema.enabled, false);
  assert.equal(d.liking.enabled, false);
});

test('normalizeCoreTerminalConfig 非对象输入安全', () => {
  assert.equal(normalizeCoreTerminalConfig(null).enabled, false);
  assert.equal(normalizeCoreTerminalConfig('x').enabled, false);
  assert.equal(normalizeCoreTerminalConfig([]).enabled, false);
});

test('normalizeCoreTerminalConfig 子块透传', () => {
  const d = normalizeCoreTerminalConfig({
    enabled: true,
    venueGate: { enabled: true },
    affect: false,
    predict: { enabled: true, topK: 5 },
    schema: { enabled: true, schemaNMin: 4 },
  });
  assert.equal(d.enabled, true);
  assert.equal(d.venueGate.enabled, true);
  assert.equal(d.affect, false);
  assert.equal(d.predict.enabled, true);
  assert.equal(d.predict.topK, 5);
  assert.equal(d.schema.enabled, true);
  assert.equal(d.schema.schemaNMin, 4);
});

test('queryCore 默认关 = 空结果 + disabled 标记', () => {
  const out = queryCore({
    message: '想你了',
    card: { records: [{ id: '1', text: 'x', weight: 1 }] },
  });
  assert.equal(out.version, CORE_TERMINAL_VERSION);
  assert.equal(out.message, '想你了');
  assert.equal(out.meta.enabled, false);
  assert.equal(out.meta.disabled, true);
  assert.equal(out.affect, null);
  assert.deepEqual(out.memories, []);
  assert.deepEqual(out.schemas, []);
  assert.equal(out.prediction, null);
  assert.equal(out.decision, null);
});

test('queryCore 开启 = 语气判定跑', () => {
  const out = queryCore({ message: '我好难过', card: { records: [] }, config: { enabled: true } });
  assert.ok(out.affect);
  assert.equal(typeof out.affect.tone, 'string');
});

test('queryCore venueGate 场地过滤（public 只露公开）', () => {
  const records = [
    { id: 'a', platform: 'bili', text: '公开内容' },
    { id: 'b', conversationKey: 'private:1', text: '私密内容' },
  ];
  const out = queryCore({
    message: '随便',
    context: { venue: 'public' },
    card: { records },
    config: { enabled: true, venueGate: { enabled: true } },
  });
  assert.equal(out.meta.recordCount, 2);
  assert.equal(out.meta.visibleCount, 1);
});

test('queryCore venueGate 好感维度：私密记录按 relation 过滤', () => {
  const records = [
    { id: 'a', platform: 'bili', text: '公开' },
    { id: 'b', conversationKey: 'private:1', text: '普通私聊' },
    { id: 'c', conversationKey: 'private:2', private: true, text: '私密心事' },
  ];
  const cfg = { enabled: true, venueGate: { enabled: true, relation: { enabled: true, minTierForPrivate: 3 } } };
  // 熟人(2)：c 被好感门槛挡掉
  const out2 = queryCore({
    message: '随便', context: { venue: 'private', relation: 2 }, card: { records }, config: cfg,
  });
  assert.equal(out2.meta.visibleCount, 2);
  // 自己人(4)：全可见
  const out4 = queryCore({
    message: '随便', context: { venue: 'private', relation: 4 }, card: { records }, config: cfg,
  });
  assert.equal(out4.meta.visibleCount, 3);
  // 档位名也能传
  const outName = queryCore({
    message: '随便', context: { venue: 'private', relation: '自己人' }, card: { records }, config: cfg,
  });
  assert.equal(outName.meta.visibleCount, 3);
});

test('queryCore 无 venue 默认 private', () => {
  const records = [
    { id: 'a', platform: 'bili' },
    { id: 'b', conversationKey: 'private:1' },
  ];
  const out = queryCore({
    message: '随便',
    card: { records },
    config: { enabled: true, venueGate: { enabled: true } },
  });
  assert.equal(out.meta.venue, 'private');
  assert.equal(out.meta.visibleCount, 2);
});

test('queryCore predict = 决策 + 预测 + 证据', () => {
  const happy = {
    id: 'm1',
    text: '今天和土豆一起吃火锅，很开心',
    weight: 8,
    eValencePos: 0.8,
    eValenceNeg: 0.1,
    eIntensity: 0.6,
    eLabel: '正面',
    confidence: 0.95,
    knowledgeSource: 'owner',
    clarity: 'vivid',
  };
  const out = queryCore({
    message: '火锅',
    card: { records: [happy] },
    config: { enabled: true, predict: { enabled: true, topK: 3, minSimilarity: 0.15 } },
  });
  assert.equal(out.decision, '趋近'); // 正面亲历 → 趋近
  assert.ok(out.prediction);
  assert.equal(typeof out.prediction.Vp, 'number');
  assert.equal(typeof out.prediction.Vn, 'number');
  assert.equal(typeof out.prediction.I, 'number');
  assert.equal(typeof out.prediction.approach, 'number');
  assert.equal(out.memories.length, 1);
  assert.equal(out.memories[0].id, 'm1');
  assert.equal(out.memories[0].knowledgeSource, 'owner');
});

test('queryCore 只读：不修改输入的 card', () => {
  const records = [{
    id: '1', text: '火锅', weight: 5, eValencePos: 0.7, eValenceNeg: 0.2,
    eIntensity: 0.5, eLabel: '正面', confidence: 0.9, knowledgeSource: 'owner',
    conversationKey: 'private:1', clarity: 'vivid',
  }];
  const card = { records: records.slice(), schemas: [] };
  const before = JSON.stringify(card);
  queryCore({
    message: '火锅',
    card,
    config: { enabled: true, venueGate: { enabled: true }, predict: { enabled: true }, schema: { enabled: true } },
  });
  assert.equal(JSON.stringify(card), before);
});

test('queryCore schema 默认复用 card.schemas（不现场 buildSchemas）', () => {
  // [2026-12-11] 夹具文本改 8+ 字：buildSchemas 现在会拦低信息短句（isLowInfoRecord），
  //   「火锅」这类短文本在 live 分支会被全部过滤 → 0 图式，测试自己红。
  const records = [
    { id: '1', text: '土豆最喜欢吃的就是火锅', weight: 5, clarity: 'vivid' },
    { id: '2', text: '土豆说火锅是他最爱的', weight: 6, clarity: 'vivid' },
    { id: '3', text: '火锅是土豆最爱吃的东西', weight: 7, clarity: 'vivid' },
  ];
  const persisted = [{
    id: 'sch_1',
    centroid: '火锅',
    memberIds: ['1', '2', '3'],
    memberCount: 3,
    weight: 6.5,
    source: 'schema',
    confidence: 0.8,
  }];
  const cardInjected = { records: records.slice(), schemas: persisted };
  const out = queryCore({
    message: '火锅',
    card: cardInjected,
    config: { enabled: true, schema: { enabled: true } },
  });
  // 默认 source='card'：应原样复用持久化图式（filterSchemasByVisible 后仍是 1 条，成员全可见）
  assert.equal(out.schemas.length, 1);
  assert.equal(out.schemas[0].id, 'sch_1');
  assert.equal(out.schemas[0].centroid, '火锅');

  // source='live'：显式逃生口，现场 buildSchemas（哪怕 card.schemas 有值也忽略）。
  // 注意现场聚类的相似度口径：这三条文本的 bigram Dice 只有 ~0.5，0.8 聚不成簇，
  // 所以 live 分支显式给 schemaSim:0.2——这里验证的是「走了现场重聚类」这个行为本身。
  const outLive = queryCore({
    message: '火锅',
    card: cardInjected,
    config: { enabled: true, schema: { enabled: true, source: 'live', schemaNMin: 3, schemaSim: 0.2 } },
  });
  assert.equal(outLive.schemas.length, 1);
  assert.equal(outLive.schemas[0].id.startsWith('sch_'), true);
});

test('queryCore schema 复用图式时按当前场地过滤成员', () => {
  // 图式成员里有一条私密记录对 public 场地不可见 → 整簇丢弃（宁少不漏）
  const records = [
    { id: 'g1', platform: 'qq', text: '群里常聊', weight: 8, clarity: 'vivid' },
    { id: 'g2', platform: 'qq', text: '群聊', weight: 7, clarity: 'vivid' },
    { id: 'g3', conversationKey: 'private:1', private: true, text: '私聊', weight: 9, clarity: 'vivid' },
  ];
  const persisted = [{
    id: 'sch_x',
    centroid: '一个横跨群和私聊的图式',
    memberIds: ['g1', 'g3'], // 含一条私密
    memberCount: 2,
    weight: 8,
  }];
  const out = queryCore({
    message: '随便',
    context: { venue: 'public' },
    card: { records, schemas: persisted },
    config: { enabled: true, venueGate: { enabled: true }, schema: { enabled: true } },
  });
  // g3 对 public 不可见 → sch_x 整簇丢弃
  assert.equal(out.schemas.length, 0);
});

test('queryCore 卡为 null / 空记录不崩', () => {
  const out = queryCore({
    message: '随便',
    card: null,
    config: { enabled: true, predict: { enabled: true } },
  });
  assert.equal(out.meta.recordCount, 0);
  // [core-evidence-gate] 空证据 → 观望。v6 之前这里是「趋近」：decide 的 `Vp >= Vn` 对 0>=0 成立，
  //   于是「什么都没想起来」被写成了「想靠近这个人」（869 条影子里占 48.4%，见 case 2026-12-06）。
  assert.equal(out.decision, '观望');
  assert.equal(out.evidenceCount, 0);
  assert.equal(out.affectMass, 0);
  assert.equal(out.prediction.Vp, 0);
  assert.deepEqual(out.memories, []);
});

// ── [localpatch:core-evidence-gate] 零证据不许渲染成「趋近」（2026-12-06）────────
// 召回得到旧事 ≠ 那件事有情绪标注：没有 eValence*/eIntensity 的记录会给出 Vp=Vn=0，
// 旧逻辑据此判「趋近」并把「趋近度 0.5，情绪强度 0」写进提示词——那是拿浮点数给「我不知道」盖章。

test('[core-evidence-gate] 召回得到旧事但没情绪分量 → 观望 + 注入块不写趋近度', () => {
  const plain = { id: 'f1', text: '火锅店在街角', weight: 9, confidence: 0.9, clarity: 'vivid' };
  const out = queryCore({
    message: '火锅',
    card: { records: [plain] },
    config: { enabled: true, predict: { enabled: true } },
  });
  assert.equal(out.memories.length, 1);
  assert.equal(out.evidenceCount, 1);
  assert.equal(out.affectMass, 0);
  assert.equal(out.decision, '观望');
  const block = corePromptBlock(out);
  assert.ok(block.includes('没带上情绪分量'), block);
  assert.ok(!/想靠近|想退一步/.test(block), '无证据不得出现任何倾向语');
  assert.ok(!block.includes('趋近度'), '无证据不写趋近度数字');
});

test('[core-evidence-gate] 没召回 → 注入块说「没浮上来旧事」，同样不提趋近', () => {
  const out = queryCore({
    message: '今天天气不错',
    card: { records: [] },
    config: { enabled: true, predict: { enabled: true } },
  });
  const block = corePromptBlock(out);
  assert.ok(block.includes('没浮上来旧事'), block);
  assert.ok(!/想靠近|想退一步/.test(block), '无证据不得出现任何倾向语');
});

test('[core-evidence-gate] 有情绪证据时照旧写数字行（不误伤真倾向）', () => {
  const happy = {
    id: 'f2', text: '今天和土豆一起吃火锅，很开心', weight: 8, confidence: 0.95,
    eValencePos: 0.8, eValenceNeg: 0.1, eIntensity: 0.6, eLabel: '正面', clarity: 'vivid',
  };
  const out = queryCore({
    message: '火锅',
    card: { records: [happy] },
    config: { enabled: true, predict: { enabled: true } },
  });
  assert.ok(out.affectMass > 0.9, `affectMass=${out.affectMass}`);
  assert.equal(out.decision, '趋近');
  const block = corePromptBlock(out);
  // [localpatch:first-person-stance] 数字不再进句子（仪表归 trace），改钉第一人称 + 立场
  assert.ok(block.includes('我') && block.includes('靠近'), block);
  assert.equal(block.includes('趋近度'), false, '数字不再进提示词');
});

test('queryCore liking = 面向对象的效价聚合（owner/群友分开）', () => {
  const ownerPos = {
    id: 'o1', text: '和土豆吃火锅很开心', tags: ['owner'], weight: 8,
    confidence: 0.95, eValencePos: 0.8, eValenceNeg: 0.1,
  };
  const ownerNeg = {
    id: 'o2', text: '土豆凶我', tags: ['owner'], weight: 5,
    confidence: 0.95, eValencePos: 0.1, eValenceNeg: 0.8,
  };
  const friendPos = {
    id: 'f1', text: '小张请我喝奶茶', tags: [], senderId: '12345', weight: 6,
    confidence: 0.9, eValencePos: 0.7, eValenceNeg: 0.0,
  };
  const out = queryCore({
    message: '随便',
    card: { records: [ownerPos, ownerNeg, friendPos] },
    config: { enabled: true, liking: { enabled: true } },
  });
  assert.equal(Array.isArray(out.liking), true);
  assert.equal(out.liking.length, 2); // owner + qq:12345
  const targets = out.liking.map((r) => r.target);
  assert.ok(targets.includes('owner'));
  assert.ok(targets.includes('qq:12345'));
  // 群友全正面 → net>0 排最前
  assert.equal(out.liking[0].target, 'qq:12345');
  assert.ok(out.liking[0].net > 0);
  const ownerLike = out.liking.find((r) => r.target === 'owner');
  assert.equal(ownerLike.count, 2);
  assert.ok(ownerLike.Lp > 0 && ownerLike.Ln > 0); // 又爱又恨都保留
});

test('queryCore 好感反哺：liking 开 + predict 开 → 光环偏置 + likingNet 出现在预测里', () => {
  const likedPos = {
    id: 'p1', text: '和主人吃火锅很开心', tags: ['owner'], weight: 8,
    confidence: 0.95, eValencePos: 0.9, eValenceNeg: 0, eIntensity: 0.7,
    eLabel: '正面', clarity: 'vivid',
  };
  const likedNeg = {
    id: 'p2', text: '和主人在火锅店被烫到', tags: ['owner'], weight: 6,
    confidence: 0.9, eValencePos: 0, eValenceNeg: 0.8, eIntensity: 0.6,
    eLabel: '负面', clarity: 'clear',
  };
  const base = { enabled: true, predict: { enabled: true, topK: 3, minSimilarity: 0.15 } };
  const plain = queryCore({ message: '火锅', card: { records: [likedPos, likedNeg] }, config: base });
  assert.equal(plain.prediction.likingNet, 0); // 没开 liking → 不偏置
  const withLike = queryCore({
    message: '火锅',
    card: { records: [likedPos, likedNeg] },
    config: { ...base, liking: { enabled: true } },
  });
  assert.ok(withLike.prediction.likingNet > 0);
  assert.ok(withLike.prediction.Vn < plain.prediction.Vn); // 喜欢的人 → 坏事记轻
  // 只读：原始记录没被改写
  assert.equal(likedNeg.eValenceNeg, 0.8);
});

// ── [localpatch:core-schema-render / core-liking-who] 渲染块：图式 + 好感只讲眼前这个人 ──
// 背景（2026-11-23 影子实测 189 条）：①schemaCount 恒为 0 却没人发现，因为 corePromptBlock
//   根本没渲染图式；②「心里的账」按 |net| 取第一条，常常取到 target='self'（她自己的话，
//   实测 net=-0.855），等于把「对自己的负面账」当成对眼前这人的观感写进提示词。

test('corePromptBlock 关着时返回空字符串', () => {
  assert.equal(corePromptBlock({ meta: { enabled: false } }), '');
  assert.equal(corePromptBlock(null), '');
});

test('corePromptBlock 渲染图式：最多 2 条，各截 24 字', () => {
  const out = {
    meta: { enabled: true, who: 'owner' },
    decision: '', prediction: null, memories: [], liking: [],
    schemas: [
      { centroid: '和土豆：好' },
      { centroid: '桌宠 · 和土豆：嗯' },
      { centroid: '第五条不该出现' },
      { centroid: '   ' },
    ],
  };
  const block = corePromptBlock(out);
  // [localpatch:core-schema-voice] 质心是「代表成员原话截 60 字」，直接念像碎片（实测「和土豆：好」）；
  // 注入时包一层「你和她反复经历过的：」，读起来是印象底色而不是事实陈述。
  assert.match(block, /【一直以来的印象】你和她反复经历过的：和土豆：好、桌宠 · 和土豆：嗯。/);
  assert.equal(block.includes('第五条不该出现'), false);
  const long = corePromptBlock({ ...out, schemas: [{ centroid: '一'.repeat(40) }] });
  assert.ok(long.includes('一'.repeat(24)));
  assert.equal(long.includes('一'.repeat(25)), false);
});

test('corePromptBlock 好感只讲眼前这个人：self 不参与，who 不匹配宁可不写（融合行口径）', () => {
  const base = {
    meta: { enabled: true, who: 'owner' },
    decision: '', prediction: null, memories: [], schemas: [],
  };
  // [localpatch:stance-fusion] 【心里的账】独立行已退役（她反馈三行打脸）——
  //   好感底色进 composeInnerStance 的矛盾注解。独立行不再出现。
  //   有 decision 时：回避 + 心里亲近 → 融合行讲明矛盾；无 decision 时无行。
  // self 的账再浓也不顶替眼前这个人（composeInnerStance 同款取法）
  const ownerLine = corePromptBlock({ ...base, liking: [{ target: 'self', net: -0.855 }, { target: 'owner', net: 0.42 }] });
  assert.equal(ownerLine.includes('self'), false);
  assert.equal(ownerLine.includes('心里的账'), false, '独立账行退役');

  // 无决策 → 无倾向行，也不出独立账行
  const mismatch = corePromptBlock({ ...base, meta: { enabled: true, who: 'qq:999' }, liking: [{ target: 'self', net: -0.9 }, { target: 'owner', net: 0.5 }] });
  assert.equal(mismatch.includes('心里的账'), false);
  assert.equal(mismatch.includes('心里的倾向'), false);

  // 群友键不暴露 QQ 号
  const friend = corePromptBlock({ ...base, meta: { enabled: true, who: 'qq:12345' }, liking: [{ target: 'qq:12345', net: -0.5 }] });
  assert.equal(friend.includes('12345'), false);
  assert.equal(friend.includes('心里的账'), false);

  // 没给 who / 中性感：均无行（旧口径一致）
  const legacy = corePromptBlock({ ...base, meta: { enabled: true }, liking: [{ target: 'self', net: -0.9 }, { target: 'owner', net: -0.4 }] });
  assert.equal(legacy.includes('心里的账'), false);
  const neutral = corePromptBlock({ ...base, liking: [{ target: 'owner', net: 0.1 }] });
  assert.equal(neutral.includes('心里的账'), false);
});

// [localpatch:stance-fusion] 她报的三行打脸——融合仲裁单测（她念的原话就是用例）
test('composeInnerStance：三行打脸根除，矛盾讲明白不掩盖', () => {
  // 用例 1（她念的第一行）：偏回避 + 对你亲近 → 融合行讲清「心里亲近但想退一步」
  const f1 = composeInnerStance({ decision: '回避', prediction: { approach: 0.3, I: 0.4 }, liking: [{ target: 'owner', net: 0.6 }], meta: { who: 'owner' }, conclusion: { direction: '正面' } });
  assert.equal(f1.stance, '回避');
  assert.equal(f1.conflict, 'liking');
  assert.ok(f1.text.includes('心里其实是亲近的'), '矛盾注解讲明白（第一人称）');
  assert.ok(f1.text.includes('我想退一步'), '主语义是 decision（第一人称）');

  // 用例 2：偏趋近 + 心里别扭 → 「虽然有点别扭还是想靠近」
  const f2 = composeInnerStance({ decision: '趋近', prediction: { approach: 0.7, I: 0.3 }, liking: [{ target: 'owner', net: -0.5 }], meta: { who: 'owner' } });
  assert.equal(f2.stance, '趋近');
  assert.equal(f2.conflict, 'liking');
  assert.ok(f2.text.includes('这会儿还是想靠近'));

  // 用例 3（她说最离谱的）：认知结论与倾向矛盾 → conclusion 注解
  const f3 = composeInnerStance({ decision: '趋近', prediction: { approach: 0.6, I: 0.5 }, liking: [], meta: { who: 'owner' }, conclusion: { direction: '负面' } });
  assert.equal(f3.conflict, 'conclusion');
  assert.ok(f3.text.includes('想到的事不太舒服'));

  // 用例 4：全一致 → 一句话直说，无矛盾注解
  const f4 = composeInnerStance({ decision: '趋近', prediction: { approach: 0.8, I: 0.6 }, liking: [{ target: 'owner', net: 0.7 }], meta: { who: 'owner' }, conclusion: { direction: '正面' } });
  assert.equal(f4.conflict, '');
  assert.ok(!f4.text.includes('虽然'), '一致时无矛盾注解');

  // 观望：无立场不出行（evidence-gate 管措辞）
  const f5 = composeInnerStance({ decision: '观望', prediction: { approach: 0.5, I: 0 } });
  assert.equal(f5.text, '');

  // 端到端：corePromptBlock 只出一行融合行，不再两行打架
  const block = corePromptBlock({
    meta: { enabled: true, who: 'owner' },
    decision: '回避', prediction: { approach: 0.3, I: 0.4 },
    evidenceCount: 5, affectMass: 0.8,
    liking: [{ target: 'owner', net: 0.6 }],
    conclusion: { direction: '正面' },
    memories: [], schemas: [],
  });
  assert.equal(block.includes('心里的账'), false, '独立账行没了');
  assert.match(block, /【心里的倾向】对着眼前这个人，我想退一步/);
  assert.match(block, /心里其实是亲近的/);
});

test('queryCore 透传 meta.who（好感绑定用的对象键）', () => {
  const off = queryCore({ message: '在吗', card: { records: [] }, config: { enabled: true } });
  assert.equal(off.meta.who, '');
  const on = queryCore({
    message: '在吗',
    context: { venue: 'private', relation: 4, who: 'owner' },
    card: { records: [] },
    config: { enabled: true },
  });
  assert.equal(on.meta.who, 'owner');
});

// ── [localpatch:core-semantic-recall] 终端透传语义相关度表 ─────────────────────
test('queryCore：context.semanticScores 透传到 predict 层（召回为空时靠语义捞回）', () => {
  const rec = {
    id: 'm-sem-1', text: '楼下的火锅店倒闭了，好可惜', weight: 2, confidence: 1,
    eValencePos: 0.1, eValenceNeg: 0.8, eIntensity: 0.7, eLabel: '难过', clarity: 'active',
  };
  const card = { records: [rec], schemas: [] };
  const cfg = { enabled: true, predict: { enabled: true } };
  const cue = '那家店关门了';
  const off = queryCore({ message: cue, context: { venue: 'private' }, card, config: cfg });
  assert.equal(off.memories.length, 0, '前提：无语义表时字面召回为空');
  assert.equal(off.prediction.Vp, 0);
  assert.equal(off.prediction.Vn, 0);

  const semanticScores = new Map([[String(rec.text).replace(/\s+/g, '').slice(0, 60), 0.8]]);
  const on = queryCore({ message: cue, context: { venue: 'private', semanticScores }, card, config: cfg });
  assert.equal(on.memories.length, 1, '语义表应把这条记忆捞进证据');
  assert.ok(on.prediction && on.prediction.Vn > on.prediction.Vp);
});

test('queryCore：semanticScores 非 Map（如普通对象）安全忽略', () => {
  const rec = {
    id: 'm-sem-2', text: '楼下火锅店倒闭了', weight: 2, confidence: 1,
    eValencePos: 0.1, eValenceNeg: 0.8, eIntensity: 0.7, eLabel: '难过', clarity: 'active',
  };
  const cfg = { enabled: true, predict: { enabled: true } };
  const out = queryCore({
    message: '火锅店',
    context: { venue: 'private', semanticScores: { 'x': 0.9 } },
    card: { records: [rec], schemas: [] },
    config: cfg,
  });
  assert.equal(out.memories.length, 1); // 字面命中，正常返回
});
