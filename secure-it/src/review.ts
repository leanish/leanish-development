/** Keeps secure-it's open PRs current: recomputed on a new base, adapted to failing checks, or retired. */
import type { GitHubPullRequest } from "@leanish/agent-runtime/types/clients";
import type { PreparedBranch } from "@leanish/agent-runtime/types/working-copy";
import type { SecurityFix } from "@leanish/gate/security-candidates";
import type { NpmPeerPlanner } from "@leanish/gate/npm-peers";
import { readSettings } from "@leanish/gate/gate";
import type { Tree } from "@leanish/gate/tree";
import type { ToolRunContext } from "@leanish/tool-runtime/command";
import { isMechanical } from "@leanish/tool-runtime/edit-checks";
import type { FileState } from "@leanish/tool-runtime/git-copies";
import { assertPublishable, closeAndDelete, ownOpenPullRequests, publishUpdate } from "@leanish/tool-runtime/publication";
import { type BaseMerge, reviewOpenPullRequests, type ReviewSteps } from "@leanish/tool-runtime/review";
import { isTrustedPackage } from "@leanish/gate/config";
import type { Exceptions } from "@leanish/gate/exceptions";
import { matchesPackageName } from "@leanish/gate/package-version";
import { assertNoPlanMarker } from "@leanish/tool-runtime/plan-blocks";

import { type PlannedUnit, youngOf } from "./issue-assessment.ts";
import { postNotice } from "./issue-notices.ts";
import { EarlyPrs, takenEarlyOf, trackedIssueOf } from "./decision-issues.ts";
import { earlyDecisions, reviewClosed, reviewDisposition, reviewExecution, type ReviewIssues, type ReviewPermit } from "./issue-review.ts";
import { trackingContent } from "./issue-text.ts";
import { planDigest, planOf, withPlanSection } from "./plan-block.ts";
import { type ChangePlan, coupledWork, packageKey } from "./plan.ts";
import { asError, attemptClient, decisionIdOf, eligibleAtOf, type Execution, type PlanBase, publicationOf, RULES, type SecureItDeps } from "./execution.ts";
import { agentInput, type Content, prepareNpmFiles, type SkillAnswer, skillInput } from "./agent-input.ts";
import { failureOf, planUnit, undecidedProblems, withParentsPlanned, withRequiredYoung, type YoungSplit } from "./unit-planning.ts";
import { applyRemoval, computeRemoval } from "./floor-unit.ts";
import { admitted, verifyEdit, verifyWithRetry } from "./edit-verification.ts";

export async function review(context: ToolRunContext, deps: SecureItDeps): Promise<Readonly<Record<string, unknown>>> {
  const env = await deps.gate(context);
  const inventories = deps.gradle(context);
  const publication = publicationOf(context, deps);
  // Trusted packages as the base branch configures them: their young versions in a PR need no grant.
  const { config, exceptions } = await readSettings(await deps.trees.commit(context.workingCopy, context.workingCopy.headSha));
  const trusted = (pkg: { readonly ecosystem: SecurityFix["ecosystem"]; readonly name: string }) => isTrustedPackage(config.trustedPackages, pkg);
  const branches = new Set<string>();
  const open = await ownOpenPullRequests(context.github, RULES, context.repo.repo, context.base, context.login, branches);
  // Which PRs the issues record as early attempts, for this tick: dispositions, matching and retries share the answers.
  const early = new EarlyPrs({ issues: context.issues, repo: context.repo.repo, base: context.base, trust: context.trust });
  // Decisions taken early are never reduced by review. Read once per tick, when first asked.
  let taken: ReturnType<typeof earlyDecisions> | undefined;
  const decisions = () => (taken ??= earlyDecisions(open, early));
  const authorize: Execution["authorize"] = async (target) => {
    if (target.kind === "retry" && target.of !== undefined && target.plan !== target.of && (await decisions()).has(decisionIdOf(target.of))) return { kind: "defer", reason: "a decision taken early is retried whole or not at all" };
    return deps.disposition(target);
  };
  const execution: Execution = { context, deps, env, inventories, publication, authorize, branches, early };
  const notes: Array<Readonly<Record<string, unknown>>> = [];
  const planFrom = (pr: GitHubPullRequest): ChangePlan => {
    const plan = planOf(pr.body);
    if (plan === undefined) throw new Error(`${pr.url} has no plan secure-it can read`);
    return plan;
  };
  const issues: ReviewIssues = {
    ...attemptClient(execution), now: context.now, trusted, eligibleAt: eligibleAtOf(execution, config),
    retire: (pr, comment) => closeAndDelete(publication, pr.number, pr.headSha, comment, { onlyDraft: true }),
  };
  // What each version PR's disposition allowed this tick: one snapshot per PR, so verification needs no second issue
  // read (a grant withdrawn meanwhile leaves the PR on the next tick).
  const permits = new Map<number, ReviewPermit>();
  const permitOf = (pr: GitHubPullRequest): ReviewPermit => {
    const permit = permits.get(pr.number);
    if (permit === undefined) throw new Error("a version PR can't be verified without its review disposition");
    return permit;
  };
  /**
   * Verifies a reviewed PR's new content and publishes it with its plan section; what verification left out is noted.
   * A PR tracking an issue keeps its `Tracks #N.` line whatever the agent rewrote, and publishes no young version
   * its grant didn't cover (or a trusted package's): a new one waits, said on the issue.
   */
  const verifyAndPublish = async (pr: GitHubPullRequest, prepared: PreparedBranch, base: PlanBase, plan: ChangePlan, edit: PreparedEdit, failure: string, attempt?: number) => {
    const tracked = trackedIssueOf(pr.body);
    if (tracked === undefined) throw new Error("a version PR can't be published without its decision's issue");
    const admits = await admitted(base.tree, permitOf(pr).young);
    const verified = await verifyWithRetry(execution, base, plan, edit.content, edit.npmFiles, { admits, granted: permitOf(pr).granted });
    if (verified.unplanned !== undefined) {
      const unplanned = verified.unplanned;
      // Said only on this decision's own issue, as its disposition found it: an ordinary PR whose `Tracks` line names
      // another issue still gets here, and gets no notice.
      const notified = permitOf(pr).issue;
      if (notified !== undefined) {
        await postNotice(issues, notified, `unplanned-young:${pr.number}:${unplanned.join(",")}`,
          `secure-it didn't update #${pr.number}: on the new base, verification found young versions no grant covers: ${unplanned.map((entry) => `\`${entry}\``).join(", ")}. It tries again on a later review, and goes ahead once they're past the wait.`);
      }
      return { deferred: `verification found young versions no grant covers: ${unplanned.join(", ")}` } as const;
    }
    if (verified.deferred !== undefined) return { deferred: verified.deferred } as const;
    if (verified.leftOut.length > 0) notes.push({ number: pr.number, leftOut: verified.leftOut, named: verified.named });
    if (verified.problems.length > 0) throw new Error(`${failure}: ${verified.problems.join("; ")}`);
    const published = trackingContent(verified.content, tracked, takenEarlyOf(pr.body));
    return publishUpdate(publication, prepared, pr.number, { ...published, body: withPlanSection(published.body, verified.plan) }, attempt);
  };
  const steps: ReviewSteps = {
    disposition: async (pr) => {
      const plan = planFrom(pr);
      if (plan.kind === "floor-removal") return { kind: "proceed" };
      const decided = await reviewDisposition(issues, pr, plan, early);
      if (decided.kind === "proceed") permits.set(pr.number, decided.permit);
      return decided;
    },
    staleChecks: (pr) => expiredException(planFrom(pr), exceptions, context.now),
    closed: async (pr) => {
      const plan = planOf(pr.body);
      if (plan !== undefined) await reviewClosed(issues, pr, plan);
    },
    async rebase(pr, merge: BaseMerge) {
      const previous = planFrom(pr);
      const baseSha = merge.prepared.baseSha;
      // Recomputed on the new base first: it may already have the fix, or need a different one.
      const base = await deps.trees.commit(context.workingCopy, baseSha);
      const baseGradle = await inventories.ofCommit(base);
      const scanned = await deps.scan(base, env, { head: baseGradle });
      const found = await deps.candidates(base, env, { head: baseGradle }, scanned);
      if (found.incomplete.length > 0) throw new Error(`the new base's inventory is incomplete: ${found.incomplete.join("; ")}`);
      // A fix without a move because a check failed (its identity, a carrier's reads) isn't one the base no longer
      // needs. On any package, not only this PR's, since how fixes split into units (malware first) depends on all of
      // them: nothing is retired, replaced or rewritten until it can be decided.
      const undecided = undecidedProblems(found.fixes);
      if (undecided.length > 0) throw new Error(`a fix can't be decided on the new base; keeping the PR: ${undecided.join("; ")}`);
      if (previous.kind === "floor-removal") {
        if (found.fixes.some((fix) => fix.malicious)) throw new Error("malware on base must be fixed before removing floors");
        const removal = await computeRemoval(execution, { tree: base, gradle: baseGradle });
        notes.push({ number: pr.number, notes: removal.notes });
        if (removal.plan === undefined) {
          if (removal.notes.length > 0) throw new Error(`floor-removal recomputation is blocked; keeping the PR: ${removal.notes.join("; ")}`);
          await closeAndDelete(publication, pr.number, pr.headSha, "The base branch no longer has removable security floors.");
          return "retired";
        }
        if ((await authorize({ kind: "review", plan: removal.plan, pr: pr.number })).kind === "defer") return "deferred";
        // Recompute the proof on every changed base; dependency conflicts are resolved by reverting the old plan.
        await deps.revert(context.workingCopy, baseSha);
        const content = await applyRemoval(execution, removal);
        const { problems } = await verifyEdit(execution, { tree: base, gradle: baseGradle }, removal.plan);
        if (problems.length > 0) throw new Error(`floor removal after merging base: ${problems.join("; ")}`);
        await publishUpdate(publication, merge.prepared, pr.number, content);
        return "rebased";
      }
      const planned = await withParentsPlanned(found, { tree: base, gradle: baseGradle }, env, inventories);
      const { units, blocked, undecided: undecidedPeers } = await reviewUnits(previous, planned.fixes, planned.peers);
      // The same for a direct-peer set whose checks failed: the moves it leaves out may still be needed.
      if (undecidedPeers !== undefined) {
        throw new Error(`a direct-peer set can't be decided on the new base; keeping the PR: ${undecidedPeers.map((set) => set.reason).join("; ")}`);
      }
      if (blocked.length > 0) notes.push({ number: pr.number, blocked });
      // Split exactly as a run would, required-dependency moves included, before telling which unit is this PR's.
      const prepared = await withRequiredYoung(execution, units, { tree: base, gradle: baseGradle });
      // Taken early under a grant that stood at this tick's disposition.
      const { early: takenEarly } = permitOf(pr);
      // Failed aged npm planning leaves early npm grouping unknown, even if its roots now appear aged.
      if (prepared.ungrouped !== undefined && takenEarly && previous.moves.some((move) => move.ecosystem === "npm")) throw prepared.ungrouped;
      const selected = await reviewPlan(execution, previous, prepared, { tree: base, gradle: baseGradle }, takenEarly);
      if (selected === undefined) {
        await closeAndDelete(publication, pr.number, pr.headSha, "No actionable fixes remain for this security unit on the base branch. Blocked fixes are reported by secure-it.");
        if (takenEarly) await reviewClosed(issues, pr, previous);
        return "retired";
      }
      const { unit, plan } = selected;
      if (plan.notes !== undefined && plan.notes.length > 0) notes.push({ number: pr.number, notes: plan.notes });
      const changed = planDigest(plan) !== planDigest(previous);
      // Re-applying or verifying the plan on the new base executes it: asked first, and a PR taken early only as the
      // decision its grant covered.
      // The young versions the recomputed unit takes, as a run assesses them: none may run without a grant.
      const young = (await youngOf(unit, plan, { trusted, eligibleAt: eligibleAtOf(execution, config), now: context.now }))
        .filter((entry) => !trusted(entry));
      const scoped = await reviewExecution(issues, pr, previous, plan, young);
      if (scoped.kind !== "proceed") {
        notes.push({ number: pr.number, left: scoped.reason });
        return "deferred";
      }
      if ((await authorize({ kind: "review", plan, pr: pr.number })).kind === "defer") return "deferred";
      // A different plan: the old one's edits go (conflicts included), the new one is applied on the base as it is.
      if (changed) await deps.revert(context.workingCopy, baseSha);
      const { code, restoredFiles } = await restoreConflicts(execution, base, !changed && merge.kind === "conflicted" ? merge.conflicted : []);
      // The agent applies a changed plan, or re-applies the same one over the base's side of conflicted dependency
      // files, resolving code conflicts too.
      let content = { title: pr.title, body: withPlanSection(pr.body, plan), commitMessage: `merging ${context.base}` };
      let npmFiles: ReadonlyMap<string, string>;
      if (changed || merge.kind === "conflicted") {
        const prepared = await agentInput(execution, plan, base, changed ? "apply" : "resolve", changed ? {} : { conflicted: code }, restoredFiles);
        npmFiles = prepared.npmFiles;
        const answer = await context.agent<ReturnType<typeof skillInput>, SkillAnswer>({
          entrypoint: "secure-it", input: prepared.input, restoredFiles: [...restoredFiles.values()],
        });
        if (answer.outcome !== "applied") throw new Error(`the agent couldn't re-apply the plan on the new base: ${answer.summary}`);
        // A different plan is a different change: its own title and description.
        if (changed && answer.publication != null) {
          assertNoPlanMarker(answer.publication.body);
          // Composed as publication will compose it (a held plan's evidence may give way), so the check measures that text.
          content = { title: answer.publication.title, body: withPlanSection(answer.publication.body, plan), commitMessage: answer.publication.commitMessage };
          assertPublishable(execution.publication, content);
        }
      } else {
        ({ npmFiles } = await prepareNpmFiles(execution, plan, base, true));
      }
      // Fixes remain (the recomputation said so): an edit that left the base as it was fails verification, it isn't retired.
      const published = await verifyAndPublish(pr, merge.prepared, { tree: base, gradle: baseGradle }, plan, { content, npmFiles }, "after merging the base branch");
      return "deferred" in published ? "deferred" : "rebased";
    },
    async adapt(pr, prepared, _context, attempt, failingChecks) {
      const plan = planFrom(pr);
      if (plan.kind === "floor-removal") {
        context.logger.warn("secure-it: floor-removal CI failure cannot be adapted", { number: pr.number, detail: "the proved removal cannot legitimately be edited" });
        return false;
      }
      if ((await authorize({ kind: "review", plan, pr: pr.number })).kind === "defer") return "deferred";
      const base = await deps.trees.commit(context.workingCopy, prepared.baseSha);
      const { input, npmFiles } = await agentInput(execution, plan, base, "adapt", { failingChecks });
      const answer = await context.agent<ReturnType<typeof skillInput>, SkillAnswer>({ entrypoint: "secure-it", input });
      if (answer.outcome !== "applied" || answer.publication == null) return false;
      assertNoPlanMarker(answer.publication.body);
      const published = await verifyAndPublish(pr, prepared, { tree: base, gradle: await inventories.ofCommit(base) }, plan, { content: answer.publication, npmFiles }, "the adaptation doesn't verify", attempt);
      // Deferred after the agent ran (only a retry was): the attempt happened and counts, so it reports nothing pushed.
      return "deferred" in published ? false : published.pushed;
    },
  };
  const reviewed = await reviewOpenPullRequests({ ...publication }, steps);
  return { outcome: "reviewed", reviewed, notes };
}

/**
 * The exception naming a version `plan` brings that expired, if any: the checks may have passed while it was valid. A
 * carrier's bundled copies count by their path, since the plan doesn't list everything its bundle brings. An entry
 * another unexpired one repeats doesn't count.
 */
function expiredException(plan: ChangePlan, exceptions: Exceptions, now: Date): string | undefined {
  const today = now.toISOString().slice(0, 10);
  for (const move of plan.moves) {
    const names = (entry: { readonly package: string; readonly version: string; readonly ecosystem?: string | undefined }) =>
      (entry.ecosystem === undefined || entry.ecosystem === move.ecosystem) && matchesPackageName(entry.package, move) && entry.version === move.to;
    const brought = exceptions.vulnerabilities.filter((entry) => entry.paths.some((path) => move.locations.some((location) =>
      (path === location && names(entry)) || (move.carries !== undefined && path.startsWith(`${location}/`)))));
    const expired = brought.find((entry) => entry.expires < today
      && !brought.some((other) => other.expires >= today && other.id === entry.id && other.package === entry.package && other.version === entry.version));
    if (expired !== undefined) {
      return `the exception for ${expired.id} on ${expired.package}@${expired.version} expired on ${expired.expires}: renew it if you still accept it, or remove it, and review looks again`;
    }
  }
  return undefined;
}

/** What a reviewed PR would publish, with the npm files its preparation wrote, which verification expects. */
interface PreparedEdit {
  readonly content: Content;
  readonly npmFiles: ReadonlyMap<string, string>;
}

/** Takes the base's side of the conflicted dependency files; the rest (`code`) is the agent's to resolve. */
async function restoreConflicts({ context, deps }: Execution, base: Tree, conflicted: ReadonlyArray<string>): Promise<{ readonly code: string[]; readonly restoredFiles: Map<string, FileState> }> {
  const code: string[] = [];
  const restoredFiles = new Map<string, FileState>();
  for (const path of conflicted) {
    const theirs = isMechanical(path) ? await base.read(path) : undefined;
    if (theirs === undefined) {
      code.push(path);
      continue;
    }
    await deps.writeFile(context.workingCopy, path, theirs);
    restoredFiles.set(path, await deps.fileState(context.workingCopy, path));
  }
  return { code, restoredFiles };
}

/** Routine PRs recompute all non-majors; majors retain their package scope. */
async function reviewUnits(previous: ChangePlan, fixes: ReadonlyArray<SecurityFix>, peers?: NpmPeerPlanner) {
  if (previous.kind !== "malware" && !previous.malware && fixes.some((fix) => fix.malicious)) {
    throw new Error("malware on the new base must be fixed together before this security unit can verify");
  }
  const ours = new Set(previous.packages);
  const scoped = previous.kind === "routine" || previous.malware ? fixes : fixes.filter((fix) => ours.has(packageKey(fix)));
  return coupledWork(scoped, peers);
}

/** Match an early decision exactly; a related changed one reaches reviewExecution's notice rather than retirement. */
async function reviewPlan(execution: Execution, previous: ChangePlan, prepared: YoungSplit, base: PlanBase, early: boolean): Promise<PlannedUnit | undefined> {
  const related = prepared.units.filter((unit) => early
    ? unit.work.some((fix) => previous.moves.some((move) => move.ecosystem === fix.ecosystem && move.name === fix.name))
    : unit.kind === previous.kind && unit.topic === previous.topic);
  let changed: PlannedUnit | undefined;
  let failed: Error | undefined;
  for (const unit of related) {
    try {
      const failure = failureOf(prepared, unit);
      if (failure !== undefined) throw failure;
      const plan = await planUnit(execution, unit, base);
      if (!early || decisionIdOf(plan) === decisionIdOf(previous)) return { unit, plan };
      changed ??= { unit, plan };
    } catch (error) {
      failed ??= asError(error);
    }
  }
  if (failed !== undefined) throw failed;
  return changed;
}
