/**
 * 示例扩展：B站自主直播（预留）。
 *
 * 不实现推流、不读 cookie 明文。后续接入时建议：
 *   · 直播开关、房间号、推流地址放 api.config（只读；写配置走宿主设置页）；
 *   · 弹幕事件通过 api.emit('bili.live.danmaku', {...}) 广播；
 *   · 要调 B站工具链，先在 manifest.capabilities 里声明 'bili.run'，才有 api.bili.run([...])。
 *
 * 不变式③：宿主能力缺席时**降级不抛**（激活失败会让整个扩展停用，日志才看得见）。
 */
export async function activate(api) {
  const log = (...args) => { try { api?.log?.(...args); } catch { /* 日志失败不影响加载 */ } };

  if (typeof api?.registerRoute !== 'function') {
    log('[bili-live] 宿主没有提供 registerRoute，本扩展以受限模式加载（不注册路由）');
    return;
  }

  log('bili-live 示例扩展已激活（未实现真实直播）');

  api.registerRoute('GET', '/status', async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      ok: true,
      extension: 'bili-live',
      status: 'planned',
      message: '接口已预留：直播推流/弹幕/场控还没实现',
      config: typeof api.config?.get === 'function' ? api.config.get() : {},
    }));
  });
}
