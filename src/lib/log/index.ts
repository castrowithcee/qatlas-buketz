/**
 * Structured logging: one JSON object per line on stdout.
 * Never pass job payloads, passwords or connection strings; the redaction below is only a safety net.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

const FORBIDDEN_KEY =
  /pass|secret|token|payload|dsn|connection|authorization|cookie|content/i;

export function buildLogLine(
  level: LogLevel,
  message: string,
  fields: LogFields = {},
  now: Date = new Date(),
): string {
  const safe: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    safe[key] = FORBIDDEN_KEY.test(key) ? "[redacted]" : value;
  }
  // Reserved keys last, so that fields cannot overwrite them.
  return JSON.stringify({ ...safe, time: now.toISOString(), level, message });
}

export function log(
  level: LogLevel,
  message: string,
  fields?: LogFields,
): void {
  // console.log instead of process.stdout: also valid in Next's non-Node runtimes.
  console.log(buildLogLine(level, message, fields));
}

/** Error name and code only; messages of driver errors may echo connection details. */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return { error: error.name, ...(typeof code === "string" ? { code } : {}) };
  }
  return { error: "unknown" };
}
