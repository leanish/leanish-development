/** What the working copy may hold when it's handed to an agent: only what the tool declares it wrote, restored or left in conflict. */
import { isDeepStrictEqual } from "node:util";

import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";
import { runProcess } from "@leanish/gate/process";

import { changedSince, fileState, type FileState, git } from "./git-copies.ts";
import { safePath } from "./local-files.ts";

/** Refuse unexplained staged, unstaged or untracked edits before handing the workspace to an agent. */
export async function assertAgentWorkspace(workingCopy: WorkingCopy, value: unknown, restoredFiles: ReadonlyArray<FileState> = []): Promise<void> {
  const input = value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
  const paths = (key: string): string[] => {
    const entries = input[key];
    if (entries === undefined) return [];
    if (!Array.isArray(entries) || !entries.every(safePath)) throw new Error(`agent input ${key} must contain repository-relative file paths`);
    return entries;
  };
  for (const expected of restoredFiles) {
    if (!safePath(expected.path)) throw new Error("restoredFiles must contain repository-relative file paths");
    if (!isDeepStrictEqual(await fileState(workingCopy, expected.path), expected)) throw new Error(`agent workspace changed after tool restore: ${expected.path}`);
  }
  const resolving = input["mode"] === "resolve";
  const allowed = new Set([...paths("toolWritten"), ...restoredFiles.map((file) => file.path), ...(resolving ? paths("conflicted") : [])]);
  if (resolving) for (const path of await cleanMergePaths(workingCopy)) allowed.add(path);
  const staged = await git(workingCopy, ["diff", "--cached", "--name-only", "-z", "--no-renames", "HEAD", "--"], runProcess);
  if (staged.code !== 0) throw new Error(`checking the agent workspace index failed: ${staged.stderr.trim()}`);
  const changed = new Set([...await changedSince(workingCopy, "HEAD"), ...staged.stdout.split("\0").filter(Boolean)]);
  const unexpected = [...changed].filter((path) => !allowed.has(path)).sort();
  if (unexpected.length > 0) throw new Error(`agent workspace has undeclared changes against HEAD: ${unexpected.join(", ")}`);
}

/** Only untouched, non-conflicted entries from Git's own automatic merge result may pass without a declaration. */
async function cleanMergePaths(workingCopy: WorkingCopy): Promise<string[]> {
  const merging = await git(workingCopy, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], runProcess);
  if (merging.code === 1) return [];
  if (merging.code !== 0) throw new Error(`reading the agent workspace merge failed: ${merging.stderr.trim()}`);
  const automatic = await git(workingCopy, ["rev-parse", "--quiet", "--verify", "AUTO_MERGE^{tree}"], runProcess);
  if (automatic.code !== 0) throw new Error("the agent workspace merge has no AUTO_MERGE tree to check");
  const tree = automatic.stdout.trim();
  const names = async (args: string[]): Promise<string[]> => {
    const result = await git(workingCopy, ["diff", "--name-only", "-z", "--no-renames", ...args, "--"], runProcess);
    if (result.code !== 0) throw new Error(`checking the agent workspace merge failed: ${result.stderr.trim()}`);
    return result.stdout.split("\0").filter(Boolean);
  };
  const brought = await names(["HEAD", tree]);
  // Check both index and files: a staged edit hidden by restoring its worktree must still be refused.
  const different = new Set([...await names(["--cached", tree]), ...await names([tree]), ...await names(["--diff-filter=U"])]);
  return brought.filter((path) => !different.has(path));
}
