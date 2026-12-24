/** Checks that the documents say what the agent quoted from them, so that nobody goes after a problem in text it made up. */
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import type { Audit, Finding } from "./report.ts";

/** What the agent was allowed to read. */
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
  if (text === undefined) return false;
  const [start = "", ...rest] = finding.claim.trim().split("\n");
  // The mark at the start of a quote isn't one a wrapped line left there: "> 5 seconds" isn't "5 seconds".
  return includesWords(sameLines(text), sameLines(finding.claim)) || includesWords(continuous(text), oneLine(`${start} ${continuous(rest.join("\n"))}`));
}

/** "|" is where the quote starts or ends. */
const CUT_WORD = /[\p{L}\p{N}]\|[\p{L}\p{N}]|-\|\p{N}|\p{N}[.,]\|\p{N}|\p{N}\|[.,]\p{N}/u;

/** Whether `text` has `claim`, not as a part of a longer word or number: "unsupported" doesn't say "supported", nor "-1" or "0.1" "1". */
function includesWords(text: string, claim: string): boolean {
  if (claim === "") return false;
  const cutsWord = (at: number): boolean => CUT_WORD.test(`${text.slice(Math.max(0, at - 2), at)}|${text.slice(at, at + 2)}`);
  for (let at = text.indexOf(claim); at !== -1; at = text.indexOf(claim, at + 1)) {
    if (!cutsWord(at) && !cutsWord(at + claim.length)) return true;
  }
  return false;
}

/** The text of `file`, or undefined when the agent couldn't have read it: the path is the agent's own words. */
async function readInScope(file: string, { directory, readDeny }: ReadScope): Promise<string | undefined> {
  const path = resolve(directory, file);
  try {
    const real = await realpath(path);
    if (!isInside(real, await realpath(directory))) return undefined;
    const denied = [...readDeny, ...(await Promise.all(readDeny.map((entry) => realpath(entry).catch(() => entry))))];
    if (denied.some((entry) => isInside(path, entry) || isInside(real, entry))) return undefined;
    return (await stat(real)).isFile() ? await readFile(real, "utf8") : undefined;
  } catch {
    // It may not exist, or no longer. That leaves one quote unverified; the rest of the audit still counts.
    return undefined;
  }
}

function isInside(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * `text` on one line, without the marks that start a line in a comment: a reader doesn't see a wrapped sentence broken by them.
 * A line that starts with ">" isn't joined to the one before, as it may be a quotation or say "more than".
 */
function continuous(text: string): string {
  const withoutMark = (line: string): string => line.trim().replace(/^(?:\/\*+|\*+\/?|\/\/[/!]?|#+)(?=\s|$)/, "");
  return text.split(/\n(?=[^\S\n]*>)/).map((part) => oneLine(part.split("\n").map(withoutMark).join(" "))).join("\n");
}

/** `text` with its lines as they are, but for the spaces. */
function sameLines(text: string): string {
  return text.split("\n").map(oneLine).join("\n").trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
