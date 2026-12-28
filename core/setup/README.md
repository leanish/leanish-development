# setup

**Set up secure-it or bump-it on your Mac, one checked step at a time.**

You probably don't need these commands. Open this repository in the Claude Code or Codex desktop app and ask it to "install secure-it" or "install bump-it": it follows [the guided workflow](install.md) and asks you before each decision.

This page is for whoever runs the steps, person or agent.

## The steps

| Step | What it does |
| --- | --- |
| `doctor` | Checks your Mac, and says what's missing and how to get it |
| `release` | Installs the highest stable release, pinned to its commit |
| `configure` | Records which repositories you opt in. Your existing choices win |
| `enroll` | Gives you the token forms, filled in, and the commands that store the tokens in your Keychain |
| `verify-tokens` | Tests what it can of those tokens, read-only |
| `gate` | Opens the pull request that adds [the gate](../gate/README.md) |
| `test-run` | Runs the tool for real on one repository |
| `schedule`, `schedule-check` | Prepares the scheduled task, which you or your agent create in the desktop app, then compares it with what the app saved |

`batch` is what the scheduled task runs. `fixture-cleanup` and `fixture-repin` are for this project's own test repositories.

```bash
npm ci --ignore-scripts
node core/setup/src/cli.ts doctor
```

[Every command and flag](commands.md).

## What can change something outside your Mac

- **`batch` and `test-run` have no dry run.** They can open real issues and pull requests.
- **`gate` can open a pull request, and never merges it.** It changes the repository's settings only with `--confirm-settings`.
- **`fixture-cleanup` and `fixture-repin` only show their plan**, unless you add `--apply`. Then the first deletes the tools' branches, which closes their pull requests, and the second opens pull requests.

**You type the tokens, in your own Terminal.** An agent must never run the `enroll` commands, ask for a token or read one.

## You need

A Mac with Apple silicon, Node 24, npm 11.17, Git 2.42 and an authenticated `gh`, or newer versions. Also the Codex CLI 0.159 or newer, even if Claude Code is your agent: its sandbox runs your repositories' code. To adopt only the CI gate, Node 24 with npm, Git and an authenticated `gh` are enough; with a classic token, `gh` needs the `repo` and `workflow` scopes.

## Reading the results

Each check prints one line of JSON. Read both the lines and the exit code:

| Exit code | Meaning |
| --- | --- |
| `0` | Done, or already done |
| `1` | Blocked: the message says why |
| `2` | A person has to decide, or do something |
| `64` | Wrong arguments |

`batch` and `test-run` have [their own format](commands.md#batch-results).
