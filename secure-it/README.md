# secure-it

**A vulnerable package four levels down? secure-it looks for the smallest fix your rules allow, checks it, and opens a draft pull request.**

It fixes what [the gate](../core/gate/README.md) finds in npm, Gradle and GitHub Actions, even what an exception lets pass. You decide every merge.

## What happens to a finding

| The fix is | secure-it |
| --- | --- |
| Ready | Opens a draft pull request. Small fixes travel together; each package that needs a major version gets its own |
| Too new (under seven days, by default) | Waits, in an issue that says when it can go ahead |
| Impossible, or blocked by a version you pinned | Explains why in an issue |
| Not confirmed: only the package's own repository reports the problem | Tells you in an issue, and waits for a reviewed source. Malware doesn't wait for one |

If there's malware, it goes first: no other fix runs while it remains. secure-it also proposes removing the security overrides and floors you no longer need.

## Why you can trust the pull request

- **Code picks the version.** The coding agent (Codex or Claude Code) edits only what needs judgment. The tool writes npm dependencies and lockfiles itself, and rejects any edit the agent makes to them.
- **It's checked before you see it.** The gate must pass, and every fix it publishes must land and clear the advisories it set out to fix. If a batch leaves a fix out, the run's report says so, and usually the pull request too.
- **It's looked after.** Reviews keep it up to date with its base, and mark it ready when CI is green and no version is too new. If CI fails on a fix, the agent gets up to two tries. If it still fails, the next review that sees it closes the pull request. When it fails on one that only removes floors, secure-it reports it and leaves it open.

## You have the last word

| You want to | Do this |
| --- | --- |
| Drop a finding | Close its issue. That **dismisses every finding in it**. If a pull request is open, close it too |
| Try a young fix now | With write access, comment `take-early: <reason>` on its issue, then add the `take-early` label yourself. The next run tries it. Its pull request stays a draft while those versions are too new |
| Finish the change yourself | Push to the pull request: secure-it leaves it to you |

An exception in the gate doesn't stop secure-it. Closing the issue does, unless a fix also covers something you didn't dismiss. [How issues work](reference.md#issues-decide-what-runs).

## Run it

> **There's no dry run.** `run` and `review` open, change and close real issues and pull requests. Start with the [read-only preview](../docs/adopting-tools.md#first-look-candidate-preview).

```bash
core/tool-runtime/run.sh secure-it run acme/widget      # daily: find and fix
core/tool-runtime/run.sh secure-it review acme/widget   # every few hours: look after its pull requests
```

The easy way in is to open this repository in the Claude Code or Codex desktop app and ask it to "install secure-it".

- **It needs** a Mac with Apple silicon and [these tools](../docs/adopting-tools.md#prerequisites), and the Codex CLI even if Claude Code is your agent.
- **It uses two different GitHub tokens.** The agent only gets the read-only one.
- **It doesn't guess.** If it can't tell everything the repository installs, it stops and changes nothing. An advisory source it can't read stops it too, or shows up as a gap in its report.

## Go deeper

[Reference](reference.md): [what a run does](reference.md#what-a-run-does), [reviews](reference.md#what-a-review-does), [dismissing](reference.md#dismissing-findings), [taking a fix early](reference.md#taking-a-fix-early-take-early) and [removing floors](reference.md#removing-redundant-security-floors). Also: [configuration](../docs/tool-configuration.md) and the [security model](../docs/security-model.md#secure-it-and-bump-it).
