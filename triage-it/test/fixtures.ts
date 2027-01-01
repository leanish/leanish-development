import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Answer } from "../src/report.ts";
import type { Ticket } from "../src/ticket.ts";

export const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), "triage-it-test-")));

export function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

export function git(directory: string, ...args: string[]): string {
  return execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgSign=false", ...args], { encoding: "utf8" }).trim();
}

/** A repository with `files`, committed on `main`. */
export function repositoryWith(files: Readonly<Record<string, string>>): string {
  const directory = tempDir();
  git(directory, "init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(files)) put(join(directory, path), content);
  git(directory, "add", "--all");
  git(directory, "commit", "-q", "-m", "start");
  return directory;
}

export const TICKET: Ticket = { id: "ABC-1", title: "Retries", body: "It should retry 5 times.", state: "In Progress", labels: [], comments: [] };

export const ANSWER: Answer = {
  verdict: "can-be-done",
  summary: "The number is a constant.",
  vulnerability: { suspected: false, reason: "" },
  evidence: [{ file: "src/client.ts", line: 1, shows: "RETRIES is 3" }],
  change: "Set RETRIES to 5 in src/client.ts.",
  acceptanceCriteria: ["It retries 5 times."],
  size: "small",
  risks: [],
  questions: [],
  duplicateOf: "",
  ownerDecision: "",
  reply: "Thanks, we'll do it.",
};
