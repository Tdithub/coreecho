/**
 * report-agent-task-shadow.mjs —— 手动看一眼行动层影子样本。
 *
 *   node scripts/report-agent-task-shadow.mjs            # 当前角色
 *   node scripts/report-agent-task-shadow.mjs --file X   # 指定 JSONL
 *   node scripts/report-agent-task-shadow.mjs --json     # 机器可读
 *
 * 和插件里每日自动任务读的是同一份逻辑（src/agent-shadow-report.js），这里只是把它打印出来。
 */
import fs from 'node:fs';
import path from 'node:path';
import { renderAgentShadowReport, summarizeAgentShadow } from '../src/agent-shadow-report.js';

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] ?? '' : '';
};

async function defaultFile() {
  const { activeMemoryPaths } = await import('../src/character-persona.js');
  const dir = activeMemoryPaths().dir;
  return dir ? path.join(dir, 'agent-task-shadow.jsonl') : '';
}

const file = flag('file') || (await defaultFile());
if (!file || !fs.existsSync(file)) {
  console.log(`还没有影子样本：${file || '(找不到角色记忆目录)'}`);
  console.log('打开方式：~/.dsh/coreecho/config.json → agent: { enabled: true, shadow: true }');
  process.exit(0);
}
const rows = String(fs.readFileSync(file, 'utf8')).split('\n').filter(Boolean).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).filter(Boolean);
const summary = summarizeAgentShadow(rows);
if (argv.includes('--json')) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`样本文件：${file}`);
  console.log(renderAgentShadowReport(summary));
}
