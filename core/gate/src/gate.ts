/**
 * The two runs of the gate:
 *   - `compare` (a pull request): base and head inventories, one advisory
 *     snapshot for both, and the checks on what head adds or changes;
 *   - `scan` (the default branch, on push and daily): every finding in one
 *     tree fails unless excepted (one only its own repository reports warns).
 * Config and exceptions come from head: they're part of what would land.
 * Gradle inventories come in as data, made by whoever ran the build; actions
 * are read from the workflows and resolved with GitHub.
 */
import { posix } from "node:path";

import { type Config, DEFAULT_CONFIG, parseConfig } from "./config.ts";
import { type Exceptions, NO_EXCEPTIONS, parseExceptions } from "./exceptions.ts";
import { compareFindings, findingsOf, type Finding, type Located } from "./findings.ts";
import { checkFloors, type Floor, FLOORS_PATH, parseFloors } from "./floors.ts";
import { type GradleInventory, gradleResolutionProblems } from "./gradle.ts";
import type { Fetch } from "./http.ts";
import type { RepositoryAdvisoryCache } from "./repository-advisories.ts";
import { buildPath, hasGradleBuild, type Inventory, isEmpty, located, readInventory, type Sources, sourcesOf } from "./inventory.ts";
import { ActionsCatalog, actionChanges, actionGaps, actionsLocated, resolveUses } from "./actions-changes.ts";
import type { Resolution } from "./actions-inventory.ts";
import { ActionsGitHub } from "./actions-github.ts";
import { MavenCatalog, NpmCatalog } from "./catalogs.ts";
import { MavenDates, mavenChanges } from "./maven-changes.ts";
import { npmChanges } from "./npm-changes.ts";
import { sourceProblems } from "./npm-lock.ts";
import { NpmRegistry } from "./npm-registry.ts";
import { osvScannerVersion } from "./osv-scanner.ts";
import { versionKey } from "./package-version.ts";
import type { CooldownEvaluation } from "./cooldown.ts";
import { comparisonVerdict, scanVerdict } from "./policy.ts";
import type { RunProcess } from "./process.ts";
import type { ChangedVersion } from "./release-age.ts";
import { BundleReader, type FetchArchive } from "./npm-bundles.ts";
import type { Snapshot } from "./snapshot.ts";
import { type SnapshotOptions, takeSnapshot } from "./take-snapshot.ts";
import type { Tree } from "./tree.ts";
import type { Ecosystem } from "./versions.ts";
import type { VersionCatalog } from "./young-fixes.ts";
import { reviewYoungVersions } from "./young-versions.ts";

export const CONFIG_PATH = ".github/supply-chain.json";
export const EXCEPTIONS_PATH = ".github/supply-chain-exceptions.json";

export interface GateEnvironment {
  readonly run: RunProcess;
  readonly fetch: Fetch;
  readonly now: () => Date;
  /** The `osv-scanner` binary. */
  readonly osvScanner: string;
  readonly githubToken: string | undefined;
  /** Opt-in for local-tool snapshots; the CI CLI leaves this absent and fetches fresh. */
  readonly repositoryAdvisoryCache?: RepositoryAdvisoryCache;
  /** Registry archive downloads (`npm-bundles.ts`); plain `fetch` refusing redirects when absent. */
  readonly fetchArchive?: FetchArchive;
  /** One archive reader for a whole run, so its cache and download budget span every stage; a fresh one when absent. */
  readonly bundles?: BundleReader;
}

export interface GateOutcome {
  readonly failures: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  readonly osvScannerVersion: string;
  readonly configText: string | undefined;
}

/** Head findings from the same snapshot that judged the comparison, including inherited and excepted ones. */
export interface CompareOutcome extends GateOutcome {
  readonly headFindings: ReadonlyArray<Finding>;
  readonly cooldown: CooldownEvaluation;
  /** The canonical id of an advisory's alias group, in the comparison's snapshot. */
  readonly group: (id: string) => string;
}

export interface Settings {
  readonly config: Config;
  readonly configText: string | undefined;
  readonly exceptions: Exceptions;
  readonly floors: ReadonlyArray<Floor>;
}

export async function readSettings(head: Tree): Promise<Settings> {
  const configText = await head.read(CONFIG_PATH);
  const exceptionsText = await head.read(EXCEPTIONS_PATH);
  const floorsText = await head.read(FLOORS_PATH);
  return {
    config: configText === undefined ? DEFAULT_CONFIG : parseConfig(parseJson(configText, CONFIG_PATH)),
    configText,
    exceptions: exceptionsText === undefined ? NO_EXCEPTIONS : parseExceptions(parseJson(exceptionsText, EXCEPTIONS_PATH)),
    floors: floorsText === undefined ? [] : parseFloors(parseJson(floorsText, FLOORS_PATH)),
  };
}

/** What head has to inventory under its own settings: the CLI uses it to know which Gradle builds to run. */
export async function treeSources(head: Tree): Promise<Sources> {
  return sourcesOf(head, (await readSettings(head)).config);
}

/**
 * What base has, under base's own settings. A base config that doesn't parse
 * (the PR may be fixing it) falls back to the defaults, so it can't block the
 * comparison; base lockfiles are read as listed by either side, missing ones
 * as empty.
 */
export async function baseSources(base: Tree, head: Sources): Promise<Sources> {
  const own = await lenientSources(base);
  return { lockfiles: [...new Set([...head.lockfiles, ...own.lockfiles])], gradleBuilds: own.gradleBuilds };
}

/** Baseline and Gradle-only sources: defaults for unreadable settings, shadowed locks and no sources allowed. */
export async function lenientSources(tree: Tree): Promise<Sources> {
  let config: Config;
  try {
    config = (await readSettings(tree)).config;
  } catch {
    config = DEFAULT_CONFIG;
  }
  return sourcesOf(tree, config, { allowShadowedLockfiles: true });
}

function parseJson(text: string, path: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} isn't JSON`);
  }
}

/** Every version each ecosystem's registry lists, and when each was published. */
export function versionCatalogs(
  config: Config,
  env: GateEnvironment,
  github: ActionsGitHub,
  registry: NpmRegistry = new NpmRegistry(env.fetch),
): Readonly<Record<Ecosystem, VersionCatalog>> {
  const dates = new MavenDates(env.fetch, config.maven.repositories);
  return {
    npm: new NpmCatalog(registry),
    Maven: new MavenCatalog(env.fetch, config.maven.repositories, dates),
    "GitHub Actions": new ActionsCatalog(github),
  };
}

export function snapshotOptions(config: Config, env: GateEnvironment, actions: ActionsGitHub): SnapshotOptions {
  return {
    osv: { binary: env.osvScanner, run: env.run },
    sourceRepos: { fetch: env.fetch, overrides: config.repositories, mavenRepositories: config.maven.repositories },
    repositoryAdvisories: { fetch: env.fetch, token: env.githubToken, cache: env.repositoryAdvisoryCache },
    actions,
    now: env.now,
  };
}

export interface GradleInputs {
  readonly base?: GradleInventory | undefined;
  readonly head?: GradleInventory | undefined;
}

/** Base's config is read only to explain policy changes; head still judges the comparison. */
async function agePolicyNotes(base: Tree, config: Config, configText: string | undefined): Promise<ReadonlyArray<string>> {
  try {
    const beforeText = await base.read(CONFIG_PATH);
    const before = beforeText === undefined ? DEFAULT_CONFIG : parseConfig(parseJson(beforeText, CONFIG_PATH));
    const trust = (policy: Config) => JSON.stringify([
      policy.trustedPackages.npmScopes,
      policy.trustedPackages.mavenGroups,
      policy.trustedPackages.pluginIdPrefixes,
      policy.trustedPackages.actionOwners.map((owner) => owner.toLowerCase()),
    ].map((values) => [...new Set(values)].sort()));
    // Maven uses the first repository with the POM; npm's allowed registries are a set.
    const sources = (policy: Config) => JSON.stringify([policy.maven.repositories, [...new Set(policy.npm.registries)].sort()]);
    if (before.releaseAgeDays === config.releaseAgeDays && trust(before) === trust(config)
      && sources(before) === sources(config)
      && !(beforeText !== undefined && configText === undefined)) return [];
    return ["This PR changes the release-age, trust or source policy in .github/supply-chain.json; head's policy applies to this comparison."];
  } catch {
    return ["The comparison couldn't tell whether the release-age, trust or source policy changed because base's .github/supply-chain.json couldn't be read or parsed; head's policy applies."];
  }
}

interface CheckedSide {
  readonly tree: Tree;
  readonly inventory: Inventory;
}

interface ChecksLess {
  readonly warnings: ReadonlyArray<string>;
  /** The versions (`versionKey`) in what head still has and no longer checks: not finding one there doesn't mean it's gone. */
  readonly unread: ReadonlySet<string>;
}

/**
 * What base checked, head still has and head no longer checks, and the resolution failures head newly allows.
 * It only informs: what it can't read becomes a warning too, never an error.
 */
async function checksLess(base: CheckedSide, head: CheckedSide, config: Config): Promise<ChecksLess> {
  const builds: string[] = [];
  const npm: string[] = [];
  const ignored: string[] = [];
  const unknown: string[] = [];
  // Each on its own: one that can't be read doesn't hide the others.
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (err) {
      unknown.push((err as Error).message);
    }
  };
  // From the inventories, not the lists: they include the nested builds Gradle reached.
  const headBuilds = new Set(head.inventory.gradle?.builds.map(({ build }) => buildPath(build)));
  for (const { build } of base.inventory.gradle?.builds ?? []) {
    await attempt(async () => {
      if (!headBuilds.has(buildPath(build)) && await hasGradleBuild(head.tree, build)) builds.push(build);
    });
  }
  await attempt(async () => {
    // All of base's settings: if any doesn't parse, its inventory was made with the defaults (`lenientSources`).
    const { config: before } = await readSettings(base.tree).catch((err: Error) => {
      throw new Error(`whether it adds to gradle.ignoreConfigurations, because of base's settings: ${err.message}`);
    });
    ignored.push(...config.gradle.ignoreConfigurations.filter((entry) => !before.gradle.ignoreConfigurations.includes(entry)));
  });
  await attempt(async () => {
    // Not from base's inventory: it also has head's lockfiles, read as empty when base lacks them.
    const { lockfiles } = await lenientSources(base.tree);
    const headLockfiles = new Set(head.inventory.npm.map(({ path }) => posix.normalize(path)));
    for (const path of lockfiles.filter((file) => !headLockfiles.has(posix.normalize(file)))) {
      await attempt(async () => {
        if (await base.tree.read(path) !== undefined && await head.tree.read(path) !== undefined) npm.push(posix.normalize(path));
      });
    }
  });
  const dropped = [...builds.map((build) => `Gradle build ${JSON.stringify(build)}`), ...npm.map((path) => `npm lockfile ${JSON.stringify(path)}`)];
  const warnings = [
    ...(dropped.length === 0 ? [] : [`This PR makes the gate stop checking what base checked and head still has: ${dropped.sort().join(", ")}.`]),
    ...(ignored.length === 0 ? [] : [`This PR adds to gradle.ignoreConfigurations in ${CONFIG_PATH}: ${ignored.sort().map((entry) => JSON.stringify(entry)).join(", ")}. A failure to resolve there no longer fails the check.`]),
    ...(unknown.length === 0 ? [] : [`The comparison couldn't tell everything this PR makes the gate stop checking: ${unknown.join("; ")}`]),
  ];
  const unread = located({
    ...base.inventory,
    npm: base.inventory.npm.filter(({ path }) => npm.includes(posix.normalize(path))),
    gradle: base.inventory.gradle && { ...base.inventory.gradle, builds: base.inventory.gradle.builds.filter(({ build }) => builds.includes(build)) },
  });
  return { warnings, unread: new Set(unread.map(versionKey)) };
}

export async function runCompare(base: Tree, head: Tree, env: GateEnvironment, gradle: GradleInputs = {}): Promise<CompareOutcome> {
  const version = await osvScannerVersion({ binary: env.osvScanner, run: env.run });
  const { config, configText, exceptions, floors } = await readSettings(head);
  const sources = await sourcesOf(head, config);
  const headInventory = await readInventory(head, sources, { gradle: gradle.head });
  if (isEmpty(headInventory)) throw new Error(`${head.id} has no lockfile, Gradle build or workflow for the gate to check`);
  const baseInventory = await readInventory(base, await baseSources(base, sources), { missingLockfilesAreEmpty: true, gradle: gradle.base });
  const github = new ActionsGitHub(env.fetch, env.githubToken);
  const resolutions = await resolveUses([baseInventory.actions, headInventory.actions], github);
  const baseLocated = [...located(baseInventory), ...actionsLocated(baseInventory.actions, resolutions)];
  const headLocated = [...located(headInventory), ...actionsLocated(headInventory.actions, resolutions)];
  const now = env.now();
  const today = now.toISOString().slice(0, 10);

  // What head adds or changes, with publish times, before the snapshot: young versions' candidates join it.
  const registry = new NpmRegistry(env.fetch);
  const dates = new MavenDates(env.fetch, config.maven.repositories);
  const catalogs = versionCatalogs(config, env, github, registry);
  const problems: string[] = [
    ...bundleFailures(headInventory),
    ...resolutionFailures(baseInventory, config, "base"),
    ...resolutionFailures(headInventory, config, undefined),
  ];
  const changes: ChangedVersion[] = [];
  const trustedRoots: ChangedVersion[] = [];
  for (const lockfile of headInventory.npm) {
    const before = baseInventory.npm.find((candidate) => candidate.path === lockfile.path)?.packages ?? [];
    const npm = await npmChanges(before, lockfile.packages, { registry, exceptions, config, now });
    problems.push(...npm.problems.map((problem) => prefixed(headInventory, lockfile.path, problem)));
    changes.push(...npm.changes);
    trustedRoots.push(...npm.trustedChanges);
  }
  const maven = await mavenChanges(baseLocated, headLocated, { config, dates });
  problems.push(...maven.problems);
  changes.push(...maven.changes);
  const actions = await actionChanges(baseInventory.actions, headInventory.actions, resolutions, github, config);
  problems.push(...actions.problems);
  changes.push(...actions.changes);
  // The young versions' snapshot covers every package too: the findings below are read from it.
  const youngVersions = await reviewYoungVersions({
    base, head, baseInventory, headInventory, packages: [...baseLocated, ...headLocated], changes: mergeChanges(changes), trustedRoots,
    config, exceptions, now, catalogs, registry, reader: bundleReader(env),
    scan: (packages, candidates) => takeSnapshot(packages, snapshotOptions(config, env, github), candidates),
  });
  const snapshot = youngVersions.snapshot;
  problems.push(...youngVersions.problems);
  const headFindings = findingsOf(headLocated, snapshot);
  const comparison = compareFindings(findingsOf(baseLocated, snapshot), headFindings);
  const less = await checksLess({ tree: base, inventory: baseInventory }, { tree: head, inventory: headInventory }, config);
  const verdict = comparisonVerdict(comparison, exceptions, snapshot, today, less.unread);
  const floorCheck = await checkFloors(floors, headInventory, head);
  return {
    headFindings,
    cooldown: { evaluated: true, releaseAgeDays: config.releaseAgeDays, held: [...youngVersions.held] },
    failures: [...verdict.failures, ...problems, ...floorCheck.failures],
    // First: GitHub shows only a step's first annotations.
    warnings: [...less.warnings, ...verdict.warnings],
    notes: [...new Set([...verdict.notes, ...snapshot.notes, ...floorCheck.notes, ...youngVersions.notes, ...await agePolicyNotes(base, config, configText)])],
    gaps: [...snapshot.gaps, ...actions.gaps],
    osvScannerVersion: version,
    configText,
    group: (id) => snapshot.group(id),
  };
}

/** The run's archive reader, or a fresh one. */
export function bundleReader(env: GateEnvironment): BundleReader {
  return env.bundles ?? new BundleReader(env.fetchArchive);
}

/** One entry per version, with every version it replaces in any lockfile. */
function mergeChanges(changes: ReadonlyArray<ChangedVersion>): ChangedVersion[] {
  const merged = new Map<string, ChangedVersion>();
  for (const change of changes) {
    const key = versionKey(change.pkg);
    const earlier = merged.get(key);
    merged.set(key, earlier === undefined ? change : { ...earlier, replaced: [...new Set([...earlier.replaced, ...change.replaced])] });
  }
  return [...merged.values()];
}

/** What a scan reads before judging: one tree's settings and inventory, every located version, one snapshot over them. */
export interface ScanState {
  readonly settings: Settings;
  readonly inventory: Inventory;
  readonly resolutions: ReadonlyMap<string, Resolution>;
  readonly packages: ReadonlyArray<Located>;
  readonly github: ActionsGitHub;
  readonly snapshot: Snapshot;
  readonly osvScannerVersion: string;
}

export async function readScanState(head: Tree, env: GateEnvironment, gradle: GradleInputs = {}): Promise<ScanState> {
  const version = await osvScannerVersion({ binary: env.osvScanner, run: env.run });
  const settings = await readSettings(head);
  const sources = await sourcesOf(head, settings.config);
  const inventory = await readInventory(head, sources, { gradle: gradle.head });
  if (isEmpty(inventory)) throw new Error(`${head.id} has no lockfile, Gradle build or workflow for the gate to check`);
  const github = new ActionsGitHub(env.fetch, env.githubToken);
  const resolutions = await resolveUses([inventory.actions], github);
  const packages = [...located(inventory), ...actionsLocated(inventory.actions, resolutions)];
  const snapshot = await takeSnapshot(packages, snapshotOptions(settings.config, env, github));
  return { settings, inventory, resolutions, packages, github, snapshot, osvScannerVersion: version };
}

export async function runScan(head: Tree, env: GateEnvironment, gradle: GradleInputs = {}): Promise<GateOutcome> {
  const { settings, inventory, resolutions, packages, snapshot, osvScannerVersion: version } = await readScanState(head, env, gradle);
  const { config, configText, exceptions, floors } = settings;
  const verdict = scanVerdict(findingsOf(packages, snapshot), exceptions, snapshot, env.now().toISOString().slice(0, 10));
  const npmSources = inventory.npm.flatMap((lockfile) =>
    sourceProblems(lockfile.packages, config.npm.registries).map((problem) => prefixed(inventory, lockfile.path, problem)),
  );
  const floorCheck = await checkFloors(floors, inventory, head);
  return {
    failures: [...verdict.failures, ...bundleFailures(inventory), ...npmSources, ...resolutionFailures(inventory, config, undefined), ...floorCheck.failures],
    warnings: verdict.warnings,
    notes: [...verdict.notes, ...snapshot.notes, ...floorCheck.notes],
    gaps: [...snapshot.gaps, ...actionGaps(inventory.actions, resolutions)],
    osvScannerVersion: version,
    configText,
  };
}

/** What makes an inventory incomplete: bundles its lockfiles don't record, and configurations that didn't resolve. */
export function inventoryProblems(inventory: Inventory, config: Config): string[] {
  return [...bundleFailures(inventory), ...resolutionFailures(inventory, config, undefined)];
}

function bundleFailures(inventory: Inventory): string[] {
  return inventory.npm.flatMap((lockfile) => lockfile.bundleProblems.map((problem) => prefixed(inventory, lockfile.path, problem)));
}

/** A configuration that didn't resolve leaves a hole in that side's inventory, so the verdict can't stand. */
function resolutionFailures(inventory: Inventory, config: Config, side: string | undefined): string[] {
  if (inventory.gradle === undefined) return [];
  return gradleResolutionProblems(inventory.gradle, config.gradle.ignoreConfigurations).map((problem) =>
    side === undefined ? problem : `${side}: ${problem}`,
  );
}

/** Names the lockfile when there's more than one. */
function prefixed(inventory: Inventory, lockfile: string, problem: string): string {
  return inventory.npm.length > 1 ? `${lockfile}: ${problem}` : problem;
}
