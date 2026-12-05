// re-export 壳：qq-scene-gate 的唯一实现在 plugins/coreecho/qq-scene-gate.mjs。
//
// 保留这个文件的理由同 qq-tool-restrict.mjs 的壳：仓库里按老路径 import/读文件的脚本
// （scripts/test-*）继续工作，并明确指向唯一实现，避免两份会漂移的判定逻辑。
export * from '../../../plugins/coreecho/qq-scene-gate.mjs'
