/** The scheduled task's own folder: where it is, that it's private to the person, and that it holds nothing the launcher trusts. */
import { mkdir, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { loosely } from "@leanish/tool-runtime/git-copies";

import { componentsBelow, fileEntry } from "./configuration.ts";

/**
 * The task's own folder, never the release checkout: an automation can write its project folder, and the command rule
 * runs the launcher outside that sandbox, so the folder must not hold the launcher, its modules or installation state.
 */
export function taskFolder(home: string, taskId: string): string {
  return join(home, ".local", "share", "leanish", "tasks", taskId);
}

/** Throw unless the entry is a real directory the person owns that nobody else can write (or, for the folder, read). */
function requireSafeComponent(entry: Awaited<ReturnType<typeof fileEntry>> & object, component: string, path: string): void {
  const uid = process.getuid?.();
  if (!entry.isDirectory()) throw new Error(`Task folder ${path} and its parents must be real directories, not symlinks or files`);
  if (uid !== undefined && entry.uid !== uid) throw new Error(`Task folder ${path} and its parents must belong to the current user`);
  if ((entry.mode & 0o022) !== 0) throw new Error(`${component} must not be writable by group or others; fix it by hand`);
  if (component === resolve(path) && (entry.mode & 0o077) !== 0) throw new Error(`Task folder ${path} must be private (no group or other access); fix it by hand`);
}

/** Read-only: every component below home is safe, or the first missing one ends the walk. */
export async function checkTaskFolder(path: string, home: string): Promise<"missing" | "ready"> {
  for (const component of componentsBelow(path, home)) {
    const entry = await fileEntry(component);
    if (entry === undefined) return "missing";
    requireSafeComponent(entry, component, path);
  }
  return "ready";
}

/**
 * The path the filesystem reaches, walked one component at a time: each symlink is followed where it's met, also when
 * its target doesn't exist yet (the tool would create its folder through it), and each `..` climbs from where the walk
 * really is, never lexically (path.resolve/join would collapse `link/..` before the link is followed).
 */
async function canonicalPath(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error(`${path} must be absolute`);
  let pending = path.split(sep);
  let current: string = sep;
  let links = 0;
  while (pending.length > 0) {
    const part = pending.shift() as string;
    if (part === "" || part === ".") continue;
    if (part === "..") { current = dirname(current); continue; }
    const next = current === sep ? `${sep}${part}` : `${current}${sep}${part}`;
    if ((await fileEntry(next))?.isSymbolicLink()) {
      if (++links > 40) throw new Error(`Too many symlinks resolving ${path}`);
      const target = await readlink(next);
      if (isAbsolute(target)) current = sep;
      pending = [...target.split(sep), ...pending];
      continue;
    }
    current = next;
  }
  return current;
}

/** The automation can write its task folder, so nothing the launcher trusts may live in it, around it or be it. */
export async function requireSeparateTaskFolder(folder: string, trusted: Readonly<Record<string, string>>): Promise<void> {
  // Folded more than any filesystem folds names: on a case-insensitive volume (APFS's default) a case or Unicode
  // variant reaches the same folder. On a case-sensitive one this can only refuse more, never less.
  const task = loosely(await canonicalPath(folder));
  for (const [name, path] of Object.entries(trusted)) {
    const other = loosely(await canonicalPath(path));
    if (within(task, other) || within(other, task)) throw new Error(`Task folder ${folder} must not overlap ${name} (${path}); move it in the installation config`);
  }
}

/** Walk down from home, creating each missing component and checking each one before going into it. */
export async function ensureTaskFolder(path: string, home: string): Promise<void> {
  for (const component of componentsBelow(path, home)) {
    if (await fileEntry(component) === undefined) {
      try { await mkdir(component, { mode: 0o700 }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const entry = await fileEntry(component);
    if (entry === undefined) throw new Error(`Could not create task folder ${path}`);
    requireSafeComponent(entry, component, path);
  }
}

export function within(path: string, directory: string): boolean {
  const rest = relative(directory, path);
  return rest === "" || (!rest.startsWith(`..${sep}`) && rest !== ".." && !isAbsolute(rest));
}
