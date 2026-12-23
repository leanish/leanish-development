/** Verifies an applied edit against its base, with the retries a refusal allows and the cooldown it leaves. */
import type { CooldownEvaluation } from "@leanish/gate/cooldown";
import { type EvidenceOptions, heldEvidence } from "@leanish/gate/advisory-evidence";
import { EXCEPTIONS_PATH, type GateEnvironment, type GradleInputs, readSettings } from "@leanish/gate/gate";
import type { GradleInventory } from "@leanish/gate/gradle";
import { NpmRegistry, releaseSignals } from "@leanish/gate/npm-registry";
import { versionKey } from "@leanish/gate/package-version";
import type { HeldVersion } from "@leanish/gate/release-age";
import type { Tree } from "@leanish/gate/tree";
import type { ToolRunContext } from "@leanish/tool-runtime/command";
import { writeExceptionsCleanup } from "@leanish/tool-runtime/exception-cleanup";
import { referenceTransform } from "@leanish/tool-runtime/gradle-reference";
import { type GradleInventories, lockfilesOf } from "@leanish/tool-runtime/inventories";
import { isTrustedPackage } from "@leanish/gate/config";
import { assertNoPlanMarker } from "@leanish/tool-runtime/plan-blocks";

import type { PackageVersion, YoungVersion } from "./issue-model.ts";
import { removalTransform } from "./floor-gradle.ts";
import { npmWindowFor } from "./npm-window.ts";
import type { ChangePlan, PlannedHold } from "./plan.ts";
import { namedProblems, retryWithoutNamed, type ProblemMoves } from "./retry.ts";
import { referencePlan } from "./verify.ts";
import type { Execution, PlanBase, SecureItDeps } from "./execution.ts";
import { agentInput, type Content, type SkillAnswer, skillInput } from "./agent-input.ts";

/** Which held versions an execution may take: the ones its issue allows, and any trusted package's. */
export async function admitted(base: Tree, allowed: ReadonlyArray<PackageVersion>): Promise<(held: HeldVersion) => boolean> {
  const { config } = await readSettings(base);
  return (held) => isTrustedPackage(config.trustedPackages, held)
    || allowed.some((young) => versionKey(young) === versionKey(held));
}

interface VerifiedBatch {
  readonly plan: ChangePlan;
  readonly content: Content;
  readonly problems: ReadonlyArray<string>;
  readonly named: ReadonlyArray<ProblemMoves>;
  readonly leftOut: NonNullable<ChangePlan["leftOut"]>;
  /** What verification refused in the first attempt, when the agent was asked again with it. */
  readonly rejected?: ReadonlyArray<string>;
  /** Why a retry didn't run: its plan may not execute now (`disposition`). The first attempt's problems stand. */
  readonly deferred?: string;
  /** Young versions a comparison held that the execution's issue doesn't allow (`admits`); it stopped there. */
  readonly unplanned?: ReadonlyArray<string>;
}

/**
 * When the first edit fails, and the caller allows it (a fresh application, not a review's adaptation, which a restart
 * from the base would lose), ask the agent once more for the same plan with the refusal. Then restart once from the
 * same base without named package groups; never shrink malware or guess an unnamed cause.
 */
export async function verifyWithRetry(
  execution: Execution,
  base: PlanBase,
  plan: ChangePlan,
  content: Content,
  options: {
    readonly retryRejected?: boolean;
    /**
     * Which young versions its issue lets this execution take. A comparison holding any other stops it there, failed
     * or not: no retry runs what it found (`unplanned`).
     */
    readonly admits?: (held: HeldVersion) => boolean;
    /** A PR taken early: its grant's versions still young, for the warning of those the comparison doesn't hold. */
    readonly granted?: ReadonlyArray<YoungVersion>;
  } = {},
): Promise<VerifiedBatch> {
  const { context, deps, env, inventories } = execution;
  if (execution.npmFiles.size === 0 && plan.moves.some((move) => move.ecosystem === "npm")) {
    const window = await npmWindowFor(plan, context.releaseAgeDays, context.releaseAgeExclude, context.now, env.fetch, await lockfilesOf(base.tree));
    for (const [path, text] of await deps.materializeNpm(context, base.tree, plan, window.exclude)) execution.npmFiles.set(path, text);
  }
  let cooldown: CooldownEvaluation | undefined;
  const heard = (evaluation: CooldownEvaluation) => {
    cooldown = evaluation;
  };
  const unplannedIn = (): string[] => (options.admits === undefined || cooldown?.evaluated !== true
    ? []
    : cooldown.held.filter((held) => !options.admits!(held)).map((held) => `${held.name}@${held.version}`));
  const stopped = (batch: Omit<VerifiedBatch, "deferred" | "unplanned">, found: string[]): VerifiedBatch =>
    ({ ...batch, unplanned: found, deferred: `verification found young versions its issue doesn't allow: ${found.join(", ")}` });
  const first = await verifyEdit(context, deps, plan, env, inventories, base.tree, base.gradle, execution.npmFiles, heard);
  const firstFound = unplannedIn();
  if (firstFound.length > 0) return stopped({ plan, content, problems: first, named: [], leftOut: plan.leftOut ?? [] }, firstFound);
  const granted = options.granted ?? [];
  if (first.length === 0) return withCooldown(env, base.tree, { plan, content, problems: first, named: [], leftOut: plan.leftOut ?? [] }, cooldown, granted);
  let problems = first;
  let rejected: Pick<VerifiedBatch, "rejected"> = {};
  // Why the feedback attempt never reached a verification; the reduction then works from the first refusal.
  let unverified: string | undefined;
  if (options.retryRejected === true) {
    const asked = await deps.disposition({ kind: "retry", plan, of: plan });
    if (asked.kind === "defer") return { plan, content, problems: first, named: [], leftOut: plan.leftOut ?? [], deferred: asked.reason };
    context.logger.warn("secure-it: asking the agent again with the verification's refusal", { problems });
    rejected = { rejected: first };
    try {
      await deps.revert(context.workingCopy, base.tree.id);
      const again = await context.agent<ReturnType<typeof skillInput>, SkillAnswer>({
        entrypoint: "secure-it", input: await agentInput(execution, plan, base.tree, "apply", { rejected: first }),
      });
      if (again.outcome !== "applied" || again.publication == null) {
        unverified = `the agent couldn't apply: ${again.summary}`;
      } else {
        assertNoPlanMarker(again.publication.body);
        cooldown = undefined;
        problems = await verifyEdit(context, deps, plan, env, inventories, base.tree, base.gradle, execution.npmFiles, heard);
        // Only once verified, so the problems and the publication are always the same attempt's.
        content = again.publication;
        const found = unplannedIn();
        if (found.length > 0) return stopped({ plan, content, problems, named: [], leftOut: plan.leftOut ?? [], rejected: first }, found);
      }
    } catch (error) {
      unverified = `the attempt failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (unverified !== undefined) {
      context.logger.warn("secure-it: asking again didn't reach a verification", { why: unverified });
      problems = first;
    } else if (problems.length === 0) {
      return withCooldown(env, base.tree, { plan, content, problems, named: [], leftOut: plan.leftOut ?? [], ...rejected }, cooldown, granted);
    }
  }
  // A failed outcome keeps what stopped the attempt with the refusal; a passing one is never touched.
  const noted = (batch: VerifiedBatch): VerifiedBatch =>
    unverified === undefined || batch.problems.length === 0 ? batch : { ...batch, problems: [...batch.problems, `asked again with that refusal, ${unverified}`] };
  const retry = retryWithoutNamed(plan, problems);
  if (retry.plan === undefined) return noted({ plan, content, problems, named: retry.named, leftOut: retry.leftOut, ...rejected });
  const reduced = await deps.disposition({ kind: "retry", plan: retry.plan, of: plan });
  if (reduced.kind === "defer") return noted({ plan, content, problems, named: retry.named, leftOut: retry.leftOut, ...rejected, deferred: reduced.reason });
  context.logger.warn("secure-it: retrying the routine without named package groups", { leftOut: retry.leftOut });
  let answer: SkillAnswer;
  let remaining: string[];
  try {
    await deps.revert(context.workingCopy, base.tree.id);
    answer = await context.agent<ReturnType<typeof skillInput>, SkillAnswer>({
      entrypoint: "secure-it", input: await agentInput(execution, retry.plan, base.tree, "apply"),
    });
    if (answer.outcome !== "applied" || answer.publication == null) {
      return noted({ plan: retry.plan, content, problems: [`retry could not apply: ${answer.summary}`], named: retry.named, leftOut: retry.plan.leftOut ?? [], ...rejected });
    }
    assertNoPlanMarker(answer.publication.body);
    cooldown = undefined;
    remaining = [...await verifyEdit(context, deps, retry.plan, env, inventories, base.tree, base.gradle, execution.npmFiles, heard)];
    const found = unplannedIn();
    if (found.length > 0) return stopped({ plan: retry.plan, content: answer.publication, problems: remaining, named: retry.named, leftOut: retry.plan.leftOut ?? [], ...rejected }, found);
  } catch (error) {
    // After a feedback attempt, the report keeps its refusal whatever stopped the reduced one; otherwise as before.
    if (rejected.rejected === undefined) throw error;
    return noted({ plan: retry.plan, content, problems: [`retry failed: ${error instanceof Error ? error.message : String(error)}`], named: retry.named, leftOut: retry.plan.leftOut ?? [], ...rejected });
  }
  const batch = { plan: retry.plan, content: answer.publication!, problems: remaining, named: [...retry.named, ...namedProblems(retry.plan, remaining)], leftOut: retry.plan.leftOut ?? [], ...rejected };
  return noted(remaining.length === 0 ? await withCooldown(env, base.tree, batch, cooldown, granted) : batch);
}

/**
 * The verified plan with what the verifying comparison's cooldown holds (and
 * the signals and advisory evidence people weigh), or without any; a cooldown
 * the comparison couldn't evaluate is a problem, never "nothing held". A PR
 * taken early also keeps, for its warning, the granted young versions the
 * comparison doesn't hold. Both are rebuilt here from this verification alone.
 */
async function withCooldown(
  env: GateEnvironment,
  base: Tree,
  batch: VerifiedBatch,
  cooldown: CooldownEvaluation | undefined,
  granted: ReadonlyArray<YoungVersion>,
): Promise<VerifiedBatch> {
  if (cooldown?.evaluated === false) return { ...batch, problems: [`the cooldown can't be evaluated: ${cooldown.reason}`] };
  const { cooldown: _previous, granted: _previousGranted, ...rest } = batch.plan;
  const held = cooldown?.held ?? [];
  const unheld = granted.filter((young) => !held.some((entry) => versionKey(entry) === versionKey(young)));
  const plan = unheld.length === 0 ? rest : { ...rest, granted: unheld };
  if (held.length === 0) return { ...batch, plan };
  const registry = new NpmRegistry(env.fetch);
  const { config } = await readSettings(base);
  const options = { fetch: env.fetch, token: env.githubToken, now: env.now, sourceRepos: { fetch: env.fetch, overrides: config.repositories, mavenRepositories: config.maven.repositories } };
  const planned: PlannedHold[] = [];
  for (const entry of held) {
    planned.push({ ...entry, signals: entry.ecosystem === "npm" ? await npmSignals(registry, entry) : [], ...await evidenceFor(entry, options) });
  }
  return { ...batch, plan: { ...plan, cooldown: planned } };
}

/** The evidence for people, or why it couldn't be read: informative, so it never fails the verification. */
async function evidenceFor(entry: HeldVersion, options: EvidenceOptions): Promise<Pick<PlannedHold, "evidence" | "evidenceFailure">> {
  try {
    const evidence = await heldEvidence(entry, options);
    return evidence === undefined ? {} : { evidence };
  } catch (error) {
    return { evidenceFailure: error instanceof Error ? error.message : String(error) };
  }
}

async function npmSignals(registry: NpmRegistry, entry: HeldVersion): Promise<string[]> {
  try {
    return releaseSignals(await registry.packument(entry.name), entry.name, entry.version, entry.replaced);
  } catch {
    return ["registry metadata unreadable"];
  }
}

/**
 * Item 23 on the working copy as the agent left it, against `base`: on a snapshot of it, never the live working tree,
 * whose tree is then the only one publication commits. A plan that moves versions first loses the exceptions it leaves
 * unused (`exception-cleanup.ts`); a floor removal doesn't.
 */
export async function verifyEdit(
  context: ToolRunContext,
  deps: SecureItDeps,
  plan: ChangePlan,
  env: GateEnvironment,
  inventories: GradleInventories,
  base: Tree,
  baseGradle: GradleInputs["head"],
  npmFiles?: ReadonlyMap<string, string>,
  cooldown?: (evaluation: CooldownEvaluation) => void,
): Promise<string[]> {
  let candidate = await deps.snapshot(context.workingCopy);
  let head = await deps.trees.commit(context.workingCopy, candidate);
  let headGradle = await inventories.ofCommit(head);
  if (plan.kind !== "floor-removal") {
    const write = (text: string) => deps.writeFile(context.workingCopy, EXCEPTIONS_PATH, text);
    const cleaned = await writeExceptionsCleanup(base, head, { base: baseGradle, head: headGradle }, env, write);
    if (cleaned.skipped !== undefined) context.logger.warn("secure-it: unused exceptions weren't looked for", { why: cleaned.skipped });
    if (cleaned.wrote) {
      // The verified snapshot is the one with the file written, its own inventory included: a build may read any file.
      candidate = await deps.snapshot(context.workingCopy);
      head = await deps.trees.commit(context.workingCopy, candidate);
      headGradle = await inventories.ofCommit(head);
    }
  }
  let reference: GradleInventory | undefined;
  try {
    reference = await referenceOf(plan, base, baseGradle, inventories);
  } catch (err) {
    return [`the plan's Gradle reference can't be built: ${(err as Error).message}`];
  }
  const changedFiles = await deps.changedBetween(context.workingCopy, base.id, candidate);
  const links = await deps.linkProblems(context.workingCopy, base.id, candidate);
  return [...links, ...await deps.verify({
    plan, base, head, env, npmFiles, gradle: { base: baseGradle, head: headGradle }, reference, changedFiles,
    ...(cooldown === undefined ? {} : { cooldown }),
  })];
}

/**
 * The base with the plan applied by Gradle (`gradle-reference.ts`): its floors removed for a floor removal, its
 * declaration moves and floors otherwise. The base's own inventory when the plan changes nothing there, or when its
 * moves can't be applied faithfully (verification reports why).
 */
async function referenceOf(plan: ChangePlan, base: Tree, baseGradle: GradleInputs["head"], inventories: GradleInventories): Promise<GradleInventory | undefined> {
  if (baseGradle === undefined) return undefined;
  if (plan.kind === "floor-removal") {
    const floors = (plan.floorRemoval?.floors ?? []).filter((floor) => floor.ecosystem === "Maven");
    return floors.length === 0 ? baseGradle : inventories.ofCommit(base, { transform: removalTransform(floors) });
  }
  const { moves, floors, problems } = referencePlan(plan, baseGradle);
  if (problems.length > 0 || (moves.length === 0 && floors.length === 0)) return baseGradle;
  return inventories.ofCommit(base, { transform: referenceTransform(moves, floors) });
}
