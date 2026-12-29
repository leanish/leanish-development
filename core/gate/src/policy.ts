/**
 * What fails, with one exception. A PR fails on findings it adds (unless
 * excepted) and on any malware in head, inherited or not; inherited findings
 * are warnings. A full scan fails on every finding without a valid exception.
 * The exception: a finding only the package's own repository reports never
 * fails what didn't change, malware-tagged or not. Anyone controlling that
 * repository could otherwise turn every PR and the default branch red, with
 * no exception possible when it's tagged as malware. For the same reason, when
 * reviewed sources report a vulnerability that only the repository calls
 * malware, what didn't change is judged as that vulnerability, with a warning,
 * except for an action (`Finding.repositoryMalware`) and for a copy whose code
 * can be another at the same version (`Comparison.replaced`).
 * It needs every reviewed source's answer: a finding one couldn't be asked
 * about fails as any other.
 */
import { unexcusedProblem, type Exceptions } from "./exceptions.ts";
import type { Comparison, Finding } from "./findings.ts";
import type { Snapshot } from "./snapshot.ts";

export interface FindingVerdict {
  readonly failures: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
}

export function comparisonVerdict(comparison: Comparison, exceptions: Exceptions, snapshot: Snapshot, today: string): FindingVerdict {
  const failures: string[] = [];
  const warnings: string[] = [];
  for (const finding of comparison.added) {
    const problem = unexcusedProblem(finding, exceptions, snapshot, today);
    if (problem !== undefined) failures.push(`new: ${problem}`);
  }
  for (const finding of comparison.inherited) {
    if (!finding.malicious) {
      warnings.push(`inherited: ${describe(finding)}`);
      continue;
    }
    const problem = `inherited: ${unexcusedProblem(finding, exceptions, snapshot, today)!}`;
    if (!comparison.unchanged.has(finding)) failures.push(problem);
    else if (finding.repositoryOnly) warnings.push(repositoryOnly(problem));
    else if (finding.repositoryMalware && !comparison.replaced.has(finding)) warnings.push(`inherited: ${repositoryMalware(finding)}`);
    else failures.push(finding.reviewed ? problem : unchecked(problem));
  }
  const notes = comparison.fixed.map((finding) => `fixed: ${describe(finding)}`);
  return { failures, warnings, notes };
}

export function scanVerdict(findings: ReadonlyArray<Finding>, exceptions: Exceptions, snapshot: Snapshot, today: string): FindingVerdict {
  const failures: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  for (const finding of findings) {
    const asVulnerability = finding.reviewed && finding.repositoryMalware;
    if (asVulnerability) warnings.push(repositoryMalware(finding));
    const problem = unexcusedProblem(asVulnerability ? { ...finding, malicious: false } : finding, exceptions, snapshot, today);
    if (problem === undefined) notes.push(`excepted: ${describe(finding)}`);
    else if (finding.repositoryOnly) warnings.push(repositoryOnly(problem));
    else failures.push(finding.reviewed ? problem : unchecked(problem));
  }
  return { failures, warnings, notes };
}

function repositoryOnly(problem: string): string {
  return `${problem}; only the package's own repository reports it, which doesn't fail code that didn't change`;
}

function repositoryMalware(finding: Finding): string {
  return `${describe(finding)}; only the package's own repository calls it malware, so code that didn't change is judged as with any vulnerability`;
}

function unchecked(problem: string): string {
  return `${problem}; whether a reviewed source reports it too couldn't be determined, so it fails like one that does`;
}

export function describe(finding: Finding): string {
  const aliases = finding.ids.filter((id) => id !== finding.advisory);
  const extra = [finding.severity, aliases.length > 0 ? aliases.join(", ") : undefined].filter((part) => part !== undefined);
  return `${finding.name}@${finding.version}: ${finding.advisory}${extra.length > 0 ? ` (${extra.join("; ")})` : ""}${
    finding.summary === undefined ? "" : ` ${finding.summary}`
  }`;
}
