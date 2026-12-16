/**
 * 独立的手动监听没有客户端送达通道。目录绑定的主会话通过通知协调器和标题栏组件送达。
 * 不向会触发模型的 Inbox 写入任何消息。
 */
export function createWatchNotifier(_ctx) {
  return {
    available: false,
    async notify(_owner, _details, { signal: _signal, isCurrent: _isCurrent } = {}) {
      return false;
    },
  };
}
