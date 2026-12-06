// [localpatch:desktop-host] 桌面宿主的第一个入口 —— 第一次「不靠 DSH 也能跑」。
//
// 它是什么：一个**没有 UI 的宿主进程**。读配置 → 建 runtime → 按时钟跑维护 → 收工。
// 它不是什么：没有托盘、没有窗口、没有通知、没有命令总线。那些是下一步的事，
// 现在这几十行只为证明一件事——核心离了插件壳照样活（用户 2026-12-01 的口径：
// 「CoreEcho 的设计是桌面全局助手，目前只是临时当插件用」）。
//
// 用法：
//   node desktop/main.mjs                          # 常驻，60 秒一轮
//   node desktop/main.mjs --once                   # 跑一轮就退（自检/定时任务可用）
//   node desktop/main.mjs --status                 # 只打印当前状态（只读，不跑维护、不拿写锁）
//   node desktop/main.mjs --surface pet            # 桌宠表面跑一轮：读脑线 → 决策 → 打印动作（dryRun，不发）
//   node desktop/main.mjs --surface pet --live     # 真发（还要 COREECHO_PET_SEND=1 才肯动手，双闸）
//   node desktop/main.mjs --surface qq             # QQ 表面跑一轮（dryRun，不发）
//   node desktop/main.mjs --surface qq --live      # 暂拒绝：桌面宿主缺少会话授权来源
//   node desktop/main.mjs --data-dir D:\echo-data  # 换数据目录
//
// 写者互斥：常驻与 --once 都会先拿 `state/core.lock`（见 runtime/lock.js）。同一数据目录
// 只允许一个写者——记忆卡的唯一写者铁律，在进程这一层靠这把锁兜住；拿不到就退 1 并报 `lock.busy`。
//
// 数据目录的默认值：Windows 走 %APPDATA%/coreecho，其他平台走 ~/.coreecho；
// 也可以用环境变量 COREECHO_DATA_DIR 覆盖。布局由 runtime/paths.js 决定，这里不复述。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { createCoreRuntime } from '../runtime/index.js';
import { acquireLock } from '../runtime/lock.js';
import { moodValence } from '../core/index.js?rev=20261206-v14';
import { createBrainline } from '../src/brainline.js?rev=20261206-v14';
import { sendToCoo } from '../plugins/coreecho-plus/lib/coopanion-bridge.js?rev=20261206-v14';
import { createSurfaceRuntime } from '../surface/index.js';
import { createPetAdapter } from '../surface/adapters/pet.js';
import { createQqAdapter } from '../surface/adapters/qq.js';
// [localpatch:agent-surface] 醒睡 + 工具（agent 层）接进独立 surface：queryCore（感知）→ assistant（工具）。
import { createAgent } from '../src/agent-runtime.js?rev=20261206-v14';
import { discoverLocalModels, buildLocalComplete } from '../src/local-models.js?rev=20261206-v14';
import { composeDecisionTrace } from '../src/decision-trace.js?rev=20261206-v14';
import { resolveInfoFlow } from '../src/info-flow.js?rev=20261206-v14';

const TICK_INTERVAL_MS = 60 * 1000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;

function defaultDataDir() {
  const fromEnv = String(process.env.COREECHO_DATA_DIR ?? '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  const appData = String(process.env.APPDATA ?? '').trim();
  if (process.platform === 'win32' && appData) return path.join(appData, 'coreecho');
  return path.join(os.homedir(), '.coreecho');
}

function parseArgs(argv) {
  const out = { once: false, status: false, help: false, dataDir: '', surface: '', live: false, agent: false, agentModel: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--once') out.once = true;
    else if (arg === '--status') out.status = true;
    else if (arg === '--live') out.live = true;
    else if (arg === '--agent') out.agent = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--data-dir') { out.dataDir = String(argv[i + 1] ?? ''); i += 1; }
    else if (arg.startsWith('--data-dir=')) out.dataDir = arg.slice('--data-dir='.length);
    else if (arg === '--surface') { out.surface = String(argv[i + 1] ?? ''); i += 1; }
    else if (arg.startsWith('--surface=')) out.surface = arg.slice('--surface='.length);
    else if (arg === '--agent-model') { out.agentModel = String(argv[i + 1] ?? ''); i += 1; }
    else if (arg.startsWith('--agent-model=')) out.agentModel = arg.slice('--agent-model='.length);
    else throw new Error(`未知参数：${arg}（用 --help 看用法）`);
  }
  return out;
}

/** 读 dataDir/config.json；坏文件不吞（报出来，然后按空配置继续，别让一个逗号把助手打死）。 */
function readConfig(dataDir, warn) {
  const file = path.join(dataDir, 'config.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      memoryCard: parsed.memoryCard && typeof parsed.memoryCard === 'object' ? parsed.memoryCard : {},
      core: parsed.core && typeof parsed.core === 'object' ? parsed.core : {},
    };
  } catch (error) {
    warn(`config.json 解析失败，按空配置继续：${error?.message ?? error}`);
    return {};
  }
}

/** 日志：追加写 state/core-desktop.log，超过 5MB 滚一份 .1（只留一代，够查最近的错）。 */
function createLogger(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return (message) => {
    const line = `[${new Date().toISOString()}] ${String(message)}`;
    try {
      if (fs.statSync(file).size > LOG_MAX_BYTES) {
        try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
        fs.renameSync(file, `${file}.1`);
      }
    } catch {}
    try { fs.appendFileSync(file, `${line}\n`, { encoding: 'utf8' }); } catch {}
    // 前台跑的时候也要看得见：不接 stderr 的宿主（双击、计划任务）只看文件。
    try { process.stderr.write(`${line}\n`); } catch {}
  };
}

function printHelp() {
  process.stdout.write([
    'coreecho 桌面宿主（无 UI）',
    '',
    '  node desktop/main.mjs [--data-dir DIR]           常驻，60 秒一轮维护',
    '  node desktop/main.mjs [--data-dir DIR] --once    跑一轮就退（退出码 0/1）',
    '  node desktop/main.mjs [--data-dir DIR] --status  打印状态后退出（只读）',
    '  node desktop/main.mjs [--data-dir DIR] --surface pet         桌宠表面跑一轮（dryRun：只打印动作）',
    '  node desktop/main.mjs [--data-dir DIR] --surface pet --live  真发给 Coo（还需 COREECHO_PET_SEND=1）',
    '  node desktop/main.mjs [--data-dir DIR] --surface qq           QQ 表面跑一轮（dryRun：只打印动作）',
    '  node desktop/main.mjs [--data-dir DIR] --surface qq --live    暂不可用（缺少会话授权）',
    '',
    '数据目录：--data-dir > COREECHO_DATA_DIR > %APPDATA%/coreecho（Windows）> ~/.coreecho',
    '',
  ].join('\n'));
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
  if (args.help) { printHelp(); return 0; }

  const dataDir = path.resolve(args.dataDir || defaultDataDir());
  fs.mkdirSync(dataDir, { recursive: true });
  const log = createLogger(path.join(dataDir, 'state', 'core-desktop.log'));
  log(`启动：dataDir=${dataDir} mode=${args.status ? 'status' : args.surface ? `surface:${args.surface}${args.live ? '+live' : ''}` : args.once ? 'once' : 'daemon'}`);

  const config = readConfig(dataDir, log);

  // 写者互斥：--status 与 --surface 都只读（表面那一轮不写记忆卡，只可能对 Coo 说一句话），
  // 所以不拿锁；--once 与常驻都要拿（它俩都会写记忆卡）。
  const lock = args.status || args.surface ? null : acquireLock(path.join(dataDir, 'state', 'core.lock'), { host: 'desktop', log });
  if (lock && !lock.ok) {
    log(`[fail] ${lock.code}：${lock.error}`);
    process.stderr.write(`${lock.code}：${lock.error}（${lock.hint}）\n`);
    return 1;
  }
  if (lock?.replaced) log('接管了上一个进程留下的锁');

  let runtime;
  try {
    runtime = createCoreRuntime({
      dataDir,
      config,
      log,
      // [localpatch:emotion-reactivation] 桌面宿主也带「当前心境」：读 <dataDir>/state/mood.json
      //（core 的 readMoodValence 认这个位置），读不到就是 null → 决策照旧，只是不算再激活。
      // 只读：这里不写回 mood.json（谁拥有这份情绪归谁写，宿主不下手）。
      readMood: () => {
        try {
          // 用运行时自己解析出来的 root（--data-dir 之外还有 COREECHO_DATA_DIR 等入口）；
          // createCoreRuntime 返回后才可能被调用，所以这里引用外层 runtime 变量是安全的。
          const root = runtime?.paths?.root || dataDir;
          return moodValence.readMoodValence(root, fs);
        } catch { return null; }
      },
    });
  } catch (error) {
    // 起不来要给人一句能行动的：路径缺、目录不可写，都在这条路上。
    log(`[fatal] 运行时创建失败：${error?.message ?? error}`);
    process.stderr.write(`运行时创建失败：${error?.message ?? error}\n`);
    lock?.release();
    return 1;
  }

  if (args.status) {
    const status = runtime.status();
    process.stdout.write(`${JSON.stringify({
      version: runtime.version,
      dataDir,
      memoryDir: runtime.paths.memoryDir,
      locked: fs.existsSync(path.join(dataDir, 'state', 'core.lock')),
      card: status.card,
      contract: { version: status.contract?.version ?? null, terminal: status.contract?.terminalVersion ?? null },
    }, null, 2)}\n`);
    runtime.close();
    return 0;
  }

  if (args.once) {
    const result = await runtime.tick();
    if (!result.ok) {
      log(`[fail] ${result.code}：${result.error}（${result.hint ?? ''}）`);
      process.stderr.write(`${result.code}：${result.error}\n`);
      runtime.close();
      lock?.release();
      return 1;
    }
    log(`一轮完成：changed=${result.changed} qq=${result.counts.qq} pet=${result.counts.pet} bili=${result.counts.bili} records=${result.status?.records ?? '?'}`);
    runtime.close();
    lock?.release();
    return 0;
  }

  // ── 表面模式（Phase 3）：读脑线 → 决策 → 执行动作 ─────────────────────────
  // 默认是 dryRun：把「本来会发什么」打出来，一个字节都不发出去。
  // 要真发得同时满足两件事：命令行 --live 与该表面自己的环境闸。双闸是故意的——
  // 发错话的代价比多敲一行高（桌宠是主人自己的设备，QQ 是发给别人的）。
  if (args.surface) {
    const surface = String(args.surface).trim();
    const SUPPORTED = ['pet', 'qq'];
    if (!SUPPORTED.includes(surface)) {
      const msg = `暂只支持 --surface ${SUPPORTED.join(' / ')}（收到：${surface || '(空)'}）`;
      log(`[fail] surface.unsupported：${msg}`);
      process.stderr.write(`${msg}\n`);
      runtime.close();
      return 2;
    }
    const live = args.live === true;
    // 每个表面一把自己的闸：QQ 一开就是对着真实的群/好友说话，不该跟桌宠共用一把钥匙。
    const GATE_ENV = { pet: 'COREECHO_PET_SEND', qq: 'COREECHO_QQ_SEND' };
    if (live && String(process.env[GATE_ENV[surface]] ?? '') !== '1') {
      const msg = `--live 还需要 ${GATE_ENV[surface]}=1 才肯真发（现在什么都没发）`;
      log(`[fail] surface.guarded：${msg}`);
      process.stderr.write(`${msg}\n`);
      runtime.close();
      return 2;
    }
    // 桌面宿主尚无可信的逐会话授权来源；即使开启双闸也必须失败关闭。
    if (surface === 'qq' && live) {
      const msg = 'QQ 真发送未接入会话授权，已拒绝；请使用 dryRun';
      log(`[fail] qq.session-token-missing：${msg}`);
      process.stderr.write(`${msg}\n`);
      runtime.close();
      return 2;
    }

    const brainline = createBrainline({
      file: runtime.paths.state.brainline,
      log,
      config: { enabled: true }, // 只为读；ingest 走维护链路，这里不碰
    });
    // [localpatch:agent-surface] 醒睡 + 工具（agent 层）接进独立 surface：
    // --agent 时 resolve 本地模型，把 queryCore（感知）的结果喂给 assistant（醒睡+工具+说什么）。
    // 没有可用模型就退回只走 queryCore 的倾向（行为不变）。
    let agent = null;
    if (args.agent) {
      const modelsDir = path.join(dataDir, 'local-models');
      const discovered = discoverLocalModels(modelsDir, fs);
      const picked = args.agentModel
        ? (discovered.models.find((m) => String(m.name) === args.agentModel) ?? null)
        : (discovered.models[0] ?? null);
      const complete = picked ? buildLocalComplete(picked, { fetchFn: globalThis.fetch }) : null;
      if (!complete) {
        log('[agent] 没有可用本地模型（先往 <dataDir>/local-models/models.json 登记，或 --agent-model 指定）——退回只走 queryCore');
      } else {
        agent = createAgent(
          { enabled: true, workspaceRoot: dataDir, allowedLevels: ['read', 'write', 'json'], maxSteps: 4 },
          { fs, complete, workspaceRoot: dataDir, diaryDir: path.join(dataDir, 'memory'), now: () => new Date() },
        );
        log(`[agent] 用本地模型 ${picked.name}（endpoint=${picked.endpoint || '默认 ollama'}）`);
      }
    }
    const adapter = surface === 'pet'
      ? createPetAdapter({ log, send: live ? (text, opts) => sendToCoo(text, opts) : null })
      : createQqAdapter({ log });
    // [localpatch:info-flow] 信息流解析：把 envelope 解析成 场景+安全+人格场景（不再硬编码 venue）。
    // 桌宠是私域一对一：isOwner 恒真、relationTier 恒 4（主人）。
    const flowOf = (envelope) => resolveInfoFlow({
      key: String(envelope?.context?.conversationKey ?? ''),
      platform: surface,
      message: String(envelope?.text ?? ''),
      isOwner: true,
      relationTier: Number(envelope?.relation) || 4,
      source: surface,
    });
    const surfaceRt = createSurfaceRuntime({
      adapter,
      readEvents: () => brainline.recent({ surface, limit: 20 }),
      decide: agent
        ? async (envelope) => {
            const flow = flowOf(envelope);
            // 把 info-flow 的场景/安全/人格场景喂给终端（venue 用隐私档，scene/security 进 context 供 trace/下游）。
            const verdict = runtime.decide({
              ...envelope,
              venue: flow.scene?.privacy ?? envelope?.venue ?? 'private',
              context: { ...(envelope?.context ?? {}), scene: flow.scene, security: flow.decision, personaScene: flow.personaScene },
            });
            try {
              const out = await agent.run(String(envelope?.text ?? '').trim() || '', {
                memories: Array.isArray(verdict?.memories) ? verdict.memories : [],
              });
              if (out?.status === 'done' && typeof out.answer === 'string' && out.answer.trim()) {
                verdict.decision = { ...(verdict?.decision ?? {}), say: out.answer.trim() };
              }
              // [localpatch:decision-trace] 决策链 trace：把 感知→世界模型→行动 的依据收成一份，落一行可回放。
              try {
                const trace = composeDecisionTrace({
                  scene: flow.scene ?? null,
                  perceive: verdict ?? null,
                  cognize: out?.cognition ?? null,
                  wake: null, // decideWake 未接进桌面 surface，暂空
                  act: out ?? null,
                  at: Date.now(),
                });
                log(`[trace] ${JSON.stringify(trace)}`);
              } catch (e2) { log(`[trace] 落 trace 失败（已忽略）：${e2?.message ?? e2}`); }
            } catch (e) { log(`[agent] decide 失败：${e?.message ?? e}`); }
            return verdict;
          }
        : (envelope) => {
            const flow = flowOf(envelope);
            return runtime.decide({
              ...envelope,
              venue: flow.scene?.privacy ?? envelope?.venue ?? 'private',
              context: { ...(envelope?.context ?? {}), scene: flow.scene, security: flow.decision, personaScene: flow.personaScene },
            });
          },
      dryRun: !live,
      log,
    });

    const result = await surfaceRt.pump();
    process.stdout.write(`${JSON.stringify({
      surface,
      dryRun: !live,
      ok: result.ok,
      code: result.code ?? null,
      counts: result.counts,
      actions: result.actions.map((a) => ({
        type: a.type,
        text: a.text ?? null,
        brainlineId: a.meta?.brainlineId ?? null,
        result: a.result ?? null,
      })),
    }, null, 2)}\n`);

    if (!result.ok) log(`[fail] ${result.code}：${result.error}（${result.hint ?? ''}）`);
    else log(`表面 ${surface} 一轮完成：events=${result.counts.events} acted=${result.counts.acted} skipped=${result.counts.skipped} dryRun=${!live}`);
    runtime.close();
    return result.ok ? 0 : 1;
  }

  // 常驻：信号到来时先停表再退，避免「正在写一半被杀」。
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    log(`收到 ${signal}，停表退出`);
    runtime.close();
    lock?.release();
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  const timer = runtime.startTick({
    intervalMs: TICK_INTERVAL_MS,
    onResult: (result) => {
      if (!result.ok) { log(`[fail] ${result.code}：${result.error}`); return; }
      log(`一轮完成：changed=${result.changed} qq=${result.counts.qq} records=${result.status?.records ?? '?'}`);
    },
  });
  log(`已进入常驻（每 ${TICK_INTERVAL_MS / 1000} 秒一轮），Ctrl+C 退出`);
  // 常驻进程不该因为计时器被 unref 就「自己退掉」——用一个空的 interval 钉住事件循环。
  const keep = setInterval(() => {}, 60 * 1000);
  await new Promise((resolve) => {
    process.on('exit', () => { clearInterval(keep); timer.stop(); resolve(); });
  });
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  process.stderr.write(`未捕获错误：${error?.message ?? error}\n`);
  process.exitCode = 1;
});