export const WATCH_DEFAULTS = Object.freeze({
  debounceMs: 400, minIntervalMs: 2_000, maxWaitMs: 5_000, manualCooldownMs: 0, statusGraceMs: 500,
});

const iso = (time) => time === undefined ? null : new Date(time).toISOString();
const duration = (value, fallback) => Number.isFinite(value) && value >= 0 ? value : fallback;

// One active token and one coalesced request per physical directory. The watcher
// owns all timers and I/O; this policy can be driven entirely by a test clock.
export function createWatchSchedule({ now = Date.now, minIntervalMs, maxWaitMs, manualCooldownMs } = {}) {
  let generation = 0;
  let lastResultGeneration = null;
  let lastEvent, lastStart, lastCompleted, lastSource;
  let pending, active;
  let queueReason = null;
  let failed = false;

  function request(source = 'file', config = {}) {
    // Compatibility with request(asSoonAsAllowed) and dueIn(debounceMs).
    if (typeof source === 'boolean') source = source ? 'rescan' : 'file';
    const time = now();
    if (source === 'file') lastEvent = time;
    const scopeChange = source === 'config' || source === 'git';
    if (scopeChange) {
      lastResultGeneration = null;
      lastCompleted = undefined;
      pending = undefined;
      queueReason = null;
    }
    if (source !== 'retry') failed = false;
    const interval = duration(minIntervalMs ?? config.watchMinIntervalMs, WATCH_DEFAULTS.minIntervalMs);
    const wait = duration(maxWaitMs ?? config.watchMaxWaitMs, WATCH_DEFAULTS.maxWaitMs);
    const debounce = duration(config.watchDebounceMs, WATCH_DEFAULTS.debounceMs);
    pending ??= { source, first: time, last: time, interval, debounce, wait };
    if (source === 'manual') {
      if (active && pending.source === 'manual') pending.source = active.source;
      pending.interval = duration(manualCooldownMs ?? config.watchManualCooldownMs, WATCH_DEFAULTS.manualCooldownMs);
    } else if (source !== 'retry' && pending.source === 'manual') {
      // A manual request may accelerate a file scan, but must not hide it from other subscribers.
      pending.source = source;
    }
    // Once the quiet window has elapsed, events during cooldown join the ready batch.
    if (source !== 'file') pending.readyAt ??= time;
    if (time >= pending.last + pending.debounce) pending.readyAt ??= pending.last + pending.debounce;
    pending.last = time;
    generation++;
  }

  function eligibleAt(debounce = pending?.debounce) {
    if (!pending) return undefined;
    const ready = pending.readyAt ?? Math.min(pending.last + debounce, pending.first + pending.wait);
    return lastStart === undefined ? ready : Math.max(ready, lastStart + pending.interval);
  }

  function take() {
    if (active || !pending) return;
    active = { generation, source: pending.source };
    lastSource = active.source;
    pending = undefined;
    failed = false;
    lastStart = now();
    return active;
  }

  function finish(token, success) {
    if (!active || token !== active) return;
    active = undefined;
    queueReason = null;
    if (success && generation === token.generation) {
      lastCompleted = now();
      lastResultGeneration = generation;
    }
  }

  function snapshot() {
    const phase = failed ? 'failed' : queueReason ? 'queued'
      : active ? pending ? 'scanningDirty' : 'scanning' : pending ? 'dirty' : 'idle';
    return Object.freeze({
      phase, generation, lastResultGeneration, pending: Boolean(pending),
      source: (failed ? lastSource : pending?.source ?? lastSource) ?? null, queueReason,
      lastEventAt: iso(lastEvent), lastScanStartedAt: iso(lastStart),
      lastCompletedAt: iso(lastCompleted), nextEligibleAt: iso(eligibleAt()),
      outdated: failed || (generation > 0 && generation !== lastResultGeneration),
    });
  }

  return {
    request, take, finish, snapshot,
    dueIn(debounce) {
      return pending ? Math.max(0, eligibleAt(debounce) - now()) : undefined;
    },
    isCurrent(token) { return token === active && token?.generation === generation; },
    queued(reason) {
      if (queueReason && !reason) lastStart = now();
      queueReason = reason;
    },
    fail() { failed = true; queueReason = null; },
    clear() { pending = active = undefined; queueReason = null; },
  };
}
