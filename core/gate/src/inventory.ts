/**
 * What one side of a comparison has installed, read from its tree: every
 * npm lockfile (raw entries for the npm-only checks) and the Gradle
 * inventory made from it, merged into located package versions for the
 * advisory scan.
 *
 * Which sources a tree has: configured lockfiles and builds, or else
 * `package-lock.json` and the root Gradle build when the tree has them, so an
 * ecosystem present in the repository is never skipped for lack of
 * configuration. Base and head each have their own: head may add the first
 * Gradle build, or remove the last one.
 */
import { basename, dirname, join, posix } from "node:path";

import { type ActionsInventory, readActionsInventory } from "./actions-inventory.ts";
import type { Config } from "./config.ts";
import type { Located } from "./findings.ts";
import { type GradleInventory, gradleLocated } from "./gradle.ts";
import { bundleProblems, type LockedPackage, lockedPackages } from "./npm-lock.ts";
import { versionKey } from "./package-version.ts";
import type { Tree } from "./tree.ts";

export interface NpmLockfile {
  readonly path: string;
  readonly packages: ReadonlyArray<LockedPackage>;
  /** Bundles the lockfile doesn't fully record. */
  readonly bundleProblems: ReadonlyArray<string>;
}

export interface Inventory {
  readonly tree: string;
  readonly npm: ReadonlyArray<NpmLockfile>;
  readonly gradle: GradleInventory | undefined;
  /** Every `uses:` in the tree's workflows and actions; resolved to versions by the gate. */
  readonly actions: ActionsInventory;
}

export interface Sources {
  readonly lockfiles: ReadonlyArray<string>;
  readonly gradleBuilds: ReadonlyArray<string>;
}

const GRADLE_ROOT_FILES = ["settings.gradle.kts", "settings.gradle", "build.gradle.kts", "build.gradle"];

/** The lockfiles and Gradle builds `tree` has under `config`; baseline and Gradle-only discovery may allow shadowed locks. */
export async function sourcesOf(tree: Tree, config: Config, options: { readonly allowShadowedLockfiles?: boolean } = {}): Promise<Sources> {
  const lockfiles = config.npm.lockfiles ?? ((await tree.read("package-lock.json")) === undefined ? [] : ["package-lock.json"]);
  if (options.allowShadowedLockfiles !== true) {
    if (config.npm.lockfiles === undefined && await tree.read("npm-shrinkwrap.json") !== undefined) {
      throw new Error(`${tree.id} has npm-shrinkwrap.json: npm installs from the shrinkwrap; list npm-shrinkwrap.json in supply-chain.json npm.lockfiles instead`);
    }
    for (const path of lockfiles.filter((file) => basename(file) === "package-lock.json")) {
      const shrinkwrap = join(dirname(path), "npm-shrinkwrap.json");
      if (await tree.read(shrinkwrap) !== undefined) {
        throw new Error(`${path} in ${tree.id} is shadowed by ${shrinkwrap}: npm installs from the shrinkwrap; list ${shrinkwrap} in supply-chain.json npm.lockfiles instead`);
      }
    }
  }
  const gradleBuilds = config.gradle.builds ?? (await hasGradleFiles(tree, ".") ? ["."] : []);
  return { lockfiles, gradleBuilds };
}

async function hasGradleFiles(tree: Tree, build: string): Promise<boolean> {
  const found = await Promise.all(GRADLE_ROOT_FILES.map(async (file) => (await tree.read(join(build, file))) !== undefined));
  return found.some(Boolean);
}

/** A build's folder as `Tree.list` writes its paths: a setting can say `./buildSrc/`. */
export function buildPath(build: string): string {
  return posix.normalize(build).replace(/\/$/, "");
}

/** Whether `tree` has a Gradle build in the folder `build`. A `buildSrc` needs no Gradle files, only sources. */
export async function hasGradleBuild(tree: Tree, build: string): Promise<boolean> {
  if (await hasGradleFiles(tree, build)) return true;
  // Listed from the build, so that a `src` that is a link, maybe out of the repository, isn't followed.
  const directory = buildPath(build);
  return basename(directory) === "buildSrc" && (await tree.list(directory)).some((path) => path.startsWith(`${directory}/src/`));
}

export interface ReadOptions {
  /** Base may predate a lockfile head adds: it reads as empty there. */
  readonly missingLockfilesAreEmpty?: boolean;
  /** A base may name with `$/` an action it doesn't have, which head repairs: a gap there. */
  readonly missingActionsAreGaps?: boolean;
  /** The Gradle inventory made from this tree; required when the sources list builds. */
  readonly gradle?: GradleInventory | undefined;
}

export async function readInventory(tree: Tree, sources: Sources, options: ReadOptions = {}): Promise<Inventory> {
  const npm: NpmLockfile[] = [];
  for (const path of sources.lockfiles) {
    const text = await tree.read(path);
    if (text === undefined && options.missingLockfilesAreEmpty === true) {
      npm.push({ path, packages: [], bundleProblems: [] });
      continue;
    }
    if (text === undefined) throw new Error(`${path} isn't in ${tree.id}, but supply-chain.json lists it`);
    let lock: unknown;
    try {
      lock = JSON.parse(text);
    } catch {
      throw new Error(`${path} in ${tree.id} isn't JSON`);
    }
    npm.push({ path, packages: lockedPackages(lock), bundleProblems: bundleProblems(lock) });
  }
  if (sources.gradleBuilds.length > 0 && options.gradle === undefined) {
    throw new Error(`${tree.id} has Gradle builds (${sources.gradleBuilds.join(", ")}), but no Gradle inventory was given for it`);
  }
  return { tree: tree.id, npm, gradle: sources.gradleBuilds.length > 0 ? options.gradle : undefined, actions: await readActionsInventory(tree, { missingAreGaps: options.missingActionsAreGaps === true }) };
}

/** Lockfile paths as locations: `node_modules/x` for the root lockfile, `tools/cli/node_modules/x` for one in `tools/cli`. */
export function npmLocation(lockfile: string, path: string): string {
  const dir = dirname(lockfile);
  return dir === "." ? path : `${dir}/${path}`;
}

/** Whether the inventory has anything for the gate to check. */
export function isEmpty(inventory: Inventory): boolean {
  return inventory.npm.length === 0 && inventory.gradle === undefined && inventory.actions.files.length === 0;
}

/** Every npm and Maven package version in the inventory, with all its locations (actions come resolved from the gate). */
export function located(inventory: Inventory): Located[] {
  const byVersion = new Map<string, { name: string; version: string; locations: string[] }>();
  for (const lockfile of inventory.npm) {
    for (const pkg of lockfile.packages) {
      const key = versionKey({ ecosystem: "npm", name: pkg.name, version: pkg.version });
      const entry = byVersion.get(key) ?? { name: pkg.name, version: pkg.version, locations: [] };
      entry.locations.push(npmLocation(lockfile.path, pkg.path));
      byVersion.set(key, entry);
    }
  }
  const npm: Located[] = [...byVersion.values()].map((entry) => ({ ecosystem: "npm", ...entry }));
  return inventory.gradle === undefined ? npm : [...npm, ...gradleLocated(inventory.gradle)];
}
