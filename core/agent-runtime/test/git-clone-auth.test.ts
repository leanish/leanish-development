// Copied from leanish/leanish-development core/runtime/test/unit/git-clone-auth.test.ts at c6282df; see PROVENANCE.md.
// Local changes: `gitCloneAuth` tests replace the `resolveGitCloneAuth` ones; imports this package's modules from `../src/` instead of `../../src/`;
// `gitCallAuth` tests, one of them with the real git, replace the header's.
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { CREDENTIAL_FD, gitCallAuth, gitCloneAuth } from "../src/working-copy/git-clone-auth.ts";

const TOKEN = "ghp_test_token_123";
const hasGit = spawnSync("git", ["--version"]).status === 0;

describe("gitCloneAuth", () => {
  it("is github.com unless the config names another host", () => {
    expect(gitCloneAuth(TOKEN)).toEqual({ host: "github.com", token: TOKEN });
    expect(gitCloneAuth(TOKEN, "ghe.example.com")).toEqual({ host: "ghe.example.com", token: TOKEN });
  });

  it("refuses an empty token or host", () => {
    expect(() => gitCloneAuth("")).toThrow("token can't be empty");
    expect(() => gitCloneAuth(TOKEN, "")).toThrow("host can't be empty");
  });
});

describe("gitCallAuth", () => {
  const auth = { host: "github.com", token: TOKEN } as const;
  const url = "https://github.com/leanish/foo.git";

  /** What git gets for `host` when it asks its credential helpers, with the pipe where the workspace puts it. */
  function askGit(host: string): { readonly status: number | null; readonly stdout: string } {
    const { args, credential } = gitCallAuth(auth, url)!;
    const { status, stdout } = spawnSync("/bin/sh", ["-c", `printf '%s' "$CREDENTIAL" | { exec ${CREDENTIAL_FD}<&0; printf 'protocol=https\\nhost=${host}\\n\\n' | git "$@" credential fill; }`, "sh", ...args], {
      encoding: "utf8",
      env: { PATH: process.env["PATH"], CREDENTIAL: credential, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    });
    return { status, stdout };
  }

  it("keeps the token out of the arguments", () => {
    const { args, credential } = gitCallAuth(auth, url)!;
    expect(credential).toBe(`username=x-access-token\npassword=${TOKEN}\n`);
    expect(args.join(" ")).not.toContain(TOKEN);
    expect(args.join(" ")).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
  });

  it.skipIf(!hasGit)("makes git read the token from the pipe, for its host only", () => {
    expect(askGit("github.com")).toMatchObject({ status: 0, stdout: expect.stringContaining(`username=x-access-token\npassword=${TOKEN}\n`) });
    const other = askGit("gitlab.com");
    expect(other.status).not.toBe(0);
    expect(other.stdout).not.toContain(TOKEN);
  });

  it.each([
    ["another host", "https://gitlab.com/leanish/foo.git"],
    ["a non-https (ssh) url", "git@github.com:leanish/foo.git"],
    ["plain http", "http://github.com/leanish/foo.git"],
    ["a malformed url", "not a url"],
  ])("does nothing for %s", (_, other) => {
    expect(gitCallAuth(auth, other)).toBeUndefined();
  });

  it("does nothing without a token", () => {
    expect(gitCallAuth(undefined, url)).toBeUndefined();
  });
});
