const SENSITIVE_FIELD = /^(?:access[_-]?token|token|authorization)$/i;

export function createLogger(sink, readToken = () => undefined) {
  function redact(value, token, visited = new WeakSet()) {
    if (typeof value === 'string') {
      const withoutToken = token ? value.replaceAll(token, '[redacted]') : value;
      return withoutToken.replace(/\baf_[\w.-]+/gi, '[redacted]');
    }
    if (value === null || typeof value !== 'object') return value;
    if (visited.has(value)) return '[circular]';
    visited.add(value);
    if (Array.isArray(value)) return value.map((item) => redact(item, token, visited));
    const fields = value instanceof Error ? { name: value.name, message: value.message } : value;
    return Object.fromEntries(Object.entries(fields).map(([key, entry]) => [
      redact(key, token), SENSITIVE_FIELD.test(key) ? '[redacted]' : redact(entry, token, visited),
    ]));
  }

  return Object.fromEntries(['info', 'warn', 'error', 'debug'].map((level) => [
    level, (message, details = {}) => {
      const token = readToken();
      sink[level]?.(redact(message, token), redact(details, token));
    },
  ]));
}
