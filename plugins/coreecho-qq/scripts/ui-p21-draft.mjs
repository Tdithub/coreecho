/**
 * P2-1/P2-2c 真机探针：配置草稿能不能活过一次 keyed-slot 卸载。
 *
 * 为什么这条必须验（P2-1 存在的唯一理由）：
 *   `main` 是 keyed slot —— 在 coreecho 与 coreecho-qq 两块面板之间跳转时，离开的那块
 *   被**整栏卸载**。拆分前草稿（qq/bili/unified 三份 + touched 集合 + invalidFields +
 *   biliToQqToggle + configStamps）全长在旧 index.js:162-445 的 useState 里，且挂载时
 *   无脑 loadConfig()，所以跳出去再跳回来 = 草稿全丢 + 重读覆盖。P2-1 把草稿搬进模块级
 *   store（coreecho/client-src/store.js）并经 ctx.provide("coreecho.settings") 暴露，
 *   组件只管订阅 —— 卸载不再销毁数据。
 *
 * P2-2c 之后 QQTab 已不在 coreecho 壳里（搬进 coreecho-qq），所以「在 coreecho 的 QQ 子页
 * 打字」这个流程物理上不成立了。承重结论换个方向照样证：
 *   ① 从扩展板块的渠道卡跳进渠道面板，往一个**纯文本**框里打字（不保存）→ 页脚出现「已改 N 处」；
 *   ② 跳回 CoreEcho（渠道面板整栏卸载，壳重新挂载）；
 *   ③ 再跳回渠道面板 → 打进去的字还在、dirty 计数还在。
 *   ②③ 之间渠道面板经历了完整的卸载/重挂载，且它的挂载 effect 里有 loadOverview() 与
 *   「qq === null 才 loadConfig()」的守卫 —— 守卫写坏就会在这里表现为字被冲掉，正是本脚本
 *   要抓的东西。全程不点「保存」，所以打字只进内存草稿，配置文件一个字不会被动。
 *
 * 首版踩的两个坑（都是探针自己的，不是被测代码的）：
 *   · 随便挑第一个 input 会挑到 ListInput 的内层框 —— 它 onBlur 走 parseIdListText，
 *     "p21draftprobe" 被归一成 "21"，于是「字还在」永远假。现在逐候选试、输完回读确认，
 *     不 hold 就还原换下一个。
 *   · 「打开 QQ 详设 →」按钮在**扩展**板块的渠道卡上（平台排版 v3 之前是「平台」板块的
 *     注册表卡），不在别的板块里，所以在别的板块直接找那个按钮 = 点空，跳转根本没发生，
 *     后面的断言全是假的。
 *
 * 判据（P2-2c 起）：两块面板的根节点都带 .qbw-app（主题变量挂在它上面），所以 .qbw-app
 * 不能当「哪块在屏幕上」的判别器。真判别器 = .qbw-side（coreecho 壳独有的纵向板块条）
 * vs .qbw-channel（渠道面板独有）。这套脚手架跨读兄弟 bundle 的类名是刻意的 —— 它证的
 * 正是这条边界（生产代码不这么写）。
 *
 * 收尾点「撤销改动」，不写盘。
 *
 * 运行：node plugins/coreecho-qq/scripts/ui-p21-draft.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9229;
const DSH = process.env.DSH_URL || (await discoverDshBaseUrl()) || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-p21-${Date.now()}`);
const OUT_DIR = path.join(import.meta.dirname, '..', 'docs');
const MARK = 'p21draftprobe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(300); } throw new Error('timeout'); }

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? '✓' : '✗'} ${name}${ok || detail === undefined ? '' : `  [${detail}]`}`); return Boolean(ok); };

fs.mkdirSync(OUT_DIR, { recursive: true });
const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });

// settle 预算一律 60 轮 ×500ms（30s）：冷启动 + 桥接在路上时 /overview 要十几秒
// （PITFALLS #130）。判据全用类名/文本轮询。
const PROBE = `(() => {
  const text = document.body.innerText || '';
  const m = text.match(/已改\\s*(\\d+)\\s*处/);
  return {
    side: !!document.querySelector('.qbw-side'),
    channel: !!document.querySelector('.qbw-channel'),
    boards: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].map(e => (e.innerText||'').trim()),
    subs: [...document.querySelectorAll('.qbw-subnav-item')].map(e => (e.innerText||'').trim() + (e.className.includes('on') ? '*' : '')),
    dirtyCount: m ? Number(m[1]) : 0,
    svcOk: text.includes('已拿到 coreecho.settings 服务'),
    svcBad: text.includes('拿不到 coreecho.settings 服务'),
    pane: !!document.querySelector('.qbw-pane'),
    markSeen: [...document.querySelectorAll('.qbw-channel .qbw-pane input.qbw-input, .qbw-channel .qbw-pane textarea.qbw-textarea')].some(e => e.value === ${JSON.stringify(MARK)}),
    detailBtns: [...document.querySelectorAll('.qbw-app button')].map(e => (e.innerText||'').trim()).filter(t => t.includes('详设')),
  };
})()`;

try {
  await waitJson(`http://127.0.0.1:${PORT}/json/version`);
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let id = 1; const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); return; }
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') consoleErrors.push((m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 300));
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || '').slice(0, 300));
  });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT_DIR, `ui-p21-${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  📷 ${path.relative(process.cwd(), file)}`);
  };
  const settle = async (pred, rounds = 60) => {
    let last = null;
    for (let i = 0; i < rounds; i++) { last = await evaluate(PROBE); if (pred(last)) return last; await sleep(500); }
    return last;
  };
  const clickNav = (label, sel = '.qbw-side .qbw-nav-item', endsWith = true) => evaluate(`(() => {
    const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => {
      const t = (e.innerText||'').trim();
      return ${endsWith ? 't.endsWith' : 't ==='}(${JSON.stringify(label)});
    });
    if (!b) return 'not found'; b.click(); return 'clicked';
  })()`);
  // 进渠道面板：扩展板块的渠道卡上的「打开 QQ 详设 →」（平台排版 v3 之后是全仓唯一入口）
  const goChannel = async (tag) => {
    await clickNav('扩展');
    const r = await settle((s) => (s.detailBtns || []).some((t) => t.includes('QQ')), 40);
    if (!(r?.detailBtns || []).some((t) => t.includes('QQ'))) { check(`${tag} 扩展页找到「打开 QQ 详设 →」按钮`, false, JSON.stringify(r?.detailBtns)); return null; }
    await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('QQ')).find(Boolean); if(b)b.click(); })()`);
    return await settle((s) => s.channel && !s.side, 40);
  };

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH); const [cname, ...crest] = cookie.split('=');
  await send('Network.setCookie', { name: cname, value: crest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH }); await sleep(5000);
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(1200);

  // ── ① 进 CoreEcho，等壳 + 四板块 ──
  await clickNav('CoreEcho', 'button,[role="button"],a,[aria-label],[title]', false);
  const ready = await settle((s) => s.side && (s.boards?.length ?? 0) >= 4);
  check('① CoreEcho 面板就绪（壳 + 四板块）', ready?.side && (ready?.boards?.length ?? 0) >= 4, JSON.stringify(ready?.boards));

  // ── ② 跳进渠道面板 ──
  const inCh = await goChannel('②');
  check('② ★ 整栏切到 coreecho-qq（.qbw-channel 在、.qbw-side 不在）', inCh?.channel && inCh?.side === false, JSON.stringify({ channel: inCh?.channel, side: inCh?.side }));
  check('② 渠道面板拿到了 coreecho.settings 服务', inCh?.svcOk && !inCh?.svcBad, JSON.stringify({ svcOk: inCh?.svcOk, svcBad: inCh?.svcBad }));

  // ── ③ 在渠道面板里找一个「文本不会被归一化」的框打字（不保存）──
  // 逐候选：设值 → 派发 input/change → blur → 等 React 落定 → 回读；不 hold 就还原换下一个。
  const candCount = await evaluate(`document.querySelectorAll('.qbw-channel .qbw-pane input.qbw-input, .qbw-channel .qbw-pane textarea.qbw-textarea').length`);
  let typedAt = -1;
  for (let i = 0; i < Math.min(candCount, 12); i++) {
    const set = await evaluate(`(() => {
      const els = [...document.querySelectorAll('.qbw-channel .qbw-pane input.qbw-input, .qbw-channel .qbw-pane textarea.qbw-textarea')]
        .filter(e => !['checkbox','number','radio','file','password'].includes(e.type));
      const el = els[${i}]; if (!el) return 'gone';
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      el.dataset.p21i = String(${i});
      el.focus(); setter.call(el, ${JSON.stringify(MARK)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
      return 'set:' + els.length;
    })()`);
    if (set === 'gone') break;
    await sleep(350);
    const held = await evaluate(`(() => { const el = document.querySelector('[data-p21-i="${i}"], [data-p21i="${i}"]'); return el ? el.value : 'node-gone'; })()`);
    if (held === MARK) { typedAt = i; break; }
    // 这个框会把文本归一化（ListInput / 数字框之类）→ 还原，换下一个
    await evaluate(`(() => {
      const els = [...document.querySelectorAll('.qbw-channel .qbw-pane input.qbw-input, .qbw-channel .qbw-pane textarea.qbw-textarea')]
        .filter(e => !['checkbox','number','radio','file','password'].includes(e.type));
      const el = els[${i}]; if (!el) return;
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      el.focus(); setter.call(el, ${JSON.stringify('')}); el.dispatchEvent(new Event('input', { bubbles: true })); el.blur();
    })()`);
    await sleep(200);
  }
  check('③ 在渠道面板找到一个纯文本框并打进标记字', typedAt >= 0, `typedAt=${typedAt} candCount=${candCount}`);
  const dirty1 = await settle((s) => s.dirtyCount > 0 && s.markSeen, 20);
  check('③ 页脚出现「已改 N 处」且框里是标记字（dirty 生效）', dirty1?.dirtyCount > 0 && dirty1?.markSeen, JSON.stringify({ dirtyCount: dirty1?.dirtyCount, markSeen: dirty1?.markSeen }));
  await shot('01-dirty-before-jump');

  // ── ④ 跳回 CoreEcho（渠道面板整栏卸载，壳重新挂载）──
  const back = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='跳回 CoreEcho'); if(!b) return 'not found'; b.click(); return 'clicked'; })()`);
  check('④ 渠道面板里有「跳回 CoreEcho」按钮且点得动', back === 'clicked', back);
  const inCore = await settle((s) => s.side && !s.channel && (s.boards?.length ?? 0) >= 4);
  check('④ ★ 回到 CoreEcho，壳与四板块重新挂载（渠道面板已卸载）', inCore?.side && !inCore?.channel && (inCore?.boards?.length ?? 0) >= 4, JSON.stringify(inCore?.boards));
  // 壳的页脚读的是同一份 store → dirty 计数应该还在（这证明 store 没随渠道面板卸载销毁）
  check('④ ★ 壳这边也看到「已改 N 处」（store 是模块级单例，跨面板共享）', inCore?.dirtyCount > 0, `dirtyCount=${inCore?.dirtyCount}`);
  await shot('02-back-to-coreecho');

  // ── ⑤ 再跳回渠道面板：承重断言 ──
  const inCh2 = await goChannel('⑤');
  const after = inCh2 ? await settle((s) => s.channel && s.markSeen, 40) : null;
  console.log('\n=== ⑤ 往返后的草稿状态 ===');
  console.log(JSON.stringify({ markSeen: after?.markSeen, dirtyCount: after?.dirtyCount, svcOk: after?.svcOk }, null, 1));
  check('⑤ ★ 草稿跨 keyed-slot 存活：打的字还在（面板重挂载没被 loadConfig 冲掉）', after?.markSeen, JSON.stringify(after));
  check('⑤ ★ dirty 计数还在（touched 集合没随组件销毁）', (after?.dirtyCount ?? 0) > 0, `dirtyCount=${after?.dirtyCount}`);
  await shot('03-draft-survived');

  // ── 收尾：撤销改动，不写盘 ──
  const reset = await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-channel .qbw-foot button')].find(e=>(e.innerText||'').trim()==='撤销改动'); if(!b) return 'no reset'; b.click(); return 'clicked'; })()`);
  check('收尾 点了「撤销改动」（全程未保存，配置不会落盘）', reset === 'clicked', reset);
  const cleared = await settle((s) => s.dirtyCount === 0, 20);
  check('收尾 dirty 归零（撤销生效，未写盘）', cleared?.dirtyCount === 0, `dirtyCount=${cleared?.dirtyCount}`);

  console.log('\n=== console 错误 / 未捕获异常 ===');
  console.log(consoleErrors.length ? consoleErrors.slice(0, 12).map((s) => '  · ' + s).join('\n') : '  (none)');
  check('⑥ 页面无 console 错误 / 未捕获异常', consoleErrors.length === 0, consoleErrors[0] || '');

} catch (e) {
  check('脚本跑完没抛异常', false, e?.message);
} finally {
  edge.kill();
  // Edge 释放 user-data-dir 有延迟，立刻 rmSync 会 EPERM（真机踩过）；重试后放弃。
  for (let i = 0; i < 6; i++) {
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch { await sleep(700); }
  }
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n=== P2-1 草稿存活结果：${checks.length - failed.length}/${checks.length} ===`);
for (const f of failed) console.log(`  ✗ ${f.name}`);
if (failed.length) process.exitCode = 1;
