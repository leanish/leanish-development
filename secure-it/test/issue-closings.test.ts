import { MAX_BODY_CHARS } from "@leanish/agent-runtime/github/github-client";
import { describe, expect, it } from "vitest";

import { closingNotices } from "../src/issue-closings.ts";
import type { FindingKey } from "../src/issue-model.ts";
import type { TrackedIssue } from "../src/issue-reconcile.ts";

describe("closingNotices", () => {
  const closedByHand = (findings: ReadonlyArray<FindingKey>): TrackedIssue => ({
    number: 1, state: "closed", closing: "c1", closedByPerson: true,
    record: { findings, absences: [] },
  } as unknown as TrackedIssue);
  const findings = (count: number): FindingKey[] =>
    Array.from({ length: count }, (_, index) => ({ ecosystem: "npm", name: `package-${index}`, ids: [`GHSA-${"x".repeat(80)}-${index}`] }));

  it("lists every finding a dismissal covers while they fit", () => {
    const [notice] = closingNotices([closedByHand(findings(20))], []);
    expect(notice!.body).toContain("npm package-19 ");
    expect(notice!.body).not.toContain("more this issue tracks");
  });

  it("cuts the list of a large issue to what a comment holds, saying how many it leaves out", () => {
    const [notice] = closingNotices([closedByHand(findings(900))], []);
    expect(notice!.body.length).toBeLessThan(MAX_BODY_CHARS);
    const listed = notice!.body.match(/npm package-/g)!.length;
    expect(notice!.body).toContain(`, and ${900 - listed} more this issue tracks.`);
  });

  it("counts a finding too long to list instead of saying there are more", () => {
    const [finding] = findings(1);
    const [notice] = closingNotices([closedByHand([{ ...finding!, ids: Array.from({ length: 2_000 }, (_, id) => `GHSA-${id}-xxxxxxxxxxxx`) }])], []);
    expect(notice!.body).toContain("dismissal of these findings: 1 finding too long to list here.");
  });
});
