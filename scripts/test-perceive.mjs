// [localpatch:brainline] perceive 回归（纯离线）：
//   1. 四因子：新异/意外/强度/相关 的计算与边界；
//   2. 脱敏闸门：severe 命中整条丢、原文不留；
//   3. 纯函数：冻结、不动入参、不读盘；
//   4. 权重全 0 兜底（不留 salience 恒 0 的静默坑）；
//   5. 夹具用真实记忆卡的字段形状（eValence*/eArousal/eIntensity/eRelevance）。
// 运行：node scripts/test-perceive.mjs
import assert from 'node:assert/strict';
import { perceive, PERCEIVE_VERSION, DEFAULT_PERCEIVE_CONFIG,
  W_NOVELTY, W_SURPRISE, W_INTENSITY, W_RELEVANCE, SALIENCE_THETA,
  WM_CAPACITY, SENSORY_CAP } from '../src/perceive.js';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass += 1; };

// ── 1. 基本形状 ─────────────────────────────────────────────────────────────
ok(PERCEIVE_VERSION === 1, '版本');
const base = perceive(
  { surface: 'qq', venue: 'private', who: 'private:2021116102', text: '晚上吃什么', relation: 4, ts: 1795249980000 },
  { now: () => 1795249980000 },
);
ok(base.version === 1 && Object.isFrozen(base), '返回冻结');
ok(Object.isFrozen(base.envelope) && Object.isFrozen(base.emotion), '子树冻结');
ok(base.envelope.surface === 'qq' && base.envelope.relation === 4, '信封字段在');
ok(base.envelope.text === '晚上吃什么' && !base.envelope.textDropped, '正常文本通过');
ok(base.emotion.label === '中性', '情绪缺省中性');

// 不动入参
const raw = { surface: 'qq', text: '原话' };
const snap = JSON.stringify(raw);
perceive(raw, {});
assert.equal(JSON.stringify(raw), snap, '不动入参');
ok(true, '纯函数：不动入参');

// ── 2. 四因子：novelty ──────────────────────────────────────────────────────
// 全新文本 → novelty = 1；与历史一字不差 → novelty = 0
const fresh = perceive({ surface: 'qq', text: '一个全新的话题' }, { history: { recentTexts: ['你好', '吃了吗'] } });
ok(fresh.factors.novelty === 1, `全新 → novelty=1（实际 ${fresh.factors.novelty}）`);
const dup = perceive({ surface: 'qq', text: '你还记得我是谁不' }, { history: { recentTexts: ['你还记得我是谁不'] } });
ok(dup.factors.novelty === 0, `重复 → novelty=0（实际 ${dup.factors.novelty}）`);

// ── 3. 四因子：surprise（与真实记忆卡效价对账）─────────────────────────────
// 真实夹具：mem1 Vneg=0.066 → V=−0.066；当前情绪 Vpos=0.6 → V=+0.6 → 跳变 0.666
const surprise = perceive(
  { surface: 'qq', text: '我居然通过了' },
  { emotion: { Vpos: 0.6, Vneg: 0 },
    history: { lastRetrieved: [{ V: -0.066 }, { eValencePos: 0, eValenceNeg: 0.03 }] } },
);
ok(Math.abs(surprise.factors.surprise - 0.666) < 0.001, `效价跳变 0.666（实际 ${surprise.factors.surprise}）`);
// 没有历史 → surprise 0，不猜
ok(perceive({ surface: 'qq', text: 'x' }).factors.surprise === 0, '无历史 → surprise=0');

// ── 4. 四因子：intensity / relevance 用真实卡长名 ───────────────────────────
const cardLike = perceive(
  { surface: 'qq', text: '能听到吗，我记得好像修了' },
  { emotion: { eValence: -0.06, eValencePos: 0, eValenceNeg: 0.06, eArousal: 0.03,
    eIntensity: 0.03, eRelevance: 0.36, eLabel: '约定' } },
);
ok(cardLike.factors.intensity === 0.03, `intensity 读 eIntensity（实际 ${cardLike.factors.intensity}）`);
ok(cardLike.factors.relevance === 0.36, `relevance 读 eRelevance（实际 ${cardLike.factors.relevance}）`);
ok(cardLike.emotion.label === '约定', 'label 读 eLabel');
ok(cardLike.emotion.Vneg === 0.06, 'Vneg 读 eValenceNeg');

// ── 5. salience = Σ w·f；low 只标记不丢 ─────────────────────────────────────
// 全 1 因子 → salience=1；阈值 0.4 → low=false
const allHigh = perceive({ surface: 'qq', text: '强的' }, {
  emotion: { I: 1, R: 1 }, history: { recentTexts: ['别的'], lastRetrieved: [{ V: -1 }] },
});
ok(allHigh.salience === 1, `salience=1（实际 ${allHigh.salience}）`);
ok(allHigh.low === false, '高于阈值 → low=false');
const low = perceive({ surface: 'qq', text: '弱' });
ok(low.low === true, '低于阈值 → low=true（但仍留下，由 brainline 取舍）');
ok(low.dropped === false, 'low 不等于 dropped');

// ── 6. 权重全 0 兜底 ────────────────────────────────────────────────────────
const zero = perceive({ surface: 'qq', text: '测试' }, {
  emotion: { I: 1, R: 1 }, config: { novelty: 0, surprise: 0, intensity: 0, relevance: 0 },
});
ok(zero.salience > 0, `权重全 0 → 兜底默认，salience 不为 0（实际 ${zero.salience}）`);

// ── 7. 脱敏闸门：严重命中整条丢，原文绝不残留 ──────────────────────────────
const dirty = perceive({ surface: 'qq', text: '我的手机号是 13812345678，密码是 hunter2，记住啊' });
ok(dirty.dropped === true, 'PII 命中 → dropped');
ok(dirty.envelope.text === '', '原文置空');
ok(dirty.envelope.textDropped === true, 'envelope 也带 textDropped 标记');
ok(typeof dirty.reason === 'string' && dirty.reason.length > 0, '顶层带丢弃原因');
ok(!JSON.stringify(dirty).includes('13812345678') && !JSON.stringify(dirty).includes('hunter2'), '原文不残留');
// 事件本身仍打标留痕（salience 还有情绪分）
const dirtyWithEmotion = perceive({ surface: 'qq', text: '手机号 13812345678' }, { emotion: { I: 0.8 } });
ok(dirtyWithEmotion.factors.intensity === 0.8, '脱敏后仍打标（事件留痕）');

// ── 8. 硬截 maxChars ────────────────────────────────────────────────────────
const long = perceive({ surface: 'qq', text: '很长'.repeat(500) }, { config: { maxChars: 50 } });
ok(long.envelope.text.length <= 51, `文本硬截到 ≤50（实际 ${long.envelope.text.length}）`);

// ── 9. v21 感知层参数：取值 / 单一来源 / 真实生效 ───────────────────────────
// 9.1 参数值与 py 参数表逐项对账（emotion_memory_system(2).py py:518-523,532）
ok(SALIENCE_THETA === 0.4, `SALIENCE_THETA=0.4（实际 ${SALIENCE_THETA}）`);
ok(W_NOVELTY === 0.3 && W_SURPRISE === 0.3, `W_NOVELTY/W_SURPRISE=0.3（实际 ${W_NOVELTY}/${W_SURPRISE}）`);
ok(W_INTENSITY === 0.2 && W_RELEVANCE === 0.2, `W_INTENSITY/W_RELEVANCE=0.2（实际 ${W_INTENSITY}/${W_RELEVANCE}）`);
ok(WM_CAPACITY === 5, `WM_CAPACITY=5（实际 ${WM_CAPACITY}）`);
ok(SENSORY_CAP === 4, `SENSORY_CAP=4（实际 ${SENSORY_CAP}）`);
// 权重和 = 1.0（py 四因子权重是归一化的，和为 1 → salience 落在 [0,1]）
ok(Math.abs((W_NOVELTY + W_SURPRISE + W_INTENSITY + W_RELEVANCE) - 1) < 1e-9, '四权重和为 1');

// 9.2 单一来源：DEFAULT_PERCEIVE_CONFIG 不许和常量漂移
ok(DEFAULT_PERCEIVE_CONFIG.novelty === W_NOVELTY && DEFAULT_PERCEIVE_CONFIG.surprise === W_SURPRISE &&
   DEFAULT_PERCEIVE_CONFIG.intensity === W_INTENSITY && DEFAULT_PERCEIVE_CONFIG.relevance === W_RELEVANCE,
  'DEFAULT_PERCEIVE_CONFIG 四权重 = v21 常量（无第二份魔数）');
ok(DEFAULT_PERCEIVE_CONFIG.salienceTheta === SALIENCE_THETA, 'DEFAULT_PERCEIVE_CONFIG.salienceTheta = SALIENCE_THETA');
ok(Object.isFrozen(DEFAULT_PERCEIVE_CONFIG), 'DEFAULT_PERCEIVE_CONFIG 冻结（改不动）');

// 9.3 真实生效：salience 确实 = Σ W·f，且默认配置下与导出常量一致
const v21 = perceive({ surface: 'qq', text: '一个全新的话题' }, {
  emotion: { I: 1, R: 1 }, history: { recentTexts: ['别的'], lastRetrieved: [{ V: -1 }] },
});
const f = v21.factors;
// 注意用 attract 前先重算：novelty/surprise 由 history 决定，这里直接按公式核对
const expected = Math.round((
  W_NOVELTY * f.novelty + W_SURPRISE * f.surprise + W_INTENSITY * f.intensity + W_RELEVANCE * f.relevance
) * 10000) / 10000;
ok(v21.salience === expected, `salience = Σ W·f（公式 ${expected}，实际 ${v21.salience}）`);

// 9.4 权重可配且真的改变 salience（不是只在导出里躺着）
const zeroNovelty = perceive({ surface: 'qq', text: '一个全新的话题' }, {
  emotion: { I: 1, R: 1 }, history: { recentTexts: ['别的'], lastRetrieved: [{ V: -1 }] },
  config: { novelty: 0 },
});
ok(zeroNovelty.salience < v21.salience, `novelty 权重置 0 → salience 下降（${zeroNovelty.salience} < ${v21.salience}）`);
const heavyNovelty = perceive({ surface: 'qq', text: '一个全新的话题' }, {
  emotion: { I: 0, R: 0 }, history: { recentTexts: ['别的'] },
  config: { novelty: 1, surprise: 0, intensity: 0, relevance: 0 },
});
ok(heavyNovelty.salience === heavyNovelty.factors.novelty, 'novelty 权重 1、其余 0 → salience = novelty');

// 9.5 SALIENCE_THETA 门控判定：low 严格由阈值决定；默认 gate 关闭 → 不丢事件
//     （py:1048 是 `if gate and salience < θ: return None`；本实现 gate 恒 false，low 只标不丢）
ok(low.salience < SALIENCE_THETA && low.low === true, `低于 θ=${SALIENCE_THETA} → low=true（salience ${low.salience}）`);
ok(allHigh.salience >= SALIENCE_THETA && allHigh.low === false, '不低于 θ → low=false');
const raisedTheta = perceive({ surface: 'qq', text: '中等' }, {
  emotion: { I: 0.5, R: 0.5 }, history: { recentTexts: ['别的'] }, config: { salienceTheta: 0.9 },
});
ok(raisedTheta.low === true, '调高阈值后同样的事件变 low（阈值真读配置）');
const loweredTheta = perceive({ surface: 'qq', text: '弱' }, { config: { salienceTheta: 0 } });
ok(loweredTheta.salience < SALIENCE_THETA && loweredTheta.low === false, '阈值 0 → 永不 low');
// 门控关闭的核心保证：low 事件依然完整返回、不 dropped（默认行为不破坏调用方）
ok(low.dropped === false && low.envelope.text === '弱', 'low 不丢：事件照常返回（gate 默认关闭）');

// 9.6 WM_CAPACITY / SENSORY_CAP 是文档化预留：不得改变 perceive 输出
//     同一输入在「容量常量存在」前后输出结构一致——它们不出现在结果里，也不截断任何东西
const shapeKeys = Object.keys(perceive({ surface: 'qq', text: '形状' })).sort().join(',');
ok(!shapeKeys.includes('wm') && !shapeKeys.includes('sensory'),
  `perceive 结果不含 WM/SENSORY 字段（预留未接线，键=${shapeKeys}）`);
const many = Array.from({ length: 20 }, (_, i) => ({ surface: 'qq', text: `事件 ${i}` })).map((r) => perceive(r));
ok(many.length === 20 && many.every((r) => Object.isFrozen(r) && typeof r.salience === 'number'),
  '20 条连续 perceive 全部返回（无按 WM_CAPACITY=5 / SENSORY_CAP=4 截断）');

console.log(`perceive tests OK（${pass} 断言）`);
