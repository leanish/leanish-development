// Copied from leanish/leanish-development core/runtime/src/working-copy/local-git-workspace.ts at c6282df; see PROVENANCE.md.
// Local changes: `RepoSource` instead of catalog-it's `Project`, its id checked before the workspace touches any directory;
// the `remote-merging` start (a conflicting merge left in progress) and publishing that merge once resolved;
// `beforePush`, called with the commit before it's pushed; stale remote-tracking refs that would block storing a
// fetched or pushed branch are dropped first; replace refs disabled; a failed call's error quotes git's stderr, credentials masked;
// the token reaches git through a pipe (git-clone-auth.ts).
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";

import { assertRepoSourceId, type RepoSource as Project } from "../types/repo-source.ts";

import type {
  DeleteRemoteBranchArgs,
  DeleteRemoteBranchResult,
  PrepareBranchArgs,
  PrepareBranchResult,
  PreparedBranch,
  PublishBranchArgs,
  PublishBranchResult,
  SyncOutcome,
  SyncReportEntry,
  SyncResult,
  WorkingCopy,
} from "../types/working-copy.ts";

import { CREDENTIAL_FD, gitCallAuth, type GitCloneAuth } from "./git-clone-auth.ts";
import { maskGitCredentials, StderrTail, stderrSuffix } from "./git-failure.ts";
import type { Workspace } from "./workspace.ts";

/** Where the clones' git metadata lives, under the workspace root and outside every working tree. */
const GIT_DIRS = ".git-dirs";
/** Where `origin`'s branches are tracked. */
const TRACKING_REFS = "refs/remotes/origin/";
/** Branch names the workspace checks out and pushes: plain refs, never an option. */
const BRANCH_PATTERN = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;

/**
 * Local-mode workspace backed by the `git` CLI. Assumes:
 *   - `git` is on PATH;
 *   - clone URLs the host can reach without extra credentials — unless
 *     `gitAuth` is supplied, in which case git can ask for its token in every
 *     network call to that host (ADR-0014);
 *   - we may force-reset when the local copy has diverged from the remote
 *     tracked branch (phase-1 default; agents that care about local edits
 *     should bring their own workspace) — and a re-sync always leaves the copy
 *     on the tracked branch at its remote head, without what an earlier run
 *     left behind (another checked-out branch, uncommitted or untracked files).
 *
 * The working tree is the coding agent's; the git metadata is the runtime's.
 * Each clone keeps its git dir under `<root>/.git-dirs/` (the working copy has
 * only a `.git` file pointing there), every git call names `--git-dir` and
 * `--work-tree` explicitly instead of discovering them from the working tree,
 * and git runs with no system or global config, hooks or fsmonitor — so
 * nothing an agent writes in the working tree (a replaced `.git`, a
 * `.gitattributes` naming a filter) makes the runtime's git run its code.
 * Copies from the older layout (git metadata inside the working copy) are
 * discarded and cloned again.
 *
 * Per-process dedup is keyed on `project.id` — a second sync within the
 * same process returns the cached working copy with `outcome: "dedup"`.
 */
export interface LocalGitWorkspaceOptions {
  readonly workspaceRoot: string;
  /** Override `git` binary path (defaults to looking it up on PATH). */
  readonly gitBin?: string;
  /**
   * GitHub credentials (ADR-0014). When set, git can read the token in each
   * network call for repos on `gitAuth.host` (`gitCallAuth`), whose URLs can't
   * have a password of their own. When absent, clones rely on the remote
   * needing none.
   */
  readonly gitAuth?: GitCloneAuth;
  /** Author and committer of what `publishBranch` and a `remote-merged` or `remote-merging` preparation commit. */
  readonly commitIdentity?: GitIdentity;
}

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

/**
 * The commit identity from `AGENT_RUNTIME_GIT_NAME` and `AGENT_RUNTIME_GIT_EMAIL`
 * (both or neither); `undefined` when neither is set. Not git's own
 * `GIT_AUTHOR_*` variables: the workspace's git runs without any `GIT_*`
 * from the environment.
 */
export function resolveGitCommitIdentity(env: Readonly<Record<string, string | undefined>>): GitIdentity | undefined {
  const name = env["AGENT_RUNTIME_GIT_NAME"] ?? "";
  const email = env["AGENT_RUNTIME_GIT_EMAIL"] ?? "";
  if (name === "" && email === "") return undefined;
  if (name === "" || email === "" || /[\n<>]/.test(name + email)) {
    throw new Error("AGENT_RUNTIME_GIT_NAME and AGENT_RUNTIME_GIT_EMAIL must both be set, on one line, without '<' or '>'");
  }
  return { name, email };
}

interface Repo {
  readonly gitDir: string;
  readonly workTree: string;
  readonly url: string;
}

export class LocalGitWorkspace implements Workspace {
  readonly #root: string;
  readonly #git: string;
  readonly #gitAuth: GitCloneAuth | undefined;
  readonly #identity: GitIdentity | undefined;
  readonly #synced = new Map<string, WorkingCopy>();
  /** Source URL per working-copy path, for the network calls of prepare/publish. */
  readonly #urls = new Map<string, string>();

  constructor(options: LocalGitWorkspaceOptions) {
    this.#root = options.workspaceRoot;
    this.#git = options.gitBin ?? "git";
    this.#gitAuth = options.gitAuth;
    this.#identity = options.commitIdentity;
  }

  async sync(projects: ReadonlyArray<Project>): Promise<SyncResult> {
    await mkdir(join(this.#root, GIT_DIRS), { recursive: true });
    const workingCopies: WorkingCopy[] = [];
    const report: SyncReportEntry[] = [];
    for (const project of projects) {
      const cached = this.#synced.get(project.id);
      if (cached !== undefined) {
        workingCopies.push(cached);
        report.push({
          projectId: project.id,
          outcome: "dedup",
          toSha: cached.headSha,
        });
        continue;
      }
      const result = await this.#syncOne(project);
      this.#synced.set(project.id, result.workingCopy);
      this.#urls.set(result.workingCopy.path, project.source.url);
      workingCopies.push(result.workingCopy);
      report.push(result.report);
    }
    return { workingCopies, report };
  }

  async prepareBranch(workingCopy: WorkingCopy, args: PrepareBranchArgs): Promise<PrepareBranchResult> {
    const repo = this.#repoOf(workingCopy);
    assertBranch(args.branch);
    const base = workingCopy.branch;
    await this.#fetch(repo, base);
    const baseSha = await this.#rev(repo, `refs/remotes/origin/${base}`);
    if (args.start === "default") {
      await this.#checkout(repo, args.branch, baseSha);
      return prepared({ branch: args.branch, baseSha, remoteHeadSha: null, preparedSha: baseSha });
    }

    await this.#fetch(repo, args.branch);
    const remoteHeadSha = await this.#rev(repo, `refs/remotes/origin/${args.branch}`);
    await this.#checkout(repo, args.branch, remoteHeadSha);
    if ((args.start === "remote-merged" || args.start === "remote-merging") && !(await this.#isAncestor(repo, baseSha, remoteHeadSha))) {
      const merged = await this.#runStatus(repo, [
        ...this.#identityArgs("merge"),
        "merge",
        "--no-edit",
        "--no-verify",
        `refs/remotes/origin/${base}`,
      ]);
      if (merged !== 0) {
        const conflicted = args.start === "remote-merging" ? await this.#conflictedPaths(repo) : [];
        if (conflicted.length > 0) {
          // Left in progress: the conflicts are resolved in the working tree, and publishBranch commits the merge.
          return { kind: "conflicted", prepared: { branch: args.branch, baseSha, remoteHeadSha, preparedSha: remoteHeadSha }, conflicted };
        }
        await this.#runStatus(repo, ["merge", "--abort"]);
        await this.#checkout(repo, args.branch, remoteHeadSha);
        if (args.start === "remote-merging") throw new Error(`prepareBranch: merging origin/${base} into ${args.branch} failed without conflicts`);
        return { kind: "conflict" };
      }
    }
    const preparedSha = await this.#rev(repo, "HEAD");
    return prepared({ branch: args.branch, baseSha, remoteHeadSha, preparedSha });
  }

  async publishBranch(
    workingCopy: WorkingCopy,
    preparation: PreparedBranch,
    args: PublishBranchArgs,
  ): Promise<PublishBranchResult> {
    const repo = this.#repoOf(workingCopy);
    assertBranch(preparation.branch);
    if (args.message.trim() === "") throw new Error("publishBranch: empty commit message");
    if ((await this.#currentBranch(repo)) !== preparation.branch || (await this.#rev(repo, "HEAD")) !== preparation.preparedSha) {
      throw new Error(`publishBranch: ${workingCopy.path} is no longer at the prepared ${preparation.branch} head`);
    }

    const merging = (await this.#runStatus(repo, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"])) === 0;
    // Which paths conflicted is known only before staging resolves them; their markers are checked once staged.
    const conflicted = merging ? await this.#conflictedPaths(repo) : [];
    await this.#run(repo, "add", ["add", "--all"]);
    try {
      await this.#assertResolved(repo, conflicted);
      if (args.expectedTree !== undefined) {
        // The commit is made from this index, whose blobs don't change after staging: checking it closes the race.
        const tree = await this.#writeTree(repo);
        if (tree !== args.expectedTree) {
          throw new Error(`publishBranch: the working tree changed after verification (staged ${tree}, verified ${args.expectedTree}); nothing was published`);
        }
      }
    } catch (err) {
      // Staging marked the conflicted paths resolved: whatever refused, put them back in conflict, so a later attempt
      // checks their markers again.
      if (conflicted.length > 0) await this.#run(repo, "update-index", ["update-index", "--unresolve", "--", ...conflicted]);
      throw err;
    }
    const staged = (await this.#runStatus(repo, ["diff", "--cached", "--quiet"])) === 1;
    // A merge in progress is committed even when its result has the branch's own tree: the merge itself is the change.
    if (staged || merging) {
      await this.#run(repo, "commit", [...this.#identityArgs("commit"), "commit", "--no-verify", "--quiet", "-m", args.message]);
    }
    const head = await this.#rev(repo, "HEAD");
    if (head === (preparation.remoteHeadSha ?? preparation.baseSha)) return { kind: "unchanged" };

    const remoteHead = await this.#remoteHead(repo, preparation.branch);
    if (remoteHead !== preparation.remoteHeadSha) {
      throw new Error(
        `publishBranch: origin/${preparation.branch} moved since it was prepared ` +
          `(expected ${preparation.remoteHeadSha ?? "no branch"}, found ${remoteHead ?? "no branch"})`,
      );
    }
    await args.beforePush?.(head);
    // The push also stores origin/<branch> locally, which a stale conflicting ref would make fail after the push landed.
    await this.#dropConflictingTrackingRefs(repo, preparation.branch);
    // GitHub refuses anything but a fast-forward, and the lease a new branch whose name someone took meanwhile, even at
    // a commit this push would fast-forward.
    await this.#run(repo, "push", [
      "push",
      "--no-verify",
      "--quiet",
      ...(preparation.remoteHeadSha === null ? [`--force-with-lease=refs/heads/${preparation.branch}:`] : []),
      "origin",
      `${head}:refs/heads/${preparation.branch}`,
    ], repo.url);
    return { kind: "pushed", sha: head };
  }

  async remoteHead(workingCopy: WorkingCopy, branch: string): Promise<string | null> {
    assertBranch(branch);
    return this.#remoteHead(this.#repoOf(workingCopy), branch);
  }

  async deleteRemoteBranch(workingCopy: WorkingCopy, args: DeleteRemoteBranchArgs): Promise<DeleteRemoteBranchResult> {
    const repo = this.#repoOf(workingCopy);
    assertBranch(args.branch);
    // The lease makes the remote refuse the deletion unless the branch is still at `expectedSha`.
    const code = await this.#runStatus(repo, [
      "push",
      "--no-verify",
      "--quiet",
      `--force-with-lease=refs/heads/${args.branch}:${args.expectedSha}`,
      "origin",
      `:refs/heads/${args.branch}`,
    ], repo.url);
    if (code === 0) return { kind: "deleted" };
    const found = await this.#remoteHead(repo, args.branch);
    if (found !== args.expectedSha) return { kind: "moved", found };
    throw new Error(`deleteRemoteBranch: git push exited with code ${code} deleting origin/${args.branch}`);
  }

  async #syncOne(
    project: Project,
  ): Promise<{ workingCopy: WorkingCopy; report: SyncReportEntry }> {
    // catalog-it validated ids when parsing; a `RepoSource` comes from the tool's config, so it's checked here.
    assertRepoSourceId(project.id);
    const id = sanitizeProjectId(project.id);
    const repo: Repo = { workTree: join(this.#root, id), gitDir: join(this.#root, GIT_DIRS, id), url: project.source.url };
    const branch = project.source.branch;
    assertBranch(branch);
    if (!existsSync(repo.gitDir) || !existsSync(repo.workTree)) {
      // Missing either half, or the older layout with `.git` inside the working copy: start over.
      await rm(repo.workTree, { recursive: true, force: true });
      await rm(repo.gitDir, { recursive: true, force: true });
      await this.#runIn(this.#root, "clone", [
        "clone",
        `--separate-git-dir=${repo.gitDir}`,
        "--branch",
        branch,
        "--",
        repo.url,
        repo.workTree,
      ], repo.url);
      const headSha = await this.#rev(repo, "HEAD");
      return {
        workingCopy: workingCopyOf(project.id, repo, branch, headSha),
        report: { projectId: project.id, outcome: "cloned", toSha: headSha },
      };
    }
    const fromSha = await this.#rev(repo, "HEAD");
    await this.#assertOriginUsesToken(repo);
    await this.#fetch(repo, branch);
    const remoteHead = await this.#rev(repo, `refs/remotes/origin/${branch}`);
    // An earlier run may have left the copy on another branch (e.g. an agent's
    // PR branch) or with local changes; only a clean copy on the tracked branch
    // counts as unchanged or fast-forwardable.
    const tidyOnBranch = (await this.#currentBranch(repo)) === branch && (await this.#isClean(repo));
    if (tidyOnBranch && fromSha === remoteHead) {
      return {
        workingCopy: workingCopyOf(project.id, repo, branch, fromSha),
        report: { projectId: project.id, outcome: "no-change", fromSha, toSha: fromSha },
      };
    }
    const outcome: SyncOutcome =
      tidyOnBranch && (await this.#isAncestor(repo, fromSha, remoteHead)) ? "fast-forward" : "reset";
    await this.#checkout(repo, branch, remoteHead);
    return {
      workingCopy: workingCopyOf(project.id, repo, branch, remoteHead),
      report: { projectId: project.id, outcome, fromSha, toSha: remoteHead },
    };
  }

  #repoOf(workingCopy: WorkingCopy): Repo {
    const url = this.#urls.get(workingCopy.path);
    if (url === undefined || workingCopy.gitDir === undefined) {
      throw new Error(`LocalGitWorkspace: ${workingCopy.path} wasn't synced by this workspace`);
    }
    return { gitDir: workingCopy.gitDir, workTree: workingCopy.path, url };
  }

  async #fetch(repo: Repo, branch: string): Promise<void> {
    await this.#dropConflictingTrackingRefs(repo, branch);
    await this.#run(repo, "fetch", [
      "fetch",
      "--quiet",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ], repo.url);
  }

  /**
   * Deletes the remote-tracking refs that can't coexist with `origin/<branch>`: one at a parent path
   * (`origin/bump-it` for `bump-it/x`) or one under it (`origin/bump-it/x` for `bump-it`). GitHub refuses
   * such branch pairs as well, so they are leftovers of deleted branches, and git refuses to store
   * `origin/<branch>` while one exists. Each is deleted only at the value just read; if `branch` is gone
   * from origin too, the fetch that follows still fails.
   */
  async #dropConflictingTrackingRefs(repo: Repo, branch: string): Promise<void> {
    const target = `${TRACKING_REFS}${branch}`;
    const { stdout } = await this.#capture(repo, ["for-each-ref", "--format=%(objectname) %(refname)", TRACKING_REFS]);
    for (const line of stdout.split("\n")) {
      const separator = line.indexOf(" ");
      if (separator === -1) continue;
      const oid = line.slice(0, separator);
      const ref = line.slice(separator + 1);
      if (!pathsConflict(ref, target)) continue;
      await this.#run(repo, "update-ref", ["update-ref", "--no-deref", "-d", ref, oid]);
    }
  }

  /** `branch` at `sha`, the working tree matching it exactly (untracked and ignored files removed). */
  async #checkout(repo: Repo, branch: string, sha: string): Promise<void> {
    await this.#run(repo, "checkout", ["checkout", "--quiet", "--force", "-B", branch, sha]);
    await this.#run(repo, "clean", ["clean", "-ffdxq"]);
  }

  /** The paths a merge in progress left unmerged. */
  async #conflictedPaths(repo: Repo): Promise<string[]> {
    const { stdout } = await this.#capture(repo, ["diff", "--name-only", "--diff-filter=U", "-z"]);
    return stdout.split("\0").filter((path) => path !== "");
  }

  /**
   * Refuses to commit a merge while a path that conflicted still has conflict markers, read from what's staged (what
   * the commit gets), never the live working tree, which something left running could change for the check alone.
   */
  async #assertResolved(repo: Repo, conflicted: ReadonlyArray<string>): Promise<void> {
    const unresolved: string[] = [];
    for (const path of conflicted) {
      // A path resolved by removing it has nothing staged.
      // `:0:` names the staged entry: in `:<path>`, a path like `0:package.json` would read as a stage and another path.
      const staged = await this.#capture(repo, ["show", `:0:${path}`]).then((result) => result.stdout, () => "");
      if (conflictMarkers(await this.#markerSize(repo, path)).test(staged)) unresolved.push(path);
    }
    if (unresolved.length > 0) throw new Error(`publishBranch: ${unresolved.join(", ")} still has conflict markers`);
  }

  /** The branch's head on origin, or `null` when it has none. */
  async #remoteHead(repo: Repo, branch: string): Promise<string | null> {
    const { stdout } = await this.#capture(repo, [
      "ls-remote",
      "--heads",
      "origin",
      `refs/heads/${branch}`,
    ], repo.url);
    const line = stdout.split("\n").find((entry) => entry.endsWith(`\trefs/heads/${branch}`));
    return line === undefined ? null : line.split("\t")[0]!;
  }

  /** The checked-out branch, or undefined on a detached HEAD. */
  async #currentBranch(repo: Repo): Promise<string | undefined> {
    try {
      const { stdout } = await this.#capture(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      return stdout.trim();
    } catch {
      return undefined;
    }
  }

  async #isClean(repo: Repo): Promise<boolean> {
    const { stdout } = await this.#capture(repo, ["status", "--porcelain", "--untracked-files=all"]);
    return stdout.trim() === "";
  }

  async #rev(repo: Repo, ref: string): Promise<string> {
    const { stdout } = await this.#capture(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return stdout.trim();
  }

  /** The tree of what the index has staged. */
  async #writeTree(repo: Repo): Promise<string> {
    const { stdout } = await this.#capture(repo, ["write-tree"]);
    return stdout.trim();
  }

  async #isAncestor(repo: Repo, ancestor: string, descendant: string): Promise<boolean> {
    const code = await this.#runStatus(repo, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return code === 0;
  }

  #identityArgs(operation: string): string[] {
    if (this.#identity === undefined) throw new Error(`LocalGitWorkspace: git ${operation} needs a commitIdentity`);
    return ["-c", `user.name=${this.#identity.name}`, "-c", `user.email=${this.#identity.email}`];
  }

  /** Git talks to the URLs the clone has, not to the configured one, and any with a password of its own would go before the token. */
  async #assertOriginUsesToken(repo: Repo): Promise<void> {
    if (this.#gitAuth === undefined) return;
    for (const kind of [[], ["--push"]]) {
      const { stdout } = await this.#capture(repo, ["remote", "get-url", ...kind, "--all", "origin"]);
      for (const url of stdout.split("\n")) gitCallAuth(this.#gitAuth, url);
    }
  }

  /** Runs git in `repo`; `remote` is the URL a network call talks to, so it can authenticate. */
  async #run(repo: Repo, label: string, args: ReadonlyArray<string>, remote?: string): Promise<void> {
    await this.#runIn(repo.workTree, label, [...repoArgs(repo), ...args], remote);
  }

  async #runIn(cwd: string, label: string, args: ReadonlyArray<string>, remote?: string): Promise<void> {
    const stderr = new StderrTail();
    const code = await new Promise<number>((resolve, reject) => {
      const child = this.#spawn(cwd, args, ["ignore", "ignore", "pipe"], remote);
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (chunk: string) => stderr.append(chunk));
      child.on("error", reject);
      child.on("close", (exit) => resolve(exit ?? -1));
    });
    if (code !== 0) {
      throw new Error(
        `git ${label} exited with code ${code}; args=[${this.#maskArgs(args)}]${stderrSuffix(stderr.text(), this.#gitAuth)}`,
      );
    }
  }

  #runStatus(repo: Repo, args: ReadonlyArray<string>, remote?: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = this.#spawn(repo.workTree, [...repoArgs(repo), ...args], ["ignore", "ignore", "ignore"], remote);
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? -1));
    });
  }

  /** Every git call starts here. With a `remote` the workspace has a token for, git's credential helper can read it. */
  #spawn(cwd: string, args: ReadonlyArray<string>, stdio: ReadonlyArray<"ignore" | "pipe">, remote: string | undefined): ChildProcess {
    const auth = remote === undefined ? undefined : gitCallAuth(this.#gitAuth, remote);
    const child = spawn(this.#git, [...TRUSTED_CONFIG_ARGS, ...(auth?.args ?? []), ...args], {
      cwd,
      // Without a home, because git's HTTP library would use an account in ~/.netrc before asking for the token.
      env: auth === undefined ? trustedGitEnv() : { ...trustedGitEnv(), HOME: "/dev/null" },
      stdio: auth === undefined ? [...stdio] : [...stdio, "pipe"],
    });
    if (auth === undefined) return child;
    const pipe = child.stdio[CREDENTIAL_FD] as Writable | null | undefined;
    // Git may end without asking for the token, which breaks the pipe; its exit code says how the call went.
    pipe?.on("error", () => {});
    pipe?.end(auth.credential);
    // A process git left in the background may hold the other end, and `close` would wait for it.
    child.on("exit", () => pipe?.destroy());
    return child;
  }

  /** The `conflict-marker-size` the staged `.gitattributes` give `path`, which git used for its markers; 7 by default. */
  async #markerSize(repo: Repo, path: string): Promise<number> {
    const { stdout } = await this.#capture(repo, ["check-attr", "--cached", "-z", "conflict-marker-size", "--", path]);
    // `<path> NUL conflict-marker-size NUL <value> NUL`
    const size = Number.parseInt(stdout.split("\0")[2] ?? "", 10);
    return Number.isInteger(size) && size > 0 ? size : 7;
  }

  #capture(repo: Repo, args: ReadonlyArray<string>, remote?: string): Promise<{ stdout: string }> {
    return new Promise((resolve, reject) => {
      const child = this.#spawn(repo.workTree, [...repoArgs(repo), ...args], ["ignore", "pipe", "pipe"], remote);
      let stdout = "";
      const stderr = new StderrTail();
      child.stdout!.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (chunk: string) => stderr.append(chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve({ stdout });
        else {
          reject(new Error(`git ${this.#maskArgs(args)} exited with code ${code}${stderrSuffix(stderr.text(), this.#gitAuth)}`));
        }
      });
    });
  }

  #maskArgs(args: ReadonlyArray<string>): string {
    return maskGitCredentials(args.join(" "), this.#gitAuth);
  }
}

/** Whether git can't hold both refs: one names a directory of the other. */
function pathsConflict(ref: string, other: string): boolean {
  return ref !== other && (other.startsWith(`${ref}/`) || ref.startsWith(`${other}/`));
}

/** Never run hooks or an fsmonitor command, whatever the repo's own config says. */
const TRUSTED_CONFIG_ARGS = ["--no-replace-objects", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

function repoArgs(repo: Repo): string[] {
  return [`--git-dir=${repo.gitDir}`, `--work-tree=${repo.workTree}`];
}

/**
 * The process env minus everything git reads as configuration or repository
 * location, and with no system or global config: a filter, credential helper
 * or alias defined there can't be reached through anything the agent writes.
 */
function trustedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith("GIT_")) env[name] = value;
  }
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
}

function workingCopyOf(projectId: string, repo: Repo, branch: string, headSha: string): WorkingCopy {
  return { projectId, path: repo.workTree, branch, headSha, gitDir: repo.gitDir };
}

function prepared(preparation: PreparedBranch): PrepareBranchResult {
  return { kind: "prepared", prepared: preparation };
}

function assertBranch(branch: string): void {
  if (!BRANCH_PATTERN.test(branch) || branch.includes("..") || branch.endsWith(".lock") || branch.endsWith("/")) {
    throw new Error(`LocalGitWorkspace: '${branch}' isn't a branch name it handles`);
  }
}

function sanitizeProjectId(id: string): string {
  // owner/slug → owner__slug; safe for a filesystem directory under WORKSPACE_ROOT.
  return id.replace(/\//g, "__");
}

/**
 * Conflict markers of the size git wrote for this path, and of the default size or longer whatever the attribute says,
 * so a `.gitattributes` the merge changed can't hide the markers git wrote before it: `<<<<<<<`/`>>>>>>>` lines (with a
 * label or none), a `|||||||` base marker, and a `=======` separator alone on its line at exactly that size, as git
 * writes it: a longer run, or one followed by text, is a Markdown heading's underline.
 */
function conflictMarkers(size: number): RegExp {
  const sized = `<{${size}}|>{${size}}`;
  return new RegExp(`^(<{7,}|>{7,}|${sized}|\\|{7}|\\|{${size}})( |$)|^(={7}|={${size}})$`, "m");
}
