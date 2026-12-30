# Adopting secure-it and bump-it

**The easy way, on a Mac:** clone this repository and ask Claude Code or the Codex app to "install bump-it", "install secure-it" or "add a repository". The [guided workflow](../core/setup/install.md) creates one app task per tool and GitHub owner, which reviews and then runs every repository you opted in, and asks before a real test run.

This page is the manual way, for who prefers to configure and operate the tools.

**What you're setting up.** Each tool runs on your machine and opens draft PRs; people merge them. It has two commands: `run` plans changes, and `review` goes back to its open PRs. secure-it also opens issues to track its findings.

> **There's no dry run.** Either command can push, and open, change or close a PR. Start with the [read-only preview](#first-look-candidate-preview).

**Before you start,** adopt [the CI gate](../core/gate/README.md#adopting-the-gate), with its scans of the default branch on every push and daily, which report new advisories between tool runs. Then read the [security model](security-model.md) and the [coverage gaps](coverage-gaps.md).

## Prerequisites

| You need | Why |
| --- | --- |
| **A Mac with Apple silicon** | The tools use the macOS Keychain and `lockf`, and pin an arm64 scanner |
| **Node 24 or newer**, npm and `gh` | |
| **git 2.42 or newer** | Resolving merge conflicts reads the `AUTO_MERGE` tree it records |
| **npm 11.17.0 or newer** | Trusted scopes, young security fixes and young versions already locked need its `min-release-age-exclude`. With an older npm, the update that needs it fails before publishing |
| **The Codex CLI**, whichever agent you choose | The tools run your repository's code under `codex sandbox`, which needs no login |
| **A coding agent's login**, for the user that runs the schedules | [Codex](#if-the-agent-is-codex) or [Claude Code](#if-the-agent-is-claude-code) |
| **For Gradle:** a suitable JDK and an executable `gradlew` in the repository | Builds run in the sandbox, with network access |
| **Network access** | GitHub, OSV, the registries you allow and, for wrapper updates, services.gradle.org |

### If the agent is Codex

The login has to be in a file: the tools reuse `auth.json` from `$CODEX_HOME` or `~/.codex`, and [can't reuse one kept only in the keyring](https://developers.openai.com/codex/auth/#credential-storage).

```bash
codex -c 'cli_auth_credentials_store="file"' login
test -f "${CODEX_HOME:-$HOME/.codex}/auth.json"
codex --version
codex debug models
```

Choose a model and an effort from that list; a family such as `sol` means the newest one in the CLI's catalog. Run from a normal macOS session, not inside another sandbox. Never copy credentials into a repository or a plist.

### If the agent is Claude Code

You need the `claude` CLI 2.1.312 or newer, logged in, with `CLAUDE_CONFIG_DIR` unset. That is the lowest version verified with the [compaction setting](../core/agent-runtime/reference.md) the tools use; an older one could ignore it silently. Runs share your plan's limits with your own use, and one that hits a limit fails and says so.

### Install the tools

Keep a checkout in a stable place, outside `/tmp`, on the release you reviewed:

```bash
git clone https://github.com/leanish/leanish-development.git "$HOME/dev/supply-chain"
cd "$HOME/dev/supply-chain"
# Check out the reviewed release or commit you intend to run.
npm ci --ignore-scripts
node --version
npm --version
```

The tools work in copies of their own, and never edit your checkouts. Update this one deliberately, and keep its path, because the schedules use it.

## Two fine-grained PATs per tool

Create a pair for each tool: one that writes, for the tool, and one that only reads, for the agent. They must have different values. (Both tools [can share one pair](tool-configuration.md).) Limit each to the repositories it needs, and set an expiry.

| Repository permission | Tool's write PAT | Agent's read PAT |
|---|---|---|
| Contents | Read and write | Read-only |
| Pull requests | Read and write | Read-only |
| Issues | Read and write (secure-it only) | No access |
| Workflows | Read and write | No access |
| Actions | Read-only | Read-only |
| Commit statuses | Read-only | Read-only |
| Metadata | Read-only (automatic) | Read-only (automatic) |
| Checks | **No access** | **No access** |

Leave every other permission unset. The owner of the write PAT must be able to push branches and open PRs, and an organization may have to approve it.

- **Workflows** lets the tool update action pins. It doesn't grant Actions write.
- **Actions and commit statuses** are how the tools read CI. A result that another app publishes only as a check isn't seen.
- **secure-it needs Issues, both the permission and the repository's feature** (Settings → General → Features). Without either, a run that has an issue to write fails its sync and executes nothing. On a public repository, a run with no issue to write in its sync goes on, so a missing permission can show up later.

**Never** export the write PAT in your shell, or put either value in `agent.yaml` or a plist. The [security model](security-model.md#secure-it-and-bump-it) says which process gets each one. The table follows [GitHub's permission reference](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens).

## Keychain and agent.yaml

**1. Add the secrets.** In Keychain Access, add one password item in your login keychain for each service. The item's name is the service, the account is your GitHub login, and the password is the secret. Using the app keeps them out of your shell history.

| Tool | Write PAT | Read PAT | Signing key |
|---|---|---|---|
| secure-it | `leanish-secure-it-write` | `leanish-secure-it-read` | `leanish-secure-it-signing` |
| bump-it | `leanish-bump-it-write` | `leanish-bump-it-read` | `leanish-bump-it-signing` |

**The signing key** is 64 lowercase hexadecimal characters, from `openssl rand -hex 32`. Make it once per tool, and use the same one on every machine that runs it. With a new key, the tool no longer recognizes what the old one signed: it leaves its open PRs alone, secure-it opens no issue until its open ones are closed, and earlier dismissals stop counting. With [`records: trusted-editors`](tool-configuration.md#agentyaml) there is no key, and the tools trust whoever can edit their PRs and issues.

**2. Copy the examples:**

```bash
mkdir -p "$HOME/.config/leanish/secure-it" "$HOME/.config/leanish/bump-it"
cp docs/examples/secure-it-agent.yaml "$HOME/.config/leanish/secure-it/agent.yaml"
cp docs/examples/bump-it-agent.yaml "$HOME/.config/leanish/bump-it/agent.yaml"
chmod 600 "$HOME/.config/leanish/secure-it/agent.yaml" "$HOME/.config/leanish/bump-it/agent.yaml"
```

**3. Edit them:** the repositories you opt in, the agent and its model, the commit identity, and in `readDeny` the private folders the agent mustn't read. [Every field](tool-configuration.md) has its own explanation. Leave the state and cache directories where they are, or at least the state outside `/tmp` and the cache.

**4. Authorize the keychain** in your own session before scheduling: the tools read each item with `security find-generic-password -s <service> -w`.

## First look: candidate preview

The preview shows which versions the rules would pick. It reads a commit, asks the registries and advisories, and writes JSON. It doesn't call a model, run repository code, push or open a PR.

Set `TARGET` to a clean checkout at the base commit, and use a read PAT:

```bash
cd "$HOME/dev/supply-chain"
TARGET="$HOME/dev/widget"
PREVIEW="$HOME/.local/share/leanish/candidate-preview"
mkdir -p "$PREVIEW"
OSV_SCANNER="$(core/gate/scripts/install-osv-scanner.sh "$PREVIEW/tools")"
GH_TOKEN="$(security find-generic-password -s leanish-secure-it-read -w)" \
  OSV_SCANNER="$OSV_SCANNER" node core/gate/src/cli.ts candidates \
  --rule security --repo "$TARGET" --head HEAD --out "$PREVIEW/security.json"
GH_TOKEN="$(security find-generic-password -s leanish-bump-it-read -w)" \
  OSV_SCANNER="$OSV_SCANNER" node core/gate/src/cli.ts candidates \
  --rule bump --repo "$TARGET" --head HEAD --out "$PREVIEW/bump.json"
```

**With Gradle,** add `--head-gradle "$PREVIEW/inventory/gradle-head.json"` to both, with the inventory of that exact commit from a successful gate run: `gh run download RUN_ID --repo acme/widget --name gradle-inventories --dir "$PREVIEW/inventory"`. A PR's run inventories its merge commit, not its head. Don't use `--head worktree` instead: it runs Gradle outside the tools' sandbox.

**Reading it:** look at `incomplete`, the blockers and the gaps, not only at the candidates. Exit code 2 means that it couldn't finish or couldn't decide a fix, so an empty list then doesn't mean clean.

**What it leaves out:** the final npm graph, peers that move together, floor removals, wrapper updates and the check of what an agent edits.

## First manual publication and review

Run one repository by hand before you schedule anything. **These commands are real:** they can open, update and close PRs and issues, and mark PRs ready. They never merge.

```bash
cd "$HOME/dev/supply-chain"
mkdir -p "$HOME/Library/Logs/leanish"
core/tool-runtime/run.sh secure-it run acme/widget \
  >"$HOME/Library/Logs/leanish/secure-it.widget.run.out.log" \
  2>"$HOME/Library/Logs/leanish/secure-it.widget.run.err.log"
core/tool-runtime/run.sh bump-it run acme/widget \
  >"$HOME/Library/Logs/leanish/bump-it.widget.run.out.log" \
  2>"$HOME/Library/Logs/leanish/bump-it.widget.run.err.log"
core/tool-runtime/run.sh secure-it review acme/widget
core/tool-runtime/run.sh bump-it review acme/widget
```

Then check the final report, the diff and CI. You can tell the tools' PRs by their label, `leanish:secure-it` or `leanish:bump-it`.

**A security fix without a PR may be waiting.** If it needs a version younger than the wait, it stays in its [issue](../secure-it/reference.md#issues-decide-what-runs) until the version ages or someone with write access [takes it early](../secure-it/reference.md#taking-a-fix-early-take-early).

## launchd: run and review

Copy these four examples to `~/Library/LaunchAgents`:

| Plist | Example schedule |
|---|---|
| [secure-it run](examples/leanish.secure-it.widget.run.plist) | Daily 07:17 |
| [secure-it review](examples/leanish.secure-it.widget.review.plist) | Every four hours |
| [bump-it run](examples/leanish.bump-it.widget.run.plist) | Monday 08:23 |
| [bump-it review](examples/leanish.bump-it.widget.review.plist) | Every four hours |

Then edit each copy:

- **Replace every** `/Users/YOUR_USER`, `acme/widget`, label, log name and PATH. launchd doesn't expand `~`, `$HOME` or shell commands.
- **PATH must find the same** Node, npm, Codex and `claude` that you tested by hand, with your version manager's real folder. Add `JAVA_HOME` if your JDK needs it.
- **Use a different label and log** for each repository, tool and command.

```bash
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/leanish"
cp docs/examples/leanish.*.widget.*.plist "$HOME/Library/LaunchAgents/"
# Edit those four copies before loading; shown for one, repeat for the others:
PLIST="$HOME/Library/LaunchAgents/leanish.secure-it.widget.run.plist"
plutil -lint "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl print "gui/$(id -u)/leanish.secure-it.widget.run"
# Explicitly trigger a live run, only when ready to publish:
launchctl kickstart "gui/$(id -u)/leanish.secure-it.widget.run"
# Stop/unload the schedule:
launchctl bootout "gui/$(id -u)" "$PLIST"
```

- **They run in your logged-in session,** in local time. A machine that sleeps or is offline misses runs, so the gate's daily scan stays in Actions.
- **They don't start when loaded or restart on failure,** to avoid an unexpected first run or a loop of retries.
- **Only one command per tool and repository runs at a time.** Another one exits with code 75; leave it to the next one.

## Logs and costs

The last JSON line of stderr says `msg: "run finished"`. Its `status` and `exitCode` are about the command, and `result` about each update or PR. **An exit code of 0 can still contain blocked, failed or deferred work,** so read `result`.

When the agent's CLI itself fails, such as for lack of credits or an expired login, the command doesn't start it again: work that needs it fails or waits for the next run, the rest goes on, and the command ends with exit code 1. `error` says why, and `result` is still there.

launchd doesn't rotate the logs, and they can contain details of the repository and the model's answers.

`skills` and `totals` have the model calls, their tokens and an estimate of what they would cost through the API, not a bill. What couldn't be measured is a lower bound or a gap, never a zero. Prices for OpenAI's Standard tier are built in; for Claude or other tiers, add a [price table](tool-configuration.md#optional-price-table).

**What uses the model:** every secure-it version fix, its removals of Gradle floors, bump-it's Gradle edits and the pins it can't write itself, and majors (except a new one that only moves the gate's own workflow). A review uses it only when catching up with the base branch or fixing failed CI needs the agent's edits. bump-it's other routines don't use it. Failed attempts count too. `maxNewMajorsPerRun` limits new majors, not spending.

## Troubleshooting real runs

| Symptom | Cause and action |
|---|---|
| `UND_ERR_CONNECT_TIMEOUT` or a reset connection | The tools already [retried](security-model.md#the-gate-itself) and stopped rather than guess. The message names the address. Run again later |
| OSV-Scanner refused because sandboxed commands can write its path | `dirs.state` is in `/tmp`, the cache or a checkout. Stop the schedules and move it to its default place. A symbolic link doesn't get around the check |
| Gradle: `fileHashes.lock (Operation not permitted)` | A reused daemon kept an earlier sandbox's permissions. The tools' own commands always pass `--no-daemon`, and the agent is asked to: keep it in any Gradle command of yours that they run, and don't tell your agents to drop it |
| npm: `notarget` for a young version already locked | Your npm is too old to exclude it from its own age rule. Check the version on **launchd's** PATH. Don't turn that rule off globally |
| A version drifts past its target, or a peer override does nothing | Older releases left this to the agent: upgrade. A nested peer placement that isn't supported is reported and not published |
| A major with peers is blocked (such as Vitest, its UI and coverage) | They'd need majors that move together, which the tools don't do. Migrate the set by hand, or wait for a compatible one |
| `the coding agent failed: …` | Its CLI couldn't work: a usage limit, no credits or an expired login, as the message says. Nothing unverified was published. Fix that or wait for the quota, and run again. An adaptation that started counts as one of the two |
| The agent answered cannot-apply | Nothing unverified was published, and `result` has its reason. An adaptation that started counts as one of the two |
| It works by hand and fails in launchd | Check the service names, the PAT's expiry and approval, the unlocked keychain, the plist's absolute PATH and HOME, and the agent's login. Don't put credentials in the plist |
| CI results unavailable or pending | Give the write PAT read access to Actions and commit statuses, and check that the workflow ran on the PR's latest commit |

Before merging a wrapper PR, check the generated files, the checksums and its CI. The [validation record](validation.md) has the evidence from real runs.
