/** Checks that the documents say what the agent quoted from them, so that nobody goes after a problem in text it made up. */
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { Audit, Finding } from "./report.ts";

/** What an audit was allowed to read. */
export interface ReadScope {
  readonly directory: string;
  /** Absolute paths. */
  readonly readDeny: ReadonlyArray<string>;
}

/** The audit with each finding whose quote isn't in its file moved to `unverifiedQuotes`. A `missing` finding quotes nothing. */
export async function withVerifiedQuotes(audit: Omit<Audit, "unverifiedQuotes">, scope: ReadScope): Promise<Audit> {
  const findings: Finding[] = [];
  const unverifiedQuotes: Finding[] = [];
  for (const finding of audit.findings) {
    const verified = finding.type === "missing" || (await quotes(finding, scope));
    (verified ? findings : unverifiedQuotes).push(finding);
  }
  return { ...audit, findings, unverifiedQuotes };
}

async function quotes(finding: Finding, scope: ReadScope): Promise<boolean> {
  const text = await readInScope(finding.file, scope);
  const claim = continuous(finding.claim);
  return text !== undefined && claim !== "" && continuous(text).includes(claim);
}

/** The text of `file`, or undefined when the agent couldn't have read it: the path is the agent's own words. */
async function readInScope(file: string, { directory, readDeny }: ReadScope): Promise<string | undefined> {
  const path = resolve(directory, file);
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined || !isInside(real, await realpath(directory))) return undefined;
  const denied = [...readDeny, ...(await Promise.all(readDeny.map((entry) => realpath(entry).catch(() => entry))))];
  if (denied.some((entry) => isInside(path, entry) || isInside(real, entry))) return undefined;
  if (!(await stat(real)).isFile()) return undefined;
  return readFile(real, "utf8").catch(() => undefined);
}

function isInside(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** `text` on one line, without the marks that start a line in a comment or a quotation: a reader doesn't see a wrapped sentence broken by them. */
function continuous(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/^(?:\/\*+|\*+\/?|\/\/[/!]?|#+|>)(?=\s|$)/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
