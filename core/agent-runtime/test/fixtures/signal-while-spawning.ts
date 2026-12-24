// New in this repository, for termination-signals.test.ts.
// Starts the CLI at argv[3] and raises a real SIGTERM on itself at an exact point of the run, so the test doesn't depend
// on timing. The CLI's pid, if it got one, goes to stdout. A run that outlives the signal ends with exit code 7.
// argv[2] says where: `capture` and `quota-baseline` right after spawn() returns (or throws), before their next
// statement; `timeout` right before a timed-out CLI is killed.
import childProcess from "node:child_process";
import { readFile, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

import { NOOP_REDACTOR } from "../../src/logger/redactor.ts";

const [, , mode, bin, ...args] = process.argv;
if (mode === undefined || bin === undefined) throw new Error("usage: signal-while-spawning.ts <mode> <bin> [args]");

const realSpawn = childProcess.spawn;
const realKill = process.kill.bind(process);
const raise = (): void => void realKill(process.pid, "SIGTERM");

childProcess.spawn = ((...spawnArgs: Parameters<typeof realSpawn>) => {
  try {
    const child = realSpawn(...spawnArgs);
    if (child.pid !== undefined) writeSync(1, `${child.pid}\n`);
    return child;
  } finally {
    if (mode !== "timeout") raise();
  }
}) as typeof realSpawn;
syncBuiltinESMExports();

if (mode === "timeout") {
  process.kill = (pid, signal) => {
    if (pid < 0 && signal === "SIGKILL") {
      process.kill = realKill;
      raise();
    }
    return realKill(pid, signal);
  };
}

const cwd = process.cwd();
const { spawnCapture } = await import("../../src/skill/spawn-capture.ts");
const { readQuotaBaseline } = await import("../../src/skill/codex-quota-baseline.ts");
// From an I/O callback, as most runs start: the event loop then runs setImmediate callbacks before it looks for signals.
await new Promise<void>((done) => readFile(import.meta.filename, () => done()));
const timeoutMs = mode === "timeout" ? 1 : 60_000;
const run =
  mode === "quota-baseline"
    ? readQuotaBaseline({ bin, cwd, env: {}, timeoutMs, redactor: NOOP_REDACTOR })
    : spawnCapture({ bin, args: args.map((arg) => arg.replace("<NUL>", "\0")), cwd, env: {}, timeoutMs, captureCapBytes: 1024, label: "Test" });
await run.catch(() => {});
await new Promise((done) => setTimeout(done, 100));
process.exitCode = 7;
