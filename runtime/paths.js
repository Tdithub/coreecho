// [localpatch:core-runtime] 宿主无关运行时的路径解析（Layer 1.5）。
//
// 为什么单独一层：core/ 里的机制是**纯函数 + 显式 paths 注入**（不读 process.env、不碰 ~/.dsh），
// 所以「数据放哪」必须由外面决定。以前这件事散在 plugins/coreecho/lib/memory-card.js 里
// （pathsNow / biliStateDir / 角色目录），插件一拆，桌面宿主就没地方拿了。
// 这里把它收敛成一个纯函数：给一个 dataDir，返回 runtime 需要知道的全部路径。
//
// 关键：记忆卡的路径**不在这里手写**，一律委托 core 的 resolveMemoryCardPaths()。
// 手抄一份路径表的下场是「核心加了 memory-card-full.md，运行时少一个键」，而没有任何测试会报。
//
// 铁律（与 core 同款）：不读环境变量、不 mkdir、不判平台；只做字符串拼接。

import path from 'node:path';
import { memoryCard } from '../core/index.js?rev=20261203-v12-memory';

export const RUNTIME_PATHS_VERSION = 1;

/**
 * @param {string} dataDir 数据根目录（桌面宿主传 %APPDATA%/coreecho；插件宿主传 ~/.dsh/coreecho）
 * @returns {{version:number, root:string, memoryDir:string, stateDir:string, configFile:string,
 *            memory:object, state:object, extra:object}}
 */
export function resolveRuntimePaths(dataDir) {
  const raw = String(dataDir ?? '').trim();
  if (!raw) throw new TypeError('resolveRuntimePaths: 需要 dataDir（数据根目录）');
  const root = path.resolve(raw);
  const memoryDir = path.join(root, 'memory');
  const stateDir = path.join(root, 'state');
  const memory = memoryCard.resolveMemoryCardPaths(memoryDir);
  return {
    version: RUNTIME_PATHS_VERSION,
    root,
    memoryDir,
    stateDir,
    configFile: path.join(root, 'config.json'),
    /** core 认得的记忆卡路径表（唯一来源：core/memory-card.js 的 resolveMemoryCardPaths）。 */
    memory,
    state: {
      shadow: path.join(stateDir, 'core-shadow.jsonl'),
      brainline: path.join(stateDir, 'brainline.json'),
      tick: path.join(stateDir, 'runtime-tick.json'),
    },
    /** 表面层自己的附加路径（不属于 core 的机制，缺了也不影响维护）。 */
    extra: {
      // 群聊分块注入块：记忆卡机制之外的表层产物（QQ 群按群各一块）。
      promptQqGroups: path.join(memoryDir, 'memory-card-prompt-qq-groups.json'),
      backupDir: path.join(memoryDir, 'backup'),
    },
  };
}