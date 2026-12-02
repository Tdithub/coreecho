/**
 * 用本机 Edge 的 CDP 打开 DSH Web，点进「设置 → CoreEcho」，截图。
 * 仅用于本地验收，不修改任何配置。
 *
 * 运行：node scripts/ui-shot.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9225;
// 端口会漂移（PITFALLS #5）：优先 DSH_URL，其次自动发现，最后才用旧默认值。
const DSH = process.env.DSH_URL || await discoverDshBaseUrl() || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-shot-${Date.now()}`);
const OUT = path.join(import.meta.dirname, '..', 'docs', 'ui-shot.png');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitJson(url, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(300);
  }
  throw new Error(`timeout waiting ${url}`);
}

const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank',
], { stdio: 'ignore', windowsHide: true });

try {
  const version = await waitJson(`http://127.0.0.1:${PORT}/json/version`);
  console.log('edge', version.Browser);
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  // headless 默认视口只有 800x600，会把侧边栏挤进 @media(max-width:760px) 的窄屏布局。
  // 用桌面尺寸截图，才看得到真正的「左导航 + 右内容」。
  const vw = Number(process.env.SHOT_WIDTH || 1440);
  const vh = Number(process.env.SHOT_HEIGHT || 900);
  await send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH);
  if (cookie) {
    const [name, ...rest] = cookie.split('=');
    await send('Network.setCookie', { name, value: rest.join('='), domain: '127.0.0.1', path: '/' });
  }
  await send('Page.navigate', { url: DSH });
  await sleep(5000);

  // ── 导航（P8 起）──
  // 设置控制台整体搬进左侧栏全局面板：不再有「Ctrl+Alt+, → 设置 → CoreEcho」这条路，
  // settings.section 里只剩一张跳转卡。验收走真实用户路径：点 sidebar.panellist 的 CoreEcho 图标。
  // 1. 关掉欢迎/说明弹窗
  console.log('dismiss modal:', await evaluate(`(() => {
    for (const text of ['知道了', '继续']) {
      const b = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').trim() === text);
      if (b) { b.click(); return 'clicked ' + text; }
    }
    return 'no modal';
  })()`));
  await sleep(1000);

  // 2. 左栏的 CoreEcho 面板图标（sidebar.panellist 渲染的那个）
  console.log('panellist:', await evaluate(`(() => {
    const inDialog = (e) => !!e.closest('[role="dialog"]');
    const cands = [...document.querySelectorAll('[aria-label="CoreEcho"],[title="CoreEcho"],button')]
      .filter((e) => !inDialog(e))
      .filter((e) => {
        const t = (e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim();
        return t === 'CoreEcho';
      });
    if (!cands.length) return 'not found';
    cands[0].click();
    return 'clicked (' + cands.length + ' candidate)';
  })()`));
  await sleep(1500);

  // 3. 等配置读取完（首次进面板要拉 /dsh-coreecho/api/config，慢的时候好几秒）
  let ready = false;
  for (let attempt = 0; attempt < 30 && !ready; attempt += 1) {
    ready = await evaluate(`(() => !!document.querySelector('.qbw-side') || !/正在读取配置/.test(document.body.innerText))()`);
    if (!ready) await sleep(1000);
  }
  console.log('render:', ready ? 'ready' : 'still loading after 30s');

  // 面板纵向导航：打印板块；子项（有心智/扩展两个板块带胶囊条）在内容区，单独 dump
  console.log('sidebar:', await evaluate(`(() => {
    const side = document.querySelector('.qbw-side');
    if (!side) return '(no .qbw-side — 还在用旧的平铺 tab 行?)';
    const items = [...side.querySelectorAll('.qbw-nav-item')];
    return items.map((e) => (e.textContent || '').trim() + (e.classList.contains('on') ? '  ← on' : '')).join('\\n');
  })()`));

  // 4. 逐个点板块，记录是否切到对应内容（平台排版 v3：心智/记忆/扩展/维护 —— 「平台」已并入「扩展」）
  const boards = ['心智', '记忆', '扩展', '维护'];
  for (const label of boards) {
    const info = await evaluate(`(() => {
      const btn = [...document.querySelectorAll('.qbw-side .qbw-nav-item')].find((e) => (e.textContent || '').trim().endsWith(${JSON.stringify(label)}));
      if (!btn) return 'nav item not found: ' + ${JSON.stringify(label)};
      btn.click();
      return 'clicked';
    })()`);
    if (info !== 'clicked') { console.log('board:', info); continue; }
    await sleep(900);
    const state = await evaluate(`(() => {
      const onNav = document.querySelector('.qbw-side .qbw-nav-item.on');
      const subs = [...document.querySelectorAll('.qbw-subnav-item')].map((e) => (e.textContent || '').trim() + (e.classList.contains('on') ? '←on' : ''));
      const heads = [...document.querySelectorAll('.qbw-body h2,.qbw-body h3')].map((e) => (e.textContent || '').trim()).slice(0, 4);
      const cards = [...document.querySelectorAll('.qbw-body .qbw-card h4')].map((e) => (e.textContent || '').trim());
      const groups = [...document.querySelectorAll('.qbw-body .qbw-group')].map((e) => (e.textContent || '').trim());
      return JSON.stringify({ on: (onNav?.textContent || '').trim(), subs, heads, cards, groups });
    })()`);
    console.log('board', label, '→', state);
  }

  // 停在「扩展」板块，验证功能扩展包落地 + QQ/B站 二级胶囊（渠道详设归扩展包）
  await evaluate(`(() => {
    [...document.querySelectorAll('.qbw-side .qbw-nav-item')].find((e) => (e.textContent || '').trim().endsWith('扩展'))?.click();
  })()`);
  await sleep(1200);
  const extDump = await evaluate(`(() => {
    const groups = [...document.querySelectorAll('.qbw-body .qbw-group')].map((e) => (e.textContent || '').trim());
    const cards = [...document.querySelectorAll('.qbw-body .qbw-card h4')].map((e) => (e.textContent || '').trim());
    const subs = [...document.querySelectorAll('.qbw-subnav-item')].map((e) => (e.textContent || '').trim());
    return JSON.stringify({ groups, cards, subs });
  })()`);
  console.log('extensions board →', extDump);
  await sleep(600);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('screenshot:', OUT, fs.statSync(OUT).size);

  const body = await evaluate('document.body.innerText');
  console.log('body text:', String(body ?? '').slice(0, 2500));
  ws.close();
} finally {
  try { edge.kill(); } catch {}
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}
