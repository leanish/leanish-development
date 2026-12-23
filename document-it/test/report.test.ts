import { expect, it } from "vitest";

import { type Finding, markdownReport } from "../src/report.ts";

const finding = (location: string, confidence: number): Finding => ({ type: "wrong", location, claim: "Old.", correction: "New.", confidence });

it("lists the surest findings first", () => {
  expect(markdownReport("widget", { summary: "Two drifts.", findings: [finding("docs/a.md", 0.5), finding("README.md", 1)] })).toBe(
    `# Documentation audit: widget

Two drifts.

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

it("says so when nothing drifted", () => {
  expect(markdownReport("widget", { summary: "Checked README.md.", findings: [] })).toBe("# Documentation audit: widget\n\nChecked README.md.\n\nNo drift found.\n");
});
