# Provenance

This package is the shared core of the coding-agent runtime. secure-it and bump-it use it here, and
[leanish/leanish-development-incubator](https://github.com/leanish/leanish-development-incubator)'s `core/runtime`
(`@leanish/runtime`, private) consumes it from npm instead of its own copies, keeping only its framework and adapters on
top (adopted with 0.9.1, in leanish-development-incubator#44): a fix here reaches the incubator when it moves to the
release that has it, with nothing to replicate by hand. Where the two sides' needs
differ, the shared module takes an explicit option instead of picking one side (`createGitHubClient`'s `headChecks`,
an optional `commitIdentity` in `isolationPolicy`, the run report's host fields).

**Where it comes from:** most files are copied from the incubator at commit `c6282df` ("installing the coding-agent
CLIs from their own lockfile", the tip of its runtime stack), mostly from `core/runtime`; that commit is tagged
`agent-basics-source` there. The incubator was named `leanish/leanish-development` then, before this repository took
the name, so a file header citing "leanish/leanish-development … at c6282df" means the incubator. Files reconciled
with it later cite `leanish/leanish-development-incubator` and the commit they match (`17883e3`).

**In every copied file:** relative imports end in `.ts` instead of `.js` (this repository runs TypeScript directly with
Node's type stripping, so non-erasable syntax such as parameter properties is written out as fields). Comments that cite
ADRs, the agent descriptor or `AGENT_RUNTIME_*` variables refer to the incubator; here the tools pass those values
from their own config.

**In every copied test:** imports go to `../src/` (one directory up instead of two), fixtures to `./fixtures/`; the
table records other local changes.

**Not copied:** the framework (descriptors, `needs`, the catalog, dispatch, envelopes, self-publish, idempotency, AWS and
Lambda), and the target-credentials resolver (the tools pass the agent's read-only token themselves).

| File | Source | How | Local changes |
|---|---|---|---|
| `guard/gh` | `agents/bump-it/local/guard/gh` | adapted | messages say "agent guard" (secure-it and bump-it share these); "the handler" is "the tool"; lib.sh is sourced and the real gh found without starting processes |
| `guard/git` | `agents/bump-it/local/guard/git` | adapted | messages say "agent guard" (secure-it and bump-it share these); "the handler" is "the tool"; only pushes are checked (remotes, config and `-c` settings are left to the read-only token and git metadata); pushes to all-local remotes pass, so repositories' own tests run; `--attr-source <tree>` and `--config-env <name>` are skipped as separate-value global options; lib.sh and the real git are found without starting processes |
| `guard/lib.sh` | `agents/bump-it/local/guard/lib.sh` | adapted | messages say "agent guard" (secure-it and bump-it share these); "the handler" is "the tool"; `real_bin` sets `real` without a subshell and skips the guard's own shim by inode |
| `scripts/pack.mjs` | — | new | — |
| `src/errors.ts` | `core/runtime/src/errors.ts` | copied | only the base `RuntimeError` and the entry-point errors every host shares, plus `CodingAgentExitError` (the incubator's own errors extend this `RuntimeError`, so `instanceof` keeps working); parameter properties written as fields |
| `src/github/github-client.ts` | `core/runtime/src/needs/github-client.ts` | copied | `GitHubApiError`'s parameter properties written as fields; the body and title caps exported; the required `headChecks` option, refused at runtime when missing or unknown: `check-runs-then-jobs` keeps the source's reads (the latest check runs, and the Actions jobs only on a Checks 403), `actions-jobs` reads only the Actions jobs (the tools' token has no Checks read); on the Actions path, a jobless run counts only when no newer run in its workflow/event group supersedes it, and each job keeps its steps |
| `src/guard-dir.ts` | — | new | — |
| `src/isolation.ts` | `core/runtime/src/runtime/run-local-cli.ts` (`localCodexOptions`, `SENSITIVE_HOME_PATHS`) | derived | inputs from the host's config instead of `AGENT_RUNTIME_*` variables (the incubator's `localCodexOptions` adapter reads them and calls `isolationPolicy`); the given commit identity, and none when there is none, instead of reading the developer's global one; the repository's release age, its trusted npm scopes exempt (`min-release-age-exclude`); deny the resolved login `auth.json` and its canonical path when present, including custom `CODEX_HOME`, and whatever is directly in the home with a name that starts with `.codex` or `.claude`; handles Codex login paths; an agent-neutral `IsolationPolicy` (login home made absolute) instead of `CodexRunnerOptions`, with an adapter per runner (`codexRunnerOptions`, `claudeCodeRunnerOptions`) that checks it (`assertValidPolicy`, exported for the tools' sandboxed commands) |
| `src/logger/console-logger.ts` | `core/runtime/src/logger/console-logger.ts` | copied | — |
| `src/logger/correlation.ts` | `core/runtime/src/logger/correlation.ts` | copied | — |
| `src/logger/redactor.ts` | `core/runtime/src/logger/redactor.ts` | copied | doc comments; helpers for its callers |
| `src/report/run-report.ts` | `core/runtime/src/runtime/run-report.ts` | copied | only the fields every host shares; the host names the run with `identified` (the tools' `tool` and `repo`, the incubator's `agent`) and adds its own fields with `extra` (the incubator's dispatch, delayed-message and self-publish counts), also on a signal through `reportOnTerminationSignals`' callback, and neither may replace a shared field; the command's `result` comes with its end; `startRunReport` owns a command's whole report (signal handling, the wrapper's marker at start or after the final line, lines written before the final one, `extra`'s or those lines' failures noted in `error`), and `finishRecord` gives the final record with its line; the final line's writes (`writeFinalLine`'s too, and the `start` marker's failure notice) hear and drop the 'error' a failed write's stream emits afterwards, so the process keeps its exit code |
| `src/secret-store.ts` | — | new | — |
| `src/skill/claude-code-runner.ts` | `core/runtime/src/skill/claude-code-runner.ts` | copied | a required `confinement`: `restricted` is the source's read-only runs (`--restricted`, the read tools only), `sandbox` adds write access inside Claude Code's sandbox (edits only in the working copies, git metadata, the working-copy `.git` pointer and denied paths out of reach, trust service reachable on write runs, no hooks, outward tools denied, no attribution); usage, cost and failure reasons from stream-json; the answer's schema in the prompt; the JVM proxy shim; proxy credentials scrubbed; a relocated `CLAUDE_CONFIG_DIR` refused; `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` unset; a failing exit stays a `CodingAgentExitError`, with what the CLI reported first |
| `src/skill/claude-code-settings.ts` | `core/runtime/src/skill/claude-code-runner.ts` | derived | the runner's inline settings, in their own file |
| `src/skill/claude-code-stream.ts` | — | new | — |
| `src/skill/codex-command-env.ts` | `core/runtime/src/skill/codex-command-env.ts` | copied | the commands' `HOME` is set by value |
| `src/skill/codex-login.ts` | `core/runtime/src/skill/codex-login.ts` | copied | local login recovery and isolation changes |
| `src/skill/codex-model.ts` | `core/runtime/src/skill/codex-model.ts` | copied | — |
| `src/skill/codex-permissions.ts` | `core/runtime/src/skill/codex-permissions.ts` | copied | `Access` from `types/access.ts` instead of the agent descriptor; working-copy `.git` pointer files read-only; a denied path with a glob character refused; the path checks both runners make are in `runner-isolation.ts` |
| `src/skill/codex-prompt.ts` | — | new | replaces the source's `slash-command-prompt.ts`, whose `/<skill>` Codex reads as plain text |
| `src/skill/codex-quota-baseline.ts` | `core/runtime/src/skill/codex-quota-baseline.ts` | copied | starts the server with `runInGroup` |
| `src/skill/codex-rollouts.ts` | `core/runtime/src/skill/codex-rollouts.ts` | copied | — |
| `src/skill/codex-runner.ts` | `core/runtime/src/skill/codex-runner.ts` | copied | the access comment says write agents can't write git metadata (they never could here); what the Claude Code runner shares is in `runner-isolation.ts`; the prompt comes from `codex-prompt.ts` and goes on stdin; the developer's skills (an empty `HOME` for the CLI) and Codex's bundled ones left out |
| `src/skill/codex-usage-meter.ts` | `core/runtime/src/skill/codex-usage-meter.ts` | copied | — |
| `src/skill/fake-runner.ts` | `core/runtime/src/skill/fake-runner.ts` | copied | doc comments |
| `src/skill/input-render.ts` | `core/runtime/src/skill/input-render.ts` | copied | — |
| `src/skill/output-parse.ts` | `core/runtime/src/skill/output-parse.ts` | copied | — |
| `src/skill/proxy-credentials.ts` | — | new | — |
| `src/skill/run-skill.ts` | `core/runtime/src/skill/run-skill.ts` | copied | the agent descriptor, `needs` and the target-credentials resolver are replaced by `SkillContext` (the tool's entrypoints and support skills) and `SkillCall` (coding agent, model, effort, access and the credential env, all from the tool's config); the credentials may instead be a resolver, called once per call where the source resolved them (after the call's checks and finding its runner, before its usage is started), whose failure is logged by the error's class only and is the call's, with nothing started or recorded, and whose `null` means no credentials |
| `src/skill/runner-isolation.ts` | `core/runtime/src/skill/codex-runner.ts`, `core/runtime/src/skill/codex-permissions.ts` | derived | what both runners check and set up, with errors naming the runner that failed |
| `src/skill/runner.ts` | `core/runtime/src/skill/runner.ts` | copied | `Access` from `types/access.ts` instead of the agent descriptor |
| `src/skill/schema-subset.ts` | `core/runtime/src/skill/schema-subset.ts` at `17883e3` | copied | — |
| `src/skill/skill-loader.ts` | `core/runtime/src/skill/skill-loader.ts` | copied | spaces and blank lines accepted before the frontmatter, when it has a field a skill's frontmatter has |
| `src/skill/skill.ts` | `core/runtime/src/skill/skill.ts` | copied | — |
| `src/skill/spawn-capture.ts` | `core/runtime/src/skill/spawn-capture.ts` | copied | an optional per-line stdout callback, decoded across chunks, each line bounded; optional stdin text; `runInGroup` replaces `forwardTerminationSignals`, listening from before the spawn until the run settles; a nonzero exit rejects with a `CodingAgentExitError` that says stderr's last line first; proxy credentials scrubbed from stderr; changes to its diagnostic output |
| `src/skill/stage-skills.ts` | `core/runtime/src/skill/stage-skills.ts` | copied | Comments no longer mention the seat-mode installer |
| `src/skill/synthesize-fixture.ts` | `core/runtime/src/skill/synthesize-fixture.ts` at `17883e3` | copied | — |
| `src/skill/tail.ts` | `core/runtime/src/skill/tail.ts` | copied | — |
| `src/skill/validate-compat.ts` | `core/runtime/src/skill/validate-compat.ts` at `17883e3` | adapted | the coding agent, entrypoints and support skills come as arguments instead of the agent descriptor, still apart (an entrypoint loads with its schemas required, a support skill only loads); the issues, in the same categories, come as a `SkillCompatibilityError` instead of a `DescriptorValidationError` |
| `src/skill/validator.ts` | `core/runtime/src/skill/validator.ts` | copied | — |
| `src/skill/wc-mount.ts` | `core/runtime/src/skill/wc-mount.ts` | copied | — |
| `src/types/access.ts` | — | new | — |
| `src/types/clients.ts` | `core/runtime/src/types/clients.ts` | copied | only the GitHub client's types; a job's steps |
| `src/types/effort.ts` | `core/runtime/src/types/execution-override.ts` at `17883e3` | derived | only `Effort` and `EFFORTS`; `ExecutionOverride` stays in the incubator |
| `src/types/logger.ts` | `core/runtime/src/types/logger.ts` | copied | doc comments |
| `src/types/repo-source.ts` | — | new | — |
| `src/types/working-copy.ts` | `core/runtime/src/types/working-copy.ts` | copied | the `remote-merging` start and its `conflicted` result; `PublishBranchArgs.beforePush` |
| `src/usage/api-cost.ts` | `core/runtime/src/usage/api-cost.ts` | copied | — |
| `src/usage/model-prices.ts` | `core/runtime/src/usage/model-prices.ts` | copied | — |
| `src/usage/quota.ts` | `core/runtime/src/usage/quota.ts` | copied | doc comments |
| `src/usage/skill-usage-record.ts` | `core/runtime/src/usage/skill-usage-record.ts` | copied | carries `providerCostUsd` |
| `src/usage/skill-usage.ts` | `core/runtime/src/usage/skill-usage.ts` | copied | `providerCostUsd`, the coding agent's own list-price estimate when it reports one |
| `src/usage/usage-totals.ts` | `core/runtime/src/usage/usage-totals.ts` | copied | — |
| `src/working-copy/git-clone-auth.ts` | `core/runtime/src/working-copy/git-clone-auth.ts` | copied | `gitCloneAuth(token, host)` replaces `resolveGitCloneAuth(needs, env)`; the tool passes its token; `gitCallAuth` gives git the token through a pipe |
| `src/working-copy/in-memory-workspace.ts` | `core/runtime/src/working-copy/in-memory-workspace.ts` | copied | `RepoSource` instead of catalog-it's `Project`; `remote-merging` (a scheduled conflict lists package-lock.json); calls `beforePush`; `remoteHead`; a test double the tools' tests use |
| `src/working-copy/git-failure.ts` | — | new | — (the incubator copied it to `core/runtime/src/working-copy/git-failure.ts`) |
| `src/working-copy/local-git-workspace.ts` | `core/runtime/src/working-copy/local-git-workspace.ts` | copied | `RepoSource` instead of catalog-it's `Project`, its id checked before the workspace touches any directory; the `remote-merging` start (a conflicting merge left in progress) and publishing that merge once resolved; `beforePush`, called with the commit before it's pushed; replace refs disabled; stale remote-tracking refs that conflict with a fetched or pushed branch's path are deleted first; a failed git call's error quotes its stderr (bounded, credentials masked) instead of inheriting or dropping it; `remoteHead`; a new branch is pushed only if nobody took its name meanwhile |
| `src/working-copy/workspace.ts` | `core/runtime/src/working-copy/workspace.ts` | copied | `RepoSource` instead of catalog-it's `Project`; `remoteHead` |
| `test/api-cost.test.ts` | `core/runtime/test/unit/api-cost.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/claude-code-runner.test.ts` | `core/runtime/test/unit/claude-code-runner.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; stub binaries speak stream-json; both confinements, write access, usage and failure reasons covered; the timeout cleanup test waits 1000 ms, not 200, so its stub can start; the Haiku window tests reuse one stub; removing the session's saved outputs covered |
| `test/claude-code-stream.test.ts` | — | new | — |
| `test/codex-model.test.ts` | `core/runtime/test/unit/codex-model.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/codex-permissions.test.ts` | `core/runtime/test/unit/codex-permissions.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; the read-only fixture separates the `.git` pointer (`gitEntries`) from the metadata directory (`gitDirs`) and checks omission of the pointer only; `isInsidePath` comes from `runner-isolation.ts`, and the `assertOutsideDenied` cases are in `runner-isolation.test.ts` |
| `test/codex-rollouts.test.ts` | `core/runtime/test/unit/codex-rollouts.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`, its fixtures from `./fixtures/` |
| `test/codex-runner-access.test.ts` | `core/runtime/test/unit/codex-runner-access.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; working-copy `.git` pointer files expected read-only; the missing-working-copy error names the runner; the no-token test temporarily clears `GH_TOKEN`, `GIT_ASKPASS` and `GH_CONFIG_DIR`, matching the incubator at `17883e3` |
| `test/codex-runner-usage.test.ts` | `core/runtime/test/unit/codex-runner-usage.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`, its fixtures from `./fixtures/` |
| `test/codex-runner.test.ts` | `core/runtime/test/unit/codex-runner.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; covers the prompt and the CLI's `HOME` |
| `test/correlation-and-redaction.test.ts` | `core/runtime/test/unit/correlation-and-redaction.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; a secret that's part of another covered |
| `test/errors.test.ts` | — | new | — |
| `test/fixtures/codex-rollout.ts` | `core/runtime/test/fixtures/codex-rollout.ts` | copied | — |
| `test/fixtures/final-line-on-failing-stream.ts` | — | new | — |
| `test/fixtures/report-on-signal.ts` | — | new | — |
| `test/fixtures/signal-while-spawning.ts` | — | new | — |
| `test/fixtures/start-run-report-on-signal.ts` | — | new | — |
| `test/git-clone-auth.test.ts` | `core/runtime/test/unit/git-clone-auth.test.ts` | copied | `gitCloneAuth` tests replace the `resolveGitCloneAuth` ones; `gitCallAuth` tests replace the `cloneAuthArgs` ones; imports this package's modules from `../src/` instead of `../../src/` |
| `test/git-failure.test.ts` | — | new | — (the incubator copied it to `core/runtime/test/unit/git-failure.test.ts`) |
| `test/github-client.test.ts` | `core/runtime/test/unit/github-client.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`, the GitHub client from its module instead of the runtime's package barrel; both `headChecks` modes: Actions runs/jobs and commit statuses without Checks, including pagination, reruns, separate workflow/event groups, pending/jobless runs (with older jobless failures superseded by newer runs in the same group), skipped jobs and continue-on-error failures, and job steps; check runs, with the Actions-jobs fallback only on a Checks 403; the mode refused when missing or unknown; GraphQL errors rejected even when the response contains the requested PR state |
| `test/guard.test.ts` | `agents/bump-it/test/local-guard.test.ts` | adapted | the guards' directory, and their messages say "agent guard"; only pushes are checked, with separate-value global options, and against real git and repositories (`-c` rewrites of a remote's push URL included) |
| `test/input-render.test.ts` | `core/runtime/test/unit/input-render.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/in-memory-workspace.test.ts` | `core/runtime/test/unit/in-memory-workspace.test.ts` | copied | `RepoSource` instead of catalog-it's `Project`; imports this package's modules from `../src/` instead of `../../src/` |
| `test/isolation.test.ts` | — | new | — |
| `test/local-git-workspace.test.ts` | `core/runtime/test/unit/local-git-workspace.test.ts` | copied | `RepoSource` instead of catalog-it's `Project`; a new id-validation regression test; new `remote-merging` (markers refused, the resolved merge published), `beforePush`, stale-tracking-ref, git-stderr, missing-half, same-commit branch and token-visibility tests; imports this package's modules from `../src/` instead of `../../src/` |
| `test/model-prices.test.ts` | `core/runtime/test/unit/model-prices.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/output-parse.test.ts` | `core/runtime/test/unit/output-parse.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/packed-package.test.ts` | — | new | — |
| `test/quota.test.ts` | `core/runtime/test/unit/quota.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/runner-isolation.test.ts` | `core/runtime/test/unit/codex-permissions.test.ts` | derived | the denied-path cases, and that an error names its runner |
| `test/run-report.test.ts` | signal cases from `core/runtime/test/unit/run-local-cli.test.ts` | new | on a bare command instead of run-local; the tools' line pinned byte for byte; host identity and extras, on a normal end and on a signal; `startRunReport`'s end, signals, races, throwing callbacks, markers and listener cleanup; a real stream failing the final line's write |
| `test/run-skill.test.ts` | `core/runtime/test/unit/run-skill-usage.test.ts`, `run-skill-invocation.test.ts` | adapted | invocation and usage tests adapted to `SkillContext`/`SkillCall`; adds argument and credential forwarding and preflight checks, omits the descriptor-default and unchanged-model cases, and narrows resolved-model logging and usage-record assertions; lazy credentials: resolved once per call right before the runner, never for a call that fails before it, their resolver's error the call's, logged without its message and kept when the logger throws, `null` or `undefined` from it no credentials, its credentials handed on as the object form's; the usage record and the answer kept when the logger throws |
| `test/schema-subset.test.ts` | `core/runtime/test/unit/schema-subset.test.ts` at `17883e3` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/skill-loader.test.ts` | `core/runtime/test/unit/skill-loader.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; spaces and blank lines before the frontmatter, and the text that isn't taken for it, covered |
| `test/spawn-capture-env.test.ts` | `core/runtime/test/unit/spawn-capture-env.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; the per-line stdout callback (a throwing one too) and stdin covered; timeout tests synchronize startup and assert process state |
| `test/stage-skills.test.ts` | `core/runtime/test/unit/stage-skills.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/`; reinstalling into the same directory covered |
| `test/synthesize-fixture.test.ts` | `core/runtime/test/unit/synthesize-fixture.test.ts` at `17883e3` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/termination-signals.test.ts` | — | new | a signal around a spawn, before a timeout's kill, during a failed spawn, while waiting for a killed group, and a second one before the first's kill; listener cleanup |
| `test/usage-totals.test.ts` | `core/runtime/test/unit/usage-totals.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
| `test/validate-compat.test.ts` | `core/runtime/test/unit/validate-compat.test.ts` at `17883e3` | adapted | imports this package's modules from `../src/` instead of `../../src/`; the skills as arguments instead of a descriptor, and the `buildRuntime` cases left in the incubator; support skills, schema and load failures, and every issue reported |
| `test/wc-mount.test.ts` | `core/runtime/test/unit/wc-mount.test.ts` | copied | imports this package's modules from `../src/` instead of `../../src/` |
