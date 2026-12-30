/**
 * What a secure-it issue says: a title and a body written by the tool alone, with the issue's record in the hidden
 * block that plan sections use. External text (package names, versions, advisory ids, a blocked fix's reason) only
 * appears as `literal()` code spans; `issueWriter` cleans local paths from the body before publishing it, and the
 * record holds only structured data, never free text, so nothing local can hide in it.
 *
 * With signed records (`records: signed`), the record carries a signature on a line of its own after its block, over
 * the record as written, its tool and its repository, with the tool's key (`record-signature.ts`, kind
 * `issue-record`): a record anyone else wrote or edited reads as none. The issue number isn't covered, so a signed
 * record copied into another issue of the same repository still reads, and so does an older one restored.
 *
 * The part that authorizes `take-early` (the decision's exact moves and the young versions they take) comes first and
 * always shows whole: planSection shortens a section from its end, and a body that would lose any of it is refused
 * rather than published with a shorter scope than the one a label would authorize.
 */
import { defused, planPayload, planSection, TooLargeError } from "@leanish/tool-runtime/plan-blocks";
import { literal } from "@leanish/tool-runtime/pr-text";
import { canonicalJson, type RecordTrust, recordSignature, signatureMatches } from "@leanish/tool-runtime/record-signature";

import { isBranchlessRecord, type IssueRecord, type ObservedFinding, parseRecord, type SubjectAssessment, subjectPackages } from "./issue-model.ts";

const HEADING = "## secure-it";
/** Cleaned detail before quoting, including the cut marker; fences can expand it to 3,004 of a section's 43,000 characters. */
const MAX_UNASSESSED_DETAIL_CHARS = 1_000;
/**
 * The same for a block's other details, which can join many reasons: fences can expand it to 30,004 of those characters,
 * which a package's line must fit whole in, or its issue can't be written at all.
 */
const MAX_BLOCKED_DETAIL_CHARS = 10_000;
const DETAIL_CUT = " ... [truncated]";
/** The label a person adds, after a `take-early: <reason>` comment, to let secure-it fix a waiting decision now. */
export const TAKE_EARLY_LABEL = "take-early";
/**
 * The label on every issue the tool opens: its listing reads only these, never the login's PRs or other issues. A person
 * who removes it takes the issue out of the tool's sight, and a run opens another for what it tracked.
 */
export const ISSUE_LABEL = "leanish:secure-it-issue";

/**
 * Whether `value` names label `name`: GitHub matches label names ignoring case, and an issue shows the repository's
 * own casing (a `Take-Early` label made by hand, say), so every comparison here does too.
 */
export function isLabel(value: string | undefined, name: string): boolean {
  return value !== undefined && value.toLowerCase() === name.toLowerCase();
}

/** Whether `labels` has label `name`, as GitHub matches it (`isLabel`). */
export function hasLabel(labels: ReadonlyArray<string>, name: string): boolean {
  return labels.some((label) => isLabel(label, name));
}

/**
 * What reads and writes an issue's record for one repository and base branch: how records are trusted there. Every
 * client that reads or writes records is one, so the repository and the branch a record is checked against are always
 * the ones the client works on.
 */
export interface IssueSeal {
  readonly repo: string;
  /** The base branch whose issues these are: a record of any other is never read as this run's, nor written. */
  readonly base: string;
  readonly trust: RecordTrust;
}

/** How issue text is written; reconciliation tests can replace a writer that fails one subject. */
export interface IssueWriter {
  /** The whole text for a subject this run assessed, with `record` in its hidden block. */
  render(assessment: SubjectAssessment, record: IssueRecord, sha: string): { readonly title: string; readonly body: string };
  /** `body` with `record` replacing its hidden block: what a closing or an ended episode changes on any issue. */
  withRecord(body: string, record: IssueRecord): string;
}

/**
 * Diagnostics cleaned before cutting, so no partial local path escapes; whole bodies cleaned after their records, then
 * sealed (`sealed`), so cleaning can never change a record after it's signed. Write only records read through
 * `recordOf` or built by the run: signing one read any other way would vouch for what someone else wrote.
 */
export function issueWriter(clean: (body: string) => string, seal: IssueSeal): IssueWriter {
  return {
    render: (assessment, record, sha) => {
      const status = assessment.status;
      const prepared = status.kind === "blocked"
        ? { ...assessment, status: { ...status, detail: clean(defused(status.detail)) } } : assessment;
      const text = render(prepared, record, sha);
      return { title: text.title, body: sealed(seal, clean(text.body), record) };
    },
    withRecord: (body, record) => sealed(seal, clean(withRecord(body, record)), record),
  };
}

const SIGNATURE = /<!-- leanish:record-sig ([A-Za-z0-9_-]{43}) -->/g;
/** What the signed payload's layout is; a change to it makes every earlier signature fail, as it should. */
const RECORD_FORMAT = 1;

/** What an issue record's signature covers: the record as written, its tool and its repository. */
function signedPayload(seal: IssueSeal, record: unknown): unknown {
  return { format: RECORD_FORMAT, tool: "secure-it", repo: seal.repo.toLowerCase(), record };
}

/**
 * `body`, cleaned and ready to publish, refused unless the record it carries is exactly `record`: cleaning must never
 * change it. With signed records, the signature follows on its own line.
 */
function sealed(seal: IssueSeal, body: string, record: IssueRecord): string {
  if (record.base !== seal.base) throw new Error(`the issue's record is ${record.base}'s, not ${seal.base}'s; refusing to write it`);
  const written = planPayload(body);
  if (written === undefined || canonicalJson(written) !== canonicalJson(record)) throw new Error("preparing the issue's text changed its record; refusing to write it");
  if (seal.trust.mode === "trusted-editors") return body;
  return `${body}\n\n<!-- leanish:record-sig ${recordSignature(seal.trust.key, "issue-record", signedPayload(seal, written))} -->`;
}

/**
 * GitHub closes an issue a merged PR's text or commit names after a closing keyword (`Fixes #12`, `fixes GH-12`,
 * `closes owner/repo#12`, `resolves https://github.com/owner/repo/issues/12`). The tool's issues resolve only through an
 * assessment, so such a reference, an agent's say, becomes a code span, which GitHub neither links nor acts on.
 */
const CLOSING = /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(:\s*|\s+(?::\s*)?)((?:[\w.-]+\/[\w.-]+)?#\d+|gh-\d+|https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)/gi;

export function withoutClosingKeywords(text: string): string {
  return text.replace(CLOSING, (_match, keyword: string, separator: string, reference: string) => `${keyword}${separator}\`${reference}\``);
}

const TRACKS_LINE = /^Tracks #\d+(?:, taken early)?\.$\n?/gm;

/**
 * A PR's title, description and commit message as published for the issue it tracks: no closing keyword, and exactly
 * one `Tracks #N.` line, the last, the tool's; any other such line (an agent's, an older one) goes. A PR an early
 * attempt published says so in it (`Tracks #N, taken early.`): review then needs that attempt on the issue to go on,
 * whatever the gate's cooldown holds.
 */
export function trackingContent<T extends { readonly title: string; readonly body: string; readonly commitMessage: string }>(content: T, issue: number, early = false): T {
  const body = withoutClosingKeywords(content.body.replace(TRACKS_LINE, "")).trimEnd();
  return { ...content, title: withoutClosingKeywords(content.title), commitMessage: withoutClosingKeywords(content.commitMessage), body: `${body}\n\nTracks #${issue}${early ? ", taken early" : ""}.` };
}

/** `body` with the line that says which issue an ordinary PR tracks naming `issue`, everything else as it was. */
export function withTrackedIssue(body: string, issue: number): string {
  const last = [...body.matchAll(/^Tracks #\d+\.$/gm)].at(-1);
  return last === undefined ? body : `${body.slice(0, last.index)}Tracks #${issue}.${body.slice(last.index + last[0].length)}`;
}

/** The hidden marker a notice comment ends with, so each notice is posted once however often a run retries. */
export const noticeMarker = (id: string): string => `<!-- leanish:notice ${id} -->`;

/** What the record an issue body carries is to a run on one base branch. */
export type RecordReading =
  | { readonly kind: "own"; readonly record: IssueRecord }
  /** Another base branch's: its runs keep the issue. */
  | { readonly kind: "other-base" }
  /** From before records named their branch: nothing says whose it is, so no run takes it. */
  | { readonly kind: "branchless" }
  | { readonly kind: "unreadable" };

/** The record an issue body carries when it's one of `seal`'s base branch (`readRecord`); undefined otherwise. */
export function recordOf(body: string, seal: IssueSeal): IssueRecord | undefined {
  const reading = readRecord(body, seal);
  return reading.kind === "own" ? reading.record : undefined;
}

/**
 * Reads the record an issue body carries: unreadable when it has none this release reads. A body with a block anywhere but
 * at the end of its secure-it section, or with more than one, is ambiguous: a person pasted one, so none is read. With
 * signed records, it also needs exactly one signature that verifies over the record as written, for `seal`'s
 * repository; with `trusted-editors`, a signature is ignored.
 */
export function readRecord(body: string, seal: IssueSeal): RecordReading {
  const unreadable: RecordReading = { kind: "unreadable" };
  const heading = body.indexOf(HEADING);
  const first = body.indexOf(BLOCK_OPENING);
  if (heading === -1 || first < heading || body.indexOf(BLOCK_OPENING, first + 1) !== -1) return unreadable;
  // The block ends the secure-it section: another heading before it means it sits in someone else's.
  if (/\n#{1,6} /.test(body.slice(heading + HEADING.length, first))) return unreadable;
  const written = planPayload(body);
  if (seal.trust.mode === "signed") {
    // Over the payload as written, not as parsed: parsing keeps only the fields it knows.
    const signatures = [...body.matchAll(SIGNATURE)];
    if (written === undefined || signatures.length !== 1) return unreadable;
    if (!signatureMatches(seal.trust.key, "issue-record", signedPayload(seal, written), signatures[0]![1]!)) return unreadable;
  }
  if (isBranchlessRecord(written)) return { kind: "branchless" };
  const record = parseRecord(written);
  if (record === undefined) return unreadable;
  return record.base === seal.base ? { kind: "own", record } : { kind: "other-base" };
}

const BLOCK_OPENING = "<!-- leanish:plan";

function render(assessment: SubjectAssessment, record: IssueRecord, sha: string): { readonly title: string; readonly body: string } {
  let missing = 0;
  // The record shares the section's budget, so a blocked detail its own cap allows can still push the decision out: it's
  // the one essential line that may give way, cut shorter (visibly) until the decision fits, never below MIN_DETAIL_CHARS.
  for (const limit of detailLimits(assessment.status)) {
    const essential = essentialLines(assessment, record, limit);
    const people = [...essential, "", ...progressLines(record), "", ...findingLines(assessment.findings)].join("\n").trimEnd();
    const footer = `_Assessed ${literal(record.base)} at \`${sha.slice(0, 12)}\`._`;
    const section = planSection({ heading: HEADING, people, footer, payload: record, name: "secure-it's issue record" });
    // planSection cuts from the end when it must: what a label would authorize has to survive whole.
    missing = essential.filter((line) => line !== "" && !section.includes(line)).length;
    if (missing === 0) return { title: titleOf(assessment), body: section };
  }
  throw new TooLargeError(`the issue's decision doesn't fit its body (${missing} line(s) of it would be cut)`);
}

/** A blocked detail's cut can't go below this: shorter, it would no longer say why. */
const MIN_DETAIL_CHARS = 500;

/** The detail limits to try, longest first, halving down to MIN_DETAIL_CHARS itself: only a blocked detail can give way. */
export function detailLimits(status: SubjectAssessment["status"]): number[] {
  if (status.kind !== "blocked") return [MAX_BLOCKED_DETAIL_CHARS];
  const limits: number[] = [];
  for (let limit = status.reason === "unassessed" ? MAX_UNASSESSED_DETAIL_CHARS : MAX_BLOCKED_DETAIL_CHARS; limit > MIN_DETAIL_CHARS; limit = Math.floor(limit / 2)) limits.push(limit);
  limits.push(MIN_DETAIL_CHARS);
  return limits;
}

/**
 * The body again, from its own people's part and `record`: the whole body is the tool's, so nothing else is kept. A
 * larger record must not push the decision's lines out: when the people's part no longer shows whole, it's refused.
 */
function withRecord(body: string, record: IssueRecord): string {
  const people = sectionPeople(body);
  const section = planSection({ heading: HEADING, people, payload: record, name: "secure-it's issue record" });
  if (!section.includes(people)) throw new TooLargeError("the issue's record no longer fits beside its text; it would cut the decision it shows");
  return section;
}

/**
 * The people's part of a body this module wrote: between the heading and the hidden block. Empty when a person rewrote
 * the body past finding it: the record still gets written (in a fresh section), since an ended episode or a closing
 * must never be lost to an edit.
 */
function sectionPeople(body: string): string {
  const start = body.indexOf(HEADING);
  const block = body.indexOf(BLOCK_OPENING);
  if (start === -1 || block === -1 || block < start) return "";
  return body.slice(start + HEADING.length, block).trim();
}

/**
 * A title can't hold a code span safely: names keep only the characters package names are made of (scopes, groups,
 * dots, dashes), so nothing in one renders, links or mentions.
 */
function titleOf(assessment: SubjectAssessment): string {
  const packages = subjectPackages(assessment.subject);
  const plain = (name: string) => name.replace(/[^A-Za-z0-9@/._:-]/g, "").replace(/^@/, "");
  const names = packages.slice(0, 3).map((pkg) => plain(pkg.name)).join(", ") + (packages.length > 3 ? ` and ${packages.length - 3} more` : "");
  // Every ecosystem the subject spans, in first-seen order: a routine decision can move npm, Maven and Actions at once.
  const ecosystems = [...new Set(packages.map((pkg) => pkg.ecosystem))].join(", ");
  // A title can't hold Markdown: names stay plain, cut to fit GitHub's title limit with room for the rest.
  const shown = names.length > 160 ? `${names.slice(0, 157)}...` : names;
  return assessment.subject.kind === "decision" ? `secure-it: fixing ${shown} (${ecosystems})` : `secure-it: advisories on ${shown} (${ecosystems})`;
}

/** GitHub's limit for an issue's title. */
const MAX_TITLE_CHARS = 256;

/**
 * `title` naming the `branch` its issue belongs to, cut to fit. What a branch's name can have that renders, links,
 * mentions or can't be seen is written as in an address, so different branches stay different, unless they only differ after the cut.
 */
export function titleOnBranch(title: string, branch: string): string {
  const plain = branch.replace(/[`@#<>&%\p{Cc}\p{Cf}]/gu, encodeURIComponent);
  const room = MAX_TITLE_CHARS - `${title} on `.length;
  return `${title} on ${plain.length > room ? `${plain.slice(0, room - 3).replace(/[\uD800-\uDBFF]$/, "")}...` : plain}`;
}

function essentialLines(assessment: SubjectAssessment, record: IssueRecord, detailLimit: number): string[] {
  const { status, subject } = assessment;
  const lines: string[] = [];
  switch (status.kind) {
    case "informational":
      lines.push("**Reported only.** No reviewed source (GitHub's advisory database or OSV) confirms these advisories for the installed versions: secure-it doesn't act on them until one does.");
      break;
    case "blocked": {
      const detail = shortenedDetail(status.detail, detailLimit);
      lines.push(`**Blocked:** ${blockedReason(status.reason)} ${literal(detail)}`);
      break;
    }
    case "waiting":
      // Taken early only while an attempt's PR stands (open or merged); one still running hasn't published yet. An
      // attempt that ended before publishing, or whose PR was closed or moved to another branch (`interrupted` with its
      // PR), changed nothing here: the decision waits again, its attempts listed below.
      if (record.attempts.some((attempt) => attempt.pr !== undefined && attempt.outcome !== "pr-closed" && attempt.outcome !== "interrupted")) {
        lines.push("**Taken early.** A `take-early` authorization let secure-it carry out these moves in a PR before the wait ends; see the attempts below. The versions selected before their wait ended are listed after the moves.");
        break;
      }
      if (record.attempts.some((attempt) => attempt.outcome === undefined)) {
        lines.push("**Taking it early.** A `take-early` authorization started an attempt at these moves; it hasn't published a PR yet (see the attempts below). The versions selected before their wait ended are listed after the moves.");
        break;
      }
      lines.push(
        "**Waiting for the release-age wait.** The fix takes versions selected before their wait ended; secure-it tries to open its PR once a run finds them past it. Until then the vulnerable versions stay installed.",
        "",
        "Its checks run on the PR secure-it opens then.",
      );
      break;
    case "eligible":
      lines.push(status.pr === undefined
        ? "**Ready.** secure-it tries to open or redo a PR for this fix on its next run."
        : `**In progress:** #${status.pr.number}. This issue stays open until the fix is merged and an assessment confirms it.`);
      if (status.trusted.length > 0) {
        lines.push("", `Trusted-package exception (no release-age wait for these): ${status.trusted.map((pkg) => literal(`${pkg.name}@${pkg.version}`)).join(", ")}.`);
      }
      break;
  }
  if (subject.kind === "decision") {
    lines.push("", "| Package | From | To |", "| --- | --- | --- |", ...[...subject.moves]
      .sort((a, b) => `${a.ecosystem}|${a.name}`.localeCompare(`${b.ecosystem}|${b.name}`))
      .map((move) => `| ${literal(`${move.ecosystem} ${move.name}`, { table: true })} | ${literal(move.from, { table: true })} | ${literal(move.to, { table: true })} |`));
  }
  if (status.kind === "waiting") {
    lines.push("", "Selected before their wait ended:", ...status.young.map((young) => `- ${literal(`${young.ecosystem} ${young.name}@${young.version}`)}, ${young.eligibleAt === "unknown" ? "whose publication date can't be read" : `past it on ${literal(young.eligibleAt)}`}`));
    lines.push(
      "",
      `To take it early: someone with write access comments \`${TAKE_EARLY_LABEL}: <reason>\`, then adds the \`${TAKE_EARLY_LABEL}\` label. It covers exactly the moves above; if they change, this issue is superseded and the label doesn't carry over.`,
    );
  }
  lines.push("", CLOSING_LINE);
  return lines;
}

/** What closing an issue does, among the lines that always show whole: a person deciding to close one reads it first. */
export const CLOSING_LINE = "Closing this issue by hand dismisses its findings; a closing by a PR, a commit or a bot doesn't. Neither changes what the gate checks or closes an open PR.";

function shortenedDetail(detail: string, limit: number): string {
  if (detail.length <= limit) return detail;
  let end = limit - DETAIL_CUT.length;
  const last = detail.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${detail.slice(0, end)}${DETAIL_CUT}`;
}

function blockedReason(reason: "no-fix" | "not-taken" | "unassessed"): string {
  switch (reason) {
    case "no-fix":
      return "no published version fixes it.";
    case "not-taken":
      // Neutral: a refusal and a rule that couldn't be applied (a listing or a date it couldn't read) both end here.
      return "secure-it can't take a fix for it this run:";
    case "unassessed":
      return "the fix couldn't be assessed this run.";
  }
}

function progressLines(record: IssueRecord): string[] {
  const lines: string[] = [];
  if (record.grant !== undefined) lines.push(`Authorized early by ${literal(record.grant.actor)} on ${literal(record.grant.at)}.`);
  for (const attempt of record.attempts) {
    const pr = attempt.pr === undefined ? "" : `, #${attempt.pr}`;
    lines.push(`Early attempt ${literal(attempt.id)} started ${literal(attempt.startedAt)}${pr}${attempt.outcome === undefined ? "" : `: ${attempt.outcome}`}.`);
  }
  return lines;
}

function findingLines(findings: ReadonlyArray<ObservedFinding>): string[] {
  if (findings.length === 0) return [];
  const rows = [...findings]
    .sort((a, b) => `${a.name}|${a.ids[0]}`.localeCompare(`${b.name}|${b.ids[0]}`))
    .map((finding) => {
      const source = finding.malicious ? "malware" : finding.reviewed ? "reviewed" : "not confirmed by a reviewed source";
      return `| ${literal(finding.name, { table: true })} | ${literal(finding.ids.join(", "), { table: true })} | ${literal(finding.versions.join(", "), { table: true })} | ${source} | ${literal(finding.severity ?? "unknown", { table: true })} |`;
    });
  return ["| Package | Advisory | Installed | Source | Severity |", "| --- | --- | --- | --- | --- |", ...rows];
}
