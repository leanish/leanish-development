import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { withoutGitVariables } from "./clone.ts";
import { run } from "./run.ts";

/** Which triage-it this is. */
export interface Version {
  readonly number: string;
  readonly commit: string;
}

// Every tool of this repository has the version of its root.
export const PACKAGE = fileURLToPath(new URL("../../package.json", import.meta.url));

/** Throws when no commit has exactly this copy, because what it publishes says which one ran. */
export async function ownVersion(packageFile = PACKAGE): Promise<Version> {
  const git = (...args: string[]): Promise<string> => run("git", ["-C", dirname(packageFile), ...args], withoutGitVariables(/^GIT_/));
  // Without this, a copy inside someone else's repository would pass for that repository's commit.
  await git("ls-files", "--error-unmatch", "--", "package.json").catch((err: unknown) => {
    throw new Error("to publish, triage-it must run from a checkout of its repository", { cause: err });
  });
  if ((await git("status", "--porcelain", "--untracked-files=all")).trim() !== "") throw new Error("to publish, triage-it's checkout can't have uncommitted changes");
  const { version } = JSON.parse(await readFile(packageFile, "utf8")) as { version: string };
  return { number: version, commit: (await git("rev-parse", "HEAD")).trim() };
}
