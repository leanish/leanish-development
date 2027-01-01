import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { terminal } from "./terminal.ts";

const SIGNALS: ReadonlyArray<NodeJS.Signals> = ["SIGINT", "SIGTERM", "SIGHUP"];

/** A private directory in `parent` that's gone when `use` settles, and also when a signal ends the process. `tool` signs the message when it can't be removed. */
export async function withTempDir<T>(tool: string, parent: string, prefix: string, use: (directory: string) => Promise<T>): Promise<T> {
  let directory: string | undefined;
  let handling = false;
  const stop = (): void => {
    for (const signal of SIGNALS) process.removeListener(signal, listener);
  };
  const removeLast = (signal: NodeJS.Signals): void => {
    // The other listeners kill the child that may be writing in the directory, and write the run report. Only then is it
    // removed, in the same tick as the process ends, so that nothing still running here can write it again.
    if (process.listenerCount(signal) > 1) {
      setTimeout(removeLast, 10, signal);
      return;
    }
    try {
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (err) {
      terminal(process.stderr).write(`${tool}: couldn't remove ${directory}: ${(err as Error).message}\n`);
    }
    stop();
    process.kill(process.pid, signal);
  };
  const listener = (signal: NodeJS.Signals): void => {
    if (handling) return;
    handling = true;
    removeLast(signal);
  };
  for (const signal of SIGNALS) process.on(signal, listener);
  try {
    directory = mkdtempSync(join(realpathSync(parent), prefix));
    return await use(directory);
  } finally {
    try {
      if (directory !== undefined) await rm(directory, { recursive: true, force: true });
    } finally {
      if (!handling) stop();
    }
  }
}
