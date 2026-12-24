// [localpatch:core-shim] Stage A 核心抽离：实体已迁 core/support/context-continuity.js（2026-12-02 W3 归位），此文件只做转发。
// rev 必须与 core 内相对 import 同值（test-core-rev-sync 强制），否则模块实例分裂。
export * from '../core/support/context-continuity.js?rev=20261224-v51-correction-note-retry';
