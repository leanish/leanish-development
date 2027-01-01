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
  /** Exactly what is published. */
  readonly comment: string;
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
}

export function decide(triage: Triage, context: DecisionContext): Decision {
  const { discussion, account } = context;
  const action = ACTIONS[triage.verdict];
  const stop = (nothing: string): Decision => ({ nothing, needsOwner: true });

  // The report already says what to do about each of these.
  if (needsOwner(triage)) return stop("");
  if (!discussion.open) return stop("The issue is already closed. If it needs an answer, write it by hand.");
  const mine = discussion.comments.filter((comment) => isMine(comment, account));
  const marks = mine.map((comment) => ({ comment, mark: markOf(comment) }));
  const doubtful = marks.find(({ mark }) => mark === undefined);
  if (doubtful !== undefined) return stop(`An earlier comment of triage-it was edited, so it can't tell what it already said: ${doubtful.comment.url}. Continue by hand.`);

  const now: Mark = { action, ticket: ticketFingerprint(discussion), discussion: discussionFingerprint(discussion, account) };
  const inForce = marks.filter(({ comment, mark }) => mark!.action === "pre-accept" && mark!.ticket === now.ticket && !closedSince(discussion, comment));
  const answered = marks.findLast(({ mark }) => mark!.discussion === now.discussion);
  if (answered !== undefined && answered.mark!.action !== action) return stop(`triage-it already answered this same discussion in another way: ${answered.comment.url}. Decide by hand which one stands.`);
  if (inForce.length > 1) return stop("It has more than one pre-acceptance in force. Leave only one, by hand.");
  // What an earlier run left half done is the owner's: the code, the answer or the owner's mind can have changed since.
  const byHand = (what: string, { url }: PublishedComment): Decision => stop(`triage-it already answered this, but ${what}: ${url}. Finish by hand if the comment still holds, or delete the comment and run it again.`);
  const nothingMissing = ({ url }: PublishedComment): Decision => ({ nothing: `triage-it already published this, and nothing is missing: ${url}`, needsOwner: false });
  // Whatever the new verdict is: someone may have taken the label away on purpose.
  if (inForce[0] !== undefined && !discussion.preAccepted) return byHand("the label isn't there", inForce[0].comment);

  const missing = triage.evidence.filter(({ found }) => !found).map(({ file }) => file);
  if (missing.length > 0) return stop(`The answer cites what the repository doesn't have (${missing.join(", ")}), so don't trust it. Check it by hand, or run it again.`);
  if (action !== "ask" && triage.evidence.length === 0) return stop("The answer cites nothing from the repository, so check it by hand, or run it again.");
  if (action !== "ask" && (triage.ticket.omittedComments ?? 0) > 0) return stop("The discussion is too long to read whole, so check the rest before you accept or close it by hand.");

  if (action === "pre-accept") {
    if (inForce[0] !== undefined) return nothingMissing(inForce[0].comment);
  } else if (answered !== undefined) {
    // Only a pre-acceptance is given again: closing the issue ended the earlier one.
    if (closedSince(discussion, answered.comment)) return stop(`It was closed and opened again since triage-it answered the same: ${answered.comment.url}. Answer by hand.`);
    return action === "ask" ? nothingMissing(answered.comment) : byHand("the issue is still open", answered.comment);
  }

  const comment = commentFor(triage, now, context);
  if (comment === undefined) return stop("The draft has something that can't be published as it is: an @, which could call a person or a program, or code or spacing that would change. Post it by hand.");
  if (comment.length > MAX_COMMENT_CHARS) return stop(`The comment has ${comment.length} characters, over the limit of ${MAX_COMMENT_CHARS}. Shorten the draft and post it by hand.`);
  return { action, comment, steps: action === "ask" || (action === "pre-accept" && discussion.preAccepted) ? ["comment"] : ["comment", action] };
}

/** Whether nothing changed between two readings. */
export function isSame(before: Discussion, after: Discussion): boolean {
  const compared = ({ title, body, open, locked, lastClosedAt, labels, comments }: Discussion): string => JSON.stringify([title, body, open, locked, lastClosedAt, labels, comments.map(({ id, authorId, body, updatedAt }) => [id, authorId, body, updatedAt])]);
  return compared(before) === compared(after);
}

/** `undefined` when something in it can't be published as it is. */
function commentFor(triage: Triage, mark: Mark, { version, now }: DecisionContext): string | undefined {
  const reply = plainMarkdown(triage.reply);
  const criteria = mark.action === "pre-accept" ? triage.acceptanceCriteria.filter((criterion) => criterion.trim() !== "").map(plainMarkdown) : [];
  // In a list, a second line would be read as something else.
  if (reply === undefined || criteria.some((criterion) => criterion === undefined || criterion.includes("\n"))) return undefined;
  const [date, time] = now.toISOString().split("T") as [string, string];
  const code = triage.repository.commit.slice(0, 7);
  const visibleText =
    mark.action === "pre-accept"
      ? [
          "**Pre-accepted.**",
          reply,
          ["Done when:", "", ...criteria.map((criterion) => `- ${criterion}`)].join("\n"),
          `Pre-accepted by triage-it v${version.number} (commit \`${version.commit.slice(0, 7)}\`) on ${date} at ${time.slice(0, 5)} UTC, checked against this project's commit \`${code}\`. It can be done; whether to do it is still the maintainer's decision.\n${CREDIT}`,
        ]
      : [reply, `Checked against this project's commit \`${code}\`.\n${CREDIT}`];
  return [...visibleText, `<!-- triage-it ${JSON.stringify({ ...mark, version: version.commit, code: triage.repository.commit })} -->`].join("\n\n");
}

const CREDIT = "_Written with AI and published by triage-it._";
const MARK = /\n<!-- triage-it (\{"action":"(?:ask|pre-accept|completed|not-planned)","ticket":"[\da-f]{64}","discussion":"[\da-f]{64}",[^\n]*\}) -->$/;

function isMine({ authorId, body }: PublishedComment, account: Account): boolean {
  return authorId === account.id && (body.includes("<!-- triage-it ") || body.includes(CREDIT));
}

function markOf({ body, createdAt, updatedAt }: PublishedComment): Mark | undefined {
  const [, json] = MARK.exec(body.trimEnd()) ?? [];
  if (json === undefined || createdAt !== updatedAt) return undefined;
  try {
    return JSON.parse(json) as Mark;
  } catch {
    return undefined;
  }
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
