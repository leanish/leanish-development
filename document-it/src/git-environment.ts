/** Keeps Git on the repository it's asked about. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * Unsets what would send Git to another repository, such as the `GIT_DIR` that a hook sets: it wins over `git -C`. The
 * settings that come in the environment stay: they can be what lets Git read the directory.
 */
export async function noOtherRepository(): Promise<Readonly<Record<string, undefined>>> {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "--local-env-vars"]);
  const names = stdout.trim().split("\n").filter((name) => !name.startsWith("GIT_CONFIG"));
  return Object.fromEntries(names.map((name) => [name, undefined]));
}
