/** Keeps Git on the repository it's asked about. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * The environment without what would send Git to another repository, such as the `GIT_DIR` that a hook sets: it wins
 * over `git -C`. The settings that come in the environment stay: they can be what lets Git read the directory.
 */
export async function gitEnvironment(): Promise<NodeJS.ProcessEnv> {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--local-env-vars"]);
  const local = new Set(stdout.split("\n").filter((name) => !name.startsWith("GIT_CONFIG")));
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !local.has(name)));
}
