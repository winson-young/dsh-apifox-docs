/**
 * DSH 的询问依附于可交互会话，Inbox 会把内容交给模型。
 * 目前由调用方保留待同步差异，供状态工具查询。
 * @param {object} [_ctx] 宿主插件上下文，保留给未来可确认送达的通道。
 */
export function createWatchNotifier(_ctx) {
  return {
    available: false,
    async notify(_owner, _details, { signal: _signal, isCurrent: _isCurrent } = {}) {
      return false;
    },
  };
}
