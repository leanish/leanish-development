/** Where bump-it moves versions, chosen with the gate's own code: see `bumpCandidates`. */
import { actionGaps } from "./actions-changes.ts";
import { hasAged } from "./age.ts";
import { type Config, isTrustedPackage } from "./config.ts";
import type { Located } from "./findings.ts";
import type { Floor } from "./floors.ts";
import { type GateEnvironment, type GradleInputs, inventoryProblems, readScanState, type ScanState, snapshotOptions, versionCatalogs } from "./gate.ts";
import { gradleSourceIndex } from "./gradle-sources.ts";
import { gradleLocation, pinnedAmong, strictPinNote, strictPins } from "./gradle.ts";
import { IdentityCheck } from "./identity-check.ts";
import { nodeRuntime, nodeTypeProblem, nodeTypeVersions } from "./node-runtime.ts";
import { directDependencies } from "./npm-lock.ts";
import type { NpmPeerPlanner } from "./npm-peers.ts";
import { NpmRegistry } from "./npm-registry.ts";
import { type PackageVersion, versionKey } from "./package-version.ts";
import { preparePeers } from "./peer-planning.ts";
import type { Snapshot } from "./snapshot.ts";
import { takeSnapshot } from "./take-snapshot.ts";
import type { Tree } from "./tree.ts";
import type { Ecosystem } from "./versions.ts";
import { compatibleLine, fixes, movesFrom, type VersionCatalog } from "./young-fixes.ts";

async function isAged(pkg: PackageVersion, catalog: VersionCatalog, config: Config, now: Date): Promise<boolean> {
  const published = await catalog.published(pkg);
  return hasAged(published, config.releaseAgeDays, now);
}

/** How many of a line's newest aged versions bump-it weighs: past them, it reports instead of digging further. */
export const BUMP_DEPTH = 10;

export interface BumpMove {
  readonly version: string;
  readonly line: string;
}

/** Where an npm dependency is declared, for editing it. */
export interface NpmDeclaration {
  readonly lockfile: string;
  /** The declaring workspace, `.` for the root. */
  readonly workspace: string;
  /** The key it's declared under: its name, or an `npm:` alias. */
  readonly declaredAs: string;
  /** The range as written. */
  readonly spec: string;
}

/** A dependency the repository declares directly, and where bump-it can move it. */
export interface BumpCandidate {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly from: string;
  /** npm: `lockfile#workspace`; Gradle: configuration ids; Actions: workflow files. */
  readonly locations: ReadonlyArray<string>;
  /** npm only: each declaration of this version, with the key and range to edit. */
  readonly declarations: ReadonlyArray<NpmDeclaration>;
  /** The highest acceptable version in `from`'s own line (minors and patches go together in one PR). */
  readonly minor: BumpMove | undefined;
  /** The highest acceptable version of the highest newer line that has one (each major is a PR of its own). */
  readonly major: BumpMove | undefined;
  /**
   * What kept versions out: a line whose weighed versions all add an advisory, an identity break, a registry that can't
   * list, a publisher identity that can't be decided (then no move at all).
   */
  readonly problems: ReadonlyArray<string>;
  /**
   * Set when an error kept this dependency's publisher identity from being decided: the problem saying so (also among
   * `problems`). No move is proposed, and it's a check that failed, to report as a failure.
   */
  readonly undecided?: string;
}

export interface BumpCandidates {
  readonly bumps: ReadonlyArray<BumpCandidate>;
  readonly npmPeers?: NpmPeerPlanner;
  /** As in `SecurityCandidates`: the inventory isn't whole, so neither is this list. */
  readonly incomplete: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  readonly osvScannerVersion: string;
  /** Snapshot reconciliation decisions and declared dependencies without supported declarations in their build sources. */
  readonly notes: ReadonlyArray<string>;
}

interface Direct extends Located {
  readonly declarations: ReadonlyArray<NpmDeclaration>;
}

/** One line of one dependency, still to judge: its newest aged versions, newest first. */
interface Pending {
  readonly pkg: Direct;
  readonly line: string;
  readonly versions: ReadonlyArray<string>;
}

/**
 * Where bump-it can move each directly declared dependency: in its own line,
 * and in the highest newer line that has an acceptable version (lines are
 * tried from the highest down), the highest version at least `releaseAgeDays`
 * old (trusted packages skip the wait) that adds no advisory group, no malware
 * and, on npm, no publisher identity break (one that can't be decided leaves
 * the dependency without moves, as a problem). Each round of lines is judged on
 * one snapshot of the current versions and every version weighed in it.
 * Direct means: npm dependencies the root and the workspaces of every checked
 * lockfile declare (aliases included); Gradle dependencies declared with a
 * version, recorded floors aside (bump-it doesn't raise floors); and every
 * `uses:` pinned to a release. Gradle transitives are never bumped. Node API
 * types are capped at the lowest declared runtime major; unreadable runtime
 * metadata permits only moves within the current type major.
 */
export async function bumpCandidates(head: Tree, env: GateEnvironment, gradle: GradleInputs = {}): Promise<BumpCandidates> {
  const state = await readScanState(head, env, gradle);
  const { config, floors, exceptions } = state.settings;
  const now = env.now();
  const today = now.toISOString().slice(0, 10);
  const { direct, notes } = await directOf(head, state, floors);
  const registry = new NpmRegistry(env.fetch);
  const catalogs = versionCatalogs(config, env, state.github, registry);
  const identity = new IdentityCheck(registry, state.inventory.npm, exceptions, today);

  const problems = new Map<string, string[]>(direct.map((pkg) => [versionKey(pkg), []]));
  const minors = new Map<string, BumpMove>();
  const majors = new Map<string, BumpMove>();
  // Higher lines still to try per dependency, highest first.
  const higherLines = new Map<string, string[]>();
  const newerOf = new Map<string, ReadonlyArray<string>>();
  // Dependencies whose publisher identity couldn't be decided, with the problem saying so: no move for them.
  const undecided = new Map<string, string>();
  let round: Pending[] = [];
  for (const pkg of direct) {
    const listed = await catalogs[pkg.ecosystem].versions(pkg);
    if (listed === undefined) {
      problems.get(versionKey(pkg))!.push(`the registry doesn't list ${pkg.name}'s versions completely`);
      continue;
    }
    const allowed = pkg.ecosystem === "npm" && pkg.name === "@types/node"
      ? await nodeVersionsFor(head, pkg, listed, problems.get(versionKey(pkg))!) : listed;
    const newer = movesFrom(pkg, pkg.version, allowed);
    newerOf.set(versionKey(pkg), newer);
    problems.get(versionKey(pkg))!.push(...(await untrustedActionReleases(pkg, newer, catalogs[pkg.ecosystem], config)));
    const line = (version: string) => compatibleLine(config, pkg, version);
    const own = line(pkg.version);
    higherLines.set(versionKey(pkg), [...new Set(newer.map(line).filter((candidate) => candidate !== own))].reverse());
    round.push(...(await pending(pkg, own, newer, catalogs[pkg.ecosystem], config, now)));
    round.push(...(await nextHigherLine(pkg, higherLines.get(versionKey(pkg))!, newer, catalogs[pkg.ecosystem], config, now)));
  }

  const snapshots: Snapshot[] = [];
  while (round.length > 0) {
    const snapshot = await takeSnapshot(
      [...new Map(round.map(({ pkg }) => [versionKey(pkg), pkg])).values()],
      snapshotOptions(config, env, state.github),
      round.flatMap(({ pkg, versions }) => versions.map((version) => ({ ...pkg, version }))),
    );
    snapshots.push(snapshot);
    const next: Pending[] = [];
    for (const { pkg, line, versions } of round) {
      const key = versionKey(pkg);
      if (undecided.has(key)) continue;
      const ownLine = line === compatibleLine(config, pkg, pkg.version);
      let accepted: string | undefined;
      for (const version of versions) {
        if (!fixes(snapshot, pkg, pkg.version, [], version)) continue;
        let breaks: string[];
        try {
          breaks = await identity.problems(pkg, version);
        } catch (error) {
          // An identity check that fails (a provenance the registry won't serve, say) is the dependency's problem, not
          // the run's: it gets no move at all, in any line, and no failed read counts as an acceptable version.
          const problem = `${pkg.name}@${version}'s publisher identity can't be decided, so no move is proposed: ${error instanceof Error ? error.message : String(error)}`;
          undecided.set(key, problem);
          problems.get(key)!.push(problem);
          break;
        }
        if (breaks.length > 0) {
          problems.get(key)!.push(...breaks);
          continue;
        }
        accepted = version;
        break;
      }
      if (undecided.has(key)) {
        minors.delete(key);
        majors.delete(key);
        continue;
      }
      if (accepted !== undefined) {
        (ownLine ? minors : majors).set(key, { version: accepted, line });
        continue;
      }
      problems.get(key)!.push(`each of the ${versions.length} newest versions of line ${line} old enough adds an advisory, is malicious or breaks identity`);
      if (ownLine) continue;
      // This major line has nothing acceptable: try the next one down.
      next.push(...(await nextHigherLine(pkg, higherLines.get(key)!, newerOf.get(key)!, catalogs[pkg.ecosystem], config, now)));
    }
    round = next;
  }

  const bumps: BumpCandidate[] = direct.map((pkg) => ({
    ecosystem: pkg.ecosystem,
    name: pkg.name,
    from: pkg.version,
    locations: pkg.locations,
    declarations: pkg.declarations,
    minor: minors.get(versionKey(pkg)),
    major: majors.get(versionKey(pkg)),
    problems: problems.get(versionKey(pkg))!,
    ...(undecided.has(versionKey(pkg)) ? { undecided: undecided.get(versionKey(pkg))! } : {}),
  }));
  const selected = bumps.flatMap((bump) => [bump.minor, bump.major].flatMap((move) =>
    move === undefined ? [] : [{ ecosystem: bump.ecosystem, name: bump.name, version: move.version }]));
  const peers = await preparePeers(head, state, registry, catalogs.npm, selected, identity, now);
  const peerSnapshot = peers.bases.length === 0 ? undefined : await takeSnapshot(peers.bases, snapshotOptions(config, env, state.github), peers.candidates);
  return {
    bumps,
    npmPeers: peerSnapshot === undefined ? undefined : { resolve: (moves) => peers.resolve(moves, peerSnapshot) },
    incomplete: inventoryProblems(state.inventory, config),
    gaps: [...state.snapshot.gaps, ...snapshots.flatMap((snapshot) => snapshot.gaps), ...(peerSnapshot?.gaps ?? []), ...actionGaps(state.inventory.actions, state.resolutions)],
    osvScannerVersion: state.osvScannerVersion,
    notes: [...new Set([...notes, ...state.snapshot.notes, ...snapshots.flatMap((snapshot) => snapshot.notes), ...(peerSnapshot?.notes ?? [])])],
  };
}

/**
 * A note naming an action's newer releases that have no trusted age (only immutable releases have one), which the
 * bump skips: without it they'd just never be picked, with nothing saying why.
 */
export async function untrustedActionReleases(pkg: Direct, newer: ReadonlyArray<string>, catalog: VersionCatalog, config: Config): Promise<string[]> {
  if (pkg.ecosystem !== "GitHub Actions" || isTrustedPackage(config.trustedPackages, pkg)) return [];
  const undated: string[] = [];
  for (const version of newer) {
    if (await catalog.published({ ...pkg, version }) === undefined) undated.push(version);
  }
  if (undated.length === 0) return [];
  return [`${pkg.name} ${undated.join(", ")}: no immutable GitHub release, so the age can't be trusted and the tools don't pick it; update it by hand, or wait for immutable releases`];
}

async function nodeVersionsFor(head: Tree, pkg: Direct, listed: ReadonlyArray<string>, problems: string[]): Promise<ReadonlyArray<string>> {
  const runtime = await nodeRuntime(head, pkg.declarations);
  const allowed = nodeTypeVersions(pkg.version, listed, runtime);
  if (runtime.major === undefined || allowed.length !== listed.length) problems.push(nodeTypeProblem(runtime));
  return allowed;
}

/** The highest of `lines` (consumed from the front) with a version old enough to weigh, or none left. */
async function nextHigherLine(
  pkg: Direct,
  lines: string[],
  newer: ReadonlyArray<string>,
  catalog: VersionCatalog,
  config: Config,
  now: Date,
): Promise<Pending[]> {
  for (let line = lines.shift(); line !== undefined; line = lines.shift()) {
    const found = await pending(pkg, line, newer, catalog, config, now);
    if (found.length > 0) return found;
  }
  return [];
}

/** `line`'s newest versions old enough to weigh (none when it has no newer version or none is old enough). */
async function pending(
  pkg: Direct,
  line: string,
  newer: ReadonlyArray<string>,
  catalog: VersionCatalog,
  config: Config,
  now: Date,
): Promise<Pending[]> {
  const inLine = newer.filter((version) => compatibleLine(config, pkg, version) === line).reverse();
  if (inLine.length === 0) return [];
  const versions = await newestAged(pkg, inLine, catalog, config, now);
  return versions.length === 0 ? [] : [{ pkg, line, versions }];
}

/** Up to `BUMP_DEPTH` versions of `newestFirst` old enough (trusted packages: any age), newest first. */
async function newestAged(
  pkg: PackageVersion,
  newestFirst: ReadonlyArray<string>,
  catalog: VersionCatalog,
  config: Config,
  now: Date,
): Promise<string[]> {
  if (isTrustedPackage(config.trustedPackages, pkg)) return newestFirst.slice(0, BUMP_DEPTH);
  const aged: string[] = [];
  for (const version of newestFirst) {
    if (aged.length === BUMP_DEPTH) break;
    if (await isAged({ ...pkg, version }, catalog, config, now)) aged.push(version);
  }
  return aged;
}

/**
 * The directly declared dependencies of the scanned tree, one per version, with where each is declared, sorted. A
 * Gradle dependency counts only when the repository's Gradle sources name it (see `gradleSourceIndex`): plugins add
 * dependencies too, and a bump needs a declaration to move. A coordinate pinned with `strictly(...)` (declared or as a
 * constraint) in any configuration that declares it isn't moved at all, in any configuration: the pin is the owner's.
 * The rest are listed in `notes`.
 */
async function directOf(head: Tree, state: ScanState, floors: ReadonlyArray<Floor>): Promise<{ direct: Direct[]; notes: string[] }> {
  const byVersion = new Map<string, { pkg: PackageVersion; locations: Set<string>; declarations: NpmDeclaration[] }>();
  const add = (pkg: PackageVersion, location: string, declaration?: NpmDeclaration) => {
    const entry = byVersion.get(versionKey(pkg)) ?? { pkg, locations: new Set<string>(), declarations: [] };
    entry.locations.add(location);
    if (declaration !== undefined) entry.declarations.push(declaration);
    byVersion.set(versionKey(pkg), entry);
  };
  for (const lockfile of state.inventory.npm) {
    const text = await head.read(lockfile.path);
    if (text === undefined) throw new Error(`${lockfile.path} disappeared while reading it`);
    for (const dependency of directDependencies(JSON.parse(text))) {
      const workspace = dependency.workspace || ".";
      add({ ecosystem: "npm", name: dependency.name, version: dependency.version }, `${lockfile.path}#${workspace}`, {
        lockfile: lockfile.path,
        workspace,
        declaredAs: dependency.declaredAs,
        spec: dependency.spec,
      });
    }
  }
  const floored = new Set(floors.filter((floor) => floor.ecosystem === "Maven").map((floor) => `${floor.package}@${floor.version}`));
  const builds = state.inventory.gradle?.builds ?? [];
  const sources = builds.length === 0 ? undefined : await gradleSourceIndex(head);
  const unnamed = new Map<string, Set<string>>();
  const declaredIn = new Map<string, Set<string>>();
  for (const build of builds) {
    for (const configuration of build.configurations) {
      for (const declared of configuration.declared) {
        const name = `${declared.group}:${declared.name}`;
        declaredIn.set(name, (declaredIn.get(name) ?? new Set()).add(gradleLocation(build.build, configuration.id)));
      }
    }
  }
  const allPins = strictPins(state.inventory.gradle);
  const pins = new Map([...declaredIn].map(([name, locations]) => [name, pinnedAmong(allPins, name, locations)] as const).filter(([, pinned]) => pinned.length > 0));
  for (const build of builds) {
    for (const configuration of build.configurations) {
      for (const declared of configuration.declared) {
        if (declared.version === undefined) continue;
        const name = `${declared.group}:${declared.name}`;
        if (floored.has(`${name}@${declared.version}`) || pins.has(name)) continue;
        const location = gradleLocation(build.build, configuration.id);
        if (!sources!.named(declared.group, declared.name)) {
          const key = `${name}@${declared.version}`;
          unnamed.set(key, (unnamed.get(key) ?? new Set()).add(location));
          continue;
        }
        add({ ecosystem: "Maven", name, version: declared.version }, location);
      }
    }
  }
  const notes = [
    ...[...unnamed.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, locations]) =>
      `${key}: not named in the repository's Gradle sources (${[...locations].sort().join(", ")}), so it isn't moved automatically; a plugin may add it, or it uses notation bump-it doesn't read`),
    ...[...pins.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, locations]) => strictPinNote(name, locations)),
  ];
  for (const pkg of state.packages.filter((located) => located.ecosystem === "GitHub Actions")) {
    for (const location of pkg.locations) add(pkg, location);
  }
  const direct = [...byVersion.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, { pkg, locations, declarations }]) => ({ ...pkg, locations: [...locations].sort(), declarations }));
  return { direct, notes };
}
