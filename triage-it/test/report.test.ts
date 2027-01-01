import { Parser } from "commonmark";
import { describe, expect, it } from "vitest";

import { type Answer, assertActionable, markdownReport, PRIVATE_REPLY, triageOf } from "../src/report.ts";
import { ANSWER, TICKET } from "./fixtures.ts";

const CLONE = { projectId: "leanish/widget", path: "/tmp/x/repository", branch: "main", headSha: "0123456789", files: new Set(["src/client.ts"]) };
const reportOf = (answer: Partial<Answer>, ticket = TICKET) => markdownReport(triageOf(ticket, CLONE, { ...ANSWER, ...answer }));

/** What the page shows as code. */
function codeIn(markdown: string): ReadonlyArray<string | null> {
  const walker = new Parser().parse(markdown).walker();
  const code = [];
  for (let event = walker.next(); event !== null; event = walker.next()) if (event.entering && event.node.type.startsWith("code")) code.push(event.node.literal);
  return code;
}

describe("assertActionable", () => {
  it.each<[string, Partial<Answer>]>([
    ["no change", { change: " " }],
    ["no way to check it", { acceptanceCriteria: [" "] }],
    ["nothing to ask", { verdict: "needs-information", questions: [""] }],
    ["no reply", { reply: " " }],
  ])("refuses a verdict with %s", (_, answer) => {
    expect(() => assertActionable({ ...ANSWER, ...answer })).toThrow("the agent said");
  });

  it.each<[string, Partial<Answer>]>([
    ["a possible vulnerability", { vulnerability: { suspected: true, reason: "r" } }],
    ["a duplicate", { duplicateOf: "#1" }],
    ["a decision for the owner", { ownerDecision: "Which licence." }],
  ])("lets the owner know of %s even when the rest is incomplete", (_, answer) => {
    expect(() => assertActionable({ ...ANSWER, verdict: "needs-information", questions: [], ...answer })).not.toThrow();
  });

  it("asks for neither when nothing should change", () => {
    expect(() => assertActionable({ ...ANSWER, verdict: "not-advisable", change: "", acceptanceCriteria: [] })).not.toThrow();
  });
});

describe("triageOf", () => {
  it("says which evidence the repository doesn't have", () => {
    const evidence = ["src/client.ts", "/tmp/x/repository/src/client.ts", "./src/client.ts", "src/", "src/cli", "src/made-up.ts", "../../etc/passwd"].map((file) => ({ file, shows: "x" }));
    expect(triageOf(TICKET, CLONE, { ...ANSWER, evidence }).evidence.map(({ file, found }) => [file, found])).toEqual([
      ["src/client.ts", true],
      ["src/client.ts", true],
      ["src/client.ts", true],
      ["src", true],
      ["src/cli", false],
      ["src/made-up.ts", false],
      ["../../etc/passwd", false],
    ]);
  });
});

describe("markdownReport", () => {
  it("has the verdict, what supports it and what to do", () => {
    expect(reportOf({ risks: ["Slower failures."], questions: ["Why 5?"] }, { ...TICKET, omittedComments: 4 })).toBe(`# Triage: ABC-1

**It can be done.** The number is a constant.

- **Code:** leanish/widget, main at 0123456
- **Size:** small
- **Not read:** the 4 oldest comments

## Evidence

- \`src/client.ts\`:1: RETRIES is 3

## Proposed change

\`\`\`markdown
Set RETRIES to 5 in src/client.ts.
\`\`\`

## Done when

\`\`\`markdown
- It retries 5 times.
\`\`\`

## Risks

- Slower failures.

## Questions for the author

- Why 5?

## Draft reply

Read it before you post it: the agent can miss a vulnerability, or quote what should stay private.

\`\`\`markdown
Thanks, we'll do it.
\`\`\`
`);
  });

  it("doesn't mention comments when it read them all", () => {
    expect(reportOf({}, { ...TICKET, omittedComments: 0 })).not.toContain("Not read");
  });

  it("starts with the warning when it may be a vulnerability", () => {
    const report = reportOf({ vulnerability: { suspected: true, reason: "Anyone can read the files." }, reply: "Yes, src/client.ts lets anyone in." });
    expect(report.split("\n\n")[1]).toBe("> **You need to act:** **it may describe a vulnerability: don't discuss it in public.** Anyone can read the files.");
    expect(report).toContain(PRIVATE_REPLY);
    expect(report).not.toContain("lets anyone in");
  });

  it("points out a file that doesn't exist", () => {
    expect(reportOf({ evidence: [{ file: "src/made-up.ts", shows: "x" }] })).toContain("- `src/made-up.ts` **(the repository has no such file)**: x");
  });

  it("leaves nothing from the ticket hidden, or able to act on the page or the terminal", () => {
    const hostile = "a <img src=x> ![b](https://x.example) <!-- c --> \u001B[31m\u200B\n# d";
    const report = reportOf({ summary: hostile, reply: `\`\`\`\n${hostile}` });
    expect(report).toContain("a \\<img src=x> \\![b](https://x.example) [hidden HTML comment starts] c [hidden HTML comment ends] [U+001B][31m[U+200B] # d");
    expect(report).toContain("````markdown\n```\na <img src=x>");
    for (const hidden of ["<!--", "\u001B", "\u200B"]) expect(report).not.toContain(hidden);
  });

  it.each(["src/__init__.py", "docs/*name*.md", "a`b``c", "`a`", "src/[id]/<b>.ts"])("shows %s as it is, in the evidence and in the criteria", (name) => {
    const code = codeIn(reportOf({ evidence: [{ file: name, shows: "x" }], acceptanceCriteria: [`${name} is there.`, "It prints:\n  a  b"] }));
    expect(code).toContain(name);
    expect(code).toContain(`- ${name} is there.\n- It prints:\n  a  b\n`);
  });
});
