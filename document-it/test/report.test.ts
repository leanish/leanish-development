import { expect, it } from "vitest";

import { type Audit, type Finding, markdownReport } from "../src/report.ts";

const finding = (location: string, confidence: number, impact: Finding["impact"] = "misleads"): Finding => ({ type: "wrong", impact, location, claim: "Old.", correction: "New.", evidence: "src/a.ts#A", confidence });
const audit = (parts: Partial<Audit> = {}): Audit => ({ summary: "Read it all.", codeFound: true, audited: ["README.md"], notChecked: [], leftOut: [], findings: [], ...parts });

it("lists first the findings that affect a reader most, and among those the surest", () => {
  const findings = [finding("a.md", 1, "detail"), finding("b.md", 0.5), finding("c.md", 0.6, "breaks"), finding("d.md", 0.9), finding("e.md", 0.7, "breaks"), finding("f.md", 0.4, "unsafe")];
  const headings = markdownReport("widget", audit({ findings })).match(/^## .+/gm);
  expect(headings).toEqual(["## 1. f.md", "## 2. e.md", "## 3. c.md", "## 4. d.md", "## 5. b.md", "## 6. a.md"]);
});

it("shows each finding with its effect, what it proposes and the evidence", () => {
  expect(markdownReport("widget", audit({ findings: [finding("docs/a.md", 0.5, "detail"), finding("README.md", 1, "breaks")] }))).toBe(
    `# Documentation audit: widget

Read it all.

**Audited:** README.md

**Not checked:** nothing

**Left out:** nothing

## 1. README.md

**breaks** (wrong, 100% sure)

**Now:**

\`\`\`text
Old.
\`\`\`

**Proposed action:**

\`\`\`text
New.
\`\`\`

**Evidence:** src/a.ts#A

## 2. docs/a.md

**detail** (wrong, 50% sure)

**Now:**

\`\`\`text
Old.
\`\`\`

**Proposed action:**

\`\`\`text
New.
\`\`\`

**Evidence:** src/a.ts#A
`,
  );
});

it("shows which docs were audited, not checked and left out", () => {
  const report = markdownReport("widget", audit({ audited: ["README.md, except Development", "docs/usage.md"], notChecked: ["doc comments in src/"], leftOut: ["AGENTS.md", "CHANGELOG.md, past releases"] }));
  expect(report).toContain("**Audited:** README.md, except Development; docs/usage.md\n");
  expect(report).toContain("**Not checked:** doc comments in src/\n");
  expect(report).toContain("**Left out:** AGENTS.md; CHANGELOG.md, past releases\n");
});

it("says no drift was found only when something was checked", () => {
  expect(markdownReport("widget", audit())).toContain("No drift found in what was audited.");

  for (const unchecked of [audit({ codeFound: false }), audit({ audited: [] }), audit({ audited: [], notChecked: ["README.md"] })]) {
    expect(markdownReport("widget", unchecked)).toContain("Nothing was checked");
    expect(markdownReport("widget", unchecked)).not.toContain("No drift found in what was audited.");
  }
  expect(markdownReport("widget", audit({ audited: [], notChecked: ["README.md"] }))).not.toContain("no documentation for users was found");
});

it("keeps the name in its heading's line", () => {
  expect(markdownReport("widget\n## Fake <b>", audit())).toMatch(/^# Documentation audit: widget ## Fake \\<b>\n\n/);
});

it("keeps the agent's text from acting as Markdown, HTML or terminal codes", () => {
  const hostile = "a\u001b[2J\n## Fake\n![x](https://example.com/?s=1) <img src=x> \\<b> \\\\![y](z)";
  const report = markdownReport("widget", audit({ summary: hostile, findings: [{ ...finding("README.md", 1), correction: "```\n## Fake\n```" }] }));
  expect(report).toContain("a[2J ## Fake \\![x](https://example.com/?s=1) \\<img src=x> \\\\\\<b> \\\\\\\\\\![y](z)\n");
  expect(report).toContain("````text\n```\n## Fake\n```\n````");
});
