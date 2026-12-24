// [localpatch:core-shim] 实体已在 core/wake-rhythm.js（2026-12-06 上移），这里只做转发。
// rev 必须与 core 内相对 import 同值（test-core-rev-sync 强制），否则模块实例分裂。
export * from '../core/wake-rhythm.js?rev=20261224-v51-correction-note-retry';
