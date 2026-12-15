import { isDeepStrictEqual } from 'node:util';
import { withBaseline } from '../baseline.js';
import { snapshot } from '../ledger.js';

const partitions = ['endpoints', 'confirmations', 'attempts', 'ignores'];

function changed() {
  throw Object.assign(new Error('所选接口或项目已变化，请刷新后重新确认。'), { code: 'PLAN_CHANGED' });
}

// buildView 已验证所选版本。等锁期间其他会话可以更新账本，只比较本批涉及的记录。
export async function applyIgnore({ action, selected, identity, baseline, scan, storageHome, signal, isCurrent }) {
  const guard = async () => {
    signal?.throwIfAborted();
    if (isCurrent && !await isCurrent()) changed();
  };
  try {
    if (!['ignore', 'unignore'].includes(action) || !Array.isArray(selected) || !selected.length) changed();
    const ids = new Set();
    for (const item of selected) {
      const id = item?.id;
      if (typeof id !== 'string' || !id.trim() || id in Object.prototype || ids.has(id)) changed();
      ids.add(id);
    }
    await guard();
    return await withBaseline(identity, { storageHome, signal }, async ({ baseline: live, save }) => {
      if (!live?.meta.initialized || baseline?.key !== live.key || baseline.createdAt !== live.createdAt
        || !isDeepStrictEqual(live.meta, baseline.meta)) changed();
      const current = new Map(scan.endpoints.map((endpoint) => [endpoint.id, endpoint]));
      const now = new Date().toISOString();
      for (const id of ids) {
        if (partitions.some((key) => !isDeepStrictEqual(live[key][id], baseline[key][id]))) changed();
        const ignored = live.ignores[id];
        if (action === 'unignore') {
          if (!ignored) changed();
          delete live.ignores[id];
          const { fingerprint } = ignored;
          if (!fingerprint.startsWith('removed:') && !live.confirmations[id] && live.attempts[id]?.fingerprint !== fingerprint) {
            live.attempts[id] = { fingerprint, at: now, code: 'REVIEW_REQUIRED' };
          }
          continue;
        }
        const endpoint = current.get(id);
        const previous = live.confirmations[id] ?? live.endpoints[id];
        if (!scan.sourceComplete || (endpoint ? endpoint.confidence !== 'certain' : !scan.complete || !previous)) changed();
        // 区分删除和现存版本，即使同契约恢复也能让差异引擎判定忽略过期。
        const entry = endpoint && snapshot(endpoint);
        const fingerprint = entry ? entry.fingerprint : `removed:${previous.fingerprint}`;
        if (ignored?.fingerprint === fingerprint) changed();
        if (entry) live.endpoints[id] = entry;
        live.ignores[id] = { fingerprint, ignoredAt: now };
      }
      live.updatedAt = now;
      await save(live, guard);
      return { ok: true, changed: ids.size };
    });
  } catch (error) {
    if (error.code === 'BASELINE_CHANGED') changed();
    if (error.code) throw error;
    throw Object.assign(new Error('无法更新本地忽略状态。', { cause: error }), { code: 'BASELINE_FAILED' });
  }
}
