/** What both runners set up and check before they start their CLI; every error names the runner that failed. */
import { lstat, mkdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import type { WorkingCopy } from "../types/working-copy.ts";

export type RunnerName = "CodexRunner" | "ClaudeCodeRunner";

/** Under Lambda's 15-minute cap. */
export const DEFAULT_TIMEOUT_MS = 14 * 60 * 1000;
export const DEFAULT_CAPTURE_CAP_BYTES = 8 * 1024 * 1024;

/** Points the build tools' caches inside `cacheRoot`, when there's one. */
export function buildCacheEnv(cacheRoot: string | undefined): Readonly<Record<string, string>> {
  return cacheRoot === undefined ? {} : { GRADLE_USER_HOME: join(cacheRoot, "gradle"), npm_config_cache: join(cacheRoot, "npm") };
}

/**
 * Fails when a path the agent works in sits inside a denied path. Codex's
 * macOS sandbox denies metadata reads on a denied directory too, and tools
 * that resolve real paths through every ancestor break under one — a JVM
 * crashes or can't load its jars, Node can't run scripts — even where the path
 * itself is readable or writable. So working copies, build caches and
 * toolchains belong outside a denied root (Codex also shows the denied paths
 * to the model, which is why a root is denied whole rather than entry by
 * entry).
 */
export function assertOutsideDenied(runner: RunnerName, paths: ReadonlyArray<string>, readDenied: ReadonlyArray<string>, what: string): void {
  for (const path of paths) {
    const denied = readDenied.find((root) => root === path || isInsidePath(path, root));
    if (denied !== undefined) {
      throw new Error(
        `${runner}: ${what} ${path} is inside the read-denied ${denied}; tools can't resolve paths under a denied directory — move it outside`,
      );
    }
  }
}

export function assertAbsolute(runner: RunnerName, paths: ReadonlyArray<string>, option: string): void {
  for (const path of paths) {
    if (!isAbsolute(path)) throw new Error(`${runner}: ${option} entry '${path}' must be absolute`);
  }
}

/** True when `path` is strictly below `parent` (both absolute). */
export function isInsidePath(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/**
 * A `write` run needs at least one working copy, each with its git metadata
 * kept outside the working tree (`LocalGitWorkspace`); returns those git dirs,
 * which the agent sees read-only. The agent edits files; the runtime commits
 * and pushes (`Runtime.publishBranch`).
 */
export async function writeMountGitDirs(runner: RunnerName, workingCopies: ReadonlyArray<WorkingCopy>): Promise<string[]> {
  if (workingCopies.length === 0) {
    throw new Error(
      `${runner}: access 'write' needs at least one working copy — without one the agent would write in the process's own directory`,
    );
  }
  return Promise.all(workingCopies.map((wc) => separateGitDir(runner, wc)));
}

async function separateGitDir(runner: RunnerName, workingCopy: WorkingCopy): Promise<string> {
  const gitDir = workingCopy.gitDir;
  const entry = gitDir === undefined ? undefined : await lstat(gitDir).catch(() => undefined);
  if (gitDir === undefined || entry === undefined || !entry.isDirectory()) {
    throw new Error(`${runner}: access 'write' needs ${workingCopy.path}'s git metadata in a separate directory`);
  }
  const fromWorkingCopy = relative(resolve(workingCopy.path), resolve(gitDir));
  if (fromWorkingCopy === "" || (!fromWorkingCopy.startsWith("..") && !isAbsolute(fromWorkingCopy))) {
    throw new Error(`${runner}: ${workingCopy.path}'s git metadata must live outside the working tree`);
  }
  return gitDir;
}

/**
 * The CLIs run commands with the user's shell, and zsh reads `$ZDOTDIR/.zshenv`
 * (default `$HOME`) on every invocation, login or not — so the user's startup
 * files could still rewrite the env the runner passes. Point zsh at an empty
 * directory and clear bash's `BASH_ENV`.
 */
export async function shellIsolationEnv(stagedHome: string): Promise<Record<string, string>> {
  const zdotdir = join(stagedHome, "zdotdir");
  await mkdir(zdotdir, { recursive: true });
  return { ZDOTDIR: zdotdir, BASH_ENV: "" };
}

export function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}
