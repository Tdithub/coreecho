/**
 * 示例扩展：杀戮尖塔启动器（预留）。
 *
 * 这是一个**空壳**：只演示扩展接口，不会真的启动游戏、不会读写游戏文件。
 * 后续把另一个工作区的启动插件接进来时，可以：
 *   · 用 api.registerRoute('POST', '/launch', handler) 暴露自己的控制面；
 *   · 用 api.config.get() 读自己的配置（写配置归宿主，api 里没有 set）；
 *   · 用 api.on('memory.synced', ...) / api.emit(...) 和其他功能协作；
 *   · 要执行 B站工具链得在 manifest.capabilities 里声明 'bili.run' 才有 api.bili。
 *
 * 不变式③：宿主能力缺席时**降级不抛**（激活失败会让整个扩展停用，日志才看得见）。
 */
export async function activate(api) {
  const log = (...args) => { try { api?.log?.(...args); } catch { /* 日志失败不影响加载 */ } };

  if (typeof api?.registerRoute !== 'function') {
    log('[sts2] 宿主没有提供 registerRoute，本扩展以受限模式加载（不注册路由）');
    return;
  }

  log('sts2 示例扩展已激活（未实现真实启动）');

  api.registerRoute('GET', '/status', async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      ok: true,
      extension: 'sts2',
      status: 'planned',
      message: '接口已预留：把杀戮尖塔启动器接进来后，这里会返回真实状态',
      config: typeof api.config?.get === 'function' ? api.config.get() : {},
    }));
  });

  api.registerRoute('POST', '/launch', async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      ok: false,
      error: '示例扩展不会启动游戏；请在 sts2 扩展里实现 launch',
      hint: '可参考 docs/EXTENSIONS.md',
    }));
  });
}

export function onEvent(event, payload) {
  // 例子：记忆同步完成后可以刷新自己的状态
  // console.log('[sts2]', event, payload);
}
