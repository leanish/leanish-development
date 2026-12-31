/**
 * Where a side of the comparison reads its files from: a git commit (read
 * with `git show`, so nothing in it runs) or the working tree.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { RunProcess } from "./process.ts";
import { gitArgs, gitEnvironment } from "./git.ts";

export interface Tree {
  /** `worktree` or the full commit SHA. */
  readonly id: string;
  /**
   * The file's content, or undefined when the tree has no such file, a folder there included. A working tree refuses a path that leads outside
   * the root, through `..` or symbolic links: the repository may be untrusted, and what's outside isn't its content.
   * With `links: false`, a file that is a symbolic link, or is reached through one, counts as missing.
   */
  read(path: string, options?: { readonly links?: boolean }): Promise<string | undefined>;
  /**
   * Every file under `dir`, recursively, as paths from the root; empty when there's no such directory. A working tree
   * refuses a `dir` that leads outside the root, as `read` does. A commit's
   * tree always lists symlinks (reading one gives its target path); a working tree lists those leading to a file
   * (reading one follows it, and refuses it when it leads outside the root) only with `symlinks`.
   */
  list(dir: string, options?: { readonly symlinks?: boolean }): Promise<string[]>;
}

export function workingTree(root: string): Tree {
  return {
    id: "worktree",
    async read(path, options) {
      try {
        // Resolved first, through every link on the way (a linked file or folder); read from the resolved path only when inside.
        const resolved = await realpath(join(root, path));
        const top = await realpath(root);
        if (!within(top, resolved)) throw new Error(`${path} leads outside the repository`);
        if (options?.links === false && resolved !== join(top, path)) return undefined;
        return await readFile(resolved, "utf8");
      } catch (err) {
        // ENOTDIR: a parent is a file (`ci.yml/action.yml`), so there's no such file either. A broken link is missing too.
        if (isMissing(err)) return undefined;
        throw err;
      }
    },
    async list(dir, options) {
      try {
        if (!within(await realpath(root), await realpath(join(root, dir)))) throw new Error(`${dir} leads outside the repository`);
        const entries = await readdir(join(root, dir), { recursive: true, withFileTypes: true });
        const files: string[] = [];
        for (const entry of entries) {
          const path = join(entry.parentPath, entry.name);
          if (entry.isFile() || options?.symlinks === true && entry.isSymbolicLink() && await stat(path).then((target) => target.isFile(), () => false)) files.push(relative(root, path));
        }
        return files.sort();
      } catch (err) {
        if (isMissing(err)) return [];
        throw err;
      }
    },
  };
}

/** Whether canonical `path` is `root` or under it, by whole components (`/repo-other` isn't under `/repo`). */
function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR";
}

/** What Git records as the mode of a symbolic link. */
const LINK_MODE = "120000";
const FOLDER_MODE = "040000";

/** The tree of `revision`, resolved once through the recorded metadata; its real objects never follow replace refs. */
export async function gitTree(root: string, revision: string, run: RunProcess, gitDir: string | undefined): Promise<Tree> {
  const git = (args: ReadonlyArray<string>) => run("git", gitArgs(root, gitDir, args), { cwd: root, env: gitEnvironment() });
  const resolved = await git(["rev-parse", "--verify", `${revision}^{commit}`]);
  if (resolved.code !== 0) throw new Error(`git can't resolve ${revision} to a commit: ${resolved.stderr.trim()}`);
  const sha = resolved.stdout.trim();
  return {
    id: sha,
    async read(path, options) {
      const listed = await git(["ls-tree", "-z", sha, "--", path]);
      if (listed.code !== 0) throw new Error(`git ls-tree ${sha} ${path} failed: ${listed.stderr.trim()}`);
      if (listed.stdout.trim() === "") return undefined;
      if (listed.stdout.startsWith(`${FOLDER_MODE} `)) return undefined;
      if (options?.links === false && listed.stdout.startsWith(`${LINK_MODE} `)) return undefined;
      const shown = await git(["show", `${sha}:${path}`]);
      if (shown.code !== 0) throw new Error(`git show ${sha}:${path} failed: ${shown.stderr.trim()}`);
      return shown.stdout;
    },
    async list(dir) {
      // -z: names come back raw, NUL-separated, instead of quoted when they have unusual characters.
      const listed = await git(["ls-tree", "-r", "-z", "--name-only", sha, "--", dir]);
      if (listed.code !== 0) throw new Error(`git ls-tree ${sha} ${dir} failed: ${listed.stderr.trim()}`);
      return listed.stdout.split("\0").filter((line) => line !== "").sort();
    },
  };
}
