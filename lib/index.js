import { resolveBaselineConfig, resolveConfig, resolvePreviewConfig, resolveSyncConfig } from './config.js';
import { registerTools } from './tools.js';

export { Config } from './config.js';

export const name = 'apifox-docs';
export const inject = ['tools'];

export function apply(ctx, config) {
  // DSH 的设置服务按插件实例 ID 投影 Config 中标记为 volatile 的字段。
  registerTools(
    ctx,
    () => resolveConfig(config),
    () => resolvePreviewConfig(config),
    () => resolveBaselineConfig(config),
    () => resolveSyncConfig(config),
  );
}
