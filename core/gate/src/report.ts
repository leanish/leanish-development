/**
 * The run's report: a JSON document for machines (secure-it reads it, the
 * `cooldown` job evaluates it), plus GitHub annotations and a markdown
 * step summary for people. `completed` says whether the gate ran to the end;
 * `verdict` is `fail` whenever it didn't.
 */
import { createHash } from "node:crypto";
import { appendFile, writeFile } from "node:fs/promises";

import { type CooldownEvaluation, heldLines } from "./cooldown.ts";

/** 2: `cooldown` on comparisons. */
export const REPORT_SCHEMA_VERSION = 2;

export interface Report {
  readonly schemaVersion: number;
  readonly mode: "compare" | "scan";
  readonly tool: { readonly commit: string | undefined; readonly osvScanner: string | undefined };
  /** sha256 of supply-chain.json as read, `default` without one, or `unknown` when the run stopped before reading it. */
  readonly configDigest: string;
  readonly baseSha: string | undefined;
  readonly headSha: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly completed: boolean;
  readonly verdict: "pass" | "fail";
  readonly failures: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  readonly error: string | undefined;
  /** A comparison's held versions (`cooldown.ts`); undefined for scans and runs that didn't get that far. */
  readonly cooldown: CooldownEvaluation | undefined;
}

export function configDigest(text: string | undefined): string {
  return text === undefined ? "default" : `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

export interface ReportSinks {
  /** Where the JSON report goes, if anywhere. */
  readonly reportPath: string | undefined;
  /** `$GITHUB_STEP_SUMMARY`, if set. */
  readonly summaryPath: string | undefined;
  /** Whether to print `::error::` / `::warning::` workflow commands. */
  readonly annotations: boolean;
  readonly log: (line: string) => void;
}

export async function emitReport(report: Report, sinks: ReportSinks): Promise<void> {
  const escape = (text: string) => visible(text).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  for (const failure of report.failures) sinks.log(sinks.annotations ? `::error::${escape(failure)}` : `✗ ${indented(failure)}`);
  if (report.error !== undefined) sinks.log(sinks.annotations ? `::error::${escape(report.error)}` : `✗ ${indented(report.error)}`);
  for (const warning of report.warnings) sinks.log(sinks.annotations ? `::warning::${escape(warning)}` : `! ${indented(warning)}`);
  // On one line: Actions could read the rest as a command or an entry of its own.
  const oneLine = (text: string) => visible(text.replace(/\s+/g, " "));
  for (const gap of report.gaps) sinks.log(`? gap: ${oneLine(gap)}`);
  for (const note of report.notes) sinks.log(`· ${oneLine(note)}`);
  sinks.log(`supply-chain ${report.mode}: ${report.verdict}${report.completed ? "" : " (didn't complete)"}`);
  if (sinks.reportPath !== undefined) await writeFile(sinks.reportPath, `${JSON.stringify(report, null, 2)}\n`);
  if (sinks.summaryPath !== undefined) await appendFile(sinks.summaryPath, markdownSummary(report));
}

/** `text` with its control characters written out, but for line breaks and tabs: names from the PR are in it, and mustn't act on a terminal. */
function visible(text: string): string {
  return text.replace(/[^\P{Cc}\r\n\t]/gu, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** For a terminal: no later line of `text` can pass for one of the report's own. */
function indented(text: string): string {
  return visible(text).replace(/\r\n?|\n/g, "\n  ");
}

/** `text` as Markdown shows it as is: names and settings from the PR are in it, and mustn't format the summary or hide part of it. */
function literal(text: string): string {
  return visible(text.split(/[\r\n]/).map((line) => line.trim()).filter((line) => line !== "").join(" "))
    .replaceAll("\t", " ")
    .replace(/[\\`*_{}[\]<>#|~&!]/g, "\\$&")
    // At its start, these would open a list inside this one, or draw a line.
    .replace(/^(\d+)(?=[.)](?:\s|$))/, "$1\\")
    .replace(/^(?:[-+](?=\s|$)|-(?=[-\s]*$))/, "\\$&")
    // HTML shows several spaces as one, and a path with two isn't the one with one.
    .replace(/ {2,}/g, (spaces) => ` ${"&nbsp;".repeat(spaces.length - 1)}`);
}

export function markdownSummary(report: Report): string {
  const section = (title: string, lines: ReadonlyArray<string>) =>
    lines.length === 0 ? "" : `\n### ${title} (${lines.length})\n\n${lines.map((line) => `- ${literal(line)}`).join("\n")}\n`;
  const outcome = !report.completed ? "❌ didn't complete" : report.verdict === "pass" ? "✅ pass" : "❌ fail";
  const against = report.baseSha === undefined ? "" : ` against \`${report.baseSha.slice(0, 12)}\``;
  return [
    `## supply-chain ${report.mode}: ${outcome}\n`,
    `\`${report.headSha.slice(0, 12)}\`${against}, advisories as of ${report.startedAt}.\n`,
    report.error === undefined ? "" : `\n**Error:** ${literal(report.error)}\n`,
    section("Failures", report.failures),
    section("Warnings", report.warnings),
    section("Coverage gaps", report.gaps),
    section("Notes", report.notes),
    report.cooldown === undefined ? "" : report.cooldown.evaluated
      ? section(`Held by the ${report.cooldown.releaseAgeDays}-day cooldown`, heldLines(report.cooldown.held))
      : `\n**Cooldown not evaluated:** ${literal(report.cooldown.reason)}\n`,
    "\n",
  ].join("");
}
