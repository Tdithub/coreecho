/**
 * P2-2b 真机探针：跨 bundle 的页签跳转信道，两条分支都要验。
 *
 * 为什么这条必须验（2b 存在的唯一理由）：
 *   QQTab 里有两张指路卡 —— goTab?.("purpose")（QQTab.js:523）与 goTab?.("bili")（:554），
 *   目标页留在 coreecho。QQTab 搬进 coreecho-qq 之后（2c），它点下去的时候 coreecho 的壳
 *   正被 keyed slot **卸载**，裸 setTab 无处可去 → 两张卡变死按钮（§1.7 禁止静默失效）。
 *   2b 把跳转收进 client-src/store.js 的 createNavChannel()：
 *     · 壳挂着 → 信道当场调 liveSetter（attach 注册的 setTab），**不重挂载**（保住滚动/展开态）；
 *     · 壳卸载 → 存 pending 返回 false，等 selectPanel("coreecho") 让壳重挂载时由
 *       useState 初始化器 takePending() 取走。
 *   只做一边各有具体损失，所以两条分支都得有真机证据。
 *
 * 本脚本证的正是这两点：
 *   A 挂载分支（全程在 coreecho 里）：扩展板块渠道卡下方的「去记忆页启停」→ 当场翻到「记忆」板块。
 *     若 liveSetter 没注册成功，这一下会落进 pending 而**页面不动** → 断言失败。
 *   B pending 分支（跨 bundle）：扩展板块的渠道卡「打开 QQ 详设 →」进渠道面板（壳已卸载）→
 *     点「跳去「目的」页」/「跳去「B站」页」→ 壳重挂载并直接落在那个页签。
 *   C 服务可达性：渠道面板里 coreecho.settings 那一行必须是绿的（证明 ctx.get 在**调用点**
 *     取值是对的；装配期取值会因 coreecho 的 apply 先后顺序而假报「拿不到」）。
 *
 * 观察对象改过三次（记下来免得再翻案）：
 *   · 拆分 P3-B：「B站」不再是 coreecho 的二级页（subs 已清空，组件在 coreecho-bili 里），
 *     所以 A 分支不能再拿「当场翻到 B站 子页」当 liveSetter 的见证 —— 那个子页物理上没有了，
 *     换成仍在本壳的**板块级**落点。
 *   · 平台排版 v2（2026-11-30）：「去 X 页改启动开关」两枚指路钮被砍掉（开关就在渠道卡上），
 *     而 tool-deps 整块从平台板块挪进扩展板块 → A 分支的方向反了，那时用的是
 *     扩展板块的「去平台页 →」（ToolDependencies.js:281）。
 *   · 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块整个并入「扩展」，
 *     「去平台页 →」随之砍掉（它指的是同一屏）→ A 分支改用渠道卡下方「本体引擎」那组的
 *     「去记忆页启停」（OverviewTab.js 的 goTab("memory")）。判据一样硬：
 *     liveSetter 没注册时 go() 只存 pending 返回 false，壳不动 → settle 不到。
 *     不用「打开 QQ 详设 →」当 A 的见证，因为它会 openMonitorPanel 跳离壳，B 段就没法在壳里做了。
 *   · B7 的 pending 目标 "bili" 现在落在 moved 回落卡上（groupOf 的 moved 回落把它挂到
 *     扩展板块渲染，index.js:371）。断言因此改成读回落卡文案 + boardsOn 是「扩展」——
 *     它照样证「pending 一次性、目标不是粘着上一次的 purpose」：purpose 在「心智」板块，
 *     真落到 purpose 就不可能看见回落卡。
 *   · B0 前面补一次「跳回 CoreEcho」：A 分支若失败（或它的按钮跳去了渠道面板），脚本会
 *     停在别的 panel 上，后面的 clickNav('扩展') 找不到 .qbw-side 就整段级联假红。
 *     先回壳、等 side，把 B 段的起点钉死。
 *
 * 判据全用文本/类名：子页胶囊的 on 态渲染成 "目的*"/"B站*"，板块 on 态给 boardsOn。
 * 全程不写盘（不点保存、不改字段）。
 *
 * 运行：node plugins/coreecho-qq/scripts/ui-p22b-nav.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9230;
const DSH = process.env.DSH_URL || (await discoverDshBaseUrl()) || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-p22b-${Date.now()}`);
const OUT_DIR = path.join(import.meta.dirname, '..', 'docs');
// 渠道面板自己的唯一标识。P2-2c 起用类名判据：渠道壳的根节点是 .qbw-app.qbw-channel，
// 而 coreecho 壳独有的是 .qbw-side（纵向板块条）。原来靠 innerText 找自测卡文案的做法
// 已经不成立 —— 那张卡从 <details> 里移出来后虽然又能读到了，但折叠/展开会改变可判性，
// 类名不受影响。（这套验收脚手架跨读兄弟 bundle 的类名是刻意的：它证的正是这条边界。）
const CHANNEL_MARK = ".qbw-channel";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(300); } throw new Error('timeout'); }

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? '✓' : '✗'} ${name}${ok || detail === undefined ? '' : `  [${detail}]`}`); return Boolean(ok); };

fs.mkdirSync(OUT_DIR, { recursive: true });
const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });

// settle 预算 60 轮 ×500ms（30s）：冷启动 + 桥接在路上时 /overview 要十几秒（PITFALLS #130）
const PROBE = `(() => {
  const text = document.body.innerText || '';
  const on = document.querySelector('.qbw-side .qbw-nav-item.on');
  return {
    side: !!document.querySelector('.qbw-side'),
    channel: !!document.querySelector('.qbw-channel'),
    boards: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].map(e => (e.innerText||'').trim()),
    boardsOn: on ? (on.innerText||'').trim() : null,
    subs: [...document.querySelectorAll('.qbw-subnav-item')].map(e => (e.innerText||'').trim() + (e.className.includes('on') ? '*' : '')),
    svcOk: text.includes('已拿到 coreecho.settings 服务'),
    svcBad: text.includes('拿不到 coreecho.settings 服务'),
    navMsg: (text.match(/已把「[\\w-]+」交给下次挂载[^\\n]*|壳正挂着，「[\\w-]+」被当场翻页[^\\n]*/) || [null])[0],
    movedCard: text.includes('详细设置已搬进独立插件'),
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
    const file = path.join(OUT_DIR, `ui-p22b-${name}.png`);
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
  // 按精确文本点按钮。作用域 .qbw-app 在 P2-2c 之后同时命中 coreecho 壳与渠道面板
  // （两边根节点都带这个类名，主题变量挂在 .qbw-app 上），对本脚本的用法反而更准。
  const clickBtn = (label, scope = '.qbw-app') => evaluate(`(() => {
    const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(e => (e.innerText||'').trim() === ${JSON.stringify(label)});
    if (!b) return 'not found'; b.click(); return 'clicked';
  })()`);

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH); const [cname, ...crest] = cookie.split('=');
  await send('Network.setCookie', { name: cname, value: crest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH }); await sleep(5000);
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(1200);

  // ── 进 CoreEcho，等壳 + 四板块 ──
  await clickNav('CoreEcho', 'button,[role="button"],a,[aria-label],[title]', false);
  const ready = await settle((s) => s.side && (s.boards?.length ?? 0) >= 4);
  check('① CoreEcho 面板就绪（壳 + 四板块）', ready?.side && (ready?.boards?.length ?? 0) >= 4, JSON.stringify(ready?.boards));

  // ── A 挂载分支：壳挂着时，跳转请求要走 liveSetter 当场翻页 ──
  // 平台排版 v3（2026-11-30，用户 m05130）之后「平台」板块不存在了，A 分支原来的观察对象
  // 「去平台页 →」也被砍掉（它指的是同一屏）。改用渠道卡下方「本体引擎」那组的「去记忆页启停」
  // （OverviewTab.js 的 goTab("memory")）：它同样是本壳内的板块级落点，所以判据一样硬 ——
  // liveSetter 没注册时 go() 只存 pending 返回 false，壳不动 → settle 不到。
  // 不用「打开 QQ 详设 →」当 A 的见证：它先 openMonitorPanel 会跳离壳，B 段就没法在壳里做了。
  await clickNav('扩展');
  const onExt = await settle((s) => (s.boardsOn || '').startsWith('扩展'), 40);
  check('A0 落在扩展板块（渠道卡在这一节）', (onExt?.boardsOn || '').startsWith('扩展'), JSON.stringify({ on: onExt?.boardsOn }));
  const btnA = await clickBtn('去记忆页启停');
  check('A1 壳内找到「去记忆页启停」按钮（本体引擎卡）', btnA === 'clicked', btnA);
  // 关键判据：壳挂着 → 信道走 liveSetter，**页面当场动**。若 liveSetter 没注册，
  // go() 会存 pending 返回 false 而页面纹丝不动 → 这里 settle 不到就失败。
  const flipped = await settle((s) => (s.boardsOn || '').startsWith('记忆'), 20);
  check('A2 ★ 挂载分支：当场翻页到「记忆」板块（liveSetter 生效，没走 pending）', (flipped?.boardsOn || '').startsWith('记忆'), JSON.stringify({ subs: flipped?.subs, on: flipped?.boardsOn }));
  await shot('01-mounted-branch');

  // ── B pending 分支：跳到渠道面板（壳卸载）再跳回来 ──
  // A 之后先钉死起点：确认还在壳里。不确认的话，A 万一跳出去了，下面 clickNav('扩展')
  // 找不到 .qbw-side 就是空点 → B0 级联假红（P3-B 第一轮真机就是这么红的）。
  const stillIn = await settle((s) => s.side, 20);
  check('B-0 ★ A 分支之后仍在 CoreEcho 壳里（.qbw-side 在、渠道面板没挂着）', stillIn?.side && !stillIn?.channel, JSON.stringify({ side: stillIn?.side, channel: stillIn?.channel, on: stillIn?.boardsOn }));
  await clickNav('扩展');
  const btnReady = await settle((s) => (s.detailBtns || []).some((t) => t.includes('QQ')), 40);
  check('B0 扩展板块的渠道卡有「打开 QQ 详设 →」按钮（全仓唯一入口）', (btnReady?.detailBtns || []).some((t) => t.includes('QQ')), JSON.stringify(btnReady?.detailBtns));
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('QQ')).find(Boolean); if(b)b.click(); })()`);
  const inChannel = await settle((s) => s.channel && !s.side, 40);
  check('B1 ★ 整栏切到 coreecho-qq，coreecho 壳已卸载（.qbw-side 不在）', inChannel?.channel && inChannel?.side === false, JSON.stringify({ channel: inChannel?.channel, side: inChannel?.side }));
  check('B2 ★ 调用点取服务成立：渠道面板里 coreecho.settings 那行是绿的', inChannel?.svcOk && !inChannel?.svcBad, JSON.stringify({ svcOk: inChannel?.svcOk, svcBad: inChannel?.svcBad }));
  await shot('02-channel-panel');

  // 跳去「目的」：壳没挂 → 必走 pending；selectPanel 让壳重挂载 → 初始化器取走
  const clickChBtn = (label) => evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => (e.innerText||'').trim() === ${JSON.stringify(label)});
    if (!b) return 'not found'; b.click(); return 'clicked';
  })()`);
  const c1 = await clickChBtn('跳去「目的」页');
  check('B3 渠道面板有「跳去「目的」页」按钮并按下', c1 === 'clicked', c1);
  const backPurpose = await settle((s) => s.side && s.subs.some((t) => t.startsWith('目的*')), 40);
  check('B4 ★ pending 分支：壳重挂载后直接落在「目的」子页', backPurpose?.side && backPurpose?.subs?.some((t) => t.startsWith('目的*')), JSON.stringify({ side: backPurpose?.side, subs: backPurpose?.subs, on: backPurpose?.boardsOn }));
  await shot('03-pending-purpose');

  // 再来一次（跳 B站）：证明 pending 是一次性的、不会粘在上一次的目标上。
  // 坑（上一版踩过）：「打开 QQ 详设 →」在**扩展**板块的渠道卡上（平台排版 v3 之后「平台」
  // 板块不存在了），而 B4 之后人落在「心智」板块的目的子页 —— 直接找那个按钮 = 点空，
  // 跳转根本没发生，后面断言全假。所以先回扩展板块、等按钮出现，再点。
  const goChannelAgain = async (tag) => {
    await clickNav('扩展');
    const ready2 = await settle((s) => (s.detailBtns || []).some((t) => t.includes('QQ')), 40);
    if (!ready2?.detailBtns?.some((t) => t.includes('QQ'))) { check(`${tag} 回扩展板块找到详设按钮`, false, JSON.stringify(ready2?.detailBtns)); return false; }
    await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('QQ')).find(Boolean); if(b)b.click(); })()`);
    const in2 = await settle((s) => s.channel && !s.side, 40);
    return Boolean(in2?.channel && in2?.side === false);
  };
  check('B5 第二次进渠道面板（壳再次卸载）', await goChannelAgain('B5'));
  const c2 = await clickChBtn('跳去「B站」页');
  check('B6 按下「跳去「B站」页」', c2 === 'clicked', c2);
  // P3-B 起 "bili" 是 moved 页签（组件在 coreecho-bili）：壳重挂载后 groupOf 的 moved 回落
  // 把它挂到「扩展」板块渲染回落卡（index.js:371 + renderMoved）。所以落点的见证是
  // 「回落卡在 + boardsOn 是扩展」，不是子页胶囊。照样能证 pending 一次性：
  // 上一次的目标 purpose 属于「心智」板块，真粘着它就不可能看见这张卡、boardsOn 也不会是扩展。
  const backBili = await settle((s) => s.side && s.movedCard && (s.boardsOn || '').startsWith('扩展'), 40);
  check('B7 ★ pending 可重复且目标正确：落在「B站」的 moved 回落卡（不是粘着上一次的 purpose）',
    Boolean(backBili?.side && backBili?.movedCard && (backBili?.boardsOn || '').startsWith('扩展')),
    JSON.stringify({ movedCard: backBili?.movedCard, on: backBili?.boardsOn, subs: backBili?.subs }));
  await shot('04-pending-bili-moved');

  // ── C 服务面：渠道面板自己的锚点与服务行（静态判据）──
  // navMsg 是瞬态：点下去就 selectPanel 离开本面板了，回来读不到，所以这里只读类名与服务行。
  const okAgain = await goChannelAgain('C');
  const inChannel3 = okAgain ? await settle((s) => s.channel, 20) : null;
  console.log('\n=== 渠道面板信道自测状态 ===');
  console.log(JSON.stringify({ channel: inChannel3?.channel, svcOk: inChannel3?.svcOk, svcBad: inChannel3?.svcBad }, null, 1));
  check('C1 渠道面板锚点与服务行在（第三次进出仍稳定，面板可反复挂载）', Boolean(inChannel3?.channel) && Boolean(inChannel3?.svcOk), JSON.stringify({ channel: inChannel3?.channel, svcOk: inChannel3?.svcOk }));

  console.log('\n=== console 错误 / 未捕获异常 ===');
  console.log(consoleErrors.length ? consoleErrors.slice(0, 12).map((s) => '  · ' + s).join('\n') : '  (none)');
  check('D1 页面无 console 错误 / 未捕获异常', consoleErrors.length === 0, consoleErrors[0] || '');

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
console.log(`\n=== P2-2b 跳转信道结果：${checks.length - failed.length}/${checks.length} ===`);
for (const f of failed) console.log(`  ✗ ${f.name}`);
if (failed.length) process.exitCode = 1;
