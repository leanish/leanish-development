// New in this repository, for termination-signals.test.ts.
// Starts the CLI at argv[3] and raises a real SIGTERM on itself at an exact point of the run, so the test doesn't depend
// on timing. The CLI's pid, if it got one, goes to stdout. A run that outlives the signal ends with exit code 7, or 1 if
// it failed. argv[2] says where: `before-spawn` right before spawn(); `capture` and `quota-baseline` right after it
// returns (or throws), before their next statement; `timeout` right before a timed-out CLI is killed; `twice` as
// `capture`, and again right before the first signal's kill. The `wait-` modes raise it while the run waits for a killed
// group to disappear, and write `killed again` to stdout if the signal's listener kills that group: `wait-capture` and
// `wait-quota-baseline` once the CLI has exited, `wait-timeout` and `wait-grace` once it was killed for not doing so.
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
  if (mode === "before-spawn") raise();
  try {
    const child = realSpawn(...spawnArgs);
    if (child.pid !== undefined) writeSync(1, `${child.pid}\n`);
    return child;
  } finally {
    if (mode === "capture" || mode === "quota-baseline" || mode === "twice") raise();
  }
}) as typeof realSpawn;
syncBuiltinESMExports();

if (mode === "timeout" || mode === "twice") {
  process.kill = (pid, signal) => {
    if (pid < 0 && signal === "SIGKILL") {
      process.kill = realKill;
      raise();
    }
    return realKill(pid, signal);
  };
}

if (mode.startsWith("wait-")) {
  let raised = false;
  let handlingSignal = false;
  const realEmit = process.emit.bind(process) as (event: string, ...args: unknown[]) => boolean;
  process.emit = ((event: string, ...eventArgs: unknown[]) => {
    handlingSignal = event === "SIGTERM";
    try {
      return realEmit(event, ...eventArgs);
    } finally {
      handlingSignal = false;
    }
  }) as typeof process.emit;
  process.kill = (pid, signal) => {
    if (typeof pid !== "number" || pid > 0 || raised) {
      if (handlingSignal && signal === "SIGKILL") writeSync(1, "killed again\n");
      return realKill(pid, signal);
    }
    if (signal === 0) {
      raised = true;
      raise();
      return true;
    }
    // Answers as if a member were still there, so that the run waits for it.
    try {
      realKill(pid, signal);
    } catch {}
    return true;
  };
}

const cwd = process.cwd();
const { spawnCapture } = await import("../../src/skill/spawn-capture.ts");
const { readQuotaBaseline } = await import("../../src/skill/codex-quota-baseline.ts");
// From an I/O callback, as most runs start: the event loop then runs setImmediate callbacks before it looks for signals.
await new Promise<void>((done) => readFile(import.meta.filename, () => done()));
const timeoutMs = mode === "timeout" || mode === "wait-timeout" || mode === "wait-grace" ? 1 : 60_000;
const run =
  mode === "quota-baseline" || mode === "wait-quota-baseline" || mode === "wait-grace"
    ? readQuotaBaseline({ bin, cwd, env: {}, timeoutMs, redactor: NOOP_REDACTOR })
    : spawnCapture({ bin, args: args.map((arg) => arg.replace("<NUL>", "\0")), cwd, env: {}, timeoutMs, captureCapBytes: 1024, label: "Test" });
await run;
await new Promise((done) => setTimeout(done, 100));
process.exitCode = 7;
