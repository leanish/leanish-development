import { type Node, Parser } from "commonmark";
import { describe, expect, it } from "vitest";

import { type Audit, type ExternalAudit, type Finding, markdownReport } from "../src/report.ts";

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

**Summary:** Read it all.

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

it("escapes only what would act, so that paths and addresses stay as they are", () => {
  const plain = "docs/my_file.md#set-up (1.2 < 2 & more), https://widget.example/a_b?x=1&y=2 | 50%!";
  expect(markdownReport("widget", audit({ summary: plain }))).toContain(`**Summary:** ${plain}\n`);
});

it("escapes strikethrough, which only GitHub's Markdown acts on", () => {
  expect(markdownReport("widget", audit({ summary: "~~a~~" }))).toContain("**Summary:** \\~\\~a\\~\\~\n");
});

it("shows by their codes the characters that reorder text", () => {
  const report = markdownReport("widget", audit({ findings: [{ ...finding("a\u202Edm.md", 1), claim: "b\u2066c\u200Fd\u200Ee\u061Cf" }] }));
  expect(report).toContain("## 1. a\\[U+202E]dm.md\n");
  expect(report).toContain("```text\nb[U+2066]c[U+200F]d[U+200E]e[U+061C]f\n```");
});

it("shows by their codes the characters that nobody would see", () => {
  const report = markdownReport("widget", audit({ findings: [{ ...finding("a\u200Bb.md", 1), claim: "c\u{E0041}d 👩\u200D💻" }] }));
  expect(report).toContain("a\\[U+200B]b.md");
  expect(report).toContain("c[U+E0041]d 👩\u200D💻");
});

// Any viewer may link a bare address, to itself: the parser doesn't, so every link it finds is one that the text made.
describe("whatever the text from outside says, as a Markdown parser reads it", () => {
  const nodesOf = (report: string): Node[] => {
    const nodes: Node[] = [];
    const walker = new Parser().parse(report).walker();
    for (let step = walker.next(); step !== null; step = walker.next()) if (step.entering) nodes.push(step.node);
    return nodes;
  };
  /** What the report is made of, without its text: one the parser splits is still one. */
  const structure = (report: string) => nodesOf(report).filter(({ type }) => type !== "text").map(({ type, level, info }) => `${type} ${level ?? ""} ${info ?? ""}`);
  /** The text of each heading, paragraph and code block. */
  const shownIn = (report: string) => {
    const shown: string[] = [];
    for (const { type, literal } of nodesOf(report)) {
      if (["heading", "paragraph", "code_block"].includes(type)) shown.push(literal ?? "");
      else shown.push((shown.pop() ?? "") + (literal ?? ""));
    }
    return shown;
  };

  /** Every field that takes text from the agent, a page, a website, a wiki or a checkout, with `text` in it. */
  const everywhere = (text: string): [string, ExternalAudit] => [text, {
    ...audit({ summary: text, audited: [text, text], notChecked: [text], leftOut: [text] }),
    findings: [1, 2].map(() => ({ ...finding(text, 1), claim: text, correction: text, evidence: text })),
    docs: { name: text, source: text, readAt: "2026-12-24T10:00:00.000Z", commit: "abcdef1234567" },
    projects: [{ name: text, branch: text, commit: "abcdef1234567" }],
  }];
  const MARK = "\uE000";
  const plain = markdownReport(...everywhere(MARK));
  const intended = structure(plain);
  const block = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "");
  /** What each line and block of the report should show with `text` in place of the mark. */
  const shownWith = (text: string) => shownIn(plain).map((shown) => {
    const filled = shown.replaceAll(MARK, () => block(text));
    return shown === `${MARK}\n` ? filled : filled.replace(/\s+/g, " ").trim();
  });

  function expectOnlyText(text: string): void {
    const report = markdownReport(...everywhere(text));
    expect(structure(report), JSON.stringify(text)).toEqual(intended);
    expect(shownIn(report), JSON.stringify(text)).toEqual(shownWith(text));
  }

  const PIECES = [
    "`", "``", "```", "````", "~", "~~~", "*", "**", "_", "__", "#", "##", "-", "- ", "+ ", "---", "===", "1. ", "1) ", "> ", ">", "|", "|---|", ":", "\\", "!", "[", "]", "(", ")", "![x](https://example.com/p)",
    "[README.md](https://example.com)", "[a]: https://example.com", "[a]", "[^1]", "<", "<b>", "</b>", "<!--", "-->", "<?x?>", "<![CDATA[", "<https://example.com>", "<a@example.com>", "<0@example.com>", "<img src=x>", "&", "&lt;", "&#96;", "&#x60;", "&copy;", "&copy", "&#x202E", "&#8238", "$x$",
    "\n", "\n\n", "\r", "\r\n", "\t", " ", "    ", "\u0000", "\u0001", "\u001b[2J", "\u007f", "\u0085", "\u00a0", "\u200c", "\u2028", "\u2029", "a", "é", "1", "text", "https://example.com/a_b",
  ];

  it.each(PIECES.map((piece) => [JSON.stringify(piece), piece]))("is only text: %s", (_, piece) => {
    for (const text of [piece, `a${piece}`, `${piece}a`, `a ${piece} b`, `a${piece}b${piece}c`, `\n${piece}\n${piece}\n`, `${piece}\u0001${piece}`]) expectOnlyText(text);
  });

  it("is only text in any combination", () => {
    // Always the same ones: a failure has to repeat.
    let state = 20261228;
    const next = (below: number) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return Math.floor((state / 2 ** 32) * below);
    };
    for (let i = 0; i < 3000; i++) expectOnlyText(Array.from({ length: 1 + next(9) }, () => PIECES[next(PIECES.length)]).join(""));
  });
});
