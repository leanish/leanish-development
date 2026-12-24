export interface Finding {
  readonly type: "stale" | "wrong" | "missing";
  readonly location: string;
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

/** The audit as Markdown, surest findings first. */
export function markdownReport(name: string, audit: Audit): string {
  const findings = audit.findings.toSorted((a, b) => b.confidence - a.confidence);
  return [
    `# Documentation audit: ${name}`,
    inert(audit.summary),
    `**Audited:** ${list(audit.audited)}`,
    `**Not checked:** ${list(audit.notChecked)}`,
    `**Left out:** ${list(audit.leftOut)}`,
    ...(findings.length === 0 ? [withoutFindings(audit)] : findings.map(findingSection)),
  ].join("\n\n") + "\n";
}

function list(docs: ReadonlyArray<string>): string {
  return docs.length === 0 ? "nothing" : docs.map(inert).join("; ");
}

function withoutFindings(audit: Audit): string {
  if (!audit.codeFound) return "Nothing was checked: there is no code here to compare the documentation with.";
  if (audit.audited.length === 0 && audit.notChecked.length > 0) return "Nothing was checked: the documentation for users is listed above, with the reasons.";
  if (audit.audited.length === 0) return "Nothing was checked: no documentation for users was found.";
  return "No drift found in what was audited.";
}

function findingSection(finding: Finding, index: number): string {
  return [
    `## ${index + 1}. ${inert(finding.location)}`,
    `**${finding.type}**, ${Math.round(finding.confidence * 100)}% sure`,
    `**Now:**\n\n${fenced(finding.claim)}`,
    `**Proposed action:**\n\n${fenced(finding.correction)}`,
    `**Evidence:** ${inert(finding.evidence)}`,
  ].join("\n\n");
}

// The agent's words can carry text from the audited files, so none of it may act on the terminal or the page that shows the report.
// Backslashes before the escaped character are doubled: alone, one would escape ours.
function inert(text: string): string {
  return withoutControls(text).replace(/\s+/g, " ").replace(/(?<!\\)(\\*)(!\[|<(?=[a-z/!]))/gi, "$1$1\\$2");
}

function fenced(text: string): string {
  const longestRun = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}text\n${withoutControls(text)}\n${fence}`;
}

function withoutControls(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]/gu, "");
}
