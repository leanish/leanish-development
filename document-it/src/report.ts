import type { Origin } from "./export-record.ts";
import { HIDDEN } from "@leanish/tool-runtime/terminal";

/** What a finding can do to a reader, worst first; the skill's SKILL.md defines each. */
const IMPACTS = ["unsafe", "breaks", "misleads", "detail"] as const;

export interface Finding {
  readonly type: "stale" | "wrong" | "missing";
  readonly impact: (typeof IMPACTS)[number];
  readonly location: string;
  /** Where the page is published, when the export says so. */
  readonly address?: string;
  readonly claim: string;
  /** The corrected text, or what to confirm first when two documents contradict each other. */
  readonly correction: string;
  /** The code that shows it, or the document it contradicts. */
  readonly evidence: string;
  /** From 0 to 1. */
  readonly confidence: number;
}

/** What the `verify-docs` skill answers; its SKILL.md holds the schema. */
export interface Audit {
  readonly summary: string;
  readonly codeFound: boolean;
  readonly audited: ReadonlyArray<string>;
  /** Documentation for users that the agent didn't check. */
  readonly notChecked: ReadonlyArray<string>;
  /** Documentation for the project's developers, and the history of past releases. */
  readonly leftOut: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<Finding>;
}

/** The audit of pages published outside the `projects` they describe. */
export interface ExternalAudit extends Audit {
  readonly docs: { readonly name: string } & Origin;
  readonly projects: ReadonlyArray<{ readonly name: string; readonly branch: string; readonly commit: string }>;
}

/** The audit as Markdown: the findings that affect a reader most first, and among those the surest. */
export function markdownReport(name: string, audit: Audit | ExternalAudit): string {
  const findings = audit.findings.toSorted((a, b) => IMPACTS.indexOf(a.impact) - IMPACTS.indexOf(b.impact) || b.confidence - a.confidence);
  return [
    `# Documentation audit: ${inline(name)}`,
    `**Summary:** ${inline(audit.summary)}`,
    ...("projects" in audit ? [`**Pages from:** ${inline(originOf(audit.docs))}`, `**${audit.codeFound ? "Compared with the files in" : "Projects given, not compared"}:** ${list(audit.projects.map(projectVersion))}`] : []),
    `**Audited:** ${list(audit.audited)}`,
    `**Not checked:** ${list(audit.notChecked)}`,
    `**Left out:** ${list(audit.leftOut)}`,
    ...(findings.length === 0 ? [withoutFindings(audit)] : findings.map(findingSection)),
  ].join("\n\n") + "\n";
}

function originOf({ source, readAt, commit }: Origin): string {
  return `${source}, read on ${readAt.slice(0, 10)}${commit === undefined ? "" : ` (${shortCommit(commit)})`}`;
}

function projectVersion({ name, branch, commit }: ExternalAudit["projects"][number]): string {
  // "HEAD" is what Git calls the branch of a checkout that has none.
  return `${name} (${branch === "HEAD" ? "no branch" : branch}, ${shortCommit(commit)})`;
}

function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

function list(docs: ReadonlyArray<string>): string {
  // Joined first: the separator can complete what an entry starts, such as `&copy`.
  return docs.length === 0 ? "nothing" : inline(docs.join("; "));
}

function withoutFindings(audit: Audit): string {
  if (!audit.codeFound) return "Nothing was checked: there is no code here to compare the documentation with.";
  if (audit.audited.length === 0 && audit.notChecked.length > 0) return "Nothing was checked: the documentation for users is listed above, with the reasons.";
  if (audit.audited.length === 0) return "Nothing was checked: no documentation for users was found.";
  return "No drift found in what was audited.";
}

function findingSection(finding: Finding, index: number): string {
  return [
    `## ${index + 1}. ${inline(finding.location)}`,
    ...(finding.address === undefined ? [] : [`**Page:** ${inline(finding.address)}`]),
    `**${finding.impact}** (${finding.type}, ${Math.round(finding.confidence * 100)}% sure)`,
    `**Now:**\n\n${quoted(finding.claim)}`,
    `**Proposed action:**\n\n${quoted(finding.correction)}`,
    `**Evidence:** ${inline(finding.evidence)}`,
  ].join("\n\n");
}

// The agent's words can carry text from the audited files, so none of it may act on the terminal or the page that shows the
// report. Every value from outside goes through one of these two, after a label of ours: at the start of a line, even `~~~` acts.

/** `text` in one line of prose, shown as it is: what Markdown would act on is escaped, and nothing else, as people read it in a terminal too. */
function inline(text: string): string {
  return marked(withoutControls(text)).replace(/\s+/g, " ").trim()
    .replace(/[\\`*~[]|<(?=\S)|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|#$/gu, String.raw`\$&`);
}

/** `text` in a block of its own, line by line. */
function quoted(text: string): string {
  return fenced(marked(text));
}

export function fenced(text: string): string {
  // Cleaned before it's measured: a control character can split a run of backticks that is whole without it.
  const shown = withoutControls(text);
  let longestRun = 2;
  for (const [run] of shown.matchAll(/`+/g)) longestRun = Math.max(longestRun, run.length);
  const fence = "`".repeat(longestRun + 1);
  return `${fence}text\n${shown}\n${fence}`;
}

function withoutControls(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "");
}

/** The characters that show text in another order than it's written, or that nobody sees: they can make a path or an address pass for another. */
const MARKED = new RegExp(String.raw`[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069${HIDDEN}]`, "gu");

/** `text` with those by their codes. */
function marked(text: string): string {
  return text.replace(MARKED, (character) => `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
}
