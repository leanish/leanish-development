/**
 * Which present packages lost the source repository whose advisories secure-it could read on its last run: a package
 * moved to a version without a repository mapping, or its repository was renamed, deleted or made private. Gaps list
 * every unread repository on each run; this names only the ones that used to be read, once, until a read succeeds again.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isObject } from "@leanish/gate/json";
import { packageKey, type PackageVersion, versionKey } from "@leanish/gate/package-version";
import type { RepositorySource } from "@leanish/gate/repository-advisories";
import { canonical, isInside } from "@leanish/tool-runtime/osv-scanner";
import { danglingLink } from "@leanish/tool-runtime/repository-advisory-cache";

/** The packages (`ecosystem|name`) whose source repository was read on the last complete run, with that repository. */
export interface CoverageState {
  readonly version: 1;
  readonly readable: Readonly<Record<string, string>>;
}

export interface CoverageLoss {
  readonly ecosystem: string;
  readonly name: string;
  readonly previousRepository: string;
  readonly reason: string;
}

export interface CoverageStore {
  /** The last saved state; undefined before the first save. Throws on an entry that can't be trusted. */
  read(): Promise<CoverageState | undefined>;
  write(state: CoverageState): Promise<void>;
}

/**
 * A present package is readable while any of its versions' source repositories was read. One that was readable last
 * time and now isn't is lost, and left out of the next state, so it warns once and a later read re-arms it. With no
 * previous state (the first run) nothing is lost. A package with no readable version and a version without source
 * evidence keeps its previous entry: that version's readability is unknown.
 */
export function coverageTransitions(
  previous: CoverageState | undefined,
  packages: ReadonlyArray<PackageVersion>,
  sources: ReadonlyMap<string, RepositorySource>,
): { lost: CoverageLoss[]; next: CoverageState } {
  const byPackage = new Map<string, { pkg: PackageVersion; sources: RepositorySource[]; unknown: boolean }>();
  for (const pkg of packages) {
    const entry = byPackage.get(packageKey(pkg)) ?? { pkg, sources: [], unknown: false };
    const source = sources.get(versionKey(pkg));
    if (source === undefined) entry.unknown = true;
    else entry.sources.push(source);
    byPackage.set(packageKey(pkg), entry);
  }
  const readable: Record<string, string> = {};
  const lost: CoverageLoss[] = [];
  for (const [key, { pkg, sources: found, unknown }] of [...byPackage].sort(([a], [b]) => a.localeCompare(b))) {
    const before = previous?.readable[key];
    // Sorted, so several versions with different repositories give the same answer on every run.
    const read = found.filter((source) => source.readable).flatMap((source) => source.repo ?? []).sort();
    if (read.length > 0) {
      readable[key] = read[0]!;
      continue;
    }
    if (before === undefined) continue;
    if (unknown) {
      readable[key] = before;
      continue;
    }
    const mapped = found.flatMap((source) => source.repo ?? []).sort();
    lost.push({ ecosystem: pkg.ecosystem, name: pkg.name, previousRepository: before,
      reason: mapped.length > 0 ? `source repository ${mapped[0]} isn't readable` : "no GitHub source repository found" });
  }
  return { lost, next: { version: 1, readable } };
}

/** One file per repository and base branch under `dirs.state`, which sandboxed commands can't write. */
export class FileCoverageStore implements CoverageStore {
  readonly #dir: string;
  readonly #path: string;

  constructor(stateDir: string, sandboxWritable: ReadonlyArray<string>, repo: string, branch: string) {
    // As the advisory cache: a state a build could rewrite would hide or invent losses.
    this.#dir = canonical(join(stateDir, "coverage-v1"));
    const writable = sandboxWritable.find((root) => isInside(this.#dir, root));
    if (writable !== undefined) throw new Error(`the coverage state would live in ${writable}, which sandboxed commands can write`);
    const link = danglingLink(this.#dir);
    if (link !== undefined) throw new Error(`the coverage state path goes through the dangling symlink ${link}`);
    // Hashed, so any branch name (`release/1.x`) is one plain file name.
    this.#path = join(this.#dir, `${createHash("sha256").update(`${repo.toLowerCase()}@${branch}`).digest("hex")}.json`);
  }

  async read(): Promise<CoverageState | undefined> {
    let text: string;
    try {
      // O_NOFOLLOW: a linked entry is refused, never trusted.
      const file = await open(this.#path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        text = await file.readFile("utf8");
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const value: unknown = JSON.parse(text);
    if (!isObject(value) || value["version"] !== 1 || !isObject(value["readable"])
      || !Object.values(value["readable"]).every((repo) => typeof repo === "string")) {
      throw new Error("the coverage state is malformed");
    }
    return { version: 1, readable: value["readable"] as Record<string, string> };
  }

  async write(state: CoverageState): Promise<void> {
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.#dir, { recursive: true });
      await writeFile(temporary, JSON.stringify(state), { flag: "wx", mode: 0o600 });
      // A unique sibling + rename exposes only whole states.
      await rename(temporary, this.#path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
