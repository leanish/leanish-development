/** What a finding can do to a reader, worst first; the skill's SKILL.md defines each. */
const IMPACTS = ["unsafe", "breaks", "misleads", "detail"] as const;

export interface Finding {
  readonly type: "stale" | "wrong" | "missing";
  readonly impact: (typeof IMPACTS)[number];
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

/** Which version of the pages was read: a wiki has commits, a website only a date. */
export type DocsVersion = { readonly commit: string } | { readonly url: string; readonly readAt: string };

/** The audit of pages published outside the `projects` they describe. */
export interface ExternalAudit extends Audit {
  readonly docs: { readonly name: string } & DocsVersion;
  readonly projects: ReadonlyArray<{ readonly name: string; readonly branch: string; readonly commit: string }>;
}

/** The audit as Markdown: the findings that affect a reader most first, and among those the surest. */
export function markdownReport(name: string, audit: Audit | ExternalAudit): string {
  const findings = audit.findings.toSorted((a, b) => IMPACTS.indexOf(a.impact) - IMPACTS.indexOf(b.impact) || b.confidence - a.confidence);
  return [
    `# Documentation audit: ${name}`,
    inert(audit.summary),
    ...("projects" in audit ? [`**Pages from:** ${inert(audit.docs.name)} (${docsVersion(audit.docs)})`, `**Compared with:** ${list(audit.projects.map(projectVersion))}`] : []),
    `**Audited:** ${list(audit.audited)}`,
    `**Not checked:** ${list(audit.notChecked)}`,
    `**Left out:** ${list(audit.leftOut)}`,
    ...(findings.length === 0 ? [withoutFindings(audit)] : findings.map(findingSection)),
  ].join("\n\n") + "\n";
}

function docsVersion(version: DocsVersion): string {
  return "commit" in version ? shortCommit(version.commit) : `${version.url}, read on ${version.readAt.slice(0, 10)}`;
}

function projectVersion({ name, branch, commit }: ExternalAudit["projects"][number]): string {
  // "HEAD" is what Git calls the branch of a checkout that has none.
  return `${name} (${branch === "HEAD" ? "no branch" : branch}, ${shortCommit(commit)})`;
}

function shortCommit(commit: string): string {
  return commit.slice(0, 7);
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
    `**${finding.impact}** (${finding.type}, ${Math.round(finding.confidence * 100)}% sure)`,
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

export function fenced(text: string): string {
  const longestRun = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}text\n${withoutControls(text)}\n${fence}`;
}

function withoutControls(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]/gu, "");
}
