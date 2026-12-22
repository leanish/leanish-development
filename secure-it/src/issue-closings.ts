/**
 * What secure-it says, once, about a closing of one of its issues it didn't make: whether it takes it for a person's
 * dismissal of the issue's findings, and what that does and doesn't change. Without any I/O: the sync posts each notice,
 * then records its closing as acknowledged (`IssueRecord.acknowledged`).
 */
import { literal } from "@leanish/tool-runtime/pr-text";

import { carriesOn, type FindingKey, type IssueRecord, sameFinding } from "./issue-model.ts";
import type { TrackedIssue } from "./issue-reconcile.ts";

export interface ClosingNotice {
  readonly number: number;
  /** The closing it explains (`TrackedIssue.closing`). */
  readonly closing: string;
  /** The notice's id: one per closing, so a reopening and a new closing get a new one. */
  readonly noticeId: string;
  readonly body: string;
}

/**
 * A notice for each closed issue whose latest closing the tool didn't make and no run explained yet: only those have
 * their closing read (`TrackedIssue.closing`), so the tool's own closings, explained when it made them, get none. One
 * whose findings `present` (this run's) has under other names waits until each has its own issue, to name them.
 */
export function closingNotices(tracked: ReadonlyArray<TrackedIssue>, present: ReadonlyArray<FindingKey>): ClosingNotice[] {
  const tracks = (findings: ReadonlyArray<FindingKey>, now: FindingKey) => findings.some((finding) => sameFinding(finding, now));
  // Neither shown by an open issue nor dismissed: its issue is still to open.
  const untracked = present.filter((now) => !tracked.some((issue) => (issue.state === "open" || issue.closedByPerson) && tracks(presentFindings(issue.record), now)));
  const renamed = (finding: FindingKey) => !present.some((now) => sameFinding(finding, now)) && present.some((now) => carriesOn(finding, now));
  return tracked.flatMap((issue) => {
    if (issue.state !== "closed" || issue.closing === undefined || issue.record.acknowledged === issue.closing) return [];
    if (untracked.some((now) => !tracks(issue.record.findings, now) && issue.record.findings.some((finding) => carriesOn(finding, now)))) return [];
    const successors = successorsOf(issue.record, tracked);
    const running = presentFindings(issue.record).filter((finding) => !renamed(finding));
    const body = issue.closedByPerson ? dismissal(running, successors) : noDismissal(running, successors);
    return [{ number: issue.number, closing: issue.closing, noticeId: `closing:${issue.closing}`, body }];
  });
}

/** The record's findings still running: one recorded absent since ended its episode, and a return opens anew. */
function presentFindings(record: IssueRecord): FindingKey[] {
  return record.findings.filter((finding) => !record.absences.some((absence) => sameFinding(absence.finding, finding)));
}

/** Names only the findings the dismissal covers and, when it covers none, the issues that track them now. */
function dismissal(covered: ReadonlyArray<FindingKey>, successors: ReadonlyArray<number>): string {
  return [
    covered.length > 0 ? `secure-it takes this closing for a person's dismissal of these findings: ${findingsText(covered)}.`
      : successors.length > 0 ? `secure-it takes this closing for a person's dismissal, but it covers no finding still present. ${trackedNow(successors)}`
        : "secure-it takes this closing for a person's dismissal, but this issue no longer tracks any finding, so it covers none.",
    "A dismissed finding opens no new issue while it stays, unless it's gone and comes back, or shares a fix or a package with a finding that isn't dismissed (that issue then shows it too).",
    "This doesn't change what the gate checks, and doesn't close an open PR for this fix: close that by hand if you don't want it.",
    "Reopening this issue undoes its dismissal; another issue a person closed can still dismiss the same findings.",
  ].join(" ");
}

/**
 * Neutral on the cause: GitHub doesn't tell a PR's or a commit's closing from a bot's, or from one whose closer the token
 * can't see, apart from a person's. It names only the issues that track the findings now, never one still to open.
 */
function noDismissal(running: ReadonlyArray<FindingKey>, successors: ReadonlyArray<number>): string {
  const next = successors.length > 0
    ? trackedNow(successors)
    : running.length > 0
      ? "To dismiss them, reopen this issue and close it by hand."
      : "This issue no longer tracks any of them, and no open issue does.";
  return [
    "secure-it doesn't take this closing for a dismissal: GitHub doesn't show a person closing it by hand. A PR, a commit, automation, or a closer the token can't see may have closed it.",
    "It holds none of its findings back.",
    next,
  ].join(" ");
}

function trackedNow(successors: ReadonlyArray<number>): string {
  const issues = successors.map((number) => `#${number}`).join(", ");
  return `${issues} now ${successors.length === 1 ? "tracks" : "track"} findings this one had; to dismiss those, close ${successors.length === 1 ? "it" : "them"} by hand.`;
}

/** The open issues that are their subject's current one and track any of `record`'s findings, still running. */
function successorsOf(record: IssueRecord, tracked: ReadonlyArray<TrackedIssue>): number[] {
  const tracks = (other: IssueRecord, finding: FindingKey) => presentFindings(other).some((own) => carriesOn(finding, own));
  return tracked
    .filter((issue) => issue.state === "open" && issue.record.pendingClose === undefined && record.findings.some((finding) => tracks(issue.record, finding)))
    .map((issue) => issue.number)
    .sort((a, b) => a - b);
}

/** Room for the listed findings, well under a comment's limit (65,536 characters). One finding alone can exceed it. */
const MAX_FINDINGS_TEXT = 30_000;

function findingsText(findings: ReadonlyArray<FindingKey>): string {
  const texts = findings.map((finding) => literal(`${finding.ecosystem} ${finding.name} ${finding.ids.join(", ")}`));
  let length = 0;
  const cut = texts.findIndex((text) => (length += text.length + 2) > MAX_FINDINGS_TEXT);
  if (cut === -1) return texts.join(", ");
  if (cut === 0) return `${texts.length} ${texts.length === 1 ? "finding" : "findings"} too long to list here`;
  return [...texts.slice(0, cut), `and ${texts.length - cut} more this issue tracks`].join(", ");
}
