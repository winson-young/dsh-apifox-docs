import { isDeepStrictEqual } from 'node:util';
import { withBaseline } from '../baseline.js';
import { project } from '../endpoint-state/projector.js';

const partitions = ['endpoints', 'confirmations', 'attempts', 'ignores'];

function changed() {
  throw Object.assign(new Error('所选接口或项目已变化，请刷新后重新确认。'), { code: 'PLAN_CHANGED' });
}

// buildView 已验证所选版本。等锁期间其他会话可以更新账本，只比较本批涉及的记录。
export async function applyIgnore({ action, selected, reason, identity, baseline, scan, storageHome, signal, isCurrent }) {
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
      const { byId } = project({ baseline: live, currentScan: scan.endpoints, completeness: scan.complete === true });
      const now = new Date().toISOString();
      for (const id of ids) {
        if (partitions.some((key) => !isDeepStrictEqual(live[key][id], baseline[key][id]))) changed();
        const item = byId.get(id);
        if (action === 'unignore') {
          if (item?.state !== 'ignored') changed();
          delete live.ignores[id];
          continue;
        }
        if (!scan.sourceComplete || !['added', 'modified', 'removed', 'failed'].includes(item?.state)) changed();
        // 投影中的删除指纹携带 removed: 前缀，原契约恢复时不再命中。
        live.ignores[id] = { fingerprint: item.fingerprint, ignoredAt: now, ...(reason && { reason }) };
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
