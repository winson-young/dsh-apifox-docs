// Only deduplicate writes to one scope. The directory scan pool controls concurrency.
export function createScanQueue(initialize) {
  const flights = new Map();
  return function enqueue(key, options, subscriber) {
    let flight = flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const members = new Set();
      const isCurrent = () => [...members].some((member) => member.current());
      flight = { controller, members };
      flights.set(key, flight);
      flight.result = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        flight.started = true;
        for (const member of members) member.start();
        return initialize({ ...options, signal: controller.signal, isCurrent });
      }).finally(() => {
        if (flights.get(key) === flight) flights.delete(key);
      });
    }
    flight.members.add(subscriber);
    if (flight.started) subscriber.start();
    const leave = () => {
      flight.members.delete(subscriber);
      if (!flight.members.size && flights.get(key) === flight) {
        flights.delete(key);
        flight.controller.abort();
      }
    };
    subscriber.signal.addEventListener('abort', leave, { once: true });
    return flight.result.finally(() => {
      subscriber.signal.removeEventListener('abort', leave);
      leave();
    });
  };
}
