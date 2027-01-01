import { type GitHubApi, type IssueAddress, PAGE } from "./github.ts";
import { run } from "./run.ts";
import type { Closing, PublishedComment, Tracker } from "./tracker.ts";

/** Changes something on GitHub and resolves to the JSON it answers. */
export type GitHubSend = (method: "POST" | "PATCH", path: string, body: object) => Promise<unknown>;

/** With the user's own `gh` login, like `ghApi`. */
export const ghSend: GitHubSend = async (method, path, body) =>
  JSON.parse(await run("gh", ["api", "--hostname", "github.com", "--method", method, "--input", "-", path], {}, JSON.stringify(body)));

const LABEL = "pre-accepted";
/** More than one, because GitHub can take a moment to count a comment, such as the one that triage-it just wrote. */
const ATTEMPTS = 3;
const STATE_REASONS: Readonly<Record<Closing, string>> = { completed: "completed", "not-planned": "not_planned" };

interface Issue {
  readonly html_url: string;
  readonly repository_url: string;
  readonly title: string;
  readonly body: string | null;
  readonly state: string;
  readonly state_reason: string | null;
  readonly labels: ReadonlyArray<{ readonly name: string }>;
  readonly comments: number;
  readonly locked: boolean;
  readonly updated_at: string;
}

interface IssueComment {
  readonly id: number;
  readonly user: { readonly id: number } | null;
  readonly body: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly html_url: string;
}

interface IssueEvent {
  readonly event: string;
  readonly created_at: string;
}

/** One GitHub issue. The address comes from the command, never from what the issue says. */
export function gitHubTracker({ repository, number }: IssueAddress, api: GitHubApi, send: GitHubSend): Tracker {
  const path = `repos/${repository}/issues/${number}`;
  const all = async <T>(list: string): Promise<ReadonlyArray<T>> => {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const found = (await api(`${path}/${list}?per_page=${PAGE}&page=${page}`)) as ReadonlyArray<T>;
      items.push(...found);
      if (found.length < PAGE) return items;
    }
  };
  return {
    account: async () => {
      const { id } = (await api("user")) as { id: number };
      return { id: String(id) };
    },
    read: async () => {
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const before = (await api(path)) as Issue;
        const lastClosedAt = (await all<IssueEvent>("events")).filter(({ event }) => event === "closed").at(-1)?.created_at;
        const comments = await all<IssueComment>("comments");
        const issue = (await api(path)) as Issue;
        if (!issue.repository_url.toLowerCase().endsWith(`/repos/${repository.toLowerCase()}`)) throw new Error(`${repository}#${number} is now ${issue.html_url}`);
        // The lists can take several calls, and only an issue that stayed the same meanwhile is sure to match them.
        if (state(before) !== state(issue) || issue.comments !== comments.length) continue;
        return {
          title: issue.title,
          body: issue.body ?? "",
          open: issue.state === "open",
          locked: issue.locked,
          ...(lastClosedAt === undefined ? {} : { lastClosedAt }),
          labels: issue.labels.map(({ name }) => name).toSorted(),
          preAccepted: issue.labels.some(isLabel),
          comments: comments.map(published),
        };
      }
      throw new Error("the issue changed while it was being read; run it again");
    },
    comment: async (body) => published((await send("POST", `${path}/comments`, { body })) as IssueComment),
    preAccept: async () => {
      const labels = (await send("POST", `${path}/labels`, { labels: [LABEL] })) as Issue["labels"];
      if (!labels.some(isLabel)) throw new Error("GitHub didn't add the label");
    },
    close: async (as) => {
      const issue = (await send("PATCH", path, { state: "closed", state_reason: STATE_REASONS[as] })) as Issue;
      if (issue.state !== "closed" || issue.state_reason !== STATE_REASONS[as]) throw new Error("GitHub didn't close the issue");
    },
    describe: (step) => (step === "pre-accept" ? `the label \`${LABEL}\`` : `the close as ${step === "completed" ? "completed" : "not planned"}`),
  };
}

function state({ title, body, state, state_reason, labels, comments, locked, updated_at }: Issue): string {
  return JSON.stringify([title, body, state, state_reason, labels.map(({ name }) => name), comments, locked, updated_at]);
}

function isLabel({ name }: { readonly name: string }): boolean {
  return name.toLowerCase() === LABEL;
}

function published({ id, user, body, created_at, updated_at, html_url }: IssueComment): PublishedComment {
  return { id: String(id), authorId: user === null ? "" : String(user.id), body: body ?? "", createdAt: created_at, updatedAt: updated_at, url: html_url };
}
