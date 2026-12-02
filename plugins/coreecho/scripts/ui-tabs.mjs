/**
 * 左侧栏全局面板逐板块/逐子页截图 + 断言（本地验收，只读）。
 *
 * 运行：node plugins/coreecho/scripts/ui-tabs.mjs
 * 输出：plugins/coreecho/docs/ui-<id>.png（板块落地页）+ 各专项卡截图
 *
 * 历史：P8 之前走「账号菜单 → 设置 → CoreEcho」老链，顶层 .qbw-tab 点标签；
 * P8 之后设置弹窗里只剩跳转卡，控制台在 main 全局面板：一级是 .qbw-side 纵向板块。
 * IA v5（2026-11-29）：五板块 平台/心智/记忆/扩展/维护 —— 平台=概览+工具依赖（只做连接状态），
 * 心智=角色落地+目的/语音 二级，扩展=扩展包落地+QQ/B站 二级（渠道详设归扩展包），维护=诊断+全部参数。
 * 平台排版 v2（2026-11-30）：工具依赖整块（聚合启停 + SnowLuma 安装）挪进「扩展」板块，
 * 平台板块 = 每渠道一张连接状态卡（注册表驱动）+ 全局层 + 本体引擎 + 体检/刷新/备份。
 * 平台排版 v3（2026-11-30 用户 m05130「在平台和扩展里都可以打开这个入口，其实功能上有
 * 重复了，平台并入扩展里面吧」）：**「平台」板块整个并入「扩展」**，四板块 心智/记忆/扩展/维护，
 * 扩展这一节从上到下 = 渠道连接卡 → 一键启动组 → SnowLuma 安装 → 功能扩展包。详设入口
 * 只剩渠道卡上那一枚「打开 X 详设 →」（扩展包卡上的第二枚换成指路），所以本脚本的
 * 扩展落地块同时承担原来平台块与扩展块的全部判据，外加三条 v3 反向钉（板块数=4、
 * 「平台」板块消失、第二枚详设钮消失）。
 * 拆分 P2-2c（2026-11-30）：QQTab 搬进独立 bundle coreecho-qq —— QQ 详设的全部断言
 * 下沉到 plugins/coreecho-qq/scripts/ui-qq-panel.mjs，本脚本只验边界。
 * 拆分 P3-B（2026-11-30）：BiliTab 也搬进独立 bundle coreecho-bili —— 扩展板块的二级胶囊
 * 彻底清空（QQ、B站 都不在了），B站 详设的全部断言下沉到
 * plugins/coreecho-bili/scripts/ui-bili-panel.mjs，本脚本同样只验边界（胶囊里没有
 * QQ/B站、扩展包列表两枚跳转按钮、平台注册表卡两枚「打开 … 详设 →」按钮）。
 * 平台排版 v4（2026-12-01 用户 m07104「渠道卡片和扩展卡片都有一个，能不能都聚合在
 * 一个卡片里，打开详设」）：**渠道扩展包并入渠道卡**——能力行、启停/重载、配置 JSON
 * 内嵌在渠道卡底部（cards/ext-pack.js 的 ExtPackControls），功能扩展一节只剩非渠道包；
 * 扩展落地块的正反判据相应换成「渠道卡含扩展管理 + 一节里无 QQ/B站 卡 + 指路句消失」。
 * tokens 标签 2026-11-27 已删，不再出现在清单里。
 *
 * 断言按 2026-11-30 真机结构写（probe-struct.mjs dump 的地面真相）：
 * - 「节奏与安静 / 素材与目标 / 重试 上限 目标」在「目的」页（PurposeTab）；QQ 侧的
 *   鱼群保护/对话收尾 AreaModal 弹窗断言已随 QQTab 一起下沉到渠道脚本。
 * - B站 的鱼群状态卡（含「点赞历史」）和「口味权重 / 一键抓取」都在高级设置里，
 *   同样已随 BiliTab 下沉到渠道脚本，本脚本不再断言。
 * - 平台排版 v3（2026-11-30 用户 m05130）之后：**「平台」板块不存在了**，渠道连接卡、
 *   聚合启停「一键启动 CoreEcho / 一键停止（全部）/ 加载 QQ 账号」、SnowLuma 安装、
 *   功能扩展包全在「扩展」这一节里从上到下排。单渠道的 启动/重启/停止 贴在 QQ 那张渠道
 *   卡上（全仓独一份）。断言因此分两组：正向验合并后的落点在，反向验旧位置（「平台」板块 /
 *   扩展包卡上的第二枚「详细设置 →」/「去平台页 →」指路钮）真的消失了。
 *   全程只查文案，**绝不真点启动**。
 * 每条断言都进 checks 桶，任一 false → exitCode 1（不许「报了 false 还打全部通过」）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9226;
// 端口会漂移（PITFALLS #5）：优先 DSH_URL，其次自动发现，最后才用旧默认值。
const DSH = process.env.DSH_URL || await discoverDshBaseUrl() || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-tabs-${Date.now()}`);
const OUT_DIR = path.join(import.meta.dirname, '..', 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(300); } throw new Error('timeout'); }

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? '✓' : '✗'} ${name}${ok || detail === undefined ? '' : `  [${detail}]`}`); return Boolean(ok); };

const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });
try {
  await waitJson(`http://127.0.0.1:${PORT}/json/version`);
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let id = 1; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(String(e.data)); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH); const [name, ...rest] = cookie.split('=');
  await send('Network.setCookie', { name, value: rest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH }); await sleep(5000);

  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(800);
  // P8 链：点左侧栏面板图标（排除设置弹窗里的跳转卡按钮），等面板挂载。
  // 两层就绪判据（ui-panel 同款教训）：先等 .qbw-app 骨架，再等 .qbw-side（配置回来才有）。
  const icon = await evaluate(`(() => {
    const cands=[...document.querySelectorAll('[aria-label="CoreEcho"],[title="CoreEcho"],button')]
      .filter(e=>!e.closest('[role="dialog"]'))
      .filter(e=>((e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||'').trim())==='CoreEcho');
    if(!cands.length) return 'not found';
    cands[0].click(); return 'clicked';
  })()`);
  console.log('panellist', icon);
  check('左侧栏有 CoreEcho 入口', icon === 'clicked');
  // 预算：重载 bundle 后的第一轮冷启动实测能超过 15s（配置 + 状态两个请求都在路上），
  // 第二轮真机就在这里假失败过。两层各放到 60 轮 = 30s。
  for (let i = 0; i < 60; i++) { if (await evaluate(`!!document.querySelector('.qbw-app')`)) break; await sleep(500); }
  for (let i = 0; i < 60; i++) { if (await evaluate(`!!document.querySelector('.qbw-app .qbw-side')`)) break; await sleep(500); }
  check('面板 30 秒内挂载（.qbw-app .qbw-side）', await evaluate(`!!document.querySelector('.qbw-app .qbw-side')`));

  const clickBoard = async (label) => {
    const r = await evaluate(`(() => {
      const b=[...document.querySelectorAll('.qbw-side .qbw-nav-item')].find(e=>(e.innerText||'').trim().endsWith(${JSON.stringify(label)}));
      if(!b) return 'not found';
      if(!b.classList.contains('on')) b.click();
      return 'clicked';
    })()`);
    await sleep(900);
    return r;
  };
  const clickSub = async (label) => {
    const r = await evaluate(`(() => {
      const b=[...document.querySelectorAll('.qbw-subnav-item')].find(e=>(e.innerText||'').trim()===${JSON.stringify(label)});
      if(!b) return 'not found';
      b.click(); return 'clicked';
    })()`);
    await sleep(1400);
    return r;
  };
  // 切页后把内容区滚回顶部（.qbw-body 是滚动容器；.qbw-tabs 已不存在）。
  const toTop = async () => { await evaluate(`(() => {
    const el=document.querySelector('.qbw-body'); if(el){el.scrollTop=0;} window.scrollTo(0,0);
  })()`); await sleep(300); };
  const shot = async (file, beyond = false) => {
    const data = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: beyond });
    fs.writeFileSync(file, Buffer.from(data.data, 'base64'));
    return fs.statSync(file).size;
  };
  const scrollToH4 = async (kw) => await evaluate(`(() => {
    const el=[...document.querySelectorAll('h4')].find(e=>(e.innerText||'').includes(${JSON.stringify(kw)}));
    if(!el) return 'no-card';
    let sc=el.parentElement;
    while(sc){ const cs=getComputedStyle(sc); if(/(auto|scroll)/.test(cs.overflowY)&&sc.scrollHeight>sc.clientHeight+2) break; sc=sc.parentElement; }
    if(sc){ sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24; return 'scrolled'; }
    el.scrollIntoView({ block: 'center' }); return 'into-view';
  })()`);
  const scrollToGroup = async (kw) => await evaluate(`(() => {
    const el=[...document.querySelectorAll('.qbw-group')].find(e=>(e.textContent||'').includes(${JSON.stringify(kw)}));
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
      const g=[...document.querySelectorAll('.qbw-body .qbw-group')].find(e=>{
        const t=(e.innerText||'').replace(/[\\s▸▾]/g,'');
        return t.startsWith('高级设置');
      });
      if(!g) return 'already-open-or-missing';
      g.click(); return 'opened';
    })()`);
    await sleep(700);
    return r;
  };
  // FieldGroups（kit/components.js）把每组参数渲染成 AreaButton，字段只在点开的那个组的
  // SettingsModal 里存在 —— 展开外层「高级设置」远远不够。
  // P2-2c 起本脚本不再按字段断言（QQ 的字段断言随 QQTab 下沉到渠道脚本），
  // 所以原先的 inModal / openGroupViaSearch / openAreaByTitle 三个助手已删掉，
  // 不留死代码；B站 侧只需要 openAdvanced + ensureNoModal + 滚动截图。
  // 关弹窗：点它自己的「取消」，再等它真的消失；不行就点 backdrop 自身（SettingsModal
  // 的 onClick 只在 e.target===currentTarget 时关，components.js:279）。
  // 绝不用 remove() 硬删节点 —— 那是 React 树的一部分，删了后续渲染会错乱。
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
  // 弹窗残留会挡住后续所有点击（QQ/Diag 的连锁失败就是这么来的）：强制清场并留痕。
  const ensureNoModal = async (where) => {
    const stuck = await evaluate(`!!document.querySelector('.qbw-modal-backdrop')`);
    if (!stuck) return true;
    const ok = await closeModal();
    console.log(`WARN ${where}: 弹窗残留，已清场=${ok}`);
    return ok;
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });

  // ── 板块落地页 ──────────────────────────────────────────────
  // 平台排版 v3（2026-11-30，用户 m05130「平台并入扩展里面吧」）：四板块。
  // 原 platforms 那一项没了 —— overview 成为「扩展」板块的第一节，所以截图落点也从
  // ui-platforms.png 换成 ui-extensions.png（旧的那张要 git rm，别留孤儿）。
  const boards = [
    ['mind', '心智'], ['memory', '记忆'], ['extensions', '扩展'], ['maintain', '维护'],
  ];
  for (const [bid, label] of boards) {
    const c = await clickBoard(label);
    await toTop();
    const size = await shot(path.join(OUT_DIR, `ui-${bid}.png`));
    console.log(bid, c, size);
    check(`板块「${label}」能找到并点击`, c === 'clicked');
  }

  // ── 扩展 落地页断言（渠道连接卡 + 聚合启停 + SnowLuma 依赖 + 扩展包边界 · 平台排版 v3）──
  // 这一屏从上到下 = 渠道卡（原「平台」板块的全部内容）→ 一键启动组与 SnowLuma 安装
  // → 功能扩展包管理。2026-11-30 用户 m05130「在平台和扩展里都可以打开这个入口，其实功能上
  // 有重复了，平台并入扩展里面吧」之后，详设入口只剩渠道卡那一枚，扩展包卡上的第二枚被换成
  // 一句指路；「去平台页 →」也砍了（它指的是同一屏）。
  // 所以这组断言既验新的合并落点在，也验三个旧位置（平台板块 / 第二枚详设钮 / 指路钮）真的消失。
  await clickBoard('扩展');
  // ExtensionsTab 的卡列表是 api("/extensions") 异步回来的（后端要 discover() 扫扩展目录），
  // clickBoard 的固定 sleep 不够 → 判据以后端事实为准：先 settle 到扩展包卡真的渲染出来
  // （PITFALLS #130 同族，修法是加 settle 不是加预算）。
  // ⚠️ 结构坑（2026-11-30 真机抓到）：「功能扩展」那个 .qbw-group 只有标题一行，
  // 扩展包卡是它的**兄弟节点**（ExtensionsTab.js:60-61），所以「在 group 里找 QQ/B站」
  // 永远找不到；而 .qbw-body 里的 QQ/B站 h4 渠道卡一直在渲染，也不能当异步标志。
  // 真正只属于扩展包卡的标记 = 每张卡底部的「配置 JSON（高级）」。
  for (let i = 0; i < 60; i++) {
    const ready = await evaluate(`(() => {
      const t=(document.querySelector('.qbw-body')?.textContent||'');
      // v4：渠道卡内嵌的扩展块（来自 overview）与功能扩展一节（来自 /extensions）都要落地，
      // 「读取中」占位没退场就说明 /extensions 还没回来，断言会拿空节做假判。
      // ⚠️ 2026-12-01 真机抓到的假判：这两个异步源快慢不定 —— /extensions 先回来时
      // 「配置 JSON（高级）」已就位而渠道卡（overview.platforms 驱动）还是空列表，
      // registryAccess 会被「杀戮尖塔启动器（预留）」的「预留」白给真值，五条渠道判据
      // 集体假红（第一轮 7 红的真因，不是结构缺陷）。settle 必须两个源都等：
      // 「内置 · 已接入」只有渠道卡的「接入」行会写（扩展包卡没这个词）。
      return t.includes('配置 JSON（高级）') && t.includes('内置 · 已接入') && !t.includes('扩展列表读取中');
    })()`);
    if (ready) break;
    await sleep(500);
  }
  const extAssert = await evaluate(`(() => {
    const h4s=[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim());
    const texts=[...document.querySelectorAll('.qbw-body button')].map(b=>(b.innerText||'').trim());
    const bodyText=(document.querySelector('.qbw-body')?.innerText||'');
    const groups=[...document.querySelectorAll('.qbw-body .qbw-group')];
    const subs=[...document.querySelectorAll('.qbw-subnav-item')].map(e=>(e.innerText||'').trim());
    const extGroup=groups.find(e=>(e.innerText||'').includes('功能扩展'));
    // 扩展包卡是这个 group 的**兄弟**不是子节点（ExtensionsTab.js:60-61），所以取它后面
    // 所有兄弟的文本当「扩展包这一节」的范围；用整页 bodyText 会把渠道卡的「详设」也算进来。
    let extText='';
    if (extGroup) { for (let n=extGroup.nextElementSibling; n; n=n.nextElementSibling) extText += (n.innerText||'') + '\\n'; }
    return {
      // ① 原「平台」板块的内容现在就在这一屏最上面（注册表驱动的渠道卡）
      qqCard: h4s.some(t=>t.startsWith('QQ')),
      biliCard: h4s.some(t=>t.startsWith('B站')),
      registryAccess: bodyText.includes('内置 · 已接入') || bodyText.includes('适配器 ·') || bodyText.includes('预留'),
      qqStartBtns: texts.includes('启动') && texts.includes('重启') && texts.includes('停止'),
      engineCard: h4s.some(t=>t.startsWith('本体引擎')),
      engineGoesOwnPage: texts.includes('去语音页启停') && texts.includes('去记忆页启停'),
      globalCard: h4s.some(t=>t.startsWith('全局层')),
      // ② 聚合启停与装机依赖紧接其后（v2 的成果，v3 起同屏）
      launchGroup: groups.some(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'').startsWith('一键启动CoreEcho')),
      launchBtn: texts.includes('一键启动 CoreEcho'),
      stopBtn: texts.includes('一键停止（全部）'),
      accountBtn: texts.includes('加载 QQ 账号'),
      hideConsole: bodyText.includes('隐藏启动后的命令行黑框'),
      startupNotify: bodyText.includes('一键启动成功后弹窗提示'),
      snowlumaCard: h4s.some(t=>t==='SnowLuma 安装'),
      // ③ 扩展包边界：无二级胶囊、回落卡不露、第二枚详设入口已砍
      subs: [...document.querySelectorAll('.qbw-subnav-item')].map(e=>(e.innerText||'').trim()),
      noQQ: !subs.includes('QQ'),
      noBili: !subs.includes('B站'),
      noMovedCard: !bodyText.includes('详细设置已搬进独立插件'),
      extDetailBtnGone: !texts.includes('详细设置 →'),
      // 平台排版 v4（2026-12-01，用户 m07104）：渠道扩展包并入渠道卡，一渠道一张卡。
      // 判据分两面：正面 = 渠道卡里能同时看到扩展管理（能力行 + 配置 JSON）；
      // 反面 = 功能扩展一节里不再出现名为 QQ / B站 的卡（h4 的第一个文本节点是包名，
      // badge 是兄弟 span，不掺进 firstChild —— 这样「B站自主直播」不会被误判成渠道卡）。
      qqCardExtBlock: (() => {
        const c = [...document.querySelectorAll('.qbw-body .qbw-card')].find(e => { const t = e.querySelector('h4'); return t && ((t.firstChild && t.firstChild.textContent) || '').trim() === 'QQ'; });
        return !!c && (c.innerText || '').includes('能力：') && (c.innerText || '').includes('配置 JSON（高级）');
      })(),
      biliCardExtBlock: (() => {
        const c = [...document.querySelectorAll('.qbw-body .qbw-card')].find(e => { const t = e.querySelector('h4'); return t && ((t.firstChild && t.firstChild.textContent) || '').trim() === 'B站'; });
        return !!c && (c.innerText || '').includes('能力：') && (c.innerText || '').includes('配置 JSON（高级）');
      })(),
      extSectionNames: (() => {
        if (!extGroup) return null;
        return [...extGroup.parentElement.querySelectorAll('.qbw-card')].map(c => { const t = c.querySelector('h4'); return t ? ((t.firstChild && t.firstChild.textContent) || '').trim() : ''; });
      })(),
      extSectionNoPointerHint: !extText.includes('本板块上方的'),
      // ④ 「平台」这一级板块彻底消失
      platformBoardGone: ![...document.querySelectorAll('.qbw-side .qbw-nav-item')].some(e=>(e.innerText||'').trim().endsWith('平台')),
      goPlatformGone: !texts.includes('去平台页 →'),
      boardsCount: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].length,
      // ⑤ v2 的反向钉沿用：语音/向量不在这里勾
      noVoiceCheckbox: !bodyText.includes('语音分支'),
      noVectorCheckbox: !/向量记忆[^\\n]*·\\s*(运行中|未运行)/.test(bodyText),
      charsGone: !groups.some(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'').startsWith('全部角色')),
      oldTitleGone: !(document.querySelector('.qbw-app')?.innerText||'').includes('启动与人格卡'),
      personaCardGone: !h4s.some(t=>t==='人设卡'),
      gateCardGone: !h4s.some(t=>t.startsWith('安全提醒')),
      bellPresent: !!document.querySelector('.qbw-app .qbw-bell'),
      gateHint: bodyText.includes('铃铛'),
    };
  })()`);
  if (!extAssert) {
    // 面板没挂起来（冷启动/侧栏入口没出来）时，这段 evaluate 会抛在
    // document.querySelector('.qbw-app').innerText 上，Runtime.evaluate 只回 exceptionDetails
    // 而不回 protocol error → 拿到 undefined → 后面每一行都 TypeError。
    // 所以先把它当成一条明确的失败断言，别让脚本崩在打印结果之前。
    check('扩展落地断言可读（.qbw-app 已挂载）', false, 'extAssert undefined');
  } else {
  check('扩展：QQ 渠道卡在（原平台板块的内容，注册表驱动）', extAssert.qqCard);
  check('扩展：B站 渠道卡在', extAssert.biliCard);
  check('扩展：卡上写了接入方式（内置/适配器/预留）', extAssert.registryAccess);
  // QQ 的启动/重启/停止是全仓独一份（coreecho-qq 的 QQTab.js:487 只有重启），
  // 所以它们必须在这张卡上，不能被砍掉。
  check('扩展：QQ 卡上有 启动/重启/停止 三钮（全仓独一份的启停）', extAssert.qqStartBtns);
  check('扩展：「本体引擎」卡在（语音/向量不是渠道，指去各自页）', extAssert.engineCard && extAssert.engineGoesOwnPage);
  check('扩展：「全局层」卡在', extAssert.globalCard);
  check('扩展：「一键启动 CoreEcho」勾选组紧接在渠道卡下面（同一屏）', extAssert.launchGroup && extAssert.launchBtn && extAssert.stopBtn);
  check('扩展：「加载 QQ 账号」钮随启动组在这页（全仓独一份）', extAssert.accountBtn);
  check('扩展：隐藏黑框与启动成功弹窗两个勾在', extAssert.hideConsole && extAssert.startupNotify);
  check('扩展：SnowLuma 安装卡在', extAssert.snowlumaCard);
  check('扩展：二级胶囊里不再有「QQ」（P2-2c 已搬进 coreecho-qq）', extAssert.noQQ, JSON.stringify(extAssert.subs));
  check('扩展：二级胶囊里也不再有「B站」（P3-B 已搬进 coreecho-bili，本板块无二级页）', extAssert.noBili, JSON.stringify(extAssert.subs));
  check('扩展：回落卡没在正常路径上露出来（渠道 bundle 启用中）', extAssert.noMovedCard);
  // 本轮的承重墙：一渠道一张卡。详设入口只留渠道卡那枚（v3 已砍扩展包卡上的第二枚），
  // v4 进一步把扩展包管理块并进渠道卡，功能扩展一节不再重复列渠道包。
  check('扩展：扩展包卡上的第二枚「详细设置 →」已砍（入口只留渠道卡那枚）', extAssert.extDetailBtnGone, JSON.stringify(extAssert.extDetailBtnGone));
  check('扩展：QQ 渠道卡已内嵌扩展包管理（能力行 + 配置 JSON 在同一张卡）', extAssert.qqCardExtBlock);
  check('扩展：B站 渠道卡已内嵌扩展包管理', extAssert.biliCardExtBlock);
  check('扩展：功能扩展一节只剩非渠道包（QQ/B站 不再各占两张卡）',
    Array.isArray(extAssert.extSectionNames) && !extAssert.extSectionNames.includes('QQ') && !extAssert.extSectionNames.includes('B站'),
    JSON.stringify(extAssert.extSectionNames));
  check('扩展：跨卡指路句已消失（v4 合并后不需要指路）', extAssert.extSectionNoPointerHint);
  check('扩展：侧栏不再有「平台」板块（v3 并入本板块）', extAssert.platformBoardGone, `板块数=${extAssert.boardsCount}`);
  check('扩展：板块总数 = 4（心智/记忆/扩展/维护）', extAssert.boardsCount === 4, `实际=${extAssert.boardsCount}`);
  check('扩展：「去平台页 →」指路钮已砍（指的就是同一屏）', extAssert.goPlatformGone);
  check('扩展：语音分支勾不在启动组（启停归语音页）', extAssert.noVoiceCheckbox);
  check('扩展：向量记忆勾不在启动组（启停归记忆页）', extAssert.noVectorCheckbox);
  check('扩展：角色区仍在「心智」板块（这里不该有「全部角色」）', extAssert.charsGone);
  check('扩展：旧标题「启动与人格卡」已消失', extAssert.oldTitleGone);
  check('扩展：「人设卡」独立卡已消失', extAssert.personaCardGone);
  check('扩展：「安全提醒」列表卡已砍掉（与右上角铃铛同源）', extAssert.gateCardGone && extAssert.bellPresent);
  // 未决提醒的数字与指路是数据门控的（/gate-events 异步回来才有），所以只在
  // 后端确实有未决事件时才要求那句话出现；判据以后端为准（PITFALLS #130 同族）。
  let gateBackendCount = null;
  try {
    const ck = discoverDshSessionCookie(DSH);
    const r = await fetch(`${DSH}/dsh-coreecho/api/gate-events?limit=30&includeAcked=0`, { headers: { cookie: ck } });
    const j = r.ok ? await r.json() : null;
    gateBackendCount = j ? (j.events ?? []).length : null;
  } catch { gateBackendCount = null; }
  if (gateBackendCount === null) {
    check('扩展：铃铛指路句可验性（后端 gate-events 探不到）', extAssert.bellPresent, 'backend unreachable，只验铃铛在');
  } else if (gateBackendCount === 0) {
    check('扩展：无未决事件时不显示指路句（数据门控，非缺陷）', true);
  } else {
    let hintSeen = extAssert.gateHint;
    for (let i = 0; i < 40 && !hintSeen; i++) {
      hintSeen = await evaluate(`(() => (document.querySelector('.qbw-body')?.innerText||'').includes('铃铛'))()`);
      if (!hintSeen) await sleep(500);
    }
    check(`扩展：铃铛指路句在（后端有 ${gateBackendCount} 条未决事件）`, hintSeen);
  }
  await toTop();
  console.log('extensions', await shot(path.join(OUT_DIR, 'ui-extensions.png')));
  }

  // 渠道卡上的跳转按钮 = 通往渠道详设的唯一入口（IA v5 + P2-2c/P3-B 的承重墙，v3 起是全仓唯一）。
  // 它就在刚才这一屏上，不用再翻板块。
  const platDetail = await evaluate(`(() => {
    const btns=[...document.querySelectorAll('.qbw-body button')].map(e=>(e.innerText||'').trim());
    return {
      qqDetail: btns.some(t=>t.includes('详设')&&t.includes('QQ')),
      biliDetail: btns.some(t=>t.includes('详设')&&t.includes('B站')),
      text: (document.querySelector('.qbw-body')?.innerText||''),
    };
  })()`);
  check('扩展：渠道卡上有「打开 QQ 详设 →」按钮（全仓唯一入口，跳独立插件）', platDetail.qqDetail, JSON.stringify(platDetail));
  check('扩展：渠道卡上有「打开 B站 详设 →」按钮（全仓唯一入口，跳独立插件）', platDetail.biliDetail, JSON.stringify(platDetail));

  // ── 原「平台」落地页断言块（平台排版 v2 那批写的）已整块删除 ──────────────
  // 它断言的「平台」板块在 v3 里不存在了，而它的全部内容（渠道卡 / 本体引擎 / 全局层 /
  // 铃铛指路 / 角色区已迁走）已经被上面那块 extAssert 逐条接管（判据一字未改，只是换了
  // 板块与措辞）。v2 那张 ui-overview-start.png 也随之 git rm —— 平台板块没了，再留一张
  // 同名截图就是骗人的证据（PITFALLS #135 的同族：搬走的东西必须把旧落点清干净）。

  // ── 心智 落地页断言（角色区）+ 角色新建表单 ───────────────────
  await clickBoard('心智');
  const mindAssert = await evaluate(`(() => {
    const groups=[...document.querySelectorAll('.qbw-body .qbw-group')].map(e=>(e.innerText||'').replace(/[\\s▸▾]/g,''));
    const subs=[...document.querySelectorAll('.qbw-subnav-item')].map(e=>(e.innerText||'').trim());
    return {
      charsSection: groups.some(e=>e.startsWith('全部角色')),
      subs,
      hasPurpose: subs.includes('目的'),
      hasVoice: subs.includes('语音'),
      noQQ: !subs.includes('QQ'),
    };
  })()`);
  check('心智：角色区「全部角色」在落地页', mindAssert.charsSection);
  check('心智：二级胶囊含「目的」「语音」', mindAssert.hasPurpose && mindAssert.hasVoice);
  check('心智：QQ 不在心智板块（渠道详设归扩展包）', mindAssert.noQQ);
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-body button')].find(e=>(e.innerText||'').trim()==='新建角色'); b?.click(); })()`);
  await sleep(800);
  console.log('character-create', await shot(path.join(OUT_DIR, 'ui-character-create.png')));
  await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-modal button')].find(e=>(e.innerText||'').trim()==='取消'); b?.click(); })()`);
  await sleep(500);

  // ── 目的 子页（节奏/素材/重试在这里，不在 QQ 页）────────────
  await clickBoard('心智');
  check('目的 子页入口', await clickSub('目的') === 'clicked');
  const purposeAssert = await evaluate(`(() => {
    const sums=[...document.querySelectorAll('.qbw-body summary')].map(e=>(e.innerText||'').trim());
    const h4s=[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]);
    return {
      purposeCard: h4s.some(t=>t.startsWith('主动找主人 · 目的机制')),
      rhythm: sums.some(t=>t==='节奏与安静'),
      material: sums.some(t=>t==='素材与目标'),
      retry: sums.some(t=>t.startsWith('重试')),
      howItThinks: sums.some(t=>t.startsWith('它是怎么想的')),
    };
  })()`);
  // IA v5 砍批：载体状态卡已移除，不再断言 carrier。
  check('目的：主动找主人卡在', purposeAssert.purposeCard);
  check('目的：节奏与安静/素材与目标/重试 三个折叠块在', purposeAssert.rhythm && purposeAssert.material && purposeAssert.retry);
  await toTop();
  console.log('purpose', await shot(path.join(OUT_DIR, 'ui-purpose-page.png')));

  // ── 原「扩展 落地页断言」与「平台注册表卡跳转钮」两块（v2 版）已删除 ──────
  // 它们被上面那块 extAssert 接管：渠道卡 / 启停组 / SnowLuma / 扩展包边界 / 详设入口
  // 五条判据一字未改地搬了过去，只加了 v3 的三条（板块数=4、「平台」板块消失、
  // 扩展包卡上的第二枚「详细设置 →」消失）。原来的 settle 判据靠 button[title] 里
  // 出现 coreecho-qq/coreecho-bili，而 v3 起那两枚带 title 的按钮已经不在扩展包卡上了
  //  → settle 换成「功能扩展」组里真的渲染出 QQ 与 B站 两张卡。

  // ── B站 详设也已搬出本壳（P3-B）：内容断言在渠道自己的脚本里 ──
  // plugins/coreecho-bili/scripts/ui-bili-panel.mjs 承接原 :334-401 的全部 B站 断言
  // （B站 启动卡 / 账号卡 / 观看历史 / 定时分享组 / 作息窗口组 / 高级设置鱼群·口味·凭据·待审核）。

  // ── 语音 子页（表达能力 = 全局的嘴，归「心智」板块）────────────
  await clickBoard('心智');
  check('语音 子页入口', await clickSub('语音') === 'clicked');
  const voiceAssert = await evaluate(`(() => {
    const h4s=[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]);
    return { switches: h4s.some(t=>t==='语音开关'), selftest: h4s.some(t=>t==='语音自检') };
  })()`);
  check('语音：开关卡 + 自检卡在', voiceAssert.switches && voiceAssert.selftest);
  await toTop();
  console.log('voice', await shot(path.join(OUT_DIR, 'ui-voice.png')));

  // ── 维护 落地页断言（诊断 + 全部参数）────────────────────────
  await clickBoard('维护');
  await ensureNoModal('before-diag');
  // 体检卡/路径卡整块由 diag 门控（DiagnosticsTab.js:147 `diag ? … : null`，
  // diag 初值 null :13，要等 /diagnostics 回来 :21）。刚切过来时经常还在路上，
  // 立刻断言会偶发假失败 —— 等它落地，并区分「还在读」与「读失败了」。
  // 预算：handleDiagnostics（lib/index.js:2231）串行做 ffmpeg 探测（timeout 5000）+
  // bridgeStatus() + installChecks() + 三个 portOpen(…,800)，冷启动最坏 ~9s；
  // 20 轮 ×500ms=10s 太紧（真机实测四轮里两轮踩线假失败），放到 60 轮 = 30s。
  let diagSettled = false;
  for (let i = 0; i < 60; i++) {
    diagSettled = await evaluate(`(() => {
      const h4s=[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]);
      return h4s.some(t=>t.startsWith('体检')) && h4s.some(t=>t==='路径');
    })()`);
    if (diagSettled) break;
    await sleep(500);
  }
  if (!diagSettled) console.log('DIAG diag:', await evaluate(`(() => {
    const t=document.querySelector('.qbw-body')?.innerText||'';
    return { loading:t.includes('读取中')||t.includes('体检中'), err:(document.querySelector('.qbw-err')?.innerText||'').slice(0,200), h4s:[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]).slice(0,12) };
  })()`));
  const diagAssert = await evaluate(`(() => {
    const h4s=[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim().split('\\n')[0]);
    const groups=[...document.querySelectorAll('.qbw-body .qbw-group')].map(e=>(e.innerText||'').replace(/[\\s▸▾]/g,'').trim());
    return {
      gate: h4s.some(t=>t==='错误报告 / 限制提醒'),
      health: h4s.some(t=>t.startsWith('体检')),
      paths: h4s.some(t=>t==='路径'),
      adv: groups.some(t=>t.startsWith('高级设置')),
      fieldGroups: document.querySelectorAll('.qbw-body .qbw-group').length > 20,
    };
  })()`);
  check('维护：错误报告/限制提醒卡在', diagAssert.gate);
  check('维护：体检卡在', diagAssert.health);
  check('维护：路径卡在', diagAssert.paths);
  check('维护：高级设置（全部参数）在且字段铺开了', diagAssert.adv && diagAssert.fieldGroups);
  await toTop();
  console.log('diag-assert-shot', await shot(path.join(OUT_DIR, 'ui-diag-params.png'), true));

  // ── 头部状态胶囊点击跳转（2026-11-30，用户 m04859；2026-12-01 砍链改两枚）──────────
  // 胶囊是 button 不是挂 onClick 的 span。砍链后头部剩两枚：QQ 跳 coreecho-qq 独立面板
  // （跨 bundle 那一步在 ui-p0 里验），「B站」胶囊随 overview.bili 删除——B站 的存在感
  // 由生物钟那一枚承担（文案三态：B站生物钟 / 生物钟未跑 / B站 关），它跳「扩展」板块
  // （平台排版 v3 之后渠道卡与生物钟启停都在那一节，「平台」板块已经不存在了）。
  // 本块只管 coreecho 这一侧的事实：元素真是 button、title 说得清去哪、点了真翻页。
  await clickBoard('心智');
  const dotProbe = await evaluate(`(() => {
    const dots=[...document.querySelectorAll('.qbw-app .qbw-dots .qbw-dot')];
    return {
      total: dots.length,
      asButton: dots.filter(e=>e.tagName==='BUTTON').length,
      titles: dots.map(e=>e.getAttribute('title')||''),
      labels: dots.map(e=>(e.textContent||'').trim()),
      rippleHost: dots.some(e=>e.classList.contains('qbw-dot-link')),
    };
  })()`);
  check('胶囊：两枚都在且都是 <button>（QQ + 生物钟；「B站」胶囊已随同步通道砍掉）',
    dotProbe?.total === 2 && dotProbe?.asButton === 2, JSON.stringify(dotProbe));
  check('胶囊：每枚都写了「点了去哪」的 title',
    dotProbe?.titles?.length === 2 && dotProbe.titles.every((t) => t.includes('跳到')), JSON.stringify(dotProbe?.titles));
  check('胶囊：带 .qbw-dot-link（波纹委托的宿主表里加了它）', dotProbe?.rippleHost === true, JSON.stringify(dotProbe?.rippleHost));
  // 生物钟 那枚点了要落「扩展」板块（B站 卡与全局层卡都在这一节的开头）。按 title 找，
  // 不按文案 —— 文案跟着状态变（B站生物钟 / 生物钟未跑 / B站 关），title 恒定含「生物钟」。
  const schedDot = await evaluate(`(() => {
    const d=[...document.querySelectorAll('.qbw-app .qbw-dots .qbw-dot')]
      .find(e=>(e.getAttribute('title')||'').includes('生物钟'));
    if(!d) return 'not found';
    d.click(); return 'clicked';
  })()`);
  check('胶囊：「生物钟」点得动', schedDot === 'clicked', schedDot);
  let dotLanded = null;
  for (let i = 0; i < 40; i++) {
    dotLanded = await evaluate(`(() => {
      const on=[...document.querySelectorAll('.qbw-side .qbw-nav-item')].filter(e=>e.classList.contains('on')).map(e=>(e.innerText||'').trim());
      const h4s=[...document.querySelectorAll('.qbw-body h4')].map(e=>(e.innerText||'').trim());
      return { boardsOn: on[0]||'', biliCard: h4s.some(t=>t.startsWith('B站')), globalCard: h4s.some(t=>t.startsWith('全局层')) };
    })()`);
    if (dotLanded?.boardsOn?.startsWith('扩展')) break;
    await sleep(500);
  }
  check('胶囊：★ 点「生物钟」翻到了「扩展」板块，且 B站 卡与全局层卡在页上',
    dotLanded?.boardsOn?.startsWith('扩展') && dotLanded?.biliCard && dotLanded?.globalCard, JSON.stringify(dotLanded));
  console.log('dots-shot', await shot(path.join(OUT_DIR, 'ui-dots.png')));

  const failed = checks.filter((c) => !c.ok);
  console.log(`\nchecks: ${checks.length - failed.length}/${checks.length} pass`);
  for (const f of failed) console.log(`✗ ${f.name}`);
  if (failed.length) { console.log('✗ ui-tabs 有失败项'); process.exitCode = 1; }
  else console.log('✓ ui-tabs 全部通过');
  ws.close();
} finally {
  try { edge.kill(); } catch {}
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}
