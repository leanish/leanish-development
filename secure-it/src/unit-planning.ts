/** From the gate's candidates to the units a run or a review works on, and each one's plan. */
import { dirname, join } from "node:path";

import { ActionsGitHub } from "@leanish/gate/actions-github";
import { type SecurityCandidates, type SecurityFix, withProblem } from "@leanish/gate/security-candidates";
import type { NpmPeerPlanner } from "@leanish/gate/npm-peers";
import { type GateEnvironment, readSettings } from "@leanish/gate/gate";
import { type GradleInventory, gradleLocation, pinnedAmong, strictPinNote, strictPins } from "@leanish/gate/gradle";
import { gradleSourceIndex } from "@leanish/gate/gradle-sources";
import type { Tree } from "@leanish/gate/tree";
import { isExceptedNote } from "@leanish/gate/young-fixes";
import { type GradleInventories, lockfilesOf } from "@leanish/tool-runtime/inventories";
import { type RepositoryOverrides, repositoryOverrides } from "@leanish/tool-runtime/npm-overrides";

import { withGradleParents } from "./gradle-parents.ts";
import { withParents } from "./npm-parents.ts";
import { type ChangePlan, type FixWork, youngUnits, packageKey, planFor, type SecurityUnit, withUnsupportedCarriers } from "./plan.ts";
import { asError, type Execution, type PlanBase } from "./execution.ts";

/** Why each fix that can't be decided (`SecurityFix.undecided`: its publisher identity, a carrier's reads) has no move. */
export function undecidedProblems(fixes: ReadonlyArray<SecurityFix>): string[] {
  return fixes.flatMap((fix) => (fix.undecided === true && fix.problem !== undefined ? [fix.problem] : []));
}

/**
 * The run's fixes with their parents (`parentsFirst`), and the direct-peer planner that sees the npm parents they
 * added: a parent may need a peer of its own to move.
 */
export async function withParentsPlanned(found: SecurityCandidates, base: PlanBase, env: GateEnvironment, inventories: GradleInventories): Promise<{ readonly fixes: FixWork[]; readonly peers: NpmPeerPlanner | undefined }> {
  const fixes = await parentsFirst(found.fixes, base, env, inventories);
  const added = fixes.filter((fix) => fix.ecosystem === "npm" && fix.to !== undefined && !found.fixes.some((other) => other.ecosystem === "npm" && other.name === fix.name && other.from === fix.from));
  if (added.length === 0 || found.peersWith === undefined) return { fixes, peers: found.npmPeers };
  return { fixes, peers: await found.peersWith(added.map((fix) => ({ ecosystem: "npm" as const, name: fix.name, version: fix.to!.version }))) };
}

/**
 * Parents first, on every fix of the run before it's split into units (a parent's own fix may land in another unit
 * otherwise): npm parents where an override would be needed, Gradle parents where a floor would; then npm carriers
 * that would need an override are blocked. A Gradle fix of a strictly pinned coordinate is blocked before anything:
 * the pin is the owner's to move.
 */
async function parentsFirst(fixes: ReadonlyArray<SecurityFix>, base: PlanBase, env: GateEnvironment, inventories: GradleInventories): Promise<FixWork[]> {
  const lockfiles = await lockfilesOf(base.tree);
  const overrides = await overridesOf(base.tree, lockfiles);
  const { config, exceptions } = await readSettings(base.tree);
  let work = await withParents(withStrictPinsBlocked(fixes, base.gradle), { lockfiles, overrides, env, config, exceptions });
  if (base.gradle !== undefined) {
    const sources = await gradleSourceIndex(base.tree);
    work = await withGradleParents(work, { base: base.tree, gradle: base.gradle, named: sources.named, inventories, env, config });
  }
  return withUnsupportedCarriers(work, lockfiles, overrides);
}

/**
 * `fixes` with each Maven fix of a coordinate pinned strictly where it would act made non-actionable, so it's reported
 * as blocked. Where it would act: where it's vulnerable, and every configuration that declares it, since moving a
 * declaration moves it wherever it's inherited, a pinned configuration that already resolves a clean version included.
 */
export function withStrictPinsBlocked(fixes: ReadonlyArray<SecurityFix>, gradle: GradleInventory | undefined): SecurityFix[] {
  const pins = strictPins(gradle);
  return fixes.map((fix) => {
    const pinned = fix.ecosystem === "Maven" ? pinnedAmong(pins, fix.name, [...fix.locations, ...declaringLocations(gradle, fix.name)]) : [];
    return pinned.length === 0 ? fix : withProblem(fix, strictPinNote(fix.name, pinned));
  });
}

function declaringLocations(gradle: GradleInventory | undefined, name: string): string[] {
  return (gradle?.builds ?? []).flatMap((build) => build.configurations
    .filter((configuration) => configuration.declared.some((declared) => `${declared.group}:${declared.name}` === name))
    .map((configuration) => gradleLocation(build.build, configuration.id)));
}

/** The units a run or review works on, and why some of them can't run this time. */
export interface YoungSplit {
  readonly units: SecurityUnit[];
  /** Units that fail with their own error instead of running: their planning failed. */
  readonly failures: ReadonlyMap<SecurityUnit, Error>;
  /**
   * Why the grouping of held work with npm is unknown, when it is: the aged plan, which decides which of its npm roots
   * join held work, failed. No held unit with npm work runs, and no held PR with npm moves is matched or retired,
   * against the grouping without it. Held work without npm can't be joined by those roots, so it goes on.
   */
  readonly ungrouped?: Error;
}

/**
 * Whether the aged plan's npm roots could join this held unit: its work or its coupled sets have an npm package. The
 * required-young moves, their bridges and the parent and carried sets they bring are npm-only.
 */
const hasNpmWork = (unit: SecurityUnit) => unit.work.some((fix) => fix.ecosystem === "npm")
  || (unit.coupled ?? []).some((set) => set.some((key) => key.startsWith("npm|")));

/** Why a prepared unit can't run: its own failure, or, for held npm work, the failed aged plan that leaves its grouping unknown. */
export function failureOf(prepared: YoungSplit, unit: SecurityUnit): Error | undefined {
  return prepared.failures.get(unit) ?? (prepared.ungrouped !== undefined && unit.young === true && hasNpmWork(unit) ? prepared.ungrouped : undefined);
}

/**
 * The aged unit's fixes that need a young required npm companion, grouped with it.
 * When the aged unit can't be planned, it fails with that error rather than being planned again; with npm work, which
 * of its roots the young requirements would hold is unknown, so the grouping of held npm work is too, whether or not
 * held units remain (a held PR whose fix has aged since could be held again by it).
 */
export async function withRequiredYoung(execution: Execution, units: ReadonlyArray<SecurityUnit>, base: PlanBase): Promise<YoungSplit> {
  const unchanged = { units: [...units], failures: new Map<SecurityUnit, Error>() };
  const aged = units.find((unit) => unit.kind === "routine" && unit.young !== true);
  if (aged === undefined) return unchanged;
  let plan: ChangePlan;
  try {
    plan = await computePlan(execution, aged, base);
  } catch (error) {
    const failure = asError(error);
    // Only npm roots can require a young companion; without them the held grouping doesn't depend on this plan.
    const ungrouped = aged.work.some((fix) => fix.ecosystem === "npm")
      ? new Error(`the aged unit's plan, which decides which of its fixes join held work, failed: ${failure.message}`)
      : undefined;
    return { ...unchanged, failures: new Map([[aged, failure]]), ...(ungrouped === undefined ? {} : { ungrouped }) };
  }
  const moved = new Set((plan.requiredNpm ?? []).filter((target) => target.exempt).map((target) => `npm|${target.root.name}`));
  if (moved.size === 0) return unchanged;
  // requiredNpmPlan's coupled sets keep only moved packages: each young requirement joins its root and target here
  // instead, so roots requiring one young companion move together. An aged companion joins nothing: it holds no one.
  const bridges = (plan.requiredNpm ?? []).filter((target) => target.exempt).map((target) => [`npm|${target.root.name}`, `npm|${target.name}`]);
  for (;;) {
    const size = moved.size;
    for (const set of [...(plan.coupled ?? []), ...bridges]) if (set.some((key) => moved.has(key))) for (const key of set) moved.add(key);
    if (moved.size === size) break;
  }
  const held = units.filter((unit) => unit.kind === "routine" && unit.young === true);
  const stays = aged.work.filter((fix) => !moved.has(packageKey(fix)));
  const joined = youngUnits(
    [...held.flatMap((unit) => unit.work), ...aged.work.filter((fix) => moved.has(packageKey(fix)))],
    // The aged plan's sets, not only the unit's: they include what planning required npm discovered (a root that
    // needs another root's fix), which the held units keep for their own retries too.
    [...held.flatMap((unit) => unit.coupled ?? []), ...(plan.coupled ?? []).filter((set) => set.some((key) => moved.has(key)))],
    bridges,
  );
  const rest = stays.length === 0 ? [] : [{ ...aged, work: stays, coupled: (aged.coupled ?? []).filter((set) => !set.some((key) => moved.has(key))) }];
  return { units: [...units.filter((unit) => unit !== aged && !held.includes(unit)), ...rest, ...joined], failures: new Map() };
}

/**
 * The overrides of the `package.json` beside each lockfile. One that can't be read has none here: the units that change
 * its lockfile fail on it by themselves, and the others go on.
 */
async function overridesOf(tree: Tree, lockfiles: ReadonlyMap<string, unknown>): Promise<Map<string, RepositoryOverrides>> {
  const overrides = new Map<string, RepositoryOverrides>();
  for (const lockfile of lockfiles.keys()) {
    const path = join(dirname(lockfile), "package.json");
    const text = await tree.read(path);
    if (text === undefined) continue;
    let manifest: unknown;
    try {
      manifest = JSON.parse(text);
    } catch {
      continue;
    }
    overrides.set(lockfile, repositoryOverrides(manifest));
  }
  return overrides;
}

export async function planUnit(execution: Execution, unit: SecurityUnit, base: PlanBase): Promise<ChangePlan> {
  const plan = await computePlan(execution, unit, base);
  assertGateCanProve(unit, plan);
  return plan;
}

/**
 * The gate proves young npm versions from the moves it verifies without exceptions, and reads the rest as in base
 * (`gatherRequiredProofs`). So a fix chosen through an exception never justifies a young requirement, and beside any
 * other move, a companion included, it can change what that one is required to bring. A carrier can be verified for its
 * own advisories while the exception is for its bundle. With anything young, such a plan fails here, before a
 * `take-early` attempt spends its label on it, rather than guess what the gate will find; some the gate would take wait too.
 */
function assertGateCanProve(unit: SecurityUnit, plan: ChangePlan): void {
  const fixes = unit.work.filter((fix) => fix.ecosystem === "npm" && fix.to !== undefined);
  const excepted = fixes.find((fix) => (fix.notes ?? []).some(isExceptedNote));
  if (excepted === undefined) return;
  const required = (plan.requiredNpm ?? []).filter((target) => target.exempt).map((target) => `${target.name}@${target.version}`);
  const alone = plan.moves.filter((move) => move.ecosystem === "npm").length === 1 && (excepted.carries ?? []).length === 0;
  const young = [...new Set([...required, ...alone ? [] : fixes.filter((fix) => !fix.to!.aged).map((fix) => `${fix.name}@${fix.to!.version}`)])].sort();
  if (young.length === 0) return;
  throw new Error(`${excepted.name}@${excepted.to!.version} was chosen through an exception, so the gate may not justify what this plan takes that is still too new: ${young.join(", ")}. It waits until they're old enough`);
}

async function computePlan(execution: Execution, unit: SecurityUnit, base: PlanBase): Promise<ChangePlan> {
  const actions = new ActionsGitHub(execution.env.fetch, execution.env.githubToken);
  const sources = base.gradle === undefined ? undefined : await gradleSourceIndex(base.tree);
  const lockfiles = await lockfilesOf(base.tree);
  const plan = await planFor(unit.work, { lockfiles, overrides: await overridesOf(base.tree, lockfiles), gradle: base.gradle, named: sources?.named, tagCommit: (action, tag) => actions.tagCommit(action, tag) }, unit);
  return execution.deps.requiredNpm(base.tree, plan, execution.env);
}
