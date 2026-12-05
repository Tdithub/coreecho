// [ops] 一条命令看全貌：桥接模式/模型/心气/今日事件计数/最近错误。
// 用法：node status.mjs [--errors=20]
//
// 2026-12-05 修：原来 CFG 写死 ~/surfcore/config.json（搬家后不存在），脚本第 6 行就 ENOENT 挂掉；
// 失败提示还让去 C:\Users\Muxi\surfcore 起桥接。现在路径/令牌走 runtime-paths.mjs，报错给可执行下一步。
import { repoRoot, readConfig, consoleToken, consolePort } from './runtime-paths.mjs';

const REPO = repoRoot();
const { file: cfgFile, config: cfg, error: cfgError } = readConfig();
if (!cfg) {
  console.error(`[fail] 读不到桥接配置 config.json${cfgError ? `（${cfgError}）` : ''}`);
  console.error(`[hint] 期望在 ${REPO}/config.json；可用 COREECHO_REPO 指向仓库根`);
  process.exit(2);
}

const TOKEN = consoleToken();
if (!TOKEN) {
  console.error('[fail] 没有控制台令牌（/api/* 会 401）');
  console.error(`[hint] 在 ${cfgFile} 里配 consoleToken，或设 COREECHO_CONSOLE_TOKEN`);
  process.exit(2);
}

const PORT = consolePort();
const BASE = `http://127.0.0.1:${PORT}`;
const errLimit = Number((process.argv.find((a) => a.startsWith('--errors')) || '').split('=')[1] || 8);

async function get(p) {
  const r = await fetch(BASE + p, { headers: { 'x-console-token': TOKEN } });
  if (!r.ok) throw new Error(`${p} → HTTP ${r.status}`);
  return r.json();
}

function line(label, value) {
  return `${label.padEnd(12, ' ')} ${value}`;
}

const out = [];
try {
  const st = await get('/api/status');
  const model = await get('/api/dsh/model').catch(() => null);
  const diag = await get('/api/diag?n=200').catch(() => null);
  const mood = await get('/api/mood').catch(() => null);

  out.push(`── 运行状态 ${new Date().toLocaleString('zh-CN')} ──`);
  out.push(line('模式', `${st.mode}  角色=${st.role ?? '-'}  dshReady=${st.dshReady}`));
  out.push(line('SnowLuma', `connected=${st.snowluma?.connected}  accountOnline=${st.snowluma?.accountOnline}`));
  if (model) out.push(line('模型', `${model.provider}/${model.model}  followDefault=${model.followDefault}`));
  if (mood?.mood) out.push(line('心气', `${mood.mood.emotion} ${mood.mood.intensity}/100`));

  if (diag?.summary) {
    const s = diag.summary;
    out.push('');
    out.push('── 自启动以来 ──');
    out.push(line('唤醒', `${s.wake}  次`));
    out.push(line('发送', `${s.send}  次`));
    out.push(line('图片', `${s.media}  条`));
    // 限频只有旧 ops.mjs 计过；现行 src/ops-log.js 没有这条分类，别印 undefined。
    if (Number.isFinite(Number(s.guard))) out.push(line('限频', `${s.guard}  次`));
    out.push(line('轮换', `${s.rollover}  次`));
    out.push(line('错误', `${s.error}  次`));

    const errs = (diag.recent || []).filter((e) => e.evt === 'error').slice(-errLimit);
    if (errs.length) {
      out.push('');
      out.push('── 最近错误 ──');
      for (const e of errs) out.push(`  ${e.clock}  ${e.msg.slice(0, 110)}`);
    }
    const media = (diag.recent || []).filter((e) => e.evt === 'media').slice(-3);
    if (media.length) {
      out.push('');
      out.push('── 最近图片事件 ──');
      for (const e of media) out.push(`  ${e.clock}  ${e.msg.slice(0, 110)}`);
    }
  }
} catch (e) {
  out.push(`桥接没响应（${BASE}）：${e.message}`);
  out.push(`  起它：Start-Process node -ArgumentList "src/bridge.js" -WorkingDirectory ${REPO} -WindowStyle Hidden`);
  process.exitCode = 1;
}

console.log(out.join('\n'));
