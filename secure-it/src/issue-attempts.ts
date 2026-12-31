/**
 * An early attempt's life on its issue after `issueDisposition` recorded it: its PR attached once published, its end
 * written when it can't go on, and, at the start of every run, attempts a crash left behind recovered from PR history.
 *
 * Every write re-reads the issue and changes only that attempt, so a run never writes back a record it read earlier.
 * The issue's text is rendered again from the run's assessment, so what it says about the attempt follows its record.
 * An attempt whose PR was closed without merging gives its label back: the label event it consumed is removed, so the
 * issue no longer shows an authorization nothing can use. A PR a person moved to another base branch is no longer the
 * attempt's: merging it there fixes nothing here.
 */
import type { GitHubClient, GitHubPullRequest } from "@leanish/agent-runtime/types/clients";
import type { GitHubIssues } from "@leanish/tool-runtime/github-issues";

import { issueWrite } from "./issue-access.ts";
import { withoutPr } from "./issue-assessment.ts";
import { type Assessment, type Attempt, type IssueRecord, subjectId } from "./issue-model.ts";
import { recordShows, type TrackedIssue } from "./issue-reconcile.ts";
import { isReservedBranch } from "./issue-tracking.ts";
import { hasLabel, isLabel, type IssueSeal, issueWriter, recordOf, TAKE_EARLY_LABEL } from "./issue-text.ts";

export interface AttemptClient extends IssueSeal {
  readonly issues: GitHubIssues;
  readonly github: GitHubClient;
  /** Local paths out of a text bound for GitHub (`cleanBody`). */
  readonly clean: (body: string) => string;
  /** Whether a PR is one the tool opened: its own branch, label or marker, from this repository. */
  readonly ours: (pr: GitHubPullRequest) => boolean;
}

export type AttemptPatch = Pick<Attempt, "pr" | "outcome">;

/**
 * Writes `patch` into attempt `id` of issue `number`, read fresh; an attempt that ended already stays as it ended.
 * `assessment` is the run's: the issue's text is rendered again from it (`bodyWith`). A review assesses nothing, so it
 * passes none: only the record changes, and the next run's sync renders the text from it.
 */
export async function settleAttempt(client: AttemptClient, number: number, id: string, patch: AttemptPatch, assessment: Assessment | undefined): Promise<void> {
  const issue = await client.issues.getIssue({ repo: client.repo, number });
  const record = recordOf(issue.body, client);
  if (record === undefined) throw new Error(`#${number}'s record can't be read; attempt ${id} isn't recorded as ${describe(patch)}`);
  const attempt = record.attempts.find((entry) => entry.id === id);
  if (attempt === undefined || attempt.outcome !== undefined) return;
  const settled: Attempt = { ...attempt, ...patch };
  const updated: IssueRecord = { ...record, attempts: record.attempts.map((entry) => (entry.id === id ? settled : entry)) };
  // Only an open issue the run's sync rendered: a closed one (dismissed, superseded, resolved) or one waiting to close
  // keeps the text it was left with. An assessment read while the attempt's PR was open may still name it as the
  // decision's PR: once that PR closed or was moved to another base, it's rendered without it, so a text rendered here never says it's
  // in progress. Without an assessment (a review's), the text stays as the last sync left it, until the next one.
  const current = issue.state === "open" && updated.pendingClose === undefined;
  const rendered = current && assessment !== undefined && (settled.outcome === "pr-closed" || settled.outcome === "interrupted") && settled.pr !== undefined ? withoutPr(assessment, settled.pr) : assessment;
  await issueWrite(() => client.issues.updateIssue({ repo: client.repo, number, body: bodyWith(client, issue.body, updated, current ? rendered : undefined) }));
  if (settled.outcome !== "pr-closed") return;
  try {
    await returnLabel(client, number, settled.grantEventId);
  } catch {
    // Pending cleanup: the attempt's end is recorded, and every run's recovery returns the label again.
  }
}

/**
 * Ends attempt `id` after its unit failed, unless it published: a PR on its branch (the tool's), found now even when
 * recording it failed before, is attached and the attempt goes on with it, or ends as interrupted if it was moved to
 * another base branch; only with none is it `failed`.
 */
export async function endAttempt(client: AttemptClient, number: number, id: string, assessment: Assessment): Promise<void> {
  const record = recordOf((await client.issues.getIssue({ repo: client.repo, number })).body, client);
  const attempt = record?.attempts.find((entry) => entry.id === id);
  if (attempt === undefined || attempt.outcome !== undefined || attempt.pr !== undefined) return;
  const pr = await publishedFrom(client, attempt);
  await settleAttempt(client, number, id, pr === undefined ? { outcome: "failed" } : endWith(client, pr), assessment);
}

/**
 * The tool's PR from the attempt's branch, open or not: the one into the client's base branch or, with none, the only
 * one moved to another. With several of those, or on the branch of a PR it was going to reuse, which was there before
 * the attempt, nothing says that it's the attempt's.
 */
async function publishedFrom(client: AttemptClient, attempt: Pick<Attempt, "branch" | "grantEventId">): Promise<GitHubPullRequest | undefined> {
  const own = (await client.github.findPullRequests({ repo: client.repo, branch: attempt.branch })).filter(client.ours);
  return own.find((pr) => pr.baseRef === client.base) ?? (own.length === 1 && isReservedBranch(attempt) ? own[0] : undefined);
}

/** How the attempt goes on with `pr`. One moved to another base branch ends it, merged or not: it fixes nothing here. */
function endWith(client: AttemptClient, pr: GitHubPullRequest): AttemptPatch {
  return { pr: pr.number, ...(pr.baseRef === client.base ? ended(pr) : { outcome: "interrupted" }) };
}

/**
 * Attempts a previous run left running, settled from what GitHub shows: a PR from the attempt's branch (open, closed or
 * merged, kept after its branch is deleted) is attached, and ends the attempt when it's closed; an attempt that never
 * got one, or whose PR now targets another base branch, was interrupted, and only a new label authorizes another. A
 * closed attempt's label whose removal failed is removed again. Called before any disposition of this run.
 */
export async function recoverAttempts(client: AttemptClient, tracked: ReadonlyArray<TrackedIssue & { readonly labels: ReadonlyArray<string> }>, assessment: Assessment): Promise<string[]> {
  const notes: string[] = [];
  // Closed issues too: one superseded or resolved in this run's sync may still record an attempt to settle, or a label to
  // return. Bookkeeping only: nothing executes for a closed issue.
  for (const issue of tracked) {
    for (const attempt of issue.record.attempts) {
      // A closed attempt's label whose removal failed: returned now, still only while it's the event that attempt used.
      if (attempt.outcome === "pr-closed" && hasLabel(issue.labels, TAKE_EARLY_LABEL) && issue.record.grant?.labelEventId === attempt.grantEventId) {
        try {
          await returnLabel(client, issue.number, attempt.grantEventId);
        } catch (error) {
          notes.push(`#${issue.number}: its \`take-early\` label couldn't be removed yet (${error instanceof Error ? error.message : String(error)}); the next run tries again`);
        }
        continue;
      }
      if (attempt.outcome !== undefined) continue;
      const pr = attempt.pr === undefined
        ? await publishedFrom(client, attempt)
        : await client.github.getPullRequest({ repo: client.repo, number: attempt.pr });
      const patch: AttemptPatch = pr === undefined ? { outcome: "interrupted" } : endWith(client, pr);
      if (attempt.pr === pr?.number && patch.outcome === undefined) continue;
      await settleAttempt(client, issue.number, attempt.id, patch, assessment);
      const moved = pr !== undefined && pr.baseRef !== client.base ? `: #${pr.number} now targets ${pr.baseRef}` : "";
      notes.push(`#${issue.number}: attempt ${attempt.id} ${describe(patch)}${moved}`);
    }
  }
  return notes;
}

/**
 * Shows `pr`, which an ordinary unit just published for issue `number`'s eligible decision, on that issue: rendered
 * again from `assessment` with the PR as its decision's, as the next run's sync would (`bodyWith`'s conditions); an
 * issue that isn't open as its subject's, or no longer reads, is left alone.
 */
export async function showPullRequest(client: AttemptClient, number: number, pr: { readonly number: number; readonly url: string }, assessment: Assessment): Promise<void> {
  const issue = await client.issues.getIssue({ repo: client.repo, number });
  const record = recordOf(issue.body, client);
  if (record === undefined || issue.state !== "open" || record.pendingClose !== undefined) return;
  const id = subjectId(record.subject);
  const shown: Assessment = {
    ...assessment,
    subjects: assessment.subjects.map((subject) => (subjectId(subject.subject) === id && subject.status.kind === "eligible" ? { ...subject, status: { ...subject.status, pr } } : subject)),
  };
  const body = bodyWith(client, issue.body, record, shown);
  if (body !== issue.body) await issueWrite(() => client.issues.updateIssue({ repo: client.repo, number, body }));
}

/**
 * `body` with `record`, its text rendered again from `assessment` while that still assesses the issue's subject: the
 * headline and the attempts it lists then say what the record now does. Otherwise (no assessment: a review, or an
 * issue that isn't open as its subject's; a subject the run no longer assesses; a record that doesn't track yet what
 * the text would show, which only a sync records; a text that can't render) only the record changes, so an attempt's
 * end is never lost to its text.
 */
function bodyWith(client: AttemptClient, body: string, record: IssueRecord, assessment: Assessment | undefined): string {
  const writer = issueWriter(client.clean, client);
  if (assessment === undefined) return writer.withRecord(body, record);
  const subject = assessment.subjects.find((entry) => subjectId(entry.subject) === subjectId(record.subject));
  if (subject === undefined || !recordShows(record, subject)) return writer.withRecord(body, record);
  try {
    return writer.render(subject, record, assessment.sha).body;
  } catch {
    // Whatever keeps the text from rendering (one too large, say), the attempt's end is still written; the next sync
    // renders the text again, and reports it if it still can't.
    return writer.withRecord(body, record);
  }
}

/** How a PR ended an attempt, if it did. */
function ended(pr: GitHubPullRequest): Pick<Attempt, "outcome"> {
  if (pr.merged) return { outcome: "pr-merged" };
  return pr.state === "closed" ? { outcome: "pr-closed" } : {};
}

/** Removes the label when its current event is still the one the attempt consumed; a newer label is a new grant. */
async function returnLabel(client: AttemptClient, number: number, grantEventId: number): Promise<void> {
  const events = await client.issues.listEvents({ repo: client.repo, number });
  const current = events.filter((event) => isLabel(event.label, TAKE_EARLY_LABEL) && (event.event === "labeled" || event.event === "unlabeled")).at(-1);
  if (current?.event === "labeled" && current.id === grantEventId) await issueWrite(() => client.issues.removeLabel({ repo: client.repo, number, label: TAKE_EARLY_LABEL }));
}

function describe(patch: AttemptPatch): string {
  return [patch.pr === undefined ? undefined : `has PR #${patch.pr}`, patch.outcome === undefined ? undefined : `ended (${patch.outcome})`].filter(Boolean).join(" and ");
}
