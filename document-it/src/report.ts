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
  readonly findings: ReadonlyArray<Finding>;
}

/** The audit as Markdown, surest findings first. */
export function markdownReport(name: string, audit: Audit): string {
  const findings = audit.findings.toSorted((a, b) => b.confidence - a.confidence);
  return [
    `# Documentation audit: ${name}`,
    audit.summary,
    ...(findings.length === 0 ? ["No drift found."] : findings.map(findingSection)),
  ].join("\n\n") + "\n";
}

function findingSection(finding: Finding, index: number): string {
  return [
    `## ${index + 1}. ${finding.location}`,
    `**${finding.type}**, ${Math.round(finding.confidence * 100)}% sure`,
    `**Now:** ${finding.claim}`,
    `**Correction:** ${finding.correction}`,
  ].join("\n\n");
}
