// [localpatch:core-shim] Stage A 核心抽离：实体已迁 core/mood-valence.js，此文件只做转发。
// rev 必须与 core 内相对 import 同值（test-core-rev-sync 强制），否则模块实例分裂。
export * from '../core/mood-valence.js?rev=20261224-v51-correction-note-retry';
// 唯一一处 default：export * 不转发 default，漏了它就是静默丢导出，所以显式补一行。
export { default } from '../core/mood-valence.js?rev=20261224-v51-correction-note-retry';
