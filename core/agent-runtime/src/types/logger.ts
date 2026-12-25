// Copied from leanish/leanish-development core/runtime/src/types/logger.ts at c6282df; see PROVENANCE.md.
/**
 * Structured logger surface. `ConsoleLogger` writes JSON lines, with the
 * correlation fields the host set through `withCorrelation`.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  readonly [key: string]: unknown;
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Returns a child logger that includes the supplied fields on every line. */
  with(fields: LogFields): Logger;
}
