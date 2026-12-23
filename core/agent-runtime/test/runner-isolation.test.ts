import { describe, expect, it } from "vitest";

import { assertAbsolute, assertOutsideDenied } from "../src/skill/runner-isolation.ts";

describe("assertOutsideDenied", () => {
  it("accepts paths outside every denied root", () => {
    expect(() => assertOutsideDenied("CodexRunner", ["/var/tmp/wc"], ["/home/dev"], "working copy")).not.toThrow();
  });

  it("rejects a path inside or equal to a denied root, naming both", () => {
    expect(() => assertOutsideDenied("CodexRunner", ["/home/dev/repos/wc"], ["/home/dev"], "working copy")).toThrowError(
      "CodexRunner: working copy /home/dev/repos/wc is inside the read-denied /home/dev; tools can't resolve paths under a denied directory — move it outside",
    );
    expect(() => assertOutsideDenied("CodexRunner", ["/home/dev"], ["/home/dev"], "writable root")).toThrowError(/inside the read-denied/);
  });
});

describe("a failed check", () => {
  it("names the runner that made it", () => {
    expect(() => assertAbsolute("ClaudeCodeRunner", ["cache"], "writableRoots")).toThrowError("ClaudeCodeRunner: writableRoots entry 'cache' must be absolute");
    expect(() => assertOutsideDenied("ClaudeCodeRunner", ["/home/dev/wc"], ["/home/dev"], "working copy")).toThrowError(/^ClaudeCodeRunner: working copy/);
  });
});
