export interface Finding {
  readonly type: "stale" | "wrong" | "missing";
  /** The document, as a path from the audited directory. */
  readonly file: string;
  /** Where in it: a heading, a line, a member. */
  readonly place?: string;
  readonly claim: string;
  /** The corrected text, or what to confirm first when two documents contradict each other. */
  readonly correction: string;
  /** The code that shows it, or the document it contradicts. */
  readonly evidence: string;
  /** From 0 to 1. */
  readonly confidence: number;
}

/** What the `verify-docs` skill answers (its SKILL.md holds the schema), with its quotes checked. */
export interface Audit {
  readonly summary: string;
  readonly codeFound: boolean;
  readonly audited: ReadonlyArray<string>;
  /** Documentation for users that the agent didn't check. */
  readonly notChecked: ReadonlyArray<string>;
  /** Documentation for the project's developers, and the history of past releases. */
  readonly leftOut: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<Finding>;
  /** The findings whose `claim` wasn't found in their `file`: the agent may have miscopied it, or made it up, or the file can't be read. */
  readonly unverifiedQuotes: ReadonlyArray<Finding>;
}

/** The audit as Markdown, surest findings first. */
export function markdownReport(name: string, audit: Audit): string {
  const findings = audit.findings.toSorted((a, b) => b.confidence - a.confidence);
  const unverified = audit.unverifiedQuotes;
  return [
    `# Documentation audit: ${name}`,
    inert(audit.summary),
    ...(unverified.length === 0 ? [] : [`**Unverified quotes:** ${unverified.length}. The agent quoted text that document-it couldn't find in the document. The summary may repeat it; check the last section by hand.`]),
    `**Audited:** ${list(audit.audited)}`,
    `**Not checked:** ${list(audit.notChecked)}`,
    `**Left out:** ${list(audit.leftOut)}`,
    ...(findings.length === 0 ? [withoutFindings(audit)] : findings.map(findingSection)),
    ...(unverified.length === 0 ? [] : ["## Unverified quotes", ...unverified.map(unverifiedSection)]),
  ].join("\n\n") + "\n";
}

function list(docs: ReadonlyArray<string>): string {
  return docs.length === 0 ? "nothing" : docs.map(inert).join("; ");
}

function withoutFindings(audit: Audit): string {
  if (!audit.codeFound) return "Nothing was checked: there is no code here to compare the documentation with.";
  if (audit.audited.length === 0 && audit.notChecked.length > 0) return "Nothing was checked: the documentation for users is listed above, with the reasons.";
  if (audit.audited.length === 0) return "Nothing was checked: no documentation for users was found.";
  if (audit.unverifiedQuotes.length > 0) return "No finding could be confirmed.";
  return "No drift found in what was audited.";
}

function findingSection(finding: Finding, index: number): string {
  return [
    `## ${index + 1}. ${location(finding)}`,
    `**${finding.type}**, ${Math.round(finding.confidence * 100)}% sure`,
    `**Now:**\n\n${fenced(finding.claim)}`,
    `**Proposed action:**\n\n${fenced(finding.correction)}`,
    `**Evidence:** ${inert(finding.evidence)}`,
  ].join("\n\n");
}

function unverifiedSection(finding: Finding): string {
  return [`### ${location(finding)}`, `**The agent quoted:**\n\n${fenced(finding.claim)}`, `**It proposed:**\n\n${fenced(finding.correction)}`].join("\n\n");
}

function location({ file, place }: Finding): string {
  return inert(place === undefined ? file : `${file}: ${place}`);
}

// The agent's words can carry text from the audited files, so none of it may act on the terminal or the page that shows the report.
function inert(text: string): string {
  return withoutControls(text).replace(/\s+/g, " ").replace(/!\[|<(?=[a-z/!])/gi, "\\$&");
}

function fenced(text: string): string {
  const longestRun = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}text\n${withoutControls(text)}\n${fence}`;
}

function withoutControls(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]/gu, "");
}
