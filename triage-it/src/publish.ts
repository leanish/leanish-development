import { isSame, type Proposal, type Step } from "./proposal.ts";
import type { Account, Discussion, Tracker } from "./tracker.ts";

/** Does the steps of a proposal, looking at the ticket again before each one, and resolves to what it did. Throws at the first that it can't do. */
export async function publish({ steps, comment }: Proposal, before: Discussion, account: Account, tracker: Tracker): Promise<ReadonlyArray<string>> {
  let expected = before;
  const done: string[] = [];
  for (const step of steps) {
    try {
      if (!isSame(expected, await tracker.read())) throw new Error("the ticket changed since it was read");
      // Last, because the reading can take a while, and no later check would see it.
      if ((await tracker.account()).id !== account.id) throw new Error("the account that publishes changed since it started");
      if (step === "comment") {
        const published = await tracker.comment(comment);
        done.push(`the comment (${published.url})`);
        if (published.body !== comment || published.authorId !== account.id) throw new Error("the published comment isn't the one that was sent; check it");
        expected = { ...expected, comments: [...expected.comments, published] };
      } else {
        await (step === "pre-accept" ? tracker.preAccept() : tracker.close(step));
        done.push(describe(step, tracker));
      }
    } catch (err) {
      throw new Error(`stopped at "${describe(step, tracker)}": ${(err as Error).message}. Done before: ${done.length === 0 ? "nothing" : done.join(", ")}. Read the ticket again: if the comment is there and still holds, do the rest by hand; if it isn't there, run it again`, { cause: err });
    }
  }
  return done;
}

function describe(step: Step, tracker: Tracker): string {
  return step === "comment" ? "the comment" : tracker.describe(step);
}
