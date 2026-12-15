export function createWatchSchedule({ now, minIntervalMs, maxWaitMs }) {
  let firstEvent;
  let lastEvent;
  let lastStart;
  let immediate = false;

  return {
    request(asSoonAsAllowed = false) {
      lastEvent = now();
      firstEvent ??= lastEvent;
      immediate ||= asSoonAsAllowed;
    },
    dueIn(debounceMs) {
      if (firstEvent === undefined) return undefined;
      const due = immediate ? firstEvent : Math.min(lastEvent + debounceMs, firstEvent + maxWaitMs);
      return Math.max(0, due - now(), lastStart === undefined ? 0 : lastStart + minIntervalMs - now());
    },
    take() {
      this.clear();
      lastStart = now();
    },
    clear() {
      firstEvent = undefined;
      lastEvent = undefined;
      immediate = false;
    },
  };
}
