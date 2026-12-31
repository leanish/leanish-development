# bump-it

**Fresh dependencies, without being the first to try them.**

bump-it picks the highest versions it can take: at least seven days old, by default, and with no new known vulnerability or malware. Then it checks the result and opens a draft pull request. You decide every merge.

## What you get

| Pull request | What's inside |
| --- | --- |
| **The routine** | The minor and patch updates it picked, the Gradle wrapper's included, and a refresh of npm's transitive dependencies, together |
| **One per major** | That upgrade and what it requires, with your code adapted, if it needs it, by a coding agent (Codex or Claude Code). Three new ones per run at most, by default |

It covers npm, Gradle and GitHub Actions.

**Code picks the versions; the agent does the edits that need judgment.** The tool writes npm dependencies and lockfiles itself, and rejects any edit the agent makes to them. Nothing is published until the planned versions are in place, nothing unplanned was declared, and [the gate](../core/gate/README.md) passes.

## What it leaves alone

- **Your pins.** It never moves a dependency that Gradle reports as `strictly(...)`, on itself or on a constraint, in a configuration that declares it.
- **Your minimums.** The security and compatibility floors you recorded don't change.
- **Node's types** beyond the oldest Node major your repository says it supports.
- **Your commits.** If you push to one of its pull requests, that one is yours.

The npm scopes, Maven groups, Gradle plugin ID prefixes and action owners [you list as trusted](../core/gate/reference.md#configuration-githubsupply-chainjson) don't wait the seven days. That trust doesn't pass to their dependencies, unless they're on your list too.

## After it opens a pull request

Each review recomputes the update if the base moved, and marks the pull request ready when CI is green. If CI fails on a major, the agent gets up to two tries. If it still fails, bump-it closes it. If CI fails on the routine, bump-it only reports it, and the pull request stays open. If the gate passes and only its cooldown holds the pull request, bump-it waits.

## Run it

> **There's no dry run.** `run` and `review` open, change and close real pull requests. Start with the [read-only preview](../docs/adopting-tools.md#first-look-candidate-preview).

```bash
core/tool-runtime/run.sh bump-it run acme/widget      # weekly: update
core/tool-runtime/run.sh bump-it review acme/widget   # every few hours: look after its pull requests
```

The easy way in is to open this repository in the Claude Code or Codex desktop app and ask it to "install bump-it".

- **It needs** a Mac with Apple silicon and [these tools](../docs/adopting-tools.md#prerequisites), and the Codex CLI even if Claude Code is your agent. Start with npm 11.17 or newer: some updates fail without it.
- **It uses two different GitHub tokens.** The agent only gets the read-only one.
- **It doesn't guess.** If it can't tell everything the repository installs, it stops. If it can't decide one update, the others go on.

## Go deeper

[Reference](reference.md): [what a run does](reference.md#run), [the Gradle wrapper](reference.md#gradle-wrapper) and [reviews](reference.md#review). Also: [how versions are picked](../core/gate/reference.md#picking-a-fix-candidates), [configuration](../docs/tool-configuration.md) and the [security model](../docs/security-model.md#secure-it-and-bump-it).
