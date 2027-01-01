# Setup commands

Every command, flag and result. New here? Start with the [README](README.md).

These are the fixed steps of installing bump-it and secure-it. They never ask questions: the [guided workflow](install.md) holds the conversation. They need Node 24 or later and `npm ci --ignore-scripts` in the repository root.

| Command | What it does | Changes |
| --- | --- | --- |
| [`doctor`](#doctor) | Checks the machine and the coding agent | Nothing |
| [`release`](#release) | Installs a verified release of the tools | `~/.local/share/leanish/releases` |
| [`configure`](#configure) | Names the repositories a tool may work on | Your `agent.yaml` |
| [`enroll`](#enroll) | Prints how to create and store the tokens | Nothing |
| [`verify-tokens`](#verify-tokens) | Checks what the stored tokens can read | Nothing |
| [`gate`](#gate) | Opens the PR that adopts the gate | A PR. Repository settings, only with `--confirm-settings` |
| [`batch`](#batch) and [`test-run`](#test-run) | Run the tool for real | **Real PRs: there's no dry run** |
| [`schedule`](#local-app-schedules) and [`schedule-check`](#local-app-schedules) | Describe the scheduled task, and compare it with what the app shows | The task's folder |
| [`fixture-cleanup`](#fixture-repositories) and [`fixture-repin`](#fixture-repositories) | Maintain the test repositories | Those, only with `--apply` |

```sh
node core/setup/src/cli.ts doctor
node core/setup/src/cli.ts doctor --agent claude-code --java 25
node core/setup/src/cli.ts release
node core/setup/src/cli.ts release --candidate v0.7.0-rc.1
```

## Results

Stdout is JSONL, one result per check:

```json
{"schemaVersion":1,"command":"doctor","step":"agent","status":"already-done","message":"Use codex","data":{"agent":"codex","version":"0.180.0","appPath":"/Applications/Codex.app","agents":[{"agent":"codex","desktop":true,"appPath":"/Applications/Codex.app","cli":true,"version":"0.180.0","login":true}]}}
```

| Status | Meaning | Exit code |
| --- | --- | --- |
| `changed`, `already-done` | It did the work, or verified it was done | 0 |
| `blocked` | Something is missing, failed or isn't safe | 1 |
| `needs-confirmation` | A person must choose | 2 |
| `blocked`, on the arguments | Invalid usage | 64 |

Check both the exit code and the rows; a blocked row wins over a pending choice. An agent that isn't available doesn't block when another one is, but the Codex CLI is always needed.

- **Nothing secret comes out:** the output of child processes and credential values are never returned.
- **Children run without a shell,** with a short list of environment variables. Git ignores your global and system configuration, with the hooks it sets, and your credential helpers. Only `gh` also gets `GH_TOKEN`, `GITHUB_TOKEN`, `GH_HOST` and `GH_ENTERPRISE_TOKEN`, except when `doctor` checks your stored login and when it looks up releases: sign in with `gh auth login` for that.
- **Flags:** only `configure --repo` can be repeated.
- **`--release`** takes a stable `vX.Y.Z` or an installed candidate `vX.Y.Z-rc.N`; `fixture-repin`, only a stable one.

## `doctor`

`doctor [--agent codex|claude-code] [--java <major>]`

| Checks | Needs |
| --- | --- |
| Machine | macOS on Apple Silicon, `lockf` and `security` |
| Tools | Node 24, npm 11.17 and git 2.42, or later; `gh` signed in with `gh auth login`, because `release` ignores `GH_TOKEN` and `GITHUB_TOKEN`; if they're set, they have to work too, because `gate` uses them |
| Codex CLI, always | 0.159 or later, and a working sandbox, tested with `/usr/bin/true` |
| Codex as the agent | A login stored in a file under `CODEX_HOME` or `~/.codex` |
| Claude Code as the agent | CLI 2.1.312 or later, signed in, and `CLAUDE_CONFIG_DIR` unset |
| The agent's desktop app | Directly under `/Applications` or `~/Applications`, recognized by its bundle id, not its name |
| `--java <major>` | `java` and `javac` of exactly that version: those of `JAVA_HOME` if it isn't empty, else the `PATH`'s. A `JAVA_HOME` with another version, or without both files, blocks, as Gradle would use it |

With one usable agent, it picks it; with two, pass `--agent`. A blocked check says what to install or repair, and `doctor` never does it for you. It reads only whether a login exists, never its contents. It doesn't check that the app can run scheduled tasks.

## `release`

It installs the highest stable release of `leanish/leanish-development`, by version and not by date, at `~/.local/share/leanish/releases/<tag>`, with `npm ci --ignore-scripts`. Older ones stay there, so you can go back. Nothing upgrades by itself: each call installs the latest.

**What it verifies.** GitHub must mark the release immutable; if the highest one isn't, it blocks instead of taking an older one. The tag's commit is compared before checkout and before npm. A receipt under `.git/` records a finished install, and reusing one checks its commit, tag, cleanliness and receipt again. It refuses a checkout with another commit, a branch, a symlink or changes, and never repairs it. If only the dependencies or the receipt are missing, it runs npm again.

**`--candidate vX.Y.Z-rc.N`** installs that prerelease, to try it before its release. It's verified the same way, never picked automatically, and runs only on [fixture repositories](#fixture-repositories).

**Guided setup needs v0.7.0 or later,** which ships `core/setup/run.sh`. An older release is `blocked`, but stays installed for [manual use](../../docs/adopting-tools.md).

**If an install was killed,** its lock (`releases/.setup-lock`) stays. Check that no installer is running before you remove it by hand. The next install then clears the leftovers it can prove are its own.

## `configure`

`configure <tool> --owner <owner> --repo <owner/repo> [--repo ...]`

It adds the repositories to `~/.config/leanish/installations/<owner>/<tool>/agent.yaml`. A new installation also needs `--agent codex|claude-code --name <commit-name> --email <commit-email>`, and takes `--model` and `--effort`.

- **What you already have wins** over the flags, comments included. Running it again only adds repositories.
- **Each owner is separate:** its own state, cache and Keychain services, `leanish-<tool>-<owner>-write` and `-read`.
- **It's validated with the tools' own parser** before an atomic write with mode 0600. Symlinks, another owner's repositories and concurrent edits are refused. A lock left by a process that no longer exists is taken over.
- **A restored config** works the same way, but needs new Keychain items.

## `enroll`

`enroll <tool> --owner <owner> --login <github-login>`

It returns the exact permissions and, for each of the two tokens:

- `tokenUrl`, GitHub's [pre-filled token form](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#pre-filling-fine-grained-personal-access-token-details-using-url-parameters): name, owner, permissions and a 90-day expiry. **You choose the repositories**, only the ones you opted in, because GitHub can't pre-select them.
- the command that stores it, which asks for the value privately and also updates an old one:

  ```sh
  security add-generic-password -U -s '<service>' -a '<login>' -w
  ```

With signed records, the default, `signingKey` adds a command that generates the signing key on the clipboard and one that stores it. That one has no `-U`, because a new key wouldn't recognize what the old one signed. Clear the clipboard afterwards.

**The person runs these in their own Terminal.** The agent never runs them, sees a token or puts one in arguments, files, history or logs. `enroll` never reads Keychain.

## `verify-tokens`

`verify-tokens <tool> --owner <owner>`

It reads the stored items inside its own process, and makes only read requests to GitHub.

| Result | Meaning |
| --- | --- |
| `pass` | It read something private with that permission |
| `fail` | A required read was denied, the tokens are empty or identical, or the signing key is missing or malformed. Exits 1 |
| `unverified` | It can't be proven by reading (write permissions, levels that should be `none`, public repositories), or the read got no clear answer, such as a timeout or a 500. It doesn't block |

**So a pass doesn't prove the write permissions.** `data.unverified` lists what's left. A real run, with your explicit yes, proves the permissions it uses; that the token has no others, only its settings page shows.

## `gate`

`gate --repo <owner/repo> --release <tag> [--java <major>] [--confirm-settings]`

It verifies the installed release offline and opens, or updates, a PR that adopts the gate, pinned as `uses: leanish/leanish-development/.github/workflows/supply-chain.yml@<full-sha> # <tag>`. It never merges, and **the gate doesn't run on the default branch until you merge it** (`pendingMerge`). [Adopting the gate](../gate/README.md#adopting-the-gate) explains the result.

**The PR.** In an existing gate workflow, setup updates the gate pin and its tag comment, sets top-level `permissions` to `contents: read`, and updates `java-version` if you pass `--java`. It preserves other inputs, adds missing trigger events, and converts a single trigger name or a list of names to a mapping. It refuses unrelated workflows or files, a PR that changed hands and a branch that moved. A branch without a PR is reused only if GitHub's comparison proves that every commit is yours, has one parent and touches only adoption files. Every external action of the release's workflow must be pinned to a full SHA.

**It uses your own `gh` login**, not the tools' tokens. A classic token needs the `repo` and `workflow` scopes; otherwise it blocks and gives you `gh auth refresh -h github.com -s workflow`.

**Settings.** Without `--confirm-settings`, it only lists the changes it proposes. With it:

- turns Actions on, and adds the pinned actions to the allowed list without removing any;
- turns on the dependency graph and Dependabot alerts, turns off Dependabot's security PRs, and proposes in the PR a limit of zero for its version PRs;
- adds a ruleset on the default branch that requires `supply-chain / supply-chain` and `supply-chain / cooldown` from GitHub Actions, without bypasses. Your other protections stay.

If you aren't an admin, you get a request ready to send to one; without push access, the workflow's content. A private repository whose plan doesn't allow rulesets reports **gate running, not enforced**, which is true once you merge it and it runs. The PR's result comes first, and each setting has its own row, so a failure there never hides the PR.

## `batch`

`batch <tool> --owner <owner> --release <tag> [--repo <owner/repo>]`

It verifies the installed release, reads your config, checks the scanner once and then, for each repository, runs `review` and `run`, eight repositories at a time. A failed review doesn't skip the run, and one repository's failure doesn't affect the others. The tools' own locks still apply, across installations too. `core/setup/run.sh <tool> --owner ... --release ...` does the same.

**It may publish real PRs, and there's no dry run,** so the agent must have the person's explicit yes. It never reads Keychain or the tokens, and removes any token from the children's environment.

## `test-run`

`test-run <tool> --owner <owner> --release <tag> --repo <owner/repo>`

It's `batch` on one opted-in repository, and may also publish real PRs. It doesn't prove that the desktop app can run the task unattended.

## Batch results

Each command gives one JSON line:

| Field | Meaning |
| --- | --- |
| `schemaVersion`, `tool`, `owner`, `repo`, `action` | What ran: `review` or `run` |
| `outcome`, `exitCode` | `completed` or `error`, and the command's exit code. Look at both: a run can exit 0 and still have errors |
| `errors`, `notes`, `prs` | How many errors and notes, and the PRs' URLs |
| `gaps` | How many advisory sources couldn't be checked |
| `attention` | `{pr, outcome}` for what a person should hear about |
| `attentionOmitted` | How many more there were, past 100 per command or 500 in the summary. Above 0, the report can't say all is ok |
| `estimatedApiCostUsd` | An estimate at API prices, or null |

`attention` holds only these outcomes: `closed` (after failing CI), `adaptation-unchanged` (the agent tried, and nothing new was published), `ci-unadaptable` (CI failed and the tool has nothing to adapt, so it tried nothing), `left-alone` (the tool didn't touch the PR; see the tool's result or the batch log for the reason), `no-checks` and `held`, which just mean waiting, and `ready-missing-required`: marked ready before a required check reported, which needs a person if that check never starts.

The last line is `action: "summary"`: the commands, failures, gaps, PRs and attention, and `completed` or `partial-failure`. A missing report, or a repository locked by another run, counts as a failure. A batch that couldn't start has the outcome `error`, and names the `phase` (`configuration`, `release`, `repository-selection`, `candidate-scope` or `scanner`) and a fixed reason. It exits 0 when complete and 1 otherwise.

**Why something failed is in your log,** `<dirs.state>/logs/batch-YYYY-MM-DD.jsonl`: everything the tools printed, line by line. The scheduled agent sees neither the log nor its path, only `logFailed: true` if it couldn't be written, which never stops a batch. Only your user can read it, it masks nothing, lines are cut at 100,000 characters, and, when opening the log, the batch tries to remove daily log files from before the last 30 calendar days, including today in that count.

## Local app schedules

`schedule <tool> --owner <owner> --release <tag> --agent codex|claude-code [--time HH:MM] [--day mon|...|sun]`

It describes the task to create in the agent's desktop app, and leaves creating it to the app's own scheduling tool or to you. It exits 2, with one `needs-confirmation` row whose `data` has:

| Field | Meaning |
| --- | --- |
| `taskId`, `title` | `leanish-<tool>-<owner>` |
| `cron`, `timeZone` | Local time |
| `folder` | The task's own folder, `~/.local/share/leanish/tasks/<taskId>`. Never the release's, because a task can write in its folder |
| `command`, `prompt` | Exactly what to run and to say |
| `commandRule` | The rule that lets the app run that one command: its `file`, its text (`entry`) and what it `replaces`. In Claude's settings, that's the same rule for other releases; Codex's file has only this rule, so it's overwritten |
| `control`, `permissions`, `unattended`, `documentation` | Where to do it in the app, and what to know |

**Defaults:** bump-it on Wednesdays at 10:17, secure-it every day at 09:17. Change them with `--time` and, for bump-it only, `--day`. They aren't saved, so pass the same ones to `schedule-check`. If you run several owners, give them different times: they share your 5,000 GitHub requests an hour and your agent's plan.

**Keep one enabled task per tool and owner**, in local mode and without a worktree. Never create it by writing the app's files.

| | Claude | Codex |
| --- | --- | --- |
| Where | Code tab, Routines, New routine, Local ([docs](https://code.claude.com/docs/en/desktop-scheduled-tasks)) | Automations, as a local project task ([docs](https://developers.openai.com/codex/app/automations)) |
| Rule | A `Bash(...)` allow rule in `~/.claude/settings.json` | `~/.codex/rules/leanish-<tool>-<owner>.rules`, or under `$CODEX_HOME`. Codex loads it on restart |

The rule lets only the launcher run outside the app's sandbox, because macOS sandboxes don't nest and the tools sandbox repository code themselves. Both apps need the Mac awake and the app open, and an organization's policy can forbid unattended approvals.

**The folder is private:** created with mode 700, under real directories that only you can write. It can't overlap the release, the config, the state, the cache or the price table. Otherwise `schedule` blocks and changes nothing.

### `schedule-check`

`schedule-check <tool> --owner <owner> --release <tag> --agent <agent> [--time HH:MM] [--day ...] --task-file <json>`

It compares what the app shows with what `schedule` described. Save what you observe, and only that, outside the app's own folders:

```json
{"id":"leanish-bump-it-example","cron":"17 10 * * 3","enabled":true,"prompt":"<exact observed prompt>","folder":"<observed task folder>","timeZone":"local"}
```

| Field | How it's compared |
| --- | --- |
| `id` | Exactly. If the app uses its own ids, add the observed `title` |
| `cron` or `schedule` | Five fields, or a daily or weekly RRULE (`RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=17`). Any other constraint blocks |
| `enabled` | Must be true |
| `prompt` | Exactly, except for whitespace at the end |
| `folder` | By its real path. Claude may leave it out, because it stores none |
| `timeZone` | `local` or the generated zone. Without it, local |

A match is `already-done`. A mismatch is `blocked`, and `data.differences` names the fields without their values. If Codex returns no fields, it blocks: the person's own look at the automation is then the evidence, and the readback is reported as unverified. A match doesn't prove that the app has permission, nor that a run ever fired.

## Fixture repositories

Two commands maintain the owner's test repositories, whose old or vulnerable dependencies are there on purpose. Both take the fixture configs of the two tools, which must list the same repositories and branches, named `<owner>/leanish-development_TEST_<case>` or `<owner>/leanish-development_<tool>_TEST_<case>`. Anything else blocks before any request. A repository that was renamed or transferred blocks before anything is written to it, and the others still run.

**They only show what they would do, unless you pass `--apply`.** `--repo` limits them to one. They use your `gh` login, stop at GitHub's rate limit listing what's left, and end with a `summary` row. Running one again starts from what GitHub has.

`fixture-cleanup --bump-it-config <path> --secure-it-config <path> [--repo <owner/repo>] [--apply]`

Run it before testing a candidate, with the tools idle. It deletes every `bump-it/…` and `secure-it/…` branch, which closes their PRs, but never the configured branch. It goes in groups of 25, each branch only if it hasn't moved since it was listed. GitHub applies a group whole or not at all, so one branch it always refuses, such as a protected one, blocks its group until you delete it by hand.

`fixture-repin --bump-it-config <path> --secure-it-config <path> --release <tag> [--repo <owner/repo>] [--apply]`

Run it after a stable release, which must be the highest one. In each `.github/workflows/supply-chain.yml`, it changes only the gate's pin and its `# <tag>` comment, on the branch `fixture-repin/<tag>`, and opens a PR. It never merges. It blocks on a workflow that doesn't call the gate or writes the `uses:` in an unusual way (escaped, aliased, another comment after it), and on a branch of that name with anything else in it.

## Tests

`npm run check --workspace @leanish/setup` runs the type check and the tests. GitHub, the agents, the logins and the sandbox are simulated, and releases are tested with real temporary Git repositories. Desktop apps, Keychain, live permissions and a batch that publishes still need the person's machine.
