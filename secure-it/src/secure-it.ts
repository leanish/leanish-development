/** Security fixes and a separate proved floor-removal unit; malware first, every publication verified. */
import { fileURLToPath } from "node:url";
import { GitHubApiError } from "@leanish/agent-runtime/github/github-client";
import type { GitHubPullRequest } from "@leanish/agent-runtime/types/clients";
import type { PreparedBranch } from "@leanish/agent-runtime/types/working-copy";
import { type SecurityFix, securityCandidates } from "@leanish/gate/security-candidates";
import { readScanState, readSettings, type ScanState } from "@leanish/gate/gate";
import { namingFailures } from "@leanish/gate/http";
import { FileRepositoryAdvisoryCache } from "@leanish/tool-runtime/repository-advisory-cache";
import { BundleReader } from "@leanish/gate/npm-bundles";
import { runProcess } from "@leanish/gate/process";
import { gitTree, type Tree, workingTree } from "@leanish/gate/tree";
import type { ToolHandlers, ToolRunContext } from "@leanish/tool-runtime/command";
import { writeLocalFile } from "@leanish/tool-runtime/local-files";
import { candidateTree, changedBetween, fileState, linkProblems, snapshotCandidate } from "@leanish/tool-runtime/git-copies";
import { sandboxedGradleInventories } from "@leanish/tool-runtime/inventories";
import { runSandboxed, sandboxWritable } from "@leanish/tool-runtime/sandboxed";
import { ensureOsvScanner, verifyingRun } from "@leanish/tool-runtime/osv-scanner";
import { prepareUnitBranch } from "@leanish/tool-runtime/branches";
import { branchFor, topicOf } from "@leanish/tool-runtime/own-pr";
import { inspectOwnership, type Ours, samePlan } from "@leanish/tool-runtime/ownership";
import { publicationParent, revertToBase } from "@leanish/tool-runtime/reconcile";
import { closeAndDelete, ownOpenPullRequests, publishNew, publishUpdate, rewriteText } from "@leanish/tool-runtime/publication";
import { isTrustedPackage } from "@leanish/gate/config";
import { isExceptedNote } from "@leanish/gate/young-fixes";
import { assertNoPlanMarker } from "@leanish/tool-runtime/plan-blocks";
import { assertNoUndecidedMoves, byPackage } from "@leanish/tool-runtime/undecided-moves";

import { assessmentOf, decisionMoves, type PlannedUnit } from "./issue-assessment.ts";
import { type PackageVersion, subjectId, type YoungVersion } from "./issue-model.ts";
import { observationsOf } from "./issue-observations.ts";
import { postNotice } from "./issue-notices.ts";
import { syncIssues } from "./issue-sync.ts";
import { attemptBranches, currentIssueOf, type Disposition, inactiveLabelNotices, issueDisposition, type Tracking, type TrackedExecution, UNSETTLED } from "./issue-tracking.ts";
import { type AttemptPatch, endAttempt, recoverAttempts, settleAttempt, showPullRequest } from "./issue-attempts.ts";
import { EarlyPrs, takenEarlyOf, trackedIssueOf } from "./decision-issues.ts";
import { datedYoung } from "./issue-review.ts";
import { trackingContent, withTrackedIssue } from "./issue-text.ts";
import { probeOnBase } from "./floor-probe.ts";
import { type ComputedRemoval, floorsOf } from "./floor-removal.ts";
import { materializeOnBase } from "./npm-materialize.ts";
import { requiredNpmPlan } from "./npm-required-plan.ts";
import { planDigest, planOf, withPlanSection } from "./plan-block.ts";
import { type ChangePlan, coupledWork, packageKey, type SecurityUnit, type Selection } from "./plan.ts";
import { planningCause } from "./planning-cause.ts";
import { verifyPlan } from "./verify.ts";
import { youngAt } from "./young-at.ts";
import { asError, attemptClient, decisionIdOf, eligibleAtOf, type Execution, issueCleaner, type PlanBase, publicationOf, RULES, type SecureItDeps } from "./execution.ts";
import { agentInput, type SkillAnswer, skillInput } from "./agent-input.ts";
import { failureOf, planUnit, undecidedProblems, withParentsPlanned, withRequiredYoung, type YoungSplit } from "./unit-planning.ts";
import { applyRemoval, computeRemoval } from "./floor-unit.ts";
import { admitted, verifyEdit, verifyWithRetry } from "./edit-verification.ts";
import { review } from "./review.ts";

const PROCEED: Disposition = { kind: "proceed" };

const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url));

export function defaultDeps(): SecureItDeps {
  return {
    publicationParent,
    fileState,
    requiredNpm: requiredNpmPlan,
    materializeNpm: materializeOnBase,
    floorProbe: probeOnBase,
    gate: async (context) => {
      // Outside everything sandboxed commands can write, and checked right before each run.
      const writable = sandboxWritable(context);
      const osv = await ensureOsvScanner(context.config.dirs.state, writable);
      return { run: verifyingRun(runProcess, osv), fetch: namingFailures(context.fetch), now: () => new Date(), osvScanner: osv.path, githubToken: context.readToken, bundles: new BundleReader(), repositoryAdvisoryCache: new FileRepositoryAdvisoryCache(context.config.dirs.state, writable, context.readToken) };
    },
    gradle: (context) => sandboxedGradleInventories(context.isolation, context.workingCopy),
    trees: { commit: (workingCopy, sha) => gitTree(workingCopy.path, sha, runProcess, workingCopy.gitDir), working: (workingCopy) => workingTree(workingCopy.path) },
    scan: readScanState,
    candidates: securityCandidates,
    // Every plan executes as it always did; the issue flow decides otherwise.
    disposition: async () => PROCEED,
    npm: (context, args) => runSandboxed(context.isolation, { workingCopy: context.workingCopy, command: ["npm", ...args] }),
    verify: verifyPlan,
    snapshot: (workingCopy) => snapshotCandidate(workingCopy),
    candidateTree: (workingCopy) => candidateTree(workingCopy),
    changedBetween: (workingCopy, base, sha) => changedBetween(workingCopy, base, sha),
    linkProblems: (workingCopy, base, sha) => linkProblems(workingCopy, base, sha),
    writeFile: (workingCopy, path, content) => writeLocalFile(workingCopy.path, path, content),
    revert: (workingCopy, baseSha) => revertToBase(workingCopy, baseSha),
  };
}

export function secureIt(deps: SecureItDeps = defaultDeps()): ToolHandlers {
  return {
    tool: "secure-it",
    skills: { dirs: [SKILLS_DIR], entrypoints: ["secure-it"], support: [] },
    run: (context) => run(context, deps),
    review: (context) => review(context, deps),
  };
}

async function run(context: ToolRunContext, deps: SecureItDeps): Promise<Readonly<Record<string, unknown>>> {
  const env = await deps.gate(context);
  const inventories = deps.gradle(context);
  const tree = await deps.trees.commit(context.workingCopy, context.workingCopy.headSha);
  const base = { tree, gradle: await inventories.ofCommit(tree) };
  const scanned = await deps.scan(tree, env, { head: base.gradle });
  const found = await deps.candidates(tree, env, { head: base.gradle }, scanned);
  // A fix that can't be decided (its publish times, its publisher identity, a carrier's reads) has no move, so its package is blocked, but
  // nothing refused it: it's a check that failed, reported as an error, so the run reads as one that broke, while the
  // other units still go on.
  // Spread last in every result, so no unit's own keys can replace it.
  const undecided = undecidedProblems(found.fixes);
  const report = { gaps: found.gaps.length, ...((found.notes?.length ?? 0) === 0 ? {} : { notes: found.notes }) };
  if (found.incomplete.length > 0) return { ...report, outcome: "incomplete", incomplete: found.incomplete, ...errorsOf(undecided) };
  const planned = await withParentsPlanned(found, base, env, inventories);
  const selection = await coupledWork(planned.fixes, planned.peers);
  const waiting = selection.blocked.flatMap((group) => group.reasons);
  // A direct-peer set whose checks failed is the same: an error, and its packages' PRs are kept.
  const failedChecks = [...undecided, ...(selection.undecided ?? []).map((set) => set.reason)];
  const undecidedPackages = byPackage([
    ...found.fixes.filter((fix) => fix.undecided === true).map((fix) => [packageKey(fix), fix.carries === undefined ? "fix" : "carrier move"] as const),
    ...(selection.undecided ?? []).flatMap((set) => set.packages.map((key) => [key, "direct-peer set"] as const)),
  ]);

  const execution: Execution = { context, deps, env, inventories, publication: publicationOf(context, deps), authorize: (target) => deps.disposition(target), branches: new Set<string>(), early: new EarlyPrs({ issues: context.issues, repo: context.repo.repo, base: context.base, trust: context.trust }) };
  const listed = await ownOpenPullRequests(context.github, RULES, context.repo.repo, context.base, context.login, execution.branches);
  const results: Readonly<Record<string, unknown>>[] = [];
  // Metadata first (no Gradle): the units and their plans. Then the issues decide what may execute.
  const prepared = await withRequiredYoung(execution, selection.units, base);
  let tracking: Tracking | Error;
  try {
    tracking = await trackIssues(execution, {
      tree, scanned, complete: found.incomplete.length === 0 && found.gaps.length === 0, prepared, blocked: selection.blocked,
      undecided: undecidedCauses(found.fixes, selection.undecided ?? []), own: listed, base,
    });
  } catch (error) {
    // Nothing executes without its issue: a sync that failed defers every unit this run, saying why.
    tracking = asError(error);
    context.logger.warn("secure-it: the issues couldn't be synced; nothing executes this run", { error: tracking.message });
  }
  // A sync that failed is a broken integration (a missing Issues permission, say): an error, so the run reads as one
  // that broke. One that didn't settle is retryable state: a note, so a summary still shows nothing executed.
  const unsynced = tracking instanceof Error ? `the issues couldn't be synced: ${tracking.message}` : undefined;
  const unsettled = !(tracking instanceof Error) && !tracking.sync.settled ? UNSETTLED : undefined;
  const errors = errorsOf([...failedChecks, ...(unsynced === undefined ? [] : [unsynced])]);
  // A PR taken early whose granted versions all aged is retired before any unit runs, as review would: this run plans
  // that work afresh, so no second PR for it opens beside it.
  const retired = tracking instanceof Error
    ? { own: listed, stuck: new Set<string>() }
    : await withoutAgedEarly(execution, listed, tracking, scanned.settings.config);
  const own = retired.own;
  // A unit with a package of an early PR that couldn't be retired waits this run, so no second PR opens beside that one.
  const waits = (unit: SecurityUnit) => unit.work.some((fix) => retired.stuck.has(packageKey(fix)));
  const governed: Execution = tracking instanceof Error
    ? { ...execution, authorize: untracked(execution, tracking) }
    : { ...execution, tracking, authorize: trackedDisposition(execution, tracking) };
  const { units } = prepared;
  for (const unit of units) {
    if (waits(unit) && !prepared.failures.has(unit)) {
      results.push({ topic: unit.topic, outcome: "deferred", reason: "a PR taken early for its packages couldn't be retired this run" });
      continue;
    }
    try {
      const failure = failureOf(prepared, unit);
      if (failure !== undefined) throw failure;
      results.push(await runUnit(governed, unit, base, own, undecidedPackages));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      context.logger.warn("secure-it: a unit failed", { topic: unit.topic, error: detail });
      results.push({ topic: unit.topic, outcome: "failed", detail });
    }
  }
  if (!found.fixes.some((fix) => fix.malicious) && (await floorsOf(tree)).some((floor) => floor.purpose === "security")) {
    // A run whose issues couldn't be synced, or didn't settle, executes nothing, a floor removal included.
    const held = unsynced ?? unsettled;
    if (held !== undefined) {
      results.push({ topic: "floor-removal", outcome: "deferred", reason: held });
    } else {
      try {
        const removal = await computeRemoval(execution, base);
        results.push(removal.plan === undefined
          ? { topic: "floor-removal", outcome: "nothing-to-remove", notes: removal.notes }
          : await runRemoval(execution, removal, base, own));
      } catch (err) {
        results.push({ topic: "floor-removal", outcome: "failed", detail: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  if (results.length === 0) {
    const notes = [...new Set([...(found.notes ?? []), ...(unsettled === undefined ? [] : [unsettled])])];
    return { ...report, outcome: "nothing-to-fix", ...(notes.length === 0 ? {} : { notes }), waiting, blocked: selection.blocked, units: [], ...errors };
  }
  const outcome = results.length === 1 ? results[0]! : { outcome: "completed" };
  const unitNotes = Array.isArray(outcome["notes"]) ? outcome["notes"] : [];
  const notes = [...new Set([...(found.notes ?? []), ...unitNotes, ...(unsettled === undefined ? [] : [unsettled])])];
  return { ...report, ...outcome, ...(notes.length === 0 ? {} : { notes }), waiting, blocked: selection.blocked, units: results, ...errors };
}

/**
 * What failed for each package a check left undecided (`undecidedPackages`' sources), by full package key, as an issue
 * shows a planning failure (`planningCause`: its first line, credentials redacted).
 */
function undecidedCauses(fixes: ReadonlyArray<SecurityFix>, peers: ReadonlyArray<{ readonly packages: ReadonlyArray<string>; readonly reason: string }>): Map<string, string> {
  const causes = new Map<string, string[]>();
  const add = (key: string, why: string) => causes.set(key, [...new Set([...causes.get(key) ?? [], planningCause(why)])]);
  // A carrier's packages wait with it, as for a planning failure (`trackIssues`): its issue says what failed too.
  for (const fix of fixes) {
    if (fix.undecided !== true || fix.problem === undefined) continue;
    for (const key of [packageKey(fix), ...(fix.carries ?? []).map((carried) => packageKey({ ecosystem: fix.ecosystem, name: carried.name }))]) add(key, fix.problem);
  }
  for (const set of peers) for (const key of set.packages) add(key, set.reason);
  return new Map([...causes].map(([key, why]) => [key, why.join("; ")]));
}

/** The run's `errors` field: checks that failed, each once, when there are any. */
function errorsOf(problems: ReadonlyArray<string>): { readonly errors?: ReadonlyArray<string> } {
  return problems.length > 0 ? { errors: [...new Set(problems)] } : {};
}

/**
 * An open PR of the same plan keeps its commits; its plan section is rewritten when what it says (notes) changed, and
 * its `Tracks` line when `issue`, its decision's current one, isn't the one it names (a reference closed that one, say).
 * Only the notes come from the recomputed plan: the rest, such as the cooldown hold its verification recorded (a
 * fresh plan has none yet), stays as published. Compared as written (`withPlanSection`), so evidence that no longer fits
 * with the new notes gives way there instead of failing the comparison.
 */
async function refreshText(execution: Execution, pr: GitHubPullRequest, plan: ChangePlan, issue?: number): Promise<void> {
  const previous = planOf(pr.body);
  if (previous === undefined) return;
  const refreshed = withNotesOf(previous, plan);
  const rewrite = (body: string) => withPlanSection(issue === undefined ? body : withTrackedIssue(body, issue), refreshed);
  if (rewrite(pr.body) === withPlanSection(pr.body, previous)) return;
  await rewriteText(execution.publication, pr.number, pr.headSha, rewrite);
}

/** The issue an open PR of `plan` should name; undefined for one taken early, whose line names its attempt's issue. */
async function issueToName(execution: Execution, pr: GitHubPullRequest, plan: ChangePlan): Promise<number | undefined> {
  if (execution.tracking === undefined || takenEarlyOf(pr.body) || await execution.early.is(pr, plan)) return undefined;
  return currentIssueOf(execution.tracking, plan);
}

/** `published` with `recomputed`'s notes (a floor removal's own, or the plan's). */
function withNotesOf(published: ChangePlan, recomputed: ChangePlan): ChangePlan {
  if (published.floorRemoval !== undefined && recomputed.floorRemoval !== undefined) {
    return { ...published, floorRemoval: { ...published.floorRemoval, notes: recomputed.floorRemoval.notes } };
  }
  const { notes: _published, ...rest } = published;
  // What an exception covers is about the exceptions of the PR's own commit, which can lack one that base has now.
  const covered = (published.notes ?? []).filter(isExceptedNote);
  const notes = [...(recomputed.notes ?? []).filter((note) => !isExceptedNote(note) || covered.includes(note)), ...covered.filter((note) => recomputed.notes?.includes(note) !== true)];
  return recomputed.notes === undefined && notes.length === 0 ? rest : { ...rest, notes };
}

async function runRemoval(execution: Execution, removal: ComputedRemoval, base: PlanBase, own: ReadonlyArray<GitHubPullRequest>): Promise<Readonly<Record<string, unknown>>> {
  const plan = removal.plan!;
  const owned = await recognisedPlans(execution, own, { plan });
  const already = owned.find((candidate) => samePlan(candidate, planDigest(plan), digestOf));
  const report = { topic: plan.topic, packages: plan.packages, notes: removal.notes };
  if (already !== undefined) {
    const { pr } = already;
    await refreshText(execution, pr, plan);
    return { ...report, outcome: "already-open", pullRequest: pr.url };
  }
  const disposition = await execution.authorize({ kind: "removal", plan });
  if (disposition.kind === "defer") return { ...report, outcome: "deferred", reason: disposition.reason };
  const reusable = owned[0]?.pr;
  const prepared = await preparePlan(execution, plan, reusable, own, base.tree.id);
  const content = await applyRemoval(execution, removal);
  const { problems } = await verifyEdit(execution, base, plan);
  if (problems.length > 0) return { ...report, outcome: "verification-failed", problems };
  if (reusable !== undefined) {
    const { pr } = await publishUpdate(execution.publication, prepared, reusable.number, content, 0);
    return { ...report, outcome: "updated", pullRequest: pr.url };
  }
  const pr = await publishNew(execution.publication, prepared, content);
  return { ...report, outcome: pr === undefined ? "nothing-changed" : "published", ...(pr === undefined ? {} : { pullRequest: pr.url }) };
}

async function runUnit(
  execution: Execution,
  unit: SecurityUnit,
  base: PlanBase,
  own: ReadonlyArray<GitHubPullRequest>,
  undecided: ReadonlyMap<string, ReadonlyArray<string>>,
): Promise<Readonly<Record<string, unknown>>> {
  const plan = await planUnit(execution, unit, base);
  const owned = await recognisedPlans(execution, own, { unit, plan });
  const already = owned.find((candidate) => samePlan(candidate, planDigest(plan), digestOf));
  const reused = already ?? owned[0];
  const details = { topic: plan.topic, packages: plan.packages, notes: plan.notes ?? [] };
  if (await hasReadyEarlyPr(execution, own, plan)) {
    return { ...details, outcome: "deferred", reason: "a person marked the early PR ready" };
  }
  if (reused !== undefined) assertNoUndecidedMoves(planOf(reused.pr.body)?.moves, undecided);
  if (already !== undefined) {
    const { pr } = already;
    await refreshText(execution, pr, plan, await issueToName(execution, pr, plan));
    return { ...details, outcome: "already-open", pullRequest: pr.url };
  }
  // Before its issue is asked: a unit that can't run must not use up a person's `take-early`.
  const agentFailure = execution.context.agentFailure();
  if (agentFailure !== undefined) return { ...details, outcome: "deferred", reason: `the coding agent already failed in this run (${agentFailure})` };
  const disposition = await execution.authorize({ kind: "unit", plan, ...(owned[0] === undefined ? {} : { branch: owned[0].pr.headRef }) });
  if (disposition.kind === "defer") return { ...details, outcome: "deferred", reason: disposition.reason };
  const tracked = disposition.tracked;
  if (tracked === undefined) throw new Error("a version unit can't execute without its decision's issue");
  const attempt = tracked.attempt;
  if (attempt === undefined) return executeUnit(execution, plan, base, owned[0], own, details, tracked);
  // One grant runs one attempt; every post-start failure is settled here or recovered next run.
  let result: Readonly<Record<string, unknown>>;
  try {
    result = await executeUnit(execution, plan, base, owned[0], own, details, tracked);
    await settleAttempt(attemptClient(execution), tracked.issue, attempt.id, attemptPatchOf(result), tracked.assessment);
  } catch (error) {
    // A publication can fail after its PR exists (a label, say): that PR is the attempt's, still running.
    await endAttempt(attemptClient(execution), tracked.issue, attempt.id, tracked.assessment).catch((failure: unknown) => {
      execution.context.logger.warn("secure-it: an early attempt couldn't be ended", { issue: tracked.issue, error: asError(failure).message });
    });
    throw error;
  }
  return result;
}

/** A unit its issue lets execute: applied, verified and published. */
async function executeUnit(
  execution: Execution,
  plan: ChangePlan,
  base: PlanBase,
  owned: Ours | undefined,
  own: ReadonlyArray<GitHubPullRequest>,
  details: Readonly<Record<string, unknown>>,
  tracked: TrackedExecution,
): Promise<Readonly<Record<string, unknown>>> {
  const { context, publication } = execution;
  const reusable = owned?.pr;
  const prepared = await preparePlan(execution, plan, reusable, own, base.tree.id, reusable === undefined ? tracked.attempt?.branch : undefined);
  const { input, npmFiles } = await agentInput(execution, plan, base.tree, "apply");
  const answer = await context.agent<ReturnType<typeof skillInput>, SkillAnswer>({ entrypoint: "secure-it", input });
  if (answer.outcome !== "applied" || answer.publication == null) return { ...details, outcome: "cannot-apply", summary: answer.summary };
  assertNoPlanMarker(answer.publication.body);
  const admits = await admitted(base.tree, tracked.young);
  // Only a grant's versions warn: an eligible decision's `young` are trusted exceptions, which need no warning.
  const granted = tracked.attempt === undefined ? [] : await grantedYoung(execution, base.tree, tracked.young);
  const verified = await verifyWithRetry(execution, base, plan, answer.publication, npmFiles, { retryRejected: true, admits, granted });
  const checked = {
    ...details, notes: verified.plan.notes ?? [], packages: verified.plan.packages, named: verified.named, leftOut: verified.leftOut,
    ...(verified.rejected === undefined ? {} : { rejected: verified.rejected }),
  };
  if (verified.unplanned !== undefined) {
    // Verification found a young version planning didn't choose (a transitive move, say): its issue never allowed it.
    const unplanned = verified.unplanned;
    const next = tracked.attempt === undefined
      ? "a run tries again, and goes ahead once they're past the wait"
      : "this `take-early` attempt has ended; a new reason and label authorize another, or a run goes ahead once they're past the wait";
    await postNotice({ issues: context.issues, repo: context.repo.repo, clean: issueCleaner(context) }, tracked.issue, `unplanned-young:${unplanned.join(",")}`,
      `secure-it applied this decision, but verification found young versions it didn't plan: ${unplanned.map((entry) => `\`${entry}\``).join(", ")}. Nothing was published; ${next}.`);
    return { ...checked, outcome: "deferred", reason: `verification found young versions its issue #${tracked.issue} doesn't allow: ${unplanned.join(", ")}`, problems: verified.problems };
  }
  if (verified.deferred !== undefined) return { ...checked, outcome: "deferred", reason: verified.deferred, problems: verified.problems };
  if (verified.problems.length > 0) return { ...checked, outcome: "verification-failed", problems: verified.problems };
  const published = trackingContent(verified.content, tracked.issue, tracked.attempt !== undefined);
  const content = { ...published, body: withPlanSection(published.body, verified.plan) };
  // An ordinary unit's PR shows on its issue at once, only when it carries the whole decision (a retry can reduce it).
  const show = async (pr: { readonly number: number; readonly url: string }) => {
    if (tracked.attempt === undefined && decisionIdOf(verified.plan) === decisionIdOf(plan)) await showPublished(execution, tracked, pr);
  };
  if (reusable !== undefined) {
    const { pr } = await publishUpdate(publication, prepared, reusable.number, content, 0);
    await show({ number: pr.number, url: pr.url });
    return { ...checked, outcome: "updated", pullRequest: pr.url, number: pr.number };
  }
  const created = await publishNew(publication, prepared, content);
  if (created !== undefined) await show({ number: created.number, url: created.url });
  return created === undefined
    ? { ...checked, outcome: "nothing-changed", summary: answer.summary }
    : { ...checked, outcome: "published", pullRequest: created.url, number: created.number };
}

/** A grant's versions still young now, dated, as review reads them: for the early PR's warning. */
async function grantedYoung(execution: Execution, base: Tree, grant: ReadonlyArray<PackageVersion>): Promise<YoungVersion[]> {
  const { config } = await readSettings(base);
  return datedYoung(grant, {
    now: execution.context.now,
    trusted: (pkg) => isTrustedPackage(config.trustedPackages, pkg),
    eligibleAt: eligibleAtOf(execution, config),
  });
}

/**
 * The PR an ordinary unit just published, or redid, with its whole decision, shown on its issue now rather than at the
 * next run's sync. The PR exists either way, so a write that fails (a rate limit too: whatever the run does next meets
 * it) is logged, never the unit's failure.
 */
async function showPublished(execution: Execution, tracked: TrackedExecution, pr: { readonly number: number; readonly url: string }): Promise<void> {
  await showPullRequest(attemptClient(execution), tracked.issue, pr, tracked.assessment).catch((error: unknown) => {
    execution.context.logger.warn("secure-it: a published PR couldn't be shown on its issue; the next run's sync shows it", { issue: tracked.issue, pr: pr.number, error: asError(error).message });
  });
}

/** How a unit's result ends (or continues) the early attempt it ran. */
function attemptPatchOf(result: Readonly<Record<string, unknown>>): AttemptPatch {
  switch (result["outcome"]) {
    case "published":
    case "updated":
      return { pr: result["number"] as number };
    case "cannot-apply":
      return { outcome: "agent-refused" };
    case "deferred":
      return { outcome: "deferred" };
    default:
      return { outcome: "failed" };
  }
}

/** The run's own PRs after retiring aged early ones, and the packages of any whose retirement failed (`withoutAgedEarly`). */
interface AgedEarlyRetired {
  readonly own: GitHubPullRequest[];
  readonly stuck: ReadonlySet<string>;
}

/**
 * `own` without the PRs taken early whose granted versions have all aged, each closed as review graduates one, its
 * attempt ended and its label returned. Early is what the issue records (a running attempt that is the PR's), not the
 * gate's cooldown, which can hold nothing for a version new only where it arrives. Only the tool's own drafts: one a
 * person marked ready, or someone pushed to, stays theirs.
 */
async function withoutAgedEarly(execution: Execution, own: ReadonlyArray<GitHubPullRequest>, tracking: Tracking, config: ScanState["settings"]["config"]): Promise<AgedEarlyRetired> {
  const { context } = execution;
  const eligibleAtFor = eligibleAtOf(execution, config);
  const aged = async (pkg: PackageVersion) => {
    if (isTrustedPackage(config.trustedPackages, pkg)) return true;
    const at = await eligibleAtFor(pkg).catch(() => undefined);
    return !youngAt(at, context.now);
  };
  // A rate limit stops the run as before, wherever it comes from: going on would only spend more of the limit.
  const rateLimited = (error: unknown) => error instanceof GitHubApiError && error.reason === "rate limited";
  const kept: GitHubPullRequest[] = [];
  const stuck = new Set<string>();
  for (const pr of own) {
    const number = trackedIssueOf(pr.body);
    const record = tracking.sync.tracked.find((issue) => issue.number === number)?.record;
    const attempt = record?.attempts.find((entry) => entry.pr === pr.number && entry.outcome === undefined);
    const grant = record?.grant;
    // One PR's retirement failing (someone pushed to it or closed it meanwhile) leaves that PR as it is this run, never
    // the run: other units and floor removal still go on, but its packages' units wait, so no second PR opens beside it.
    let closed: Awaited<ReturnType<typeof closeAndDelete>> | undefined;
    try {
      const retire = number !== undefined && attempt !== undefined && grant?.labelEventId === attempt.grantEventId
        && (await Promise.all(grant.young.map(aged))).every(Boolean) && pr.isDraft && inspectOwnership(execution.publication, pr).kind === "ours";
      if (retire) {
        closed = await closeAndDelete(execution.publication, pr.number, pr.headSha,
          "Every version this PR was taken early for is now past the release-age wait. secure-it retires this draft: this run plans that work again from the base branch, with fresh checks.",
          { onlyDraft: true });
      }
    } catch (error) {
      if (rateLimited(error)) throw error;
      // A failure after the close itself went through (its comment, its branch) still leaves the PR closed: read back.
      const now = number === undefined || attempt === undefined ? undefined
        : await execution.publication.github.getPullRequest({ repo: execution.publication.repo, number: pr.number }).catch((read: unknown) => {
          if (rateLimited(read)) throw read;
          return undefined;
        });
      if (now?.state === "closed") closed = "closed";
      else for (const pkg of planOf(pr.body)?.packages ?? []) stuck.add(pkg);
      context.logger.warn(closed === undefined
        ? "secure-it: a PR taken early couldn't be retired; it stays as it is this run, and its packages wait"
        : "secure-it: a PR taken early is closed, but retiring it didn't finish", { pr: pr.number, error: asError(error).message });
    }
    if (closed === undefined || closed === "not-draft") {
      kept.push(pr);
      continue;
    }
    // Closed: its attempt ends here, or, if that write fails, at the next run's recovery from the PR's history. The issue
    // then reads as ready until a new PR publishes (`settleAttempt` renders it without the closed one).
    await settleAttempt(attemptClient(execution), number!, attempt!.id, { outcome: "pr-closed" }, tracking.assessment).catch((error: unknown) => {
      if (rateLimited(error)) throw error;
      context.logger.warn("secure-it: a retired PR's attempt couldn't be ended; the next run's recovery ends it", { pr: pr.number, error: asError(error).message });
    });
  }
  return { own: kept, stuck };
}

/**
 * The plan's branch: the reused PR's, captured with its history and redone from a clean, detached base; or a fresh one,
 * the `reserved` one when an early attempt recorded it.
 */
function preparePlan(execution: Execution, plan: ChangePlan, reusable: GitHubPullRequest | undefined, own: ReadonlyArray<GitHubPullRequest>, baseSha: string, reserved?: string): Promise<PreparedBranch> {
  return prepareUnitBranch(execution.publication, {
    topic: plan.topic, reusable, own, taken: execution.branches, baseSha, now: execution.context.now, revert: execution.deps.revert,
    ...(reserved === undefined ? {} : { reserved }),
  });
}

/** The digest of the plan a body records, for `samePlan`; undefined when it has none secure-it can read. */
function digestOf(body: string): string | undefined {
  const plan = planOf(body);
  return plan === undefined ? undefined : planDigest(plan);
}

/**
 * The plan's open PRs that are still the tool's (`inspectOwnership`), matched by the plan their body records.
 */
async function recognisedPlans(execution: Execution, own: ReadonlyArray<GitHubPullRequest>, target: { readonly plan: ChangePlan; readonly unit?: SecurityUnit }): Promise<Ours[]> {
  const owned: Ours[] = [];
  for (const pr of own) {
    if (topicOf(RULES, pr.headRef) === undefined) continue;
    const ownership = inspectOwnership(execution.publication, pr);
    const plan = ownership.kind === "ours" ? planOf(pr.body) : undefined;
    if (ownership.kind !== "ours" || plan === undefined) continue;
    if (matchesPlan(target, { pr, plan, early: await execution.early.is(pr, plan) })) owned.push(ownership);
  }
  return owned;
}

/**
 * Whether a person marked ready a PR taken early for this decision. Not limited to the tool's own PRs: one whose state
 * they also removed can't be changed any more, but the decision is still in their hands.
 */
async function hasReadyEarlyPr(execution: Execution, own: ReadonlyArray<GitHubPullRequest>, target: ChangePlan): Promise<boolean> {
  for (const pr of own) {
    if (pr.isDraft || topicOf(RULES, pr.headRef) === undefined) continue;
    const plan = planOf(pr.body);
    if (plan !== undefined && plan.kind === target.kind && decisionIdOf(plan) === decisionIdOf(target) && await execution.early.is(pr, plan)) return true;
  }
  return false;
}

/** Early PRs carry exact decisions; eligible ordinary PRs can reconcile their kind and full recorded topic. */
function matchesPlan(target: { readonly plan: ChangePlan; readonly unit?: SecurityUnit }, candidate: { readonly pr: GitHubPullRequest; readonly plan: ChangePlan; readonly early: boolean }): boolean {
  if (target.plan.kind !== candidate.plan.kind) return false;
  if (candidate.early) return decisionIdOf(target.plan) === decisionIdOf(candidate.plan);
  if (target.unit?.young === true || takenEarlyOf(candidate.pr.body)) return false;
  return target.plan.topic === candidate.plan.topic;
}

/** What the run's issue flow reads: the shared scan, its units planned from metadata, and what blocked others. */
interface TrackingInputs {
  readonly tree: Tree;
  readonly scanned: ScanState;
  readonly complete: boolean;
  readonly prepared: YoungSplit;
  readonly blocked: Selection["blocked"];
  /** What failed for each package a check left undecided (`undecidedCauses`). */
  readonly undecided: ReadonlyMap<string, string>;
  readonly own: ReadonlyArray<GitHubPullRequest>;
  readonly base: PlanBase;
}

/**
 * The open PRs a unit's run could reuse: one someone else pushed to is left out, so no issue names it.
 */
function reusable(execution: Execution, own: ReadonlyArray<GitHubPullRequest>): GitHubPullRequest[] {
  return own.filter((pr) => topicOf(RULES, pr.headRef) !== undefined && inspectOwnership(execution.publication, pr).kind === "ours");
}

/** Observes, assesses and syncs the tool's issues for this run (`issue-tracking.ts`). */
async function trackIssues(execution: Execution, inputs: TrackingInputs): Promise<Tracking> {
  const { context } = execution;
  const { config } = inputs.scanned.settings;
  // A unit whose planning fails is left out, and the assessment is incomplete: its findings stay tracked (as
  // unassessed) and no issue is retired for it. The unit plans again when it runs: it fails there only if the error
  // persists, so a transient one leaves just this warning and the unassessed issue.
  const planned: PlannedUnit[] = [];
  const planningCauses = new Map<string, string>();
  let complete = inputs.complete;
  const failed = (unit: SecurityUnit, error: Error) => {
    complete = false;
    const packages = [...unit.work.map(packageKey), ...(unit.coupled ?? []).flat(),
      ...unit.work.flatMap((fix) => (fix.carries ?? []).map((carried) => packageKey({ ecosystem: fix.ecosystem, name: carried.name })))];
    const cause = planningCause(error.message);
    for (const key of packages) if (!planningCauses.has(key)) planningCauses.set(key, cause);
  };
  for (const unit of inputs.prepared.units) {
    const failure = failureOf(inputs.prepared, unit);
    if (failure !== undefined) {
      failed(unit, failure);
      continue;
    }
    try {
      planned.push({ unit, plan: await planUnit(execution, unit, inputs.base) });
    } catch (error) {
      const failure = asError(error);
      failed(unit, failure);
      context.logger.warn("secure-it: a unit can't be planned for its issue", { topic: unit.topic, error: failure.message });
    }
  }
  // Assessment names the same effective PR execution can reuse, with the same early-decision boundary.
  const recorded: Array<{ pr: GitHubPullRequest; plan: ChangePlan; early: boolean }> = [];
  for (const pr of reusable(execution, inputs.own)) {
    const plan = planOf(pr.body);
    if (plan !== undefined) recorded.push({ pr, plan, early: await execution.early.is(pr, plan) });
  }
  const assessment = await assessmentOf({
    base: context.base,
    sha: inputs.tree.id,
    now: context.now,
    complete,
    observations: observationsOf(inputs.scanned.packages, inputs.scanned.snapshot),
    units: planned,
    blocked: inputs.blocked,
    planningCauses,
    undecided: inputs.undecided,
    trusted: (pkg) => isTrustedPackage(config.trustedPackages, pkg),
    eligibleAt: eligibleAtOf(execution, config),
    prOf: (target) => {
      const found = recorded.find((entry) => matchesPlan(target, entry) && decisionIdOf(entry.plan) === decisionIdOf(target.plan));
      return found === undefined ? undefined : { number: found.pr.number, url: found.pr.url };
    },
  });
  const sync = await syncIssues({ issues: context.issues, repo: context.repo.repo, base: context.base, trust: context.trust, clean: issueCleaner(context), ...(execution.deps.clock === undefined ? {} : { clock: execution.deps.clock }) }, assessment);
  // Before any disposition: an attempt a previous run left running is settled from its PR, or ends as interrupted.
  const recovered = await recoverAttempts(attemptClient(execution), sync.tracked, assessment);
  // Recovery can attach a PR to its attempt: execution must not reuse assessment's earlier ownership answer.
  if (recovered.length > 0) execution.early.forget();
  for (const note of [...sync.notes, ...recovered]) context.logger.warn("secure-it: issues", { note });
  // Labels where they authorize nothing are said so too, whether or not anything here would execute.
  await inactiveLabelNotices({ issues: context.issues, repo: context.repo.repo, clean: issueCleaner(context) }, { assessment, sync });
  return { assessment, sync };
}

/**
 * The run's disposition once its issues are known: units and their retries go by their decision's issue (a retry by
 * its unit's own plan; a reduced plan of a decision taken early is a different decision, never authorized as one);
 * floor removals and review steps keep the tool's default.
 */
function trackedDisposition(execution: Execution, tracking: Tracking): SecureItDeps["disposition"] {
  const client = { issues: execution.context.issues, repo: execution.context.repo.repo, base: execution.context.base, trust: execution.context.trust, clean: issueCleaner(execution.context), now: execution.context.now };
  // An early attempt publishes to the branch of the PR its unit reuses, or to one reserved for its grant alone.
  const branches = attemptBranches((labelEventId) => branchFor(RULES, client.now, `take-early-${labelEventId}`));
  return async (target) => {
    if (target.kind === "removal" || target.kind === "review") return execution.authorize(target);
    const own = target.of ?? target.plan;
    const decided = await issueDisposition(tracking, own, client, (labelEventId) => branches(labelEventId, target.branch));
    if (decided.kind === "defer" || target.of === undefined || target.plan === target.of) return decided;
    const id = subjectId({ kind: "decision", moves: decisionMoves(own) });
    const subject = tracking.assessment.subjects.find((entry) => subjectId(entry.subject) === id);
    return subject?.status.kind === "eligible" ? decided : { kind: "defer", reason: "a decision taken early is retried whole or not at all" };
  };
}

/**
 * Every unit deferred: the issues that decide them couldn't be read or written this run. Review steps keep the tool's
 * default; a floor removal never gets here, since such a run defers it before computing it (`run`).
 */
function untracked(execution: Execution, failure: Error): SecureItDeps["disposition"] {
  return async (target) => (target.kind === "removal" || target.kind === "review"
    ? execution.authorize(target)
    : { kind: "defer", reason: `the issues couldn't be synced: ${failure.message}` });
}
