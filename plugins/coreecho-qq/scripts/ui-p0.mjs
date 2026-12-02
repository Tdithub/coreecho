/**
 * P0.5 真机验证：「1 图标 + 内部跳转」（m01349 定案）这条路走不走得通。
 *
 * 方案要成立，必须同时满足四件事：
 *   ① coreecho-qq **不再**往 sidebar.panellist 注册 —— 侧栏只有 CoreEcho 一枚渠道图标；
 *   ② coreecho 平台页的「打开 QQ 详设 →」按钮能把中央栏**整栏切到另一个 bundle 的面板**
 *      （ctx.layout.selectPanel("coreecho-qq") 跨 bundle 生效 —— 这是整个方案的承重墙）；
 *   ③ 跳过去的面板照样能打 coreecho 宿主的 /dsh-coreecho/api 路由（跨 bundle 复用后端 URL）；
 *   ④ 面板里能跳回 CoreEcho（进得来还得出不去，否则用户被困在渠道页）。
 * 顺带 ⑤ 停用/未安装渠道 bundle 时，按钮要能落回内置子页（goTab 兜底）—— 本脚本只验
 *      「按钮存在且两条路都有」，停用态的行为在 README 的 P0 记录里（set_bundle 已验通）。
 *
 * 历史：P0（commit 54c3cf2）验的是「3 图标各开一栏」，7/7 通过；本脚本把它升级成 1 图标形态，
 * 同一份承重结论（独立整栏面板 + 跨 bundle URL）仍然被 ②③ 覆盖，只是入口换了位置。
 *
 * 运行：node plugins/coreecho-qq/scripts/ui-p0.mjs
 * 输出：plugins/coreecho-qq/docs/ui-p0-<step>.png
 * 判读：② 失败而 ① 成功 = selectPanel 不认跨 bundle 的 key，1 图标方案作废，退回 3 图标
 *      （把 client-src/index.js 里注释掉的 sidebar.panellist 注册放回来即可）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDshSessionCookie } from '../../../src/dsh-client.js';
import { discoverDshBaseUrl } from '../../../src/dsh-port.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9227;
const DSH = process.env.DSH_URL || (await discoverDshBaseUrl()) || 'http://127.0.0.1:3080';
const PROFILE = path.join(os.tmpdir(), `dsh-ui-p0-${Date.now()}`);
const OUT_DIR = path.join(import.meta.dirname, '..', 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJson(url, ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(300); } throw new Error('timeout'); }

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? '✓' : '✗'} ${name}${ok || detail === undefined ? '' : `  [${detail}]`}`); return Boolean(ok); };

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
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
      consoleErrors.push((m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 300));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      consoleErrors.push('exception: ' + (m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || '').slice(0, 300));
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT_DIR, `ui-p0-${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  📷 ${path.relative(process.cwd(), file)}`);
  };

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const cookie = discoverDshSessionCookie(DSH); const [cname, ...crest] = cookie.split('=');
  await send('Network.setCookie', { name: cname, value: crest.join('='), domain: '127.0.0.1', path: '/' });
  await send('Page.navigate', { url: DSH }); await sleep(5000);
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='知道了')||[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='继续'); if(b)b.click(); })()`);
  await sleep(1200);

  // ── 进 CoreEcho 面板，等挂载（预算 30s：冷启动 + 桥接在路上时 /overview 可能要十几秒）──
  const clickedCore = await evaluate(`(() => {
    const b = [...document.querySelectorAll('button,[role="button"],a,[aria-label],[title]')]
      .filter(e => !e.closest('[role="dialog"]'))
      .find(e => ((e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim()) === 'CoreEcho');
    if (!b) return 'not found';
    b.click(); return 'clicked';
  })()`);
  check('① 侧栏有 CoreEcho 图标且点得动', clickedCore === 'clicked', clickedCore);

  let mounted = false;
  for (let i = 0; i < 60; i++) {
    mounted = await evaluate(`!!document.querySelector('.qbw-app')`);
    if (mounted) break;
    await sleep(500);
  }
  check('① CoreEcho 面板 30 秒内挂载', mounted, mounted ? '' : 'no .qbw-app after 30s');

  // ── ① 侧栏不该再有「QQ 渠道」这枚图标（1 图标方案的定义）──
  // .qbw-app 挂载 ≠ 面板就绪：五板块与平台三卡都要等 /overview 数据回来才渲染。
  // 所以这里 settle 等到五板块出现（预算 30s），判据全用文本/类名轮询（PITFALLS #130 的教训）。
  let sidebar = null;
  for (let i = 0; i < 60; i++) {
    sidebar = await evaluate(`(() => {
      const labels = [...document.querySelectorAll('button,[role="button"],a,[aria-label],[title]')]
        .filter(e => !e.closest('[role="dialog"]'))
        .map(e => (e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim());
      return {
        qqIcon: labels.filter(t => t === 'QQ 渠道' || t.includes('取消固定QQ')).length,
        coreecho: labels.filter(t => t === 'CoreEcho').length,
        boards: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].map(e => (e.innerText||'').trim()),
      };
    })()`);
    if ((sidebar?.boards?.length ?? 0) >= 4) break;
    await sleep(500);
  }
  console.log('\n=== 侧栏 / 板块 ===');
  console.log(JSON.stringify(sidebar, null, 1));
  check('① 侧栏没有「QQ 渠道」图标（渠道 bundle 不占栏）', sidebar?.qqIcon === 0, `qqIcon=${sidebar?.qqIcon}`);
  check('① CoreEcho 四板块仍在（平台排版 v3：平台并入扩展）', (sidebar?.boards?.length ?? 0) >= 4, JSON.stringify(sidebar?.boards));

  // ── ② 扩展页那张渠道卡上的「打开 QQ 详设 →」按钮，点了要整栏切到 coreecho-qq 的面板 ──
  // 平台排版 v3（用户 m05130）之后「平台」板块不存在了：渠道连接卡是「扩展」板块的第一节，
  // 这也是全仓唯一的详设入口（扩展包卡上那枚第二入口已砍成指路）。
  // 按钮门控在 overview.platforms + extensions 数据上，同样要 settle。
  let btnProbe = null;
  for (let i = 0; i < 60; i++) {
    btnProbe = await evaluate(`(() => {
      const btns = [...document.querySelectorAll('.qbw-app button')]
        .map(e => (e.innerText||'').trim())
        .filter(t => t.includes('详设'));
      return { detailButtons: btns };
    })()`);
    if ((btnProbe?.detailButtons ?? []).some((t) => t.includes('QQ'))) break;
    await sleep(500);
  }
  console.log('\n=== 扩展页渠道卡的详设按钮 ===');
  console.log(JSON.stringify(btnProbe, null, 1));
  check('② 扩展页的渠道卡上有「打开 QQ 详设 →」按钮', (btnProbe?.detailButtons ?? []).some((t) => t.includes('QQ')), JSON.stringify(btnProbe?.detailButtons));

  const jumped = await evaluate(`(() => {
    const b = [...document.querySelectorAll('.qbw-app button')]
      .filter(e => (e.innerText||'').includes('详设') && (e.innerText||'').includes('QQ'))
      .find(Boolean);
    if (!b) return 'not found';
    b.click(); return 'clicked';
  })()`);
  check('② 点得动', jumped === 'clicked', jumped);
  await sleep(1500);
  // 失败可见探针：openMonitorPanel 把 selectPanel 的抛错原文挂在 globalThis.__qbwPanelErr，
  // 返回 true 则不写。这里读它区分「渠道 bundle 没装/停用（key 未注册）」和「机制坏了」。
  const jumpTrace = await evaluate(`(() => ({
    panelErr: globalThis.__qbwPanelErr ?? null,
    activeBoard: [...document.querySelectorAll('.qbw-side .qbw-nav-item')].map(e => (e.innerText||'').trim() + (e.className.includes('on') || e.getAttribute('aria-current') ? '*' : '')),
  }))()`);
  console.log('  jump trace:', JSON.stringify(jumpTrace));

  // 等整栏切换。P2-2c 起判据换类名：渠道面板现在也是 .qbw-app.qbw-channel（主题变量挂在
  // .qbw-app，不包它深色模式会退色），所以「.qbw-app 不在」不能再当「coreecho 壳已卸载」的证据。
  // 真正的判别器：.qbw-side 是 coreecho 壳独有的纵向板块条，渠道面板不画它；.qbw-channel 反之。
  // 这是 coreecho↔coreecho-qq 的集成回归脚本，读的本来就是这条边界 —— 跨读兄弟 bundle 的类名
  // 在此处是刻意的（生产代码不这么写，ui-plugin.md 禁令针对的是生产插件，不是这套验收脚手架）。
  let landed = null;
  for (let i = 0; i < 40; i++) {
    landed = await evaluate(`(() => {
      const text = document.body.innerText || '';
      return {
        channel: !!document.querySelector('.qbw-channel'),
        title: text.includes('QQ 渠道详设'),
        coreechoSide: !!document.querySelector('.qbw-side'),
        jumpBack: text.includes('回跳自测（P0.5）'),
      };
    })()`);
    if (landed?.channel && landed?.title) break;
    await sleep(500);
  }
  console.log('\n=== ② 跳转落点 ===');
  console.log(JSON.stringify(landed, null, 1));
  check('② ★ 整栏切到了 coreecho-qq 自己的面板（跨 bundle selectPanel 成立）', landed?.channel && landed?.title, JSON.stringify(landed));
  check('② 离开后 coreecho 的板块条 .qbw-side 已不在（是整栏替换，不是叠一层）', landed?.coreechoSide === false, `coreechoSide=${landed?.coreechoSide}`);
  check('② 自测说明段常驻可见（P2-2c 起移出折叠 details，innerText 才读得到）', landed?.jumpBack, JSON.stringify(landed?.jumpBack));
  await shot('01-panel-via-jump');

  // ── ③ 渠道面板照旧能打 coreecho 宿主的后端 URL ──
  // P2-2c 起探针挂载自动跑一次（渠道壳的 useEffect），脚本不点按钮，只轮询屏幕结论。
  // 文案对齐渠道壳的实际渲染：probe.loading 时按钮文字是「读取中…」（没有 URL 后缀），
  // StatusDot 在桥接正常时写「QQ 桥接」（不是「QQ 桥接运行中」）。
  let net = null;
  for (let i = 0; i < 60; i++) {
    net = await evaluate(`(() => {
      const text = document.body.innerText || '';
      return {
        ok: text.includes('✓ 拿到了 coreecho 宿主的 /overview 响应'),
        fail: text.includes('✗ 调不到宿主路由'),
        stillLoading: text.includes('读取中…'),
        errLine: (text.match(/HTTP \\d+[^\\n]{0,120}|[^\\n]{0,80}没有响应[^\\n]{0,80}/i) || [''])[0].slice(0, 200),
        bridgeRow: (text.match(/QQ 桥接[\\s\\S]{0,40}/) || [''])[0].replace(/\\s+/g, ' ').slice(0, 90),
      };
    })()`);
    if (net?.ok || net?.fail) break;
    await sleep(500);
  }
  console.log('\n=== ③ 宿主路由连通性 ===');
  console.log(JSON.stringify(net, null, 1));
  check('③ 渠道 bundle 的 client 调通了 coreecho 宿主的 /dsh-coreecho/api/overview', net?.ok, net?.errLine || (net?.stillLoading ? 'still loading after 30s' : 'no verdict'));
  await shot('02-panel-verdict');

  // ── ④ 面板里跳回 CoreEcho ──
  const back = await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => (e.innerText||'').trim() === '跳回 CoreEcho');
    if (!b) return 'not found';
    b.click(); return 'clicked';
  })()`);
  check('④ 面板里有「跳回 CoreEcho」按钮且点得动', back === 'clicked', back);
  // settle 判据必须是「壳 + 四板块 + 落在扩展板块」三者齐全：.qbw-app 一挂载就 break 会把
  // 尚在加载的侧条/落地页误判成坏了（PITFALLS #130 同一类错，本轮 11/12 就栽在这里）。
  // P2-2c 起「壳」的判据是 .qbw-side（coreecho 独有的板块条）—— .qbw-app 渠道面板也有，不能再当证据。
  // 平台排版 v3 起原来那句 `text.includes('平台接入')` 的判据失效（PAGE_META 里 platforms 那项
  // 已随板块删掉），换成「板块条上有四块且当前激活的是扩展板块」——扩展板块是 DEFAULT_TAB，
  // 渠道卡就在它第一节，所以这条断言同时证了「进得来也出得去」和「落点对」。
  const probeReturn = `(() => {
    const text = document.body.innerText || '';
    const items = [...document.querySelectorAll('.qbw-side .qbw-nav-item')];
    return {
      side: !!document.querySelector('.qbw-side'),
      channel: !!document.querySelector('.qbw-channel'),
      boards: items.map(e => (e.innerText||'').trim()),
      onExt: (items.find(e => e.classList.contains('on'))?.innerText||'').trim().startsWith('扩展'),
      qqCard: [...document.querySelectorAll('.qbw-body h4')].some(e => (e.innerText||'').trim().startsWith('QQ')),
    };
  })()`;
  let returned = null;
  for (let i = 0; i < 60; i++) {
    returned = await evaluate(probeReturn);
    if (returned?.side && (returned?.boards?.length ?? 0) >= 4) break;
    await sleep(500);
  }
  // 面板是重新挂载的，理论上落回 DEFAULT_TAB=extensions；万一落在别的板块，点「扩展」再等一次，
  // 因为这条断言要证的是「进得来也出得去」，不是「记住上次板块」。
  if (returned?.side && !returned?.onExt) {
    await evaluate(`(() => {
      const b = [...document.querySelectorAll('.qbw-side .qbw-nav-item')].find(e => (e.innerText||'').trim().startsWith('扩展'));
      if (b) b.click();
    })()`);
    for (let i = 0; i < 40; i++) {
      returned = await evaluate(probeReturn);
      if (returned?.onExt) break;
      await sleep(500);
    }
  }
  console.log('\n=== ④ 跳回 CoreEcho ===');
  console.log(JSON.stringify(returned, null, 1));
  check('④ 回到 CoreEcho 面板，扩展板块在且渠道卡落地（进得来也出得去）', returned?.side && !returned?.channel && returned?.onExt && returned?.qqCard && (returned?.boards?.length ?? 0) >= 4, JSON.stringify(returned));
  await shot('03-back-to-coreecho');

  // ── ⑤ 控制台报错 ──
  console.log('\n=== ⑤ 页面 console 错误 / 未捕获异常 ===');
  console.log(consoleErrors.length ? consoleErrors.slice(0, 12).map((s) => '  · ' + s).join('\n') : '  (none)');
  check('⑤ 页面无 console 错误 / 未捕获异常', consoleErrors.length === 0, consoleErrors[0] || '');

} catch (e) {
  check('脚本跑完没抛异常', false, e?.message);
} finally {
  edge.kill();
  // Edge 释放 user-data-dir 有延迟，立刻 rmSync 会 EPERM（真机踩过）；重试后放弃，残留只是临时目录。
  for (let i = 0; i < 6; i++) {
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch { await sleep(700); }
  }
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n=== P0.5 结果：${checks.length - failed.length}/${checks.length} ===`);
for (const f of failed) console.log(`  ✗ ${f.name}`);
if (failed.length) process.exitCode = 1;
