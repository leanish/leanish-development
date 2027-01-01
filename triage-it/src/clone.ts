import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";

import { run } from "./run.ts";

export interface Clone extends WorkingCopy {
  readonly files: ReadonlySet<string>;
}

/** Clones the latest commit of a GitHub repository's default branch into `directory`, with the user's own Git access. */
export async function cloneOf(repository: string, directory: string): Promise<Clone> {
  // The user's Git configuration is needed to sign in, but the files are written without it: a repository can choose which of
  // its filters run on them. That also leaves out the content of Git LFS files, which can be huge and are rarely code.
  await run("git", ["-c", "core.hooksPath=/dev/null", "clone", "--quiet", "--no-checkout", "--template=", "--depth", "1", "--no-tags", "--", `https://github.com/${repository}.git`, directory], withoutGitVariables(/^GIT_(?!CONFIG|SSH|SSL|ASKPASS|PROXY)/));
  const git = (...args: string[]): Promise<string> => run("git", ["-C", directory, ...args], { ...withoutGitVariables(/^GIT_/), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  await git("checkout", "--quiet");
  const [headSha, branch] = (await git("rev-parse", "HEAD", "--abbrev-ref", "HEAD")).trim().split("\n") as [string, string];
  const files = (await git("ls-tree", "-r", "-z", "--name-only", "HEAD")).split("\0").filter((file) => file !== "");
  return { projectId: repository, path: directory, branch, headSha, files: new Set(files) };
}

/** Removes the inherited variables that `names` matches: Git's can point it at another repository, or hold configuration. */
export function withoutGitVariables(names: RegExp): Readonly<Record<string, undefined>> {
  return Object.fromEntries(Object.keys(process.env).filter((name) => names.test(name)).map((name) => [name, undefined]));
}
