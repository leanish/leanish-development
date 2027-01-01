import { createHash } from "node:crypto";

import { plainMarkdown } from "./plain.ts";
import { needsOwner, type Triage } from "./report.ts";
import type { Account, Closing, Discussion, PublishedComment } from "./tracker.ts";
import type { Version } from "./version.ts";

export const MAX_COMMENT_CHARS = 4_000;

export type Action = "ask" | "pre-accept" | Closing;
export type Step = "comment" | "pre-accept" | Closing;

export interface Proposal {
  readonly action: Action;
  readonly steps: ReadonlyArray<Step>;
  /** Exactly what is published, when `steps` has a comment. */
  readonly comment: string;
  /** The comment that an earlier run already published, when only the rest is missing. */
  readonly published?: PublishedComment;
}

/** What to publish, or why nothing is. `needsOwner`: someone has to look at it. */
export type Decision = Proposal | { readonly nothing: string; readonly needsOwner: boolean };

export interface DecisionContext {
  /** The ticket as it was before the agent read it. */
  readonly discussion: Discussion;
  readonly account: Account;
  readonly version: Version;
  readonly now: Date;
}

const ACTIONS: Readonly<Record<Triage["verdict"], Action>> = {
  "can-be-done": "pre-accept",
  "needs-information": "ask",
  "already-resolved": "completed",
  "not-advisable": "not-planned",
};

/** What a comment of triage-it says about itself, hidden at its end, so that a later run recognizes it. */
interface Mark {
  readonly action: Action;
  /** Fingerprint of the title and the description. */
  readonly ticket: string;
  /** Fingerprint of those and everything that others had written. */
  readonly discussion: string;
  /** The project's commit that the agent read. */
  readonly code: string;
}

export function decide(triage: Triage, context: DecisionContext): Decision {
  const { discussion, account } = context;
  const action = ACTIONS[triage.verdict];
  const stop = (nothing: string): Decision => ({ nothing, needsOwner: true });

  // The report already says what to do about each of these.
  if (needsOwner(triage)) return stop("");
  if (!discussion.open) return stop("The issue is already closed. If it needs an answer, write it by hand.");
  const missing = triage.evidence.filter(({ found }) => !found).map(({ file }) => file);
  if (missing.length > 0) return stop(`The answer cites what the repository doesn't have (${missing.join(", ")}), so don't trust it. Check it by hand, or run it again.`);
  if (action !== "ask" && triage.evidence.length === 0) return stop("The answer cites nothing from the repository, so check it by hand, or run it again.");
  if (action !== "ask" && (triage.ticket.omittedComments ?? 0) > 0) return stop("The discussion is too long to read whole, so check the rest before you accept or close it by hand.");

  const mine = discussion.comments.filter((comment) => isMine(comment, account));
  const marks = mine.map((comment) => ({ comment, mark: markOf(comment) }));
  const doubtful = marks.find(({ mark }) => mark === undefined);
  if (doubtful !== undefined) return stop(`An earlier comment of triage-it was edited, so it can't tell what it already said: ${doubtful.comment.url}. Continue by hand.`);

  const now: Mark = { action, ticket: ticketFingerprint(discussion), discussion: discussionFingerprint(discussion, account), code: triage.repository.commit };
  const inForce = marks.filter(({ comment, mark }) => mark!.action === "pre-accept" && mark!.ticket === now.ticket && !closedSince(discussion, comment));
  const answered = marks.findLast(({ mark }) => mark!.discussion === now.discussion);
  if (answered !== undefined && answered.mark!.action !== action) return stop(`triage-it already answered this same discussion in another way: ${answered.comment.url}. Decide by hand which one stands.`);
  if (inForce.length > 1) return stop("It has more than one pre-acceptance in force. Leave only one, by hand.");
  if (action === "pre-accept" && inForce[0] !== undefined) return rest(action, inForce[0].comment, discussion);
  // Only a pre-acceptance is given again: closing the issue ended the earlier one.
  if (action !== "pre-accept" && answered !== undefined) {
    if (closedSince(discussion, answered.comment)) return stop(`It was closed and opened again since triage-it answered the same: ${answered.comment.url}. Answer by hand.`);
    if (action !== "ask" && answered.mark!.code !== now.code) return stop(`triage-it already answered this for another commit of the project, and didn't close it: ${answered.comment.url}. Finish by hand.`);
    return rest(action, answered.comment, discussion);
  }

  const comment = commentFor(triage, now, context);
  if (comment === undefined) return stop("The draft has something that can't be published as it is: an @, which could call a person or a program, or code or spacing that would change. Post it by hand.");
  if (comment.length > MAX_COMMENT_CHARS) return stop(`The comment has ${comment.length} characters, over the limit of ${MAX_COMMENT_CHARS}. Shorten the draft and post it by hand.`);
  return { action, comment, steps: ["comment", ...stepsAfterComment(action, discussion)] };
}

/** Whether nothing changed between two readings. */
export function isSame(before: Discussion, after: Discussion): boolean {
  const compared = ({ title, body, open, lastClosedAt, labels, comments }: Discussion): string => JSON.stringify([title, body, open, lastClosedAt, labels, comments.map(({ id, authorId, body, updatedAt }) => [id, authorId, body, updatedAt])]);
  return compared(before) === compared(after);
}

function rest(action: Action, published: PublishedComment, discussion: Discussion): Decision {
  const steps = stepsAfterComment(action, discussion);
  if (steps.length === 0) return { nothing: `triage-it already published this, and nothing is missing: ${published.url}`, needsOwner: false };
  return { action, steps, comment: published.body, published };
}

function stepsAfterComment(action: Action, { preAccepted }: Discussion): ReadonlyArray<Step> {
  if (action === "ask") return [];
  return action === "pre-accept" && preAccepted ? [] : [action];
}

/** `undefined` when something in it can't be published as it is. */
function commentFor(triage: Triage, mark: Mark, { version, now }: DecisionContext): string | undefined {
  const reply = plainMarkdown(triage.reply);
  const criteria = mark.action === "pre-accept" ? triage.acceptanceCriteria.filter((criterion) => criterion.trim() !== "").map(plainMarkdown) : [];
  // In a list, a second line would be read as something else.
  if (reply === undefined || criteria.some((criterion) => criterion === undefined || criterion.includes("\n"))) return undefined;
  const [date, time] = now.toISOString().split("T") as [string, string];
  const visibleText =
    mark.action === "pre-accept"
      ? [
          `**Pre-accepted.** ${reply}`,
          ["Done when:", "", ...criteria.map((criterion) => `- ${criterion}`)].join("\n"),
          `Pre-accepted by triage-it v${version.number} (commit \`${version.commit.slice(0, 7)}\`) on ${date} at ${time.slice(0, 5)} UTC, checked against this project's commit \`${mark.code.slice(0, 7)}\`. It can be done; whether to do it is still the maintainer's decision.\n${CREDIT}`,
        ]
      : [reply, CREDIT];
  return [...visibleText, `<!-- triage-it ${JSON.stringify({ ...mark, version: version.commit })} -->`].join("\n\n");
}

const CREDIT = "_Written with AI and published by triage-it._";
const MARK = /\n<!-- triage-it (\{"action":"(?:ask|pre-accept|completed|not-planned)","ticket":"[\da-f]{64}","discussion":"[\da-f]{64}",[^\n]*\}) -->$/;

function isMine({ authorId, body }: PublishedComment, account: Account): boolean {
  return authorId === account.id && (body.includes("<!-- triage-it ") || body.includes(CREDIT));
}

function markOf({ body, createdAt, updatedAt }: PublishedComment): Mark | undefined {
  const [, json] = MARK.exec(body.trimEnd()) ?? [];
  return json === undefined || createdAt !== updatedAt ? undefined : (JSON.parse(json) as Mark);
}

function closedSince({ lastClosedAt }: Discussion, { createdAt }: PublishedComment): boolean {
  return lastClosedAt !== undefined && Date.parse(lastClosedAt) >= Date.parse(createdAt);
}

function ticketFingerprint({ title, body }: Discussion): string {
  return fingerprint([title, body]);
}

function discussionFingerprint(discussion: Discussion, account: Account): string {
  const others = discussion.comments.filter((comment) => !isMine(comment, account));
  return fingerprint([discussion.title, discussion.body, ...others.map(({ id, body }) => [id, body])]);
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
