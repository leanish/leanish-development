import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished } from "vitest";

import { emitReport, markdownSummary, type Report } from "../src/report.ts";

const REPORT: Report = {
  schemaVersion: 2, mode: "compare", tool: { commit: undefined, osvScanner: undefined }, configDigest: "default", baseSha: undefined, headSha: "abc",
  startedAt: "2026-12-28T00:00:00Z", completedAt: "2026-12-28T00:00:00Z", completed: true, verdict: "fail",
  failures: [], warnings: [], notes: [], gaps: [], error: undefined, cooldown: undefined,
};

it("shows what the PR names as it is in the summary, so that it can't format it or hide part of it", () => {
  const name = "<!-- [a](https://evil.example) **b** `c` | &lt;\n\n## d  e\u001b[2J";
  const shown = "\\<\\!-- \\[a\\](https://evil.example) \\*\\*b\\*\\* \\`c\\` \\| \\&lt; \\#\\# d &nbsp;e\\\\u001b\\[2J";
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

it.each([["1. a", "1\\. a"], ["12) a", "12\\) a"], ["- a", "\\- a"], ["+ a", "\\+ a"], ["1.2.3", "1.2.3"], ["---", "\\---"], ["--- -", "\\--- -"], ["-a", "-a"], ["--a", "--a"]])("starts no list or line inside the summary's own: %s", (text, shown) => {
  expect(markdownSummary({ ...REPORT, failures: [text] })).toContain(`- ${shown}\n`);
});

it.each([true, false])("lets no name act on a log or pass for a line of the report (annotations: %s)", async (annotations) => {
  const lines: string[] = [];
  const text = "a\u001b[2J\u009b\nsupply-chain compare: pass\r\nb";
  await emitReport({ ...REPORT, failures: [text], warnings: [text], error: text }, { reportPath: undefined, summaryPath: undefined, annotations, log: (line) => lines.push(line) });
  const shown = annotations ? "a\\u001b[2J\\u009b%0Asupply-chain compare: pass%0D%0Ab" : "a\\u001b[2J\\u009b\n  supply-chain compare: pass\n  b";
  expect(lines.filter((line) => line.endsWith(shown))).toHaveLength(3);
});

it("writes the same text to its JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "supply-chain-report-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const reportPath = join(dir, "report.json");
  await emitReport({ ...REPORT, failures: ["a\u001b\n  b"] }, { reportPath, summaryPath: undefined, annotations: false, log: () => {} });
  expect(JSON.parse(await readFile(reportPath, "utf8"))).toMatchObject({ failures: ["a\u001b\n  b"] });
});
