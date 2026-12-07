// Keeps passwords, tokens and other secrets out of every log destination.

export const REDACTED = "[REDACTED]";
const MAX_DEPTH = 8;

// Compared against the key in lower case with "_" and "-" removed.
const SECRET_KEY = /password|passwd|secret|authorization|cookie|apikey|privatekey|credential|token$|otp$|otpcode$|otphash$|^pwd$|^pass$|smtp.*pass$|^cvv$/;

export const isSecretKey = (key: string) => SECRET_KEY.test(key.toLowerCase().replace(/[_-]/g, ""));

// Secrets that end up inside a string: headers, JWTs, serialised JSON, query strings and connection URLs.
const TEXT_RULES: Array<[RegExp, string]> = [
  // Postgres duplicate-key detail quotes the value: Key (token)=(...)
  [/(\([^()]*(?:password|secret|token|otp)[^()]*\)=\()(?!\[REDACTED\]\))[^()]+/gi, `$1${REDACTED}`],
  [/\b(Bearer|Basic)\s+(?=[A-Za-z._~+/-]*[0-9=])[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g, REDACTED],
  [/("[\w-]*(?:password|passwd|secret|token|otp|api_?key|authorization)(?:_?hash)?"\s*:\s*)"(?!\[REDACTED\]")(?:\\.|[^"\\])*"/gi, `$1"${REDACTED}"`],
  [/\b([\w-]*(?:password|passwd|secret|token|api_?key)=)(?!\[REDACTED\])[^&\s"',;]+/gi, `$1${REDACTED}`],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@"]*:)(?!\[REDACTED\]@)[^/\s@"]+@/gi, `$1${REDACTED}@`],
];

export const redactText = (text: string) => TEXT_RULES.reduce((out, [rule, to]) => out.replace(rule, to), text);

/** A copy of `value` that is safe to log. The original is never changed. */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "string") return redactText(value);
  if (!value || typeof value !== "object") return value;
  if (Buffer.isBuffer(value)) return "[Buffer]";
  if (seen.has(value)) return "[Circular]";
  if (depth >= MAX_DEPTH) return "[Truncated]";
  seen.add(value);
  try {
    const source: any = value;
    if (typeof source.toJSON === "function") return redact(source.toJSON(), depth + 1, seen);
    if (Array.isArray(source)) return source.map((item) => redact(item, depth + 1, seen));
    const entries: Array<[string, unknown]> = Object.entries(source);
    if (source instanceof Error) entries.push(["name", source.name], ["message", source.message], ["stack", source.stack]);
    return Object.fromEntries(entries.map(([key, item]) => [key, redactEntry(key, item, depth + 1, seen)]));
  } finally {
    seen.delete(value);
  }
}

// Booleans and empty values carry no secret ("keySecret: true" only says one was given).
export function redactEntry(key: string, value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (isSecretKey(key) && value !== null && value !== undefined && value !== "" && typeof value !== "boolean") return REDACTED;
  return redact(value, depth, seen);
}

/** One line of an existing log file with its secrets removed; unchanged when it has none. */
export function cleanLine(line: string): string {
  if (line.startsWith("{")) {
    try {
      const entry = JSON.parse(line);
      const clean = JSON.stringify(redact(entry));
      return clean === JSON.stringify(entry) ? line : clean;
    } catch { /* not JSON: treat as text */ }
  }
  return redactText(line);
}
