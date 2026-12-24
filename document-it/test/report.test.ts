import { expect, it } from "vitest";

import { type Audit, type Finding, markdownReport } from "../src/report.ts";

const finding = (location: string, confidence: number): Finding => ({ type: "wrong", location, claim: "Old.", correction: "New.", confidence });
const audit = (parts: Partial<Audit> = {}): Audit => ({ summary: "Read it all.", codeFound: true, audited: ["README.md"], leftOut: [], findings: [], ...parts });

it("lists the surest findings first", () => {
  expect(markdownReport("widget", audit({ findings: [finding("docs/a.md", 0.5), finding("README.md", 1)] }))).toBe(
    `# Documentation audit: widget

Read it all.

**Audited:** README.md

**Left out, as internal:** nothing

## 1. README.md

**wrong**, 100% sure

**Now:** Old.

**Correction:** New.

## 2. docs/a.md

**wrong**, 50% sure

**Now:** Old.

**Correction:** New.
`,
  );
});

it("shows which docs were audited and which were left out", () => {
  const report = markdownReport("widget", audit({ audited: ["README.md, except Development", "docs/usage.md"], leftOut: ["AGENTS.md"] }));
  expect(report).toContain("**Audited:** README.md, except Development; docs/usage.md\n");
  expect(report).toContain("**Left out, as internal:** AGENTS.md\n");
});

it("says no drift was found only when something was checked", () => {
  expect(markdownReport("widget", audit())).toContain("No drift found.");

  for (const unchecked of [audit({ codeFound: false }), audit({ audited: [] })]) {
    expect(markdownReport("widget", unchecked)).toContain("Nothing was checked");
    expect(markdownReport("widget", unchecked)).not.toContain("No drift found.");
  }
});
