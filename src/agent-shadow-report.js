/**
 * agent-shadow-report.js —— 影子样本的汇总（纯逻辑，零 IO）。
 *
 * 影子模式记的是「它会挑哪个工具、参数对不对」，但这些行散在 JSONL 里看不动。
 * 这里把它们压成一份每天能扫一眼的摘要：交没交出去、挑的什么工具、收没收尾、有没有越权被拒。
 * 判定标准写得刻意保守：样本少于 MIN_SAMPLES 就明说「样本不够」，不拿几行数据下结论。
 */
export const SHADOW_MIN_SAMPLES = 20;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const dayOf = (iso) => {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  return new Date(at).toISOString().slice(0, 10);
};

/**
 * @param {Array<object>} rows agent-task-shadow.jsonl 的每行
 * @param {{ now?: number }} opts
 * @returns {object} 汇总（含 byDay / toolFirst / 收尾率 / 越权被拒次数）
 */
export function summarizeAgentShadow(rows, { now = Date.now() } = {}) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  const byDay = new Map();
  const toolFirst = new Map();
  const statusCount = new Map();
  let shadowCount = 0;
  let usedTool = 0;
  let answeredDirectly = 0;
  let deniedSteps = 0;
  let stepsTotal = 0;
  let withTarget = 0;

  for (const row of list) {
    if (row.shadow === true) shadowCount += 1;
    const day = dayOf(row.at);
    if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
    const steps = Array.isArray(row.steps) ? row.steps : [];
    stepsTotal += steps.length;
    if (steps.length) {
      usedTool += 1;
      const first = String(steps[0]?.tool ?? '').trim() || '(空)';
      toolFirst.set(first, (toolFirst.get(first) ?? 0) + 1);
    }
    if (String(row.status ?? '') === 'done' && steps.length === 0) answeredDirectly += 1;
    deniedSteps += steps.filter((s) => s && s.denied).length;
    statusCount.set(String(row.status ?? ''), (statusCount.get(String(row.status ?? '')) ?? 0) + 1);
    if (String(row.request ?? '').trim()) withTarget += row.intended?.length ? 1 : 0;
  }

  const total = list.length;
  const sortedTools = [...toolFirst.entries()].sort((a, b) => b[1] - a[1]);
  return {
    total,
    shadowShare: total ? shadowCount / total : 0,
    usedTool,
    answeredDirectly,
    usedToolRate: total ? usedTool / total : 0,
    answeredDirectlyRate: total ? answeredDirectly / total : 0,
    deniedSteps,
    avgSteps: total ? stepsTotal / total : 0,
    status: Object.fromEntries([...statusCount.entries()].sort((a, b) => b[1] - a[1])),
    toolFirst: sortedTools.map(([tool, count]) => ({ tool, count })),
    byDay: [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, count]) => ({ day, count })),
    enough: total >= SHADOW_MIN_SAMPLES,
    lastAt: list.length ? String(list[list.length - 1]?.at ?? '') : '',
    requestedSamples: withTarget,
    generatedAt: new Date(now).toISOString(),
  };
}

/** 渲染成一段 markdown（给日志/文件看，不追求排版精美）。 */
export function renderAgentShadowReport(summary) {
  const s = summary ?? {};
  const lines = [];
  lines.push(`# 行动层影子样本 ${String(s.generatedAt ?? '').slice(0, 10)}`);
  lines.push('');
  if (!s.total) {
    lines.push('还没有影子样本。要么 `agent.enabled` 没打开，要么这些天她一次都没把事交出去。');
    lines.push('');
    lines.push('> 打开方式：`~/.dsh/coreecho/config.json` → `agent: { enabled: true, shadow: true }`');
    return `${lines.join('\n')}\n`;
  }
  lines.push(`样本 ${s.total} 条${s.lastAt ? `（最后一条 ${s.lastAt}）` : ''}，平均 ${s.avgSteps.toFixed(1)} 步。`);
  lines.push('');
  lines.push('| 看什么 | 数字 |');
  lines.push('| --- | --- |');
  lines.push(`| 有动手（挑过工具） | ${s.usedTool} 条 · ${(s.usedToolRate * 100).toFixed(0)}% |`);
  lines.push(`| 没动手、直接回答 | ${s.answeredDirectly} 条 · ${(s.answeredDirectlyRate * 100).toFixed(0)}% |`);
  lines.push(`| 越权被拒的步骤 | ${s.deniedSteps} |`);
  lines.push(`| 影子比例 | ${(s.shadowShare * 100).toFixed(0)}% |`);
  lines.push('');
  if (s.toolFirst?.length) {
    lines.push('**第一步挑了哪个工具**');
    for (const row of s.toolFirst) lines.push(`- ${row.tool}：${row.count} 次`);
    lines.push('');
  }
  if (s.status && Object.keys(s.status).length) {
    lines.push(`**收尾情况**：${Object.entries(s.status).map(([k, v]) => `${k || '(空)'} ${v}`).join(' · ')}`);
    lines.push('');
  }
  if (s.byDay?.length) {
    lines.push(`**按天**：${s.byDay.map((d) => `${d.day.slice(5)} ${d.count}`).join(' · ')}`);
    lines.push('');
  }
  if (!s.enough) {
    lines.push(`> 样本还不到 ${SHADOW_MIN_SAMPLES} 条，先别看比例：现在只能当「它确实在动」的证明，不足以判断挑得对不对。`);
    lines.push('');
  }
  return `${lines.join('\n')}`;
}
