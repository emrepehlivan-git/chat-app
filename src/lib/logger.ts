/**
 * Server logger. In production every line is a single JSON object (read directly by collectors such as
 * Docker, Loki or CloudWatch); in development a readable single line. Never logs message content, passwords or keys.
 */

type Level = "debug" | "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const configured = (process.env.LOG_LEVEL ?? "").toLowerCase() as Level;
const minLevel = ORDER[configured] ?? (process.env.NODE_ENV === "production" ? ORDER.info : ORDER.debug);
const json = process.env.LOG_FORMAT ? process.env.LOG_FORMAT === "json" : process.env.NODE_ENV === "production";

function serializeError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const { code } = error as Error & { code?: unknown };
  return {
    name: error.name,
    message: error.message,
    ...(code !== undefined ? { code } : {}),
    stack: error.stack,
    ...(error.cause !== undefined ? { cause: serializeError(error.cause) } : {}),
  };
}

function normalize(fields: Fields) {
  const out: Fields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    out[key] = value instanceof Error || key === "err" ? serializeError(value) : value;
  }
  return out;
}

function write(level: Level, scope: string | undefined, message: string, fields: Fields = {}) {
  if (ORDER[level] < minLevel) return;
  const data = normalize(fields);
  const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;

  if (json) {
    stream.write(`${JSON.stringify({ time: new Date().toISOString(), level, ...(scope ? { scope } : {}), msg: message, ...data })}\n`);
    return;
  }

  const { err, ...rest } = data;
  const extras = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : "";
  const tag = scope ? `[${scope}] ` : "";
  stream.write(`${new Date().toISOString().slice(11, 23)} ${level.toUpperCase().padEnd(5)} ${tag}${message}${extras}\n`);
  if (err) {
    const stack = (err as { stack?: string }).stack ?? JSON.stringify(err);
    stream.write(`${stack}\n`);
  }
}

export type Logger = {
  debug: (message: string, fields?: Fields) => void;
  info: (message: string, fields?: Fields) => void;
  warn: (message: string, fields?: Fields) => void;
  error: (message: string, fields?: Fields) => void;
  child: (scope: string) => Logger;
};

function createLogger(scope?: string): Logger {
  return {
    debug: (message, fields) => write("debug", scope, message, fields),
    info: (message, fields) => write("info", scope, message, fields),
    warn: (message, fields) => write("warn", scope, message, fields),
    error: (message, fields) => write("error", scope, message, fields),
    child: (child) => createLogger(scope ? `${scope}.${child}` : child),
  };
}

export const logger = createLogger();
