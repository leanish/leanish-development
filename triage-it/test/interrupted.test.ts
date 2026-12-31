import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it, vi } from "vitest";

import { put, tempDir, TICKET } from "./fixtures.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

it("ends a clone in progress when only the command gets the signal, and leaves nothing behind", async () => {
  const root = tempDir();
  const pid = join(root, "git.pid");
  // A Git that never finishes.
  chmodSync(put(join(root, "bin", "git"), `#!/bin/sh\necho $$ > '${pid}.new' && mv '${pid}.new' '${pid}'\nexec sleep 60\n`), 0o755);
  const temporary = join(root, "tmp");
  put(join(temporary, "keep"), "");
  const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env["PATH"]}`, TMPDIR: temporary };
  const command = spawn(process.execPath, [CLI, "--ticket", put(join(root, "ticket.json"), JSON.stringify(TICKET)), "--repo", "leanish/widget"], { env, stdio: "ignore" });
  await vi.waitFor(() => expect(existsSync(pid)).toBe(true), { timeout: 10_000 });
  expect(readdirSync(temporary)).toHaveLength(2);

  command.kill("SIGTERM");
  const [, signal] = await once(command, "exit");

  expect(signal).toBe("SIGTERM");
  expect(readdirSync(temporary)).toEqual(["keep"]);
  expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow("ESRCH");
}, 20_000);
