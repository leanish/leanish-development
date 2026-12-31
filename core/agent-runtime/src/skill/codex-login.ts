// Copied from leanish/leanish-development core/runtime/src/skill/codex-login.ts at c6282df; see PROVENANCE.md.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Reuse of a file-backed Codex login (`<loginHome>/auth.json`, written by
 * `codex login`) inside the staged `CODEX_HOME`. Only `auth.json` is linked —
 * never the user's config. A keyring-only login has no `auth.json` and isn't
 * reused.
 *
 * The staged entry is a symlink, so token refreshes write through to the real
 * file. If Codex replaces its linked login, the runner preserves the replacement and tells the operator where to find it.
 */
const AUTH_FILE = "auth.json";

/** Characters in saved login names that warrant denying the whole login directory. */
const PATTERN = /[*?[\]{}!\\]/;

/** Directory for recovered logins. */
const SAVED_LOGINS = `${AUTH_FILE}.agent-runtime`;

interface Files {
  readonly exists: (path: string) => boolean;
  readonly realpath: (path: string) => string;
  readonly list: (path: string) => ReadonlyArray<string>;
}

const MACHINE: Files = { exists: existsSync, realpath: realpathSync, list: readdirSync };

/** The login's paths, never readable by the agent's commands. */
export function loginDenials(loginHome: string, files: Files = MACHINE): string[] {
  const whole = () => [...canonical(loginHome, files), ...canonical(join(loginHome, AUTH_FILE), files)];
  let saved: ReadonlyArray<string>;
  try {
    saved = namesIn(loginHome, files.list).filter((name) => name.startsWith(`${SAVED_LOGINS}-`));
  } catch {
    return whole();
  }
  if (saved.some((name) => PATTERN.test(name))) return whole();
  return [
    ...canonical(join(loginHome, AUTH_FILE), files),
    ...canonical(loginHome, files).flatMap((directory) => [SAVED_LOGINS, ...saved].map((name) => join(directory, name))),
  ];
}

function canonical(path: string, { exists, realpath }: Files): string[] {
  return exists(path) ? [...new Set([path, realpath(path)])] : [path];
}

/** Treats a missing directory as empty, and leaves any other error to the caller. */
export function namesIn(directory: string, list: Files["list"]): ReadonlyArray<string> {
  try {
    return list(directory);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Fails before staging when the run would have no Codex credentials at all. */
export async function assertCodexLoginAvailable(
  loginHome: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  if (await isFile(join(loginHome, AUTH_FILE))) return;
  if (env["CODEX_API_KEY"] !== undefined && env["CODEX_API_KEY"] !== "") return;
  throw new Error(
    `CodexRunner: no file-backed Codex login under ${loginHome} (keyring-only logins aren't reused) — run \`codex login\` or set CODEX_API_KEY`,
  );
}

/** Links the login into the staged home; does nothing when there's no `auth.json` to reuse. */
export async function linkCodexLogin(stagedHome: string, loginHome: string): Promise<void> {
  const source = join(loginHome, AUTH_FILE);
  if (!(await isFile(source))) return;
  await symlink(source, join(stagedHome, AUTH_FILE));
}

/**
 * Checks the staged entry once the CLI has exited. Returns normally when the
 * link is intact (or there was none). When the CLI replaced it with a regular
 * file, saves that file in `loginHome` (mode 0600, never overwriting anything)
 * and throws; `runError` becomes the thrown error's `cause`. When even that save fails, the error says the staged
 * home was kept and where — the caller must then skip its cleanup.
 */
export async function reconcileCodexLogin(
  stagedHome: string,
  loginHome: string,
  runError?: unknown,
): Promise<void> {
  const staged = join(stagedHome, AUTH_FILE);
  const entry = await lstat(staged).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return undefined;
    throw err;
  });
  if (entry === undefined || entry.isSymbolicLink()) return;
  if (!entry.isFile()) {
    throw new Error(`CodexRunner: ${staged} is neither the linked login nor a file`, withCause(runError));
  }

  const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  let target = join(loginHome, SAVED_LOGINS, `${stamp}.json`);
  try {
    const login = await readFile(staged);
    const save = () => writeFile(target, login, { mode: 0o600, flag: "wx" });
    try {
      await ownFolder(join(loginHome, SAVED_LOGINS));
      await save();
    } catch {
      target = join(loginHome, `${SAVED_LOGINS}-${stamp}`);
      await save();
    }
  } catch (saveError) {
    throw new CodexLoginKeptError(
      `CodexRunner: Codex replaced the linked login during the run and saving it next to ${join(loginHome, AUTH_FILE)} failed (${(saveError as Error).message}); the refreshed credentials were kept at ${staged}: move them before the next run`,
      withCause(runError),
    );
  }
  throw new Error(
    `CodexRunner: Codex replaced the linked login during the run; its credentials were saved to ${target} and ${join(loginHome, AUTH_FILE)} was left as is — keep whichever is newer`,
    withCause(runError),
  );
}

/** The staged home still holds credentials, so it must not be cleaned up. */
export class CodexLoginKeptError extends Error {
  override readonly name = "CodexLoginKeptError";
}

/** Makes `path` a private folder of this user, and refuses a link or someone else's. */
async function ownFolder(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700, recursive: true });
  const entry = await lstat(path);
  if (!entry.isDirectory() || entry.uid !== (process.getuid?.() ?? entry.uid)) throw new Error(`${path} isn't a folder of this user's`);
  await chmod(path, 0o700);
}

/** Follows symlinks: a login file that is itself a link still counts. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

function withCause(runError: unknown): ErrorOptions | undefined {
  return runError === undefined ? undefined : { cause: runError };
}
