import path from 'node:path';

/**
 * Register optional host tools whose enablement comes from unified config.
 * Each integration is isolated so a failure does not prevent the others.
 */
export function registerOptionalTools({
  ctx,
  readUnified,
  pluginLog,
  registerCua,
  registerDispatch,
  registerCoopanion,
  registerDiary,
  qqbotRoot,
}) {
  // CUA computer operation provider; disabled means no provider or tool is registered.
  try {
    const cuaCfg = readUnified().config?.cua ?? {};
    registerCua(ctx, { enabled: cuaCfg.enabled === true, log: (m) => pluginLog(m) });
  } catch (error) {
    pluginLog('[cua] 注册失败：', String(error?.message ?? error));
  }

  // Read-only research dispatch tool.
  try {
    const dispatchCfg = readUnified().config?.dispatch ?? {};
    registerDispatch(ctx, { enabled: dispatchCfg.enabled === true, log: (m) => pluginLog(m) });
  } catch (error) {
    pluginLog('[dispatch] 注册失败：', String(error?.message ?? error));
  }

  // Coopanion instruction bridge and alarm receipt tracking.
  try {
    const coopanionCfg = readUnified().config?.coopanion ?? {};
    registerCoopanion(ctx, {
      enabled: coopanionCfg.enabled === true,
      log: (m) => pluginLog(m),
      alarmsFile: coopanionCfg.alarmsFile
        || 'D:\\软件\\Coopanion\\data\\home\\companion\\alarms.json',
      pendingFile: coopanionCfg.pendingFile
        || path.join(qqbotRoot, 'state', 'coopanion-pending.json'),
      pollIntervalMs: coopanionCfg.pollIntervalMs || 30_000,
    });
  } catch (error) {
    pluginLog('[coopanion] 注册失败：', String(error?.message ?? error));
  }

  // 日记本的两支笔（MEMORY-ARCHITECTURE §16）：默认给她本子和笔，配置里 diary.enabled=false 才收回。
  try {
    if (typeof registerDiary === 'function') {
      const diaryCfg = readUnified().config?.diary ?? {};
      registerDiary(ctx, { enabled: diaryCfg.enabled !== false, log: (m) => pluginLog(m) });
    }
  } catch (error) {
    pluginLog('[diary] 注册失败：', String(error?.message ?? error));
  }
}
