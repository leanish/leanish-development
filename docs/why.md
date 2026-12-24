# Why this, and not just Dependabot, OSV-Scanner or Renovate

Those tools are good, and this repository uses two of them: [OSV-Scanner](https://github.com/google/osv-scanner) finds the advisories, and Dependabot's alerts stay on as a second source. This exists for what they don't do.

## What the gate adds

- **A PR isn't blamed for vulnerabilities it didn't bring.** Base and head are judged against the same advisory snapshot. An upgrade that fixes A while B still affects the new version passes, a new advisory on something both sides share is a warning. Only what the PR brings fails, and known malware.
  - OSV-Scanner's own PR mode compares advisory ids without the package, so a PR that swaps one vulnerable package for another with the same advisory passes.
  - GitHub's dependency review fails on any advisory of an added version, even one the base already had, and uses GitHub's database only.
- **It sees advisories before the databases have them.** The gate reads those that each dependency's own GitHub repository publishes. When it first reported snappy-java's CVE-2026-90559 and six more, and three vite advisories published the same day, neither GitHub's reviewed database nor OSV had them. Until a reviewed source confirms one, it [detects, but never triggers a fix](../core/gate/reference.md#how-each-source-counts), malware aside.
- **It checks what Gradle really resolves,** not only what you declare: tests, annotation processors, Checkstyle, PIT, buildscript and settings classpaths, `buildSrc` and included builds.
- **It makes new versions wait,** because malicious releases tend to be found within days. A young security fix has to prove that it's the version the rule picks, and even then it's [held](security-model.md#young-versions-the-cooldown).
- **It checks who published an npm version.** Losing provenance, changing its repository or workflow, or a publisher new to the package fails the update, unless you except it.
- **It checks floors.** A recorded minimum has to be declared, say which advisories it prevents, and take effect.
- **It treats actions as dependencies:** pinned to a commit, with a comment naming a tag that points at it, and checked for advisories.

## What secure-it and bump-it add

- **Fixes at any depth.** A vulnerable package four levels down gets the smallest change that fixes it: a lockfile update, an override or a Gradle floor.
- **One rule per job.** secure-it takes the lowest version that fixes; bump-it takes the highest one past the wait. Mixing both goals makes an urgent fix bigger than it has to be.
- **Majors come with the code adapted,** by a coding agent, each in its own PR.
- **Restrictions come off** when secure-it proves that they're no longer needed.
- **Your pins stay.** Neither tool moves a Gradle `strictly(...)` pin.

## What each alternative does better

As their documentation described them in October 2026:

| Alternative | What it does better | What this adds |
| --- | --- | --- |
| [Dependabot updates](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference) | GitHub runs it, it covers more ecosystems, and has its own cooldown and grouping | An age check on every PR, whoever opens it; verified npm graphs; majors with the code adapted |
| [Dependabot security updates](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-security-updates) | A switch in the settings, linked to the alerts. It also [fixes npm transitives](https://github.blog/changelog/2022-09-07-dependabot-unlocks-transitive-dependencies-for-npm-projects/) | Gradle floors with a reason and a proof to remove them; advisories of source repositories; young fixes still wait |
| [Renovate](https://docs.renovatebot.com/configuration-options/) | Many more package managers, options and community; automerge; a hosted app. It has a [minimum age](https://docs.renovatebot.com/key-concepts/minimum-release-age/) too | Proof that a young fix is the right one, recorded floors, and a check of what an agent edits |
| [Dependency review](https://github.com/actions/dependency-review-action) | Simple to add, with severity and license policies | Everything Gradle resolves, one more advisory source, and checks of age, publisher and floors |
| OSV-Scanner alone | Enough for a full scan of one tree, with call analysis for Go and Rust | The comparison between base and head |
| [Snyk](https://docs.snyk.io/supported-languages/supported-languages-list/java-and-kotlin/git-repositories-with-maven-and-gradle) and [Mend](https://docs.mend.io/integrations/latest/mend-remediate-and-renovate) | Managed services with broader security features | Rules you can read, floors with their history, and verified edits |
| [Socket](https://docs.socket.dev/docs/socket-for-github) | Analyzes the packages themselves for malware and typosquatting: a useful complement | Version rules, Gradle floors, and checks of age and edits |

**The cost of this one** is owning its code, its sandbox and its local schedules. The hosted ones save you that.

## Why not run Dependabot updates or Renovate next to bump-it

One producer of update PRs per repository is enough. A second one would change the same lockfiles, by another rule and with its own configuration, and the two would conflict.

**Keep Dependabot's alerts on:** they're free, and a second source. Turn off its security-update PRs where secure-it makes the fixes.
