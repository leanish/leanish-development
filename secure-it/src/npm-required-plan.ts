/** Prove forced young npm requirements before install; every required target remains exact and independently gated. */
import { type Config, isTrustedPackage } from "@leanish/gate/config";
import type { Exceptions } from "@leanish/gate/exceptions";
import { type Evidence, inherits } from "@leanish/gate/findings";
import type { Snapshot } from "@leanish/gate/snapshot";
import { packageKey, type PackageVersion } from "@leanish/gate/package-version";
import { ActionsGitHub } from "@leanish/gate/actions-github";
import { type GateEnvironment, readSettings, snapshotOptions } from "@leanish/gate/gate";
import { npmLocation } from "@leanish/gate/inventory";
import { isObject } from "@leanish/gate/json";
import { lockedPackages, type LockedPackage } from "@leanish/gate/npm-lock";
import { identityBaseline, NpmRegistry } from "@leanish/gate/npm-registry";
import { baseOverrides, directLineConstraints } from "@leanish/gate/npm-required-overrides";
import { requiredPeerTargets } from "@leanish/gate/npm-required-peers";
import { registryConstraints } from "@leanish/gate/npm-required-gate";
import { requiredClosure, requiredPath, requiredVersions, type RequiredTarget, type RequiredNode, type RequiredProof } from "@leanish/gate/npm-required";
import { takeSnapshot } from "@leanish/gate/take-snapshot";
import type { Tree } from "@leanish/gate/tree";
import { baselineEvidence, compatibleLine, isExceptedNote, reviewedGroups } from "@leanish/gate/young-fixes";
import { lockfilesOf } from "@leanish/tool-runtime/inventories";
import { NpmGraph } from "@leanish/tool-runtime/npm-graph";

import { type ChangePlan, lockfileOf } from "./plan.ts";

export interface PlannedRequirement extends RequiredTarget {
  readonly lockfile: string;
  readonly root: RequiredNode;
}

export async function requiredNpmPlan(base: Tree, plan: ChangePlan, env: GateEnvironment): Promise<ChangePlan> {
  if (plan.malware) return plan;
  if (!plan.moves.some(isRequirementRoot)) return plan;
  const locks = await lockfilesOf(base);
  const { config, exceptions } = await readSettings(base);
  const registry = new NpmRegistry(env.fetch);
  const { proofs, targets } = await collectRequirements(base, plan, locks, registry, config, env.now());
  assertConsistentTargets(targets);
  await assertGateProves(targets, base, plan, locks, registry, config, env.now());
  if (targets.length === 0) return plan;
  const baseline = [...locks.values()].flatMap(lockedPackages);
  const snapshot = await takeSnapshot(baseline.map((pkg) => ({ ...pkg, ecosystem: "npm" as const })), snapshotOptions(config, env, new ActionsGitHub(env.fetch, env.githubToken)), requiredVersions(proofs));
  for (const target of targets) await assertSafeTarget(target, baseline, snapshot, registry, exceptions, env.now(), locks, config);
  const notes = [...new Set([...(plan.notes ?? []), ...targets.map((target) => target.reason)])];
  const distinctAdditions = companionMoves(targets, plan, locks);
  const moves = [...plan.moves, ...distinctAdditions];
  const packages = [...new Set(moves.map(packageKey))].sort();
  const coupled = [...plan.coupled ?? [], ...proofs.map((proof) =>
    [...new Set([proof.root.name, ...proof.targets.map((target) => target.name)].map((name) => `npm|${name}`))].filter((key) => packages.includes(key)))];
  return { ...plan, moves, packages, coupled, requiredNpm: targets, notes };
}

/**
 * An npm security move whose young requirements may be proved. A carrier move isn't one: the gate doesn't let a
 * bundled fix seed required-dependency proofs (`bundle-fix-proof.ts`), so a young dependency it needs fails there.
 */
function isRequirementRoot(move: ChangePlan["moves"][number]): boolean {
  return move.ecosystem === "npm" && move.advisories.length > 0 && move.carries === undefined;
}

export function requirementLocation(target: PlannedRequirement): string {
  return npmLocation(target.lockfile, target.path);
}

async function collectRequirements(base: Tree, plan: ChangePlan, locks: ReadonlyMap<string, unknown>, registry: NpmRegistry, config: Config, now: Date) {
  const roots = plan.moves.filter(isRequirementRoot);
  const proofs: RequiredProof[] = [];
  const targets: PlannedRequirement[] = [];
  for (const [lockfile, lock] of locks) {
    const overrides = await baseOverrides(base, lockfile);
    const original = (lock as { packages: Record<string, unknown> }).packages;
    const packages = structuredClone(original);
    for (const move of plan.moves.filter((move) => move.ecosystem === "npm")) {
      for (const location of move.locations) {
        const found = lockfileOf(locks, location);
        const entry = packages[found.key];
        if (found.lock !== lock || !isObject(entry)) continue;
        packages[found.key] = { ...entry, version: move.to };
      }
    }
    const verified = new Map(roots.flatMap((root) => root.locations.flatMap((location) => {
      const found = lockfileOf(locks, location);
      return found.lock === lock ? [[found.key, { name: root.name, version: root.to }] as const] : [];
    })));
    const fixed = new Set(verified.keys());
    for (const root of roots) {
      for (const location of root.locations) {
        const found = lockfileOf(locks, location);
        if (found.lock !== lock) continue;
        const proof = await requiredClosure({ name: root.name, version: root.to, path: found.key }, {
          installed: (path) => {
            const actual = packages[path];
            return isObject(actual) && typeof actual["version"] === "string" ? actual["version"] : undefined;
          },
          isTrusted: (name) => isTrustedPackage(config.trustedPackages, { ecosystem: "npm", name }),
          verifiedRoot: (path) => verified.get(path),
          registry, days: config.releaseAgeDays, now,
          placement: (parent, key, peer, optional) => {
            const existing = requiredPath(packages, parent.path, key, peer);
            if (existing !== undefined || optional) return existing;
            // New required packages can be anchored only in the repository root. Nested placement is checked after npm.
            return `node_modules/${key}`;
          },
          bundled: (path) => isObject(packages[path]) && packages[path]["inBundle"] === true,
          incoming: (node) => requiredPeerTargets(node, original, packages, registry, config, now, fixed),
          selected: (target) => { packages[target.path] = { ...(isObject(packages[target.path]) ? packages[target.path] as Record<string, unknown> : {}), name: target.name, version: target.version }; },
          constraints: async (path, name) => [
            ...await registryConstraints(packages, registry, path, name, overrides),
            ...fixed.has(path) ? [] : directLineConstraints(original, path, name, config),
          ],
        });
        if (proof.problems.length > 0) throw new Error(proof.problems.join("; "));
        proofs.push(proof);
        targets.push(...proof.targets.map((target) => ({ ...target, lockfile, root: proof.root })));
      }
    }
  }
  return { proofs, targets };
}

function assertConsistentTargets(targets: ReadonlyArray<PlannedRequirement>): void {
  for (const target of targets) {
    if (targets.some((other) => other.lockfile === target.lockfile && other.path === target.path && other.version !== target.version)) {
      throw new Error(`${target.name}: conflicting required targets at ${target.path}`);
    }
  }
}

/**
 * Refuses, before a `take-early` attempt spends its label on it, a plan with young requirements that the gate would
 * reject. The gate builds its proofs only from the roots it verifies without exceptions, with the rest as in base
 * (`gatherRequiredProofs`), so this gathers them again that way. A note names no starting version: when two versions of a
 * package move to the same one and only one needs the exception, neither counts, and the plan waits for the requirement's age.
 */
async function assertGateProves(targets: ReadonlyArray<PlannedRequirement>, base: Tree, plan: ChangePlan, locks: ReadonlyMap<string, unknown>, registry: NpmRegistry, config: Config, now: Date): Promise<void> {
  const throughException = (move: ChangePlan["moves"][number]) => (plan.notes ?? []).some((note) => isExceptedNote(note) && note.startsWith(`${move.name}@${move.to} `));
  const roots = plan.moves.filter(isRequirementRoot);
  const verified = roots.filter((root) => !throughException(root));
  if (verified.length === roots.length) return;
  const { targets: proved } = await collectRequirements(base, { ...plan, moves: verified }, locks, registry, config, now);
  const planned = (target: PlannedRequirement) => [
    ...targets.filter((other) => requirementLocation(other) === requirementLocation(target)),
    ...plan.moves.filter((move) => move.ecosystem === "npm" && move.locations.includes(requirementLocation(target))).map(({ name, to }) => ({ name, version: to })),
    ...lockedAt(locks, target),
  ][0];
  for (const target of proved) {
    const landing = planned(target);
    if (landing?.name !== target.name || landing.version !== target.version) {
      throw new Error(`${target.reason}; the gate requires ${target.name}@${target.version} at ${target.path}, because it doesn't count what a fix chosen through an exception changes, and the plan doesn't put it there`);
    }
  }
  const waits = (target: PlannedRequirement) => target.exempt
    && !lockedAt(locks, target).some((copy) => copy.name === target.name && copy.version === target.version)
    && !roots.some((root) => root.name === target.name && root.to === target.version)
    && !proved.some((other) => other.exempt && other.name === target.name && other.version === target.version);
  const unproved = targets.find(waits);
  if (unproved === undefined) return;
  throw new Error(`${unproved.reason}; ${unproved.root.name}@${unproved.root.version} needs it, but the gate can't justify the young ${unproved.name}@${unproved.version} for a fix chosen through an exception: it has to be old enough first`);
}

/** The copy that base has where `target` goes, if any. */
function lockedAt(locks: ReadonlyMap<string, unknown>, target: PlannedRequirement): ReadonlyArray<LockedPackage> {
  return lockedPackages(locks.get(target.lockfile)).filter((copy) => copy.path === target.path);
}

async function assertSafeTarget(target: PlannedRequirement, baseline: ReadonlyArray<LockedPackage>, snapshot: Snapshot, registry: NpmRegistry, exceptions: Exceptions, now: Date, locks: ReadonlyMap<string, unknown>, config: Config): Promise<void> {
  const pkg = { ecosystem: "npm" as const, name: target.name, version: target.version };
  const previous = baseline.filter((copy) => copy.name === target.name);
  const problem = addedAdvisories(snapshot, pkg, baselineEvidence(snapshot, previous.map((copy) => ({ ...pkg, version: copy.version }))));
  if (problem !== undefined) throw new Error(`${target.reason}; ${problem}`);
  const doc = await registry.packument(target.name);
  const manifest = doc.versions[target.version] as { dist?: { integrity?: string; tarball?: string } };
  // Identity is judged against the copy the requirement demonstrably replaces, at its own path, as verification
  // reads replaced copies: not another lockfile's, nor a retained one (a later retained release would widen the
  // publisher history). A copy npm drops elsewhere is judged once the change is materialized.
  const replaced = lockedPackages(locks.get(target.lockfile))
    .filter((copy) => copy.path === target.path && copy.name === target.name && copy.version !== target.version);
  const identity = await registry.identityProblems({ name: target.name, version: target.version, path: target.path, bundled: false,
    integrity: manifest.dist?.integrity, resolved: manifest.dist?.tarball }, identityBaseline(replaced), exceptions, now.toISOString().slice(0, 10));
  if (identity.length > 0) throw new Error(`${target.reason}; ${identity.join("; ")}`);
  assertDirectLine(target, locks.get(target.lockfile), config);
}

/**
 * What a required version brings that its base copies (`baseline`, their groups as inheritance evidence) don't:
 * malware (even inherited), and each advisory group not inherited from them (`inherits`), marked when only the
 * project's repository advisories publish it, or when they're all the base copies have of a reviewed one. No other
 * version is tried: the requirement names it.
 */
export function addedAdvisories(snapshot: Snapshot, pkg: PackageVersion, baseline: Evidence): string | undefined {
  const advisories = snapshot.advisories(pkg);
  const malware = [...new Set(advisories.filter((advisory) => advisory.malicious).flatMap((advisory) => advisory.ids))].sort();
  const reviewed = reviewedGroups(snapshot, pkg);
  const added = [...new Set(advisories.filter((advisory) => !advisory.malicious).map((advisory) => snapshot.group(advisory.id)))].filter((group) => !inherits(baseline, group, reviewed.has(group))).sort();
  const groups = added.map((group) => {
    const ids = [...new Set(advisories.filter((advisory) => snapshot.group(advisory.id) === group).flatMap((advisory) => advisory.ids))].sort().join(", ");
    if (!reviewed.has(group)) return `${ids} (only in the project's repository advisories, not corroborated by the sources this decision used)`;
    return baseline.has(group) ? `${ids} (the base copies have it only from the project's repository advisories)` : ids;
  });
  const parts = [...(malware.length === 0 ? [] : [`malware (${malware.join(", ")})`]), ...groups];
  return parts.length === 0 ? undefined : `required version ${pkg.name}@${pkg.version} adds ${parts.join("; ")}`;
}

function assertDirectLine(target: PlannedRequirement, lock: unknown, config: Config): void {
  if (target.path === target.root.path && target.name === target.root.name) return;
  const entries = ((lock as { packages: Record<string, unknown> }).packages);
  for (const [owner, entry] of Object.entries(entries).filter(([path]) => !path.includes("node_modules/"))) {
    if (!isObject(entry)) continue;
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      if (!isObject(entry[field]) || !(target.key in entry[field]) || requiredPath(entries, owner, target.key, false) !== target.path) continue;
      const copy = lockedPackages(lock).find((copy) => copy.path === target.path);
      if (copy !== undefined && compatibleLine(config, { ecosystem: "npm", name: target.name }, copy.version) !== compatibleLine(config, { ecosystem: "npm", name: target.name }, target.version)) throw new Error(`${target.name}: required direct companion would cross its compatible line`);
    }
  }
}

function companionMoves(targets: ReadonlyArray<PlannedRequirement>, plan: ChangePlan, locks: ReadonlyMap<string, unknown>) {
  const additions = targets.flatMap((target) => {
    const graph = new NpmGraph(locks.get(target.lockfile));
    const copy = graph.copies().find((copy) => copy.path === target.path);
    if (copy === undefined || !graph.edgesTo(target.path).some((edge) => edge.declared) || plan.moves.some((move) => move.name === target.name && move.locations.includes(requirementLocation(target)))) return [];
    return [{ ecosystem: "npm" as const, name: target.name, from: copy.version, to: target.version, mechanism: "npm-direct" as const,
      locations: [requirementLocation(target)], advisories: [], major: false, commitSha: undefined, declaredAs: copy.installedAs === copy.name ? undefined : copy.installedAs }];
  });
  const distinctAdditions = [...new Map(additions.map((move) => [JSON.stringify([move.name, move.locations]), move])).values()];
  return distinctAdditions;
}
