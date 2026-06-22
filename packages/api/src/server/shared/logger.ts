/**
 * r4-api-observability T0.1 — thin structured JSON logger.
 *
 * Emits one JSON line per call (`{level, msg, ...obj}`) to an injectable sink
 * (default stdout). Conforms to the existing `{info,warn,error}(obj, msg)`
 * convention used by graceful-drain / webhook-reconciler so injected loggers
 * compose. Intentionally NOT pino (ADR D3 — KISS, zero transitive deps; swap
 * behind this interface later if log volume/perf demands it).
 */
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  info(obj: LogFields, msg: string): void;
  warn(obj: LogFields, msg: string): void;
  error(obj: LogFields, msg: string): void;
}

type Level = 'info' | 'warn' | 'error';

function safeStringify(level: Level, obj: LogFields, msg: string): string {
  try {
    return JSON.stringify({ level, msg, ...obj });
  } catch {
    // circular / non-serializable payload — never throw from a log call.
    return JSON.stringify({ level, msg, _logError: 'unserializable' });
  }
}

/**
 * Build a structured JSON logger writing to `sink` (default `console.log`).
 * @param sink receives one fully-formed JSON line per log call.
 */
export function createJsonLogger(sink: (line: string) => void = (l) => console.log(l)): Logger {
  const emit = (level: Level) => (obj: LogFields, msg: string): void => {
    sink(safeStringify(level, obj, msg));
  };
  return { info: emit('info'), warn: emit('warn'), error: emit('error') };
}
