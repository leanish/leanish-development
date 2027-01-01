import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { withTempDir } from "../src/temp-dir.ts";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const listeners = () => SIGNALS.map((signal) => process.listenerCount(signal));

const removal = vi.hoisted(() => ({ fails: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rm: (...args: Parameters<typeof fs.rm>) => (removal.fails ? Promise.reject(new Error("EBUSY")) : fs.rm(...args)) };
});

it.each([false, true])("stops listening for signals once it's done (its removal fails: %s)", async (fails) => {
  removal.fails = fails;
  const before = listeners();
  let directory = "";
  const done = withTempDir("widget-it", mkdtempSync(join(tmpdir(), "tool-runtime-test-")), "x-", async (path) => {
    directory = path;
    expect(listeners()).toEqual(before.map((count) => count + 1));
  });
  if (fails) await expect(done).rejects.toThrow("EBUSY");
  else await done;
  expect(existsSync(directory)).toBe(fails);
  expect(listeners()).toEqual(before);
});
