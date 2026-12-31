// Copied from leanish/leanish-development core/runtime/src/skill/spawn-capture.ts at c6282df; see PROVENANCE.md.
// Local changes: an optional per-line stdout callback (decoded across chunks, each line bounded), optional stdin text,
// termination signals listened for before the spawn, and a failing exit's last stderr line first, in a CodingAgentExitError.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { setImmediate } from "node:timers/promises";

import { CodingAgentExitError } from "../errors.ts";
import { NOOP_REDACTOR, Redactor, type SecretEntry } from "../logger/redactor.ts";
import { scrubProxyCredentials } from "./proxy-credentials.ts";
import type { SkillInvocationResult } from "./runner.ts";
import { tail } from "./tail.ts";

export interface SpawnCaptureOptions {
  readonly bin: string;
  readonly args: ReadonlyArray<string>;
  /** Written to the process's stdin, which is then closed; without it, stdin is empty. */
  readonly stdin?: string;
  readonly cwd: string;
  /** Extra env merged on top of scrubbed `process.env`; undefined removes an inherited variable from the child. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly captureCapBytes: number;
  /** Prefix for timeout / non-zero-exit error messages, e.g. `"ClaudeCodeRunner"`. */
  readonly label: string;
  /**
   * Secret values substring-replaced with `<redacted:NAME>` in the captured
   * stdout / stderr (including error tails) before anything is returned or
   * thrown. Exact-string matching via `Redactor` — no heuristics.
   */
  readonly secrets?: ReadonlyArray<SecretEntry>;
  /**
   * Also drop every credential-shaped variable (see `withoutAmbientCredentials`) from the
   * inherited base, so the CLI holds only the credentials passed in `env` deliberately.
   */
  readonly scrubAmbientCredentials?: boolean;
  /**
   * Called with every complete stdout line (redacted, without its newline) as it arrives, and with a
   * last unterminated line when the process ends — before the bounded capture can drop it, and also
   * when the run then fails or times out. For CLIs that stream structured events (usage) on stdout.
   */
  readonly onStdoutLine?: (line: string) => void;
}

/**
 * AWS credential / credential-source env vars stripped from the
 * `process.env` base before the coding-agent subprocess is spawned. The
 * execution role's permissions (e.g. `ssm:GetParameter` over every
 * project's credentials once `target-credentials` is granted) must not be
 * ambiently available to the model subprocess — it gets exactly the env
 * the runtime resolved for it, nothing more.
 *
 * The scrub applies to the inherited base only: an operator who genuinely
 * needs to hand AWS credentials to the subprocess (e.g. a Bedrock-auth
 * CLI) re-adds them deliberately via the runner's `options.env`, which
 * merges after the scrub. So do a call's credentials: nothing here stops
 * them from carrying `AWS_` variables.
 */
/** The longest stdout line handed to `onStdoutLine` whole, even under a smaller capture cap. */
export const MIN_LINE_CAP = 1024 * 1024;

export const SCRUBBED_AWS_ENV_VARS: ReadonlyArray<string> = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_ROLE_ARN",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CONFIG_FILE",
];

/** `process.env` minus the AWS credential vars (see `SCRUBBED_AWS_ENV_VARS`). */
export function scrubbedProcessEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of SCRUBBED_AWS_ENV_VARS) {
    delete env[name];
  }
  return env;
}

/**
 * Names that look like credentials: tokens, secrets, passwords, API and private keys,
 * credential files, auth settings, and the SSH agent socket (a way to sign as the user).
 */
const CREDENTIAL_NAME = /TOKEN|SECRET|PASSW|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL|_AUTH(_|$)/i;

/** `env` minus every credential-shaped variable (`CREDENTIAL_NAME`). */
export function withoutAmbientCredentials(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !CREDENTIAL_NAME.test(name)));
}

/**
 * Spawn a coding-agent CLI and capture its terminal output. Shared by
 * `ClaudeCodeRunner` and `CodexRunner` — the only per-runner differences are
 * the assembled `args`, the extra `env` (Codex injects `CODEX_HOME`), and the
 * `label` used in error messages.
 *
 * Behaviour:
 *   - only the end of stdout and of stderr is kept (`captureCapBytes`), so a
 *     runaway subprocess can't exhaust memory. The
 *     optional stdout callback gets the earlier lines too, each with its cap;
 *   - the CLI runs in its own process group: on a timeout, and after it
 *     exits, the whole group is SIGKILLed and awaited — every command it
 *     started, orphaned ones included, is gone before this settles, so a
 *     caller cleaning up never races a write. Ctrl-C/SIGTERM/SIGHUP reaching
 *     this process while it runs are passed on to the group;
 *   - non-zero exit rejects with a `CodingAgentExitError`: the exit code, stderr's last line (where a CLI that echoes
 *     its input says why) and a stderr tail; a process killed by a signal, with a plain error;
 *   - success resolves to `{ responseText, stderrTail? }`.
 *
 * The git-backed `LocalGitWorkspace` deliberately does *not* use this: it
 * treats the exit code as data and has no timeout / capture cap.
 */
export async function spawnCapture(options: SpawnCaptureOptions): Promise<SkillInvocationResult> {
  const redactor =
    options.secrets !== undefined && options.secrets.length > 0
      ? new Redactor(options.secrets)
      : NOOP_REDACTOR;
  // Before the reason and the tail are cut: a cut could split a credential that wouldn't be recognised then.
  const cleaned = (stderr: string): string => scrubProxyCredentials(redactor.redact(stderr));
  const env = {
    ...(options.scrubAmbientCredentials === true ? withoutAmbientCredentials(scrubbedProcessEnv()) : scrubbedProcessEnv()),
    ...options.env,
  };
  return runInGroup(options.bin, options.args, { cwd: options.cwd, env }, (child, group, forgetGroup) => new Promise((resolve, reject) => {
    // A process that ends without reading it all breaks the pipe: its exit code says what happened, not this error.
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");

    const cap = options.captureCapBytes;
    const stdout = new BoundedTail(cap + 2 * redactor.longest + 1);
    const stderr = new BoundedTail(cap + 2 * redactor.longest + 1);

    // Keep the most-recent `cap` chars of each stream (a bounded tail), not the
    // first `cap`: the terminal JSON block lands at the END of stdout, and a
    // failure's useful stderr (stack trace / OOM line) is its tail. Trimming
    // the front bounds memory without dropping the part we actually need.
    // Decoded across chunk boundaries, so a character split between two reads isn't corrupted.
    const decoder = new StringDecoder("utf8");
    let pendingLine = "";
    // A line longer than this is cut short (its consumer then can't parse it) and the rest of it dropped, so one
    // runaway line can't grow memory without bound.
    const maxLine = Math.max(cap, MIN_LINE_CAP);
    let discarding = false;
    const emitLine = (line: string): void => {
      try {
        options.onStdoutLine?.(redactor.redact(line));
      } catch {
        // A line consumer's failure must not change the run's outcome.
      }
    };
    const emitCut = (line: string): void => emitLine(line.length > maxLine ? line.slice(0, redactor.cutBefore(line, maxLine)) : line);
    const acceptLines = (text: string): void => {
      const lines = (pendingLine + text).split("\n");
      pendingLine = lines.pop() ?? "";
      for (const line of lines) {
        if (discarding) discarding = false;
        else emitCut(line);
      }
      if (pendingLine.length > maxLine + redactor.longest) {
        if (!discarding) emitCut(pendingLine);
        discarding = true;
        pendingLine = "";
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const text = decoder.write(chunk);
      stdout.add(text);
      if (options.onStdoutLine !== undefined) acceptLines(text);
    });
    child.stdout.on("end", () => {
      const text = decoder.end();
      stdout.add(text);
      if (options.onStdoutLine === undefined) return;
      acceptLines(text);
      if (pendingLine !== "" && !discarding) emitCut(pendingLine);
      pendingLine = "";
    });
    const stderrDecoder = new StringDecoder("utf8");
    child.stderr.on("data", (chunk: Buffer) => stderr.add(stderrDecoder.write(chunk)));
    child.stderr.on("end", () => stderr.add(stderrDecoder.end()));

    let exited = false;
    let timedOut = false;
    child.on("exit", () => {
      exited = true;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      // Wait for the process itself, not its stdio: a grandchild may keep the
      // pipes open after the CLI is gone. Then for the rest of its group.
      const cliGone = exited ? Promise.resolve() : new Promise<void>((done) => child.once("exit", () => done()));
      forgetGroup();
      signalGroup(group, "SIGKILL");
      void cliGone
        .then(() => killGroup(group))
        .then(() => reject(new Error(`${options.label}: '${options.bin}' did not return within ${options.timeoutMs}ms`)));
    }, options.timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        reject(
          new Error(
            `${options.label}: '${options.bin}' not found on PATH — install the coding-agent CLI`,
          ),
        );
        return;
      }
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return;
      forgetGroup();
      // Anything the CLI left running in the background goes with it.
      void killGroup(group).then(() => {
        const kept = stderr.last(cap, redactor);
        const redacted = cleaned(cap > 0 && kept.cut ? withoutSplitWord(kept.text) : kept.text);
        if (code !== 0) {
          const reason = tail(redacted.trim().split("\n").at(-1)!.trim());
          const message = `${options.label}: '${options.bin}' exited with code ${code}${reason === "" ? "" : `: ${reason}`}; stderr tail: ${tail(redacted)}`;
          reject(code === null ? new Error(message) : new CodingAgentExitError(message, reason));
          return;
        }
        resolve({
          responseText: redactor.redact(stdout.last(cap, redactor).text),
          ...(redacted.length > 0 ? { stderrTail: tail(redacted) } : {}),
        });
      });
    });
  }));
}

/** The last `count` UTF-16 code units of `text`: none for 0, which `slice(-0)` would take for all. */
function lastOf(text: string, count: number): string {
  return text.slice(Math.max(0, text.length - count));
}

/** The end of a stream, at most `bound` UTF-16 code units of it. */
class BoundedTail {
  readonly #bound: number;
  #text = "";
  #cut = false;

  constructor(bound: number) {
    this.#bound = bound;
  }

  add(text: string): void {
    this.#text += text;
    if (this.#text.length <= this.#bound) return;
    this.#text = lastOf(this.#text, this.#bound);
    this.#cut = true;
  }

  /** At most the last `count` UTF-16 code units, and whether they start inside a word. */
  last(count: number, redactor: Redactor): { readonly text: string; readonly cut: boolean } {
    const excess = this.#text.length - count;
    if (excess <= 0) return { text: this.#text, cut: this.#cut };
    const start = redactor.cutAfter(this.#text, excess);
    return { text: this.#text.slice(start), cut: !/\s/.test(this.#text[start - 1]!) };
  }
}

/** `text` without its first word, which is incomplete. */
function withoutSplitWord(text: string): string {
  const rest = text.replace(/^\S+/, "");
  return rest.trim() === "" && rest !== text ? "(one word, too long to show)" : rest;
}

/** How long to wait for a killed group's members to disappear before giving up. */
const GROUP_SETTLE_MS = 5_000;

/** Sends `signal` to process group `group`; false when no live member is left (or it never started). */
function signalGroup(group: number | undefined, signal: NodeJS.Signals | 0): boolean {
  if (group === undefined) return false;
  try {
    process.kill(-group, signal);
    return true;
  } catch (err) {
    // ESRCH: the group is gone. EPERM: macOS's answer for a group of zombies only — all
    // members are our own children's descendants, so nothing live is left to signal.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH" || code === "EPERM") return false;
    throw err;
  }
}

/** SIGKILLs every process left in `group` and waits until none answers (bounded by `GROUP_SETTLE_MS`). */
export async function killGroup(group: number | undefined): Promise<void> {
  if (!signalGroup(group, "SIGKILL")) return;
  const deadline = Date.now() + GROUP_SETTLE_MS;
  while (signalGroup(group, 0) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 25));
  }
}

const FORWARDED_SIGNALS: ReadonlyArray<NodeJS.Signals> = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Starts `bin` in its own process group and settles as `run` does. A detached group doesn't get the terminal's Ctrl-C,
 * so a termination signal reaching this process kills the group, then is raised again with the listener gone so this
 * process reacts as it would have. One caught in the event loop's last turn before this settles can still be lost: Node
 * drops it with the last listener.
 *
 * `run` must kill the group before it settles, also when it fails. It calls `forgetGroup` right before that kill, with
 * nothing asynchronous in between: a signal is still raised again after that, but no longer kills the group, whose id
 * the system can reuse once its processes are gone.
 */
export async function runInGroup<T>(
  bin: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  run: (child: ChildProcessWithoutNullStreams, group: number | undefined, forgetGroup: () => void) => Promise<T>,
): Promise<T> {
  let group: number | undefined;
  const listener = (signal: NodeJS.Signals): void => {
    signalGroup(group, "SIGKILL");
    stop();
    process.kill(process.pid, signal);
  };
  const forgetGroup = (): void => {
    group = undefined;
  };
  const stop = (): void => {
    for (const signal of FORWARDED_SIGNALS) process.removeListener(signal, listener);
  };
  // Before spawn(): with no listener, a signal arriving as it returns ends this process at once and leaves the CLI running.
  for (const signal of FORWARDED_SIGNALS) process.on(signal, listener);
  try {
    const child = spawn(bin, [...args], { ...options, stdio: ["pipe", "pipe", "pipe"], detached: true });
    group = child.pid;
    return await run(child, group, forgetGroup);
  } finally {
    forgetGroup();
    // Node drops a signal it caught if the last listener goes before the event loop polls again. Only between two
    // setImmediate callbacks is there always a poll.
    await setImmediate();
    await setImmediate();
    stop();
  }
}
