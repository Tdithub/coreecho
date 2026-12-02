// [localpatch:core-shim] Stage A 核心抽离：实体已迁 core/privacy.js，此文件只做转发。
// 原 specifier 不带 rev，故此处也不带 rev，保证模块实例唯一（core-terminal 也走同一份）。
export * from '../../../core/support/privacy.js';
