import { run } from "./run.ts";
import { type Ticket, ticketFrom } from "./ticket.ts";

/** Calls GitHub's API and resolves to the JSON it answers. */
export type GitHubApi = (path: string) => Promise<unknown>;

export interface IssueAddress {
  readonly repository: string;
  readonly number: number;
}

/** GitHub's largest page. */
export const PAGE = 100;
/** What secure-it puts on the issues it opens and keeps up to date by itself. */
const SECURE_IT_LABEL = "leanish:secure-it-issue";

/** The issue that `owner/repo#number` or its address names, or nothing. */
export function issueAddress(text: string): IssueAddress | undefined {
  const [, repository, number] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9]\d{0,14})\/?(?:[?#].*)?$/.exec(text) ?? /^([^/]+\/[^/#]+)#([1-9]\d{0,14})$/.exec(text) ?? [];
  if (repository === undefined || !isRepository(repository)) return undefined;
  return { repository, number: Number(number) };
}

export function isRepository(text: string): boolean {
  return /^\w[\w-]*\/(?!\.{1,2}$)[\w.-]+$/.test(text);
}

/** With the user's own `gh` login, so that no token passes through here. */
export const ghApi: GitHubApi = async (path) => JSON.parse(await run("gh", ["api", "--hostname", "github.com", path]));

interface GitHubUser {
  readonly login: string;
}

interface GitHubComment {
  readonly user: GitHubUser | null;
  readonly author_association: string;
  readonly created_at: string;
  readonly body: string | null;
}

interface GitHubIssue extends GitHubComment {
  readonly html_url: string;
  readonly repository_url: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly state_reason: string | null;
  readonly labels: ReadonlyArray<{ readonly name: string }>;
  readonly comments: number;
  readonly pull_request?: object;
}

/** Reads an issue as a ticket, or says that it's one of secure-it's own. */
export async function readIssue({ repository, number }: IssueAddress, api: GitHubApi): Promise<Ticket | "secure-it"> {
  const path = `repos/${repository}/issues/${number}`;
  const issue = (await api(path)) as GitHubIssue;
  const id = `${repository}#${number}`;
  // GitHub answers for a transferred issue or a renamed repository with where it is now.
  if (!issue.repository_url.toLowerCase().endsWith(`/repos/${repository.toLowerCase()}`)) throw new Error(`${id} is now ${issue.html_url}; use that address`);
  if (issue.pull_request !== undefined) throw new Error(`${id} is a pull request, not an issue`);
  if (issue.labels.some(({ name }) => name.toLowerCase() === SECURE_IT_LABEL)) return "secure-it";

  // GitHub gives the oldest first, so the newest are on the last page, which can have only a few.
  const lastPage = Math.ceil(issue.comments / PAGE);
  const pages = [lastPage - 1, lastPage].filter((page) => page > 0);
  const comments = (await Promise.all(pages.map((page) => api(`${path}/comments?per_page=${PAGE}&page=${page}`)))).flat() as GitHubComment[];
  return ticketFrom(
    {
      id,
      url: issue.html_url,
      title: issue.title,
      state: issue.state_reason === null ? issue.state : `${issue.state} as ${issue.state_reason}`,
      ...written(issue),
      labels: issue.labels.map(({ name }) => name),
      comments: comments.map(written),
      omittedComments: Math.max(0, issue.comments - comments.length),
    },
    id,
  );
}

function written({ user, author_association, created_at, body }: GitHubComment) {
  // No user: the account was deleted.
  return { ...(user === null ? {} : { author: { name: user.login, relation: author_association.toLowerCase() } }), createdAt: created_at, body: body ?? "" };
}
