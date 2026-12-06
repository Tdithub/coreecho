// [localpatch:device-state] 载体在线状态：终端判断「某工具能不能真执行」的元信息维度。
//
// 例：她在 QQ 侧收到「桌面做个定时任务」，终端要先把 schedule 工具路由到 desktop 载体，
// 但先得知道 desktop 在不在线——离线就回「桌面没开」，而不是硬发。
// 纯函数、零 IO；宿主注入在线状态（心跳/最近活跃时间）。
export const DEVICE_STATE_VERSION = 1;

export const DEVICE_TYPES = Object.freeze(['desktop', 'qq', 'bili', 'phone']);

/**
 * 归一化载体状态。raw 形如 { desktop:{online:true,lastSeenAt:ts}, qq:{...}, ... }。
 * 没给的载体一律离线。
 */
export function normalizeDeviceState(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const d of DEVICE_TYPES) {
    const v = src[d] && typeof src[d] === 'object' ? src[d] : {};
    out[d] = {
      online: v.online === true,
      lastSeenAt: Number.isFinite(Number(v.lastSeenAt)) ? Number(v.lastSeenAt) : 0,
    };
  }
  return out;
}

/**
 * 某载体是否在线：online 标记 + lastSeenAt 不能太旧（超过 staleMs 就算掉线）。
 * lastSeenAt=0 表示没给时间，只信 online 标记。
 */
export function isDeviceOnline(state, device, { staleMs = 5 * 60 * 1000, now = Date.now() } = {}) {
  const d = String(device ?? '').toLowerCase();
  if (!DEVICE_TYPES.includes(d)) return false;
  const s = normalizeDeviceState(state)[d];
  if (!s || s.online !== true) return false;
  const last = Number(s.lastSeenAt) || 0;
  if (last > 0 && (Number(now) || Date.now()) - last > staleMs) return false;
  return true;
}

/**
 * 工具 → 需要的载体：定时任务/命令跑在 desktop（桌宠宿主）；qq 前缀/bili 前缀跑在对应端；其余本地。
 */
export function deviceOfTool(toolName) {
  const n = String(toolName ?? '').toLowerCase();
  if (n === 'schedule' || n === 'run_command' || n === 'schedule_task' || n === 'timer' || n === 'alarm') return 'desktop';
  if (n.startsWith('qq') || n.includes('_qq')) return 'qq';
  if (n.startsWith('bili')) return 'bili';
  return 'local';
}

/** 工具在当前载体状态下的可用性。local 恒可用；其余看对应载体在不在线。 */
export function deviceAvailable(state, toolName, opts = {}) {
  const dev = deviceOfTool(toolName);
  if (dev === 'local') return { available: true, device: 'local' };
  return { available: isDeviceOnline(state, dev, opts), device: dev };
}

/** 按载体状态过滤工具名：只留下「需要的载体在线」的工具。 */
export function filterToolsByDevice(state, tools, opts = {}) {
  return (Array.isArray(tools) ? tools : []).filter((t) => {
    const name = t && typeof t === 'object' ? t.name : t;
    return deviceAvailable(state, name, opts).available;
  });
}
