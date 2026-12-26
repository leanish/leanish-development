// Copied from leanish/leanish-development core/runtime/test/unit/git-clone-auth.test.ts at c6282df; see PROVENANCE.md.
// Local changes: `gitCloneAuth` tests replace the `resolveGitCloneAuth` ones; imports this package's modules from `../src/` instead of `../../src/`;
// `gitCallAuth` tests, some with the real git, replace the `cloneAuthArgs` ones.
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

  /** What git gets for `host` when it asks its credential helpers, with the pipe where the workspace puts it; `before` is git's earlier configuration. */
  function askGit(host: string, before: ReadonlyArray<string> = [], git = "git", path = process.env["PATH"]): { readonly status: number | null; readonly stdout: string } {
    const { args, credential } = gitCallAuth(auth, url)!;
    const { status, stdout } = spawnSync("/bin/sh", ["-c", `printf '%s' "$CREDENTIAL" | { exec ${CREDENTIAL_FD}<&0; printf 'protocol=https\\nhost=${host}\\n\\n' | "$@" credential fill; }`, "sh", git, ...before, ...args], {
      encoding: "utf8",
      env: { PATH: path, CREDENTIAL: credential, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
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

  it.skipIf(!hasGit)("replaces the helpers git had for its host, and keeps the other hosts'", () => {
    const before = ["-c", "credential.helper=!printf 'username=someone\\npassword=theirs\\n'; :"];
    expect(askGit("github.com", before).stdout).toContain(`password=${TOKEN}\n`);
    expect(askGit("gitlab.com", before)).toMatchObject({ status: 0, stdout: expect.stringContaining("username=someone\npassword=theirs\n") });
  });

  it.skipIf(!hasGit)("needs no program from PATH", () => {
    const git = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    expect(askGit("github.com", [], git, "/nonexistent").stdout).toContain(`password=${TOKEN}\n`);
  });

  it.each(["\n", "\r", "\0"])("refuses a token with %j, without quoting it", (character) => {
    const call = () => gitCallAuth({ host: "github.com", token: `first${character}second` }, url);
    expect(call).toThrow("can't contain line breaks or null characters");
    expect(call).not.toThrow(/first|second/);
  });

  it.each(["someone:secret", "someone:", ":secret"])("refuses a URL that has a password of its own (%s), without quoting it", (account) => {
    const call = () => gitCallAuth(auth, `https://${account}@github.com/leanish/foo.git`);
    expect(call).toThrow("a URL with its own password can't be used with the token for github.com");
    expect(call).not.toThrow("secret");
  });

  it.skipIf(!hasGit)("takes a URL that has only a user", () => {
    expect(gitCallAuth(auth, "https://someone@github.com/leanish/foo.git")).toEqual(gitCallAuth(auth, url));
    expect(askGit("github.com\\nusername=someone").stdout).toContain(`password=${TOKEN}\n`);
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
