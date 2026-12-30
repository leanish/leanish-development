import type { SecurityFix } from "@leanish/gate/security-candidates";
import { describe, expect, it } from "vitest";

import { assessmentOf, type AssessmentInputs, youngOf } from "../src/issue-assessment.ts";
import type { ObservedFinding } from "../src/issue-model.ts";
import { reconcile } from "../src/issue-reconcile.ts";
import { recordOf } from "../src/issue-text.ts";
import { sealFor, writerFor } from "./issue-seal.ts";
import { type ChangePlan, type SecurityUnit, selectWork } from "../src/plan.ts";

/** Issue records as the tool signs them for this file's repository. */
const ISSUE_WRITER = writerFor("acme/widget");
const SEAL = sealFor("acme/widget");

describe("youngOf", () => {
  const unit = (induced: Array<{ name: string; version: string }>): SecurityUnit => ({ kind: "routine", topic: "security", work: [{
    ecosystem: "Maven", name: "g:parent", from: "1.0", locations: [":runtimeClasspath"], targets: [], unfixable: [], malicious: false, severity: "HIGH",
    to: { version: "1.1", line: "1", aged: true, major: false, blockers: [] }, problem: undefined, induced,
  }] });
  const plan = { moves: [] } as unknown as ChangePlan;
  const now = new Date("2026-11-03T00:00:00Z");
  const dates: Record<string, string | undefined> = { "g:young": "2026-11-05T00:00:00.000Z", "g:aged": "2026-10-30T00:00:00.000Z", "g:undated": undefined };

  it("counts what a parent probe resolved as young while it's younger than the wait or undated, unless trusted", async () => {
    const young = await youngOf(unit([{ name: "g:young", version: "2" }, { name: "g:aged", version: "2" }, { name: "g:undated", version: "2" }, { name: "t:trusted", version: "2" }]), plan, {
      now, trusted: (pkg) => pkg.name.startsWith("t:"), eligibleAt: async (pkg) => dates[pkg.name],
    });
    expect(young).toEqual([
      { ecosystem: "Maven", name: "g:young", version: "2", eligibleAt: "2026-11-05T00:00:00.000Z" },
      { ecosystem: "Maven", name: "g:undated", version: "2", eligibleAt: "unknown" },
    ]);
  });

  it("reads a date it can't get as unknown rather than failing", async () => {
    const young = await youngOf(unit([{ name: "g:young", version: "2" }]), plan, { now, trusted: () => false, eligibleAt: async () => {
      throw new Error("registry 503");
    } });
    expect(young).toEqual([{ ecosystem: "Maven", name: "g:young", version: "2", eligibleAt: "unknown" }]);
  });

  it("counts a young companion only where the plan brings it", async () => {
    const companion = { name: "lib", version: "2", exempt: true };
    const requiredNpm = [{ ...companion, path: "node_modules/lib", retained: true }] as unknown as NonNullable<typeof plan.requiredNpm>;
    const inputs = { now, trusted: () => false, eligibleAt: async () => "2026-11-05T00:00:00.000Z" };
    expect(await youngOf(unit([]), { ...plan, requiredNpm }, inputs)).toEqual([]);
    const added = [...requiredNpm, { ...companion, path: "node_modules/app/node_modules/lib" }] as typeof requiredNpm;
    expect(await youngOf(unit([]), { ...plan, requiredNpm: added }, inputs)).toEqual([{ ecosystem: "npm", name: "lib", version: "2", eligibleAt: "2026-11-05T00:00:00.000Z" }]);
  });

  it("keeps a rule-chosen young target young even when its date appears past the wait", async () => {
    const chosen = unit([]);
    const fix = chosen.work[0]!;
    const young = await youngOf({ ...chosen, work: [{ ...fix, to: { ...fix.to!, aged: false } }] }, plan, {
      now, trusted: () => false, eligibleAt: async () => "2026-10-30T00:00:00.000Z",
    });
    expect(young).toEqual([{ ecosystem: "Maven", name: "g:parent", version: "1.1", eligibleAt: "2026-10-30T00:00:00.000Z" }]);
  });
});

describe("assessmentOf", () => {
  const finding = (name: string, reviewed: boolean): ObservedFinding => ({ ecosystem: "npm", name, ids: [`GHSA-${name}`], versions: ["1.0.0"], reviewed, malicious: false, severity: "HIGH" });
  const fix = (overrides: Partial<SecurityFix>): SecurityFix => ({
    ecosystem: "npm", name: "lib", from: "1.0.0", locations: ["package-lock.json"], targets: [], unfixable: [], malicious: false, severity: "HIGH",
    to: undefined, problem: undefined, ...overrides,
  });
  // Through `selectWork`, as a run builds it: the blocked groups are the rule's own.
  const assess = (observations: ObservedFinding[], fixes: SecurityFix[], undecided = new Map<string, string>(), planningCauses = new Map<string, string>()) => assessmentOf({
    base: "main", sha: "a".repeat(40), complete: true, scanComplete: true, observations, units: [], blocked: selectWork(fixes).blocked, planningCauses, undecided, trusted: () => false,
    eligibleAt: async () => undefined, now: new Date("2026-11-04T00:00:00Z"), prOf: () => undefined,
  });
  const report = fix({ problem: "lib@1.0.0 is affected by GHSA-lib, only in the project's repository advisories: no fix is proposed until a reviewed source lists it", unreviewedOnly: true });

  it("reports a package only its own repository advisories name, even when the rule listed it as not fixed", async () => {
    const { subjects } = await assess([finding("lib", false)], [report]);
    expect(subjects).toEqual([expect.objectContaining({ subject: { kind: "package", ecosystem: "npm", name: "lib" }, status: { kind: "informational" } })]);
  });

  it("keeps any other block of such a package, a strict pin's say", async () => {
    const pinned = fix({ from: "1.5.0", to: { version: "1.6.0", line: "1", aged: true, major: false, blockers: ["strictly pinned"] } });
    const { subjects } = await assess([finding("lib", false)], [report, pinned]);
    expect(subjects[0]!.status).toEqual(expect.objectContaining({ kind: "blocked", reason: "not-taken" }));
    expect(subjects[0]!.status).toEqual(expect.objectContaining({ detail: expect.stringContaining("lib@1.5.0: strictly pinned") }));
  });

  describe("with several blocked groups naming a package", () => {
    const assessWith = (blocked: AssessmentInputs["blocked"], observations: ObservedFinding[], undecided = new Map<string, string>()) => assessmentOf({
      base: "main", sha: "a".repeat(40), complete: true, scanComplete: true, observations, units: [], blocked, planningCauses: new Map(), undecided, trusted: () => false,
      eligibleAt: async () => undefined, now: new Date("2026-11-04T00:00:00Z"), prOf: () => undefined,
    });
    const reportOnly = { packages: ["npm|lib"], reasons: ["only in the project's repository advisories"], reportsOnly: true as const };
    const refusal = { packages: ["npm|lib", "npm|other"], reasons: ["strictly pinned"] };
    const shared = { packages: ["npm|lib"], reasons: ["strictly pinned", "no candidate passes"] };

    it.each([
      { order: "report first", blocked: [reportOnly, refusal] },
      { order: "refusal first", blocked: [refusal, reportOnly] },
    ])("blocks it on any refusal, with both reasons, $order", async ({ blocked }) => {
      const { subjects } = await assessWith(blocked, [finding("lib", false)]);
      expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "not-taken", detail: expect.stringContaining("strictly pinned") });
      expect(subjects[0]!.status).toEqual(expect.objectContaining({ detail: expect.stringContaining("only in the project's repository advisories") }));
    });

    it("only reports it when every group is only a report", async () => {
      const { subjects } = await assessWith([reportOnly, { ...reportOnly, reasons: ["another repository advisory"] }], [finding("lib", false)]);
      expect(subjects[0]!.status).toEqual({ kind: "informational" });
    });

    it("says a reason two groups share once", async () => {
      const { subjects } = await assessWith([refusal, shared], [finding("lib", true)]);
      expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "not-taken", detail: "strictly pinned; no candidate passes" });
    });

    it("keeps its issue writable when each reason fits but their union doesn't, whether it's new or already open", async () => {
      const long = (letter: string) => ({ packages: ["npm|lib"], reasons: [letter.repeat(34_000)] });
      const assessed = await assessWith([long("a"), long("b")], [finding("lib", true)]);
      const created = reconcile(assessed, [], ISSUE_WRITER);
      expect(created.notes).toEqual([]);
      const create = created.operations[0]!;
      if (create.kind !== "create") throw new Error("expected a create");
      expect(create.body).toContain("[truncated]");
      expect(create.body).toContain("**Blocked:** secure-it can't take a fix for it this run:");

      const short = await assessWith([{ packages: ["npm|lib"], reasons: ["no candidate passes"] }], [finding("lib", true)]);
      const { operations: [first] } = reconcile(short, [], ISSUE_WRITER);
      if (first?.kind !== "create") throw new Error("expected a create");
      const open = { number: 1, state: "open" as const, body: first.body, record: recordOf(first.body, SEAL)!, reopened: false, closedByPerson: false };
      const updated = reconcile(assessed, [open], ISSUE_WRITER);
      expect(updated.notes).toEqual([]);
      expect(updated.operations).toEqual([expect.objectContaining({ kind: "update", number: 1, body: expect.stringContaining("[truncated]") })]);
    });

    it("keeps a failed check ahead of them", async () => {
      const { subjects } = await assessWith([reportOnly, refusal], [finding("lib", true)], new Map([["npm|lib", "identity lookup failed"]]));
      expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "unassessed", detail: "a check failed for it this run: identity lookup failed" });
    });
  });

  it("says no fix can be taken for a reviewed finding the rule held back, with its reasons", async () => {
    const { subjects } = await assess([finding("lib", true), finding("lib", false)], [fix({ problem: "no candidate passes" })]);
    expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "not-taken", detail: "lib@1.0.0: no candidate passes" });
  });

  it("says a package a failed check left undecided couldn't be assessed, never that its candidates were refused", async () => {
    const failed = fix({ problem: "lib@1.0.0's publisher identity couldn't be read (HTTP 503)", undecided: true });
    const { subjects } = await assess([finding("lib", true)], [failed], new Map([["npm|lib", "lib@1.0.0's publisher identity couldn't be read (HTTP 503)"]]));
    expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "unassessed", detail: "a check failed for it this run: lib@1.0.0's publisher identity couldn't be read (HTTP 503)" });
  });

  it("names both a failed check and a planning failure of the same package", async () => {
    const { subjects } = await assess([finding("lib", true)], [], new Map([["npm|lib", "identity lookup failed"]]), new Map([["npm|lib", "lockfile unreadable"]]));
    expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "unassessed", detail: "a check failed for it this run: identity lookup failed; its planning failed too: lockfile unreadable" });
  });

  it("doesn't take a package for only reported when a failed check also left it undecided", async () => {
    // Its own block is only the repository's report, but it's also in a direct-peer set whose checks failed.
    const { subjects } = await assess([finding("lib", false)], [report], new Map([["npm|lib", "the direct-peer set of root couldn't be resolved"]]));
    expect(subjects[0]!.status).toEqual({ kind: "blocked", reason: "unassessed", detail: "a check failed for it this run: the direct-peer set of root couldn't be resolved" });
  });

  it("says why a malware repair held back by another package's failed check can't be taken", async () => {
    // Malware is fixed as one: b's own move is ready, but a's identity check failed, so neither goes.
    const a = fix({ name: "a", malicious: true, problem: "a@1.0.0's publisher identity couldn't be read (HTTP 503)", undecided: true });
    const b = fix({ name: "b", malicious: true, to: { version: "1.0.1", line: "1", aged: true, major: false, blockers: [] } });
    const { subjects } = await assess([{ ...finding("a", true), malicious: true }, { ...finding("b", true), malicious: true }], [a, b],
      new Map([["npm|a", "a@1.0.0's publisher identity couldn't be read (HTTP 503)"]]));
    const status = (name: string) => subjects.find((subject) => subject.subject.kind === "package" && subject.subject.name === name)!.status;
    expect(status("a")).toMatchObject({ kind: "blocked", reason: "unassessed" });
    expect(status("b")).toMatchObject({ kind: "blocked", reason: "not-taken", detail: expect.stringContaining("a@1.0.0's publisher identity couldn't be read") });
  });
});
