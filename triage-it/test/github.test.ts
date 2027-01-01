import { describe, expect, it } from "vitest";

import { isRepository, issueAddress, readIssue } from "../src/github.ts";
import type { Ticket } from "../src/ticket.ts";

const ADDRESS = { repository: "leanish/widget", number: 7 };
const ISSUE = {
  number: 7,
  html_url: "https://github.com/leanish/widget/issues/7",
  repository_url: "https://api.github.com/repos/leanish/widget",
  title: "Retries",
  body: "Five, please.",
  state: "open",
  state_reason: null,
  user: { login: "octocat" },
  author_association: "NONE",
  created_at: "2026-12-01T10:00:00Z",
  labels: [{ name: "bug" }],
  comments: 0,
};
const comment = (n: number) => ({ user: { login: "ada" }, author_association: "OWNER", created_at: "2026-12-02T10:00:00Z", body: `comment ${n}` });

/** An API with `issue` and as many comments as it says it has. */
function github(issue: object) {
  const calls: string[] = [];
  const total = (issue as { comments?: number }).comments ?? 0;
  const api = async (path: string): Promise<unknown> => {
    calls.push(path);
    const page = Number(/&page=(\d+)$/.exec(path)?.[1] ?? 0);
    if (page === 0) return issue;
    return Array.from({ length: total }, (_, i) => comment(i + 1)).slice((page - 1) * 100, page * 100);
  };
  return { api, calls };
}

describe("issueAddress", () => {
  it.each([
    "leanish/widget#7",
    "https://github.com/leanish/widget/issues/7",
    "https://github.com/leanish/widget/issues/7/",
    "https://github.com/leanish/widget/issues/7#issuecomment-1",
    "https://github.com/leanish/widget/issues/7?x=1",
  ])("reads %s", (text) => {
    expect(issueAddress(text)).toEqual(ADDRESS);
  });

  it.each([
    "7", "#7", "widget#7", "leanish/widget", "leanish/widget#x", "leanish/widget#0", "leanish/widget#99999999999999999", "leanish/../widget#7", "leanish/..#7", "-x/widget#7", "leanish/widget?a#7", "leanish/widget%2F#7",
    "http://github.com/leanish/widget/issues/7", "https://github.com.example/leanish/widget/issues/7", "https://github.com/leanish/widget/pull/7", "https://github.com/leanish/widget/issues/7x",
  ])("doesn't take %s for an issue", (text) => {
    expect(issueAddress(text)).toBeUndefined();
  });
});

it("knows a repository's name", () => {
  expect(["leanish/widget", "acme_corp/a.b-c_d"].filter(isRepository)).toHaveLength(2);
  expect(["widget", "a/b/c", "a/.", "a/..", "../b", "--upload-pack=x/b", "a/b c", ""].filter(isRepository)).toEqual([]);
});

describe("readIssue", () => {
  it("gives the issue as a ticket", async () => {
    const { api, calls } = github({ ...ISSUE, state: "closed", state_reason: "completed", comments: 1 });
    expect(await readIssue(ADDRESS, api)).toEqual({
      id: "leanish/widget#7",
      url: ISSUE.html_url,
      title: "Retries",
      body: "Five, please.",
      state: "closed as completed",
      author: { name: "octocat", relation: "none" },
      createdAt: "2026-12-01T10:00:00Z",
      labels: ["bug"],
      comments: [{ author: { name: "ada", relation: "owner" }, createdAt: "2026-12-02T10:00:00Z", body: "comment 1" }],
      omittedComments: 0,
    });
    expect(calls).toEqual(["repos/leanish/widget/issues/7", "repos/leanish/widget/issues/7/comments?per_page=100&page=1"]);
  });

  it("takes an issue with no description or author", async () => {
    const ticket = await readIssue(ADDRESS, github({ ...ISSUE, body: null, user: null }).api);
    expect(ticket).toMatchObject({ body: "", state: "open" });
    expect(ticket).not.toHaveProperty("author");
  });

  it("reads the newest comments when there are many, and says how many it left out", async () => {
    const ticket = (await readIssue(ADDRESS, github({ ...ISSUE, comments: 350 }).api)) as Ticket;
    expect(ticket.comments.map(({ body }) => body)).toEqual(Array.from({ length: 150 }, (_, i) => `comment ${i + 201}`));
    expect(ticket.omittedComments).toBe(200);
  });

  it("leaves secure-it's own issues alone, without reading their comments", async () => {
    const { api, calls } = github({ ...ISSUE, labels: [{ name: "Leanish:Secure-It-Issue" }], comments: 3 });
    expect(await readIssue(ADDRESS, api)).toBe("secure-it");
    expect(calls).toHaveLength(1);
  });

  it("refuses a pull request", async () => {
    await expect(readIssue(ADDRESS, github({ ...ISSUE, pull_request: {} }).api)).rejects.toThrow("is a pull request");
  });

  it("refuses an issue that's now in another repository, whose code isn't the one asked for", async () => {
    const moved = { ...ISSUE, repository_url: "https://api.github.com/repos/leanish/other-widget", html_url: "https://github.com/leanish/other-widget/issues/2" };
    await expect(readIssue(ADDRESS, github(moved).api)).rejects.toThrow("is now https://github.com/leanish/other-widget/issues/2");
  });

  it("takes the repository's name in any case", async () => {
    expect(await readIssue({ ...ADDRESS, repository: "Leanish/Widget" }, github(ISSUE).api)).toMatchObject({ title: "Retries" });
  });
});
