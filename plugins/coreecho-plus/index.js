/**
 * coreecho-plus —— 统合插件的宿主半边（核心提取 P5 起）
 *
 * 定位（用户 2026-12-02）：核心 coreecho 只留 记忆/情绪/人格（设计稿那块）+ 语音 + 设置 UI，
 * 其余功能全部统合到本包，只在本地使用、不单独发仓库。
 *
 * 当前阶段：模块先落目录（lib/），由桥接进程按相对路径 import；本 entry 暂不注册服务，
 * 只让 patch 行成立。路由迁入后再在这里经宿主 registerHostRoute 自挂。
 *
 * 依赖方向：本包可以 import 核心（src/ 的通用工具、core/），核心**不许**反向依赖本包的
 * 实现细节以外的东西——桥接 import 本包模块是过渡态，迁完路由后收敛为注入。
 *
 * ⚠️ 行名必须解析到本包自身（coreecho-plus），不能落回 coreecho 客户端包：
 *    cordis 的 Registry 以 callback 函数本体为 identity key，同一个模块标识符
 *    被两个 loader 源解析成两份会报 "multiple Loader sources" 并 fatal。
 */
export function apply() {}
