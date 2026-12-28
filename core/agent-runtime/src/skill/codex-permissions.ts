// Copied from leanish/leanish-development core/runtime/src/skill/codex-permissions.ts at c6282df; see PROVENANCE.md.
// Local changes: `Access` from `types/access.ts`; the working copies' .git pointer files stay read-only too; a denied
// path with a glob character is refused.
import { isAbsolute, join } from "node:path";

import type { Access } from "../types/access.ts";
import { isInsidePath } from "./runner-isolation.ts";

/**
 * The Codex permission profile a run gets, passed with `-c` so nothing comes
 * from a config file. Profiles replace Codex's older `--sandbox` settings (the
 * two don't compose) and are the only way to deny reads.
 *
 * Every run: the whole filesystem readable, minus `readDenied` (with
 * `readAllowed` exceptions inside it) and minus the staged `CODEX_HOME`'s
 * `auth.json` (the linked login, or whatever replaced it). `read-only`: the working copies readable even
 * under a denied path, no writes, no network. `write`: the working copies, the
 * temp dirs and `writableRoots` writable, each one's git metadata (kept outside
 * the working tree) and .git entry explicitly read-only — the agent edits files, the runtime
 * commits — network on.
 *
 * Rules on the same path resolve deny > write > read; a more specific path
 * overrides a broader one.
 */
export const CODEX_PERMISSION_PROFILE = "agent-runtime";

export interface CodexPermissionRequest {
  readonly access: Access;
  /** Each working copy's git metadata directory (write runs only); read-only even under a writable root such as `/tmp`. */
  readonly gitDirs: ReadonlyArray<string>;
  /** The working copies' .git pointer files, read-only too. */
  readonly gitEntries: ReadonlyArray<string>;
  readonly stagedHome: string;
  /** Absolute; write runs only. */
  readonly writableRoots: ReadonlyArray<string>;
  /** Absolute paths sandboxed commands may not read. */
  readonly readDenied: ReadonlyArray<string>;
  /** Absolute paths inside `readDenied` that stay readable. */
  readonly readAllowed: ReadonlyArray<string>;
}

type TomlValue = string | boolean | ReadonlyArray<readonly [string, TomlValue]>;

export function codexPermissionArgs(request: CodexPermissionRequest): string[] {
  // Only the login file: denying the whole staged home (with its skills as an
  // exception) is shown to the model as policy, and it then won't open them.
  const stagedLogin = join(request.stagedHome, "auth.json");
  // Codex reads such a path as a pattern, which doesn't match the path itself: the rule would deny nothing.
  const glob = [...request.readDenied, stagedLogin].find((path) => /[*?[\]]/.test(path));
  if (glob !== undefined) throw new Error(`denied path '${glob}' has a glob character, which Codex would read as a pattern`);
  const write = request.access === "write";
  const filesystem: Array<readonly [string, TomlValue]> = [
    [":root", "read"],
    [":workspace_roots", [[".", write ? "write" : "read"]]],
  ];
  if (write) {
    filesystem.push([":tmpdir", "write"], [":slash_tmp", "write"]);
    for (const path of request.writableRoots) filesystem.push([path, "write"]);
    for (const path of request.gitDirs) filesystem.push([path, "read"]);
    for (const path of request.gitEntries) filesystem.push([path, "read"]);
  }
  for (const path of request.readDenied) filesystem.push([path, "deny"]);
  for (const path of request.readAllowed) filesystem.push([path, "read"]);
  filesystem.push([stagedLogin, "deny"]);

  const profile = `permissions.${CODEX_PERMISSION_PROFILE}`;
  return [
    "-c",
    `default_permissions="${CODEX_PERMISSION_PROFILE}"`,
    "-c",
    `${profile}.filesystem=${toml(filesystem)}`,
    "-c",
    `${profile}.network.enabled=${write}`,
    "-c",
    'approval_policy="never"',
  ];
}

/**
 * Fails at construction on rules that can't mean what they say: relative
 * paths, a path both denied and allowed, or an exception outside every denied
 * path (it would already be readable).
 */
export function validateReadRules(readDenied: ReadonlyArray<string>, readAllowed: ReadonlyArray<string>): void {
  for (const path of [...readDenied, ...readAllowed]) {
    if (!isAbsolute(path)) throw new Error(`CodexRunner: read rule path '${path}' must be absolute`);
  }
  for (const path of readAllowed) {
    if (readDenied.includes(path)) {
      throw new Error(`CodexRunner: '${path}' is both in readDenied and readAllowed`);
    }
    if (!readDenied.some((denied) => isInsidePath(path, denied))) {
      throw new Error(`CodexRunner: readAllowed entry '${path}' isn't inside any readDenied path`);
    }
  }
}

/** TOML inline table; JSON string syntax is valid TOML basic-string syntax. */
function toml(entries: ReadonlyArray<readonly [string, TomlValue]>): string {
  return `{${entries.map(([key, value]) => `${JSON.stringify(key)}=${tomlValue(value)}`).join(", ")}}`;
}

function tomlValue(value: TomlValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return String(value);
  return toml(value);
}
