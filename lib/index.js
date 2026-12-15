import { resolveBaselineConfig, resolveConfig, resolvePreviewConfig, resolveSyncConfig, resolveWatchConfig } from './config.js';
import { registerTools } from './tools.js';
import { createWatchTools } from './watch-tools.js';

export { Config } from './config.js';

export const name = 'apifox-docs';
export const inject = ['tools'];

export function apply(ctx, config) {
  // DSH 的设置服务按插件实例 ID 投影 Config 中标记为 volatile 的字段。
  const watcher = createWatchTools(ctx, () => resolveWatchConfig(config));
  ctx.effect?.(() => () => watcher.dispose());
  ctx.on?.('agent/disposed', (value) => watcher.detach(value?.agent ?? value));
  ctx.on?.('session/disposed', (session) => watcher.detach({ session }));
  registerTools(
    ctx,
    () => resolveConfig(config),
    () => resolvePreviewConfig(config),
    () => resolveBaselineConfig(config),
    () => resolveSyncConfig(config),
    watcher,
  );
}
