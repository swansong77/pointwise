const SENSITIVE_KEYS = /pass(word)?|secret|token|credential|session|cookie|otp|code|authorization|ssn/i;

/** Removes anything secret-looking from an object before it is logged or stored in an audit row. */
export function redact<T>(value: T, depth = 0): T {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SENSITIVE_KEYS.test(k) ? '[redacted]' : redact(v, depth + 1);
  return out as T;
}
