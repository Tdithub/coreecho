// re-export 壳：dispatch-scene-gate 的权威实现只有一份，在
// plugins/coreecho/dispatch-scene-gate.mjs（bundle 内，preset 行按包名引用）。
//
// 留这个文件是为了让「按老路径 import 的脚本」和「preset 目录自包含」两种读法都还能工作，
// 并明确指向唯一实现（与 dispatch-tool-restrict.mjs 同一套路）。
export * from '../../../plugins/coreecho/dispatch-scene-gate.mjs';
