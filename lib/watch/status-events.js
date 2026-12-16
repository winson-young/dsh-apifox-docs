import { randomUUID } from 'node:crypto';

// Each cursor covers a single session. Reconnecting between two changes cannot miss the second one.
export function createStatusEvents(heartbeatMs = 20_000) {
  const channels = new Map();
  let disposed = false;

  function changed(id) {
    const channel = channels.get(id);
    if (!channel) return;
    channel.cursor = randomUUID();
    for (const wake of channel.waiters) wake(true);
  }

  function wait(id, since, signal) {
    signal?.throwIfAborted();
    if (disposed) return { ok: false, code: 'UNAVAILABLE' };
    const channel = channels.get(id) ?? { cursor: randomUUID(), waiters: new Set() };
    channels.set(id, channel);
    if (channel.cursor !== since) return { ok: true, cursor: channel.cursor, changed: true };
    return new Promise((resolve, reject) => {
      function finish(changed) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        channel.waiters.delete(finish);
        if (signal?.aborted) reject(signal.reason);
        else resolve({ ok: !disposed, cursor: channel.cursor, changed });
      }
      const abort = () => finish(false);
      const timer = setTimeout(() => finish(false), heartbeatMs);
      timer.unref?.();
      channel.waiters.add(finish);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  function release(id) {
    changed(id);
    channels.delete(id);
  }

  return { changed, wait, release, dispose() {
    disposed = true;
    for (const id of channels.keys()) release(id);
  } };
}
