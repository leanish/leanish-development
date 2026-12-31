# @leanish/agent-runtime: reference

New here? Start with the [README](README.md).

## What's in it

The main files of each part:

| Part | What it does | Where |
| --- | --- | --- |
| **Skills** | Loads `SKILL.md` files, renders the input as YAML, reads back the fenced `json` block that must end the answer and checks both against the skill's schemas | `skill/run-skill.ts`, `skill-loader.ts`, `input-render.ts`, `output-parse.ts`, `validator.ts` |
| **Codex runner** | A staged `CODEX_HOME`, the prompt on stdin, a sandbox profile per access level, and the model family resolved from Codex's own catalog | `skill/codex-runner.ts` |
| **Claude Code runner** | Inline settings, so no user, project or local ones load (an administrator's managed policy still applies), and a required confinement | `skill/claude-code-runner.ts`, `claude-code-stream.ts` |
| **Usage** | Tokens, quota and an API-price estimate for each skill run, and the final line of every command | `usage/`, `report/run-report.ts` |
| **Git and GitHub** | A workspace whose git metadata the agent can't write, publishing with lease checks, and a narrow GitHub client | `working-copy/`, `github/github-client.ts` |
| **Isolation** | What the agent's commands can read, and with which environment | `isolation.ts`, `guard/` |
| **Secrets** | `SecretStore`, with macOS Keychain as its only implementation | `secret-store.ts` |

Most of it came from leanish-development-incubator (private), whose runtime now uses this package. [Provenance](PROVENANCE.md#provenance) lists every file, where it came from and what changed.

**Public API.** Every module of an exported subpath is public. Besides what the tools import, the exports are `./errors`, `./skill/validate-compat`, `./types/effort`, `./logger/correlation`, `./logger/redactor`, `./skill/skill`, `./skill/stage-skills`, `./usage/skill-usage-record`, `./usage/usage-totals` and `./usage/quota`.

**Skill schemas** accept `type` (one of `object`, `array`, `string`, `number`, `integer` and `boolean`), `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `minLength`, `maxLength`, `minimum`, `maximum`, and the annotations `description`, `title` and `examples`. They also accept the `[object, null]` union, and a restricted `if`/`then` on a constant property that requires one non-null object. The tools use them so that only a `cannot-apply` answer may leave `publication` null. Other unions, general conditionals, unknown keywords and malformed objects are rejected.

## Claude Code settings

The runner needs the `claude` CLI 2.1.312 or later, and doesn't check it; in this repository, setup's `doctor` does ([prerequisites](https://github.com/leanish/leanish-development/blob/main/docs/adopting-tools.md#prerequisites)).

| Confinement | The agent can |
| --- | --- |
| `sandbox` | Run commands in Claude Code's sandbox and edit only the working copies. The run fails if the sandbox isn't available |
| `restricted` | Only read and use the skills it's given, without shell or edit tools. A run that needs to write is refused before anything is staged |

**What a call may change** is its `access`. A `read-only` call can't edit the working copies, and its commands have no network. A `write` call can edit them and reach any host. It needs `sandbox` and at least one working copy, and each one's git metadata must be outside it, as `LocalGitWorkspace` leaves it.

- **Compaction:** both pass `autoCompactWindow: 100000` for `claude-haiku-5-5`, and remove `CLAUDE_CODE_AUTO_COMPACT_WINDOW` from the environment, which would win over it. It controls when the CLI compacts; it isn't a hard limit per request.
- **Why 2.1.312:** it's the lowest version where we verified that this per-model setting works inline with no user settings loaded. The public changelog doesn't say when it was introduced, and an older CLI could ignore it silently.
- **`CLAUDE_CONFIG_DIR` isn't supported:** the run fails if it's set in the process, the runner's `env` or the call's credentials.
- **No background tasks:** `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`. Bash's timeouts are 12/14 of the run's: 12 minutes with the default 14.

**When the agent's CLI exits with an error,** such as an expired login or no quota, the runner fails with a `CodingAgentExitError` (`./errors`). Its `reason` is the error that Claude Code reports, if it reports one; otherwise, usually the last line of stderr. It keeps up to the last 500 UTF-16 code units and can be empty. Starting the agent again would usually fail the same way. If Codex also replaced its linked login during that run, the error says where the new login was kept, and the `CodingAgentExitError` is its `cause`: check both.

## Credentials

`SkillCall.credentials` is `{ env, secrets }`, or an async function that returns it: the environment for the agent's commands, and which of its values to redact. Without any `env`, `secrets` isn't used.

The function runs once per `runSkill` call, after `runSkill`'s own checks have passed and before it calls the runner. The runner can still refuse the call, for example a `write` one under `restricted`. If the function fails, `runSkill` logs `runSkill failed` with the reason `credentials-unresolved` and only the error's class, because its message could quote a secret. Then it fails with that same error, and nothing starts or is recorded. `undefined` means no credentials, and so does `null` when a function without types returns it.

## Isolation policy

An `IsolationPolicy` has four fields:

| Field | Meaning |
| --- | --- |
| `readDenied` | What the agent's commands may not read |
| `env` | Variables added to the environment they get |
| `buildCacheRoot` | Where the build tools' caches go |
| `loginHome` | Optional, only for Codex: the home whose `codex login` a run reuses. Its path can't have `*`, `?`, `[` or `]`, nor can the one that it or its `auth.json` links to |

`isolationPolicy(settings)` builds the one secure-it and bump-it use on a developer's machine. It denies the sensitive home paths, whatever is directly in the home at that moment with a name that starts with `.codex` or `.claude`, in upper or lower case, your configured ones and the Codex login, its symlink target included. It sets the commit identity, if you give one, and npm without lifecycle scripts and with the repository's release age. It also puts your `commandPath` first on the `PATH`: include `guardDir()` (`./guard-dir`) there to get the `gh` and `git` guards, as secure-it and bump-it do. You can also write a policy by hand: nothing in it needs settings, a home or a login.

Pass it to a runner through `codexRunnerOptions(policy, tuning?)` or `claudeCodeRunnerOptions(policy, confinement, tuning?)`, which check it. `assertValidPolicy(policy, entry)` is that same check, for other uses.

**The guards aren't a boundary.** The boundaries are the read-only token, the read-only git metadata and the credentials removed from the environment ([security model](https://github.com/leanish/leanish-development/blob/main/docs/security-model.md#secure-it-and-bump-it)).

## Run report

Every command ends with one `run finished` JSON line: its status and exit code, what it did, each skill run's usage and the totals. It's written on every exit path, SIGINT, SIGTERM and SIGHUP included, but not after a SIGKILL; the signal is then raised again.

**A command that owns its process** calls `startRunReport({ stream, marker?, extra?, beforeFinalLine? })`:

| Option or result | Use |
| --- | --- |
| `extra()` | The host's own fields, read when the run ends |
| `beforeFinalLine(record)` | Lines to write just before the final one, in the same write |
| `marker` | For a wrapper that writes its own final line unless told otherwise. `env` names the variable that holds the file's path. `when: "start"` writes it once reporting is in place; `"after-final-line"`, once the line is out |
| `identified(fields)` | Adds identifying fields |
| `usageRecorder` | Goes in `SkillContext` |
| `end(end)` | Ends the run, and resolves once the line is flushed. Only the first `end`, or signal, writes |

If `extra` or `beforeFinalLine` throws, the line goes out without its part, and its `error` says why. If the stream can't be written (a closed pipe, a full disk), `end` still resolves and the exit code doesn't change. The error that write emits is absorbed; any later one on that stream is yours to handle, and with no listener Node ends the process, as usual. If the marker can't be written after the final line, the wrapper adds its own: a duplicate rather than none.

**A host that handles many calls in one process,** such as a Lambda function, shouldn't use `startRunReport`, whose signal handlers belong to a process. Create a `RunReport` per call, pass its `usageRecorder` to the skills and log what `finish({ ..., extra })` returns; `finishRecord` also gives the record. `writeFinalLine` writes it to a stream, and resolves even if the write fails, so write it yourself if you must know. `reportOnTerminationSignals` is there for a host that wires signals itself.

## Known limits

secure-it and bump-it use neither of these. If you do, handle it first.

- **`restricted` confinement** denies the edit and shell tools and the paths in `readDenied`, which is empty by default. Any other read is limited only by Claude Code's own permissions, which this package doesn't verify. Deny your credentials and sensitive paths explicitly, and test it.
- **`headChecks: "check-runs-then-jobs"`** takes a 403 for a rate limit only with `x-ratelimit-remaining: 0` or `retry-after`. Any other 403 is read as a token without Checks access, and it falls back to the Actions jobs, losing every other app's checks. `source: actions-jobs` shows that it happened, not why: if you require checks from other apps, treat it as a failure.

## Publishing

In this repository the package is private, at `0.0.0`, and exports `src`, which the tools run directly. For npm:

```sh
npm run pack -w @leanish/agent-runtime -- --out <absolute-dir>
```

It compiles `src`, stages it with a generated manifest, packs it and prints the tarball's path. The version is the root `package.json`'s unless you pass `--version`; without `--out`, the tarball goes to a new temporary directory. [Releasing](https://github.com/leanish/leanish-development/blob/main/docs/releasing.md#publishing-leanishagent-runtime) says when it's published.

The published package has:

- `dist/`, every module as `.js` with its `.d.ts`, under the same exports as this `package.json`;
- `guard/`, with `gh` and `git` executable; `guardDir()` (`./guard-dir`) gives its path;
- `README.md`, `PROVENANCE.md` and the `LICENSE`;
- the same dependencies (`ajv`, `yaml`), and no scripts or devDependencies;
- `@types/node` (`>=24`) as an optional peer. **TypeScript consumers must install it themselves:** if it's missing and `skipLibCheck` is `true`, the `NodeJS.*` types silently become `any`.

`test/packed-package.test.ts` installs the tarball in two projects outside the repository: one loads every export with plain Node, and the other type-checks the public names.
