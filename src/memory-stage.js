// [localpatch:core-shim] 实体在 core/memory-stage.js（记忆分层状态机），此文件只做转发。
// rev 必须与 core 内相对 import 同值（test-core-rev-sync 强制），否则模块实例分裂。
export * from '../core/memory-stage.js?rev=20261224-v51-correction-note-retry';
