/**
 * Security fixes for failing bundled npm copies: a bundled copy can't move on
 * its own, so its failing advisories become the targets of a move of its
 * carrier (the nearest locked ancestor that isn't bundled itself), chosen by
 * the carrier rule (`carrier-fixes.ts`). Every carrier version is one fix,
 * whatever lockfiles and paths hold it: it carries the targets of every
 * failing copy its bundle ships, plus its own advisories when it has failing
 * ones too, and its bundle is read from its locked archive and must match
 * what each lockfile records.
 */
import { type CarriedTarget, chooseCarrier, registryIntegrity } from "./carrier-fixes.ts";
import { type Config, isTrustedPackage } from "./config.ts";
import type { Excuses } from "./exceptions.ts";
import type { ExcusesAge } from "./release-age.ts";
import type { Finding } from "./findings.ts";
import { type NpmLockfile, npmLocation } from "./inventory.ts";
import { type BundleReader, bundleMismatches } from "./npm-bundles.ts";
import { changedPackages, type LockedPackage, replacedArtifacts } from "./npm-lock.ts";
import type { NpmRegistry } from "./npm-registry.ts";
import { type PackageVersion, versionKey } from "./package-version.ts";
import type { Snapshot } from "./snapshot.ts";
import { candidateVersions, compatibleLine, exceptedGroups, exceptedNote, fixes, movesFrom, type VersionCatalog, type Veto, vetoFields, vetoNote, youngFixProblem } from "./young-fixes.ts";

/** A bundled package a carrier move replaces. */
export interface CarriedPackage {
  readonly name: string;
  /** Its failing versions in the current bundle. */
  readonly from: ReadonlyArray<string>;
  /** Where those copies are (gate locations). */
  readonly locations: ReadonlyArray<string>;
  /** The advisory groups the move removes from it. */
  readonly advisories: ReadonlyArray<string>;
  /** The versions of it the chosen carrier version ships; empty when it ships none. Empty before a choice. */
  readonly to: ReadonlyArray<string>;
}

/** One carrier version with failing bundled copies, gathered from its bundled copies' findings. */
export interface CarrierGroup {
  readonly name: string;
  readonly version: string;
  /** Each lockfile copy of it: its lockfile and key. */
  readonly copies: Array<{ readonly lockfile: NpmLockfile; readonly copy: LockedPackage }>;
  readonly carried: Map<string, { versions: Set<string>; locations: Set<string>; advisories: Set<string> }>;
  malicious: boolean;
  readonly severities: Array<string | undefined>;
}

/** Each gate location of an npm copy, with its lockfile. */
export function npmCopies(lockfiles: ReadonlyArray<NpmLockfile>): Map<string, { readonly lockfile: NpmLockfile; readonly copy: LockedPackage }> {
  const copies = new Map<string, { lockfile: NpmLockfile; copy: LockedPackage }>();
  for (const lockfile of lockfiles) for (const copy of lockfile.packages) copies.set(npmLocation(lockfile.path, copy.path), { lockfile, copy });
  return copies;
}

/** The copy whose tarball ships a bundled one: its nearest ancestor that isn't bundled. */
export function carrierOf(lockfile: NpmLockfile, path: string): LockedPackage {
  let current = path;
  for (;;) {
    const cut = current.lastIndexOf("/node_modules/");
    const parent = cut === -1 ? undefined : lockfile.packages.find((pkg) => pkg.path === current.slice(0, cut));
    if (parent === undefined) throw new Error(`${lockfile.path}: no locked package ships the bundled ${path}`);
    if (!parent.bundled) return parent;
    current = parent.path;
  }
}

/**
 * The locations in `head` whose code can differ from base's even at the same name and version: another archive, or one
 * bundled in a package whose own archive is another. A bundled copy's entry says nothing about its bytes.
 */
export function replacedLocations(base: ReadonlyArray<NpmLockfile>, head: ReadonlyArray<NpmLockfile>): Set<string> {
  return new Set(head.flatMap((lockfile) => {
    const before = base.find((candidate) => candidate.path === lockfile.path)?.packages ?? [];
    const changed = new Set([...changedPackages(before, lockfile.packages), ...replacedArtifacts(before, lockfile.packages)].map((copy) => copy.path));
    return lockfile.packages
      .filter((copy) => changed.has(copy.path) || (copy.bundled && changed.has(carrierOf(lockfile, copy.path).path)))
      .map((copy) => npmLocation(lockfile.path, copy.path));
  }));
}

/**
 * Splits failing npm findings: locations of bundled copies go to their
 * carrier's group, the rest stay. `rest` maps each finding to the locations
 * left for an ordinary fix.
 */
export function splitBundled(findings: ReadonlyArray<Finding>, lockfiles: ReadonlyArray<NpmLockfile>): { readonly rest: ReadonlyArray<Finding>; readonly carriers: ReadonlyArray<CarrierGroup> } {
  const copies = npmCopies(lockfiles);
  const groups = new Map<string, CarrierGroup>();
  const rest: Finding[] = [];
  for (const finding of findings) {
    const bundled = finding.ecosystem === "npm" ? finding.locations.filter((location) => copies.get(location)?.copy.bundled === true) : [];
    const left = finding.locations.filter((location) => !bundled.includes(location));
    if (left.length > 0) rest.push({ ...finding, locations: left });
    for (const location of bundled) {
      const { lockfile, copy } = copies.get(location)!;
      const carrier = carrierOf(lockfile, copy.path);
      const key = versionKey({ ecosystem: "npm", name: carrier.name, version: carrier.version });
      const group: CarrierGroup = groups.get(key) ?? { name: carrier.name, version: carrier.version, copies: [], carried: new Map(), malicious: false, severities: [] };
      if (!group.copies.some((entry) => entry.lockfile.path === lockfile.path && entry.copy.path === carrier.path)) group.copies.push({ lockfile, copy: carrier });
      const entry = group.carried.get(copy.name) ?? { versions: new Set<string>(), locations: new Set<string>(), advisories: new Set<string>() };
      entry.versions.add(copy.version);
      entry.locations.add(location);
      entry.advisories.add(finding.advisory);
      group.carried.set(copy.name, entry);
      group.malicious ||= finding.malicious;
      group.severities.push(finding.severity);
      groups.set(key, group);
    }
  }
  return { rest, carriers: [...groups.values()] };
}

export interface CarrierContext {
  readonly reader: BundleReader;
  readonly registry: NpmRegistry;
  readonly catalog: VersionCatalog;
  readonly config: Config;
  readonly now: Date;
  readonly excuses: Excuses;
  readonly excusesAge: ExcusesAge;
  readonly scan: (packages: ReadonlyArray<PackageVersion>) => Promise<Snapshot>;
}

export interface CarrierDecision {
  readonly from: string;
  readonly locations: ReadonlyArray<string>;
  readonly carries: ReadonlyArray<CarriedPackage>;
  /** The carrier's own advisories no listed version fixes: left, inherited, as for any fix. */
  readonly unfixable: ReadonlyArray<string>;
  /** Its `blockers` are left empty: the caller judges identity against every copy the unit replaces with it. */
  readonly to: { readonly version: string; readonly line: string; readonly aged: boolean; readonly major: boolean; readonly blockers: ReadonlyArray<string>; readonly needsAgeException?: true } | undefined;
  readonly problem: string | undefined;
  /**
   * Set when there's no `to` because something the rule needs couldn't be read (a bundle, the version listing, a publish
   * time): a check that failed, to report as a failure, not a move the rule refused.
   */
  readonly undecided?: true;
  /** Carrier versions the search read and ruled out only by unreviewed advisories (`carrier-fixes.ts`), the ones nearest the choice. */
  readonly vetoed?: ReadonlyArray<Veto>;
  /** How many more such versions the search read, when there were more than `vetoed` shows. */
  readonly vetoesLeftOut?: number;
  /** For people: the advisories the chosen version has, when only the exceptions let it through. */
  readonly notes?: ReadonlyArray<string>;
}

/** The carrier move for `group`, fixing `own` (its own failing advisory groups) too. */
export async function decideCarrier(group: CarrierGroup, own: ReadonlyArray<string>, malicious: boolean, context: CarrierContext): Promise<CarrierDecision> {
  const pkg: PackageVersion = { ecosystem: "npm", name: group.name, version: group.version };
  const locations = group.copies.map(({ lockfile, copy }) => npmLocation(lockfile.path, copy.path)).sort();
  const carriedTargets: CarriedTarget[] = [...group.carried.entries()].flatMap(([name, entry]) => [...entry.advisories].map((advisory) => ({ name, advisory })));
  const carries = (to: (name: string) => ReadonlyArray<string>): CarriedPackage[] => [...group.carried.entries()]
    .map(([name, entry]) => ({ name, from: [...entry.versions].sort(), locations: [...entry.locations].sort(), advisories: [...entry.advisories].sort(), to: to(name) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const none = (problem: string): CarrierDecision => ({ from: group.version, locations, carries: carries(() => []), unfixable: [], to: undefined, problem });
  // A read that failed decides nothing: never "doesn't fix", never acceptance.
  const unread = (problem: string): CarrierDecision => ({ ...none(problem), undecided: true });

  const integrities = new Set(group.copies.map(({ copy }) => copy.integrity));
  if (integrities.size !== 1) return none(`the copies of ${group.name}@${group.version} lock different archives`);
  const fromBundle = await context.reader.read(group.name, group.version, [...integrities][0]);
  if (!fromBundle.complete) return unread(`${group.name}@${group.version}'s bundle can't be read: ${fromBundle.reason}`);
  const recorded = group.copies.flatMap(({ lockfile, copy }) => bundleMismatches(lockfile.packages, copy.path, fromBundle).map((problem) => `${lockfile.path}: ${problem}`));
  if (recorded.length > 0) return none(recorded.join("; "));
  const listed = await context.catalog.versions(pkg);
  if (listed === undefined) return unread(`the registry doesn't list ${group.name}'s versions completely, so the rule can't be applied`);
  const versions = movesFrom(pkg, group.version, listed, malicious ? "any" : "above");
  // An own advisory no version fixes is left, as for any fix: it can't hold back the bundled one.
  const ownSnapshot = own.length === 0 ? undefined : await context.scan([pkg, ...versions.map((version) => ({ ...pkg, version }))]);
  const fixableWith = (excuses: Excuses) => (ownSnapshot === undefined ? [] : own.filter((advisory) => {
    const target = [ownSnapshot.group(advisory)];
    return versions.some((version) => fixes(ownSnapshot, pkg, group.version, target, version, exceptedGroups(ownSnapshot, { ...pkg, version, locations }, target, excuses)));
  }));
  const clean = fixableWith(() => false);
  // With nothing else to move it for, the exceptions are what's left. Otherwise they'd give up a clean fix of the bundle for this.
  const fixable = clean.length === 0 && carriedTargets.length === 0 && !malicious ? fixableWith(context.excuses) : clean;
  const unfixable = own.filter((advisory) => !fixable.includes(advisory));
  // Nothing to fix, bundled or its own (only unreviewed bundled advisories, an own one no version fixes): no move.
  if (!malicious && carriedTargets.length === 0 && fixable.length === 0) {
    return { ...none(`no version of ${group.name} fixes ${own.length === 0 ? "anything reviewed" : own.join(", ")}`), unfixable };
  }
  const choice = await chooseCarrier({
    carrier: group.name,
    from: group.version,
    fromBundle,
    carried: carriedTargets,
    own: fixable,
    malicious,
    versions,
    trustedPackage: isTrustedPackage(context.config.trustedPackages, pkg),
    exceptions: { excuses: context.excuses, locations },
  }, {
    bundles: async (version) => context.reader.read(group.name, version, await registryIntegrity(context.registry, group.name, version)),
    scan: context.scan,
    catalog: context.catalog,
    config: context.config,
    now: context.now,
  });
  // The vetoes go last, after the reason: a retry attributes the refusal without them (`withoutVetoNote`).
  if (choice.kind === "none") return { ...none(`${choice.reason}${vetoNote(choice.vetoed)}`), unfixable };
  if (choice.kind !== "chosen") return { ...unread(choice.reason), unfixable };
  const line = (version: string) => compatibleLine(context.config, pkg, version);
  // The gate never holds a trusted carrier, whatever its age (`aged` is the gate's view, as in security-candidates.ts); leaving
  // malware, the choice is past the wait anyway (`leaveMalware`).
  const aged = choice.aged || isTrustedPackage(context.config.trustedPackages, pkg);
  const change = { pkg: { ...pkg, version: choice.version }, replaced: [group.version] };
  // The gate's proof of the carrier's own fix doesn't look at its bundle, so an exception for a bundled copy doesn't spoil it.
  const provesItself = async () => ownSnapshot !== undefined && (await youngFixProblem(
    change, new Map([[group.version, candidateVersions(context.config, pkg, group.version, choice.version, listed)]]), ownSnapshot, context.catalog, context.config, context.now,
  )) === undefined;
  const needsAgeException = choice.excepted !== undefined && !aged && !context.excusesAge(change, choice.snapshot) && !(await provesItself());
  return {
    from: group.version,
    locations,
    carries: carries((name) => [...new Set(choice.bundle.packages.filter((entry) => entry.name === name).map((entry) => entry.version))].sort()),
    unfixable,
    to: { version: choice.version, line: choice.line, aged, major: line(choice.version) !== line(group.version), blockers: [], ...(needsAgeException ? { needsAgeException: true as const } : {}) },
    problem: undefined,
    ...vetoFields(choice),
    ...(choice.excepted === undefined ? {} : { notes: [exceptedNote(group.name, choice.version, choice.excepted)] }),
  };
}
