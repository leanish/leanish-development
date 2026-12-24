export interface Finding {
  readonly type: "stale" | "wrong" | "missing";
  readonly location: string;
  readonly claim: string;
  readonly correction: string;
  /** From 0 to 1. */
  readonly confidence: number;
}

/** What the `verify-docs` skill answers; its SKILL.md holds the schema. */
export interface Audit {
  readonly summary: string;
  readonly codeFound: boolean;
  readonly audited: ReadonlyArray<string>;
  /** Documentation for the project's developers. */
  readonly leftOut: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<Finding>;
}

/** The audit as Markdown, surest findings first. */
export function markdownReport(name: string, audit: Audit): string {
  const findings = audit.findings.toSorted((a, b) => b.confidence - a.confidence);
  return [
    `# Documentation audit: ${name}`,
    audit.summary,
    `**Audited:** ${list(audit.audited)}`,
    `**Left out, as internal:** ${list(audit.leftOut)}`,
    ...(findings.length === 0 ? [withoutFindings(audit)] : findings.map(findingSection)),
  ].join("\n\n") + "\n";
}

function list(docs: ReadonlyArray<string>): string {
  return docs.length === 0 ? "nothing" : docs.join("; ");
}

function withoutFindings(audit: Audit): string {
  if (!audit.codeFound) return "Nothing was checked: there is no code here to compare the documentation with.";
  if (audit.audited.length === 0) return "Nothing was checked: no documentation for users was found.";
  return "No drift found.";
}

function findingSection(finding: Finding, index: number): string {
  return [
    `## ${index + 1}. ${finding.location}`,
    `**${finding.type}**, ${Math.round(finding.confidence * 100)}% sure`,
    `**Now:** ${finding.claim}`,
    `**Correction:** ${finding.correction}`,
  ].join("\n\n");
}
