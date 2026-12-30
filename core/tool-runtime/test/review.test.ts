import { describe, expect, it } from "vitest";

import { ConsoleLogger } from "@leanish/agent-runtime/logger/console-logger";
import type { GitHubPullRequest } from "@leanish/agent-runtime/types/clients";
import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";
import { InMemoryWorkspace } from "@leanish/agent-runtime/working-copy/in-memory-workspace";
import { AgentUnavailableError } from "../src/agent-unavailable.ts";
import { stateOf, withMarker } from "../src/own-pr.ts";
import { planBlock } from "../src/plan-blocks.ts";
import { closeAndDelete, publishUpdate, type PublicationContext } from "../src/publication.ts";
import { type BaseMerge, MAX_ADAPTATIONS, type ReviewContext, reviewOpenPullRequests, type ReviewSteps } from "../src/review.ts";
import { COOLDOWN_STEPS } from "../src/ci-state.ts";
import { BASE_SHA, FakeGitHub, GREEN, HEAD_SHA, ownPr, PUSHED_SHA, marked, OWN_BRANCH, RED, RULES, SIGNED, TOOL_LOGIN } from "./fake-github.ts";

const REPO = "leanish/widget";
const NEW_BASE = "f".repeat(40);

/** A working copy whose head is the default branch's: `InMemoryWorkspace` reports it as each preparation's base. */
function workingCopy(baseSha = BASE_SHA): WorkingCopy {
  return { projectId: REPO, path: "/synthetic/leanish/widget", branch: "main", headSha: baseSha, gitDir: "/synthetic/leanish/widget/.git" };
}

function context(github: FakeGitHub, workspace = new InMemoryWorkspace(), wc = workingCopy()): ReviewContext {
  workspace.setRemoteHead("secure-it/2026-10-05-snappy-java", HEAD_SHA);
  return { rules: RULES, github, workspace, workingCopy: wc, logger: new ConsoleLogger({ minLevel: "error" }), repo: REPO, trust: SIGNED.trust, login: TOOL_LOGIN, base: "main", localRoots: [] };
}

/** Steps that record what they were asked, rebasing by updating the PR and adapting by pushing. */
function steps(calls: string[] = [], outcome: "retired" | "rebased" = "rebased"): ReviewSteps {
  return {
    async rebase(pr: GitHubPullRequest, merge: BaseMerge, publication: PublicationContext) {
      calls.push(`rebase #${pr.number} ${merge.kind}`);
      if (outcome === "retired") {
        await closeAndDelete(publication, pr.number, pr.headSha, "the default branch has these versions now");
        return "retired";
      }
      await publishUpdate(publication, merge.prepared, pr.number, { title: pr.title, body: pr.body, commitMessage: "merging the default branch" });
      return "rebased";
    },
    async adapt(pr: GitHubPullRequest, prepared, publication, attempt) {
      calls.push(`adapt #${pr.number} attempt ${attempt}`);
      const { pushed } = await publishUpdate(publication, prepared, pr.number, { title: pr.title, body: pr.body, commitMessage: "adapting" }, attempt);
      return pushed;
    },
  };
}

describe("reviewOpenPullRequests", () => {
  it("marks a draft with green CI ready, and leaves pending CI and an already-ready PR alone, with no model", async () => {
    const github = new FakeGitHub(ownPr());
    const calls: string[] = [];
    expect(await reviewOpenPullRequests(context(github), steps(calls))).toEqual([
      { number: 7, url: "https://github.com/leanish/widget/pull/7", outcome: "marked-ready", detail: undefined },
    ]);
    expect(github.prs.get(7)?.isDraft).toBe(false);
    expect(calls).toEqual([]);

    expect((await reviewOpenPullRequests(context(github), steps()))[0]?.outcome).toBe("already-ready");
    github.checks = { source: "actions-jobs", checkRuns: [{ name: "check", status: "in_progress", conclusion: null }], statuses: [] };
    expect((await reviewOpenPullRequests(context(github), steps()))[0]?.outcome).toBe("pending");
    github.checks = { source: "actions-jobs", checkRuns: [], statuses: [] };
    expect((await reviewOpenPullRequests(context(github), steps()))[0]?.outcome).toBe("no-checks");
    // Only the draft's readiness read the rules: never for a PR already ready, pending or without checks.
    expect(github.calls.filter((call) => call.startsWith("requiredChecks"))).toEqual(["requiredChecks leanish/widget main"]);
  });

  it("marks a draft ready once, never waiting on a required check that only starts when the PR is ready", async () => {
    const github = new FakeGitHub(ownPr());
    github.required = { known: true, checks: [{ context: "release-gate", integrationId: 15368 }] };
    expect((await reviewOpenPullRequests(context(github), steps()))[0]?.outcome).toBe("ready-missing-required");
    expect(github.prs.get(7)?.isDraft).toBe(false);
    expect((await reviewOpenPullRequests(context(github), steps()))[0]?.outcome).toBe("already-ready");
  });

  it("leaves a PR a person made ready alone even when a required check is missing", async () => {
    const github = new FakeGitHub(ownPr({ isDraft: false }));
    github.required = { known: true, checks: [{ context: "supply-chain / cooldown", integrationId: 15368 }] };
    github.fail("requiredChecks");
    expect((await reviewOpenPullRequests(context(github), steps()))[0]).toMatchObject({ outcome: "already-ready" });
  });

  it("marks a green draft ready with a note when the rules read fails, as readiness doesn't wait for them", async () => {
    const github = new FakeGitHub(ownPr());
    github.fail("requiredChecks");
    expect((await reviewOpenPullRequests(context(github), steps()))[0]).toMatchObject({
      outcome: "marked-ready",
      detail: "required checks unknown (GitHub requiredChecks failed: unexpected response (HTTP 502)); readiness used the reported checks",
    });
    expect(github.prs.get(7)?.isDraft).toBe(false);
  });

  it("lets a programming error in the rules read fail the PR's review, leaving the draft", async () => {
    const github = new FakeGitHub(ownPr());
    github.fail("requiredChecks", new TypeError("not a GitHub failure") as unknown as Parameters<FakeGitHub["fail"]>[1]);
    expect((await reviewOpenPullRequests(context(github), steps()))[0]).toMatchObject({ outcome: "error", detail: "not a GitHub failure" });
    expect(github.prs.get(7)?.isDraft).toBe(true);
  });

  it.each([
    ["a required check that never started", [{ name: "supply-chain / supply-chain", conclusion: "success" }], [], [{ context: "supply-chain / supply-chain", integrationId: 15368 }, { context: "supply-chain / cooldown", integrationId: 15368 }],
      { outcome: "ready-missing-required", detail: "supply-chain / cooldown required on main but not reported on the head yet" }, false],
    ["a reported failure next to a missing required check", [{ name: "supply-chain / supply-chain", conclusion: "failure" }], [], [{ context: "supply-chain / cooldown", integrationId: 15368 }],
      { outcome: "adapted" }, true],
    ["a required check another app reports", [{ name: "supply-chain / supply-chain", conclusion: "success" }], [{ context: "supply-chain / cooldown", state: "success" }], [{ context: "supply-chain / cooldown", integrationId: 15368 }, { context: "CodeQL", integrationId: 57789 }],
      { outcome: "marked-ready", detail: "CodeQL required but not reported, maybe by an app this token can't read" }, false],
    ["a required check any source can report", [{ name: "check", conclusion: "success" }], [], [{ context: "Analyze", integrationId: undefined }],
      { outcome: "marked-ready", detail: "Analyze required but not reported, maybe by an app this token can't read" }, false],
    ["a missing Actions check next to one another app may report", [{ name: "check", conclusion: "success" }], [], [{ context: "gate / cooldown", integrationId: 15368 }, { context: "CodeQL", integrationId: 57789 }],
      { outcome: "ready-missing-required", detail: "gate / cooldown required on main but not reported on the head yet; CodeQL required but not reported, maybe by an app this token can't read" }, false],
    ["requirements it can't read", [{ name: "check", conclusion: "success" }], [], undefined,
      { outcome: "marked-ready", detail: "required checks unknown (rules unreadable (HTTP 403)); readiness used the reported checks" }, false],
  ] as const)("readiness with %s", async (_name, runs, statuses, required, expected, draft) => {
    const github = new FakeGitHub(ownPr());
    github.checks = { source: "actions-jobs", checkRuns: runs.map((run) => ({ ...run, status: "completed" })), statuses };
    github.required = required === undefined ? { known: false, reason: "rules unreadable (HTTP 403)" } : { known: true, checks: required };
    expect((await reviewOpenPullRequests(context(github), steps()))[0]).toMatchObject(expected);
    expect(github.prs.get(7)?.isDraft).toBe(draft);
  });

  it("leaves a PR someone else pushed to, or whose state someone removed, without touching it", async () => {
    const github = new FakeGitHub(ownPr({ headSha: "9".repeat(40) }), ownPr({ number: 8, nodeId: "PR_node8", url: "u8", body: `Rewritten.\n\n${RULES.marker}\n` }));
    const entries = await reviewOpenPullRequests(context(github), steps());
    expect(entries.map((entry) => [entry.number, entry.outcome])).toEqual([
      [7, "left-alone"],
      [8, "left-alone"],
    ]);
    expect(entries[0]?.detail).toContain("someone else pushed");
    expect(github.calls.filter((call) => !call.startsWith("listOpenPullRequests"))).toEqual([]);
  });

  it("recomputes on a moved base before looking at CI, merged or conflicting, and retires what the base has", async () => {
    const github = new FakeGitHub(ownPr());
    github.checks = RED;
    const calls: string[] = [];
    const moved = await reviewOpenPullRequests(context(github, new InMemoryWorkspace(), workingCopy(NEW_BASE)), steps(calls));
    expect(moved[0]).toMatchObject({ outcome: "rebased", detail: `base moved from ${BASE_SHA.slice(0, 12)} to ${NEW_BASE.slice(0, 12)}` });
    expect(calls).toEqual(["rebase #7 merged"]);
    // The update recorded the new base and the pushed head, so the next tick looks at CI again.
    expect(stateOf(github.prs.get(7)!.body)).toEqual({ head: PUSHED_SHA, base: NEW_BASE, adaptations: 0 });

    const conflicting = new FakeGitHub(ownPr());
    const workspace = new InMemoryWorkspace();
    workspace.setPrepareConflict("secure-it/2026-10-05-snappy-java");
    const retired: string[] = [];
    const entries = await reviewOpenPullRequests(context(conflicting, workspace, workingCopy(NEW_BASE)), steps(retired, "retired"));
    expect(entries[0]?.outcome).toBe("retired");
    expect(retired).toEqual(["rebase #7 conflicted"]);
    expect(conflicting.prs.get(7)?.state).toBe("closed");
    expect(workspace.deletions.map((deletion) => deletion.args)).toEqual([{ branch: "secure-it/2026-10-05-snappy-java", expectedSha: HEAD_SHA }]);
  });

  it("hands the adaptation the failed jobs and statuses of the one CI read that classified the head", async () => {
    const github = new FakeGitHub(ownPr());
    github.checks = { ...RED, statuses: [{ context: "legacy", state: "failure" }, { context: "lint", state: "success" }] };
    const seen: Array<ReadonlyArray<string>> = [];
    const recording: ReviewSteps = { ...steps(), async adapt(pr, prepared, publication, attempt, failingChecks) {
      seen.push(failingChecks);
      return steps().adapt(pr, prepared, publication, attempt, failingChecks);
    } };
    expect((await reviewOpenPullRequests(context(github), recording))[0]).toMatchObject({ outcome: "adapted" });
    expect(seen).toEqual([["check", "legacy"]]);
    expect(github.calls.filter((call) => call.startsWith("headChecks "))).toHaveLength(1);
  });

  it("lets the agent adapt a failing PR at most twice, counting in the body, then closes it", async () => {
    const github = new FakeGitHub(ownPr());
    github.checks = RED;
    const calls: string[] = [];
    const first = await reviewOpenPullRequests(context(github), steps(calls));
    expect(first[0]).toMatchObject({ outcome: "adapted", detail: "attempt 1 of 2" });
    expect(stateOf(github.prs.get(7)!.body)).toEqual({ head: PUSHED_SHA, base: BASE_SHA, adaptations: 1 });

    const exhausted = new FakeGitHub(ownPr({ body: marked("Body.", { head: HEAD_SHA, base: BASE_SHA, adaptations: MAX_ADAPTATIONS }) }));
    exhausted.checks = RED;
    const entries = await reviewOpenPullRequests(context(exhausted), steps(calls));
    expect(entries[0]).toMatchObject({ outcome: "closed", detail: "CI failed after 2 adaptation(s)" });
    expect(exhausted.prs.get(7)?.state).toBe("closed");
    expect(exhausted.calls.some((call) => call.startsWith("createComment 7 CI still fails after 2 adaptation(s)"))).toBe(true);
    expect(calls).toEqual(["adapt #7 attempt 1"]);
  });

  it("asks the tool first and does nothing to a PR it says to leave: no branch, rebase, readiness or adaptation", async () => {
    const github = new FakeGitHub(ownPr());
    github.checks = RED;
    const calls: string[] = [];
    const workspace = new InMemoryWorkspace();
    const leave = { ...steps(calls), disposition: async () => ({ kind: "leave" as const, reason: "its authorization was withdrawn" }) };
    expect(await reviewOpenPullRequests(context(github, workspace), leave)).toMatchObject([{ outcome: "left-alone", detail: "its authorization was withdrawn" }]);
    expect(calls).toEqual([]);
    expect(stateOf(github.prs.get(7)!.body)?.adaptations).toBe(0);
    expect(github.calls.filter((call) => !call.startsWith("getPullRequest") && !call.startsWith("listOpenPullRequests"))).toEqual([]);
  });

  it("reports a deferred adaptation, and tells the tool after closing an exhausted PR", async () => {
    const github = new FakeGitHub(ownPr());
    github.checks = RED;
    const deferring = { ...steps(), adapt: async () => "deferred" as const };
    expect(await reviewOpenPullRequests(context(github), deferring)).toMatchObject([{ outcome: "deferred", detail: "attempt 1 of 2 can't execute now" }]);
    // Nothing ran, so nothing was used up: deferring forever never closes the PR as if adaptations had failed.
    expect(stateOf(github.prs.get(7)!.body)?.adaptations).toBe(0);
    expect(await reviewOpenPullRequests(context(github), deferring)).toMatchObject([{ outcome: "deferred", detail: "attempt 1 of 2 can't execute now" }]);
    expect(await reviewOpenPullRequests(context(github), deferring)).toMatchObject([{ outcome: "deferred" }]);
    expect(github.prs.get(7)!.state).toBe("open");

    const closed: number[] = [];
    const exhausted = new FakeGitHub(ownPr({ body: marked("Body.", { head: HEAD_SHA, base: BASE_SHA, adaptations: MAX_ADAPTATIONS }) }));
    exhausted.checks = RED;
    const told = { ...steps(), closed: async (pr: GitHubPullRequest) => { closed.push(pr.number); } };
    expect(await reviewOpenPullRequests(context(exhausted), told)).toMatchObject([{ outcome: "closed" }]);
    expect(closed).toEqual([7]);
  });

  it("gives the attempt back when the agent wasn't started, but not when it failed", async () => {
    const failing = (error: Error) => ({ ...steps(), adapt: async () => { throw error; } });
    const skipped = new FakeGitHub(ownPr());
    skipped.checks = RED;
    expect(await reviewOpenPullRequests(context(skipped), failing(new AgentUnavailableError("out of credits")))).toMatchObject([{ outcome: "deferred" }]);
    expect(stateOf(skipped.prs.get(7)!.body)?.adaptations).toBe(0);

    const failed = new FakeGitHub(ownPr());
    failed.checks = RED;
    expect(await reviewOpenPullRequests(context(failed), failing(new Error("out of credits")))).toMatchObject([{ outcome: "error" }]);
    expect(stateOf(failed.prs.get(7)!.body)?.adaptations).toBe(1);
  });

  it("defers a rebase whose agent can't run, writes nothing to its PR, and goes on to the next", async () => {
    const prs = () => new FakeGitHub(ownPr(), ownPr({ number: 8, nodeId: "PR_node8", url: "u8" }));
    const failing = (error: Error) => ({ ...steps(), rebase: async () => { throw error; } });
    const github = prs();
    const before = structuredClone([...github.prs]);
    expect((await reviewOpenPullRequests(context(github, undefined, workingCopy(NEW_BASE)), failing(new AgentUnavailableError("out of credits")))).map((entry) => [entry.outcome, entry.detail])).toEqual([1, 2].map(() => ["deferred", expect.stringMatching(/^base moved from .*: the coding agent wasn't started again.*\(out of credits\)$/)]));
    expect([...github.prs]).toEqual(before);
    expect((await reviewOpenPullRequests(context(prs(), undefined, workingCopy(NEW_BASE)), failing(new Error("npm failed")))).map((entry) => entry.outcome)).toEqual(["error", "error"]);
  });

  it("reports one PR's error and goes on to the next", async () => {
    const github = new FakeGitHub(ownPr(), ownPr({ number: 8, nodeId: "PR_node8", url: "u8" }));
    let headChecks = 0;
    const real = github.headChecks.bind(github);
    github.headChecks = async (args) => {
      headChecks++;
      if (headChecks === 1) throw new Error("checks unreadable");
      return real(args);
    };
    const entries = await reviewOpenPullRequests(context(github), steps());
    expect(entries.map((entry) => [entry.number, entry.outcome, entry.detail])).toEqual([
      [7, "error", "checks unreadable"],
      [8, "marked-ready", undefined],
    ]);
  });

  it("leaves the PR alone when someone pushes between the two preparations of a moved base", async () => {
    const github = new FakeGitHub(ownPr());
    const workspace = new InMemoryWorkspace();
    const prepare = workspace.prepareBranch.bind(workspace);
    workspace.prepareBranch = async (wc, args) => {
      // A push lands right after the first look.
      if (args.start === "remote-merging") workspace.setRemoteHead("secure-it/2026-10-05-snappy-java", "9".repeat(40));
      return prepare(wc, args);
    };
    const calls: string[] = [];
    const entries = await reviewOpenPullRequests(context(github, workspace, workingCopy(NEW_BASE)), steps(calls));
    expect(entries[0]).toMatchObject({ outcome: "left-alone", detail: expect.stringContaining("moved while the tick read it") });
    expect(calls).toEqual([]);
  });

  it("runs nothing on a PR someone else made, or pushed to and edited the recorded head of", async () => {
    const forged = withMarker({ ...SIGNED, trust: { mode: "signed", key: Buffer.alloc(32, 9) } }, "Looks like the tool's.", { head: PUSHED_SHA, base: BASE_SHA, adaptations: 0 }, OWN_BRANCH);
    const edited = ownPr().body.replace(HEAD_SHA, PUSHED_SHA);
    for (const body of [forged, edited]) {
      const github = new FakeGitHub(ownPr({ headSha: PUSHED_SHA, body }));
      github.checks = RED;
      const calls: string[] = [];
      const entries = await reviewOpenPullRequests(context(github), steps(calls));
      expect(entries[0]).toMatchObject({ outcome: "left-alone", detail: "its body has no state the tool signed for this PR: someone made or edited it, or the key changed" });
      expect(calls).toEqual([]);
      expect(github.calls.filter((call) => !call.startsWith("listOpenPullRequests"))).toEqual([]);
    }
  });

  it("runs nothing on a PR whose plan someone edited, at the tool's own head", async () => {
    const signed = marked(`Body.\n\n${planBlock({ moves: ["a"] })}`, { head: HEAD_SHA, base: BASE_SHA, adaptations: 0 });
    const github = new FakeGitHub(ownPr({ body: signed.replace(planBlock({ moves: ["a"] }), planBlock({ moves: ["b"] })) }));
    github.checks = RED;
    const calls: string[] = [];
    const entries = await reviewOpenPullRequests(context(github), steps(calls));
    expect(entries[0]).toMatchObject({ outcome: "left-alone" });
    expect(calls).toEqual([]);
  });

  it("doesn't even list a PR someone else authored with the tool's branch, marker, label and a copied body", async () => {
    const github = new FakeGitHub(ownPr({ author: "a-writer" }));
    github.checks = RED;
    const calls: string[] = [];
    expect(await reviewOpenPullRequests(context(github), steps(calls))).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("trusts an unsigned state whoever wrote it, with trusted-editors, and still only the token's PRs", async () => {
    const trusting = { ...SIGNED, trust: { mode: "trusted-editors" } as const };
    const github = new FakeGitHub(ownPr({ body: withMarker(trusting, "Body.", { head: HEAD_SHA, base: BASE_SHA, adaptations: 0 }, OWN_BRANCH) }), ownPr({ number: 8, nodeId: "n8", author: "a-writer" }));
    github.checks = RED;
    const calls: string[] = [];
    const entries = await reviewOpenPullRequests({ ...context(github), trust: trusting.trust }, steps(calls));
    expect(entries.map((entry) => [entry.number, entry.outcome])).toEqual([[7, "adapted"]]);
  });

  it("leaves a PR whose state someone removed alone", async () => {
    const github = new FakeGitHub(ownPr({ headSha: PUSHED_SHA, body: `Rewritten.\n\n${RULES.marker}\n` }));
    const entries = await reviewOpenPullRequests(context(github, new InMemoryWorkspace(), workingCopy()), steps());
    expect(entries[0]).toMatchObject({ outcome: "left-alone", detail: "its body has no state the tool signed for this PR: someone made or edited it, or the key changed" });
    expect(github.calls.filter((call) => !call.startsWith("listOpenPullRequests"))).toEqual([]);
  });

  it.each([0, MAX_ADAPTATIONS])("only reports a failed CI it can't adapt to, however many reviews find it (attempts already spent: %i)", async (adaptations) => {
    const body = marked("Body.", { head: HEAD_SHA, base: BASE_SHA, adaptations });
    const github = new FakeGitHub(ownPr({ body }));
    github.checks = RED;
    const calls: string[] = [];
    for (let review = 0; review < MAX_ADAPTATIONS + 2; review++) {
      expect((await reviewOpenPullRequests(context(github), { ...steps(calls), unadaptable: () => "nothing to adapt" }))[0]).toMatchObject({ outcome: "ci-unadaptable", detail: "nothing to adapt" });
    }
    expect(calls).toEqual([]);
    expect(github.prs.get(7)).toMatchObject({ state: "open", body });
  });

  it("counts an adaptation before the agent starts, so failing attempts still run out", async () => {
    const github = new FakeGitHub(ownPr());
    github.checks = RED;
    let calls = 0;
    const failing: ReviewSteps = {
      ...steps(),
      async adapt() {
        calls++;
        throw new Error("the agent's answer failed its schema");
      },
    };
    expect((await reviewOpenPullRequests(context(github), failing))[0]).toMatchObject({ outcome: "error" });
    expect(stateOf(github.prs.get(7)!.body)?.adaptations).toBe(1);
    expect((await reviewOpenPullRequests(context(github), failing))[0]).toMatchObject({ outcome: "error" });
    expect((await reviewOpenPullRequests(context(github), failing))[0]).toMatchObject({ outcome: "closed" });
    expect(calls).toBe(2);
  });
  describe("a PR the cooldown holds", () => {
    const UNTIL = "2026-10-13T00:00:00.000Z";
    const holding = (kind: "waiting" | "aged", calls: string[] = []): ReviewSteps => ({ ...steps(calls), disposition: async () => kind === "aged" ? { kind: "graduated", reason: "the tool retired it" } : { kind: "proceed", held: { until: UNTIL } } });
    const step = (name: string, conclusion: string) => ({ name, status: "completed", conclusion });
    const CI_HOLDING = {
      source: "actions-jobs" as const,
      checkRuns: [
        { name: "supply-chain / supply-chain", status: "completed", conclusion: "success" },
        { name: "supply-chain / cooldown", status: "completed", conclusion: "failure", steps: [step(COOLDOWN_STEPS.evaluate, "success"), step(COOLDOWN_STEPS.hold, "failure")] },
      ],
      statuses: [],
    };

    it("stays a draft on green CI, or when only the cooldown holds it, with no model", async () => {
      for (const checks of [GREEN, CI_HOLDING]) {
        const github = new FakeGitHub(ownPr());
        github.checks = checks;
        const calls: string[] = [];
        expect((await reviewOpenPullRequests(context(github), holding("waiting", calls)))[0]).toMatchObject({ outcome: "held", detail: `until ${UNTIL}` });
        expect(github.prs.get(7)?.isDraft).toBe(true);
        expect(calls).toEqual([]);
      }
    });

    it("displays an unknown disposition hold without calculating its age", async () => {
      const github = new FakeGitHub(ownPr());
      github.checks = GREEN;
      const calls: string[] = [];
      expect((await reviewOpenPullRequests(context(github), { ...steps(calls), disposition: async () => ({ kind: "proceed", held: { until: "unknown" } }) }))[0])
        .toMatchObject({ outcome: "held", detail: "until unknown" });
      expect(github.prs.get(7)!.isDraft).toBe(true);
      expect(calls).toEqual([]);
    });

    it("stays a draft when an older gate's rescan status holds it, its own cooldown green, held or untracked, with no model and no adaptation", async () => {
      const rescanHeld = { ...CI_HOLDING, checkRuns: [CI_HOLDING.checkRuns[0]!, { name: "supply-chain / cooldown", status: "completed", conclusion: "success" }], statuses: [{ context: "supply-chain / cooldown", state: "failure" }] };
      for (const [checks, tracked] of [[rescanHeld, true], [rescanHeld, false], [{ ...CI_HOLDING, statuses: rescanHeld.statuses }, true]] as const) {
        const github = new FakeGitHub(ownPr());
        github.checks = checks;
        const calls: string[] = [];
        const entry = (await reviewOpenPullRequests(context(github), tracked ? holding("waiting", calls) : steps(calls)))[0];
        expect(entry?.outcome).toBe("held");
        expect(calls).toEqual([]);
        expect(stateOf(github.prs.get(7)!.body)?.adaptations ?? 0).toBe(0);
      }
      // A cooldown the rescan couldn't evaluate is broken, not waiting.
      const github = new FakeGitHub(ownPr());
      github.checks = { ...rescanHeld, statuses: [{ context: "supply-chain / cooldown", state: "error" }] };
      expect((await reviewOpenPullRequests(context(github), steps()))[0]?.outcome).not.toBe("held");
    });

    it("adapts as usual when the cooldown failed without an evaluation, or something else failed", async () => {
      const broken = { ...CI_HOLDING, checkRuns: [CI_HOLDING.checkRuns[0]!, { ...CI_HOLDING.checkRuns[1]!, steps: [step(COOLDOWN_STEPS.evaluate, "failure")] }] };
      for (const checks of [broken, RED]) {
        const github = new FakeGitHub(ownPr());
        github.checks = checks;
        const calls: string[] = [];
        expect((await reviewOpenPullRequests(context(github), holding("waiting", calls)))[0]?.outcome).toBe("adapted");
        expect(calls).toEqual(["adapt #7 attempt 1"]);
      }
    });

    it("reports a graduation the tool completed before looking at the base or CI", async () => {
      const github = new FakeGitHub(ownPr());
      github.checks = GREEN;
      const calls: string[] = [];
      const workspace = new InMemoryWorkspace();
      const entries = await reviewOpenPullRequests(context(github, workspace, workingCopy(NEW_BASE)), holding("aged", calls));
      expect(workspace.preparations).toEqual([]);
      expect(entries[0]).toMatchObject({ outcome: "graduated", detail: "the tool retired it" });
      expect(github.calls.some((call) => call.startsWith("headChecks"))).toBe(false);
      expect(calls).toEqual([]);
      expect(github.calls.some((call) => call.startsWith("markReadyForReview"))).toBe(false);
    });

    it("leaves a disposition-held PR a person marked ready alone", async () => {
      const github = new FakeGitHub(ownPr({ isDraft: false }));
      github.checks = RED;
      const calls: string[] = [];
      const workspace = new InMemoryWorkspace();
      expect((await reviewOpenPullRequests(context(github, workspace), holding("waiting", calls)))[0]).toMatchObject({ outcome: "left-alone", detail: "a person marked the held PR ready" });
      expect(github.prs.get(7)?.state).toBe("open");
      expect(workspace.preparations).toEqual([]);
      expect(calls).toEqual([]);
    });
  });
});
