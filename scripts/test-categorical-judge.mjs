/**
 * test-categorical-judge.mjs —— 分类优先情绪判定（label → 效价查表）
 *
 * 背景：本地 1.5b 被要求输出连续效价时，会对平淡话给 ~−0.06 的系统性微负效价
 * （803 条真数据里 759 条 blend 记录都是这个来源）。改成只让它说标签、效价查表，
 * 中性在结构上就不再可能带符号。这里只测纯函数，不碰网络。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LABEL_VALENCE, EMOTION_LABEL_ALIASES, normalizeEmotionLabel, categoricalValence,
  valenceAmplitude, buildEmotionJudgePrompt, parseEmotionJudge, normalizeMemoryCardConfig,
} from '../src/memory-card.js';

test('查表：六档标签都有定义，量与方向正确', () => {
  assert.deepEqual(Object.keys(LABEL_VALENCE).sort(), ['中性', '冲突', '混合', '正面', '约定', '负面'].sort());
  assert.deepEqual(categoricalValence('中性'), { label: '中性', Vpos: 0, Vneg: 0, V: 0 });
  assert.deepEqual(categoricalValence('正面'), { label: '正面', Vpos: 0.6, Vneg: 0, V: 0.6 });
  assert.deepEqual(categoricalValence('负面'), { label: '负面', Vpos: 0, Vneg: 0.6, V: -0.6 });
  const mixed = categoricalValence('混合');
  assert.equal(mixed.Vpos, 0.5);
  assert.equal(mixed.Vneg, 0.5);
  assert.equal(mixed.V, 0, '混合的净效价是 0，但两个分量都在');
  assert.ok(categoricalValence('冲突').Vneg > categoricalValence('负面').Vneg, '冲突比负面更重');
});

test('别名：英文与口语标签收敛到六档', () => {
  assert.equal(normalizeEmotionLabel('joy'), '正面');
  assert.equal(normalizeEmotionLabel('HAPPY'), '正面');
  assert.equal(normalizeEmotionLabel('sadness'), '负面');
  assert.equal(normalizeEmotionLabel('fear'), '冲突');
  assert.equal(normalizeEmotionLabel('anxious'), '冲突');
  assert.equal(normalizeEmotionLabel('neutral'), '中性');
  assert.equal(normalizeEmotionLabel('mixed'), '混合');
  assert.equal(normalizeEmotionLabel('promise'), '约定');
  assert.equal(normalizeEmotionLabel('开心'), '正面');
  assert.equal(normalizeEmotionLabel('委屈'), '负面');
});

test('别名：认不出就返回空（宁漏勿错，退回规则判定）', () => {
  assert.equal(normalizeEmotionLabel(''), '');
  assert.equal(normalizeEmotionLabel(null), '');
  assert.equal(normalizeEmotionLabel('xqzj'), '');
  assert.equal(categoricalValence('xqzj'), null);
  assert.equal(categoricalValence(''), null);
});

test('别名表：每个键的别名都指向自己的档（防手写错行）', () => {
  for (const label of Object.keys(EMOTION_LABEL_ALIASES)) {
    for (const alias of EMOTION_LABEL_ALIASES[label]) {
      assert.equal(normalizeEmotionLabel(alias), label, `别名 ${alias} 应归到 ${label}`);
    }
  }
});

test('prompt：分类优先时只要 label，不要效价数字', () => {
  const p = buildEmotionJudgePrompt('今天天气怎么样', { categorical: true });
  assert.ok(p.includes('label'), '必须明确要 label');
  assert.ok(p.includes('不要输出效价数值'), '必须禁掉自由效价');
  assert.ok(p.includes('中性 = 没有情绪色彩的日常'), '必须给中性判定依据');
  assert.ok(!p.includes('V(效价'), '分类优先时不该教它输出 V');
});

test('prompt：关掉分类优先后退回旧口径（要 V）', () => {
  const p = buildEmotionJudgePrompt('今天天气怎么样', { categorical: false });
  assert.ok(p.includes('V(效价-1到1'), '旧口径要 V');
  assert.ok(!p.includes('不要输出效价数值'));
});

test('prompt：超长文本截到 300 字（与旧实现一致，别把上下文撑爆）', () => {
  const long = '啊'.repeat(500);
  const p = buildEmotionJudgePrompt(long, { categorical: true });
  const kept = (p.match(/啊/g) || []).length;
  assert.equal(kept, 300, `正文应截到 300 字，实际 ${kept}`);
});

test('解析：中性话拿到的就是全 0（这正是这次要修的噪声源）', () => {
  const out = parseEmotionJudge({ label: '中性', I: 0.08, A: 0.2, R: 0.3, C: 0.5 });
  assert.equal(out.V, 0);
  assert.equal(out.Vpos, 0);
  assert.equal(out.Vneg, 0);
  assert.equal(out.label, '中性');
  assert.equal(out.source, 'model');
});

test('解析：即便模型硬塞一个负数效价，中性也归零（表说了算）', () => {
  const out = parseEmotionJudge({ label: '中性', V: -0.06, I: 0.1, A: 0.2, R: 0.3 });
  assert.equal(out.V, 0, '契约上 V 由 label 决定，模型给的 V 一律忽略');
  assert.equal(out.Vneg, 0);
});

test('解析：效价幅度跟着强度走（I 越高越接近满格，不再是死查表满格）', () => {
  // amp(I) = floor + (1−floor)·I = 0.3 + 0.7·I
  assert.equal(parseEmotionJudge({ label: '正面', I: 0.7, A: 0.6, R: 0.5 }).Vpos, 0.474);
  assert.equal(parseEmotionJudge({ label: '负面', I: 0.7, A: 0.6, R: 0.5 }).Vneg, 0.474);
  assert.equal(parseEmotionJudge({ label: '冲突', I: 0.8, A: 0.7, R: 0.5 }).Vneg, 0.688);
  // 只有 I=1 才到满格方向值
  assert.equal(parseEmotionJudge({ label: '负面', I: 1, A: 0.9, R: 0.5 }).Vneg, 0.6);
  // 日常小情绪（I=0.3）停在 0.2~0.4 一带
  assert.equal(parseEmotionJudge({ label: '正面', I: 0.3, A: 0.4, R: 0.5 }).Vpos, 0.306);
});

test('解析：关闭效价缩放 → 退回满格查表（V 由 label 单独决定）', () => {
  const out = parseEmotionJudge({ label: '负面', I: 0.7, A: 0.6, R: 0.5 }, { valenceScale: { enabled: false, floor: 0.3 } });
  assert.equal(out.Vneg, 0.6, '关掉缩放 amp=1，恢复满格方向值');
});

test('幅度缩放：valenceAmplitude 单调、端点正确', () => {
  assert.equal(valenceAmplitude(0), 0.3, 'I=0 → floor');
  assert.equal(valenceAmplitude(1), 1, 'I=1 → 满格');
  assert.ok(valenceAmplitude(0.2) < valenceAmplitude(0.5), '单调不减');
  assert.equal(valenceAmplitude(0.5, { floor: 0 }), 0.5, 'floor=0 时 amp=I');
  assert.equal(valenceAmplitude(0.5, { floor: 0.9 }), 0.95, '自定义 floor');
  assert.equal(valenceAmplitude(-1), 0.3, '越界钳制');
  assert.equal(valenceAmplitude(9), 1, '越界钳制');
});

test('解析：label 认不出 → null（退回规则，不许瞎猜方向）', () => {
  assert.equal(parseEmotionJudge({ label: '说不清', I: 0.5, A: 0.4, R: 0.5 }), null);
  assert.equal(parseEmotionJudge({ I: 0.5, A: 0.4, R: 0.5 }), null);
});

test('解析：自相矛盾（I≈0 却报情绪）按中性处理', () => {
  const out = parseEmotionJudge({ label: '负面', I: 0.01, A: 0.02, R: 0.3 });
  assert.equal(out.label, '中性');
  assert.equal(out.Vneg, 0);
  // I 到 0.06（> intensityFloor 0.05）就保留原标签
  assert.equal(parseEmotionJudge({ label: '负面', I: 0.06, A: 0.05, R: 0.3 }).label, '负面');
});

test('解析：数值字段不足/非对象仍拒绝（小模型回中文描述的老毛病）', () => {
  assert.equal(parseEmotionJudge(null), null);
  assert.equal(parseEmotionJudge('nope'), null);
  assert.equal(parseEmotionJudge({ label: '正面', I: '一般', A: '高', R: '中' }), null);
});

test('解析：A 与 I 独立，A−I 闸门已按设计稿 §3 拆除', () => {
  // 设计文稿 §3：唤醒度 A 与强度 I 是两个独立维度（A 有自己的 A0+A1·novelty+A2·surprise 公式），
  // 「高唤醒 + 低强度」是合法组合（例如突然但很轻的一惊），不能当成模型不可信直接丢弃。
  // [localpatch:v19-alignment] 旧实现 `if (A - I > minConfidence) return null` 已删。
  const highA = parseEmotionJudge({ label: '中性', I: 0.1, A: 0.9, R: 0.5 }, { minConfidence: 0.35 });
  assert.ok(highA, 'A 远高于 I 时不应再被丢弃');
  assert.equal(highA.label, '中性');
  assert.ok(Number.isFinite(highA.A));
  assert.ok(parseEmotionJudge({ label: '中性', I: 0.5, A: 0.6, R: 0.5 }, { minConfidence: 0.35 }));
});

test('解析：关掉分类优先后走旧口径（用模型给的 V，label 原样保留）', () => {
  const out = parseEmotionJudge({ label: 'whatever', V: -0.42, I: 0.6, A: 0.5, R: 0.4 }, { categorical: false });
  assert.equal(out.V, -0.42);
  assert.equal(out.label, 'whatever');
  assert.equal(out.Vpos, undefined);
});

test('配置：categoricalJudge 默认开，可关；在白名单里', () => {
  const off = normalizeMemoryCardConfig({});
  assert.equal(off.emotionWeight.categoricalJudge, true);
  const killed = normalizeMemoryCardConfig({ emotionWeight: { categoricalJudge: false } });
  assert.equal(killed.emotionWeight.categoricalJudge, false);
  assert.equal(normalizeMemoryCardConfig({ emotionWeight: {} }).emotionWeight.categoricalJudge, true);
});

test('配置：valenceScale 默认开、floor 默认 0.3、在白名单里', () => {
  assert.deepEqual(normalizeMemoryCardConfig({}).emotionWeight.valenceScale, { enabled: true, floor: 0.3 });
  const f = normalizeMemoryCardConfig({ emotionWeight: { valenceScale: { enabled: false, floor: 0.1 } } });
  assert.deepEqual(f.emotionWeight.valenceScale, { enabled: false, floor: 0.1 });
  assert.equal(normalizeMemoryCardConfig({ emotionWeight: {} }).emotionWeight.valenceScale.enabled, true);
});
