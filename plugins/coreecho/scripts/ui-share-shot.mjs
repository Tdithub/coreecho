/**
 * 截一张「定时分享视频到群（B站 → QQ）」的图，用来验收 PITFALLS #21。
 *
 * 为什么单独一个脚本：ui-tabs.mjs 每页只截首屏，分享段在管理员卡/今天用量卡下面，
 * 首屏经常看不到；这里直接按标题滚过去，顺便断言它在新版 client.js 里真的存在。
 *
 * P8 后导航链：设置弹窗里只剩跳转卡，控制台在 main 全局面板 —— 这里改成
 * 点左侧栏 CoreEcho 图标 → 扩展板块 → B站 子页（分享组就在 B站 页中部）。
 *
 * 运行：node plugins/coreecho/scripts/ui-share-shot.mjs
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
const PROFILE = path.join(os.tmpdir(), `dsh-ui-share-${Date.now()}`);
const OUT = path.join(import.meta.dirname, '..', 'docs', 'ui-share-section.png');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url); if (r.ok) return r.json(); } catch {}
    await sleep(300);
  }
  throw new Error('timeout');
}

const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore', windowsHide: true });

try {
  await waitJson(`http://127.0.0.1:${PORT}/json/version`);
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = id++;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH);
  const [name, ...rest] = cookie.split('=');
  await send('Network.setCookie', { name, value: rest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH });
  await sleep(5000);

  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>['知道了','继续'].includes((e.innerText||'').trim())); if(b)b.click(); })()`);
  await sleep(1000);
  // P8 链：点左侧栏面板图标（排除设置弹窗里的跳转卡按钮），等面板挂载。
  const icon = await evaluate(`(() => {
    const cands=[...document.querySelectorAll('[aria-label="CoreEcho"],[title="CoreEcho"],button')]
      .filter(e=>!e.closest('[role="dialog"]'))
      .filter(e=>((e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||'').trim())==='CoreEcho');
    if(!cands.length) return 'not found';
    cands[0].click(); return 'clicked';
  })()`);
  console.log('panellist:', icon);
  // 预算：重载 bundle 后第一轮冷启动实测能超 15s（ui-tabs 同款问题，那边已放 30s）。
  for (let i = 0; i < 60; i++) { if (await evaluate(`!!document.querySelector('.qbw-app .qbw-side')`)) break; await sleep(500); }
  const board = await evaluate(`(() => {
    const b=[...document.querySelectorAll('.qbw-side .qbw-nav-item')].find(e=>(e.innerText||'').trim().endsWith('扩展'));
    if(!b) return 'not found';
    if(!b.classList.contains('on')) b.click();
    return 'clicked';
  })()`);
  console.log('扩展 board:', board);
  await sleep(1000);
  const tabClicked = await evaluate(`(() => {
    const b=[...document.querySelectorAll('.qbw-subnav-item')].find(e=>(e.innerText||'').trim()==='B站');
    if(!b) return 'not found';
    b.click(); return 'clicked';
  })()`);
  console.log('B站 sub:', tabClicked);
  await sleep(1500);

  const resources = await evaluate(`JSON.stringify(performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /coreecho|plugin/i.test(n)).slice(0, 20))`);
  console.log('plugin resources:', resources);
  const title = '定时分享视频到群（B站 → QQ）';
  const hasOld = await evaluate(`document.body.innerText.includes('B站 → QQ 自动分享')`);
  console.log('页面里还有旧标题「B站 → QQ 自动分享」:', hasOld);
  const found = await evaluate(`(() => {
    const wanted=${JSON.stringify(title)};
    const all=[...document.querySelectorAll('*')].filter((e) => (e.textContent||'').includes(wanted));
    all.sort((a,b) => a.textContent.length - b.textContent.length);
    const el=all[0];
    if(!el) return 'not found';
    // 设置弹窗有内部滚动容器，scrollIntoView 不一定带走它；手动把祖先的 scrollTop 推到位。
    const notes=[];
    let node=el;
    while(node && node!==document.body){
      if(node.scrollHeight>node.clientHeight+2){
        const delta=(el.getBoundingClientRect().top - node.getBoundingClientRect().top) - 12;
        node.scrollTop = Math.max(0, node.scrollTop + delta);
        notes.push((node.className||node.tagName)+':'+Math.round(node.scrollTop));
      }
      node=node.parentElement;
    }
    return 'found top='+Math.round(el.getBoundingClientRect().top)+' ancestors='+notes.join('|');
  })()`);
  console.log('share section:', found);
  await sleep(800);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('saved:', OUT, fs.statSync(OUT).size);
  if (!String(found).startsWith('found')) process.exitCode = 1;
  ws.close();
} finally {
  try { edge.kill(); } catch {}
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}
