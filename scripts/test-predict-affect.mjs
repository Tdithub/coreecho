import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PREDICT_AFFECT_VERSION,
  AVOIDANCE, EMO_DECAY, DEFAULT_AROUSAL, arousalOf,
  SURF_AVOIDANCE,
  DEFAULT_PREDICT_CONFIG,
  normalizePredictConfig,
  avoidanceOf,
  cueRelevance,
  livedWeight,
  predictAffect,
  decide,
  predictAndDecide,
  semanticKeyOf,
} from '../src/predict-affect.js';
import { likingIndex } from '../src/liking.js';

const close = (a, b, eps = 1e-3) => Math.abs(a - b) < eps;

// 样例记忆（对齐 CoreEcho record 字段）
const ownerPos = {
  id: 'r1', text: '他带我去吃了很好吃的火锅，那天特别开心', title: '吃火锅',
  eValencePos: 0.8, eValenceNeg: 0, eIntensity: 0.7, eLabel: '正面',
  weight: 8, confidence: 0.95, knowledgeSource: 'owner', clarity: 'vivid',
};
const expNeg = {
  id: 'r2', text: '火锅店里被烫到了，很疼，害怕再吃', title: '被烫',
  eValencePos: 0, eValenceNeg: 0.7, eIntensity: 0.6, eLabel: '负面',
  weight: 6, confidence: 0.9, knowledgeSource: 'experience', clarity: 'clear',
};
const socialNeg = {
  id: 'r3', text: '听说火锅店换老板了，味道变差了', title: '换老板',
  eValencePos: 0, eValenceNeg: 0.4, eIntensity: 0.3, eLabel: '负面',
  weight: 6, confidence: 0.8, knowledgeSource: 'social', clarity: 'clear',
};

test('版本号与回避表常量', () => {
  // v3：[core-evidence-gate] 多 affectMass + decide 不再把零证据判趋近
  assert.equal(PREDICT_AFFECT_VERSION, 3);
  assert.equal(SURF_AVOIDANCE['正面'], 0.0);
  assert.equal(SURF_AVOIDANCE['冲突'], 0.9);
});

test('normalizePredictConfig 默认关 + 非对象输入', () => {
  const d = normalizePredictConfig({});
  assert.equal(d.enabled, false);
  assert.equal(d.topK, DEFAULT_PREDICT_CONFIG.topK);
  assert.equal(d.minSimilarity, DEFAULT_PREDICT_CONFIG.minSimilarity);
  const n = normalizePredictConfig(null);
  assert.equal(n.enabled, false);
});

test('normalizePredictConfig 单键覆盖 + 越界钳制', () => {
  const c = normalizePredictConfig({ enabled: true, topK: 99, minSimilarity: 2 });
  assert.equal(c.enabled, true);
  assert.equal(c.topK, 10); // 封顶 10
  assert.equal(c.minSimilarity, 1); // 封顶 1
});

test('avoidanceOf：已知 label 映射 + 未知回落 0.3', () => {
  assert.equal(avoidanceOf('正面'), 0);
  assert.equal(avoidanceOf('负面'), 0.7);
  assert.equal(avoidanceOf('未知标签'), 0.3);
});

test('cueRelevance：空 cue 自由回忆=1，命中>门槛，不相关=0', () => {
  assert.equal(cueRelevance('', ownerPos), 1);
  assert.equal(cueRelevance('   ', ownerPos), 1);
  assert.ok(cueRelevance('火锅', ownerPos) > 0.15);
  assert.equal(cueRelevance('完全不相关的词条', ownerPos, { minSimilarity: 0.15 }), 0);
});

test('livedWeight = W×confidence，confidence 缺失按 1', () => {
  assert.ok(close(livedWeight(ownerPos), 8 * 0.95));
  assert.ok(close(livedWeight({ weight: 5 }), 5));
  assert.ok(close(livedWeight({ weight: 0, confidence: 0.9 }), 1e-6)); // 下限保护
});

test('predictAffect：空记录返回中性', () => {
  const p = predictAffect('火锅', [], {});
  assert.equal(p.count, 0);
  assert.equal(p.Vp, 0);
  assert.equal(p.Vn, 0);
  assert.equal(p.approach, 0.5);
});

test('predictAffect：cue 不相关返回中性', () => {
  const p = predictAffect('天文望远镜', [ownerPos, expNeg], {});
  assert.equal(p.count, 0);
  assert.equal(p.approach, 0.5);
});

test('predictAffect：亲历(owner)正面 + 负面按 W×confidence 加权', () => {
  const p = predictAffect('火锅', [ownerPos, expNeg, socialNeg], {});
  assert.equal(p.count, 3);
  // total = 8*.95 + 6*.9 + 6*.8 = 7.6 + 5.4 + 4.8 = 17.8
  assert.ok(close(p.Vp, (7.6 * 0.8) / 17.8));
  assert.ok(close(p.Vn, (5.4 * 0.7 + 4.8 * 0.4) / 17.8));
  assert.ok(close(p.I, (7.6 * 0.7 + 5.4 * 0.6 + 4.8 * 0.3) / 17.8));
  assert.ok(close(p.approach, 1 - (5.4 * 0.7 + 4.8 * 0.7) / 17.8));
  // 亲历正面略压过负面 → 趋近
  assert.equal(decide(p), '趋近');
  // 证据带来源/置信度，可审计
  assert.deepEqual(p.evidence.map((e) => e.knowledgeSource), ['owner', 'experience', 'social']);
  assert.ok(close(p.evidence[0].confidence, 0.95));
});

test('predictAffect：confidence 压低低置信来源（等权重等幅度，亲历 0.9 > 转述 0.8）', () => {
  // 同 weight、同效价幅度，只差 confidence —— 高置信亲历应压过转述
  const strong = {
    id: 'a', text: '火锅烫到嘴，很疼', eValenceNeg: 0.7, eValencePos: 0, eIntensity: 0.5,
    eLabel: '负面', weight: 7, confidence: 0.9, knowledgeSource: 'experience',
  };
  const weak = {
    id: 'b', text: '火锅挺好吃的', eValencePos: 0.7, eValenceNeg: 0, eIntensity: 0.5,
    eLabel: '正面', weight: 7, confidence: 0.8, knowledgeSource: 'social',
  };
  const p = predictAffect('火锅', [strong, weak], {});
  assert.equal(p.count, 2);
  // 6.3×0.7 vs 5.6×0.7 → Vn > Vp
  assert.ok(p.Vn > p.Vp);
});

test('predictAffect：单一亲历负面 → 回避', () => {
  const p = predictAffect('火锅', [expNeg], {});
  assert.equal(p.count, 1);
  assert.ok(p.Vn > p.Vp);
  assert.ok(p.approach < 0.5);
  assert.equal(decide(p), '回避');
});

test('decide：三分支（趋近 / 回避 / 观望）', () => {
  assert.equal(decide({ Vp: 0.5, Vn: 0.3, approach: 0.6 }), '趋近');
  assert.equal(decide({ Vp: 0.1, Vn: 0.6, approach: 0.3 }), '回避');
  // 负面但不回避（approach>=0.5）→ 观望
  assert.equal(decide({ Vp: 0.3, Vn: 0.5, approach: 0.7 }), '观望');
});

test('predictAndDecide 便捷：一次拿预测 + 决策', () => {
  const r = predictAndDecide('火锅', [ownerPos, expNeg], {});
  assert.equal(typeof r.action, 'string');
  assert.ok(['趋近', '回避', '观望'].includes(r.action));
  assert.equal(r.count, 2);
});

test('三个分支：纯函数不依赖 enabled（由调用方决定是否使用）', () => {
  const off = predictAffect('火锅', [ownerPos], { enabled: false });
  const on = predictAffect('火锅', [ownerPos], { enabled: true });
  assert.deepEqual(off, on); // 纯函数本身不 gate，enabled 只是配置约定
});

// ── 好感反哺（大纲 §16 v6 通路②③）────────────────────────────────────

test('通路③光环：给了 likingIndex 后，喜欢的人的负面记忆被记轻（Vn 下降）', () => {
  const likedPos = {
    id: 'L1', text: '和主人吃火锅很开心', tags: ['owner'],
    eValencePos: 0.9, eValenceNeg: 0, eIntensity: 0.7, eLabel: '正面',
    weight: 8, confidence: 0.95, clarity: 'vivid',
  };
  const likedNeg = {
    id: 'L2', text: '和主人在火锅店被烫到', tags: ['owner'],
    eValencePos: 0, eValenceNeg: 0.8, eIntensity: 0.6, eLabel: '负面',
    weight: 6, confidence: 0.9, clarity: 'clear',
  };
  const records = [likedPos, likedNeg];
  const plain = predictAffect('火锅', records, {}, {});
  const index = likingIndex(records, { negBias: 1 });
  assert.ok(index.get('owner') > 0); // 好感为正（好事比坏事重）
  const haloed = predictAffect('火锅', records, {}, { likingIndex: index, halo: 0.3 });
  assert.ok(haloed.Vn < plain.Vn); // 坏事的负效价被记轻
  assert.ok(haloed.Vp >= plain.Vp);
  // 原始记录不被改写（读取期偏置）
  assert.equal(likedNeg.eValenceNeg, 0.8);
  // 不给 index / halo=0 → 与原来一致
  assert.deepEqual(predictAffect('火锅', records, {}, { halo: 0.3 }).Vn, plain.Vn);
});

test('通路③光环反向：讨厌的人的好事被记轻（Vp 下降）', () => {
  const dislikedPos = {
    id: 'D1', text: '小红请我喝奶茶', tags: [], senderId: '999',
    eValencePos: 0.9, eValenceNeg: 0, eIntensity: 0.5, eLabel: '正面',
    weight: 4, confidence: 0.95, clarity: 'vivid',
  };
  const dislikedNeg = {
    id: 'D2', text: '小红骗了我，很失望', tags: [], senderId: '999',
    eValencePos: 0, eValenceNeg: 0.9, eIntensity: 0.7, eLabel: '负面',
    weight: 9, confidence: 0.95, clarity: 'vivid',
  };
  const records = [dislikedPos, dislikedNeg];
  const index = likingIndex(records, { negBias: 1 });
  assert.ok(index.get('qq:999') < 0); // 好感为负（坏事更重）
  // 自由回忆（无 cue）→ 两条都进，只看光环偏置本身
  const plain = predictAffect('', records, {}, {});
  const haloed = predictAffect('', records, {}, { likingIndex: index, halo: 0.3 });
  assert.ok(haloed.Vp < plain.Vp); // 好事被记轻
  assert.ok(haloed.Vn > plain.Vn); // 坏事被记重
});

test('通路②决策偏置：好感把人从「观望」推成「回避」；不传 opts 则不变', () => {
  const neutral = { Vp: 0.3, Vn: 0.5, approach: 0.7 };
  assert.equal(decide(neutral), '观望');
  assert.equal(decide(neutral, { kappaLike: 0.3 }), '观望'); // 无 likingNet → 不偏置
  assert.equal(decide({ ...neutral, likingNet: -1 }, { kappaLike: 0.3 }), '回避'); // 0.7−0.3=0.4<0.5
  assert.equal(decide({ ...neutral, likingNet: 1 }, { kappaLike: 0.3 }), '观望');
});

test('likingNet 出现在预测结果里（这件事平均牵扯到多喜欢/多讨厌的人）', () => {
  const liked = {
    id: 'N1', text: '和主人吃火锅', tags: ['owner'],
    eValencePos: 0.9, eValenceNeg: 0, eIntensity: 0.6, eLabel: '正面',
    weight: 8, confidence: 0.95, clarity: 'vivid',
  };
  const p = predictAffect('火锅', [liked], {}, { likingIndex: likingIndex([liked], { negBias: 1 }) });
  assert.equal(typeof p.likingNet, 'number');
  assert.ok(p.likingNet > 0);
  // 不给 index → 0
  assert.equal(predictAffect('火锅', [liked], {}, {}).likingNet, 0);
});

// ── v19 对齐（[localpatch:v19-alignment]）──────────────────────────────────

test('v19 Avo：七细标签逐项精确匹配（设计文稿 §3.3）', () => {
  const expected = { joy: 0, calm: 0.1, anger: 0.2, sadness: 0.6, fear: 0.9, disgust: 1, surprise: 0.5 };
  for (const [label, val] of Object.entries(expected)) {
    assert.equal(AVOIDANCE[label], val, `AVOIDANCE[${label}]`);
    assert.equal(avoidanceOf(label), val, `avoidanceOf(${label})`);
  }
  // 中文别名同值
  assert.equal(AVOIDANCE['恐惧'], 0.9);
  assert.equal(avoidanceOf('恐惧'), 0.9);
  assert.equal(avoidanceOf('愉悦'), 0);
});

test('v19 Avo：六粗档别名保持原值（向后兼容）', () => {
  const coarse = { 正面: 0, 约定: 0.1, 中性: 0.3, 混合: 0.5, 负面: 0.7, 冲突: 0.9 };
  for (const [label, val] of Object.entries(coarse)) {
    assert.equal(SURF_AVOIDANCE[label], val, `SURF_AVOIDANCE[${label}]`);
    assert.equal(avoidanceOf(label), val, `avoidanceOf(${label})`);
  }
});

test('v19 EMO_DECAY：七细标签逐项精确匹配（设计文稿 §17）', () => {
  const expected = {
    fear: 0.015, disgust: 0.012, anger: 0.010,
    sadness: 0.008, surprise: 0.006, calm: 0.004, joy: 0.003,
  };
  assert.equal(Object.keys(expected).length, 7);
  for (const [label, val] of Object.entries(expected)) {
    assert.equal(EMO_DECAY[label], val, `EMO_DECAY[${label}]`);
  }
  // 中文别名同值
  assert.equal(EMO_DECAY['恐惧'], 0.015);
  assert.equal(EMO_DECAY['愉悦'], 0.003);
});

test('v19 EMO_DECAY：负性消退更快（fear > joy，fading affect bias）', () => {
  assert.ok(EMO_DECAY.fear > EMO_DECAY.joy);
  assert.ok(EMO_DECAY.fear > EMO_DECAY.disgust);
  assert.ok(EMO_DECAY.disgust > EMO_DECAY.anger);
  assert.ok(EMO_DECAY.anger > EMO_DECAY.sadness);
  assert.ok(EMO_DECAY.sadness > EMO_DECAY.surprise);
  assert.ok(EMO_DECAY.surprise > EMO_DECAY.calm);
  assert.ok(EMO_DECAY.calm > EMO_DECAY.joy);
});

test('v19 唤醒 A：A0+A1·novelty+A2·surprise，默认系数取 §17', () => {
  assert.deepEqual(DEFAULT_AROUSAL, { A0: 0.2, A1: 0.5, A2: 0.3 });
  assert.ok(close(arousalOf({ novelty: 0, surprise: 0 }), 0.2)); // 只剩基线 A0
  assert.ok(close(arousalOf({ novelty: 1, surprise: 0 }), 0.7)); // 0.2+0.5
  assert.ok(close(arousalOf({ novelty: 0, surprise: 1 }), 0.5)); // 0.2+0.3
  assert.ok(close(arousalOf({ novelty: 1, surprise: 1 }), 1));   // 0.2+0.5+0.3
  // 自定义系数 / 非法输入回退默认
  assert.ok(close(arousalOf({ A0: 0, A1: 1, A2: 0, novelty: 0.4 }), 0.4));
  assert.ok(close(arousalOf({ novelty: 'x', surprise: null }), 0.2));
});

// ── [localpatch:core-evidence-gate] 无证据不表态（2026-12-06）───────────────────
// 现象：869 条影子里 48.4%（421 条）是零证据（Vp=Vn=0），其中 361 条根本没召回任何记忆，
//   却全被 decide 判成「趋近」（`Vp >= Vn` 对 0>=0 成立）——把「我不知道」渲染成「我想靠近」。
// 修法：predictAffect 报 affectMass（带情绪分量的权重占比），decide 见 count<=0 / affectMass<=0 就观望。

test('无证据：没召回 → count=0、affectMass=0、观望', () => {
  const p = predictAffect('火锅', [], {});
  assert.equal(p.count, 0);
  assert.equal(p.affectMass, 0);
  assert.equal(decide(p), '观望');
});

test('无证据：召回得到旧事但没有情绪分量 → count>0、affectMass=0、仍然观望', () => {
  // 只有事实、没有 eValence*/eIntensity 的记录：total>0，但 vp+vn 恒 0
  const plain = {
    id: 'p1', text: '火锅店在街角', weight: 9, confidence: 0.9,
    clarity: 'vivid', knowledgeSource: 'owner',
  };
  const p = predictAffect('火锅', [plain], {});
  assert.equal(p.count, 1);
  assert.equal(p.affectMass, 0);
  assert.equal(p.approach, 0.7); // 中性 Avo 0.3 → 1−0.3；注意这个数不再单独决定结论
  assert.equal(decide(p), '观望');
});

test('affectMass = 带情绪权重 / 全部权重（一正一纯事实各半 → 0.5）', () => {
  const plain = { id: 'q1', text: '火锅店在街角', weight: 6, confidence: 1, clarity: 'vivid' };
  const warm = {
    id: 'q2', text: '火锅很好吃', weight: 6, confidence: 1, clarity: 'vivid',
    eValencePos: 0.8, eValenceNeg: 0, eIntensity: 0.6, eLabel: '正面',
  };
  const p = predictAffect('火锅', [plain, warm], {});
  assert.equal(p.count, 2);
  assert.ok(close(p.affectMass, 0.5), `affectMass=${p.affectMass}`);
  assert.equal(predictAndDecide('火锅', [plain, warm], {}).action, '趋近');
  // 有情绪分量但整体负面 → 该回避还是回避（新规则不许把真情绪一起抹平）
  const hurt = {
    id: 'q3', text: '火锅被烫到', weight: 8, confidence: 0.95, clarity: 'vivid',
    eValencePos: 0, eValenceNeg: 0.8, eIntensity: 0.7, eLabel: '负面',
  };
  const neg = predictAffect('火锅', [hurt], {});
  assert.ok(neg.affectMass > 0.99);
  assert.equal(decide(neg), '回避');
});

test('向后兼容：没有 count / affectMass 的裸对象照旧（不静默改判）', () => {
  // 老调用方 / 宿主 / 第三方只按 v2 契约给 Vp/Vn/approach
  assert.equal(decide({ Vp: 0, Vn: 0, approach: 0.5 }), '趋近');
  assert.equal(decide({ Vp: 0.5, Vn: 0.3, approach: 0.6 }), '趋近');
  assert.equal(decide({ Vp: 0.1, Vn: 0.6, approach: 0.3 }), '回避');
  // 字段存在且为 0 才启用新规则
  assert.equal(decide({ Vp: 0, Vn: 0, approach: 0.5, count: 0 }), '观望');
  assert.equal(decide({ Vp: 0, Vn: 0, approach: 0.5, affectMass: 0 }), '观望');
  // 非数字（null / 字符串）当作「没给」，不触发
  assert.equal(decide({ Vp: 0, Vn: 0, approach: 0.5, count: null }), '趋近');
  assert.equal(decide({ Vp: 0, Vn: 0, approach: 0.5, count: '0' }), '趋近');
});

test('v19 唤醒 A：独立于强度 I（I=0 仍可输出高 A）', () => {
  // 震惊但平静 = 高 surprise + 低 I，A 照样高；arousalOf 根本不接收 I。
  const highA = arousalOf({ novelty: 1, surprise: 1 });
  assert.ok(highA >= 0.99, `I=0 场景的高唤醒应保留，实际 A=${highA}`);
  const withZeroIntensity = arousalOf({ novelty: 1, surprise: 1, I: 0 }); // 多传 I 也不影响
  assert.equal(withZeroIntensity, highA);
  const withHighIntensity = arousalOf({ novelty: 1, surprise: 1, I: 1 });
  assert.equal(withHighIntensity, highA); // I 变与不变，A 不变
});

test('v19 唤醒 A：恒 clamp 在 [0,1]（越界 / NaN / 负系数都不越界）', () => {
  const cases = [
    {},
    { novelty: -99, surprise: -99 },
    { novelty: 99, surprise: 99 },
    { novelty: NaN, surprise: Infinity },
    { A0: -5, A1: -5, A2: -5, novelty: 1, surprise: 1 },
    { A0: 99, A1: 99, A2: 99, novelty: 1, surprise: 1 },
    { A0: NaN, A1: 'x', A2: null, novelty: 1, surprise: 1 },
  ];
  for (const input of cases) {
    const a = arousalOf(input);
    assert.equal(typeof a, 'number');
    assert.ok(Number.isFinite(a), `非有限数: ${JSON.stringify(input)}`);
    assert.ok(a >= 0 && a <= 1, `越界 ${a}: ${JSON.stringify(input)}`);
  }
});

// ── [localpatch:core-semantic-recall] 语义相关度通道 ────────────────────────────
// 终端原本只靠字符 bigram 判相关（实测 30% 消息一个字都对不上 → 召回全空）。
// 这里锁住三件事：语义分能补上字面的漏、字面优先不被语义压低、不给 Map 时行为完全不变。

test('语义召回：字面为零时，语义分能单独把记忆拉进候选池', () => {
  // 「那家店关门了」与「火锅店倒闭」字面 bigram 无交集，语义上相关。
  const rec = {
    id: 'm1', text: '楼下的火锅店倒闭了，好可惜', weight: 2, confidence: 1,
    eValencePos: 0.1, eValenceNeg: 0.7, eIntensity: 0.6, eLabel: '难过',
  };
  const cue = '那家店关门了';
  assert.equal(cueRelevance(cue, rec, DEFAULT_PREDICT_CONFIG), 0, '前提：纯字面必须为 0');
  const semanticScores = new Map([[semanticKeyOf(rec.text), 0.82]]);
  const rel = cueRelevance(cue, rec, { ...DEFAULT_PREDICT_CONFIG, semanticScores });
  assert.ok(close(rel, 0.82), `语义分应被采纳，实际 ${rel}`);
});

test('语义召回：字面分更高时不被语义分压低（取 max，不混合）', () => {
  const rec = { id: 'm2', text: '今天吃了火锅', weight: 1, confidence: 1 };
  const cue = '火锅'; // 字面包含率 1.0
  const literal = cueRelevance(cue, rec, DEFAULT_PREDICT_CONFIG);
  assert.equal(literal, 1);
  const semanticScores = new Map([[semanticKeyOf(rec.text), 0.4]]);
  assert.equal(cueRelevance(cue, rec, { ...DEFAULT_PREDICT_CONFIG, semanticScores }), 1);
});

test('语义召回：语义分低于 minSimilarity 仍不过门槛（不放弃阈值闸）', () => {
  const rec = { id: 'm3', text: '完全无关的一条记录', weight: 1 };
  const semanticScores = new Map([[semanticKeyOf(rec.text), 0.05]]);
  const cfg = { ...DEFAULT_PREDICT_CONFIG, semanticScores, minSimilarity: 0.15 };
  assert.equal(cueRelevance('另一个话题', rec, cfg), 0);
});

test('语义召回：不给 Map / 空 Map / 坏值 → 完全退回字面（向后兼容）', () => {
  const rec = { id: 'm4', text: '楼下火锅店倒闭了', weight: 1 };
  const cue = '火锅店';
  const base = cueRelevance(cue, rec, DEFAULT_PREDICT_CONFIG);
  assert.ok(base > 0);
  assert.equal(cueRelevance(cue, rec, { ...DEFAULT_PREDICT_CONFIG, semanticScores: null }), base);
  assert.equal(cueRelevance(cue, rec, { ...DEFAULT_PREDICT_CONFIG, semanticScores: new Map() }), base);
  assert.equal(cueRelevance(cue, rec, { ...DEFAULT_PREDICT_CONFIG, semanticScores: { get: () => NaN } }), base);
});

test('语义召回：normalizePredictConfig 原样透传 Map，非 Map 归 null', () => {
  const m = new Map([['k', 0.5]]);
  assert.equal(normalizePredictConfig({ semanticScores: m }).semanticScores, m);
  assert.equal(normalizePredictConfig({ semanticScores: { k: 0.5 } }).semanticScores, null);
  assert.equal(normalizePredictConfig({}).semanticScores, null);
});

test('语义召回：端到端 predictAffect —— 字面召回为空时靠语义捞回记忆', () => {
  const rec = {
    id: 'm5', text: '楼下的火锅店倒闭了，好可惜', weight: 2, confidence: 1,
    eValencePos: 0.1, eValenceNeg: 0.8, eIntensity: 0.7, eLabel: '难过',
  };
  const cue = '那家店关门了';
  const off = predictAffect(cue, [rec], { ...DEFAULT_PREDICT_CONFIG, enabled: true });
  assert.equal(off.count, 0, '前提：纯字面召回为空');

  const semanticScores = new Map([[semanticKeyOf(rec.text), 0.8]]);
  const on = predictAffect(cue, [rec], { ...DEFAULT_PREDICT_CONFIG, enabled: true, semanticScores });
  assert.equal(on.count, 1, '语义分应把这条捞回来');
  assert.ok(on.Vn > on.Vp, '负面记忆应给出负面预测');
});

test('semanticKeyOf：去空白截前 60 字，与向量侧归一规则一致', () => {
  assert.equal(semanticKeyOf('  a b\tc\n'), 'abc');
  const long = 'x'.repeat(100);
  assert.equal(semanticKeyOf(long).length, 60);
  assert.equal(semanticKeyOf(null), '');
});
