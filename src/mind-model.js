// [localpatch:core-shim] Stage A 核心抽离：实体在 core/mind-model.js（设计稿「三支柱 cognize」机制），此文件只做转发。
// rev 必须与 core 内相对 import 同值（test-core-rev-sync 强制），否则模块实例分裂。
export * from '../core/mind-model.js?rev=20261224-v51-correction-note-retry';
