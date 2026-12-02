/**
 * 验收：CoreEcho 左侧栏全局面板 + 面板头右上角的铃铛通知流（P8）。
 *
 * 用本机 Edge 的 CDP 打开 DSH Web，点左栏的 CoreEcho 图标进面板，再点开铃铛抽屉，
 * 把导航/头部/抽屉条目/展开详情 dump 出来并截图。只读，不改任何配置。
 *
 * 历史：P7 时通知流是独立面板（.cem-root，panel/MonitorPanel.js）；P8 把设置控制台
 * 搬进同一个面板后，通知流改成 .qbw-bell + .qbw-drawer，MonitorPanel 已删除。
 *
 * 运行：node scripts/ui-panel.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9227;
const DSH = process.env.DSH_URL || await discoverDshBaseUrl() || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-panel-${Date.now()}`);
const OUT = path.join(import.meta.dirname, '..', 'docs', 'ui-panel.png');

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

  // 1. 关掉欢迎/说明弹窗
  console.log('dismiss modal:', await evaluate(`(() => {
    for (const text of ['知道了', '继续']) {
      const b = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').trim() === text);
      if (b) { b.click(); return 'clicked ' + text; }
    }
    return 'no modal';
  })()`));
  await sleep(800);

  // 2. 找左栏的 CoreEcho 图标按钮（sidebar.panellist 渲染出来的那个）
  console.log('panellist:', await evaluate(`(() => {
    const inDialog = (e) => !!e.closest('[role="dialog"]');
    const cands = [...document.querySelectorAll('[aria-label="CoreEcho"],[title="CoreEcho"],button')]
      .filter((e) => !inDialog(e))
      .filter((e) => {
        const t = (e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim();
        return t === 'CoreEcho';
      });
    if (!cands.length) return 'not found';
    const el = cands[0];
    el.click();
    return 'clicked (' + cands.length + ' candidate)';
  })()`));

  // 3. 等面板挂上。两层判据：.qbw-app 是骨架（加载态就有），.qbw-side 要等
  // /config + /overview 回来才渲染 —— 2026-11-29 实测只等后者会 15s 超时假阴性。
  let ready = false;
  for (let attempt = 0; attempt < 30 && !ready; attempt += 1) {
    ready = await evaluate(`!!document.querySelector('.qbw-app')`);
    if (!ready) await sleep(500);
  }
  console.log('panel:', ready ? 'mounted (.qbw-app)' : 'NOT mounted after 15s');
  let shellReady = false;
  for (let attempt = 0; attempt < 30 && !shellReady; attempt += 1) {
    shellReady = await evaluate(`!!document.querySelector('.qbw-app .qbw-side')`);
    if (!shellReady) await sleep(500);
  }
  console.log('shell:', shellReady ? 'config loaded (.qbw-side)' : 'still loading config after 15s');

  // 3a. 面板本体 dump：纵向导航 + 头部标题 + 铃铛徽标
  console.log('panel body:', await evaluate(`(() => {
    const app = document.querySelector('.qbw-app');
    if (!app) return '(no .qbw-app)';
    const q = (sel) => (app.querySelector(sel)?.textContent || '').trim();
    return JSON.stringify({
      nav: [...app.querySelectorAll('.qbw-side .qbw-nav-item')].map((e) => (e.textContent || '').trim() + (e.classList.contains('on') ? '←on' : '')),
      title: q('.qbw-head .qbw-title'),
      sub: q('.qbw-head .qbw-sub'),
      dots: [...app.querySelectorAll('.qbw-dot')].map((e) => (e.textContent || '').trim()),
      bell: !!app.querySelector('.qbw-bell'),
      badge: q('.qbw-bell-badge'),
      foot: q('.qbw-foot'),
    }, null, 1);
  })()`));

  // 3b. 点开铃铛抽屉（通知流从 P7 的独立面板变成头部右上角的抽屉）
  console.log('bell:', await evaluate(`(() => {
    const b = document.querySelector('.qbw-app .qbw-bell');
    if (!b) return 'not found';
    b.click();
    return 'clicked (aria-expanded=' + b.getAttribute('aria-expanded') + ')';
  })()`));
  let drawerReady = false;
  for (let attempt = 0; attempt < 20 && !drawerReady; attempt += 1) {
    drawerReady = await evaluate(`!!document.querySelector('.qbw-drawer')`);
    if (!drawerReady) await sleep(500);
  }
  console.log('drawer:', drawerReady ? 'open (.qbw-drawer)' : 'NOT open after 10s');

  // 3c. 直接打接口，确认数据源本身有内容（抽屉空 = 渲染问题，接口空 = 数据问题）
  console.log('api:', await evaluate(`fetch('/dsh-coreecho/api/gate-events?limit=30&includeAcked=0')
    .then((r) => r.json())
    .then((j) => 'events=' + (j.events ?? []).length + ' keys=' + Object.keys(j).join(','))
    .catch((e) => 'ERR ' + e.message)`));

  // 4. dump 抽屉结构
  console.log('drawer dump:', await evaluate(`(() => {
    const root = document.querySelector('.qbw-drawer');
    if (!root) return '(no .qbw-drawer)';
    const q = (sel) => (root.querySelector(sel)?.textContent || '').trim();
    const items = [...root.querySelectorAll('.qbw-nitem')];
    return JSON.stringify({
      head: q('.qbw-drawer-head'),
      count: items.length,
      empty: !!root.querySelector('.qbw-drawer-empty'),
      first: items.slice(0, 3).map((e) => ({
        tone: e.className.replace('qbw-nitem', '').trim(),
        kind: (e.querySelector('.qbw-ntag')?.textContent || '').trim(),
        msg: (e.querySelector('.qbw-nmsg')?.textContent || '').trim().slice(0, 60),
        time: (e.querySelector('.qbw-ntime')?.textContent || '').trim(),
        open: !!e.querySelector('.qbw-nbody'),
      })),
      buttons: [...root.querySelectorAll('.qbw-nacts button')].map((e) => (e.textContent || '').trim()),
      foot: q('.qbw-drawer-foot'),
    }, null, 1);
  })()`));

  // 5. 展开一条（首条默认会自动展开最新一条，所以挑一条还没展开的）
  console.log('expand:', await evaluate(`(() => {
    const items = [...document.querySelectorAll('.qbw-drawer .qbw-nitem')];
    const closed = items.find((e) => !e.querySelector('.qbw-nbody'));
    if (!closed) return 'all items already expanded';
    const head = closed.querySelector('.qbw-nitem-head');
    if (!head) return 'no item head';
    head.click();
    return 'clicked item head';
  })()`));
  await sleep(600);
  console.log('detail:', await evaluate(`(() => {
    const body = [...document.querySelectorAll('.qbw-drawer .qbw-nitem .qbw-nbody')].pop();
    if (!body) return '(no .qbw-nbody — 展开失败)';
    return JSON.stringify({
      text: (body.textContent || '').trim().slice(0, 400),
      evidence: !!body.querySelector('.qbw-nevi'),
      buttons: [...body.querySelectorAll('.qbw-nacts button')].map((e) => (e.textContent || '').trim()),
    }, null, 1);
  })()`));

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('screenshot:', OUT, fs.statSync(OUT).size);
} finally {
  try { edge.kill(); } catch {}
}
