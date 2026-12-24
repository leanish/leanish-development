/** What a run and a review execute with: the injected dependencies, their shared state and the clients built from them. */
import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";
import { ActionsGitHub } from "@leanish/gate/actions-github";
import { eligibleAt } from "@leanish/gate/age";
import type { Floor } from "@leanish/gate/floors";
import type { SecurityCandidates, SecurityFix } from "@leanish/gate/security-candidates";
import type { GateEnvironment, GradleInputs, ScanState } from "@leanish/gate/gate";
import type { Tree } from "@leanish/gate/tree";
import type { ToolRunContext } from "@leanish/tool-runtime/command";
import { fileState } from "@leanish/tool-runtime/git-copies";
import type { GradleInventories } from "@leanish/tool-runtime/inventories";
import { comesFromTool, ownPullRequests } from "@leanish/tool-runtime/own-pr";
import { publicationParent } from "@leanish/tool-runtime/reconcile";
import type { PublicationContext } from "@leanish/tool-runtime/publication";
import { machineRoots } from "@leanish/tool-runtime/publication-text";
import { versionCatalogs } from "@leanish/gate/gate";
import { cleanBody, withCanonical } from "@leanish/tool-runtime/publication-text";

import { decisionMoves } from "./issue-assessment.ts";
import { subjectId } from "./issue-model.ts";
import type { Disposition, Tracking } from "./issue-tracking.ts";
import type { AttemptClient } from "./issue-attempts.ts";
import { EarlyPrs } from "./decision-issues.ts";
import type { RemovalProbe } from "./floor-removal.ts";
import { materializeOnBase } from "./npm-materialize.ts";
import { requiredNpmPlan } from "./npm-required-plan.ts";
import type { ChangePlan } from "./plan.ts";
import type { VerifyInputs } from "./verify.ts";

export const RULES = ownPullRequests("secure-it");

/** What is about to execute: a unit's plan, a verification's retry, a floor removal, a reviewed PR's. */
export interface ExecutionTarget {
  readonly kind: "unit" | "retry" | "removal" | "review";
  readonly plan: ChangePlan;
  /** For a retry: the unit's own plan, which decides it (a reduced plan is a different decision, never authorized as one). */
  readonly of?: ChangePlan;
  /** The PR a review step works on. */
  readonly pr?: number;
  /** For a unit: the branch of the open PR it would reuse; an early attempt publishes there instead of a reserved one. */
  readonly branch?: string;
}

/** What secure-it reaches outside its own logic; tests replace them. */
export interface SecureItDeps {
  readonly publicationParent: typeof publicationParent;
  readonly fileState: typeof fileState;
  readonly requiredNpm: typeof requiredNpmPlan;
  readonly materializeNpm: typeof materializeOnBase;
  readonly floorProbe: (context: ToolRunContext, base: Tree, floors: ReadonlyArray<Floor>, env: GateEnvironment) => Promise<RemovalProbe>;
  readonly gate: (context: ToolRunContext) => Promise<GateEnvironment>;
  readonly gradle: (context: ToolRunContext) => GradleInventories;
  readonly trees: { readonly commit: (workingCopy: WorkingCopy, sha: string) => Promise<Tree>; readonly working: (workingCopy: WorkingCopy) => Tree };
  /** The tree's scan state (`readScanState`), read once and shared with candidate planning and issue tracking. */
  readonly scan: (tree: Tree, env: GateEnvironment, gradle: GradleInputs) => Promise<ScanState>;
  readonly candidates: (tree: Tree, env: GateEnvironment, gradle: GradleInputs, scanned?: ScanState) => Promise<SecurityCandidates>;
  /**
   * Whether a plan may execute now: asked right before every step that would run its versions (a branch prepared for
   * it, npm files materialized, a Gradle reference, the agent, a verification). `defer` stops it there, as an outcome.
   */
  readonly disposition: (target: ExecutionTarget) => Promise<Disposition>;
  /** The wall clock issue writes are stamped by (`syncIssues`); the system's when absent. */
  readonly clock?: () => Date;
  readonly verify: (inputs: VerifyInputs) => Promise<string[]>;
  /** Records the working tree as the verification snapshot (`snapshotCandidate`), returning its commit. */
  readonly snapshot: (workingCopy: WorkingCopy) => Promise<string>;
  /** The tree of the last snapshot, which publication must stage (`candidateTree`). */
  readonly candidateTree: (workingCopy: WorkingCopy) => Promise<string | undefined>;
  /** Every path `sha` changed relative to `base` (`changedBetween`). */
  readonly changedBetween: (workingCopy: WorkingCopy, base: string, sha: string) => Promise<string[]>;
  /** What the edit from `base` to `sha` did with links and submodules, as verification problems (`linkProblems`). */
  readonly linkProblems: (workingCopy: WorkingCopy, base: string, sha: string) => Promise<string[]>;
  /** Writes `content` at `path` (relative to the working copy): taking the base's side of a conflicted dependency file. */
  readonly writeFile: (workingCopy: WorkingCopy, path: string, content: string) => Promise<void>;
  /** npm under the same sandbox and PATH as the agent, used to check exclusion support. */
  readonly npm: (context: ToolRunContext, args: ReadonlyArray<string>) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** Starts a redo detached at `baseSha`, with a clean index/worktree; returns the discarded paths. */
  readonly revert: (workingCopy: WorkingCopy, baseSha: string) => Promise<string[]>;
}

export function publicationOf(context: ToolRunContext, deps: SecureItDeps): PublicationContext {
  return {
    rules: RULES,
    github: context.github,
    workspace: context.workspace,
    logger: context.logger,
    repo: context.repo.repo,
    trust: context.trust,
    login: context.login,
    base: context.base,
    workingCopy: context.workingCopy,
    localRoots: machineRoots(context.config.dirs),
    verifiedTree: () => deps.candidateTree(context.workingCopy),
    publicationParent: (prepared) => deps.publicationParent(context.workingCopy, prepared),
  };
}

export interface Execution {
  readonly context: ToolRunContext;
  readonly deps: SecureItDeps;
  readonly env: GateEnvironment;
  readonly inventories: GradleInventories;
  readonly publication: PublicationContext;
  /** Whether a plan may execute now, as this run or review decides it: `SecureItDeps.disposition` with its issues' say. */
  readonly authorize: SecureItDeps["disposition"];
  /** Branches this run created, on top of the open PRs' ones: two units' topics can cut to the same branch name. */
  readonly branches: Set<string>;
  /** Whether the issue records a PR as a running early attempt, read once per PR in this run/tick; execution still asks its issue afresh. */
  readonly early: EarlyPrs;
  /** The run's issues once synced; absent before that, when the sync failed, and in a review. */
  readonly tracking?: Tracking;
}

export interface PlanBase {
  readonly tree: Tree;
  readonly gradle: GradleInputs["head"];
}

export const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** A plan's decision, as its issue's subject names it. */
export const decisionIdOf = (plan: ChangePlan) => subjectId({ kind: "decision", moves: decisionMoves(plan) });

/** The issues and PRs an early attempt is settled with. */
export function attemptClient(execution: Execution): AttemptClient {
  const { context } = execution;
  return {
    issues: context.issues, github: context.github, repo: context.repo.repo, base: context.base, trust: context.trust, clean: issueCleaner(context),
    // Closed, merged and edited PRs included: bookkeeping, never a reason to act on a PR.
    ours: (pr) => comesFromTool(RULES, pr, context.repo.repo, context.login),
  };
}

/** When a version is past the repository's wait, from its registry publication; undefined when that can't be read. */
export function eligibleAtOf(execution: Execution, config: ScanState["settings"]["config"]): (pkg: { readonly ecosystem: SecurityFix["ecosystem"]; readonly name: string; readonly version: string }) => Promise<string | undefined> {
  const catalogs = versionCatalogs(config, execution.env, new ActionsGitHub(execution.env.fetch, execution.env.githubToken));
  return async (pkg) => {
    const published = await catalogs[pkg.ecosystem].published(pkg);
    return published === undefined ? undefined : eligibleAt(published, config.releaseAgeDays).toISOString();
  };
}

/** Local paths out of issue text, as publication keeps them out of PRs. */
export function issueCleaner(context: ToolRunContext): (body: string) => string {
  const roots = { workingCopy: withCanonical([context.workingCopy.path]), other: machineRoots(context.config.dirs) };
  return (body) => cleanBody(body, roots);
}
