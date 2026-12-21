import { comparableContracts } from './contract-coverage.js';
import { pathCount, project } from './endpoint-state/projector.js';

const missingReason = 'Apifox 中已找不到此接口，可重新同步';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const group = (items, keyOf) => {
  const result = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(item);
  }
  return result;
};
const keysOf = (old, current) => [...new Set([...old.keys(), ...current.keys()])].sort();
const fieldPath = (prefix, name) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)
  ? (prefix ? prefix + '.' : '') + name : prefix + '[' + JSON.stringify(name) + ']';

const schemaLabels = {
  format: '格式', pattern: '匹配规则', enum: '枚举', default: '默认值', example: '示例',
  description: '说明', title: '标题', nullable: '可空性',
  readOnly: '只读性', writeOnly: '只写性', deprecated: '废弃标记',
  minimum: '最小值', maximum: '最大值', exclusiveMinimum: '排他下界', exclusiveMaximum: '排他上界',
  minLength: '最短长度', maxLength: '最长长度', minItems: '最少项数', maxItems: '最多项数',
  minProperties: '最少字段数', maxProperties: '最多字段数', uniqueItems: '项去重规则', multipleOf: '倍数约束',
  additionalProperties: '额外字段约束', not: '排除规则', allOf: '交集约束', anyOf: '联合约束', oneOf: '互斥分支约束',
  extensions: '扩展定义',
};

function compareSchema(old, current, label, path, add) {
  const at = path || '根节点';
  if (!old || !current) {
    if (old !== current) add(label + '：' + (current ? '新增 ' : '移除 ') + at + ' 的结构定义');
    return;
  }
  if (old.type !== current.type) {
    add(label + '：' + at + ' 由 ' + (old.type ?? '未指定类型') + ' 变为 ' + (current.type ?? '未指定类型'));
  }
  const oldFields = new Map(old.properties ?? []);
  const currentFields = new Map(current.properties ?? []);
  for (const name of keysOf(oldFields, currentFields)) {
    const childPath = fieldPath(path, name);
    if (!oldFields.has(name)) add(label + '：新增 ' + childPath);
    else if (!currentFields.has(name)) add(label + '：移除 ' + childPath);
    else compareSchema(oldFields.get(name), currentFields.get(name), label, childPath, add);
  }
  const oldRequired = new Set(old.required);
  const currentRequired = new Set(current.required);
  for (const name of keysOf(oldRequired, currentRequired)) {
    if (oldRequired.has(name) !== currentRequired.has(name)) {
      add(label + '：' + fieldPath(path, name) + (currentRequired.has(name) ? ' 变为必填' : ' 变为非必填'));
    }
  }
  compareSchema(old.items, current.items, label, path + '[]', add);
  for (const [key, keyLabel] of Object.entries(schemaLabels)) {
    if (same(old[key], current[key])) continue;
    if (key === 'additionalProperties' && old[key] && current[key] && typeof old[key] === 'object' && typeof current[key] === 'object') {
      compareSchema(old[key], current[key], label, path + '.*', add);
    } else if (key === 'not' && old[key] && current[key]) {
      compareSchema(old[key], current[key], label, path + '（排除规则）', add);
    } else if (Array.isArray(old[key]) && Array.isArray(current[key]) && key !== 'extensions') {
      const [removed, added] = unmatchedVariants(old[key], current[key]);
      if (removed.length === 1 && added.length === 1) {
        compareSchema(removed[0], added[0], label, at + '（' + keyLabel + '分支）', add);
      } else {
        add(label + '：' + at + ' 的' + keyLabel + '变更');
      }
    } else {
      add(label + '：' + at + ' 的' + keyLabel + '变更');
    }
  }
}

// Cancel equal definitions before comparing remaining variants in a shared identity group.
function unmatchedVariants(old, current) {
  const counts = new Map();
  for (const item of current) {
    const key = JSON.stringify(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const removed = old.filter((item) => {
    const key = JSON.stringify(item);
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
  const added = current.filter((item) => {
    const key = JSON.stringify(item);
    const count = counts.get(key) ?? 0;
    if (!count) return false;
    counts.set(key, count - 1);
    return true;
  });
  return [removed, added];
}

function compareVariants(old, current, inspect) {
  const [removed, added] = unmatchedVariants(old, current);
  for (let i = 0; i < Math.max(removed.length, added.length); i++) inspect(removed[i], added[i]);
}

function compareDocumentation(old, current, label, add) {
  if (old.description !== current.description) add(label + '说明变更');
  if (old.example !== current.example) add(label + '示例变更');
}

function compareParameters(old, current, add) {
  const key = (param) => JSON.stringify([param.in, param.name]);
  const previous = group(old, key);
  const next = group(current, key);
  for (const id of keysOf(previous, next)) {
    compareVariants(previous.get(id) ?? [], next.get(id) ?? [], (a, b) => {
      const param = b ?? a;
      const name = fieldPath(param.in, param.name);
      if (!a || !b) {
        add('请求参数变更：' + (b ? '新增 ' : '移除 ') + name);
        return;
      }
      if (a.required !== b.required) add('请求参数变更：' + name + (b.required ? ' 变为必填' : ' 变为非必填'));
      compareDocumentation(a, b, '请求参数 ' + name + ' 的', add);
      compareSchema(a.schema, b.schema, '请求参数结构变更', name, add);
    });
  }
}

function compareRequestBody(old, current, add) {
  if (!old || !current) {
    if (old !== current) add(current ? '新增请求体' : '移除请求体');
    return;
  }
  if (old.contentType !== current.contentType) add('请求体媒体类型变更');
  if (old.required !== current.required) add(current.required ? '请求体变为必填' : '请求体变为非必填');
  compareDocumentation(old, current, '请求体', add);
  compareSchema(old.schema, current.schema, '请求体结构变更', '', add);
}

function compareResponses(old, current, add) {
  const previous = group(old, (response) => response.status);
  const next = group(current, (response) => response.status);
  for (const status of keysOf(previous, next)) {
    if (!previous.has(status) || !next.has(status)) {
      add('响应状态变更：' + (next.has(status) ? '新增 ' : '移除 ') + status);
      continue;
    }
    const before = previous.get(status);
    const after = next.get(status);
    const inspect = (a, b) => {
      if (!a || !b || a.contentType !== b.contentType) add('响应 ' + status + ' 的媒体类型变更');
      if (!a || !b) {
        compareSchema(a?.schema, b?.schema, '响应 ' + status + ' 结构变更', '', add);
        return;
      }
      compareDocumentation(a, b, '响应 ' + status + ' 的', add);
      compareSchema(a.schema, b.schema, '响应结构变更（' + status + '）', '', add);
    };
    if (before.length === 1 && after.length === 1) inspect(before[0], after[0]);
    else {
      const oldMedia = group(before, (response) => response.contentType ?? '');
      const currentMedia = group(after, (response) => response.contentType ?? '');
      for (const media of keysOf(oldMedia, currentMedia)) {
        compareVariants(oldMedia.get(media) ?? [], currentMedia.get(media) ?? [], inspect);
      }
    }
  }
}

function describeChanges(old, current) {
  if (!old) return ['接口契约变更'];
  const reasons = new Set();
  const add = (reason) => reasons.add(reason);
  if (old.method !== current.method) add('HTTP 方法变更：' + old.method + ' → ' + current.method);
  if (old.path !== current.path) add('路径变更：' + old.path + ' → ' + current.path);
  if (old.summary !== current.summary || old.description !== current.description) add('接口注释变更');
  if (!same(old.tags, current.tags)) add('接口标签变更');
  compareParameters(old.params ?? [], current.params ?? [], add);
  compareRequestBody(old.requestBody, current.requestBody, add);
  compareResponses(old.responses ?? [], current.responses ?? [], add);
  return [...reasons];
}

function comparisonKey(contract) {
  const { method, path, handler, ...fields } = contract;
  return JSON.stringify(fields);
}

function sameOrigin(old, current) {
  const file = (value) => typeof value === 'string' && value.replaceAll('\\', '/').replace(/^\.\//, '');
  const oldFile = file(old.source?.file);
  if (!oldFile || oldFile !== file(current.source?.file)) return false;
  if (old.contract.handler || current.contract.handler) {
    return Boolean(old.contract.handler && old.contract.handler === current.contract.handler);
  }
  const line = old.source?.line;
  return Number.isInteger(line) && line > 0 && line === current.source?.line;
}

function markPairedMoves(added, removed) {
  const additions = group(added, ({ contract }) => comparisonKey(contract));
  const removals = group(removed, ({ contract }) => comparisonKey(contract));
  for (const [key, current] of additions) {
    const previous = removals.get(key);
    if (current.length !== 1 || previous?.length !== 1 || !sameOrigin(previous[0], current[0])) continue;
    const [before] = previous;
    const [after] = current;
    const reasons = [];
    if (before.contract.path !== after.contract.path) {
      reasons.push('疑似路径变更：' + before.contract.path + ' → ' + after.contract.path);
    }
    if (before.contract.method !== after.contract.method) {
      reasons.push('疑似 HTTP 方法变更：' + before.contract.method + ' → ' + after.contract.method);
    }
    before.change.reasons.push(...reasons);
    after.change.reasons.push(...reasons);
  }
}

function sourceLocation(source) {
  if (!source) return {};
  const { file, line } = source;
  return { source: { file, line } };
}

/** Compare an observed scan against baseline snapshots without mutating either input. */
export function diffEndpoints(endpoints, baseline, { includeUncertain = false, complete = true, canExpireIgnores = complete } = {}) {
  const projection = project({ baseline, currentScan: endpoints, completeness: complete });
  const { counts } = projection;
  const { added, modified, removed, failed, uncertain } = counts;
  const changes = [];
  const expiredIgnores = [];
  const additions = [];
  const removals = [];
  for (const item of projection.items) {
    const { id, endpoint, previous, state: kind, underlyingKind, fingerprint, contract, reasonCode } = item;
    if (kind === 'ignored') continue;
    if (kind !== 'uncertain' && baseline?.ignores?.[id] && canExpireIgnores && (endpoint || complete)) expiredIgnores.push(id);
    if (kind === 'synced' || kind === 'unpublished' || (kind === 'uncertain' && !includeUncertain)) continue;
    const source = endpoint?.source ?? previous?.source;
    const reasons = [];
    const change = {
      id, kind, underlyingKind, reasonCode, reasons, confidence: kind === 'uncertain' ? 'uncertain' : 'certain',
      ...(endpoint && { endpoint, currentFingerprint: fingerprint }),
      ...(previous && { previousFingerprint: previous.fingerprint }), ...sourceLocation(source),
    };
    if (kind === 'uncertain') {
      if (reasonCode === 'UNCERTAIN_ROUTE' && item.reviewable && previous?.remoteMissing) {
        reasons.push(missingReason);
      }
      if (reasonCode === 'INCOMPLETE_SCAN') reasons.push('扫描范围不完整，暂时无法判断是否移除');
      else if (reasonCode === 'PATH_UNCONFIRMED') reasons.push('同一路径的其他方法同步结果未确认，请先核对远端结果');
      else if (reasonCode === 'REMOTE_MISMATCH') reasons.push('无法核实远端接口身份');
      else if (reasonCode === 'REMOTE_UNVERIFIED') reasons.push(previous?.remoteIdKey
        ? 'Apifox 已有同路径的其他请求方法，已阻止重复上传。'
        : 'Apifox 中已有此路径，但尚未核实接口内容。请对照远端文档。');
      else {
        reasons.push(...(endpoint?.notes?.length ? endpoint.notes : ['接口契约无法确定']));
        if (reasonCode === 'UNCERTAIN_ROUTE' && endpoint?.completeness && baseline?.confirmations?.[id]) {
          const [before, after] = comparableContracts(previous, endpoint, contract);
          if (before && after) reasons.push(...describeChanges(before, after));
        }
      }
    } else if (underlyingKind === 'removed') {
      reasons.push('扫描范围内已不存在此接口');
      if (previous?.contract) removals.push({ change, contract: previous.contract, source });
    } else if (reasonCode === 'REMOTE_MISSING') {
      reasons.push(missingReason);
    } else if (underlyingKind === 'added') {
      reasons.push('新增接口');
      additions.push({ change, contract, source });
    } else if (underlyingKind === 'modified') {
      const [before, after] = comparableContracts(previous, endpoint, contract);
      if (before && after) reasons.push(...describeChanges(before, after));
      if (!reasons.length) reasons.push('接口契约变更，部分字段无法比对，请核对源码和远端文档');
    }
    if (kind === 'failed') {
      if (reasonCode === 'DELETE_UNAVAILABLE') reasons.push('无法核实远端接口，尚未发起删除');
      else if (reasonCode === 'DELETE_UNCONFIRMED') reasons.push('上次删除结果未确认，请先核对远端结果');
      else reasons.push(endpoint ? '上次上传未确认，请先核对远端结果' : '上次删除失败，请先核对远端结果');
    }
    changes.push(change);
  }
  if (complete) markPairedMoves(additions, removals);
  const summary = { added, modified, removed, failed, uncertain, total: pathCount(changes) };
  return { changes, summary, expiredIgnores, counts, projection };
}
