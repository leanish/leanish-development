/**
 * Where secure-it moves versions, chosen with the gate's own code: the rule the gate checks a young fix
 * against (young-fixes.ts), so picking and checking can't disagree. For each
 * version with a finding (one a vulnerability exception covers included: an
 * exception lets the gate pass a version, it doesn't take the finding out of
 * what a fix should repair), its candidates are every newer version the
 * registry lists, in any line (no prereleases unless it is one; Maven keeps
 * its flavor), scanned in a second snapshot together with the version itself;
 * its targets are its advisory groups as that snapshot groups them,
 * so targets and fixes come from the same data. A target no listed version
 * fixes is reported as unfixable and left (fixing A and leaving B is allowed).
 * The choice: the first compatible line, from the version's own upward, with a
 * version that fixes every fixable target and adds no advisory group; in it,
 * the lowest such version at least `releaseAgeDays` old, else the lowest (trusted
 * packages skip the wait). A choice outside the version's own line is a
 * `major` move: the code may need adapting. When no version passes that way, one
 * whose added advisories the repository's exceptions all cover does, by the same
 * rule (`exceptedGroups`), once it's old enough. A malicious version moves to one
 * at least `releaseAgeDays` old, trusted packages included, that adds nothing:
 * the one that fixes the most reviewed advisories and, among equals, the nearest:
 * newer in its line first, then older in its line (a downgrade), then newer lines. An npm choice whose publisher identity `compare` would reject
 * keeps that as a blocker: a reviewed `identity` exception is the way through.
 */
import { actionGaps } from "./actions-changes.ts";
import { hasAged } from "./age.ts";
import { type CarriedPackage, type CarrierContext, type CarrierDecision, type CarrierGroup, decideCarrier, splitBundled } from "./carrier-candidates.ts";
import { type Config, isTrustedPackage } from "./config.ts";
import { type Excuses, excusesOf } from "./exceptions.ts";
import { type Finding, findingKey, findingsOf, type Located } from "./findings.ts";
import { bundleReader, type GateEnvironment, type GradleInputs, inventoryProblems, readScanState, type ScanState, snapshotOptions, versionCatalogs } from "./gate.ts";
import { IdentityCheck } from "./identity-check.ts";
import type { NpmPeerPlanner } from "./npm-peers.ts";
import { NpmRegistry } from "./npm-registry.ts";
import { type PackageName, type PackageVersion, versionKey } from "./package-version.ts";
import { preparePeers } from "./peer-planning.ts";
import type { Snapshot } from "./snapshot.ts";
import { takeSnapshot } from "./take-snapshot.ts";
import type { Tree } from "./tree.ts";
import { type Ecosystem, versionScheme } from "./versions.ts";
import { compatibleLine, exceptedGroups, exceptedNote, exceptedWaitNote, fixes, movesFrom, nearestVetoes, reviewedGroups, ruleChoice, targetsOf, type VersionCatalog, type Veto, vetoesOf, vetoFields, vetoNote } from "./young-fixes.ts";

export interface SecurityMove {
  readonly version: string;
  /** The compatible line it's in. */
  readonly line: string;
  /**
   * Whether the gate leaves it unheld (not `isYoung`): at least `releaseAgeDays` old, or a trusted package, which waits only
   * when leaving malware. False for the lowest fix when no fix in its line is that old yet.
   */
  readonly aged: boolean;
  /** Outside the current version's line: the code may need adapting. */
  readonly major: boolean;
  /** What `compare` would still reject about the move (npm publisher identity), each needing a reviewed exception. */
  readonly blockers: ReadonlyArray<string>;
}

export interface SecurityFix {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly from: string;
  /** Lockfile paths, Gradle configuration ids or workflow files where `from` is. */
  readonly locations: ReadonlyArray<string>;
  /** The failing advisory groups to fix (malware aside), as the second snapshot groups them. */
  readonly targets: ReadonlyArray<string>;
  /** Targets `to` leaves: no listed version fixes them or, when leaving malware, the chosen one doesn't. */
  readonly unfixable: ReadonlyArray<string>;
  readonly malicious: boolean;
  /** The highest severity among its failing advisories, as they state it (`CRITICAL`, `HIGH`, …); undefined when none does. */
  readonly severity: string | undefined;
  readonly to: SecurityMove | undefined;
  /** Why there's no `to`. */
  readonly problem: string | undefined;
  /**
   * Set when there's no `to` because a check failed (`problem` says which): an error kept its version or its unit's
   * publisher identity from being decided, or a carrier move's reads failed (an archive, the version listing, a publish time). To report
   * as a failure, not a move the rules refused.
   */
  readonly undecided?: true;
  /** A carrier move: the bundled packages it replaces, and their advisories (`carrier-candidates.ts`). */
  readonly carries?: ReadonlyArray<CarriedPackage>;
  /** Candidates ruled out only by advisories no reviewed source corroborates, for people: the ones nearest the choice (`nearestVetoes`). */
  readonly vetoed?: ReadonlyArray<Veto>;
  /** How many more candidates such a veto ruled out, when there were more than `vetoed` shows. */
  readonly vetoesLeftOut?: number;
  /** For people: what the fix leaves alone, such as another version's unreviewed advisories, or brings under an exception. */
  readonly notes?: ReadonlyArray<string>;
  /**
   * Set on a report of advisories only the package's own repository publishes: no move, by design, until a reviewed
   * source lists them (`unreviewedReports`). Any other fix without `to` is a refusal or a failed check.
   */
  readonly unreviewedOnly?: true;
}

export interface SecurityCandidates {
  readonly fixes: ReadonlyArray<SecurityFix>;
  /** Direct-peer closure on the same snapshot as these security targets. */
  readonly npmPeers?: NpmPeerPlanner;
  /**
   * The closure again with more npm versions to move (parents a fix's range needs), on a snapshot that covers them
   * and their direct peers' candidates too.
   */
  readonly peersWith?: (extra: ReadonlyArray<PackageVersion>) => Promise<NpmPeerPlanner>;
  /** What makes the inventory incomplete (a configuration that didn't resolve, an unrecorded bundle): the list can't be trusted to be whole. */
  readonly incomplete: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  /** Nonblocking snapshot reconciliation decisions, including when there are no fixes. */
  readonly notes?: ReadonlyArray<string>;
  readonly osvScannerVersion: string;
}

/**
 * `fix` with its move replaced by `problem`: a refusal or a failed check, never a report of unreviewed-only advisories
 * any more, whatever it was before (its `unreviewedOnly` marker goes).
 */
export function withProblem(fix: SecurityFix, problem: string): SecurityFix {
  const { unreviewedOnly: _report, ...rest } = fix;
  return { ...rest, to: undefined, problem };
}

/** A version with a reviewed advisory or malware, excepted or not, and every such advisory. */
interface FailingVersion {
  readonly pkg: Located;
  malicious: boolean;
  readonly advisories: string[];
  readonly severities: Array<string | undefined>;
}

/**
 * The fix the rule picks for every version of `head` with a reviewed advisory or malware, excepted ones included. A
 * caller that already read `head`'s scan state (`readScanState`, to observe its findings before planning can fail)
 * passes it, so both rest on one snapshot.
 */
export async function securityCandidates(head: Tree, env: GateEnvironment, gradle: GradleInputs = {}, scanned?: ScanState): Promise<SecurityCandidates> {
  const state = scanned ?? await readScanState(head, env, gradle);
  const { config, exceptions } = state.settings;
  const now = env.now();
  const today = now.toISOString().slice(0, 10);
  const excuses = excusesOf(exceptions, today);
  const failing = new Map<string, FailingVersion>();
  // Only a reviewed advisory (or malware) triggers a fix; one only the project's repository publishes is reported.
  const findings = findingsOf(state.packages, state.snapshot);
  const triggers = findings.filter((finding) => finding.malicious || reviewedGroups(state.snapshot, finding).has(finding.advisory));
  const unreviewed = unreviewedReports(findings.filter((finding) => !triggers.includes(finding)), triggers);
  // Bundled copies can only move with their carrier: their findings become the carrier's targets. Every finding names
  // carriers (one whose bundle has only unreviewed findings is still a carrier, so its own fix checks the bundle);
  // only triggering ones become targets.
  const split = splitBundled(findings, state.inventory.npm);
  const rest = split.rest.filter((finding) => triggers.some((trigger) => findingKey(trigger) === findingKey(finding) && trigger.version === finding.version));
  const carriers = split.carriers.map((group) => triggeredOnly(group, triggers));
  for (const finding of rest) {
    const pkg: Located = { ecosystem: finding.ecosystem, name: finding.name, version: finding.version, locations: finding.locations };
    const entry = failing.get(versionKey(pkg)) ?? { pkg, malicious: false, advisories: [], severities: [] };
    entry.malicious ||= finding.malicious;
    entry.advisories.push(finding.advisory);
    entry.severities.push(finding.severity);
    failing.set(versionKey(pkg), entry);
  }
  // A carrier failing on its own too is one move with both kinds of targets.
  const carrierOwn = new Map<string, FailingVersion>();
  for (const group of carriers) {
    const key = versionKey({ ecosystem: "npm", name: group.name, version: group.version });
    const own = failing.get(key);
    if (own === undefined) continue;
    carrierOwn.set(key, own);
    failing.delete(key);
  }

  const registry = new NpmRegistry(env.fetch);
  const catalogs = versionCatalogs(config, env, state.github, registry);
  const identity = new IdentityCheck(registry, state.inventory.npm, exceptions, today);
  // Carriers are decided first, on snapshots of their own: their choices then join the peer closure and its snapshot.
  const carrierNotes = new Set<string>();
  const carrierContext: CarrierContext = {
    reader: bundleReader(env), registry, catalog: catalogs.npm, config, now, excuses,
    scan: async (packages) => {
      const snapshot = await takeSnapshot(packages, snapshotOptions(config, env, state.github));
      for (const note of snapshot.notes) carrierNotes.add(note);
      return snapshot;
    },
  };
  const carried: SecurityFix[] = [];
  for (const group of carriers) {
    const own = carrierOwn.get(versionKey({ ecosystem: "npm", name: group.name, version: group.version }));
    // A carrier with nothing reviewed to fix, in its bundle or of its own, isn't moved: its findings were reported.
    if (group.carried.size === 0 && own === undefined) continue;
    carried.push(await carrierFix(group, own, carrierContext));
  }
  const listings = new Map<string, ReadonlyArray<string> | undefined>();
  const candidates: PackageVersion[] = carried.flatMap((fix) => (fix.to === undefined ? [] : [{ ecosystem: "npm" as const, name: fix.name, version: fix.to.version }]));
  for (const { pkg, malicious } of failing.values()) {
    const listed = await catalogs[pkg.ecosystem].versions(pkg);
    const moves = listed === undefined ? undefined : movesFrom(pkg, pkg.version, listed, malicious ? "any" : "above");
    listings.set(versionKey(pkg), moves);
    candidates.push(...(moves ?? []).map((version) => ({ ...pkg, version })));
  }
  const peers = await preparePeers(head, state, registry, catalogs.npm, candidates, identity, now, true);
  // Direct-peer candidates join the security candidates: one snapshot decides the entire batch.
  const bases: Located[] = [...[...failing.values()].map(({ pkg }) => pkg), ...carried.map((fix): Located => ({ ecosystem: "npm", name: fix.name, version: fix.from, locations: fix.locations }))];
  const snapshot = await takeSnapshot([...bases, ...peers.bases], snapshotOptions(config, env, state.github), [...candidates, ...peers.candidates]);

  const chosen: SecurityFix[] = [];
  for (const { pkg } of failing.values()) {
    // Regrouped on the second snapshot: a candidate can link aliases into another canonical id.
    const current = findingsOf([pkg], snapshot);
    const malicious = current.some((finding) => finding.malicious);
    const reviewed = reviewedGroups(snapshot, pkg);
    const targets = targetsOf(snapshot, pkg, new Set(current.filter((finding) => reviewed.has(finding.advisory)).map((finding) => finding.advisory)));
    const severity = highestSeverity(current.map((finding) => finding.severity));
    const base = { ecosystem: pkg.ecosystem, name: pkg.name, from: pkg.version, locations: pkg.locations, targets, malicious, severity };
    const moves = listings.get(versionKey(pkg));
    const problem = (why: string): SecurityFix => ({ ...base, unfixable: [], to: undefined, problem: why });
    if (moves === undefined) {
      chosen.push(problem(`the registry doesn't list ${pkg.name}'s versions completely, so the rule can't be applied`));
    } else if (!malicious && targets.length === 0) {
      chosen.push(problem(`no failing advisory affects ${pkg.name}@${pkg.version} in the second snapshot (withdrawn or reclassified since the scan)`));
    } else {
      chosen.push(await chooseMove(pkg, targets, malicious, moves, { snapshot, catalog: catalogs[pkg.ecosystem], config, now, excuses }, base));
    }
  }
  const found: SecurityFix[] = [...await withUnitIdentity([...chosen, ...carried], identity), ...unreviewed.reports];
  // A package a reviewed fix moves (its own, or a carrier's for a bundled copy) gets its unreviewed findings as notes
  // on that fix, not as blocking reports; one whose reviewed fix is blocked anyway reports them like the rest.
  for (const [pkg, notes] of unreviewed.notes) {
    const moves = (fix: SecurityFix) => `${fix.ecosystem}|${fix.name}` === pkg || (fix.carries ?? []).some((carried) => `${fix.ecosystem}|${carried.name}` === pkg);
    const index = found.findIndex((fix) => fix.to !== undefined && moves(fix));
    if (index >= 0) found[index] = { ...found[index]!, notes: [...found[index]!.notes ?? [], ...notes] };
    else found.push(...unreviewed.held.get(pkg) ?? []);
  }
  return {
    fixes: found,
    npmPeers: { resolve: (moves) => peers.resolve(moves, snapshot) },
    peersWith: async (extra) => {
      const more = await preparePeers(head, state, registry, catalogs.npm, [...candidates, ...extra], identity, now, true);
      const wider = await takeSnapshot([...bases, ...more.bases], snapshotOptions(config, env, state.github), [...candidates, ...extra, ...more.candidates]);
      return { resolve: (moves) => more.resolve(moves, wider) };
    },
    incomplete: inventoryProblems(state.inventory, config),
    gaps: [...state.snapshot.gaps, ...snapshot.gaps, ...actionGaps(state.inventory.actions, state.resolutions)],
    notes: [...new Set([...state.snapshot.notes, ...carrierNotes, ...snapshot.notes])],
    osvScannerVersion: state.osvScannerVersion,
  };
}

/** `group` with only the carried advisories that trigger a fix (reviewed, or malware), and no package left without one. */
function triggeredOnly(group: CarrierGroup, triggers: ReadonlyArray<Finding>): CarrierGroup {
  const triggered = new Set(triggers.map((finding) => `${finding.name}|${finding.version}|${finding.advisory}`));
  const carried = new Map([...group.carried.entries()].flatMap(([name, entry]) => {
    const advisories = new Set([...entry.advisories].filter((advisory) => [...entry.versions].some((version) => triggered.has(`${name}|${version}|${advisory}`))));
    return advisories.size === 0 ? [] : [[name, { ...entry, advisories }] as const];
  }));
  return { ...group, carried };
}

/**
 * Advisories no reviewed source corroborates trigger no move: a fixed note. A package with no reviewed finding
 * anywhere reports them like any fix that can't be made; one with a reviewed finding, on this version or another,
 * gets them as a note on that fix instead (a report there would block the package's whole group).
 */
function unreviewedReports(unreviewed: ReadonlyArray<Finding>, triggers: ReadonlyArray<Finding>): {
  readonly reports: SecurityFix[];
  /** `ecosystem|name` → notes for its reviewed fix, and the same as reports if that fix turns out blocked. */
  readonly notes: Map<string, string[]>;
  readonly held: Map<string, SecurityFix[]>;
} {
  const byVersion = new Map<string, Finding[]>();
  for (const finding of unreviewed) {
    const key = versionKey(finding as PackageVersion);
    byVersion.set(key, [...byVersion.get(key) ?? [], finding]);
  }
  const reports: SecurityFix[] = [];
  const notes = new Map<string, string[]>();
  const held = new Map<string, SecurityFix[]>();
  for (const group of byVersion.values()) {
    const [first] = group as [Finding, ...Finding[]];
    const ids = [...new Set(group.flatMap((finding) => finding.ids))].sort();
    const finding = `${first.name}@${first.version} is affected by ${ids.join(", ")}, only in the project's repository advisories (not corroborated by the sources this decision used)`;
    const problem = `${finding}: no fix is proposed until a reviewed source lists it`;
    const report: SecurityFix = {
      ecosystem: first.ecosystem as Ecosystem, name: first.name, from: first.version, locations: [...new Set(group.flatMap((finding) => finding.locations))].sort(),
      targets: [], unfixable: [], malicious: false, severity: highestSeverity(group.map((finding) => finding.severity)), to: undefined, problem, unreviewedOnly: true,
    };
    const pkg = `${first.ecosystem}|${first.name}`;
    if (!triggers.some((trigger) => `${trigger.ecosystem}|${trigger.name}` === pkg)) {
      reports.push(report);
      continue;
    }
    // On a reviewed fix's PR, which moves the package anyway: what these advisories don't do on their own.
    notes.set(pkg, [...notes.get(pkg) ?? [], `${finding}: these advisories alone don't trigger an update`]);
    held.set(pkg, [...held.get(pkg) ?? [], report]);
  }
  return { reports, notes, held };
}

/**
 * A carrier version's fix; a decision that can't be made (an archive, a scan) is the fix's problem, not the run's. It's
 * a check that failed, though, not a refusal: marked `undecided`, as an identity that can't be decided.
 */
async function carrierFix(group: CarrierGroup, own: FailingVersion | undefined, context: CarrierContext): Promise<SecurityFix> {
  const malicious = group.malicious || own?.malicious === true;
  const decision: CarrierDecision = await decideCarrier(group, own?.advisories ?? [], malicious, context).catch((error: unknown) => ({
    from: group.version, locations: [], carries: [], unfixable: [], to: undefined,
    problem: `${group.name}@${group.version}'s carrier move can't be decided: ${error instanceof Error ? error.message : String(error)}`,
    undecided: true as const,
  }));
  return {
    ecosystem: "npm",
    name: group.name,
    from: group.version,
    locations: [...new Set([...decision.locations, ...(own?.pkg.locations ?? [])])].sort(),
    targets: [...new Set(own?.advisories ?? [])],
    unfixable: decision.unfixable,
    malicious,
    severity: highestSeverity([...group.severities, ...(own?.severities ?? [])]),
    to: decision.to,
    problem: decision.problem,
    ...(decision.undecided === true ? { undecided: true as const } : {}),
    carries: decision.carries,
    ...(decision.vetoed === undefined ? {} : { vetoed: decision.vetoed }),
    ...(decision.vetoesLeftOut === undefined ? {} : { vetoesLeftOut: decision.vetoesLeftOut }),
    ...(decision.notes === undefined ? {} : { notes: decision.notes }),
  };
}

const SEVERITY_RANK: Readonly<Record<string, number>> = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };

/** How severe a severity is, for ordering: CRITICAL 4, HIGH 3, MODERATE or MEDIUM 2, LOW 1, anything else 0. */
export function severityRank(severity: string | undefined): number {
  return severity === undefined ? 0 : (SEVERITY_RANK[severity.toUpperCase()] ?? 0);
}

function highestSeverity(severities: ReadonlyArray<string | undefined>): string | undefined {
  return severities.reduce<string | undefined>((best, next) => (severityRank(next) > severityRank(best) ? next : best), undefined);
}

interface ChoiceContext {
  readonly snapshot: Snapshot;
  readonly catalog: VersionCatalog;
  readonly config: Config;
  readonly now: Date;
  readonly excuses: Excuses;
}

/**
 * Each npm move's identity blockers, judged against every copy its unit replaces along with it (`IdentityCheck`):
 * the copies of every move of the same package and kind. secure-it keeps a package's fixes in one unit or blocks
 * them together, so these are the copies verification will see replaced. Malware leaves on its own, so a malicious
 * copy never borrows the history of a sibling that isn't, and a fix without a move lends none: it blocks the package.
 * An identity check that fails (a provenance the registry won't serve, say) is the unit's problem, not the run's:
 * every move of that unit loses its move, the ones judged before the failure too, so no copy moves on a judgment
 * made without the rest of its unit. Other units and packages go on.
 */
async function withUnitIdentity(fixes: ReadonlyArray<SecurityFix>, identity: IdentityCheck): Promise<SecurityFix[]> {
  const unitOf = (fix: SecurityFix) => `${fix.name}|${fix.malicious}`;
  const moves = (fix: SecurityFix) => fix.ecosystem === "npm" && fix.to !== undefined;
  const replaced = new Map<string, string[]>();
  for (const fix of fixes) {
    if (moves(fix)) replaced.set(unitOf(fix), [...replaced.get(unitOf(fix)) ?? [], ...fix.locations]);
  }
  const blockers = new Map<SecurityFix, string[]>();
  // The first error of each unit whose identity can't be decided; its other moves aren't checked any further.
  const failed = new Map<string, string>();
  for (const fix of fixes) {
    if (!moves(fix) || failed.has(unitOf(fix))) continue;
    try {
      blockers.set(fix, await identity.problems({ ecosystem: "npm", name: fix.name, version: fix.from }, fix.to!.version, replaced.get(unitOf(fix))));
    } catch (error) {
      failed.set(unitOf(fix), error instanceof Error ? error.message : String(error));
    }
  }
  return fixes.map((fix) => {
    if (!moves(fix)) return fix;
    const error = failed.get(unitOf(fix));
    if (error === undefined) return { ...fix, to: { ...fix.to!, blockers: blockers.get(fix)! } };
    // As in `carrierFix` for a carrier. Without a move, the package is blocked with it (secure-it's `selectWork`).
    const problem = fix.carries === undefined
      ? `${fix.name}@${fix.from}'s publisher identity can't be decided: ${error}`
      : `${fix.name}@${fix.from}'s carrier move can't be decided: ${error}`;
    return { ...withProblem(fix, problem), undecided: true };
  });
}

async function chooseMove(
  pkg: PackageVersion,
  targets: ReadonlyArray<string>,
  malicious: boolean,
  moves: ReadonlyArray<string>,
  context: ChoiceContext,
  base: Omit<SecurityFix, "to" | "problem" | "unfixable">,
): Promise<SecurityFix> {
  const { snapshot, catalog, config, now, excuses } = context;
  const name: PackageName = { ecosystem: pkg.ecosystem, name: pkg.name };
  const trusted = isTrustedPackage(config.trustedPackages, name);
  const line = (version: string) => compatibleLine(config, name, version);
  const excepted = (version: string, against: ReadonlyArray<string>) => exceptedGroups(snapshot, { ...name, version, locations: base.locations }, against, excuses);
  const scheme = versionScheme(pkg.ecosystem);
  const sameLine = (version: string) => line(version) === line(pkg.version);
  // How malware leaves: newer in its line first, then older in its line, then newer lines.
  const nearestFirst = (versions: ReadonlyArray<string>) => {
    const newer = versions.filter((version) => scheme.compare(version, pkg.version) > 0);
    return [
      ...newer.filter(sameLine),
      ...versions.filter((version) => scheme.compare(version, pkg.version) < 0 && sameLine(version)).reverse(),
      ...newer.filter((version) => !sameLine(version)),
    ];
  };
  const passes = (version: string, against: ReadonlyArray<string>, useExceptions = false) => fixes(snapshot, name, pkg.version, against, version, useExceptions ? excepted(version, against) : undefined);
  // Malware leaves for a version old enough even if one that still has to wait would fix more: of the ones that bring
  // nothing new, those fixing the most go first. Trusted packages wait here too: a package that shipped malware can't
  // vouch for its next release.
  const leaveMalware = async () => {
    const ranked = nearestFirst(moves.filter((version) => passes(version, [])))
      .map((version) => ({ version, fixable: targets.filter((target) => passes(version, [target])) }))
      .toSorted((a, b) => b.fixable.length - a.fixable.length);
    let undated = false;
    for (const { version, fixable } of ranked) {
      const published = await catalog.published({ ...name, version });
      if (published === undefined) undated = true;
      else if (hasAged(published, config.releaseAgeDays, now)) return { fixable, fixing: [version], undated, found: true };
    }
    return { fixable: [], fixing: [], undated, found: false };
  };
  const fixTargets = (versions: ReadonlyArray<string>, useExceptions: boolean) => {
    const fixable = targets.filter((target) => versions.some((version) => passes(version, [target], useExceptions)));
    const fixing = versions.filter((version) => passes(version, fixable, useExceptions));
    return { fixable, fixing, undated: false, found: fixing.length > 0 && fixable.length > 0 };
  };
  // Exceptions only give a fix where the rule finds none without them, and only one old enough: they never change a choice
  // it can make, and nothing chosen through them needs its age justified. A too-new version doesn't count for what can be
  // fixed together either: it could hide one that can be taken now.
  const withExceptions = async () => {
    const usable = moves.filter((version) => targets.some((target) => passes(version, [target], true)));
    const needing = usable.filter((version) => !targets.some((target) => passes(version, [target])));
    if (needing.length === 0) return undefined;
    const tooNew = new Set<string>();
    const undated = new Set<string>();
    for (const version of trusted ? [] : usable) {
      const published = await catalog.published({ ...name, version });
      if (published === undefined) undated.add(version);
      else if (!hasAged(published, config.releaseAgeDays, now)) tooNew.add(version);
    }
    const waits = exceptedWaitNote(needing.filter((version) => tooNew.has(version)), `a version taken through them has to be at least ${config.releaseAgeDays} days old`)
      + exceptedWaitNote(needing.filter((version) => undated.has(version)), "without a publish date the gate can trust it can't prove its age");
    return { ...fixTargets(usable.filter((version) => !tooNew.has(version) && !undated.has(version)), true), waits };
  };
  const clean = malicious ? await leaveMalware() : fixTargets(moves, false);
  let fallback: Awaited<ReturnType<typeof withExceptions>>;
  try {
    fallback = clean.found || malicious ? undefined : await withExceptions();
  } catch (error) {
    // Only this search asks for these dates: without exceptions there'd be no fix, and the run would go on.
    return { ...base, unfixable: [], to: undefined, problem: `${pkg.name}@${pkg.version}'s fix can't be decided: ${error instanceof Error ? error.message : String(error)}`, undecided: true };
  }
  const usesExceptions = fallback?.found === true;
  const { fixable, fixing, undated } = fallback?.found === true ? fallback : clean;
  const accepted = (version: string) => (usesExceptions && !passes(version, fixable) ? [...excepted(version, fixable)].sort() : []);
  const waits = fallback?.waits ?? "";
  const unfixable = targets.filter((target) => !fixable.includes(target));
  // Every choice below skips what unreviewed advisories alone rule out: recorded on whichever move it makes, the ones
  // nearest it in `order`, the order the choice ranks the candidates in.
  const vetoes = vetoesOf(snapshot, name, pkg.version, fixable, moves);
  // Its identity blockers wait for the package's other moves (`withUnitIdentity`).
  const move = (version: string, aged: boolean, order: ReadonlyArray<string> = moves): SecurityFix => ({
    ...base,
    unfixable,
    to: { version, line: line(version), aged, major: line(version) !== line(pkg.version), blockers: [] },
    problem: undefined,
    ...vetoFields(nearestVetoes(vetoes, order, version)),
    ...(accepted(version).length > 0 ? { notes: [exceptedNote(name.name, version, accepted(version))] } : {}),
  });
  const none = (why: string): SecurityFix => ({ ...base, unfixable, to: undefined, problem: why });
  if (malicious) {
    // The order over every candidate, vetoed ones included: where each veto sits relative to the choice.
    if (fixing.length > 0) return move(fixing[0]!, true, nearestFirst(moves));
    // Waiting doesn't help a version without a date the gate trusts (an action without an immutable release): say so.
    const why = undated ? ", and a clean version without a publish date the gate can trust (an action without an immutable release, say) can't prove it" : "";
    return none(`no clean version of ${pkg.name} at least ${config.releaseAgeDays} days old to leave the malicious ${pkg.version} for${why}`);
  }
  // A refusal names what unreviewed advisories alone ruled out, judged against the targets it names.
  const refused = (why: string, named: ReadonlyArray<string>) => none(`${why}${vetoNote(vetoesOf(snapshot, name, pkg.version, named, moves))}`);
  if (fixable.length === 0) return refused(`no version above ${pkg.version} fixes ${targets.join(", ")}${waits}`, targets);
  if (fixing.length === 0) return refused(`no single version above ${pkg.version} fixes all of ${fixable.join(", ")}, though each has a fix${waits}`, fixable);
  // No wait left to weigh, so it's the lowest fix: trusted packages skip it, and `withExceptions` leaves only what's past it.
  if (trusted || usesExceptions) return move(fixing[0]!, true);
  const choice = await ruleChoice(name, fixing, catalog, config, now);
  if (choice.kind === "undated") {
    return none(`the publish time of ${choice.versions.join(", ")} (fixing, line ${choice.line}) is unknown, so the rule can't tell which fix is old enough`);
  }
  return move(choice.version, choice.aged);
}
