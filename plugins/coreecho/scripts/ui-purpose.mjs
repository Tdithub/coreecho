/**
 * 目的栏目的本地验收截图（只读，不改配置）。
 *
 * 运行：node plugins/coreecho/scripts/ui-purpose.mjs
 * 输出：plugins/coreecho/docs/ui-purpose.png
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
const PROFILE = path.join(os.tmpdir(), `dsh-ui-purpose-${Date.now()}`);
const OUT_DIR = path.join(import.meta.dirname, '..', 'docs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitJson(url, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(300);
  }
  throw new Error('timeout ' + url);
}

const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });
try {
  await waitJson(`http://127.0.0.1:${PORT}/json/version`);
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 1;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push((msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(String(msg.params?.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const i = id++;
    pending.set(i, { resolve, reject });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH);
  if (!cookie) throw new Error('拿不到 DSH 会话 Cookie（DSH 是否在跑？）');
  const [name, ...rest] = cookie.split('=');
  await send('Network.setCookie', { name, value: rest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH });
  await sleep(5000);

  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(800);
  // P8 起：设置控制台在左侧栏全局面板里，settings.section 只剩跳转卡 —— 走面板图标进入。
  const icon = await evaluate(`(() => {
    const inDialog = (e) => !!e.closest('[role="dialog"]');
    const cands = [...document.querySelectorAll('[aria-label="CoreEcho"],[title="CoreEcho"],button')]
      .filter((e) => !inDialog(e))
      .filter((e) => ((e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim() === 'CoreEcho'));
    if (!cands.length) return 'not found';
    cands[0].click(); return 'clicked';
  })()`);
  console.log('panellist', icon);
  // 面板挂载要等配置与状态两个请求（重载 bundle 后的第一轮尤其慢）；原来只 sleep(2500)
  // 就去找板块，冷启动必然「board not found」——和 ui-tabs 同款教训，两层判据 + 30s 预算。
  for (let i = 0; i < 60; i++) { if (await evaluate(`!!document.querySelector('.qbw-app')`)) break; await sleep(500); }
  for (let i = 0; i < 60; i++) { if (await evaluate(`!!document.querySelector('.qbw-app .qbw-side')`)) break; await sleep(500); }

  const clickTab = async (label) => {
    // IA v5：目的页在「心智」板块下的二级胶囊条（.qbw-subnav-item），先激活板块再点。
    const clicked = await evaluate(`(() => {
      const board=[...document.querySelectorAll('.qbw-side .qbw-nav-item')].find(e=>(e.innerText||'').trim().endsWith('心智'));
      if (board && !board.classList.contains('on')) board.click();
      return !!board;
    })()`);
    if (!clicked) return 'board not found';
    await sleep(700);
    const sub = await evaluate(`(() => {
      const b=[...document.querySelectorAll('.qbw-subnav-item')].find(e=>(e.innerText||'').trim()===${JSON.stringify(label)});
      if(!b) return 'not found';
      b.click(); return 'clicked';
    })()`);
    await sleep(1400);
    return sub;
  };
  const shot = async (file) => {
    const data = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(data.data, 'base64'));
    return fs.statSync(file).size;
  };

  console.log('purpose tab', await clickTab('目的'));
  const purposeCheck = await evaluate(`(() => {
    const text = document.body.innerText;
    return {
      purposeCard: text.includes('主动找主人 · 目的机制'),
      noCarrier: !text.includes('触发载体') && !text.includes('桌宠气泡 / 语音'),
      noPetChat: !text.includes('桌宠对话'),
      errors: [...document.querySelectorAll('.qbw-err')].map(e => e.innerText).slice(0, 3),
    };
  })()`);
  console.log('purpose-check', JSON.stringify(purposeCheck));
  console.log('ui-purpose.png', await shot(path.join(OUT_DIR, 'ui-purpose.png')));

  console.log('console-errors', JSON.stringify(consoleErrors.slice(0, 8)));
  if (!purposeCheck.purposeCard || !purposeCheck.noCarrier || !purposeCheck.noPetChat) {
    console.error('FAIL: 目的栏目没有渲染出预期内容（载体只剩 QQ，不应有桌宠入口）');
    process.exitCode = 1;
  }
} finally {
  try { edge.kill(); } catch {}
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}
