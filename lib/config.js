import { homedir } from 'node:os';
import { join } from 'node:path';
import Schema from '@deepseek-ai/schemastery';
import { WATCH_DEFAULTS } from './watch/debounce.js';

const DEFAULT_INCLUDE = ['app/**/*.php', 'route/**/*.php', 'routes/**/*.php', 'config/**/*.php'];
const DEFAULT_EXCLUDE = [
  'vendor/**', 'node_modules/**', 'runtime/**', 'storage/**', 'public/**', 'tests/**', '*.min.php',
];

const fields = {
  enabled: Schema.boolean().default(true).description('启用 Apifox 文档插件'),
  accessToken: Schema.string().role('secret').description('Apifox 访问令牌'),
  adapter: Schema.union(['auto', 'php']).default('auto').description('扫描适配器'),
  include: Schema.array(Schema.string()).default(DEFAULT_INCLUDE).description('扫描范围'),
  exclude: Schema.array(Schema.string()).default(DEFAULT_EXCLUDE).description('排除范围'),
  watch: Schema.boolean().default(true).description('监听文件改动'),
  incrementalScan: Schema.union(['auto', 'off', 'on', 'shadow']).default('auto').description('增量扫描模式'),
  askOnChange: Schema.boolean().default(false).description('授权后显示接口变化桌面提醒'),
  watchDebounceMs: Schema.number().step(1).min(300).max(10_000).default(WATCH_DEFAULTS.debounceMs).description('监听防抖毫秒数'),
  watchCooldownMs: Schema.number().step(1).min(45_000).max(3_600_000).default(45_000).description('提示冷却毫秒数'),
  watchMaxFiles: Schema.number().step(1).min(1).max(5000).default(5000).description('监听项目文件上限'),
  overwriteBehavior: Schema.union(['AUTO_MERGE', 'OVERWRITE_EXISTING'])
    .default('AUTO_MERGE').description('接口覆盖策略'),
};

const PlainConfig = Schema.object(fields);
const previewFields = ['enabled', 'adapter', 'include', 'exclude', 'incrementalScan'];
const PreviewConfig = Schema.object(Object.fromEntries(previewFields.map((key) => [key, fields[key]])));

const watchLimits = {
  watchDebounceMs: [300, 10_000],
  watchCooldownMs: [45_000, 3_600_000],
  watchMaxFiles: [1, 5000],
};
const watchFields = [...previewFields, 'watch', 'askOnChange', 'overwriteBehavior', ...Object.keys(watchLimits)];
const WatchConfig = Schema.object(Object.fromEntries(watchFields.map((key) => [key, fields[key]])));

function validWatchLimits(values) {
  for (const [key, [min, max]] of Object.entries(watchLimits)) {
    const value = values[key];
    if (!Number.isInteger(value) || value < min || value > max) delete values[key];
  }
  return values;
}

export function resolveWatchConfig(config = {}) {
  const resolved = WatchConfig(validWatchLimits(selectConfig(config, watchFields)));
  const incrementalScan = resolved.incrementalScan === 'on' ? true : resolved.incrementalScan === 'off' ? false : resolved.incrementalScan;
  return { ...resolved, incrementalScan, watchEnabled: resolved.enabled && resolved.watch };
}

const syncFields = [...previewFields, 'accessToken', 'overwriteBehavior'];
const SyncConfig = Schema.object(Object.fromEntries(syncFields.map((key) => [key, fields[key]])));

function selectConfig(config, keys) {
  return Object.fromEntries(keys.map((key) => {
    const value = config[key];
    return [key, value?.get instanceof Function ? value.get() : value];
  }));
}

export function resolvePreviewConfig(config = {}) {
  return PreviewConfig(selectConfig(config, previewFields));
}

export function resolveApifoxToken(config = {}, env = process.env) {
  const fromEnv = env.APIFOX_ACCESS_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, tokenSource: 'environment' };
  const { accessToken } = selectConfig(config, ['accessToken']);
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  return token ? { token, tokenSource: 'config' } : {};
}

export function resolveSyncConfig(config = {}, env = process.env) {
  const validated = SyncConfig(selectConfig(config, syncFields));
  return {
    ...validated,
    include: [...validated.include],
    exclude: [...validated.exclude],
    accessToken: resolveApifoxToken(validated, env).token,
  };
}

export const Config = Schema.object(Object.fromEntries(
  Object.entries(fields).map(([key, schema]) => [key, schema.volatile()]),
));

export function resolveConfig(config = {}, env = process.env) {
  const values = selectConfig(config, Object.keys(fields));
  const validated = PlainConfig(validWatchLimits(values));
  return {
    ...validated,
    include: [...validated.include],
    exclude: [...validated.exclude],
    accessToken: resolveApifoxToken(validated, env).token,
  };
}

export function describeConfig(config) {
  return {
    enabled: config.enabled,
    configured: Boolean(config.projectId && config.accessToken),
    projectId: config.projectId ?? null,
    ...(config.projectName ? { projectName: config.projectName } : {}),
    ...(config.projectBindingUnavailable ? { projectBindingUnavailable: true } : {}),
    adapter: config.adapter,
  };
}

export function resolveStoragePaths(home = homedir()) {
  const baselineDir = join(home, '.dsh', 'apifox-docs');
  return { baselineDir, baselinesDir: join(baselineDir, 'baselines'), previewDir: join(baselineDir, 'preview') };
}
