// New in this repository: a termination signal at the edges of a CLI's life, where nothing may outlive this process.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { spawnCapture } from "../src/skill/spawn-capture.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/signal-while-spawning.ts", import.meta.url));

let dir: string;
let hangingCli: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "termination-signals-"));
  hangingCli = join(dir, "hanging-cli");
  writeFileSync(hangingCli, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the fixture to its end: how it ended, the pid of the CLI it started, if any, and what else it wrote. */
async function signalled(mode: string, bin: string, ...args: string[]) {
  const parent = spawn(process.execPath, [FIXTURE, mode, bin, ...args], { cwd: dir, stdio: ["ignore", "pipe", "ignore"], timeout: 15_000, killSignal: "SIGKILL" });
  let out = "";
  parent.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
  const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
    parent.on("close", (code, signal) => done({ code, signal })),
  );
  const [pid, ...rest] = out.split("\n");
  return { ended, cliPid: pid === undefined || pid === "" ? undefined : Number(pid), rest: rest.join("") };
}

/** Whether `pid` ends by itself soon: a SIGKILL already sent can take a moment to show. One still running is killed. */
async function isGone(pid: number): Promise<boolean> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
      return true;
    }
    await new Promise((done) => setTimeout(done, 25));
  }
  process.kill(pid, "SIGKILL");
  return false;
}

describe("a termination signal", () => {
  it.each([
    ["right before spawnCapture's spawn", "before-spawn"],
    ["right after spawnCapture's spawn", "capture"],
    ["followed by a second one before the first one's kill", "twice"],
    ["right after the quota baseline's spawn", "quota-baseline"],
    ["right before a timed-out CLI is killed", "timeout"],
  ])("%s kills the CLI and ends this process by it", async (_when, mode) => {
    const { ended, cliPid } = await signalled(mode, hangingCli);
    if (cliPid === undefined) throw new Error("the CLI never started");
    expect({ ended, cliGone: await isGone(cliPid) }).toEqual({ ended: { code: null, signal: "SIGTERM" }, cliGone: true });
  }, 20_000);

  it.each([
    ["isn't found", "no-such-cli", []],
    ["can't be spawned at all", "sh", ["<NUL>"]],
  ])("during a spawn whose CLI %s still ends this process", async (_why, bin, args) => {
    expect(await signalled("capture", bin, ...args)).toEqual({ ended: { code: null, signal: "SIGTERM" }, cliPid: undefined, rest: "" });
  }, 20_000);

  // The system can give the group's id to another group by then.
  it.each([
    ["a CLI that exited", "wait-capture", () => "true"],
    ["a timed-out CLI", "wait-timeout", () => hangingCli],
    ["a quota server that exited", "wait-quota-baseline", () => "true"],
    ["a quota server that didn't exit", "wait-grace", () => hangingCli],
  ])("while waiting for the killed group of %s ends this process without killing that group again", async (_what, mode, bin) => {
    const { ended, rest } = await signalled(mode, bin());
    expect({ ended, rest }).toEqual({ ended: { code: null, signal: "SIGTERM" }, rest: "" });
  }, 20_000);
});

it("spawnCapture rejects, rather than throws, on options it can't read", async () => {
  const options = { bin: "true", args: [], cwd: dir, timeoutMs: 10_000, captureCapBytes: 1024, label: "Test" };
  const unreadable = Object.defineProperty({ ...options, env: {} }, "env", { get: () => { throw new Error("no env"); } });
  let run: Promise<unknown> | undefined;
  expect(() => { run = spawnCapture(unreadable); }).not.toThrow();
  await expect(run).rejects.toThrow("no env");
});

describe("spawnCapture's signal listeners", () => {
  const count = () => (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => process.listenerCount(signal));

  it.each([
    ["succeeds", "true", []],
    ["fails", "false", []],
    ["isn't found", "no-such-cli", []],
    ["can't be spawned at all", "true", ["\0"]],
  ])("are gone once it settles after a CLI that %s", async (_how, bin, args) => {
    const before = count();
    const run = spawnCapture({ bin, args, cwd: dir, env: {}, timeoutMs: 10_000, captureCapBytes: 1024, label: "Test" });
    await run.catch(() => {});
    expect(count()).toEqual(before);
  });
});
