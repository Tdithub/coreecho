#!/usr/bin/env node
/**
 * sim-year-report.mjs — 把 sim-year-stress 的产物读成一张可比对的表。
 *
 * 用法：
 *   node scripts/sim-year-report.mjs y365-real88 y365-light10 [...]
 *   node scripts/sim-year-report.mjs --all
 *
 * 只读 state/agents/sim-year/out-<label>.json 与对应卡片；不写任何东西。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const simRoot = path.join(root, 'state', 'agents', 'sim-year');
const argv = process.argv.slice(2);
let labels = argv.filter((a) => !a.startsWith('--'));
if (argv.includes('--all') || !labels.length) {
  labels = fs.readdirSync(simRoot)
    .filter((f) => f.startsWith('out-') && f.endsWith('.json'))
    .map((f) => f.slice(4, -5));
}
const pad = (s, n) => String(s).padEnd(n);

for (const label of labels) {
  const file = path.join(simRoot, 'out-' + label + '.json');
  if (!fs.existsSync(file)) { console.log('缺产物：' + file); continue; }
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = j.rows || [];
  console.log('\n### ' + label + '  (' + j.days + ' 天 × ' + j.perDay + ' 条/天, seed ' + j.seed + ')');
  console.log(pad('月', 6) + pad('条数', 7) + pad('W50', 8) + pad('W90', 8) + pad('存活', 7) + pad('淡化', 7)
    + pad('遗忘', 7) + pad('tier活', 8) + pad('tier档', 8) + pad('注入字', 8) + pad('ms', 6) + pad('字节MB', 8)
    + pad('决策(趋/观/避)', 16) + 'p50年龄');
  for (const r of rows) {
    const st = r.states || {};
    console.log(
      pad(r.month + '/D' + r.day, 6)
      + pad(r.total, 7)
      + pad(r.weight?.p50 ?? '-', 8)
      + pad(r.weight?.p90 ?? '-', 8)
      + pad(st.active || 0, 7)
      + pad(st.fading || 0, 7)
      + pad((st.forgotten || 0) + (st.unconscious || 0), 7)
      + pad(r.tier?.active ?? '-', 8)
      + pad(r.tier?.archive ?? '-', 8)
      + pad(r.blockChars, 8)
      + pad(r.ms?.total ?? '-', 6)
      + pad(((r.bytes || 0) / 1048576).toFixed(1), 8)
      + pad('' + (r.decisions?.['趋近'] ?? 0) + '/' + (r.decisions?.['观望'] ?? 0) + '/' + (r.decisions?.['回避'] ?? 0), 16)
      + (r.decisions?.wakes ? '' : ''),
    );
  }
  const last = rows[rows.length - 1];
  if (last) {
    console.log('末轮 counters: ' + JSON.stringify(last.counters));
    console.log('末轮 fields:   ' + JSON.stringify(last.fields));
    console.log('末轮 states:   ' + JSON.stringify(last.states) + '  clarity: ' + JSON.stringify(last.clarity));
    console.log('末轮 weight:   ' + JSON.stringify(last.weight));
    console.log('末轮 tier:     ' + JSON.stringify(last.tier) + '  visible: ' + last.visible);
  }
  console.log('不变式:');
  for (const [name, ok, detail] of j.invariants || []) console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}

// 末态卡片的读写耗时：一年后容量顶满时的真实成本（生产每 60 秒一轮维护都要付一次）
const { loadMemoryCard, saveMemoryCardOutputs, normalizeMemoryCardConfig, resolveMemoryCardPaths } =
  await import('../core/memory-card.js');
console.log('\n### 末态卡 读写耗时');
for (const label of labels) {
  const dir = path.join(simRoot, label);
  if (!fs.existsSync(path.join(dir, 'memory-card.json'))) continue;
  const paths = resolveMemoryCardPaths(dir);
  const t0 = Date.now();
  const card = loadMemoryCard(paths);
  const t1 = Date.now();
  const cfg = normalizeMemoryCardConfig({});
  saveMemoryCardOutputs(paths, card, cfg, Date.now(), { ownerPrivateKey: 'private:1' }, null);
  const t2 = Date.now();
  const bytes = fs.statSync(path.join(dir, 'memory-card.json')).size;
  console.log(pad(label, 18) + 'records=' + pad((card?.records || []).length, 6)
    + 'load=' + (t1 - t0) + 'ms save=' + (t2 - t1) + 'ms size=' + (bytes / 1048576).toFixed(1) + 'MB');
}
