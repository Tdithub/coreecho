// [localpatch:golden-guards] §7.1 副作用对照黄金样本：固定输入 → guard 编排函数的返回值 + st 变更 + 审计落盘。
// 用途：Phase 5 第二波抽 guards.js（或任何改门控编排的改动）前后跑同一组夹具，diff 副作用是否漂移。
// 为什么要单独做：golden-wake 只测 buildWakePromptV2 的输出文本；门控/鱼群/token 的副作用
//   （写 st.fishGuard、落盘 social-v2.json、记 gate-events.jsonl、占 st.tokenTurnSent）
//   根本不进提示词文本。光靠 golden-wake 逐字一致，证明不了这些行为没变。
//   node scripts/golden-guards.mjs            # check
//   node scripts/golden-guards.mjs --record   # record（确认行为变更是有意的时候）
// 固定时钟：向 VM 注入 FixedDate，所有 Date.now()/new Date() 变成确定值；
// 规范化只抹 gate-events 的随机 UUID，其余逐字比对（含冷却时长的相对毫秒）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const GOLDEN_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'golden', 'guards-side-effects.json');
const GOLDEN_VERSION = 1;
const FIXED_NOW = Date.parse('2026-11-21T10:00:00.000Z');

class FixedDate extends Date {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}

/**
 * 抹掉两类浮动量：
 *  - gate-events 的随机 UUID；
 *  - 墙钟 ISO 时间戳（gate-events 在主进程 import，now=()=>Date.now() 走真实时钟，
 *    不受 VM 的 FixedDate 影响；st 里的时间是 FixedDate 数字毫秒，是确定值，不会被这里误抹——
 *    本脚本里唯一的 ISO 字符串就是 gate-events 的 at 与 fixedNow 元数据）。
 * 其余逐字比对（含冷却时长的相对毫秒、reason/count/ratio/blocked 等行为字段）。
 * 注意：gate-events 内容是嵌在 snapshot 里的字符串，stringify 后引号被转义，
 * 所以这里不写带字段名的模式（"at":"…" 匹配不到 \"at\":\"…\"），直接匹配 ISO 本体。
 */
export function canonicalize(text) {
  return String(text ?? '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<ISO>');
}

const FISH_MESSAGES = Array.from({ length: 6 }, (_, i) => ({
  sender: `鱼${i + 1}`, userId: 1000 + i, time: FIXED_NOW - (6 - i) * 1000, isSelf: false, isOwner: false, fish: true,
}));

/**
 * 每个场景返回 { result, st, files }：
 *  - result：驱动函数的返回值（确定性部分）
 *  - st：被 guard 修改的会话状态字段（只取相关键，避免初始化噪声）
 *  - files：guard 写的关键落盘文件（gate-events.jsonl / social-v2.json）
 */
export const SCENARIOS = [
  {
    name: 'fish-count-block',
    desc: '6 条不同的鱼 → 拦截 + 写 st.fishGuard + gate-events 审计 + social-v2 落盘',
    config: {},
    async drive(h) {
      const st = { unread: [], wakeTimes: [] };
      for (let i = 1; i <= 6; i++) h.recordFishWindow('group:456', `鱼${i}`, 1000 + i, {});
      const evaluated = h.evaluateConversationFishGuard('group:456', st, { messages: FISH_MESSAGES });
      const block = h.fishGuardSendBlock('group:456', st);
      return {
        result: { evaluated: pick(evaluated, ['enabled', 'blocked', 'reason', 'fishCount', 'fishMessages', 'fishRatio', 'consecutiveFish', 'rawBlocked', 'cooling', 'bypass', 'until']), block },
        st: pick(st, ['fishGuard', 'fishGuardLog', 'lastFishGuard', 'fishGuardBypass']),
        files: ['gate-events.jsonl', 'social-v2.json'],
      };
    },
  },
  {
    name: 'fish-owner-bypass',
    desc: '鱼群密集但管理员开口 → bypass 放行，不拦截',
    config: {},
    async drive(h) {
      const st = { unread: [{ isOwner: true, sender: '主人', plain: '说一句' }], wakeTimes: [] };
      for (let i = 1; i <= 6; i++) h.recordFishWindow('group:456', `鱼${i}`, 2000 + i, {});
      const evaluated = h.evaluateConversationFishGuard('group:456', st, { messages: FISH_MESSAGES });
      const block = h.fishGuardSendBlock('group:456', st);
      return {
        result: { evaluated: pick(evaluated, ['blocked', 'bypass', 'reason', 'fishCount']), block },
        st: pick(st, ['fishGuard', 'fishGuardBypass']),
        files: [],
      };
    },
  },
];

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function readFileIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

async function captureOne(scenario) {
  const h = await bridgeHarness({ config: { ownerQQ: '10001', ...scenario.config }, globals: { Date: FixedDate } });
  try {
    h.setMode('reserved2');
    const snap = await scenario.drive(h);
    const files = {};
    for (const rel of snap.files) {
      const abs = rel === 'gate-events.jsonl'
        ? path.join(h.temp, 'dsh', 'coreecho', 'gate-events.jsonl')
        : path.join(h.temp, 'state', rel);
      files[rel] = readFileIfExists(abs);
    }
    return { name: scenario.name, desc: scenario.desc, ...snap, files };
  } finally {
    await h.close();
  }
}

function sha256(obj) {
  return crypto.createHash('sha256').update(canonicalize(JSON.stringify(obj, null, 2))).digest('hex');
}

async function capture() {
  const scenarios = [];
  for (const s of SCENARIOS) scenarios.push(await captureOne(s));
  return { version: GOLDEN_VERSION, fixedNow: new Date(FIXED_NOW).toISOString(), scenarios };
}

function diffLines(a, b) {
  const al = canonicalize(a).split('\n');
  const bl = canonicalize(b).split('\n');
  const out = [];
  const n = Math.max(al.length, bl.length);
  for (let i = 0; i < n; i++) {
    if (al[i] !== bl[i]) {
      if (out.length < 40) out.push(`  L${i + 1}:\n    - ${al[i] ?? '<none>'}\n    + ${bl[i] ?? '<none>'}`);
    }
  }
  return out.join('\n');
}

async function main() {
  const record = process.argv.includes('--record');
  const golden = await capture();
  if (record) {
    // 两次自检：固定时钟下必须逐字一致，否则不写盘（防止非确定性混进基线）。
    const again = await capture();
    if (sha256(golden) !== sha256(again)) {
      console.error('golden guards: 两次录制不一致，存在非确定性，拒绝写盘');
      console.error(diffLines(JSON.stringify(golden, null, 2), JSON.stringify(again, null, 2)));
      process.exit(1);
    }
    fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
    fs.writeFileSync(GOLDEN_FILE, JSON.stringify(golden, null, 2) + '\n', 'utf8');
    console.log(`golden guards: recorded ${golden.scenarios.length} scenarios → ${GOLDEN_FILE}`);
    return;
  }

  if (!fs.existsSync(GOLDEN_FILE)) {
    console.error(`golden guards: 缺少基线 ${GOLDEN_FILE}，请先 --record`);
    process.exit(1);
  }
  const expected = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  let drift = 0;
  const byName = new Map(expected.scenarios.map((s) => [s.name, s]));
  for (const s of golden.scenarios) {
    const exp = byName.get(s.name);
    if (!exp) { console.error(`golden guards: 基线缺少场景 ${s.name}`); drift++; continue; }
    const gotHash = sha256(s);
    const expHash = sha256(exp);
    if (gotHash !== expHash) {
      drift++;
      console.error(`\n✗ 场景 ${s.name} 副作用漂移：`);
      console.error(diffLines(JSON.stringify(exp, null, 2), JSON.stringify(s, null, 2)));
    } else {
      console.log(`✓ ${s.name}`);
    }
  }
  for (const name of byName.keys()) {
    if (!golden.scenarios.some((s) => s.name === name)) { console.error(`golden guards: 当前缺少场景 ${name}`); drift++; }
  }
  if (drift) {
    console.error(`\ngolden guards: ${drift} 个场景漂移。若变更是有意的，确认后 --record 重录。`);
    process.exit(1);
  }
  console.log(`golden guards: ${golden.scenarios.length} scenarios OK`);
}

main().catch((error) => { console.error('golden guards: ERROR', error); process.exit(1); });
