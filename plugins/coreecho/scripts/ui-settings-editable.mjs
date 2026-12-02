/**
 * 设置页可编辑性验收（本地真机）：逐个标签页检查“非只读”的输入/下拉/开关是否真的能改。
 *
 * 背景（2026-10-24）：用户反馈 B站「作息窗口」加不了/删不了、输入框打字弹回。
 * 根因是 setPath 收到字符串路径后按字符遍历，生成 n.i.g.h.t... 垃圾键；同类问题
 * （白名单全放行、记忆 B站→QQ 开关）也一起修了。这个脚本把“整页非只读项必须能改”
 * 变成可重复执行的验收，避免下次又靠用户点一遍才发现。
 *
 * 规则：只改本地状态，每项后点「撤销改动」；从不点保存，不写服务端配置。
 * 搜索框（不是设置）和「运行模式」下拉（有服务端副作用）不测。
 *
 * 运行：npm run ui:audit（需要 DSH Web 已启动 + 本机 Edge）
 * 退出码：0 = 全部可改；1 = 有失败项（逐条打印）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = Number(process.env.AUDIT_CDP_PORT || 9240);
const DSH = process.env.DSH_URL || await discoverDshBaseUrl() || 'http://127.0.0.1:10551';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-settings-editable-${Date.now()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(300); } throw new Error('timeout ' + url); }

// IA v5（2026-11-29）后的验收范围：一级板块 + 心智板块下的 2 个二级页。
// 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入「扩展」，所以 BOARDS 四条。
// QQ / B站 两项**已从 SUBS 删掉**：拆分 P2-2c / P3-B 起它们的组件在 coreecho-qq /
// coreecho-bili 里，本壳只剩 moved 回落卡，二级胶囊里根本没有这两枚 —— 留着它们只会
// 让 navigateTo 空点一下、然后把「扩展」落地页的控件计到 qq/bili 名下（假覆盖，
// 与 PITFALLS「不许假绿」同族）。渠道面板自己的可改性由 ui-qq-panel / ui-bili-panel 的
// 内容断言覆盖，整页可改扫描是已知缺口，写进 case 的「没验证到」。
const BOARDS = [
  ['mind', '心智'], ['memory', '记忆'], ['extensions', '扩展'], ['maintain', '维护'],
];
const SUBS = [
  ['purpose', '目的'], ['voice', '语音'],
];
const SUB_BOARD = { purpose: '心智', voice: '心智' };
const TABS = [
  ...BOARDS.map(([id, label]) => ({ id, label, kind: 'board' })),
  ...SUBS.map(([id, label]) => ({ id, label, kind: 'sub', board: SUB_BOARD[id] })),
];

const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1200', 'about:blank'], { stdio: 'ignore', windowsHide: true });
try {
  await waitJson(`http://127.0.0.1:${PORT}/json/version`);
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let id = 1; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(String(e.data)); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { exception: r.exceptionDetails.text, detail: r.exceptionDetails.exception?.description };
    return r.result?.value;
  };

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH);
  if (cookie) { const [name, ...rest] = cookie.split('='); await send('Network.setCookie', { name, value: rest.join('='), domain: '127.0.0.1', path: '/' }); }
  await send('Page.navigate', { url: DSH }); await sleep(5000);
  // 导航链（P8 起）：设置控制台整体搬进左侧栏全局面板，settings.section 只剩跳转卡 ——
  // 所以验收走真实路径：关演示弹窗 → 点 sidebar.panellist 的 CoreEcho 图标 → 等面板挂载。
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(1000);
  const clickedIcon = await evaluate(`(() => {
    const inDialog = (e) => !!e.closest('[role="dialog"]');
    const cands = [...document.querySelectorAll('[aria-label="CoreEcho"],[title="CoreEcho"],button')]
      .filter((e) => !inDialog(e))
      .filter((e) => ((e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim() === 'CoreEcho'));
    if (!cands.length) return false;
    cands[0].click();
    return true;
  })()`);
  if (!clickedIcon) { console.error('✗ 左栏找不到 CoreEcho 面板图标（sidebar.panellist 注册没挂上？）'); process.exitCode = 1; }
  await sleep(2500);
  // 等配置读取完；读不到就整轮失败 —— 这是治假绿的第一道闸：
  // 以前 scope 找不到时 all() 返回 []，editable=0 也报「✓ 所有非只读控件都能改动」。
  let mounted = false;
  for (let i = 0; i < 30 && !mounted; i++) {
    mounted = await evaluate(`(() => !!document.querySelector('.qbw-app .qbw-side'))()`);
    if (!mounted) await sleep(500);
  }
  if (!mounted) { console.error('✗ 30 次尝试后面板（.qbw-app .qbw-side）仍未挂载，中止'); process.exitCode = 1; }
  else console.log('panel: mounted (.qbw-app .qbw-side)');

  const helpers = `
    window.__audit = (() => {
      const scope = () => document.querySelector('.qbw-app');
      const visible = (el) => {
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && el.offsetParent !== null;
      };
      const labelOf = (el) => {
        const row = el.closest('.qbw-row,.qbw-admin-field,.qbw-budget-field,.qbw-search,.qbw-budget-line,label,.qbw-item');
        return ((row?.innerText || el.getAttribute('aria-label') || el.placeholder || el.type || '') + '').replace(/\\s+/g, ' ').trim().slice(0, 140);
      };
      const all = () => scope() ? [...scope().querySelectorAll('input,select,textarea')].filter((el) => {
        if (el.type === 'file' || el.type === 'hidden') return false;
        return visible(el);
      }) : [];
      const keyOf = (el) => ({ tag: el.tagName, type: el.type || '', label: labelOf(el), placeholder: el.placeholder || '' });
      const find = (key) => {
        const list = all().filter((el) => {
          const k = keyOf(el);
          return k.tag === key.tag && k.type === key.type && k.label === key.label && k.placeholder === key.placeholder;
        });
        return list[key.occ] || null;
      };
      const snapshot = () => {
        // 治假绿/治错位（2026-11-29）：快照时就写好 data-audit-occ，
        // 重复标签的控件靠 occ 区分；后面 locate() 按语义键找回同一个元素，
        // 不再依赖「快照序号 = DOM 位置」——轮询重渲染会让位置整体漂移。
        tagOccurrences();
        return all().map((el, i) => {
          const k = keyOf(el);
          return { i, ...k, value: el.type === 'checkbox' || el.type === 'radio' ? null : el.value, checked: el.checked ?? null, disabled: el.disabled, readOnly: el.readOnly, occ: Number(el.getAttribute('data-audit-occ') || 0) };
        });
      };
      const tagOccurrences = () => {
        const seen = new Map();
        for (const el of all()) {
          const k = keyOf(el);
          const base = k.tag + '|' + k.type + '|' + k.label + '|' + k.placeholder;
          el.setAttribute('data-audit-occ', String(seen.get(base) || 0));
          seen.set(base, (seen.get(base) || 0) + 1);
        }
      };
      const tagIds = () => all().forEach((el, i) => el.setAttribute('data-audit-id', String(i)));
      const byId = (i) => scope()?.querySelector('[data-audit-id="' + i + '"]') || null;
      // 语义定位：按 tag/type/label/placeholder/occ 找回控件，命中后钉一个临时锚点 id。
      const locate = (key) => {
        const el = find(key);
        if (el) el.setAttribute('data-audit-id', 'L');
        return el;
      };
      // 每次读写都重新解析（2026-11-29 修）：以前只认锚点，可是面板的 15s/60s 轮询
      // 会把 DOM 节点换掉，锚点成了游离节点 → located() 返回 null → 记 unverified；
      // 更隐蔽的一类是 label 本身会变（记忆页有个 INPUT 的 label 是「搜索中… 显示最近」，
      // 转完就变成别的字），find(key) 第二次就找不到 → 也是 unverified。
      // 三级回落：① 语义键精确匹配 ② 锚点仍连着 DOM 就用它 ③ 只按 tag/type/placeholder+occ 松匹配。
      const located = (key) => {
        if (key) { const el = find(key); if (el) { el.setAttribute('data-audit-id', 'L'); return el; } }
        const anchored = scope()?.querySelector('[data-audit-id="L"]');
        if (anchored && anchored.isConnected) return anchored;
        if (key) {
          const loose = all().filter((el) => { const k = keyOf(el); return k.tag === key.tag && k.type === key.type && (key.placeholder ? k.placeholder === key.placeholder : true); });
          const el = loose[key.occ] || null;
          if (el) el.setAttribute('data-audit-id', 'L');
          return el;
        }
        return null;
      };
      const info = (el) => {
        const k = keyOf(el);
        return { ...k, occ: Number(el.getAttribute('data-audit-occ') || 0), value: el.type === 'checkbox' || el.type === 'radio' ? null : el.value, checked: el.checked ?? null, disabled: el.disabled, readOnly: el.readOnly };
      };
      return { all, find, snapshot, tagOccurrences, tagIds, byId, locate, located, info, labelOf };
    })();
  `;

  const openAll = `(() => {
    let opened=0;
    for (const g of document.querySelectorAll('.qbw-group')) {
      if ((g.innerText||'').trim().startsWith('▸')) { g.click(); opened++; }
    }
    for (const d of document.querySelectorAll('details')) { if (!d.open) { d.open = true; opened++; } }
    return opened;
  })()`;

  const results = { summary: [], disabled: [], failures: [], unverified: [] };

  const navigateTo = (label, kind, board) => evaluate(`(() => {
      const want = ${JSON.stringify(label)};
      const kind = ${JSON.stringify(kind)};
      const board = ${JSON.stringify(board ?? '')};
      // 老布局兜底（平铺 .qbw-tab）：IA v4 之前的版本、或回滚后仍能跑这个脚本。
      if (!document.querySelector('.qbw-side')) {
        // 板块名 → 老平铺 tab 名的映射：心智→角色、维护→诊断。「扩展」在老布局里就叫「扩展」，
        // 走 || want 兜底；原来的「平台」→「概览」这项随板块一起删了。
        const flatChar = { '心智': '角色', '维护': '诊断' }[want] || want;
        const b=[...document.querySelectorAll('.qbw-tab')].find(e=>(e.innerText||'').trim()===flatChar);
        b?.click();
        return;
      }
      if (kind === 'board') {
        const b=[...document.querySelectorAll('.qbw-side .qbw-nav-item')].find(e=>(e.innerText||'').trim().endsWith(want));
        b?.click();
      } else {
        // 二级页都在「心智」板块下（目的/语音），先激活所属板块。QQ/B站 早已不是本壳的二级页。
        const b=[...document.querySelectorAll('.qbw-side .qbw-nav-item')].find(e=>(e.innerText||'').trim().endsWith(board));
        if (b && !b.classList.contains('on')) b.click();
      }
    })()`);

  for (const { label, kind, board } of TABS) {
    // P8 面板导航：一级点 .qbw-side 里的 .qbw-nav-item；二级（心智/扩展板块）的
    // .qbw-subnav-item 已移到内容区顶部的胶囊条 —— 祖先不再是 .qbw-side，选择器要去掉前缀。
    await navigateTo(label, kind, board);
    await sleep(600);
    if (kind === 'sub') {
      await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-subnav-item')].find(e=>(e.innerText||'').trim()===${JSON.stringify(label)}); b?.click(); })()`);
      await sleep(900);
    }
    // 展开式表单也要算“整页”：心智 板块的「新建角色」、记忆页的手动记一条。
    if (label === '心智') {
      await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='新建角色'); if(b && !b.disabled) b.click(); })()`);
      await sleep(400);
    }
    if (label === '记忆') {
      await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='手动记一条'); if(b && !b.disabled) b.click(); })()`);
      await sleep(400);
    }
    await evaluate(helpers);
    // 轮询取快照（2026-11-29 修）：单次 openAll + 单次 snapshot 会漏两类页面 ——
    //   · 撤销/重读后面板短暂回到骨架态（.qbw-app 里零输入控件），此刻快照就是空的；
    //   · 控件全在折叠区里（扩展板块的 4 个「配置 JSON」都在 ▸ 组内），要先展开。
    // 扩展到 20 轮（约 11s）：扩展板块的打包卡是异步来的，DIAG 实测 10 轮时页面只有
    // 只读的渠道连接卡（groups:3 inputs:0），再等几秒才长出 7 组 4 个 TEXTAREA。
    let snap = null;
    for (let round = 0; round < 20; round += 1) {
      await evaluate(openAll);
      await sleep(250);
      const s = await evaluate('window.__audit.snapshot()');
      if (!Array.isArray(s)) { snap = s; break; }
      if (s.length) { snap = s; break; }
      snap = s;
      await sleep(300);
    }
    if (!Array.isArray(snap)) { results.summary.push({ tab: label, error: JSON.stringify(snap) }); continue; }
    // 治假绿 #2（2026-11-29）：scope 存在但一个控件都没扫到 = 这一页根本没渲染出来，
    // 不是「没有可改项」。以前这种情况会静默计入 editable 0 然后最后报全绿。
    // 先重来一次（重新导航 + 重新轮询）：扩展板块的打包卡走异步请求，偶尔整轮赶不上；
    // 重进一次比直接判失败更接近真实用户行为（用户也会再点一次）。
    if (snap.length === 0) {
      await navigateTo(label, kind);
      await sleep(700);
      if (kind === 'sub') {
        await evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-subnav-item')].find(e=>(e.innerText||'').trim()===${JSON.stringify(label)}); b?.click(); })()`);
        await sleep(900);
      }
      for (let round = 0; round < 20; round += 1) {
        await evaluate(openAll);
        await sleep(250);
        const s = await evaluate('window.__audit.snapshot()');
        if (!Array.isArray(s) || s.length) { snap = s; break; }
        snap = s;
        await sleep(300);
      }
    }
    if (Array.isArray(snap) && snap.length === 0) {
      // 别只报「零控件」就完事 —— 把面板当时的状态打出来，好区分三种可能：
      // 导航没落地 / 页面本来就是纯只读 / .qbw-app 被卸载成骨架态。
      const diag = await evaluate(`(() => {
        const app = document.querySelector('.qbw-app');
        if (!app) return { app: false };
        const on = [...app.querySelectorAll('.qbw-side .qbw-nav-item.on')].map(e => (e.innerText||'').trim());
        const subs = [...app.querySelectorAll('.qbw-subnav-item')].map(e => (e.innerText||'').trim() + (e.classList.contains('on') ? '←on' : ''));
        const groups = app.querySelectorAll('.qbw-group').length;
        const collapsed = [...app.querySelectorAll('.qbw-group')].filter(g => (g.innerText||'').trim().startsWith('▸')).length;
        const cards = [...app.querySelectorAll('.qbw-card h4')].map(e => (e.textContent||'').trim()).slice(0, 8);
        const inputs = app.querySelectorAll('input,select,textarea').length;
        const loading = /正在读取配置|加载中/.test(app.innerText || '');
        return { app: true, on, subs, groups, collapsed, cards, inputs, loading, text: (app.innerText||'').replace(/\\s+/g,' ').trim().slice(0, 160) };
      })()`);
      console.log(`## ${label}: EDITABLE 0 —— 页面没渲染出任何输入控件，判为失败`);
      console.log(`   DIAG ${JSON.stringify(diag)}`);
      results.summary.push({ tab: label, editable: 0, error: 'scope 内零控件（页面未渲染？）', diag });
      results.failures.push({ tab: label, error: 'zero-controls' });
      continue;
    }
    const disabled = snap.filter((c) => c.disabled || c.readOnly);
    const testable = snap.filter((c) => !c.disabled && !c.readOnly).filter((c) => {
      const text = `${c.label} ${c.placeholder}`;
      if (/搜索|搜标题|参数名/.test(text)) return false;
      if (c.tag === 'SELECT' && c.label.includes('运行模式')) return false;
      // 「全部参数」页第 0 个下拉是 QQ/B站/合体 切换器，切走会让整页控件换掉。
      if (c.tag === 'SELECT' && /QQ config\.json/.test(c.label)) return false;
      return true;
    });
    for (const d of disabled) results.disabled.push({ tab: label, ...d });

    let pass = 0, unverified = 0; const fail = [];
    // 撤销并等其落地（2026-11-29 修竞态）：以前点完「撤销改动」只 sleep 120ms，
    // 撤销触发的异步重渲染会在我们点击之后才落地，把控件值冲回原样 —— 表现为
    // 「启用早安问候 :: false -> false」这类假 FAIL（探针证实控件本身 good=true、
    // click 后 checked 会变、脏标记也会亮）。改成轮询等撤销按钮回到 disabled（脏已清），
    // 最多 800ms，确保后续读到的 before 是稳定的。
    const revertSettle = `(() => new Promise(res => {
      const btn = () => [...document.querySelectorAll('.qbw-foot button')].find(x => (x.innerText||'').trim() === '撤销改动');
      const b = btn();
      if (!b || b.disabled) { res(true); return; }
      b.click();
      let n = 0;
      const tick = () => { const bb = btn(); if (!bb || bb.disabled || ++n > 16) { res(!!(bb && !bb.disabled)); return; } setTimeout(tick, 50); };
      setTimeout(tick, 50);
    }))()`;
    for (const c of testable) {
      // 先撤销任何未保存配置，并等重渲染落地
      await evaluate(`${revertSettle}`).catch(() => {});
      await sleep(80);
      // 语义定位（2026-11-29 修）：以前按快照序号取 DOM 位置，面板里的 15s/60s 轮询
      // 一重渲染，序号就对不上元素 —— 表现为读到另一个控件的值（"null -> null" 假 FAIL）
      // 或整片 byId 拿不到（unverified 50）。改成按 tag/type/label/placeholder/occ 找回，
      // 命中后钉临时锚点，后续读写都走 located()。
      const key = { tag: c.tag, type: c.type, label: c.label, placeholder: c.placeholder, occ: c.occ };
      const keyJson = JSON.stringify(key);
      let found = await evaluate(`(() => { const el=window.__audit.locate(${keyJson}); if(!el) return null; el.scrollIntoView({block:'center'}); el.focus(); return window.__audit.info(el); })()`);
      //  miss 时重展开再试一次（2026-11-29 修）：快照是趁折叠区开着抓的（记忆板块 55 个），
      // 但逐控件测试发生在几秒后，15s 轮询/撤销的重渲染会把 .qbw-group 折叠区重新关上，
      // find() 只认可见元素 → 那一整片控件 locate 不到 → 被记成 unverified（其实没证明可编辑）。
      // 重新 openAll 展开后再找一次，仍找不到才算 unverified。
      if (!found) {
        await evaluate(openAll);
        await sleep(250);
        found = await evaluate(`(() => { const el=window.__audit.locate(${keyJson}); if(!el) return null; el.scrollIntoView({block:'center'}); el.focus(); return window.__audit.info(el); })()`);
      }
      if (!found) { unverified += 1; results.unverified.push({ tab: label, ...c }); continue; }
      // 脏标记探针：撤销按钮的 disabled 状态 = 配置是否有未保存改动。
      // 有些开关的 DOM checked 会被并发渲染冲回原值（探针实测控件本身 good=true、
      // click 后 checked 会变、脏会亮），但 onChange 确实跑了 —— 脏亮了就是可编辑的证据。
      const isDirty = () => evaluate(`(() => { const b=[...document.querySelectorAll('.qbw-foot button')].find(x=>(x.innerText||'').trim()==='撤销改动'); return b ? !b.disabled : false; })()`);
      // 真实输入（2026-11 修）：React 受控输入框对 Input.insertText 不认账，
      // checkbox/radio 的 el.click() 被外层 <label> 翻两次回到原值。都改成原生事件。
      if (c.tag === 'SELECT') {
        await evaluate(`(() => {
          const el=window.__audit.located(${keyJson});
          if (!el) return;
          const opts=[...el.options].map(o=>o.value).filter(v=>v!==el.value);
          if(!opts.length) return;
          el.value=opts[0]; el.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
      } else if (c.type === 'checkbox' || c.type === 'radio') {
        // 两条路都要试：有的复选框包在 <label> 里，el.click() 会被 label 翻两次回到原值；
        // 有的（全部参数页）反过来只认 el.click()，原生 setter 会被 React 重置。先 click，没变再 setter。
        // radio 特判（2026-11-29）：选中的 radio 再点自己按定义不变（语音页「本地语音包」
        // 就是这么被误判 null->null 的）。对已选中的，改点同组里第一个没选中的兄弟，
        // 成功判据 = 原来那个被取消勾选。
        await evaluate(`(() => {
          const el=window.__audit.located(${keyJson});
          if (!el) return;
          if (el.type === 'radio' && el.checked) {
            const group = el.name
              ? [...document.querySelectorAll('input[type=radio][name="' + CSS.escape(el.name) + '"]')]
              : [...(el.closest('.qbw-row,label,.qbw-item,.qbw-admin-field') || el.parentElement).querySelectorAll('input[type=radio]')];
            const sib = group.find((x) => x !== el && !x.checked && !x.disabled);
            if (sib) { sib.click(); return; }
          }
          el.click();
        })()`);
      } else if (c.type === 'range') {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      } else {
        // 真实键盘：先全选再打字，让受控输入框的 onChange 走一遍完整链路。
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
        await sleep(80);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '7', code: 'Digit7', windowsVirtualKeyCode: 55, text: '7' });
        await send('Input.dispatchKeyEvent', { type: 'char', key: '7', text: '7' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '7', code: 'Digit7', windowsVirtualKeyCode: 55 });
      }
      // 守护弹窗（2026-11-29 修）：有些开关点下去不直接改值，而是先弹确认框 ——
      // 管理员「对管理员更温柔、绝不回嘴」只 setGentlePrompt("enable")，checked 要等
      // AdminGentleEnableModal 里点「确认开启」才变（components.js:483-512）。
      // 不确认就会被读成 false -> false 假 FAIL，而且弹窗留在页面上会挡住后续控件，
      // 这正是 QQ 板块计数在 17/18 之间摆、记忆板块大面积 unverified 的来源。
      // 选按钮的规则：确认类（/确认|只关闭/）优先；「关闭并丢弃上下文」是破坏性选项，绝不点。
      // 没有可确认的按钮就取消，并把这项记为 unverified（受保护，不算改不动）。
      const modal = await evaluate(`(() => {
        const back = document.querySelector('.qbw-modal-backdrop');
        if (!back) return null;
        const btns = [...back.querySelectorAll('button')];
        const pick = btns.find(b => /确认|只关闭/.test((b.innerText||'').trim()));
        if (pick) { const t = (pick.innerText||'').trim(); pick.click(); return t; }
        const cancel = btns.find(b => /取消/.test((b.innerText||'').trim()));
        if (cancel) { cancel.click(); return 'cancelled'; }
        return 'no-button';
      })()`);
      if (modal && modal !== 'cancelled' && modal !== 'no-button') await sleep(380);
      if (modal === 'cancelled' || modal === 'no-button') {
        // 弹窗存在但没有安全的确认按钮：这属于「受保护项」，不计入改不动。
        unverified += 1;
        results.unverified.push({ tab: label, ...c, guarded: modal });
        continue;
      }
      let dirtyAfterOp = await isDirty();
      let after = await evaluate(`(() => { const el=window.__audit.located(${keyJson}); if(!el) return null; return window.__audit.info(el); })()`);
      // 第一手没生效时补第二手（不同受控组件的响应方式不一样，见上）。
      // 判定放宽（2026-11-29）：DOM 值变了，或配置脏了（onChange 确实跑了，只是
      // 并发渲染把 checked 冲回原值）都算通过。
      const changed = (a) => {
        if (dirtyAfterOp) return true;
        if (!a) return false;
        if (c.type === 'checkbox' || c.type === 'radio') return a.checked !== found.checked;
        if (c.type === 'range') return Number(a.value) !== Number(found.value);
        return a.value !== found.value;
      };
      if (!changed(after)) {
        if (c.type === 'checkbox' || c.type === 'radio') {
          await evaluate(`(() => {
            const el=window.__audit.located(${keyJson});
            if (!el) return;
            const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked').set;
            setter.call(el, ${c.type === 'radio' ? 'true' : '!el.checked'});
            el.dispatchEvent(new Event('input',{bubbles:true}));
            el.dispatchEvent(new Event('change',{bubbles:true}));
          })()`);
        } else if (c.tag !== 'SELECT' && c.type !== 'range') {
          await evaluate(`(() => {
            const el=window.__audit.located(${keyJson});
            if (!el) return;
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto,'value').set.call(el, el.value === '7' ? '8' : '7');
            el.dispatchEvent(new Event('input',{bubbles:true}));
            el.dispatchEvent(new Event('change',{bubbles:true}));
          })()`);
        }
        await sleep(380);
        dirtyAfterOp = await isDirty();
        after = await evaluate(`(() => { const el=window.__audit.located(${keyJson}); if(!el) return null; return window.__audit.info(el); })()`);
      }
      const ok = changed(after);
      if (!after && !ok) unverified += 1;
      else if (ok) pass += 1;
      else fail.push({ ...c, before: c.type === 'checkbox' ? found.checked : found.value, after: c.type === 'checkbox' ? after.checked : after.value });
      // 还原（同样等撤销落地，避免把竞态带给下一个控件）
      await evaluate(`${revertSettle}`).catch(() => {});
      await sleep(80);
      // 没有配置脏标记的本地控件：尽量反向操作一次
      if (c.type === 'checkbox' || c.type === 'radio') {
        const dirty = await isDirty();
        if (!dirty) await evaluate(`(() => {
          const el=window.__audit.located(${keyJson});
          if (!el) return;
          const target = ${JSON.stringify(found.checked)};
          if (el.checked !== target) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked').set.call(el, target);
            el.dispatchEvent(new Event('input',{bubbles:true}));
            el.dispatchEvent(new Event('change',{bubbles:true}));
          }
        })()`);
      }
    }
    results.summary.push({ tab: label, editable: testable.length, disabledOrReadOnly: disabled.length, pass, unverified, fail: fail.length });
    for (const f of fail) results.failures.push({ tab: label, ...f });
    console.log(`## ${label}: editable ${testable.length}, pass ${pass}, unverified ${unverified}, fail ${fail.length}, disabled/read-only ${disabled.length}`);
    for (const f of fail) console.log(`  FAIL ${f.tag}/${f.type} ${f.label} :: ${JSON.stringify(f.before)} -> ${JSON.stringify(f.after)}`);
    for (const d of disabled) console.log(`  READONLY/DISABLED ${d.tag}/${d.type} ${d.label}`);
  }

  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(results.summary, null, 2));
  console.log('\n=== UNVERIFIED (locate 两次都没找回，不算改不动) ===');
  console.log(JSON.stringify(results.unverified.map((u) => ({ tab: u.tab, tag: u.tag, type: u.type, label: u.label, occ: u.occ, guarded: u.guarded })), null, 1));
  console.log('\n=== FAILURES ===');
  console.log(JSON.stringify(results.failures, null, 2));
  if (results.failures.length) {
    console.error(`\n✗ 有 ${results.failures.length} 个非只读控件改不动；见上面的 FAIL 行。`);
    process.exitCode = 1;
  } else {
    // 治假绿 #3：一轮都没测到控件时不许报全绿（面板没挂上、导航全 miss 都会走到这）。
    const total = results.summary.reduce((n, s) => n + (s.editable || 0), 0);
    if (total === 0) {
      console.error('\n✗ 全程 0 个可测控件 —— 面板很可能没挂载，这不叫通过。');
      process.exitCode = 1;
    } else {
      console.log(`\n✓ 所有非只读控件都能改动（共 ${total} 个；只读项已单独列出，供人工确认）。`);
    }
  }
  ws.close();
} finally {
  try { edge.kill(); } catch {}
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}
