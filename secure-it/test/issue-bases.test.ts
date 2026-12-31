// Two base branches of one repository share its issues' listing, and nothing else: each one's runs read, change and close
// only their own.
import { describe, expect, it } from "vitest";

import { FakeGitHub, ownPr, TEST_SIGNING_KEY } from "@leanish/tool-runtime/test/fake-github";
import { FakeIssues } from "@leanish/tool-runtime/test/fake-issues";
import { planSection } from "@leanish/tool-runtime/plan-blocks";
import { recordSignature } from "@leanish/tool-runtime/record-signature";

import { decisionIssue } from "../src/decision-issues.ts";
import { endAttempt, recoverAttempts } from "../src/issue-attempts.ts";
import type { Assessment, Attempt, IssueRecord, ObservedFinding, SubjectAssessment } from "../src/issue-model.ts";
import { syncIssues } from "../src/issue-sync.ts";
import { ISSUE_LABEL, issueWriter, readRecord, recordOf } from "../src/issue-text.ts";
import type { ChangePlan } from "../src/plan.ts";
import { sealFor, TEST_TRUST } from "./issue-seal.ts";

const REPO = "acme/widget";
const RELEASE = "release/1.x";
const SHA = "a".repeat(40);
const LATER = "b".repeat(40);

const FINDING: ObservedFinding = { ecosystem: "npm", name: "lib", ids: ["GHSA-1"], versions: ["1.0.0"], reviewed: true, malicious: false, severity: "HIGH" };
const MOVES = [{ ecosystem: "npm" as const, name: "lib", from: "1.0.0", to: "1.0.1" }];
const FIX: SubjectAssessment = { subject: { kind: "decision", moves: MOVES }, findings: [FINDING], status: { kind: "eligible", trusted: [] } };

const assessed = (base: string, subjects: SubjectAssessment[], sha = SHA): Assessment => ({ base, sha, at: "2026-11-03T00:00:00.000Z", complete: true, subjects });
const run = (issues: FakeIssues, assessment: Assessment) => syncIssues({ issues, repo: REPO, base: assessment.base, trust: TEST_TRUST, clean: (body) => body }, assessment);
const numbersOf = (result: Awaited<ReturnType<typeof run>>) => result.tracked.map((issue) => issue.number);

/** `main`'s issue #1 and the release branch's #2, for the same decision at the same commit. */
async function bothOpen(): Promise<FakeIssues> {
  const issues = new FakeIssues();
  await run(issues, assessed("main", [FIX]));
  await run(issues, assessed(RELEASE, [FIX]));
  return issues;
}

/** An issue as a release before records named their branch wrote it: signed, version 1. */
function branchlessBody(): string {
  const record = { version: 1, subject: FIX.subject, openedAt: SHA, findings: [{ ecosystem: "npm", name: "lib", ids: ["GHSA-1"] }], absences: [], attempts: [] };
  const signature = recordSignature(TEST_SIGNING_KEY, "issue-record", { format: 1, tool: "secure-it", repo: REPO, record });
  return `${planSection({ heading: "## secure-it", people: "**Ready.**", payload: record, name: "record" })}\n\n<!-- leanish:record-sig ${signature} -->`;
}

describe("issues of two base branches", () => {
  it("gives each branch its own issue for the same decision at the same commit, and each says whose it is", async () => {
    const issues = await bothOpen();
    expect([...issues.issues.keys()]).toEqual([1, 2]);
    expect(recordOf(issues.issues.get(1)!.body, sealFor(REPO))).toMatchObject({ base: "main" });
    expect(recordOf(issues.issues.get(2)!.body, sealFor(REPO, RELEASE))).toMatchObject({ base: RELEASE });
    expect(issues.issues.get(1)!.body).toContain(`_Assessed \`main\` at \`${SHA.slice(0, 12)}\`._`);
    expect(issues.issues.get(2)!.body).toContain(`_Assessed \`${RELEASE}\` at \`${SHA.slice(0, 12)}\`._`);
    issues.calls.length = 0;
    expect(numbersOf(await run(issues, assessed("main", [FIX])))).toEqual([1]);
    expect(numbersOf(await run(issues, assessed(RELEASE, [FIX])))).toEqual([2]);
    expect(issues.calls).toEqual([]);
  });

  it("closes only the fixed branch's issue, and leaves the other's open as it was", async () => {
    const issues = await bothOpen();
    const other = issues.issues.get(2);
    await run(issues, assessed("main", [], LATER));
    expect(issues.issues.get(1)).toMatchObject({ state: "closed", stateReason: "completed" });
    expect(issues.issues.get(2)).toEqual(other);
    expect(other).toMatchObject({ state: "open" });
  });

  it.each([
    { by: "a person", close: async (issues: FakeIssues) => issues.setState(2, "closed", "owner"), asks: { events: false, closing: true } },
    { by: "secure-it", close: async (issues: FakeIssues) => void await run(issues, assessed(RELEASE, [], LATER)), asks: { events: true, closing: false } },
  ])("asks nothing about another branch's issue closed by $by, which its own runs ask about", async ({ close, asks }) => {
    const issues = await bothOpen();
    await close(issues);
    const events: number[] = [];
    const listEvents = issues.listEvents.bind(issues);
    issues.listEvents = async (args) => {
      events.push(args.number);
      return listEvents(args);
    };
    issues.closingQueries.length = 0;
    const asked = () => ({ events: events.includes(2), closing: issues.closingQueries.flat().includes(2) });
    await run(issues, assessed("main", [FIX], LATER));
    expect(asked()).toEqual({ events: false, closing: false });
    await run(issues, assessed(RELEASE, [], LATER));
    expect(asked()).toEqual(asks);
  });

  it("refuses to sync a branch's issues with another's assessment", async () => {
    const issues = await bothOpen();
    const sync = { issues, repo: REPO, base: "main", trust: TEST_TRUST, clean: (body: string) => body };
    await expect(syncIssues(sync, assessed(RELEASE, []))).rejects.toThrow("can't sync the issues of `main`");
    expect([...issues.issues.values()].map((issue) => issue.state)).toEqual(["open", "open"]);
  });

  it("takes a dismissal on one branch for nothing on the other", async () => {
    const issues = new FakeIssues();
    await run(issues, assessed("main", [FIX]));
    issues.setState(1, "closed", "owner");
    await run(issues, assessed(RELEASE, [FIX]));
    expect(issues.issues.get(2)).toMatchObject({ state: "open" });
    await run(issues, assessed("main", [FIX]));
    expect([...issues.issues.keys()]).toEqual([1, 2]);
  });

  it("creates nothing while an open issue can't be read, whichever branch it says it's for", async () => {
    const issues = new FakeIssues();
    await run(issues, assessed(RELEASE, [FIX]));
    const issue = issues.issues.get(1)!;
    issues.issues.set(1, { ...issue, body: issue.body.replace(/record-sig \S{43}/, `record-sig ${"A".repeat(43)}`) });
    const result = await run(issues, assessed("main", [FIX]));
    expect(result.unreadable).toEqual([1]);
    expect(issues.issues.size).toBe(1);
  });

  it("refuses to write another branch's record", () => {
    const record: IssueRecord = { version: 2, base: RELEASE, subject: FIX.subject, openedAt: SHA, findings: [], absences: [], attempts: [] };
    expect(() => issueWriter((body) => body, sealFor(REPO)).render(FIX, record, SHA)).toThrow("refusing to write it");
  });

  it("takes an issue a PR tracks for another decision's when it's another branch's", async () => {
    const issues = await bothOpen();
    const plan = { moves: MOVES.map((move) => ({ ...move, locations: [] })) } as unknown as ChangePlan;
    const reader = { issues, repo: REPO, base: "main", trust: TEST_TRUST };
    expect((await decisionIssue(reader, 1, plan))?.issue.number).toBe(1);
    expect(await decisionIssue(reader, 2, plan)).toBeUndefined();
  });
});

describe("issues from before records named their branch", () => {
  async function branchless(state: "open" | "closed"): Promise<FakeIssues> {
    const issues = new FakeIssues();
    await issues.createIssue({ repo: REPO, title: "secure-it: fixing lib (npm)", body: branchlessBody(), labels: [ISSUE_LABEL] });
    if (state === "closed") issues.setState(1, "closed", "owner");
    return issues;
  }

  it("reads one as nobody's, whole or not at all", () => {
    expect(readRecord(branchlessBody(), sealFor(REPO))).toEqual({ kind: "branchless" });
    expect(readRecord(branchlessBody().replace(/record-sig \S{43}/, `record-sig ${"A".repeat(43)}`), sealFor(REPO))).toEqual({ kind: "unreadable" });
  });

  it("opens the finding's issue beside an open one, which it leaves alone and names", async () => {
    const issues = await branchless("open");
    const before = issues.issues.get(1);
    const result = await run(issues, assessed("main", [FIX]));
    expect(numbersOf(result)).toEqual([2]);
    expect(result.unreadable).toEqual([]);
    expect(result.notes).toEqual([expect.stringContaining("#1: opened before secure-it's issues named their base branch")]);
    expect(result.reminders).toEqual(result.notes);
    expect(issues.issues.get(1)).toEqual(before);
  });

  it("takes a closed one for no branch's dismissal", async () => {
    const issues = await branchless("closed");
    const result = await run(issues, assessed("main", [FIX]));
    expect(numbersOf(result)).toEqual([2]);
    expect(result.notes).toEqual([]);
  });
});

describe("an early attempt whose PR targets another base branch", () => {
  const BRANCH = "secure-it/2026-11-01-take-early-5";

  async function attempting(attempt: Partial<Attempt>, baseRef: string) {
    const issues = new FakeIssues();
    const record: IssueRecord = {
      version: 2, base: "main", subject: FIX.subject, openedAt: SHA, findings: [{ ecosystem: "npm", name: "lib", ids: ["GHSA-1"] }], absences: [],
      attempts: [{ id: "a1", grantEventId: 5, branch: BRANCH, startedAt: "2026-11-01T00:00:00.000Z", ...attempt }],
    };
    const waiting: SubjectAssessment = { ...FIX, status: { kind: "waiting", young: [{ ecosystem: "npm", name: "lib", version: "1.0.1", eligibleAt: "2026-11-10T00:00:00.000Z" }] } };
    await issues.createIssue({ repo: REPO, title: "secure-it: fixing lib (npm)", body: issueWriter((body) => body, sealFor(REPO)).render(waiting, record, SHA).body, labels: [ISSUE_LABEL] });
    const github = new FakeGitHub(ownPr({ number: 7, headRef: BRANCH, baseRef, state: "closed", merged: true }));
    const client = { issues, github, repo: REPO, base: "main", trust: TEST_TRUST, clean: (body: string) => body, ours: () => true };
    const assessment = assessed("main", [waiting]);
    return { issues, client, assessment, tracked: (await run(issues, assessment)).tracked };
  }

  it.each([{ how: "attached before it moved", attempt: { pr: 7 } }, { how: "never attached", attempt: {} }])("ends it as interrupted, not as merged, when its PR ($how) was merged there", async ({ attempt }) => {
    const { issues, client, assessment, tracked } = await attempting(attempt, RELEASE);
    const notes = await recoverAttempts(client, tracked, assessment);
    expect(notes).toEqual([`#1: attempt a1 has PR #7 and ended (interrupted): #7 now targets ${RELEASE}`]);
    const body = issues.issues.get(1)!.body;
    expect(recordOf(body, sealFor(REPO))!.attempts).toMatchObject([{ id: "a1", pr: 7, outcome: "interrupted" }]);
    expect(body).toContain("**Waiting for the release-age wait.**");
  });

  it("ends it as interrupted, with that PR, when its unit fails after publishing it", async () => {
    const { issues, client, assessment } = await attempting({}, RELEASE);
    await endAttempt(client, 1, "a1", assessment);
    expect(recordOf(issues.issues.get(1)!.body, sealFor(REPO))!.attempts).toMatchObject([{ pr: 7, outcome: "interrupted" }]);
  });

  it.each(["none", "several"])("names no PR when %s could be its own", async (count) => {
    const { issues, client, assessment } = await attempting({}, RELEASE);
    if (count === "none") client.github.prs.clear();
    else client.github.prs.set(8, ownPr({ number: 8, headRef: BRANCH, baseRef: RELEASE }));
    await endAttempt(client, 1, "a1", assessment);
    const [attempt] = recordOf(issues.issues.get(1)!.body, sealFor(REPO))!.attempts;
    expect(attempt).toMatchObject({ outcome: "failed" });
    expect(attempt!.pr).toBeUndefined();
  });

  it("names no PR on a branch it was going to reuse, whose PR was moved before the attempt published", async () => {
    const reused = "secure-it/2026-10-30-security-updates";
    const { issues, client, assessment } = await attempting({ branch: reused }, RELEASE);
    client.github.prs.set(7, ownPr({ number: 7, headRef: reused, baseRef: RELEASE }));
    await endAttempt(client, 1, "a1", assessment);
    const [attempt] = recordOf(issues.issues.get(1)!.body, sealFor(REPO))!.attempts;
    expect(attempt).toMatchObject({ outcome: "failed" });
    expect(attempt!.pr).toBeUndefined();
  });

  it("takes the one into its own branch before one that was moved", async () => {
    const { issues, client, assessment } = await attempting({}, RELEASE);
    client.github.prs.set(8, ownPr({ number: 8, headRef: BRANCH, baseRef: "main" }));
    await endAttempt(client, 1, "a1", assessment);
    const [attempt] = recordOf(issues.issues.get(1)!.body, sealFor(REPO))!.attempts;
    expect(attempt).toMatchObject({ pr: 8 });
    expect(attempt!.outcome).toBeUndefined();
  });

  it("still takes one merged into its own branch for its fix", async () => {
    const { issues, client, assessment, tracked } = await attempting({}, "main");
    await recoverAttempts(client, tracked, assessment);
    expect(recordOf(issues.issues.get(1)!.body, sealFor(REPO))!.attempts).toMatchObject([{ pr: 7, outcome: "pr-merged" }]);
  });
});
