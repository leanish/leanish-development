# The gate

**Your pull request answers for the vulnerabilities it adds, not for the ones it inherited.**

The gate reads what your repository installs: npm lockfiles, every external module Gradle resolves, and the actions in your workflows. Then it asks a different question at each moment:

| When | The question | It fails on |
| --- | --- | --- |
| Pull request (`compare`) | Does this change make things worse? | A vulnerability the change adds, known malware even if inherited, or a version it adds or changes that is too new with no reason the gate accepts, or whose origin or publisher doesn't check out |
| Default branch, on each push and every day (`scan`) | Is anything here known to be bad? | Every known vulnerability without a valid exception, and all known malware |

Two cases are softer, both only for a version that was already there, in the same place:

- **Only the package's own repository reports a problem,** malware included: it's a warning, because no reviewed source confirms it yet.
- **In npm and Gradle, reviewed sources report a vulnerability that only that repository calls malware:** it counts as that vulnerability, so an exception can cover it.

[How each source counts](reference.md#how-each-source-counts).

Both also check the repository's own rules, such as the minimum versions it forces, and fail on an incomplete inventory.

## Adopting the gate

Add this workflow, pinned to the full commit SHA of a [release](https://github.com/leanish/leanish-development/releases):

```yaml
# .github/workflows/supply-chain.yml
name: supply-chain

on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
  push:
    branches: [main] # your default branch
  schedule:
    - cron: "17 5 * * *" # an odd minute: GitHub delays or drops scheduled runs on the hour
  workflow_dispatch:

permissions:
  contents: read

jobs:
  supply-chain:
    uses: leanish/leanish-development/.github/workflows/supply-chain.yml@<full commit SHA> # <release tag>
    with:
      java-version: "25" # only for Gradle builds: the JDK yours needs
```

Then, in GitHub, **require both checks** on your default branch, with GitHub Actions as their source:

- `supply-chain / supply-chain`: is the change right?
- `supply-chain / cooldown`: has every version it adds or changes been public long enough, seven days by default? It can stay red while the first one is green, even for a security fix. The wait gives others time to catch a bad release. Packages you trust skip it.

Keep the dependency graph and Dependabot alerts on. If secure-it and bump-it open your update pull requests, turn off Dependabot's version and security updates. [All the settings and inputs](reference.md#how-the-workflow-runs).

## Before you rely on it

- **Nested projects need a line of configuration.** On its own, the gate finds only the `package-lock.json` and the Gradle build at the root.
- **It runs your Gradle build** to learn what it resolves, in a job with a read-only token. A malicious build could falsify that inventory.
- **A pull request from a fork runs the fork's own workflow.** Review its workflow and build changes, and check it yourself before you merge.
- **If it can't finish, it fails:** exit code `2`, not `1`. But **it can pass with gaps**, such as a package whose GitHub repository it can't read. Its report lists them. What it can't see at all is in [coverage gaps](../../docs/coverage-gaps.md).

## Make it yours

Three optional files, all in `.github/`:

| File | What you decide |
| --- | --- |
| [`supply-chain.json`](reference.md#configuration-githubsupply-chainjson) | What to read, how long to wait, whom to trust |
| [`supply-chain-exceptions.json`](reference.md#exceptions-githubsupply-chain-exceptionsjson) | What to accept for now: each exception has a reason and an expiry date. Malware can't have one, except that, in npm and Gradle, a full scan can apply a vulnerability exception when only the package's own repository calls it malware and completed checks of the reviewed sources report it as a vulnerability. A PR that adds the affected version, puts it in a new location or changes the package that ships it still fails |
| [`dependency-floors.json`](reference.md#floors-githubdependency-floorsjson) | The minimum versions you force, and why |

## Try it on your machine

From this repository, with Node 24 or newer, after `npm ci --ignore-scripts`, with [OSV-Scanner](https://github.com/google/osv-scanner) 2 on your `PATH` and a `GITHUB_TOKEN`:

```bash
node core/gate/src/cli.ts scan --head worktree --repo ../my-repo
```

If the gate finds a Gradle build there, it runs it on your machine, with no sandbox. Only do it with code you trust.

## Go deeper

The [reference](reference.md) has every rule: [what a finding is](reference.md#what-a-finding-is), [release age, source and identity](reference.md#release-age-source-and-identity-npm), [young security fixes](reference.md#a-young-security-fix-any-ecosystem), [the cooldown](reference.md#the-cooldown-young-versions-are-held-however-justified) and [how secure-it and bump-it pick versions](reference.md#picking-a-fix-candidates).
