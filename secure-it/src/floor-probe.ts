/** Floor proofs run repository code only in exported, sandboxed scratch copies. */
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ActionsGitHub } from "@leanish/gate/actions-github";
import { replacedLocations } from "@leanish/gate/carrier-candidates";
import { compareFindings, type Finding, findingsOf } from "@leanish/gate/findings";
import { type Floor, FLOORS_PATH, overrideAt } from "@leanish/gate/floors";
import { type GateEnvironment, inventoryProblems, readSettings, type Settings, snapshotOptions, treeSources } from "@leanish/gate/gate";
import { located, type NpmLockfile, readInventory } from "@leanish/gate/inventory";
import { bundleProblems, lockedPackages } from "@leanish/gate/npm-lock";
import { versionKey } from "@leanish/gate/package-version";
import { comparisonVerdict } from "@leanish/gate/policy";
import { runProcess, type RunProcess } from "@leanish/gate/process";
import { takeSnapshot } from "@leanish/gate/take-snapshot";
import { type Tree, workingTree } from "@leanish/gate/tree";
import type { ToolRunContext } from "@leanish/tool-runtime/command";
import { exportCommit } from "@leanish/tool-runtime/git-copies";
import { assertLocalFile, removeLocalFile, safePath, writeLocalFile } from "@leanish/tool-runtime/local-files";
import { requireNpmExcludes } from "@leanish/tool-runtime/npm-version";
import { runSandboxed } from "@leanish/tool-runtime/sandboxed";

import { unlockedGradle } from "./floor-gradle.ts";
import { floorFindings, type RemovalProbe, withoutFloorRecords, withoutOverrides } from "./floor-removal.ts";

export async function probeOnBase(context: ToolRunContext, base: Tree, floors: ReadonlyArray<Floor>, env: GateEnvironment): Promise<RemovalProbe> {
  const copy = await exportCommit(context.workingCopy, base.id);
  try {
    return await probeInCopy(context, copy.dir, base, floors, env);
  } finally {
    await copy.remove();
  }
}

/** The process boundary is replaceable for network-free tests; production always uses runSandboxed. */
export async function probeInCopy(context: ToolRunContext, dir: string, base: Tree, floors: ReadonlyArray<Floor>, env: GateEnvironment, run: RunProcess = runProcess): Promise<RemovalProbe> {
  const record = await base.read(FLOORS_PATH);
  if (record === undefined) throw new Error("floor removal needs recorded security floors");
  if (floors.some((floor) => !safePath(floor.declaredIn))) throw new Error("unsafe floor declaration path");
  if (floors.some((floor) => floor.ecosystem === "npm" && basename(floor.declaredIn) !== "package.json")) {
    throw new Error("npm security floors must be declared in package.json");
  }
  const files = new Map<string, string>([[FLOORS_PATH, withoutFloorRecords(record, floors)]]);
  await writeLocalFile(dir, FLOORS_PATH, files.get(FLOORS_PATH)!);
  for (const path of new Set(floors.filter((floor) => floor.ecosystem === "npm").map((floor) => floor.declaredIn))) {
    const text = await base.read(path);
    if (text === undefined) throw new Error(`floor declaration ${path} is missing`);
    const removed = floors.filter((floor) => floor.declaredIn === path && floor.ecosystem === "npm");
    const overrides = (JSON.parse(text) as Record<string, unknown>)["overrides"];
    for (const floor of removed) {
      if (floor.overridePaths.some((selector) => overrideAt(overrides, selector) === undefined)) throw new Error(`${floor.package}: the recorded override is absent`);
    }
    files.set(path, withoutOverrides(text, removed));
    await writeLocalFile(dir, path, files.get(path)!);
  }
  const sources = await treeSources(base);
  const unlocked: NpmLockfile[] = [];
  for (const manifest of [...files.keys()].filter((path) => basename(path) === "package.json")) {
    const locks = sources.lockfiles.filter((path) => dirname(path) === dirname(manifest));
    if (locks.length !== 1) throw new Error(`${manifest}: floor removal requires exactly one configured sibling npm lockfile`);
    const lock = locks[0]!;
    unlocked.push(await resolveNpm(context, dir, lock, run));
    if (await readFile(join(dir, manifest), "utf8") !== files.get(manifest)) throw new Error(`${manifest}: npm rewrote the planned manifest`);
    await assertLocalFile(dir, lock);
    files.set(lock, await readFile(join(dir, lock), "utf8"));
  }
  const scratch = workingTree(dir);
  const workingCopy = { ...context.workingCopy, path: dir };
  const gradle = await unlockedGradle(context, workingCopy, scratch, floors, run);
  // A build may write dependency files: re-read after all repository code finishes.
  for (const [path, expected] of files) {
    if (await scratch.read(path) !== expected) throw new Error(`${path}: the unlocked build changed the computed npm/floor bytes`);
  }
  const settings = await readSettings(base);
  const { config } = settings;
  const published = await readInventory(scratch, { ...sources, gradleBuilds: floors.some((floor) => floor.ecosystem === "Maven") ? sources.gradleBuilds : [] }, { gradle });
  const inventory = { ...published, npm: [...published.npm, ...unlocked.map((lock) => ({ ...lock, path: `${lock.path} resolved from scratch` }))] };
  const problems = inventoryProblems(inventory, config);
  const packages = located(inventory).filter((pkg) => floors.some((floor) => floor.ecosystem === pkg.ecosystem && floor.package === pkg.name));
  const snapshot = await takeSnapshot(packages, snapshotOptions(config, env, new ActionsGitHub(env.fetch, env.githubToken)));
  const findings = findingsOf(packages, snapshot);
  const incomplete = [...problems, ...snapshot.gaps];
  // Already enough to keep a floor: the wider lookup couldn't change that.
  if (incomplete.length > 0 || floors.some((floor) => floorFindings(floor, findings).length > 0)) return { files, findings, problems: incomplete };
  const judged = await judgeUnlocked(base, sources.lockfiles, unlocked, floors, settings, env);
  return { files, findings: [...findings, ...judged.recorded], problems: judged.problems };
}

/**
 * The resolutions without a lock aren't published, but the next one from scratch would bring what they have. `problems`:
 * the findings without an exception, of any package, on a version the base doesn't have, and what the gate's comparison
 * would fail on the others (advisories only: sources, publishers and the cooldown are judged on what's published). The
 * gate lets a new version inherit the base's findings; here it inherits nothing, which at worst keeps a floor. `recorded`: those under a removed floor's own advisories, which the
 * selection matches to their floor; this snapshot can report one the probe's own didn't. This snapshot's coverage gaps
 * don't count, as in the gate's comparison; the probe's own, about the floors' packages, do.
 */
async function judgeUnlocked(
  base: Tree, lockfiles: ReadonlyArray<string>, unlocked: ReadonlyArray<NpmLockfile>, floors: ReadonlyArray<Floor>, settings: Settings, env: GateEnvironment,
): Promise<{ readonly recorded: ReadonlyArray<Finding>; readonly problems: ReadonlyArray<string> }> {
  if (unlocked.length === 0) return { recorded: [], problems: [] };
  const before = await readInventory(base, { lockfiles, gradleBuilds: [] });
  const after = { ...before, npm: before.npm.map((lock) => unlocked.find((fresh) => fresh.path === lock.path) ?? lock) };
  const [basePackages, packages] = [located(before), located(after)];
  const snapshot = await takeSnapshot([...basePackages, ...packages], snapshotOptions(settings.config, env, new ActionsGitHub(env.fetch, env.githubToken)));
  const isRecorded = (finding: Finding) => floors.some((floor) => floorFindings(floor, [finding]).length > 0);
  const findings = findingsOf(packages, snapshot);
  const others = findings.filter((finding) => !isRecorded(finding));
  const baseVersions = new Set(basePackages.map(versionKey));
  const onBase = (finding: Finding) => baseVersions.has(versionKey(finding));
  const failuresOf = (baseline: ReadonlyArray<Finding>, judged: ReadonlyArray<Finding>) =>
    comparisonVerdict(compareFindings(baseline, judged, replacedLocations(before.npm, after.npm)), settings.exceptions, snapshot, env.now().toISOString().slice(0, 10)).failures;
  const failures = [...failuresOf([], others.filter((finding) => !onBase(finding))), ...failuresOf(findingsOf(basePackages, snapshot), others.filter(onBase))];
  return { recorded: findings.filter(isRecorded), problems: failures.map((failure) => `npm without the lockfile: ${failure}`) };
}

/**
 * Resolves twice without the removed overrides. What's published reconciles the base's own lock: resolving from scratch
 * moved every direct dependency with a newer aged version in range, so verification refused the whole removal (it still
 * refuses any direct-version drift npm makes here). The resolution without a lock is only returned, to be judged: the
 * base's lock can hold a fixed copy npm wouldn't pick by itself (its `latest` tag on an affected version, say), and
 * without the floor the next resolution would bring the affected one back.
 */
async function resolveNpm(context: ToolRunContext, root: string, lock: string, run: RunProcess): Promise<NpmLockfile> {
  const dir = dirname(lock);
  const cwd = dir === "." ? root : join(root, dir);
  // A missing lock would let npm resolve from scratch, which is not what this proof publishes.
  await assertLocalFile(root, lock);
  if (!await present(join(root, lock))) throw new Error(`${lock}: floor removal needs the configured lockfile`);
  const committed = await readFile(join(root, lock), "utf8");
  // The other format would shadow (or be shadowed by) the configured lock, so it can't take part.
  const other = join(dir, basename(lock) === "npm-shrinkwrap.json" ? "package-lock.json" : "npm-shrinkwrap.json");
  await removeLocalFile(root, other);
  const npm = async (_dir: string, args: ReadonlyArray<string>) => runSandboxed(context.isolation, {
    workingCopy: { ...context.workingCopy, path: cwd }, command: ["npm", ...args],
  }, run);
  await requireNpmExcludes(npm, cwd, context.releaseAgeExclude, "trusted-package exclusions in a floor proof");
  const install = async (): Promise<void> => {
    const result = await npm(cwd, ["install", "--package-lock-only", "--ignore-scripts", "--audit=false", "--fund=false",
      `--min-release-age=${context.releaseAgeDays}`, ...context.releaseAgeExclude.map((name) => `--min-release-age-exclude=${name}`)]);
    if (result.code !== 0) throw new Error(`npm resolution without the floors failed: ${result.stderr.trim() || result.stdout.trim()}`);
  };
  await removeLocalFile(root, lock);
  await install();
  // Without a lock to update, npm writes this format whichever one is configured.
  const written = join(dir, "package-lock.json");
  await assertLocalFile(root, written);
  const unlocked: unknown = JSON.parse(await readFile(join(root, written), "utf8"));
  await removeLocalFile(root, written);
  await writeLocalFile(root, lock, committed);
  await install();
  // npm updates the lock it found in place, a shrinkwrap included.
  if (await present(join(root, other))) throw new Error(`npm wrote ${other} next to the configured ${lock}`);
  return { path: lock, packages: lockedPackages(unlocked), bundleProblems: bundleProblems(unlocked) };
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
