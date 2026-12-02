/**
 * P2-2c 真机验收：QQ 渠道详设面板（coreecho-qq）逐卡断言 + 截图。
 *
 * 这份脚本是从 coreecho 的 ui-tabs.mjs :380-446 整块下沉过来的 —— QQTab 已于 P2-2c
 * 搬进独立 bundle，那些断言（QQ 启动卡 / 目的指路卡 / 鱼群保护弹窗 / 对话收尾弹窗 /
 * 高级设置字段 / 早安问候卡）问的都是**渠道面板**的内容，留在 coreecho 的脚本里
 * 只会整块变红。ui-tabs.mjs 那边只换两条：扩展胶囊里不再有「QQ」、平台注册表卡
 * 上有「打开 QQ 详设 →」按钮。
 *
 * 判据（P2-2c 起）：两块面板的根节点都带 .qbw-app（主题变量挂在它上面），所以 .qbw-app
 * 不能当「哪块在屏幕上」的判别器。真判别器 = .qbw-side（coreecho 壳独有的纵向板块条）
 * vs .qbw-channel（渠道面板独有）。本面板不画板块条、也不画二级胶囊（只有一个页签）。
 * 好消息：main 是 keyed slot，任一时刻 DOM 里只有一块面板 → .qbw-body / .qbw-modal-backdrop
 * 这类全局选择器不会串台，弹窗断言可以直接用全局作用域。
 *
 * 全程只读：绝不点「保存并生效」「仅保存」「一键启动」「重启桥接」「模式切换」，
 * 弹窗一律点「取消」。打字类断言在 ui-p21-draft.mjs（那条会点「撤销改动」）。
 *
 * 运行：node plugins/coreecho-qq/scripts/ui-qq-panel.mjs
 * 输出：plugins/coreecho-qq/docs/ui-qq-<step>.png
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9231;
// 端口会漂移（PITFALLS #5）：优先 DSH_URL，其次自动发现，最后才用旧默认值。
const DSH = process.env.DSH_URL || (await discoverDshBaseUrl()) || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-qqpanel-${Date.now()}`);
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
    const file = path.join(OUT_DIR, `ui-qq-${name}.png`);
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
      // 白/黑名单卡与管理员卡的标题是 .qbw-admin-title（不是 h4），CostCard/SaveTokenEntry
      // 的标题是 .qbw-kicker —— 三类标题走不同元素，判据要分开取。
      adminTitles: [...document.querySelectorAll('.qbw-channel .qbw-body .qbw-admin-title')].map(e=>(e.innerText||'').trim().split('\\n')[0]),
      kickers: [...document.querySelectorAll('.qbw-channel .qbw-body .qbw-kicker')].map(e=>(e.innerText||'').trim()),
      btns: [...document.querySelectorAll('.qbw-channel .qbw-body button')].map(b=>(b.innerText||'').replace(/\\s+/g,' ').trim()),
      groups: [...document.querySelectorAll('.qbw-channel .qbw-body .qbw-group')].map(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'')),
      bodyText: body ? (body.innerText||'') : '',
      dirtyCount: ((document.querySelector('.qbw-channel .qbw-body')?.innerText||'').match(/已改\\s*(\\d+)\\s*处/) || [])[1] || null,
      detailBtns: [...document.querySelectorAll('.qbw-app button')].map(e=>(e.innerText||'').trim()).filter(t=>t.includes('详设')),
      boards: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].map(e=>(e.innerText||'').trim()),
      boardsOn: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].filter(e=>e.classList.contains('on')).map(e=>(e.innerText||'').trim()).join('/'),
      // 头部状态胶囊（2026-11-30 用户 m04859：点了要跳到对应页）
      dots: [...document.querySelectorAll('.qbw-channel .qbw-dots .qbw-dot')].map(e=>({ tag: e.tagName, text: (e.textContent||'').trim(), title: e.getAttribute('title')||'', link: e.classList.contains('qbw-dot-link') })),
      subs: [...document.querySelectorAll('.qbw-subnav-item')].map(e=>(e.innerText||'').trim()),
      // 2026-12-02（用户 m07971 第 2 点）：.qbw-app 是 flex row，任何**直接子节点**都会和
      // .qbw-shell 抢横向空间（自测块曾放这里，正文被压到 553px）。判据 = 子节点只有壳 + 正文够宽。
      appChildren: [...document.querySelectorAll('.qbw-app > *')].map(e=>e.className),
      bodyWidth: body ? Math.round(body.getBoundingClientRect().width) : 0,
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
  // 弹窗是 React 状态渲染的，且 main 是 keyed slot → 任一时刻只有一块面板在 DOM 里，
  // 所以全局 .qbw-modal-backdrop 不会串台（这是 P2-2c 之后才成立的简化）。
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
  // AreaModalCard：点触发按钮 → 弹窗作用域里跑断言 → 点「取消」关掉。绝不点「保存」。
  const inModal = async (triggerRe, assertExpr) => {
    const opened = await evaluate(`(() => {
      const b=[...document.querySelectorAll('.qbw-channel .qbw-body button')].find(e=>new RegExp(${JSON.stringify(triggerRe)}).test((e.innerText||'').replace(/\\s+/g,' ')));
      if(!b) return 'no-trigger';
      b.click(); return 'clicked';
    })()`);
    if (opened !== 'clicked') return { opened, result: null };
    await sleep(900);
    const result = await evaluate(`(() => {
      const m=document.querySelector('.qbw-modal-backdrop .qbw-modal');
      if(!m) return null;
      return (${assertExpr})(m);
    })()`);
    await evaluate(`(() => {
      const m=document.querySelector('.qbw-modal-backdrop .qbw-modal');
      const c=m?[...m.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='取消'):null;
      if(c) c.click();
    })()`);
    await sleep(500);
    const closed = await evaluate(`!document.querySelector('.qbw-modal-backdrop')`);
    return { opened, result, closed };
  };
  // FieldGroups（kit/components.js）把每组参数渲染成 AreaButton，字段只在点开的那个组的
  // SettingsModal 里存在 —— 展开外层「高级设置」远远不够。用它自带的搜索框（组名和字段
  // 标签都匹配）把组捞出来点开。
  const openGroupViaSearch = async (needle) => {
    const typed = await evaluate(`(() => {
      const inp=[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-search input')][0];
      if(!inp) return 'no-search';
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(inp, ${JSON.stringify(needle)});
      inp.dispatchEvent(new Event('input',{bubbles:true}));
      return 'typed';
    })()`);
    if (typed !== 'typed') return { opened: typed, result: null };
    await sleep(700);
    const clicked = await evaluate(`(() => {
      // 搜索框自己是大小写不敏感匹配的（kit/components.js 把 needle 和字段都 toLowerCase），
      // 这里不能用大小写敏感的 includes 去找结果按钮。
      const list=[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-list .qbw-area-btn')];
      if(!list.length) return 'no-result';
      const kw=${JSON.stringify(needle)}.toLowerCase();
      const b=list.find(e=>(e.innerText||'').toLowerCase().includes(kw)) || list[0];
      b.click(); return 'clicked:'+((b.innerText||'').split('\\n')[0]);
    })()`);
    if (!clicked.startsWith('clicked')) return { opened: clicked, result: null };
    // 弹窗是 React 状态驱动的，渲染比一次固定 sleep 慢时会扑空 —— 扑空后它才出现，
    // 就成了挡路的残留。改成轮询等它出现。
    let result = null;
    for (let i = 0; i < 16; i++) {
      result = await evaluate(`(() => {
        const ms=document.querySelectorAll('.qbw-modal-backdrop .qbw-modal');
        const m=ms[ms.length-1];
        return m ? (m.innerText||'') : null;
      })()`);
      if (result) break;
      await sleep(300);
    }
    await closeModal();
    await evaluate(`(() => {
      const inp=[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-search input')][0];
      if(inp){ const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(inp,''); inp.dispatchEvent(new Event('input',{bubbles:true})); }
    })()`);
    await sleep(300);
    return { opened: 'clicked', result };
  };
  // 直接按组名点 AreaButton（不走搜索）。搜索框只匹配组名与字段标签，
  // 由 groupExtra 渲染出来的行（「运行模式」，QQTab.js:533）搜不到，只能整组打开。
  const openAreaByTitle = async (title) => {
    const clicked = await evaluate(`(() => {
      const b=[...document.querySelectorAll('.qbw-channel .qbw-body .qbw-area-btn')].find(e=>(e.innerText||'').trim().split('\\n')[0]===${JSON.stringify(title)});
      if(!b) return 'no-btn';
      b.click(); return 'clicked';
    })()`);
    if (clicked !== 'clicked') return { opened: clicked, result: null };
    let result = null;
    for (let i = 0; i < 16; i++) {
      result = await evaluate(`(() => {
        const ms=document.querySelectorAll('.qbw-modal-backdrop .qbw-modal');
        const m=ms[ms.length-1];
        return m ? (m.innerText||'') : null;
      })()`);
      if (result) break;
      await sleep(300);
    }
    await closeModal();
    return { opened: 'clicked', result };
  };

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH); const [cname, ...crest] = cookie.split('=');
  await send('Network.setCookie', { name: cname, value: crest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH }); await sleep(5000);
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(1200);

  // ── ① 进 CoreEcho，等扩展板块的渠道卡详设按钮 ──
  // 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入「扩展」，渠道卡是扩展板块的
  // 第一节，而它上面那枚「打开 QQ 详设 →」现在是全仓唯一的详设入口。
  await clickNav('CoreEcho', 'button,[role="button"],a,[aria-label],[title]', false);
  const ready = await settle((s) => s.side && (s.boards?.length ?? 0) >= 4);
  check('① CoreEcho 面板就绪（壳 + 四板块）', ready?.side && (ready?.boards?.length ?? 0) >= 4, JSON.stringify(ready?.boards));
  await clickNav('扩展');
  const onPlat = await settle((s) => (s.detailBtns || []).some((t) => t.includes('QQ')), 40);
  check('① 扩展板块的渠道卡有「打开 QQ 详设 →」按钮（全仓唯一入口）', (onPlat?.detailBtns || []).some((t) => t.includes('QQ')), JSON.stringify(onPlat?.detailBtns));

  // ── ② 跳进渠道面板 ──
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('QQ')).find(Boolean); if(b)b.click(); })()`);
  const inCh = await settle((s) => s.channel && !s.side && s.pane);
  check('② ★ 整栏切到 coreecho-qq（.qbw-channel 在、.qbw-side 不在、页签已挂）', inCh?.channel && inCh?.side === false && inCh?.pane, JSON.stringify({ channel: inCh?.channel, side: inCh?.side, pane: inCh?.pane }));
  check('② 面板标题是「QQ 渠道详设」', inCh?.title === 'QQ 渠道详设', inCh?.title);
  check('② 拿到了 coreecho.settings 服务（草稿与 CoreEcho 共享）', inCh?.svcOk && !inCh?.svcBad, JSON.stringify({ svcOk: inCh?.svcOk, svcBad: inCh?.svcBad }));
  check('② 渠道面板不画板块条、也不画二级胶囊（只有一个页签）', !inCh?.side && (inCh?.subs || []).length === 0, JSON.stringify(inCh?.subs));
  // 2026-12-02 布局判据（PITFALLS #149）：「自测块在正文里」只验了一半，还必须验
  // 「.qbw-app 直接子节点没有第二块」——搬块漏删旧份时，正是这一半能抓住。
  check('② ★ 整栏布局：.qbw-app 直接子节点只有壳（没有和正文抢宽度的兄弟块）', JSON.stringify(inCh?.appChildren) === JSON.stringify(['qbw-shell']), JSON.stringify(inCh?.appChildren));
  check('② ★ 正文宽度占满（≥800px；修前 553px）', (inCh?.bodyWidth ?? 0) >= 800, String(inCh?.bodyWidth));

  // ── ②′ 头部状态胶囊点击跳转（2026-11-30，用户 m04859「点击可以快速跳到对应页」）──
  // 这枚胶囊报的是「桥接活没活」，桥接的启停/端口/PID 在 CoreEcho 的渠道卡上
  // （平台排版 v3 之后那张卡在「扩展」板块第一节）——
  // 所以它必须是个真 button、title 说得清去哪、点了真整栏切回壳并落在扩展板块。
  const bridgeDot = (inCh?.dots || []).find((d) => d.text.startsWith('QQ') || d.text.startsWith('桥接'));
  check('②′ QQ 桥接胶囊是可点的 <button>（.qbw-dot-link）',
    bridgeDot?.tag === 'BUTTON' && bridgeDot?.link === true, JSON.stringify(bridgeDot));
  check('②′ 胶囊 title 写明跳到哪', (bridgeDot?.title || '').includes('扩展'), bridgeDot?.title);
  await shot('dots');
  const dotClicked = await evaluate(`(() => {
    const d=[...document.querySelectorAll('.qbw-channel .qbw-dots .qbw-dot')].find(e=>{
      const t=(e.textContent||'').trim(); return t.startsWith('QQ')||t.startsWith('桥接');
    });
    if(!d) return 'not found'; d.click(); return 'clicked';
  })()`);
  check('②′ 胶囊点得动', dotClicked === 'clicked', dotClicked);
  const backFromDot = await settle((s) => s.side && !s.channel && (s.boardsOn || '').startsWith('扩展'));
  check('②′ ★ 点胶囊整栏跳回 CoreEcho 并落在「扩展」板块（渠道卡在这一节）',
    backFromDot?.side && !backFromDot?.channel && (backFromDot?.boardsOn || '').startsWith('扩展'),
    JSON.stringify({ side: backFromDot?.side, channel: backFromDot?.channel, boardsOn: backFromDot?.boardsOn }));
  await shot('dot-landed');
  // 回到渠道面板，后面几段都在渠道页里跑
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-app button')].filter(e=>(e.innerText||'').includes('详设')&&(e.innerText||'').includes('QQ')).find(Boolean); if(b)b.click(); })()`);
  const reCh = await settle((s) => s.channel && !s.side && s.pane);
  check('②′ 跳回后能再进渠道面板（跳转是双向可用的）', reCh?.channel && !reCh?.side, JSON.stringify({ channel: reCh?.channel, side: reCh?.side }));

  // ── ③ 顶层卡（原 ui-tabs :383-402 的 qqAssert，整块搬到这里）──
  const qqAssert = {
    startCard: inCh.h4s.some((t) => t === 'QQ 启动'),
    startSwitch: inCh.bodyText.includes('是否启动'),
    purposePointer: inCh.h4s.some((t) => t.startsWith('主动找主人 · 目的机制')) && inCh.btns.some((t) => t.includes('去「目的」页设置')),
    fishTrigger: inCh.btns.some((t) => t.startsWith('鱼群保护')),
    closureTrigger: inCh.btns.some((t) => t.startsWith('对话收尾')),
    greeting: inCh.h4s.some((t) => t === 'QQ 早安问候'),
    sharePointer: inCh.h4s.some((t) => t === '定时分享视频到群'),
    whitelist: inCh.adminTitles.some((t) => t.includes('QQ 白名单')),
    blacklist: inCh.adminTitles.some((t) => t.includes('QQ 黑名单')),
    admin: inCh.adminTitles.some((t) => t.includes('管理员')),
    // CostCard 的标题是 .qbw-kicker「花费与会话」、SaveTokenEntry 是「怎么省 token」。
    // .qbw-kicker 带 text-transform:uppercase（styles.js:235），innerText 拿到的是
    // 渲染后的大写「怎么省 TOKEN」—— 判据必须大小写不敏感。
    cost: inCh.kickers.some((t) => t.toLowerCase() === '花费与会话') && inCh.kickers.some((t) => t.toLowerCase() === '怎么省 token'),
  };
  check('QQ：「QQ 启动」卡 + 是否启动开关', qqAssert.startCard && qqAssert.startSwitch);
  check('QQ：主动找主人指路卡（含「去「目的」页设置」按钮）', qqAssert.purposePointer, JSON.stringify(inCh.h4s.slice(0, 12)));
  check('QQ：鱼群保护 AreaModal 触发按钮在', qqAssert.fishTrigger);
  check('QQ：对话收尾 AreaModal 触发按钮在', qqAssert.closureTrigger);
  check('QQ：早安问候卡在', qqAssert.greeting);
  check('QQ：定时分享指路卡在', qqAssert.sharePointer);
  check('QQ：白名单 / 黑名单卡在本面板（P2-2c 起渠道详设归渠道）', qqAssert.whitelist && qqAssert.blacklist, JSON.stringify(inCh.adminTitles));
  check('QQ：管理员卡在本面板', qqAssert.admin, JSON.stringify(inCh.adminTitles));
  check('QQ：成本 / Token 卡在（token-budget.js 随 QQTab 一起搬来）', qqAssert.cost, JSON.stringify(inCh.kickers));
  await toTop();
  await shot('panel');

  // ── ④ QQ · 鱼群保护弹窗内容（打开 → 断言 → 取消）──
  const fish = await inModal('鱼群保护', `(m)=>{
    const h4=[...m.querySelectorAll('h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]).some(t=>t.startsWith('QQ 鱼群保护 · 最近触发'));
    const btn=[...m.querySelectorAll('button')].some(e=>(e.innerText||'').trim()==='刷新触发记录');
    return {h4, btn};
  }`);
  check('QQ 鱼群保护弹窗：「QQ 鱼群保护 · 最近触发」卡 + 刷新按钮', fish.opened === 'clicked' && fish.result?.h4 && fish.result?.btn, JSON.stringify(fish));
  check('QQ 鱼群保护弹窗：取消后关干净', fish.closed !== false);
  await shot('fishguard');

  // ── ⑤ QQ · 对话收尾弹窗内容 ──
  const clo = await inModal('对话收尾', `(m)=>{
    const h4=[...m.querySelectorAll('h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]).some(t=>t.startsWith('对话收尾判断'));
    const sum=[...m.querySelectorAll('summary')].map(e=>(e.innerText||'').trim()).some(t=>t==='收尾规则');
    const copy=(m.innerText||'').includes('不是潜水');
    const tool=(m.innerText||'').includes('qq_close_conversation');
    return {h4, sum, copy, tool};
  }`);
  check('QQ 对话收尾弹窗：「对话收尾判断」卡 + 收尾规则 + 不是潜水 + qq_close_conversation 文案',
    clo.opened === 'clicked' && clo.result?.h4 && clo.result?.sum && clo.result?.copy && clo.result?.tool, JSON.stringify(clo));
  check('QQ 对话收尾弹窗：取消后关干净', clo.closed !== false);
  await shot('closure');
  await ensureNoModal('qq-modals');

  // ── ⑥ QQ · 高级设置里的字段 ──
  // 「鱼名开头词」(fishGuard.namePrefixes) 在 fishGuard 组；
  // 「运行模式」行来自 groupExtra（QQTab.js:533，只在「连接与身份」组的弹窗里渲染）。
  console.log('qq-advanced', await openAdvanced());
  await ensureNoModal('qq-advanced');
  const fgModal = await openGroupViaSearch('鱼名开头词');
  check('QQ 高级设置：鱼名开头词所在组能打开', String(fgModal.opened).startsWith('clicked'), fgModal.opened);
  check('QQ 高级设置：鱼名开头词字段在（组弹窗内）', String(fgModal.result || '').includes('鱼名开头词'));
  // 「运行模式」不是字段，是 groupExtra 给「连接与身份」组额外渲染的一行，
  // 搜索框匹配不到它 —— 只能整组打开再查文本。
  const connModal = await openAreaByTitle('连接与身份');
  check('QQ 高级设置：连接与身份 组弹窗能打开', connModal.opened === 'clicked', connModal.opened);
  check('QQ 高级设置：运行模式行在（组弹窗内，来自 groupExtra）', String(connModal.result || '').includes('运行模式'));
  await ensureNoModal('qq-group-modals');
  await scrollToH4('QQ 早安问候');
  await sleep(500);
  await shot('advanced', true);

  // ── ⑦ 跳回 CoreEcho（本面板必须能出去，否则用户被困在渠道页）──
  const back = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='跳回 CoreEcho'); if(!b) return 'not found'; b.click(); return 'clicked'; })()`);
  check('⑦ 渠道面板有「跳回 CoreEcho」按钮且点得动', back === 'clicked', back);
  const returned = await settle((s) => s.side && !s.channel && (s.boards?.length ?? 0) >= 4);
  check('⑦ ★ 回到 CoreEcho，壳与四板块重新挂载（渠道面板已卸载）', returned?.side && !returned?.channel && (returned?.boards?.length ?? 0) >= 4, JSON.stringify(returned?.boards));

  console.log('\n=== console 错误 / 未捕获异常 ===');
  console.log(consoleErrors.length ? consoleErrors.slice(0, 12).map((s) => '  · ' + s).join('\n') : '  (none)');
  check('⑧ 页面无 console 错误 / 未捕获异常', consoleErrors.length === 0, consoleErrors[0] || '');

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
console.log(`\n=== QQ 渠道面板验收结果：${checks.length - failed.length}/${checks.length} ===`);
for (const f of failed) console.log(`  ✗ ${f.name}`);
if (failed.length) process.exitCode = 1;
