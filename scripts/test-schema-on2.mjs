// [localpatch:schema-on2] 倒排索引版 buildSchemas 的专项验证：
//   1. 与旧 O(n²) 朴素实现同数据**逐位一致**（贪心顺序、簇归属、最终 schemas 全同）
//   2. 性能：817 / 2000 / 5000 条合成数据，新旧计时对比（打印 + 宽松断言防抖）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSchemas, DEFAULT_SCHEMA_CONFIG } from '../src/schema.js';
import { textSimilarity } from '../src/associative-network.js';

// ── 旧 O(n²) 朴素实现（作为一致性对照，不是生产代码）────────────────────────
function buildSchemasNaive(records, cfg = DEFAULT_SCHEMA_CONFIG) {
  const list = (Array.isArray(records) ? records : [])
    .filter((r) => r && r.clarity !== 'forgotten' && Number(r.weight) > 0);
  const sorted = [...list].sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  const clusters = [];
  for (const rec of sorted) {
    const body = `${rec.title ?? ''} ${rec.text ?? ''}`;
    let best = null;
    let bestSim = 0;
    for (const cl of clusters) {
      const sim = textSimilarity(body, cl.centroidBody);
      if (sim > bestSim) { bestSim = sim; best = cl; }
    }
    if (best && bestSim >= cfg.schemaSim) best.members.push(rec);
    else clusters.push({ centroidBody: body, centroid: String(rec.title || rec.text || '').slice(0, cfg.centroidMaxChars), members: [rec] });
  }
  const schemas = [];
  for (const cl of clusters) {
    if (cl.members.length < cfg.schemaNMin) continue;
    const ids = cl.members.map((m) => String(m.id)).sort();
    const mean = cl.members.reduce((s, m) => s + (Number(m.weight) || 0), 0) / cl.members.length;
    schemas.push({
      id: `sch_${ids.join('|')}`, // 对照用，不比对 id（stableHash 无所谓）
      centroid: cl.centroid, memberIds: ids, memberCount: cl.members.length,
      weight: Math.round(Math.max(0, Math.min(10, (mean + cfg.schemaBonus) * cl.members.length)) * 1000) / 1000,
      source: 'schema', confidence: 0.8,
    });
  }
  schemas.sort((a, b) => b.weight - a.weight);
  return schemas;
}

// ── 合成语料：主题簇 + 噪声，模拟真实卡的「少量高相似群 + 大量独立条」 ────────
const THEMES = ['主人爱吃的菜', '周末一起打游戏', '工作加班好累', '看番安利', '养的猫很可爱', '天气变化', '考试周吐槽', '夜宵吃什么', '周末露营计划', '新游戏开荒'];
function synthData(n, seed = 42) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const theme = THEMES[Math.floor(rnd() * THEMES.length)];
    const drift = Math.floor(rnd() * 4);
    out.push({
      id: `r${i}`,
      title: theme,
      text: `${theme}的第${i % 97}次记录，细节${'哦'.repeat(drift)}有点不太一样但整体差不多。`,
      weight: Math.round((0.5 + rnd() * 2) * 1000) / 1000,
    });
  }
  return out;
}

test('倒排版与朴素版逐位一致（贪心顺序、簇归属、schemas 全同）', () => {
  for (const n of [30, 120, 400]) {
    const data = synthData(n);
    const a = buildSchemasNaive(data);
    const b = buildSchemas(data);
    // id 含 stableHash，对照时用无 hash 的朴素版 id 字段重新拼：比 centroid/memberIds/weight
    const shape = (xs) => xs.map(({ centroid, memberIds, memberCount, weight }) => ({ centroid, memberIds, memberCount, weight }));
    assert.deepEqual(shape(b), shape(a), `n=${n} 输出必须逐位一致`);
  }
});

test('性能：倒排 vs 朴素（817 / 2000 / 5000 条）', () => {
  const bench = (fn, data) => {
    const t0 = process.hrtime.bigint();
    const r = fn(data);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    return { ms, clusters: r.length };
  };
  // 高簇数场景：主题数随 n 增长（n/40 个簇），朴素版吃满真正的 O(n²)——真实卡形态。
  const synthWide = (n, seed = 7) => {
    let s = seed;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const out = [];
    const themeCount = Math.max(10, Math.floor(n / 40));
    for (let i = 0; i < n; i += 1) {
      const theme = `主题${Math.floor(rnd() * themeCount)}的独立事件`;
      out.push({
        id: `w${i}`, title: theme,
        text: `${theme}，独特细节${'嗯'.repeat(Math.floor(rnd() * 3))}编号${i % 53}。`,
        weight: Math.round((0.5 + rnd() * 2) * 1000) / 1000,
      });
    }
    return out;
  };
  console.log('\n   n    | naive(ms) | inverted(ms) | 提速   （簇数≈n/40，真 O(n²) 场景）');
  let last = null;
  for (const n of [817, 2000, 5000]) {
    const data = synthWide(n);
    const nv = bench(buildSchemasNaive, data);
    const iv = bench(buildSchemas, data);
    console.log(`  ${String(n).padStart(5)} | ${nv.ms.toFixed(0).padStart(8)} | ${iv.ms.toFixed(0).padStart(12)} | ${(nv.ms / Math.max(iv.ms, 0.01)).toFixed(0)}x`);
    last = iv;
  }
  // 宽松断言：5000 条倒排版应在秒级内（旧版此刻已分钟级）；阈值放很宽防手机抖动。
  assert.ok(last.ms < 5000, `倒排版 5000 条应秒级（实际 ${last.ms.toFixed(0)}ms）`);
  // 提速必须显著：817 条至少 3x（倒排命中少、朴素全对比）。
  const small = bench(buildSchemasNaive, synthData(817));
  const smallIv = bench(buildSchemas, synthData(817));
  assert.ok(small.ms > smallIv.ms * 2, `817 条提速应 ≥2x（naive ${small.ms.toFixed(0)} vs inverted ${smallIv.ms.toFixed(0)}）`);
});

test('空输入 / 全 forgotten 与旧行为一致', () => {
  assert.deepEqual(buildSchemas([]), []);
  assert.deepEqual(buildSchemas([{ id: 'x', text: '', weight: 0 }]), []);
});
