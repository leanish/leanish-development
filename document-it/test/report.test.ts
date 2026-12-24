import { expect, it } from "vitest";

import { type Audit, type Finding, markdownReport } from "../src/report.ts";

const finding = (location: string, confidence: number): Finding => ({ type: "wrong", location, claim: "Old.", correction: "New.", evidence: "src/a.ts#A", confidence });
const audit = (parts: Partial<Audit> = {}): Audit => ({ summary: "Read it all.", codeFound: true, audited: ["README.md"], notChecked: [], leftOut: [], findings: [], ...parts });

it("lists the surest findings first", () => {
  expect(markdownReport("widget", audit({ findings: [finding("docs/a.md", 0.5), finding("README.md", 1)] }))).toBe(
    `# Documentation audit: widget

Read it all.

**Audited:** README.md

**Not checked:** nothing

**Left out, as internal:** nothing

## 1. README.md

**wrong**, 100% sure

**Now:**

\`\`\`text
Old.
\`\`\`

**Correction:**

\`\`\`text
New.
\`\`\`

**In the code:** src/a.ts#A

## 2. docs/a.md

**wrong**, 50% sure

**Now:**

\`\`\`text
Old.
\`\`\`

**Correction:**

\`\`\`text
New.
\`\`\`

**In the code:** src/a.ts#A
`,
  );
});

it("shows which docs were audited, not checked and left out", () => {
  const report = markdownReport("widget", audit({ audited: ["README.md, except Development", "docs/usage.md"], notChecked: ["doc comments in src/"], leftOut: ["AGENTS.md"] }));
  expect(report).toContain("**Audited:** README.md, except Development; docs/usage.md\n");
  expect(report).toContain("**Not checked:** doc comments in src/\n");
  expect(report).toContain("**Left out, as internal:** AGENTS.md\n");
});

it("says no drift was found only when something was checked", () => {
  expect(markdownReport("widget", audit())).toContain("No drift found in what was audited.");

  for (const unchecked of [audit({ codeFound: false }), audit({ audited: [] })]) {
    expect(markdownReport("widget", unchecked)).toContain("Nothing was checked");
    expect(markdownReport("widget", unchecked)).not.toContain("No drift found in what was audited.");
  }
});

it("keeps the agent's text from acting as Markdown, HTML or terminal codes", () => {
  const hostile = "a\u001b[2J\n## Fake\n![x](https://example.com/?s=1) <img src=x>";
  const report = markdownReport("widget", audit({ summary: hostile, findings: [{ ...finding("README.md", 1), correction: "```\n## Fake\n```" }] }));
  expect(report).toContain("a[2J ## Fake \\![x](https://example.com/?s=1) \\<img src=x>\n");
  expect(report).toContain("````text\n```\n## Fake\n```\n````");
});
