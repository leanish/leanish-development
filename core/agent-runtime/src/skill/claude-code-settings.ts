/** The inline settings (`--settings`) `ClaudeCodeRunner` gives Claude Code: what each confinement allows and denies. */
import { statSync } from "node:fs";
import { join } from "node:path";

export interface ClaudeSettingsRequest {
  readonly access: "read-only" | "write";
  readonly workingCopies: ReadonlyArray<string>;
  readonly gitDirs: ReadonlyArray<string>;
  /** Bash's writable roots besides the working copies (write runs only). */
  readonly writableRoots: ReadonlyArray<string>;
  readonly readDenied: ReadonlyArray<string>;
  readonly home: string;
  /**
   * Where Claude Code keeps this session's long command outputs (`~/.claude/projects/<cwd slug>/<session id>`): it shows
   * the model their path, so Bash may read that one directory even when `~/.claude` is denied.
   */
  readonly sessionDir: string;
}

/**
 * Claude Code tools the agent never gets. Codex's runs have none of them, and an unanswered prompt shouldn't be the
 * only thing standing in their way: publishing, messaging, scheduling and web access reach past the working copies;
 * worktrees move the session out of its working copy (and its saved outputs out of the session dir); other sessions
 * and background monitors are outside the call; sub-agents may pick their own model and effort.
 */
export const DENIED_TOOLS = [
  "Artifact", "ArtifactComments", "ArtifactData", "ShareOnboardingGuide", "DesignSync", "PushNotification", "SendMessage",
  "RemoteTrigger", "CronCreate", "CronDelete", "ScheduleWakeup", "Workflow", "WebFetch", "WebSearch",
  "EnterWorktree", "ExitWorktree", "ListAgents", "Monitor", "Task", "Agent", "PublishPlugin",
] as const;

/** The inline settings of a `sandbox` run; see `ClaudeCodeRunner`'s comment. */
export function claudeSettings(request: ClaudeSettingsRequest): Record<string, unknown> {
  const write = request.access === "write";
  // The file tools can't read outside the working copies anyway (that needs a prompt, and none is answered); an explicit
  // `~/.claude` rule would also stop them from reading the session's saved outputs, so it's left to that default.
  const claudeHome = join(request.home, ".claude");
  const opensSession = request.readDenied.includes(claudeHome);
  const gitEntries = request.workingCopies.map((path) => join(path, ".git"));
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      filesystem: {
        allowWrite: write ? [...request.writableRoots] : [],
        denyWrite: write ? [...request.gitDirs, ...gitEntries] : [...request.workingCopies],
        denyRead: [...request.readDenied],
        ...(opensSession ? { allowRead: [request.sessionDir] } : {}),
      },
      network: write ? { allowedDomains: ["*"], allowLocalBinding: true } : { allowedDomains: [] },
      // Lets sandboxed commands reach macOS's trust service, which `gh` (Go) and Node need to verify TLS. It is a possible
      // exfiltration path, and only write runs, which already reach any host, get it.
      enableWeakerNetworkIsolation: write,
    },
    permissions: {
      // Every command runs in the sandbox (no unsandboxed fallback), as Codex runs every command in its own: without
      // this, Claude Code still asks about commands it can't analyse statically (`echo "$?"`), and nobody answers.
      allow: ["Bash"],
      deny: [
        ...request.readDenied.filter((path) => path !== claudeHome).flatMap(readRules),
        ...request.gitDirs.map((dir) => `Edit(/${dir}/**)`),
        ...gitEntries.map((path) => `Edit(/${path})`),
        ...DENIED_TOOLS,
      ],
    },
    ...commonSettings(request.home),
  };
}

/** The read tools a `restricted` run keeps (`--tools`); `--restricted` already drops the ones that run code. */
export const RESTRICTED_TOOLS = ["Read", "Glob", "Grep", "Skill"] as const;

/** The inline settings of a `restricted` run: no sandbox, so nothing that writes or runs commands. */
export function restrictedClaudeSettings(request: { readonly readDenied: ReadonlyArray<string>; readonly home: string }): Record<string, unknown> {
  return {
    permissions: {
      deny: [...request.readDenied.flatMap(readRules), "Bash", "Edit", "Write", "NotebookEdit", ...DENIED_TOOLS],
    },
    ...commonSettings(request.home),
  };
}

/** What every run gets, whatever confines it. */
function commonSettings(home: string): Record<string, unknown> {
  return {
    modelSettings: {
      "claude-haiku-5-5": { autoCompactWindow: 100000 },
    },
    // The skill tells the agent to read the repository's own instructions; nothing else is injected.
    claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", join(home, ".claude", "CLAUDE.md")],
    // The tools publish the agent's PR text and commit message as written: no Claude Code attribution in them.
    includeCoAuthoredBy: false,
    attribution: { commit: "", pr: "" },
    autoMemoryEnabled: false,
    // Nothing runs besides the agent's own tool calls: no hooks from settings or from a skill (managed policy aside).
    disableAllHooks: true,
    // Nor anything the claude.ai account connects.
    disableClaudeAiConnectors: true,
    // Claude Code's own skills (`/loop`, `/schedule`) read files or call services while they start, outside the
    // sandbox's and the file tools' limits. The switch keeps a few built-ins, handled below.
    disableBundledSkills: true,
    // With these flags, `plugin-authoring` is the one kept built-in the model can invoke (`/doctor` and `/design`
    // refuse model invocation), so its plugin goes; a Skill deny rule would leave it listed.
    enabledPlugins: { "cc-plugin-plugin-authoring@builtin": false },
  };
}

/**
 * Claude Code reads its permission rules as glob patterns, so a path with a glob character (`secrets[prod].json`)
 * would deny something other than itself. Such paths are refused rather than escaped: an escape the matcher didn't
 * honour would fail open.
 */
export function assertLiteral(paths: ReadonlyArray<string>, what: string): void {
  const glob = paths.find((path) => /[*?[\]{}!\\]/.test(path));
  if (glob !== undefined) throw new Error(`ClaudeCodeRunner: ${what} '${glob}' has a glob character, which Claude Code's permission rules would read as a pattern`);
}

/** `Read` rules for one denied path: exact for a file, recursive for a directory, both when it doesn't exist (yet). */
function readRules(path: string): string[] {
  let directory: boolean | undefined;
  try {
    directory = statSync(path).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (directory === undefined) return [`Read(/${path})`, `Read(/${path}/**)`];
  return directory ? [`Read(/${path}/**)`] : [`Read(/${path})`];
}
