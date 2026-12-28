// Copied from leanish/leanish-development core/runtime/test/unit/codex-permissions.test.ts at c6282df; see PROVENANCE.md.
// Local changes: imports this package's modules from `../src/` instead of `../../src/`.
import { describe, expect, it } from "vitest";

import {
  codexPermissionArgs,
  validateReadRules,
} from "../src/skill/codex-permissions.ts";
import { isInsidePath } from "../src/skill/runner-isolation.ts";

describe("codexPermissionArgs", () => {
  it("escapes paths into valid TOML basic strings", () => {
    const args = codexPermissionArgs({
      access: "read-only",
      gitDirs: [],
      gitEntries: [],
      stagedHome: "/tmp/staged",
      writableRoots: [],
      readDenied: ['/home/dev/odd "dir"\\x'],
      readAllowed: [],
    });
    expect(args).toContain(
      'permissions.agent-runtime.filesystem={":root"="read", ":workspace_roots"={"."="read"}, ' +
        '"/home/dev/odd \\"dir\\"\\\\x"="deny", "/tmp/staged/auth.json"="deny"}',
    );
  });

  it.each(["st*r", "q?", "br[old]", "br]"])("refuses the denied path %s, which Codex would read as a pattern", (name) => {
    const request = { access: "write", gitDirs: [], gitEntries: [], stagedHome: "/tmp/staged", writableRoots: [], readAllowed: [] } as const;
    expect(() => codexPermissionArgs({ ...request, readDenied: ["/home/dev/.ssh", `/home/dev/${name}`] })).toThrowError(`'/home/dev/${name}' has a glob character`);
    expect(() => codexPermissionArgs({ ...request, readDenied: [], stagedHome: `/tmp/${name}` })).toThrowError(`'/tmp/${name}/auth.json' has a glob character`);
  });

  it("ignores write-only inputs on a read-only run", () => {
    const args = codexPermissionArgs({
      access: "read-only",
      gitDirs: ["/metadata"],
      gitEntries: ["/wc/.git"],
      stagedHome: "/tmp/staged",
      writableRoots: ["/cache"],
      readDenied: [],
      readAllowed: [],
    });
    expect(args.join(" ")).not.toMatch(/\/wc\/\.git|\/cache|:tmpdir/);
  });
});

describe("validateReadRules", () => {
  it("accepts exceptions strictly inside a denied path", () => {
    expect(() => validateReadRules(["/home/dev"], ["/home/dev/.nvm"])).not.toThrow();
  });

  it("rejects a sibling that only shares a prefix", () => {
    expect(() => validateReadRules(["/home/dev"], ["/home/dev2/tools"])).toThrowError(/isn't inside/);
  });
});

describe("isInsidePath", () => {
  it("is strict and component-wise", () => {
    expect(isInsidePath("/a/b", "/a")).toBe(true);
    expect(isInsidePath("/a", "/a")).toBe(false);
    expect(isInsidePath("/ab", "/a")).toBe(false);
    expect(isInsidePath("/a/..b", "/a")).toBe(true);
  });
});
