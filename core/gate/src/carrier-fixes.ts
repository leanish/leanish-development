/**
 * Fixes that arrive inside a carrier: a bundled npm copy ships in its
 * carrier's tarball, so the only way to replace it is another version of the
 * carrier. The same rule chooses that version in secure-it and proves it in
 * the gate, reading each carrier version's bundle from its authenticated
 * registry archive (`npm-bundles.ts`).
 *
 * A carrier version *fixes* when
 *   - every carried target (a bundled package's advisory group) is gone: no
 *     package of that name anywhere in its bundle has it, wherever it sits;
 *   - its bundle adds no package + advisory group pair the old bundle lacked
 *     (a pair some copy in it has from a reviewed source counts as added when
 *     the old bundle's copies have it only from the project's repository
 *     advisories: `inherits`), and holds no malware;
 *   - the carrier itself still fixes its own targets, if it has any, and adds
 *     no advisory group of its own (`fixes` in young-fixes.ts).
 * The rule is the security rule: ascending from the current version, the
 * first compatible line with a fixing version; in it, the lowest fixing
 * version at least `releaseAgeDays` old, else the lowest (trusted packages: the
 * lowest, whatever its age). Leaving malware is the malware rule instead: the
 * nearest clean version at least `releaseAgeDays` old, newer in its line
 * first, then older in its line, then newer lines.
 *
 * A version ruled out only by advisories no reviewed source corroborates (on
 * the carrier, or on a bundled package no copy of that name in its bundle
 * corroborates) is recorded with the choice as a veto, among the versions the
 * search read: the rule still skips it.
 *
 * When no version fixes and the caller passes the repository's exceptions, the
 * search runs once more without counting the advisories they cover, on the
 * carrier or in its bundle, against a version. The targets still have to go, and
 * the version has to be old enough. Malware never leaves that way.
 *
 * Bundles are read lazily, in that order, and only as far as the decision
 * needs: every version before the first fix, then only aged versions in its
 * line. A version whose bundle can't be read, or whose publish time is
 * unknown, ends the search as incomplete: it never counts as "doesn't fix".
 * Each batch of newly read bundles extends one advisory snapshot over
 * everything read so far, and the decision is taken on the last one, so its
 * alias groups are consistent.
 */
import { ageDays } from "./age.ts";
import type { Config } from "./config.ts";
import type { Excuses } from "./exceptions.ts";
import { type Evidence, evidenceOf, type Finding, findingsOf, inherits, type Located } from "./findings.ts";
import { isObject } from "./json.ts";
import type { BundleContents } from "./npm-bundles.ts";
import type { NpmRegistry } from "./npm-registry.ts";
import type { PackageName, PackageVersion } from "./package-version.ts";
import type { Snapshot } from "./snapshot.ts";
import { versionScheme } from "./versions.ts";
import { baselineEvidence, compatibleLine, fixes, nearestVetoes, unreviewedGroups, type VersionCatalog, type Veto } from "./young-fixes.ts";

/** Bundles read before each new advisory snapshot. */
const BATCH = 4;

export type CompleteBundle = Extract<BundleContents, { complete: true }>;

/** An advisory to remove from a bundled package: any id of its alias group. */
export interface CarriedTarget {
  readonly name: string;
  readonly advisory: string;
}

export interface CarrierSearch {
  readonly carrier: string;
  readonly from: string;
  /** The bundle `from` ships, read from its locked, authenticated archive. */
  readonly fromBundle: CompleteBundle;
  readonly carried: ReadonlyArray<CarriedTarget>;
  /** Advisories (any id of their groups) on the carrier itself the move must fix too. */
  readonly own: ReadonlyArray<string>;
  /** Leaving malware in the carrier or its bundle: the malware rule. */
  readonly malicious: boolean;
  /** Candidate versions, ascending (`movesFrom`, `any` direction for malware). */
  readonly versions: ReadonlyArray<string>;
  /** Trusted packages skip the wait for ordinary fixes; leaving malware they wait too. */
  readonly trustedPackage: boolean;
  /** The exceptions to fall back on when no version fixes, and the gate locations of the carrier's copies they're judged at. */
  readonly exceptions?: { readonly excuses: Excuses; readonly locations: ReadonlyArray<string> };
}

export interface CarrierServices {
  readonly bundles: (version: string) => Promise<BundleContents>;
  /** An advisory snapshot covering exactly these versions (and whatever else the caller adds). */
  readonly scan: (packages: ReadonlyArray<PackageVersion>) => Promise<Snapshot>;
  readonly catalog: VersionCatalog;
  readonly config: Config;
  readonly now: Date;
}

export type CarrierChoice =
  | {
    readonly kind: "chosen"; readonly version: string; readonly line: string; readonly aged: boolean; readonly bundle: CompleteBundle; readonly snapshot: Snapshot;
    /** Read versions ruled out only by unreviewed advisories (file header), the ones nearest the choice, in search order. */
    readonly vetoed: ReadonlyArray<Veto>;
    /** How many more it read (`nearestVetoes`). */
    readonly vetoesLeftOut: number;
    /** When only the exceptions let it through: the findings they cover, as `name@version advisory`. */
    readonly excepted?: ReadonlyArray<string>;
  }
  | {
    readonly kind: "none"; readonly reason: string;
    /**
     * Read versions ruled out only by unreviewed advisories, which planning's and verification's refusals name
     * (`vetoNote`, bounded); kept out of `reason`, so each caller appends the note last and a retry can leave it out.
     */
    readonly vetoed: ReadonlyArray<Veto>;
  }
  | { readonly kind: "incomplete"; readonly reason: string };

/** The carrier version the rule picks for `search`. */
export async function chooseCarrier(search: CarrierSearch, services: CarrierServices): Promise<CarrierChoice> {
  const state = new SearchState(search, services);
  const clean = await settled(search, services, state);
  if (clean.kind !== "none" || search.exceptions === undefined || search.malicious) return clean;
  state.useExceptions();
  return settled(search, services, state);
}

async function settled(search: CarrierSearch, services: CarrierServices, state: SearchState): Promise<CarrierChoice> {
  // A pass that took a new snapshot judged its earlier versions on an older one: decide again until a pass takes none.
  for (;;) {
    const taken = state.snapshots;
    const choice = search.malicious ? await leaveMalware(search, services, state) : await fixTargets(search, services, state);
    if (state.snapshots === taken) return choice;
  }
}

async function fixTargets(search: CarrierSearch, services: CarrierServices, state: SearchState): Promise<CarrierChoice> {
  const line = (version: string) => compatibleLine(services.config, carrierName(search), version);
  let first: string | undefined;
  const waiting: string[] = [];
  for (let at = 0; at < search.versions.length; at++) {
    const version = search.versions[at]!;
    if (first !== undefined && line(version) !== line(first)) break;
    if (first !== undefined && !search.trustedPackage) {
      // Past the first fix only an aged version can still win, so a young one's bundle isn't read.
      const age = await ageOf(search, services, version);
      if (age === undefined) return incomplete(`the publish time of ${search.carrier}@${version} is unknown, so an older fix in its line can't be ruled out`);
      if (age < services.config.releaseAgeDays) continue;
    }
    // Before the first fix every version is read, a batch of its line at a time; after it, only the aged one judged.
    const ahead = first === undefined ? search.versions.slice(at, at + BATCH).filter((next) => line(next) === line(version)) : [version];
    const verdict = await state.fixes(version, ahead);
    if (verdict.kind === "incomplete") return verdict;
    if (!verdict.fixes) continue;
    if (state.usesExceptions && !search.trustedPackage) {
      // Without them no version fixes, so this one needs them: it has to be old enough, in whatever line that is.
      const age = await ageOf(search, services, version);
      if (age === undefined) return incomplete(`the publish time of ${search.carrier}@${version} is unknown`);
      if (age >= services.config.releaseAgeDays) return state.chosen(version, line(version), true);
      waiting.push(version);
      continue;
    }
    if (first === undefined) {
      first = version;
      if (search.trustedPackage) return state.chosen(version, line(version), false);
      const age = await ageOf(search, services, version);
      if (age === undefined) return incomplete(`the publish time of ${search.carrier}@${version} is unknown`);
      if (age >= services.config.releaseAgeDays) return state.chosen(version, line(version), true);
      continue;
    }
    return state.chosen(version, line(version), true);
  }
  if (first !== undefined) return state.chosen(first, line(first), false);
  const own = search.own.join(", ");
  const wanted = search.carried.length === 0 ? `fixes ${own} without adding an advisory` : `ships a bundle without ${describe(search.carried)}${own === "" ? "" : ` and fixes ${own}`}`;
  const waits = waiting.length === 0 ? "" : `; exceptions cover what ${waiting.join(", ")} brings, but that isn't enough before it's ${services.config.releaseAgeDays} days old`;
  return { kind: "none", reason: `no ${search.carrier} version above ${search.from} ${wanted}${waits}`, vetoed: state.vetoes() };
}

async function leaveMalware(search: CarrierSearch, services: CarrierServices, state: SearchState): Promise<CarrierChoice> {
  const name = carrierName(search);
  const line = (version: string) => compatibleLine(services.config, name, version);
  const sameLine = (version: string) => line(version) === line(search.from);
  const newer = search.versions.filter((version) => isAbove(version, search.from));
  const order = [...newer.filter(sameLine), ...search.versions.filter((version) => !isAbove(version, search.from) && sameLine(version)).reverse(), ...newer.filter((version) => !sameLine(version))];
  for (const version of order) {
    // A trusted carrier waits here too: a package that shipped malware can't vouch for its next release.
    const age = await ageOf(search, services, version);
    if (age === undefined) return incomplete(`the publish time of ${search.carrier}@${version} is unknown`);
    if (age < services.config.releaseAgeDays) continue;
    const verdict = await state.fixes(version, [version]);
    if (verdict.kind === "incomplete") return verdict;
    if (verdict.fixes) return state.chosen(version, line(version), true, order);
  }
  return { kind: "none", reason: `no clean ${search.carrier} version at least ${services.config.releaseAgeDays} days old to leave the malicious bundle of ${search.from} for`, vetoed: [] };
}

/** Reads bundles in batches and judges versions on one snapshot extended with each batch. */
class SearchState {
  readonly #search: CarrierSearch;
  readonly #services: CarrierServices;
  readonly #bundles = new Map<string, BundleContents>();
  #snapshot: Snapshot | undefined;
  #snapshots = 0;
  #exceptions: CarrierSearch["exceptions"];

  constructor(search: CarrierSearch, services: CarrierServices) {
    this.#search = search;
    this.#services = services;
  }

  /** From here on, what the search's exceptions cover doesn't count against a version. */
  useExceptions(): void {
    this.#exceptions = this.#search.exceptions;
  }

  get usesExceptions(): boolean {
    return this.#exceptions !== undefined;
  }

  /** Whether `version` fixes; `ahead` (starting with it) are read together when it isn't read yet. */
  async fixes(version: string, ahead: ReadonlyArray<string>): Promise<{ readonly kind: "judged"; readonly fixes: boolean } | Extract<CarrierChoice, { kind: "incomplete" }>> {
    if (!this.#bundles.has(version)) {
      for (const next of ahead) if (!this.#bundles.has(next)) this.#bundles.set(next, await this.#services.bundles(next));
      this.#snapshot = await this.#services.scan(this.#covered());
      this.#snapshots++;
    }
    const bundle = this.#bundles.get(version)!;
    if (!bundle.complete) return incomplete(`${this.#search.carrier}@${version}'s bundle can't be read: ${bundle.reason}`);
    return { kind: "judged", fixes: carrierFixes(this.#search, version, bundle, this.#snapshot!, this.#excepted(version, bundle, this.#snapshot!)) };
  }

  /** How many snapshots the search has taken. */
  get snapshots(): number {
    return this.#snapshots;
  }

  /** `version`, chosen among the versions in `order` as the search ranks them (ascending, unless leaving malware). */
  chosen(version: string, line: string, aged: boolean, order: ReadonlyArray<string> = this.#search.versions): CarrierChoice {
    const bundle = this.#bundles.get(version);
    if (bundle === undefined || !bundle.complete || this.#snapshot === undefined) throw new Error(`${this.#search.carrier}@${version} was chosen unread`);
    const { findings } = this.#excepted(version, bundle, this.#snapshot);
    return {
      kind: "chosen", version, line, aged, bundle, snapshot: this.#snapshot, ...nearestVetoes(this.vetoes(version), order, version),
      ...(findings.length === 0 ? {} : { excepted: findings.map((finding) => `${finding.name}@${finding.version} ${finding.advisory}`).sort() }),
    };
  }

  #excepted(version: string, bundle: CompleteBundle, snapshot: Snapshot): Excepted {
    return this.#exceptions === undefined ? { ...NOTHING, findings: [] } : exceptedOf(this.#search, version, bundle, snapshot, this.#exceptions);
  }

  /** The versions read so far, `except` aside, that only advisories no reviewed source corroborates rule out. */
  vetoes(except?: string): Veto[] {
    const snapshot = this.#snapshot;
    if (snapshot === undefined) return [];
    return this.#search.versions.flatMap((other) => {
      const read = this.#bundles.get(other);
      if (other === except || read === undefined || !read.complete) return [];
      const veto = carrierVeto(this.#search, other, read, snapshot);
      return veto === undefined ? [] : [veto];
    });
  }

  #covered(): PackageVersion[] {
    const carrier = (version: string): PackageVersion => ({ ecosystem: "npm", name: this.#search.carrier, version });
    const bundled = (bundle: CompleteBundle) => bundle.packages.map((pkg): PackageVersion => ({ ecosystem: "npm", name: pkg.name, version: pkg.version }));
    const read = [...this.#bundles.entries()].flatMap(([version, bundle]) => [carrier(version), ...(bundle.complete ? bundled(bundle) : [])]);
    return [carrier(this.#search.from), ...bundled(this.#search.fromBundle), ...read];
  }
}

/** Advisories on a carrier version not to count against it: its own groups, and bundled `name|group` pairs. */
interface Ignored {
  readonly own: ReadonlySet<string>;
  readonly pairs: ReadonlySet<string>;
}

const NOTHING: Ignored = { own: new Set(), pairs: new Set() };

/**
 * The predicate in the file header, on one snapshot covering both bundles and both carrier versions. What `ignore`
 * names doesn't count against the version (malware always does): what a veto by it alone looks like, or what
 * exceptions cover.
 */
export function carrierFixes(search: Pick<CarrierSearch, "carrier" | "from" | "fromBundle" | "carried" | "own">, version: string, bundle: CompleteBundle, snapshot: Snapshot, ignore: Ignored = NOTHING): boolean {
  const name = carrierName(search);
  if (!fixes(snapshot, name, search.from, search.own.map((id) => snapshot.group(id)), version, ignore.own)) return false;
  const before = bundlePairs(search.fromBundle, snapshot);
  const after = bundlePairs(bundle, snapshot);
  if (after.malicious) return false;
  const counted = (pair: string) => after.pairs.has(pair) && !ignore.pairs.has(pair);
  // Each side's copies of a name count together: any reviewed copy makes the pair reviewed in that bundle.
  if ([...after.pairs].some(([pair, reviewed]) => counted(pair) && !inherits(before.pairs, pair, reviewed))) return false;
  return search.carried.every((target) => !counted(`${target.name}|${snapshot.group(target.advisory)}`));
}

/**
 * `version` as a veto: it fails `carrierFixes`, but passes it with its unreviewed advisories ignored. Names only the
 * blocking ones, as `vetoesOf` does: on the carrier, an own target or a group `from` lacks; in the bundle, a carried
 * target or a pair `fromBundle` lacks.
 */
function carrierVeto(search: CarrierSearch, version: string, bundle: CompleteBundle, snapshot: Snapshot): Veto | undefined {
  const unreviewed = unreviewedOf(search, version, bundle, snapshot);
  if (unreviewed.own.size === 0 && unreviewed.pairs.size === 0) return undefined;
  if (carrierFixes(search, version, bundle, snapshot) || !carrierFixes(search, version, bundle, snapshot, unreviewed)) return undefined;
  const carrier = { ...carrierName(search), version };
  const ownTargets = new Set(search.own.map((id) => snapshot.group(id)));
  const ownBefore = baselineEvidence(snapshot, [{ ...carrier, version: search.from }]);
  const carried = new Set(search.carried.map((target) => `${target.name}|${snapshot.group(target.advisory)}`));
  const pairsBefore = bundlePairs(search.fromBundle, snapshot).pairs;
  const ids = [
    ...snapshot.advisories(carrier).filter((advisory) => {
      const group = snapshot.group(advisory.id);
      return unreviewed.own.has(group) && (ownTargets.has(group) || !inherits(ownBefore, group, false));
    }),
    ...bundle.packages.flatMap((pkg) => snapshot.advisories({ ecosystem: "npm", name: pkg.name, version: pkg.version }).filter((advisory) => {
      const pair = `${pkg.name}|${snapshot.group(advisory.id)}`;
      return unreviewed.pairs.has(pair) && (carried.has(pair) || !inherits(pairsBefore, pair, false));
    })),
  ].flatMap((advisory) => advisory.ids);
  return { version, advisories: [...new Set(ids)].sort() };
}

/** A bundled pair is unreviewed only when no copy of that name in the bundle has the group from a reviewed source. */
function unreviewedOf(search: CarrierSearch, version: string, bundle: CompleteBundle, snapshot: Snapshot): Ignored {
  const own = unreviewedGroups(snapshot, { ...carrierName(search), version });
  const pairs = new Set([...bundlePairs(bundle, snapshot).pairs].filter(([, reviewed]) => !reviewed).map(([pair]) => pair));
  return { own, pairs };
}

/** What exceptions cover on a carrier version, and the findings themselves. */
interface Excepted extends Ignored {
  readonly findings: ReadonlyArray<Finding>;
}

/**
 * What the exceptions cover on `version` and its bundle, each finding judged where the carrier's copies would put it.
 * Never a target. A bundled pair needs every copy of that name with the advisory covered.
 */
function exceptedOf(search: CarrierSearch, version: string, bundle: CompleteBundle, snapshot: Snapshot, { excuses, locations }: NonNullable<CarrierSearch["exceptions"]>): Excepted {
  const bundled = new Map<string, Located>();
  for (const pkg of bundle.packages) {
    const key = `${pkg.name}@${pkg.version}`;
    const at = locations.map((location) => `${location}/${pkg.path}`);
    bundled.set(key, { ecosystem: "npm", name: pkg.name, version: pkg.version, locations: [...bundled.get(key)?.locations ?? [], ...at] });
  }
  const pairOf = (finding: Finding) => `${finding.name}|${finding.advisory}`;
  const ownTargets = new Set(search.own.map((id) => snapshot.group(id)));
  const carried = new Set(search.carried.map((target) => `${target.name}|${snapshot.group(target.advisory)}`));
  const own = findingsOf([{ ...carrierName(search), version, locations }], snapshot).filter((finding) => !ownTargets.has(finding.advisory) && excuses(finding, snapshot));
  const inBundle = findingsOf([...bundled.values()], snapshot);
  const uncovered = new Set(inBundle.filter((finding) => !excuses(finding, snapshot)).map(pairOf));
  const covered = inBundle.filter((finding) => !carried.has(pairOf(finding)) && !uncovered.has(pairOf(finding)));
  return { own: new Set(own.map((finding) => finding.advisory)), pairs: new Set(covered.map(pairOf)), findings: [...own, ...covered] };
}

/**
 * Each bundled package's advisory groups as `name|group`, as inheritance evidence (reviewed when some copy of that name
 * in the bundle has the group from a reviewed source), and whether any is malware.
 */
export function bundlePairs(bundle: CompleteBundle, snapshot: Snapshot): { readonly pairs: Evidence; readonly malicious: boolean } {
  const entries: Array<readonly [string, boolean]> = [];
  let malicious = false;
  for (const pkg of bundle.packages) {
    const version: PackageVersion = { ecosystem: "npm", name: pkg.name, version: pkg.version };
    for (const advisory of snapshot.advisories(version)) malicious ||= advisory.malicious;
    for (const [group, reviewed] of baselineEvidence(snapshot, [version])) entries.push([`${pkg.name}|${group}`, reviewed]);
  }
  return { pairs: evidenceOf(entries), malicious };
}

/**
 * The carried targets a change from `fromBundle` to `toBundle` removes: each
 * bundled package + advisory group (malware aside) the old bundle has and the
 * new one doesn't.
 */
export function removedTargets(fromBundle: CompleteBundle, toBundle: CompleteBundle, snapshot: Snapshot): CarriedTarget[] {
  const after = bundlePairs(toBundle, snapshot).pairs;
  const removed = new Map<string, CarriedTarget>();
  for (const pkg of fromBundle.packages) {
    const version: PackageVersion = { ecosystem: "npm", name: pkg.name, version: pkg.version };
    for (const advisory of snapshot.advisories(version)) {
      if (advisory.malicious) continue;
      const pair = `${pkg.name}|${snapshot.group(advisory.id)}`;
      if (!after.has(pair)) removed.set(pair, { name: pkg.name, advisory: snapshot.group(advisory.id) });
    }
  }
  return [...removed.values()];
}

/** The integrity the registry publishes for `name@version`, to authenticate a candidate's archive. */
export async function registryIntegrity(registry: NpmRegistry, name: string, version: string): Promise<string | undefined> {
  const manifest = (await registry.packument(name)).versions[version];
  const dist = isObject(manifest) ? manifest["dist"] : undefined;
  const integrity = isObject(dist) ? dist["integrity"] : undefined;
  return typeof integrity === "string" ? integrity : undefined;
}

/** Carried targets for messages: `name GHSA-…`. */
export function describe(targets: ReadonlyArray<CarriedTarget>): string {
  return [...new Set(targets.map((target) => `${target.name} ${target.advisory}`))].join(", ");
}

function carrierName(search: Pick<CarrierSearch, "carrier">): PackageName {
  return { ecosystem: "npm", name: search.carrier };
}

async function ageOf(search: CarrierSearch, services: CarrierServices, version: string): Promise<number | undefined> {
  const published = await services.catalog.published({ ecosystem: "npm", name: search.carrier, version });
  return ageDays(published, services.now);
}

function isAbove(version: string, from: string): boolean {
  return versionScheme("npm").compare(version, from) > 0;
}

function incomplete(reason: string): Extract<CarrierChoice, { kind: "incomplete" }> {
  return { kind: "incomplete", reason };
}
