import { expect, it } from "vitest";

import { emitReport, markdownSummary, type Report } from "../src/report.ts";

const REPORT: Report = {
  schemaVersion: 2, mode: "compare", tool: { commit: undefined, osvScanner: undefined }, configDigest: "default", baseSha: undefined, headSha: "abc",
  startedAt: "2026-12-28T00:00:00Z", completedAt: "2026-12-28T00:00:00Z", completed: true, verdict: "fail",
  failures: [], warnings: [], notes: [], gaps: [], error: undefined, cooldown: undefined,
};

it("shows what the PR names as it is in the summary, so that it can't format it or hide part of it", () => {
  const name = "<!-- [a](https://evil.example) **b** `c` | &lt;\n\n## d";
  const shown = "\\<\\!-- \\[a\\](https://evil.example) \\*\\*b\\*\\* \\`c\\` \\| \\&lt; \\#\\# d";
  const lines = [name];
  const summary = markdownSummary({ ...REPORT, failures: lines, warnings: lines, notes: lines, gaps: lines, error: name, cooldown: { evaluated: false, reason: name } });
  for (const title of ["Failures", "Warnings", "Coverage gaps", "Notes"]) expect(summary).toContain(`### ${title} (1)\n\n- ${shown}\n`);
  expect(summary).toContain(`**Error:** ${shown}\n`);
  expect(summary).toContain(`**Cooldown not evaluated:** ${shown}\n`);
  expect(summary).not.toContain(name);
});

it("logs each note and gap on one line, so that the rest of it can't pass for a command", async () => {
  const lines: string[] = [];
  await emitReport({ ...REPORT, notes: ["a\n::error::b"], gaps: ["c\r\n  d"] }, { reportPath: undefined, summaryPath: undefined, annotations: true, log: (line) => lines.push(line) });
  expect(lines).toEqual(["? gap: c d", "· a ::error::b", "supply-chain compare: fail"]);
});
