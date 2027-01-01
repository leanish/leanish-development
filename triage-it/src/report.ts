import { posix } from "node:path";

import type { Clone } from "./clone.ts";
import { type Ticket, visible } from "./ticket.ts";

const VERDICTS = {
  "can-be-done": "It can be done",
  "needs-information": "It needs information",
  "already-resolved": "Already resolved, or a duplicate",
  "not-advisable": "Not advisable",
} as const;

/**
 * The reply for a possible vulnerability, whatever the agent wrote: the ticket can be public, and an answer to it gives something away.
 * It fits any ticket, because the agent can find one next to an ordinary request, and even "in private" would be a hint.
 */
export const PRIVATE_REPLY = "Thank you for taking the time to write this. We'll look into it and get back to you.";

export interface Evidence {
  /** Its path in the repository. */
  readonly file: string;
  readonly line?: number;
  readonly shows: string;
}

/** What the `triage` skill answers; its SKILL.md holds the schema and says what each field is. */
export interface Answer {
  readonly verdict: keyof typeof VERDICTS;
  readonly summary: string;
  readonly vulnerability: { readonly suspected: boolean; readonly reason: string };
  readonly evidence: ReadonlyArray<Evidence>;
  readonly change: string;
  readonly acceptanceCriteria: ReadonlyArray<string>;
  readonly size: "small" | "medium" | "large" | "unknown";
  readonly risks: ReadonlyArray<string>;
  readonly questions: ReadonlyArray<string>;
  /** The ticket that already covers this one, or empty. */
  readonly duplicateOf: string;
  /** What the owner must decide before anything else, or empty. */
  readonly ownerDecision: string;
  readonly reply: string;
}

export interface Triage extends Answer {
  readonly ticket: Pick<Ticket, "id" | "url" | "omittedComments">;
  readonly repository: { readonly name: string; readonly branch: string; readonly commit: string };
  /** `found`: whether the repository has that file or folder. */
  readonly evidence: ReadonlyArray<Evidence & { readonly found: boolean }>;
}

/** Whether the owner has to act first, whatever the verdict. */
export function needsOwner({ vulnerability, duplicateOf, ownerDecision }: Answer): boolean {
  return vulnerability.suspected || isWritten(duplicateOf) || isWritten(ownerDecision);
}

/** Throws when the answer lacks what makes its verdict useful, unless it has something that the owner must know anyway. */
export function assertActionable(answer: Answer): void {
  if (needsOwner(answer)) return;
  const { verdict, change, acceptanceCriteria, questions, reply } = answer;
  if (!isWritten(reply)) throw new Error("the agent said nothing to the author");
  if (verdict === "can-be-done" && (change.trim() === "" || !acceptanceCriteria.some(isWritten))) throw new Error("the agent said it can be done, but not what to change and how to check it");
  if (verdict === "needs-information" && !questions.some(isWritten)) throw new Error("the agent said it needs information, but asked nothing");
}

const isWritten = (text: string): boolean => text.trim() !== "";

export function triageOf({ id, url, omittedComments }: Ticket, code: Clone, answer: Answer): Triage {
  return {
    ticket: { id, ...(url === undefined ? {} : { url }), ...(omittedComments === undefined ? {} : { omittedComments }) },
    repository: { name: code.projectId, branch: code.branch, commit: code.headSha },
    ...answer,
    ...(answer.vulnerability.suspected ? { reply: PRIVATE_REPLY } : {}),
    evidence: answer.evidence.map((entry) => {
      // The agent sees the clone at its temporary path, and sometimes answers with it.
      const file = posix.normalize(entry.file.replace(`${code.path}/`, "")).replace(/\/$/, "");
      return { ...entry, file, found: code.files.has(file) || [...code.files].some((other) => other.startsWith(`${file}/`)) };
    }),
  };
}

/** `notice`: what else the owner has to do by hand, because nothing is published. */
export function markdownReport(triage: Triage, notice = ""): string {
  const { ticket, repository, vulnerability, evidence, change } = triage;
  const { omittedComments = 0 } = ticket;
  return [
    `# Triage: ${inert(ticket.id)}`,
    ...[...ownerNotices(triage), ...(notice === "" ? [] : [inert(notice)])].map((text) => `> **You need to act:** ${text}`),
    `**${VERDICTS[triage.verdict]}.** ${inert(triage.summary)}`,
    [
      ...(ticket.url === undefined ? [] : [`- **Ticket:** ${inert(ticket.url)}`]),
      `- **Code:** ${repository.name}, ${inert(repository.branch)} at ${repository.commit.slice(0, 7)}`,
      `- **Size:** ${triage.size}`,
      ...(omittedComments === 0 ? [] : [`- **Not read:** the ${omittedComments} oldest comments`]),
    ].join("\n"),
    ...section("Evidence", evidence.map(evidenceLine)),
    ...(change.trim() === "" ? [] : ["## Proposed change", fenced(change)]),
    ...(triage.acceptanceCriteria.length === 0 ? [] : ["## Done when", fenced(triage.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n"))]),
    ...section("Risks", triage.risks.map(inert)),
    ...section("Questions for the author", triage.questions.map(inert)),
    "## Draft reply",
    ...(vulnerability.suspected ? [] : ["Read it before you post it: the agent can miss a vulnerability, or quote what should stay private."]),
    fenced(triage.reply),
  ].join("\n\n") + "\n";
}

/** What only the owner can settle, whether or not triage-it publishes. */
function ownerNotices({ vulnerability, duplicateOf, ownerDecision }: Triage): ReadonlyArray<string> {
  return [
    ...(vulnerability.suspected ? [`**it may describe a vulnerability: don't discuss it in public.** ${inert(vulnerability.reason)}`] : []),
    ...(isWritten(duplicateOf) ? [`it may be a duplicate of ${inert(duplicateOf)}. Check it and mark it by hand.`] : []),
    ...(isWritten(ownerDecision) ? [`decide this first: ${inert(ownerDecision)}`] : []),
  ];
}

function section(title: string, items: ReadonlyArray<string>): ReadonlyArray<string> {
  return items.length === 0 ? [] : [`## ${title}`, items.map((item) => `- ${item}`).join("\n")];
}

function evidenceLine({ file, line, shows, found }: Triage["evidence"][number]): string {
  return `${codeSpan(file)}${line === undefined ? "" : `:${line}`}${found ? "" : " **(the repository has no such file)**"}: ${inert(shows)}`;
}

// The agent's words can carry text from the ticket or the code, so none of it may act on the terminal or the page that shows the report.
// Backslashes before the escaped character are doubled: alone, one would escape ours.
function inert(text: string): string {
  return visible(text).replace(/\s+/g, " ").trim().replace(/(?<!\\)(\\*)(!\[|<(?=[a-z/!]))/gi, "$1$1\\$2");
}

/** As it is, to copy: with nothing hidden, and nothing that acts on the page. */
function fenced(text: string): string {
  const fence = "`".repeat(Math.max(3, longestRun(text) + 1));
  return `${fence}markdown\n${visible(text)}\n${fence}`;
}

/** As it is, in a line: a name such as `__init__.py` would lose its underscores as text. */
function codeSpan(text: string): string {
  const fence = "`".repeat(longestRun(text) + 1);
  const padding = /^`|`$/.test(text) ? " " : "";
  return `${fence}${padding}${visible(text).replace(/\n/g, " ")}${padding}${fence}`;
}

function longestRun(text: string): number {
  return Math.max(0, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
}
