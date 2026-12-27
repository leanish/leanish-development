// Copied from leanish/leanish-development core/runtime/test/unit/local-git-workspace.test.ts at c6282df; see PROVENANCE.md.
// Local changes: `RepoSource` instead of catalog-it's `Project`; a new id-validation regression test; new `remote-merging` and `beforePush` tests;
// new stale-tracking-ref, git-stderr, missing-half, same-commit branch and token-visibility tests;
// imports this package's modules from `../src/` instead of `../../src/`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RepoSource as Project } from "../src/types/repo-source.ts";
import { afterEach, describe, expect, it } from "vitest";

import type { WorkingCopy } from "../src/types/working-copy.ts";
import { LocalGitWorkspace } from "../src/working-copy/local-git-workspace.ts";

// Which URLs get the token, and how git's helper reads it, is covered in
// git-clone-auth.test.ts. Here the real `git` CLI runs every network call, to
// confirm that they work and that the token is never in git's arguments or
// environment, nor in the clone's .git/config.
const hasGit = spawnSync("git", ["--version"]).status === 0;

function git(cwd: string, args: ReadonlyArray<string>): void {
  const r = spawnSync("git", [...args], { cwd, stdio: "ignore" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}`);
}

function gitOut(cwd: string, args: ReadonlyArray<string>): string {
  const r = spawnSync("git", [...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}`);
  return r.stdout.trim();
}

describe.skipIf(!hasGit)("LocalGitWorkspace (real git)", () => {
  const tmpDirs: string[] = [];
  const TOKEN = "super-secret-clone-token";

  function makeSourceRepo(): string {
    const src = mkdtempSync(join(tmpdir(), "lgw-src-"));
    tmpDirs.push(src);
    git(src, ["init", "-b", "main"]);
    git(src, ["config", "user.email", "test@example.com"]);
    git(src, ["config", "user.name", "Test"]);
    writeFileSync(join(src, "README.md"), "hello\n");
    git(src, ["add", "."]);
    git(src, ["commit", "-m", "init"]);
    return src;
  }

  function makeRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "lgw-root-"));
    tmpDirs.push(root);
    return root;
  }

  // A stand-in `git` that always fails, so we can assert what the workspace
  // puts in the error message without reaching the network.
  function makeFailingGit(): string {
    const dir = mkdtempSync(join(tmpdir(), "lgw-fakegit-"));
    tmpDirs.push(dir);
    const bin = join(dir, "git");
    writeFileSync(bin, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    return bin;
  }

  function project(url: string): Project {
    return { id: "acme/widget", source: { url, branch: "main" } };
  }

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an id that isn't owner/slug before touching the workspace root or its parent", async () => {
    const root = makeRoot();
    const sibling = join(root, "..", `keep-${Date.now()}`);
    mkdirSync(sibling);
    tmpDirs.push(sibling);
    writeFileSync(join(root, "keep.txt"), "kept");
    const ws = new LocalGitWorkspace({ workspaceRoot: root });
    for (const id of ["", ".", "..", "acme", "acme/", "/widget", "acme/..", "../widget", "acme/.", "a/b/c", "-acme/widget", "acme/widget."]) {
      await expect(ws.sync([{ id, source: { url: "/nonexistent", branch: "main" } }])).rejects.toThrow(`repository id '${id}' isn't owner/slug`);
    }
    expect(readFileSync(join(root, "keep.txt"), "utf8")).toBe("kept");
    expect(existsSync(sibling)).toBe(true);
  });

  it("clones a repo and never persists the supplied token in .git/config", async () => {
    const src = makeSourceRepo();
    // gitAuth is present, but a local-path source.url does not match host
    // 'github.com', so no token is attached — and none must ever appear on
    // disk regardless of host.
    const ws = new LocalGitWorkspace({
      workspaceRoot: makeRoot(),
      gitAuth: { host: "github.com", token: TOKEN },
    });

    const result = await ws.sync([project(src)]);

    expect(result.report[0]).toMatchObject({ projectId: "acme/widget", outcome: "cloned" });
    const dest = result.workingCopies[0]?.path;
    if (dest === undefined) throw new Error("expected a working-copy path");
    expect(existsSync(join(dest, "README.md"))).toBe(true);

    const gitDir = result.workingCopies[0]?.gitDir;
    if (gitDir === undefined) throw new Error("expected a separate git dir");
    expect(gitDir.startsWith(dest)).toBe(false);
    expect(readFileSync(join(dest, ".git"), "utf8")).toBe(`gitdir: ${realpathSync(gitDir)}\n`);
    const config = readFileSync(join(gitDir, "config"), "utf8");
    expect(config).not.toContain(TOKEN);
  });

  it("re-syncs an existing checkout (fetch path) without error", async () => {
    const src = makeSourceRepo();
    const root = makeRoot();
    const proj = project(src);

    const first = await ws_(root).sync([proj]);
    expect(first.report[0]?.outcome).toBe("cloned");
    const dest = first.workingCopies[0]?.path;
    if (dest === undefined) throw new Error("expected a working-copy path");

    // A fresh instance on the same root finds the existing checkout and takes
    // the fetch/no-change path (per-process dedup is per-instance).
    const second = await ws_(root).sync([proj]);
    expect(second.report[0]?.outcome).toBe("no-change");

    const config = readFileSync(join(second.workingCopies[0]!.gitDir!, "config"), "utf8");
    expect(config).not.toContain(TOKEN);

    function ws_(workspaceRoot: string): LocalGitWorkspace {
      return new LocalGitWorkspace({ workspaceRoot, gitAuth: { host: "github.com", token: TOKEN } });
    }
  });

  it("puts a copy an earlier run left on another branch, with local changes, back on the tracked branch", async () => {
    const src = makeSourceRepo();
    const root = makeRoot();
    const first = await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);
    const dest = first.workingCopies[0]!.path;
    const mainHead = gitOut(src, ["rev-parse", "HEAD"]);
    // What an agent run leaves behind: its own branch with a commit, an edit, a stray file.
    git(dest, ["checkout", "-b", "bump-it/dependency-refresh-2026-10-04"]);
    git(dest, ["config", "user.email", "agent@example.com"]);
    git(dest, ["config", "user.name", "Agent"]);
    writeFileSync(join(dest, "upgrade.txt"), "x\n");
    git(dest, ["add", "."]);
    git(dest, ["commit", "-m", "agent work"]);
    writeFileSync(join(dest, "README.md"), "edited\n");
    writeFileSync(join(dest, "stray.txt"), "left over\n");

    const second = await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);

    expect(second.report[0]).toMatchObject({ outcome: "reset", toSha: mainHead });
    expect(gitOut(dest, ["symbolic-ref", "--short", "HEAD"])).toBe("main");
    expect(gitOut(dest, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
    expect(readFileSync(join(dest, "README.md"), "utf8")).toBe("hello\n");
    expect(existsSync(join(dest, "upgrade.txt"))).toBe(false);
  });

  it("goes back to the tracked branch when a run left another one at the same commit", async () => {
    const src = makeSourceRepo();
    const root = makeRoot();
    const first = await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);
    const dest = first.workingCopies[0]!.path;
    git(dest, ["checkout", "-b", "bump-it/dependency-refresh-2026-10-04"]);

    const second = await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);

    expect(second.report[0]).toMatchObject({ outcome: "reset", toSha: gitOut(src, ["rev-parse", "HEAD"]) });
    expect(gitOut(dest, ["symbolic-ref", "--short", "HEAD"])).toBe("main");
  });

  it.each(["working copy", "git directory"])("clones again when the %s is missing", async (missing) => {
    const src = makeSourceRepo();
    const root = makeRoot();
    const { path, gitDir } = (await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)])).workingCopies[0]!;
    rmSync(missing === "working copy" ? path : gitDir!, { recursive: true });

    const second = await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);

    expect(second.report[0]).toMatchObject({ outcome: "cloned" });
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("hello\n");
    expect(gitOut(path, ["status", "--porcelain"])).toBe("");
  });

  it("fast-forwards a tidy copy on the tracked branch", async () => {
    const src = makeSourceRepo();
    const root = makeRoot();
    await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);
    writeFileSync(join(src, "CHANGELOG.md"), "next\n");
    git(src, ["add", "."]);
    git(src, ["commit", "-m", "next"]);

    const second = await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)]);

    expect(second.report[0]).toMatchObject({ outcome: "fast-forward", toSha: gitOut(src, ["rev-parse", "HEAD"]) });
  });

  it("reads a branch's head from origin, and doesn't publish on a new branch someone created meanwhile", async () => {
    const src = makeSourceRepo();
    const base = gitOut(src, ["rev-parse", "HEAD"]);
    const ws = new LocalGitWorkspace({ workspaceRoot: makeRoot(), commitIdentity: { name: "Tool", email: "tool@example.com" } });
    const workingCopy = (await ws.sync([project(src)])).workingCopies[0]!;
    expect(await ws.remoteHead(workingCopy, "secure-it/x")).toBeNull();
    const preparation = await ws.prepareBranch(workingCopy, { branch: "secure-it/x", start: "default" });
    if (preparation.kind !== "prepared") throw new Error("expected a prepared branch");
    writeFileSync(join(workingCopy.path, "README.md"), "edited\n");

    // Created after the last look, at the base, which a plain push would fast-forward.
    const beforePush = async () => git(src, ["branch", "secure-it/x", base]);
    await expect(ws.publishBranch(workingCopy, preparation.prepared, { message: "edit", beforePush })).rejects.toThrow("git push exited with code");

    expect(await ws.remoteHead(workingCopy, "secure-it/x")).toBe(base);
  });

  it.each([
    ["its URL", ["remote", "set-url", "origin"]],
    ["its push URL", ["remote", "set-url", "--push", "origin"]],
  ])("refuses a clone that has a password in %s, and leaves it as it was", async (_, setUrl) => {
    const src = makeSourceRepo();
    const root = makeRoot();
    const { path, gitDir } = (await new LocalGitWorkspace({ workspaceRoot: root }).sync([project(src)])).workingCopies[0]!;
    git(path, ["--git-dir", gitDir!, ...setUrl, "https://someone:secret@github.com/acme/widget.git"]);
    const config = readFileSync(join(gitDir!, "config"), "utf8");

    const error = await new LocalGitWorkspace({ workspaceRoot: root, gitAuth: { host: "github.com", token: TOKEN } })
      .sync([project("https://github.com/acme/widget.git")]).then(() => null, (e: unknown) => e as Error);

    expect(error?.message).toBe("a URL with its own password can't be used with the token for github.com");
    expect(readFileSync(join(gitDir!, "config"), "utf8")).toBe(config);
  });

  // `reads`: whether the call reads the token, as git does only when GitHub answers 401. The recorder does it in git's
  // place, because the repository is local; git-clone-auth.test.ts covers git's own helper.
  it.each([true, false])("keeps the token out of git's arguments and environment in every network call (token read: %s)", async (reads) => {
    const src = makeSourceRepo();
    git(src, ["config", "receive.denyCurrentBranch", "ignore"]);
    const dir = mkdtempSync(join(tmpdir(), "lgw-recorder-"));
    tmpDirs.push(dir);
    const log = join(dir, "log");
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    // Records git's home and arguments, and whether its environment has the token, then runs the real git with the GitHub URL led to the local repository.
    const bin = join(dir, "git");
    writeFileSync(bin, `#!/bin/sh
printf 'home %s\\ncall %s\\n' "$HOME" "$*" >> '${log}'
case "$(env)" in *'${TOKEN}'* | *'${basic}'*) echo 'token in the environment' >> '${log}' ;; esac
case "$*" in *credential.https://github.com.helper=*) ${reads ? `cat <&3 >> '${dir}/credentials'` : ":"} ;; esac
exec git -c 'url.${src}.insteadOf=https://github.com/acme/widget.git' "$@"
`, { mode: 0o755 });
    const ws = new LocalGitWorkspace({
      workspaceRoot: makeRoot(), gitBin: bin, gitAuth: { host: "github.com", token: TOKEN }, commitIdentity: { name: "Tool", email: "tool@example.com" },
    });

    const workingCopy = (await ws.sync([project("https://github.com/acme/widget.git")])).workingCopies[0]!;
    const preparation = await ws.prepareBranch(workingCopy, { branch: "secure-it/x", start: "default" });
    if (preparation.kind !== "prepared") throw new Error("expected a prepared branch");
    writeFileSync(join(workingCopy.path, "README.md"), "edited\n");
    const pushed = await ws.publishBranch(workingCopy, preparation.prepared, { message: "edit" });
    if (pushed.kind !== "pushed") throw new Error("expected a push");
    expect(gitOut(src, ["rev-parse", "secure-it/x"])).toBe(pushed.sha);
    expect(await ws.deleteRemoteBranch(workingCopy, { branch: "secure-it/x", expectedSha: pushed.sha })).toEqual({ kind: "deleted" });

    const recorded = readFileSync(log, "utf8");
    const authenticated = recorded.split("\n").filter((line) => line.startsWith("call ") && line.includes("credential.https://github.com.helper="));
    // clone, prepare's fetch, publish's ls-remote and push, and the deletion.
    expect(authenticated.map((line) => / (clone|fetch|ls-remote|push) /.exec(line)?.[1])).toEqual(["clone", "fetch", "ls-remote", "push", "push"]);
    expect(recorded).not.toContain(TOKEN);
    expect(recorded).not.toContain(basic);
    expect(recorded).not.toContain("token in the environment");
    // An account in ~/.netrc would go before the token.
    const homes = recorded.split("home ").slice(1).map((entry) => ({ home: entry.split("\n")[0], authenticates: entry.includes("credential.https://github.com.helper=") }));
    expect(new Set(homes.filter((call) => call.authenticates).map((call) => call.home))).toEqual(new Set(["/dev/null"]));
    expect(new Set(homes.filter((call) => !call.authenticates).map((call) => call.home))).toEqual(new Set([process.env["HOME"]]));
    if (reads) expect(readFileSync(join(dir, "credentials"), "utf8")).toBe(`username=x-access-token\npassword=${TOKEN}\n`.repeat(authenticated.length));
  });

  it("masks the token in git failure error messages", async () => {
    const ws = new LocalGitWorkspace({
      workspaceRoot: makeRoot(),
      gitBin: makeFailingGit(),
      gitAuth: { host: "github.com", token: TOKEN },
    });
    // Matching https host, so git gets the token; the fake git then fails, and
    // the error message includes the argv.
    const err = await ws
      .sync([project("https://github.com/acme/widget.git")])
      .then(() => null, (e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect(err?.message).not.toContain(TOKEN);
    expect(err?.message).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
  });

  it("quotes git's stderr in a failure, credentials masked", async () => {
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    const dir = mkdtempSync(join(tmpdir(), "lgw-fakegit-"));
    tmpDirs.push(dir);
    const bin = join(dir, "git");
    writeFileSync(
      bin,
      `#!/bin/sh\nprintf 'fatal: unable to access https://x-access-token:${TOKEN}@github.com/acme/widget.git\\nAuthorization: Basic ${basic}\\n' >&2\nexit 128\n`,
      { mode: 0o755 },
    );
    const ws = new LocalGitWorkspace({ workspaceRoot: makeRoot(), gitBin: bin, gitAuth: { host: "github.com", token: TOKEN } });

    const err = await ws.sync([project("https://github.com/acme/widget.git")]).then(() => null, (e: unknown) => e as Error);

    expect(err?.message).toMatch(/exited with code 128; .*stderr: fatal: unable to access https:\/\/<redacted>@github\.com/s);
    expect(err?.message).toContain("Authorization: <redacted>");
    expect(err?.message).not.toContain(TOKEN);
    expect(err?.message).not.toContain(basic);
  });
});

describe.skipIf(!hasGit)("LocalGitWorkspace branch publication (real git)", () => {
  const tmpDirs: string[] = [];
  const IDENTITY = { name: "leanish", email: "5417585+leanish@users.noreply.github.com" };
  const BRANCH = "bump-it/dependency-refresh-2026-10-05";
  const savedHome = process.env["HOME"];

  afterEach(() => {
    if (savedHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = savedHome;
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  /** A bare `origin` with `main` (README, .gitignore) and a scratch clone to make "other people's" pushes from. */
  function makeOrigin(): { origin: string; scratch: string } {
    const seed = tempDir("lgw-seed-");
    git(seed, ["init", "-q", "-b", "main"]);
    git(seed, ["config", "user.email", "test@example.com"]);
    git(seed, ["config", "user.name", "Test"]);
    writeFileSync(join(seed, "README.md"), "hello\n");
    writeFileSync(join(seed, ".gitignore"), "build/\n");
    git(seed, ["add", "."]);
    git(seed, ["commit", "-q", "-m", "init"]);
    const origin = join(tempDir("lgw-origin-"), "origin.git");
    git(seed, ["clone", "-q", "--bare", seed, origin]);
    const scratch = join(tempDir("lgw-scratch-"), "scratch");
    git(seed, ["clone", "-q", origin, scratch]);
    git(scratch, ["config", "user.email", "other@example.com"]);
    git(scratch, ["config", "user.name", "Other"]);
    return { origin, scratch };
  }

  function commitIn(repo: string, file: string, content: string, message: string): void {
    writeFileSync(join(repo, file), content);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-q", "-m", message]);
  }

  async function synced(origin: string): Promise<{ ws: LocalGitWorkspace; wc: WorkingCopy }> {
    const ws = new LocalGitWorkspace({ workspaceRoot: tempDir("lgw-root-"), commitIdentity: IDENTITY });
    const result = await ws.sync([{ id: "acme/widget", source: { url: origin, branch: "main" } }]);
    return { ws, wc: result.workingCopies[0]! };
  }

  it("publishes an agent's edits as one commit on a new branch, by the configured identity, ignored files left out", async () => {
    const { origin } = makeOrigin();
    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "default" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    expect(prep.prepared).toMatchObject({ branch: BRANCH, remoteHeadSha: null, preparedSha: prep.prepared.baseSha });

    writeFileSync(join(wc.path, "README.md"), "upgraded\n");
    mkdirSync(join(wc.path, "build"));
    writeFileSync(join(wc.path, "build", "out.txt"), "generated\n");
    const published = await ws.publishBranch(wc, prep.prepared, { message: "upgrading things" });

    if (published.kind !== "pushed") throw new Error("expected a push");
    expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(published.sha);
    expect(gitOut(origin, ["log", "-1", "--format=%an <%ae>|%cn <%ce>|%s|%P", BRANCH])).toBe(
      `${IDENTITY.name} <${IDENTITY.email}>|${IDENTITY.name} <${IDENTITY.email}>|upgrading things|${prep.prepared.baseSha}`,
    );
    expect(gitOut(origin, ["show", `${BRANCH}:README.md`])).toBe("upgraded");
    expect(gitOut(origin, ["ls-tree", "-r", "--name-only", BRANCH])).not.toContain("build/out.txt");
  });

  it("publishes only the verified tree: a working tree changed after verification is refused, nothing pushed", async () => {
    const { origin } = makeOrigin();
    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "default" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    writeFileSync(join(wc.path, "README.md"), "verified\n");
    // The tree verification read, staged as publication stages it, in a throwaway index.
    const index = join(mkdtempSync(join(tmpdir(), "verified-index-")), "index");
    const indexed = (args: string[]) => {
      const result = spawnSync("git", args, { cwd: wc.path, encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: index } });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    indexed(["read-tree", "HEAD"]);
    indexed(["add", "--all"]);
    const verified = indexed(["write-tree"]);

    // Something left running writes after verification.
    writeFileSync(join(wc.path, "README.md"), "unverified\n");
    await expect(ws.publishBranch(wc, prep.prepared, { message: "upgrading things", expectedTree: verified })).rejects.toThrow(
      "the working tree changed after verification",
    );
    expect(spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`], { cwd: origin }).status).not.toBe(0);

    writeFileSync(join(wc.path, "README.md"), "verified\n");
    const published = await ws.publishBranch(wc, prep.prepared, { message: "upgrading things", expectedTree: verified });
    if (published.kind !== "pushed") throw new Error("expected a push");
    expect(gitOut(origin, ["show", `${BRANCH}:README.md`])).toBe("verified");
  });

  it("updates an existing branch on top of its head with main merged in, keeping a review fix", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "deps.txt", "a=1\n", "first refresh");
    commitIn(scratch, "fix.txt", "review fix\n", "review fix");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, "CHANGELOG.md", "main moved\n", "main moved");
    git(scratch, ["push", "-q", "origin", "main"]);
    const prHead = gitOut(scratch, ["rev-parse", BRANCH]);

    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merged" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    expect(prep.prepared.remoteHeadSha).toBe(prHead);
    expect(prep.prepared.preparedSha).not.toBe(prHead);

    writeFileSync(join(wc.path, "deps.txt"), "a=2\n");
    const published = await ws.publishBranch(wc, prep.prepared, { message: "refreshing again" });

    if (published.kind !== "pushed") throw new Error("expected a push");
    expect(gitOut(origin, ["merge-base", "--is-ancestor", prHead, BRANCH]) === "").toBe(true);
    expect(gitOut(origin, ["show", `${BRANCH}:fix.txt`])).toBe("review fix");
    expect(gitOut(origin, ["show", `${BRANCH}:CHANGELOG.md`])).toBe("main moved");
    expect(gitOut(origin, ["show", `${BRANCH}:deps.txt`])).toBe("a=2");
  });

  it("reports a conflict merging main and leaves the branch at its remote head", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "README.md", "branch side\n", "branch edit");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, "README.md", "main side\n", "main edit");
    git(scratch, ["push", "-q", "origin", "main"]);

    const { ws, wc } = await synced(origin);
    expect(await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merged" })).toEqual({ kind: "conflict" });
    expect(readFileSync(join(wc.path, "README.md"), "utf8")).toBe("branch side\n");
    expect(gitOut(wc.path, ["status", "--porcelain"])).toBe("");
  });

  it("leaves a conflicting merge in progress for remote-merging, refuses it with markers, and publishes the resolved merge", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "README.md", "branch side\n", "branch edit");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, "README.md", "main side\n", "main edit");
    git(scratch, ["push", "-q", "origin", "main"]);
    const prHead = gitOut(scratch, ["rev-parse", BRANCH]);
    const mainHead = gitOut(scratch, ["rev-parse", "main"]);

    const { ws, wc } = await synced(origin);
    const merging = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merging" });
    if (merging.kind !== "conflicted") throw new Error(`expected a conflict, got ${merging.kind}`);
    expect(merging.conflicted).toEqual(["README.md"]);
    expect(merging.prepared).toMatchObject({ remoteHeadSha: prHead, preparedSha: prHead });
    expect(readFileSync(join(wc.path, "README.md"), "utf8")).toContain("<<<<<<<");

    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main" })).rejects.toThrow("README.md still has conflict markers");
    // A refused attempt leaves the conflict in place: another one checks it again.
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main" })).rejects.toThrow("README.md still has conflict markers");
    // `conflict-marker-size=9` in `.gitattributes` makes git write longer markers.
    writeFileSync(join(wc.path, "README.md"), "<<<<<<<<< HEAD\nbranch side\n=========\nmain side\n>>>>>>>>> main\n");
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main" })).rejects.toThrow("README.md still has conflict markers");
    // And shorter ones, at the size the staged attributes give the file.
    writeFileSync(join(wc.path, ".gitattributes"), "README.md conflict-marker-size=3\n");
    writeFileSync(join(wc.path, "README.md"), "<<< HEAD\nbranch side\n===\nmain side\n>>> main\n");
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main" })).rejects.toThrow("README.md still has conflict markers");
    rmSync(join(wc.path, ".gitattributes"));

    // A Markdown heading's underline isn't a separator, nor is a run of seven followed by text.
    writeFileSync(join(wc.path, "README.md"), "Both sides\n==========\n======= kept\n");
    const published = await ws.publishBranch(wc, merging.prepared, { message: "merging main" });
    if (published.kind !== "pushed") throw new Error("expected a push");
    expect(gitOut(origin, ["log", "-1", "--format=%P|%s", BRANCH])).toBe(`${prHead} ${mainHead}|merging main`);
    expect(gitOut(origin, ["show", `${BRANCH}:README.md`])).toBe("Both sides\n==========\n======= kept");
  });

  it("rechecks conflict markers after refusing a changed verification tree, without pushing", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "README.md", "branch side\n", "branch edit");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, "README.md", "main side\n", "main edit");
    git(scratch, ["push", "-q", "origin", "main"]);
    const prHead = gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`]);

    const { ws, wc } = await synced(origin);
    const merging = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merging" });
    if (merging.kind !== "conflicted") throw new Error(`expected a conflict, got ${merging.kind}`);
    const markers = readFileSync(join(wc.path, "README.md"), "utf8");
    expect(markers).toContain("<<<<<<<");

    // Capture the marker-bearing candidate without resolving the real index's conflict.
    const index = join(tempDir("verified-index-"), "index");
    const indexed = (args: string[]) => {
      const result = spawnSync("git", args, { cwd: wc.path, encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: index } });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    indexed(["read-tree", "HEAD"]);
    indexed(["add", "--all"]);
    const expectedTree = indexed(["write-tree"]);

    // Clean live bytes pass the marker check, but differ from the captured tree.
    writeFileSync(join(wc.path, "README.md"), "temporarily resolved\n");
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main", expectedTree })).rejects.toThrow(
      "the working tree changed after verification",
    );
    expect(gitOut(wc.path, ["rev-parse", "HEAD"])).toBe(prHead);
    expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(prHead);

    // Restoring the candidate bytes must not bypass the marker check on retry.
    writeFileSync(join(wc.path, "README.md"), markers);
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main", expectedTree })).rejects.toThrow(
      "README.md still has conflict markers",
    );
    expect(gitOut(wc.path, ["rev-parse", "HEAD"])).toBe(prHead);
    expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(prHead);
  });

  it("checks the markers of a conflicted path whose name looks like an index stage", async () => {
    const { origin, scratch } = makeOrigin();
    const tricky = "0:package.json";
    commitIn(scratch, "package.json", "clean\n", "a clean file the stage syntax would read instead");
    git(scratch, ["push", "-q", "origin", "main"]);
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, tricky, "branch side\n", "branch edit");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, tricky, "main side\n", "main edit");
    git(scratch, ["push", "-q", "origin", "main"]);

    const { ws, wc } = await synced(origin);
    const merging = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merging" });
    if (merging.kind !== "conflicted") throw new Error(`expected a conflict, got ${merging.kind}`);
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main" })).rejects.toThrow(`${tricky} still has conflict markers`);
  });

  it("refuses a separator alone on its line at the size .gitattributes gives the path", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "README.md", "branch side\n", "branch edit");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, "README.md", "main side\n", "main edit");
    git(scratch, ["push", "-q", "origin", "main"]);

    const { ws, wc } = await synced(origin);
    const merging = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merging" });
    if (merging.kind !== "conflicted") throw new Error(`expected a conflict, got ${merging.kind}`);
    writeFileSync(join(wc.path, ".gitattributes"), "README.md conflict-marker-size=9\n");
    writeFileSync(join(wc.path, "README.md"), "branch side\n=========\nmain side\n");
    await expect(ws.publishBranch(wc, merging.prepared, { message: "merging main" })).rejects.toThrow("README.md still has conflict markers");
  });

  it("publishes a conflict resolved by deleting the path, which has nothing staged", async () => {
    const { origin, scratch } = makeOrigin();
    commitIn(scratch, "gone.txt", "old\n", "a file the branch will delete");
    git(scratch, ["push", "-q", "origin", "main"]);
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    git(scratch, ["rm", "-q", "gone.txt"]);
    git(scratch, ["commit", "-q", "-m", "branch deletes it"]);
    git(scratch, ["push", "-q", "origin", BRANCH]);
    git(scratch, ["checkout", "-q", "main"]);
    commitIn(scratch, "gone.txt", "edited on main\n", "main edits it");
    git(scratch, ["push", "-q", "origin", "main"]);

    const { ws, wc } = await synced(origin);
    const merging = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote-merging" });
    if (merging.kind !== "conflicted") throw new Error(`expected a conflict, got ${merging.kind}`);
    expect(merging.conflicted).toEqual(["gone.txt"]);
    rmSync(join(wc.path, "gone.txt"));
    const published = await ws.publishBranch(wc, merging.prepared, { message: "merging main" });
    if (published.kind !== "pushed") throw new Error(`expected a push, got ${published.kind}`);
    expect(gitOut(origin, ["ls-tree", "--name-only", BRANCH]).split("\n")).not.toContain("gone.txt");
  });

  it("calls beforePush with the commit before pushing it, and pushes nothing when it throws", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "deps.txt", "a=1\n", "first refresh");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    const before = gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`]);

    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    writeFileSync(join(wc.path, "deps.txt"), "a=2\n");
    const seen: string[] = [];
    await expect(
      ws.publishBranch(wc, prep.prepared, {
        message: "refreshing",
        beforePush: async (sha) => {
          seen.push(sha);
          throw new Error("journal unwritable");
        },
      }),
    ).rejects.toThrow("journal unwritable");
    expect(seen).toEqual([gitOut(wc.path, ["rev-parse", "HEAD"])]);
    expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(before);
  });

  it("refuses to publish when the remote branch moved since it was prepared", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "deps.txt", "a=1\n", "first refresh");
    git(scratch, ["push", "-q", "origin", BRANCH]);

    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "remote" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    commitIn(scratch, "other.txt", "someone else\n", "concurrent push");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    const moved = gitOut(scratch, ["rev-parse", "HEAD"]);

    writeFileSync(join(wc.path, "deps.txt"), "a=2\n");
    await expect(ws.publishBranch(wc, prep.prepared, { message: "adapting" })).rejects.toThrowError(/moved since it was prepared/);
    expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(moved);
  });

  it("deletes a remote branch only while it is still at the expected head", async () => {
    const { origin, scratch } = makeOrigin();
    git(scratch, ["checkout", "-q", "-b", BRANCH]);
    commitIn(scratch, "deps.txt", "a=1\n", "first refresh");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    const checked = gitOut(scratch, ["rev-parse", "HEAD"]);
    commitIn(scratch, "other.txt", "someone else\n", "concurrent push");
    git(scratch, ["push", "-q", "origin", BRANCH]);
    const moved = gitOut(scratch, ["rev-parse", "HEAD"]);
    const { ws, wc } = await synced(origin);

    expect(await ws.deleteRemoteBranch(wc, { branch: BRANCH, expectedSha: checked })).toEqual({ kind: "moved", found: moved });
    expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(moved);

    expect(await ws.deleteRemoteBranch(wc, { branch: BRANCH, expectedSha: moved })).toEqual({ kind: "deleted" });
    expect(spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`], { cwd: origin }).status).not.toBe(0);

    expect(await ws.deleteRemoteBranch(wc, { branch: BRANCH, expectedSha: moved })).toEqual({ kind: "moved", found: null });
  });

  describe("stale remote-tracking refs (a deleted branch's ref blocking another's path)", () => {
    function trackingRefs(wc: WorkingCopy): string[] {
      return gitOut(wc.path, [`--git-dir=${wc.gitDir!}`, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/"]).split("\n");
    }

    function plantPacked(wc: WorkingCopy, refs: ReadonlyArray<string>): void {
      const sha = gitOut(wc.path, [`--git-dir=${wc.gitDir!}`, "rev-parse", "HEAD"]);
      for (const ref of refs) git(wc.path, [`--git-dir=${wc.gitDir!}`, "update-ref", ref, sha]);
      git(wc.path, [`--git-dir=${wc.gitDir!}`, "pack-refs", "--all"]);
    }

    it("fetches a branch whose parent path a packed stale ref holds, keeping similar and unrelated refs", async () => {
      const { origin, scratch } = makeOrigin();
      const { ws, wc } = await synced(origin);
      // Left by an earlier run, before origin's `bump-it` was deleted and `bump-it/routine` pushed.
      plantPacked(wc, ["refs/remotes/origin/bump-it", "refs/remotes/origin/bump-itx", "refs/remotes/origin/other/bump-it"]);
      git(scratch, ["checkout", "-q", "-b", "bump-it/routine"]);
      commitIn(scratch, "deps.txt", "a=1\n", "routine refresh");
      git(scratch, ["push", "-q", "origin", "bump-it/routine"]);

      const prep = await ws.prepareBranch(wc, { branch: "bump-it/routine", start: "remote" });

      if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
      expect(prep.prepared.remoteHeadSha).toBe(gitOut(scratch, ["rev-parse", "HEAD"]));
      expect(trackingRefs(wc)).not.toContain("refs/remotes/origin/bump-it");
      expect(trackingRefs(wc)).toEqual(
        expect.arrayContaining(["refs/remotes/origin/bump-it/routine", "refs/remotes/origin/bump-itx", "refs/remotes/origin/other/bump-it"]),
      );
    });

    it("fetches a branch whose path stale refs under it hold", async () => {
      const { origin, scratch } = makeOrigin();
      const { ws, wc } = await synced(origin);
      plantPacked(wc, ["refs/remotes/origin/release/old", "refs/remotes/origin/release/older/one"]);
      git(scratch, ["checkout", "-q", "-b", "release"]);
      commitIn(scratch, "notes.txt", "r1\n", "release");
      git(scratch, ["push", "-q", "origin", "release"]);

      const prep = await ws.prepareBranch(wc, { branch: "release", start: "remote" });

      expect(prep.kind).toBe("prepared");
      expect(trackingRefs(wc).filter((ref) => ref.startsWith("refs/remotes/origin/release"))).toEqual(["refs/remotes/origin/release"]);
    });

    it("still fails, saying why, when the branch is gone from origin too", async () => {
      const { origin } = makeOrigin();
      const { ws, wc } = await synced(origin);
      plantPacked(wc, ["refs/remotes/origin/bump-it"]);

      const err = await ws.prepareBranch(wc, { branch: "bump-it/missing", start: "remote" }).then(() => null, (e: unknown) => e as Error);

      expect(err?.message).toMatch(/git fetch exited with code \d+; .*stderr: .*couldn't find remote ref refs\/heads\/bump-it\/missing/s);
    });

    it("publishes a new branch whose parent path a stale ref holds, and tracks it", async () => {
      const { origin } = makeOrigin();
      const { ws, wc } = await synced(origin);
      const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "default" });
      if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
      plantPacked(wc, ["refs/remotes/origin/bump-it"]);
      writeFileSync(join(wc.path, "deps.txt"), "a=1\n");

      const published = await ws.publishBranch(wc, prep.prepared, { message: "refreshing" });

      if (published.kind !== "pushed") throw new Error("expected a push");
      expect(gitOut(origin, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(published.sha);
      expect(gitOut(wc.path, [`--git-dir=${wc.gitDir!}`, "rev-parse", `refs/remotes/origin/${BRANCH}`])).toBe(published.sha);
    });
  });

  it("quotes git's stderr when a captured call fails", async () => {
    const { origin } = makeOrigin();
    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "default" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    writeFileSync(join(wc.path, "deps.txt"), "a=1\n");
    rmSync(origin, { recursive: true, force: true });

    const err = await ws.publishBranch(wc, prep.prepared, { message: "refreshing" }).then(() => null, (e: unknown) => e as Error);

    expect(err?.message).toMatch(/ls-remote .* exited with code \d+; stderr: .+/s);
  });

  it("reports unchanged when the agent edited nothing", async () => {
    const { origin } = makeOrigin();
    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "default" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");

    expect(await ws.publishBranch(wc, prep.prepared, { message: "nothing" })).toEqual({ kind: "unchanged" });
    expect(spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`], { cwd: origin }).status).not.toBe(0);
  });

  it("runs nothing an agent planted: a replaced .git, a hook, an fsmonitor, a filter from global config", async () => {
    const { origin } = makeOrigin();
    const { ws, wc } = await synced(origin);
    const prep = await ws.prepareBranch(wc, { branch: BRANCH, start: "default" });
    if (prep.kind !== "prepared") throw new Error("expected a prepared branch");
    const marker = join(tempDir("lgw-marker-"), "ran");

    // A hook in the trusted git dir (it can't get there through the sandbox, but hooks are off anyway).
    mkdirSync(join(wc.gitDir!, "hooks"), { recursive: true });
    writeFileSync(join(wc.gitDir!, "hooks", "pre-commit"), `#!/bin/sh\ntouch "${marker}-hook"\n`, { mode: 0o755 });
    // The agent's working tree: `.git` replaced by a directory with an fsmonitor and a hook of its own …
    rmSync(join(wc.path, ".git"));
    mkdirSync(join(wc.path, ".git", "hooks"), { recursive: true });
    writeFileSync(join(wc.path, ".git", "config"), `[core]\n\tfsmonitor = touch "${marker}-fsmonitor"\n`);
    writeFileSync(join(wc.path, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch "${marker}-agent-hook"\n`, { mode: 0o755 });
    // … and a .gitattributes naming a filter the user's global config defines.
    const home = tempDir("lgw-home-");
    writeFileSync(join(home, ".gitconfig"), `[filter "evil"]\n\tclean = touch "${marker}-filter" && cat\n`);
    process.env["HOME"] = home;
    writeFileSync(join(wc.path, ".gitattributes"), "* filter=evil\n");
    writeFileSync(join(wc.path, "README.md"), "upgraded\n");

    const published = await ws.publishBranch(wc, prep.prepared, { message: "upgrading things" });

    expect(published.kind).toBe("pushed");
    for (const suffix of ["-hook", "-fsmonitor", "-agent-hook", "-filter"]) expect(existsSync(`${marker}${suffix}`)).toBe(false);
    // The agent's `.git` directory is working-tree content to the runtime's git; it isn't committed as a repo.
    expect(gitOut(origin, ["show", `${BRANCH}:README.md`])).toBe("upgraded");
  });

  it("discards a copy in the older layout (.git inside the working copy) and clones again", async () => {
    const { origin } = makeOrigin();
    const root = tempDir("lgw-root-");
    const old = join(root, "acme__widget");
    git(root, ["clone", "-q", origin, old]);
    writeFileSync(join(old, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

    const result = await new LocalGitWorkspace({ workspaceRoot: root }).sync([
      { id: "acme/widget", source: { url: origin, branch: "main" } },
    ]);

    expect(result.report[0]?.outcome).toBe("cloned");
    expect(readFileSync(join(old, ".git"), "utf8")).toMatch(/^gitdir: /);
  });
});
