# What it handles, and where it stops

Three tools keep the dependencies of a repository safe and up to date. **None of them ever merges.**

- **The gate** checks every pull request (PR) when it changes, and scans the default branch each day.
- **secure-it** proposes security fixes, and removes security restrictions that are no longer needed.
- **bump-it** proposes routine updates, and each major upgrade apart.

The tools choose the versions and verify the result before they publish. They write npm files themselves, and bump-it also action pins and the Gradle wrapper; a coding agent (Codex or Claude Code) makes the other edits, and adapts code to a major. They open drafts and can mark them ready.

This page describes the current release and the [changelog](../CHANGELOG.md)'s Unreleased changes. The exact rules are in the references of the [gate](../core/gate/reference.md), [secure-it](../secure-it/reference.md) and [bump-it](../bump-it/reference.md).

## What a passing gate means

**A PR can't add a vulnerability that the base branch didn't have,** unless a valid exception covers it. The ones base already had only warn. Known malware fails, and so do versions that break the age, source, publisher or floor rules. The daily scan of the default branch looks at vulnerabilities, malware, sources and floors, but not at age or publisher. It fails on what it finds, unless a valid exception covers it or [it only warns](../core/gate/reference.md#how-each-source-counts).

| Situation | On a PR | On the default branch |
| --- | --- | --- |
| A vulnerability the PR brings | Fails | |
| One the base already had | Warns | Fails |
| Known malware, confirmed by a reviewed source | Fails, even if it was already there. No exception allows it | Fails |
| In npm, a vulnerability that only the package's own repository calls malware | Fails if the PR brings it, moves to it, puts it in a new place or changes the package that ships it, warns if nothing about it changed | Fails without an exception, and warns |
| The same in Gradle, or for an action | Fails, even if it was already there. No exception allows it | Fails |
| Anything only the package's own repository reports, malware included | Fails if the PR brings it, warns if base already had it. Malware warns only for the same version in the same place, even if the package that ships it changed | Warns |
| A version younger than seven days (configurable) | Fails, unless it's trusted, excepted or a proven security fix. Except for a trusted one, it's still [held](../core/gate/reference.md#the-cooldown-young-versions-are-held-however-justified) until it ages | Not checked |
| Data needed for the verdict is missing | Fails | Fails |

A finding is a package and an advisory together: a CVE and its GHSA count once, and another vulnerable copy of the same package isn't a new finding.

**What it doesn't mean:**

- **It isn't a scan for unknown malware.** Detection depends on the advisory sources.
- **It can pass with gaps.** The report lists the ones it knows; [coverage gaps](coverage-gaps.md) also has the ones it can't detect.
- **A PR can change the policy it's judged by.** The gate adds a note when the wait, the trusted packages or the registries change in `.github/supply-chain.json`, and a [warning when the PR makes it check less](../core/gate/reference.md#a-pr-that-checks-less). Review any other change to that file, and to the exceptions, yourself. The tools can't edit that file.

## What each ecosystem gets

| | npm | Gradle and Maven packages | GitHub Actions |
| --- | --- | --- | --- |
| **What the gate reads** | The configured `package-lock.json` or `npm-shrinkwrap.json` files: workspaces, transitives and bundled copies | Every external module the build really resolves: runtime, tests, annotation processors, plugins, buildscript, `buildSrc` and included builds | Workflows, composite actions and local reusable workflows |
| **What else it checks** | Signatures, provenance, and [publisher continuity](../core/gate/reference.md#release-age-source-and-identity-npm) | That recorded floors are declared and take effect | That each new or changed use is pinned to a full commit SHA, with a comment naming its full release tag |
| **Where a version's age comes from** | The npm registry | The first configured Maven repository that has it | An immutable GitHub release, unless the owner is trusted |
| **Not supported** | Yarn and pnpm lockfiles; Git, URL and external file dependencies | Maven builds with a `pom.xml` | `docker://` actions, which are a reported gap |

Dockerfile CLIs are covered only through configured npm manifests and lockfiles.

## What secure-it fixes

**It takes the smallest fix:** the lowest version that fixes the advisory without adding another (or, if there's none, one whose added advisories [an exception covers](../core/gate/reference.md#--rule-security)), in the current compatible line if there is one. That line is npm's caret range, or Maven's first number (`4.x`, or `0.N` when it's 0). A fix outside the line gets a major PR of its own.

**It prefers a version past the wait.** If only a young one fixes it, the decision waits in an [issue](../secure-it/reference.md#issues-decide-what-runs), and the PR opens once the version ages, or earlier if someone with write access [gives a reason and labels it `take-early`](../secure-it/reference.md#taking-a-fix-early-take-early).

**Malware goes first,** in one PR, to a version past the wait that has no malware and adds no advisory (or, if there's none, one whose added advisories an exception covers). Among those, the versions that fix the most of the package's other advisories go first, and then the nearest: newer in the line, then older, then a newer line. An npm package moved for what it bundles is different: it has to fix everything it's moved for. If that repair is blocked, the other fixes wait.

### When the vulnerable package is a transitive

It tries the least intrusive change first:

1. **Move only the locked copy** (npm), if every package that brings it already allows the fix and no override keeps it out.
2. **Update the package that brings it,** within its own line. For npm it picks the version that allows the most fixes. For Gradle, it asks Gradle to prove each candidate, up to six per vulnerable module.
3. **Add a floor:** an npm override, or an explicit Gradle dependency, recorded in `.github/dependency-floors.json` with the advisories it prevents.

For example:

- Updating OkHttp from 4.9.1 to 4.12.0 fixes its own advisory and that of the Okio it brings.
- lint-staged 15.2.5 can allow the micromatch fix and still exclude the yaml one. secure-it updates lint-staged, locks micromatch 4.0.8, and keeps an override and a floor for yaml 2.8.3.
- If no Digester in the current line brings a fixed BeanUtils, BeanUtils gets a floor instead of a forced major of Digester.

**Some packages carry others inside their own npm archive.** Only a new version of the package that carries them can replace those copies: to fix the brace-expansion inside aws-cdk-lib, secure-it updates aws-cdk-lib, and reads the archive to check what it really ships.

### Removing floors later

secure-it tests each security floor without it, and then the whole set together. npm resolves both with the lockfile and without it, and Gradle without its locks. It removes only those whose advisories stay away, in a PR of its own. If a proof fails or is incomplete, the floor stays. Compatibility floors, and those declared with `strictly(...)`, always stay.

## What bump-it updates

**It takes the highest version past the wait** that adds no advisory. Minors and patches go together in one routine PR; each major gets its own, at most three new ones per run by default.

- **npm:** direct dependencies, transitives within their allowed ranges, and the peers an update needs. It avoids deprecated versions ([with some gaps](coverage-gaps.md)), and keeps `@types/node` within the lowest Node major that the project supports.
- **Gradle:** dependencies and plugins whose version it can find in the repository's sources, but no transitives.
- **The root Gradle wrapper,** generated twice in a sandbox and checked against the published checksums.
- **Actions:** the highest eligible release, pinned to its commit.

## What both tools respect

- **A Gradle `strictly(...)` pin is yours.** Neither tool moves it. secure-it reports the fix as blocked, and the gate keeps failing until you decide.
- **Your configuration and exceptions.** The tools only remove exceptions that their own moves leave unused.
- **A person's push.** If someone pushes to a tool's PR, the tool leaves it alone.

**How they verify a Gradle edit:** Gradle applies the plan to the base build, and the edited build must declare and resolve exactly the same.

## Pull requests over time

On each review, a tool looks at its own open PRs:

| What happened | What the tool does |
| --- | --- |
| Someone pushed, or edited the hidden state in the description | Leaves the PR alone. Editing the prose is fine |
| The base moved | Recomputes the plan and updates the PR |
| Every check that has reported is green | Marks the draft ready, and says if a required one hasn't reported yet. If an exception in a secure-it PR has expired, the gate judges it again first, and the draft stays when it's rejected |
| Only the cooldown holds it | Waits |
| CI failed on a major, or on a secure-it fix | The agent adapts it, at most twice. If it still fails, the tool closes the PR, and a later run starts over |
| CI failed on bump-it's routine PR, or on a floor removal | Reports it, without adapting it, and leaves the PR open |

In a major, the agent may change code, tests and scripts. In secure-it's other fixes, only build and dependency files.

**A bump-it routine with only npm, wrapper and action moves uses no agent,** so it doesn't run the repository's tests: it relies on the PR's CI. When the agent edits, it runs the relevant checks, and reports those it couldn't run.

## Known limitations

- **Verification is about dependencies, not behavior.** Review majors and run your tests.
- **Signatures, provenance and a wait of seven days don't prove that a version is harmless.**
- **Build code can mislead the gate.** A Gradle build runs its own code while the gate inventories it, so review changes to builds and workflows, especially from forks.
- **Open PRs aren't rescanned daily.** A new advisory shows up on the next push, when you re-run the whole workflow, or in the default branch's scan after merging.
- **Some updates need a person:** coordinated majors, versions declared in several places or in catalogs other than `gradle/libs.versions.toml`, complex npm overrides, partial tags such as `v1.1`. The tools report what they skip.
- **Search has bounds.** bump-it looks at the ten newest aged versions in each line, and an action with 2,000 releases or more gets no update from bump-it and no fix from secure-it.
- **The local tools need a Mac with Apple silicon** and [these programs](adopting-tools.md#prerequisites). There is a read-only preview, but no dry run.

The full list is in [coverage gaps](coverage-gaps.md).

## What a person still does

1. Install and pin the gate, and require both checks, supply-chain and cooldown.
2. Check that the scans run, and read their gaps.
3. Review the PRs, the majors above all, and merge them.
4. Review exceptions before they expire, and compatibility floors.
5. Check PRs from forks by hand before merging: they run the fork's own workflow.
6. Read [secure-it's warning](../secure-it/reference.md#the-cooldown-warning) before accepting a young version early.
