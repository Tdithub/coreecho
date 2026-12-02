/**
 * P3-B 真机验收：B站 渠道详设面板（coreecho-bili）逐卡断言 + 截图。
 *
 * 这份脚本是从 coreecho 的 ui-tabs.mjs :334-401 整块下沉过来的 —— BiliTab 已于 P3-B
 * 搬进独立 bundle，那些断言（B站 启动卡 / 账号卡 / 观看历史 / 定时分享组 / 作息窗口组 /
 * 高级设置里的鱼群状态·点赞历史·口味权重·凭据·待审核）问的都是**渠道面板**的内容，
 * 留在 coreecho 的脚本里只会整块变红。ui-tabs.mjs 那边只换边界断言：扩展胶囊里不再有
 * 「B站」、平台注册表卡上有「打开 B站 详设 →」按钮。
 *
 * 判据（P2-2c 起，P3-B 沿用）：两块面板的根节点都带 .qbw-app（主题变量挂在它上面），
 * 所以 .qbw-app 不能当「哪块在屏幕上」的判别器。真判别器 = .qbw-side（coreecho 壳独有
 * 的纵向板块条）vs .qbw-channel（渠道面板独有）。本面板不画板块条、也不画二级胶囊。
 * main 是 keyed slot，任一时刻 DOM 里只有一块面板 → .qbw-body 这类全局选择器不会串台。
 *
 * 与 QQ 面板的差异：B站 没有 AreaModalCard 触发的弹窗（鱼群状态是 AdvancedSettings 里的
 * 普通卡，不是点开弹窗），所以本脚本不测 inModal，只 openAdvanced 后查文本。
 *
 * 全程只读：绝不点「保存并生效」「仅保存」「一键启动」「立即分享一次」「写入凭据」
 * 「发」「删」，也不点扫码。打字类断言不在这里。
 *
 * 运行：node plugins/coreecho-bili/scripts/ui-bili-panel.mjs
 * 输出：plugins/coreecho-bili/docs/ui-bili-<step>.png
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9232;
// 端口会漂移（PITFALLS #5）：优先 DSH_URL，其次自动发现，最后才用旧默认值。
const DSH = process.env.DSH_URL || (await discoverDshBaseUrl()) || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-bilipanel-${Date.now()}`);
const OUT_DIR = path.join(import.meta.dirname, '..', 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(300); } throw new Error('timeout'); }

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? '✓' : '✗'} ${name}${ok || detail === undefined ? '' : `  [${detail}]`}`); return Boolean(ok) };

fs.mkdirSync(OUT_DIR, { recursive: true });
const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });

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
  const shot = async (name, beyond = false) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: beyond });
    const file = path.join(OUT_DIR, `ui-bili-${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  📷 ${path.relative(process.cwd(), file)} (${fs.statSync(file).size}B)`);
    return fs.statSync(file).size;
  };

  // ── 探针：一次拿全判据需要的形状 ──
  const PROBE = `(() => {
    const body = document.querySelector('.qbw-channel .qbw-body');
    return {
      channel: !!document.querySelector('.qbw-channel'),
      side: !!document.querySelector('.qbw-side'),
      pane: !!document.querySelector('.qbw-channel .qbw-pane'),
      svcOk: (document.querySelector('.qbw-channel .qbw-body')?.innerText||'').includes('已拿到 coreecho.settings 服务'),
      svcBad: (document.querySelector('.qbw-channel .qbw-body')?.innerText||'').includes('拿不到 coreecho.settings 服务'),
      title: (document.querySelector('.qbw-channel .qbw-title')?.innerText||'').trim(),
      h4s: [...document.querySelectorAll('.qbw-channel .qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]),
      // 管理员卡标题是 .qbw-admin-title（不是 h4）—— 与 QQ 面板同源（kit/shared-cards.js）。
      adminTitles: [...document.querySelectorAll('.qbw-channel .qbw-body .qbw-admin-title')].map(e=>(e.innerText||'').trim().split('\\n')[0]),
      groups: [...document.querySelectorAll('.qbw-channel .qbw-body .qbw-group')].map(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'')),
      bodyText: body ? (body.innerText||'') : '',
      dirtyCount: ((document.querySelector('.qbw-channel .qbw-body')?.innerText||'').match(/已改\\s*(\\d+)\\s*处/) || [])[1] || null,
      detailBtns: [...document.querySelectorAll('.qbw-app button')].map(e=>(e.innerText||'').trim()).filter(t=>t.includes('详设')),
      boards: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].map(e=>(e.innerText||'').trim()),
      boardsOn: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].filter(e=>e.classList.contains('on')).map(e=>(e.innerText||'').trim()).join('/'),
      // 头部状态胶囊（2026-11-30 用户 m04859：点了要跳到对应页）
      dots: [...document.querySelectorAll('.qbw-channel .qbw-dots .qbw-dot')].map(e=>({ tag: e.tagName, text: (e.textContent||'').trim(), title: e.getAttribute('title')||'', link: e.classList.contains('qbw-dot-link') })),
      subs: [...document.querySelectorAll('.qbw-subnav-item')].map(e=>(e.innerText||'').trim()),
    };
  })()`;
  // settle 预算一律 60 轮 ×500ms（30s）：重载 bundle 后的冷启动 + 桥接在路上时
  // /overview 要十几秒（PITFALLS #130）。判据全用类名/文本轮询，不看单次快照。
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
    if (!b) return 'not found'; if (!b.classList.contains('on')) b.click(); return 'clicked';
  })()`);
  const toTop = async () => { await evaluate(`(() => { const el=document.querySelector('.qbw-channel .qbw-body'); if(el){el.scrollTop=0;} window.scrollTo(0,0); })()`); await sleep(300); };
  const scrollToH4 = async (kw) => await evaluate(`(() => {
    const el=[...document.querySelectorAll('.qbw-channel .qbw-body h4')].find(e=>(e.innerText||'').includes(${JSON.stringify(kw)}));
    if(!el) return 'no-card';
    let sc=el.parentElement;
    while(sc){ const cs=getComputedStyle(sc); if(/(auto|scroll)/.test(cs.overflowY)&&sc.scrollHeight>sc.clientHeight+2) break; sc=sc.parentElement; }
    if(sc){ sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24; return 'scrolled'; }
    el.scrollIntoView({ block: 'center' }); return 'into-view';
  })()`);
  const scrollToGroup = async (kw) => await evaluate(`(() => {
    const el=[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-group')].find(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'').startsWith(${JSON.stringify(kw)}));
    if(!el) return 'no-group';
    let sc=el.parentElement;
    while(sc){ const cs=getComputedStyle(sc); if(/(auto|scroll)/.test(cs.overflowY)&&sc.scrollHeight>sc.clientHeight+2) break; sc=sc.parentElement; }
    if(sc){ sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24; return 'scrolled'; }
    el.scrollIntoView({ block: 'center' }); return 'into-view';
  })()`);
  // 折叠组展开（组头文本随开合变 ▾/▸，别把符号写进匹配 —— 老脚本把 '▸高级设置' 当字面量，
  // 组开着就永远匹配不上）。
  const openAdvanced = async () => {
    const r = await evaluate(`(() => {
      const g=[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-group')].find(e=>{
        const t=(e.innerText||'').replace(/[\\s▸▾]/g,'');
        return t.startsWith('高级设置');
      });
      if(!g) return 'already-open-or-missing';
      g.click(); return 'opened';
    })()`);
    await sleep(700);
    return r;
  };
  const closeModal = async () => {
    for (let i = 0; i < 8; i++) {
      const open = await evaluate(`(() => {
        const ms=document.querySelectorAll('.qbw-modal-backdrop');
        if(!ms.length) return false;
        const m=ms[ms.length-1];
        const c=[...(m.querySelector('.qbw-modal')?.querySelectorAll('button')||[])].find(e=>(e.innerText||'').trim()==='取消');
        if(c) c.click(); else m.dispatchEvent(new MouseEvent('click',{bubbles:true}));
        return true;
      })()`);
      if (!open) return true;
      await sleep(300);
    }
    return !(await evaluate(`!!document.querySelector('.qbw-modal-backdrop')`));
  };
  const ensureNoModal = async (where) => {
    const stuck = await evaluate(`!!document.querySelector('.qbw-modal-backdrop')`);
    if (!stuck) return true;
    const ok = await closeModal();
    console.log(`WARN ${where}: 弹窗残留，已清场=${ok}`);
    return ok;
  };

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH); const [cname, ...crest] = cookie.split('=');
  await send('Network.setCookie', { name: cname, value: crest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH }); await sleep(5000);
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(1200);

  // ── ① 进 CoreEcho，等扩展板块的渠道卡详设按钮 ──
  // 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入「扩展」，B站 渠道卡是扩展
  // 板块的第一节，它上面那枚「打开 B站 详设 →」现在是全仓唯一的详设入口。
  await clickNav('CoreEcho', 'button,[role="button"],a,[aria-label],[title]', false);
  const ready = await settle((s) => s.side && (s.boards?.length ?? 0) >= 4);
  check('① CoreEcho 面板就绪（壳 + 四板块）', ready?.side && (ready?.boards?.length ?? 0) >= 4, JSON.stringify(ready?.boards));
  await clickNav('扩展');
  const onPlat = await settle((s) => (s.detailBtns || []).some((t) => t.includes('B站')), 40);
  check('① 扩展板块的渠道卡有「打开 B站 详设 →」按钮（全仓唯一入口）', (onPlat?.detailBtns || []).some((t) => t.includes('B站')), JSON.stringify(onPlat?.detailBtns));

  // ── ② 跳进渠道面板 ──
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('B站')).find(Boolean); if(b)b.click(); })()`);
  const inCh = await settle((s) => s.channel && !s.side && s.pane);
  check('② ★ 整栏切到 coreecho-bili（.qbw-channel 在、.qbw-side 不在、页签已挂）', inCh?.channel && inCh?.side === false && inCh?.pane, JSON.stringify({ channel: inCh?.channel, side: inCh?.side, pane: inCh?.pane }));
  check('② 面板标题是「B站 渠道详设」', inCh?.title === 'B站 渠道详设', inCh?.title);
  check('② 拿到了 coreecho.settings 服务（草稿与 CoreEcho 共享）', inCh?.svcOk && !inCh?.svcBad, JSON.stringify({ svcOk: inCh?.svcOk, svcBad: inCh?.svcBad }));
  check('② 渠道面板不画板块条、也不画二级胶囊（只有一个页签）', !inCh?.side && (inCh?.subs || []).length === 0, JSON.stringify(inCh?.subs));

  // ── ②′ 头部状态胶囊点击跳转（2026-11-30，用户 m04859「点击可以快速跳到对应页」）──
  // 砍链一刀（2026-12-01）：原三枚里的「B站」胶囊随同步通道删除（它读 overview.bili，
  // 那个字段已没了）→ 现在只剩两枚：「生物钟」可点，版本号不可点。
  // 生物钟的启停与 B站 启动开关在 CoreEcho 的 B站 渠道卡上（平台排版 v3 之后那张卡在
  // 「扩展」板块第一节；本页只有作息参数），所以只有它该可点。
  const dots = inCh?.dots || [];
  const schedDot = dots.find((d) => d.text.startsWith('生物钟'));
  const biliDot = dots.find((d) => d.text.startsWith('B站'));
  const verDot = dots.find((d) => d.text.startsWith('v'));
  check('②′ 胶囊只剩两枚（「B站」已随同步通道删除）', dots.length === 2 && !biliDot,
    JSON.stringify(dots.map((d) => d.text)));
  check('②′ 生物钟胶囊是可点的 <button>（.qbw-dot-link）',
    schedDot?.tag === 'BUTTON' && schedDot?.link === true, JSON.stringify(schedDot));
  check('②′ 生物钟胶囊 title 写明跳到哪', (schedDot?.title || '').includes('扩展'), schedDot?.title);
  check('②′ 版本号保持不可点（还是 span）',
    verDot?.tag === 'SPAN' && !verDot?.link, JSON.stringify(verDot));
  await shot('dots');
  const dotClicked = await evaluate(`(() => {
    const d=[...document.querySelectorAll('.qbw-channel .qbw-dots .qbw-dot')].find(e=>(e.textContent||'').trim().startsWith('生物钟'));
    if(!d) return 'not found'; d.click(); return 'clicked';
  })()`);
  check('②′ 生物钟胶囊点得动', dotClicked === 'clicked', dotClicked);
  const backFromDot = await settle((s) => s.side && !s.channel && (s.boardsOn || '').startsWith('扩展'));
  check('②′ ★ 点胶囊整栏跳回 CoreEcho 并落在「扩展」板块（渠道卡在这一节）',
    backFromDot?.side && !backFromDot?.channel && (backFromDot?.boardsOn || '').startsWith('扩展'),
    JSON.stringify({ side: backFromDot?.side, channel: backFromDot?.channel, boardsOn: backFromDot?.boardsOn }));
  await shot('dot-landed');
  // 回到渠道面板，后面几段都在渠道页里跑
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('B站')).find(Boolean); if(b)b.click(); })()`);
  const reCh = await settle((s) => s.channel && !s.side && s.pane);
  check('②′ 跳回后能再进渠道面板（跳转是双向可用的）', reCh?.channel && !reCh?.side, JSON.stringify({ channel: reCh?.channel, side: reCh?.side }));

  // ── ③ 顶层卡（原 ui-tabs :336-352 的 biliAssert，整块搬到这里）──
  const biliAssert = {
    startCard: inCh.h4s.some((t) => t === 'B站 启动'),
    startSwitch: inCh.bodyText.includes('是否启动'),
    account: inCh.h4s.some((t) => t === 'B站 账号'),
    watch: inCh.h4s.some((t) => t === '观看历史'),
    shareGroup: inCh.groups.some((t) => t.startsWith('定时分享视频到群')),
    windows: inCh.groups.some((t) => t.startsWith('作息窗口')),
    admin: inCh.adminTitles.some((t) => t.includes('管理员')),
  };
  check('B站：「B站 启动」卡 + 是否启动开关', biliAssert.startCard && biliAssert.startSwitch, JSON.stringify(inCh.h4s.slice(0, 12)));
  check('B站：账号卡在', biliAssert.account);
  check('B站：观看历史卡在（2026-11-25 并入）', biliAssert.watch);
  check('B站：定时分享组在', biliAssert.shareGroup, JSON.stringify(inCh.groups.slice(0, 8)));
  check('B站：作息窗口组在', biliAssert.windows);
  check('B站：管理员卡在本面板（P3-B 起渠道详设归渠道）', biliAssert.admin, JSON.stringify(inCh.adminTitles));
  await toTop();
  await shot('panel');
  await scrollToGroup('定时分享视频到群');
  await sleep(500);
  await shot('share');

  // ── ④ B站 · 高级设置：鱼群状态卡（点赞历史）+ 口味权重 + 凭据 + 待审核 ──
  console.log('bili-advanced', await openAdvanced());
  await ensureNoModal('bili-advanced');
  // FishGuardStatusCard 的「点赞历史」在 fg ? 分支里（BiliTab.js:145→186），
  // 要等 /bili/fish-guard 回来才渲染；h4「鱼群保护 · 运行状态」是无条件的（:137），
  // 所以只等 h4 会提前 break。这里直接等「点赞历史」文本本身。
  // 预算：冷桥接时 /bili/fish-guard 首轮实测 20s 内常不落地（重载 bundle 后的第一轮
  // 必失败、暖机后全过 —— 桥接随 bundle 重载重启，B站 侧要重新加工具链/cookie）。
  // 与 QQ 面板/维护板块对齐放到 60 轮 = 30s。
  let fgSettled = false;
  for (let i = 0; i < 60; i++) {
    fgSettled = await evaluate(`(() => {
      const t=document.querySelector('.qbw-channel .qbw-body')?.innerText||'';
      return t.includes('点赞历史');
    })()`);
    if (fgSettled) break;
    await sleep(500);
  }
  if (!fgSettled) console.log('DIAG bili-fg:', await evaluate(`(() => {
    const t=document.querySelector('.qbw-channel .qbw-body')?.innerText||'';
    return { hasCard:t.includes('鱼群保护 · 运行状态'), loading:t.includes('读取中'), err:(document.querySelector('.qbw-err')?.innerText||'').slice(0,120), advOpen:[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-group')].some(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'').startsWith('高级设置')) };
  })()`));
  const biliAdv = await evaluate(`(() => {
    const t=document.querySelector('.qbw-channel .qbw-body')?.innerText||'';
    const h4s=[...document.querySelectorAll('.qbw-channel .qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]);
    return {
      fgCard: h4s.some((x) => x.startsWith('鱼群保护 · 运行状态')),
      likeHistory: t.includes('点赞历史'),
      taste: t.includes('口味权重 / 一键抓取'),
      creds: t.includes('手动粘贴凭据'),
      pending: h4s.some((x) => x === '待审核'),
      login: h4s.some((x) => x === 'B站 登录账号'),
    };
  })()`);
  check('B站 高级设置：鱼群保护运行状态卡在', biliAdv.fgCard);
  check('B站 高级设置：点赞历史在', biliAdv.likeHistory, JSON.stringify(biliAdv));
  check('B站 高级设置：口味权重/一键抓取在', biliAdv.taste);
  check('B站 高级设置：凭据卡 + 待审核在', biliAdv.creds && biliAdv.pending);
  check('B站 高级设置：登录账号卡在', biliAdv.login);
  await scrollToH4('鱼群保护 · 运行状态');
  await sleep(500);
  await shot('fishguard', true);
  const biliKeywords = await scrollToGroup('口味权重');
  await sleep(500);
  console.log('bili-keywords', biliKeywords);
  await shot('keywords', true);

  // ── ⑤ 跳回 CoreEcho（本面板必须能出去，否则用户被困在渠道页）──
  const back = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='跳回 CoreEcho'); if(!b) return 'not found'; b.click(); return 'clicked'; })()`);
  check('⑤ 渠道面板有「跳回 CoreEcho」按钮且点得动', back === 'clicked', back);
  const returned = await settle((s) => s.side && !s.channel && (s.boards?.length ?? 0) >= 4);
  check('⑤ ★ 回到 CoreEcho，壳与四板块重新挂载（渠道面板已卸载）', returned?.side && !returned?.channel && (returned?.boards?.length ?? 0) >= 4, JSON.stringify(returned?.boards));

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
console.log(`\n=== B站 渠道面板验收结果：${checks.length - failed.length}/${checks.length} ===`);
for (const f of failed) console.log(`  ✗ ${f.name}`);
if (failed.length) process.exitCode = 1;
