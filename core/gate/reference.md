# The gate: reference

Every rule of the CI gate. New here? Start with the [README](README.md).

| You want to know | Read |
| --- | --- |
| Why a pull request fails or passes | [What a finding is](#what-a-finding-is), [how each source counts](#how-each-source-counts) |
| What it reads | [Advisories](#where-advisories-come-from), [Gradle](#gradle-builds), [GitHub Actions](#github-actions) |
| Why a version is too new | [npm](#release-age-source-and-identity-npm), [Maven](#release-age-maven), [the cooldown](#the-cooldown-young-versions-are-held-however-justified) |
| When a young version may pass | [A security fix](#a-young-security-fix-any-ecosystem), [a carrier](#a-young-carrier-with-a-bundled-fix-npm), [what a fix requires](#npm-dependencies-required-by-a-security-fix) |
| How to set it up | [Configuration](#configuration-githubsupply-chainjson), [exceptions](#exceptions-githubsupply-chain-exceptionsjson), [floors](#floors-githubdependency-floorsjson), [the workflow](#how-the-workflow-runs) |
| How the tools pick versions | [Candidates](#picking-a-fix-candidates) |

The gate reads what a repository installs (npm lockfiles, what its Gradle builds really resolve, the actions its workflows use) and looks every version up in **one advisory snapshot**.

| Command | Where | Fails on |
| --- | --- | --- |
| `compare` | Pull requests | What the PR makes worse: a finding head has and base doesn't; malware anywhere in head; an added or changed version that breaks the age, source or identity rules |
| `scan` | The default branch | Every finding without a valid exception, so a dependency flagged after it merged turns `main` red |

Both also check that every npm package comes from an allowed registry, that bundles are fully recorded, that Gradle resolves and that floors hold. A scan judges what's installed today: it doesn't check again the age or publisher of versions that already merged.

One exception to both commands: a finding only the package's own repository reports is a warning on code that didn't change ([how each source counts](#how-each-source-counts)).

## Running it

It needs Node 24 and four runtime dependencies: `yaml`, `semver`, `fast-xml-parser` and `smol-toml`.

```bash
node core/gate/src/cli.ts compare --base HEAD^1 --head HEAD --report report.json
node core/gate/src/cli.ts scan --head HEAD
node core/gate/src/cli.ts scan --head worktree --repo ../my-repo        # runs Gradle inline if the repo has a build
node core/gate/src/cli.ts gradle-inventory --repo checkout --out head-gradle.json
node core/gate/src/cli.ts compare --base "$BASE" --head "$HEAD" --base-gradle base-gradle.json --head-gradle head-gradle.json
```

`candidates`, `cooldown` and `npm-signatures` are described below. Without arguments, the CLI prints the usage of each.

**It runs none of the repository's code, except Gradle.** Files are read from git objects or the working tree. Only the Gradle inventory runs the build, to learn what it resolves: `gradle-inventory`, or a command with `--head worktree` and no `--head-gradle` file. In CI it has its own job, and the comparison reads only the JSON it wrote.

| Exit code | `compare`, `scan` | `candidates` | `cooldown` | `npm-signatures` |
| --- | --- | --- | --- | --- |
| `0` | Pass | Done | Evaluated, held or not | Pass |
| `1` | Fail | | | Fail, or couldn't complete |
| `2` | Couldn't complete | Couldn't complete | Couldn't evaluate | |

Couldn't complete is a failure too: an unreachable registry, OSV or GitHub API, or data that doesn't parse, never reads as clean.

| Environment | Use |
| --- | --- |
| `OSV_SCANNER` | The scanner to run, by default `osv-scanner` on `PATH`. `scripts/install-osv-scanner.sh <dir>` installs the version pinned in [`tools.json`](tools.json) and checks its sha256 |
| `GITHUB_TOKEN` or `GH_TOKEN` | GitHub API, for repository advisories. Without one: 60 requests an hour |
| `GITHUB_STEP_SUMMARY`, `GITHUB_ACTIONS`, `GITHUB_OUTPUT` | Set by Actions: a markdown summary, annotations, and `held=` and `until=` from `cooldown` |
| `SUPPLY_CHAIN_COMMIT` | The gate's own commit, recorded in the report |

## What a finding is

A finding is **ecosystem + package + advisory**. The advisory is its whole alias group: `GHSA-…`, `CVE-…` and `MAL-…` ids that name each other count as one. Version and location aren't part of it, which gives these results:

| On a pull request | Result |
| --- | --- |
| The upgrade fixes A, and B still affects the new version | Passes: A is fixed, B is inherited |
| The PR adds another copy of a package base already had, with the same advisory | Inherited |
| An advisory published today on a dependency both sides have | Inherited: a warning on the PR, a failure on `main` |
| A new package or version brings an advisory base didn't have | **Fails**, unless an exception covers it |
| Base's finding came only from the project's own repository, and head's comes from a reviewed source | **Fails**: a reviewed finding is inherited only from a reviewed one |
| Malware anywhere in head, inherited or bundled | **Fails**, and no exception covers it (malware only by its own repository's word [warns on unchanged code](#how-each-source-counts)) |

Malware means an OSV `MAL-*` id or alias, or a GitHub advisory tagged CWE-506. A bundled package is the one the lockfile records; the carrier's archive is compared with the lockfile only for bundle proofs and secure-it's bundled moves.

## Where advisories come from

Base, head and the candidate versions share one snapshot per run, except that bundle proofs take their own. It has three sources:

- **[OSV-Scanner](https://github.com/google/osv-scanner)**, once over every npm and Maven version of both sides. It runs in an empty directory with an empty config, so no `osv-scanner.toml` in the repository can ignore anything, and every requested package must come back in its output.
- **GitHub's advisory database**, for Actions: both `owner/repo` and the exact `owner/repo/path`, asking for reviewed advisories and for malware.
- **Each dependency's own repository advisories**, which can appear days before GitHub reviews them and OSV imports them. The repository comes from the config's `repositories`, else from the npm manifest's `repository`, or the POM's `scm` or `url` (up to 5 parents). An action's is, by default, the one that hosts it.

A package without a GitHub repository, a repository that can't be read, or a range the gate can't parse is a **coverage gap**: listed in the report, never taken for clean.

**When a repository's advisory disagrees with the reviewed sources**, the gate decides for each version:

1. The scanner (GitHub's database, for an action) reports the same alias group for that version: its record stands, and the repository's is left out.
2. Otherwise the gate looks up every known alias, at most 16 ids, in OSV or, for Actions, in GitHub's database. The repository's finding is dropped, with a note, only when at least one reviewed record matches the package and every matching record independently clears the version and isn't withdrawn.
3. Anything else keeps the finding: affected (it then counts as reviewed), unknown, withdrawn or not matching. A failed or malformed lookup, or an exhausted budget, keeps it and adds a coverage gap.

A repository advisory marked as malware is always kept. Aliases found on the way survive a dropped record, so inheritance, exceptions and fixes still match. Ranges are read as maintainers write them (`< 1.1.21, >= 2.0.0 < 2.1.7`, `6.x <6.1.2`, `4.0.0 - 5.0.7`); one without an upper bound stops at its patched version.

## How each source counts

Whoever controls a repository can publish an advisory there in minutes, with no review. So it can raise an alarm, but it can't justify a change on its own.

- **Reviewed:** some record of the advisory comes from OSV or GitHub's advisory database. For Actions, only GitHub's `reviewed` and `malware` records count. An OSV record that explicitly says `github_reviewed: false` can't override a repository's finding.
- **Unreviewed:** every record comes from the project's own repository. The gate judges by the sources it read in this run: for npm and Maven it doesn't ask GitHub's database, so an advisory GitHub reviewed and OSV hasn't imported yet is unreviewed for those hours.

| | Reviewed | Unreviewed |
| --- | --- | --- |
| A PR adds it | Fails | Fails |
| Already there, and the PR leaves that version where it was | Warns; malware fails, unless only its repository calls it that, in npm | Warns, malware included |
| Already there, and also affects the version the PR moves to | Warns; malware fails | Warns; malware fails |
| Already there, on a full scan | Fails without an exception | Warns, and its issue still opens |
| Rules out a candidate version that adds it | Yes | Yes |
| Starts a fix, or justifies a young version | Yes | No, except that malware starts a fix |

**In npm, when reviewed sources report it as a vulnerability and only the package's own repository calls it malware,** code that didn't change is judged as with any reviewed vulnerability, exceptions included, plus a warning that says so. A copy bundled in another package also needs that package to be the same: another archive can ship other code under the same version. A version the PR adds or moves to still fails as malware. In Gradle and for an action it always does, as the gate can't tell whether anything changed: Gradle can get the same version from another repository, and a workflow can start to run an action that was already in a file.

Why unchanged code only warns: otherwise whoever controls a dependency's repository could turn your default branch and every PR red. That needs an answer from the reviewed sources. When a lookup failed, or a reviewed record can't say whether it affects the version, the finding counts like a reviewed one: a full scan fails on it without an exception, and a PR fails when it's malware.

- **Inherited** has one meaning everywhere: a reviewed advisory counts as already there only if a reviewed source reported it there too; an unreviewed one, from either. The comparison looks for it in any base finding with the same key, the fix rules in the version replaced, bundle comparisons in any copy of the name in the old bundle, and required npm versions and bump-it's npm targets in any base copy.
- **A version with only unreviewed advisories gets no fix.** The run reports it, and it waits until a reviewed source lists it ([coverage gaps](../../docs/coverage-gaps.md)). Malware is the exception: it starts a fix even when only its own repository reports it.
- **An unreviewed advisory can still steer a choice,** even to a young version: the rule takes the next version that fixes. secure-it's plan names the ten closest candidates ruled out this way and counts the rest. A required npm dependency has no next version, so the fix is refused, naming each advisory it would add. When no version is left, the refusal names at most ten, with three advisories each.
- **A `releaseAge` exception** may name an unreviewed advisory: it's the owner's written decision.

## Gradle builds

Every listed build runs with the `./gradlew` at the repository's root. Without one, the run fails.

`gradle-inventory` runs [`gradle/supply-chain-inventory.init.gradle`](gradle/supply-chain-inventory.init.gradle) and records **every resolvable configuration of every project**: runtime, compile and test classpaths, annotation processors, tool configurations (checkstyle, pitest, jacoco…), and the buildscript and settings classpaths, where plugins live. For each one:

- what resolution selected, and what failed, with Gradle's message;
- the external dependencies it declares or inherits, with their `because(...)` reason and whether the version is strict;
- its strict constraints (`constraints { … strictly(…) }`).

The rules around it:

- **Nested builds are covered** when Gradle configures them from the root: `buildSrc`, included builds and plugin builds, each under its own prefix (`buildSrc/:compileClasspath`). Every build also writes a manifest from Gradle's own model, so a project without output, or a nested build the run didn't export, fails the run. List such a build in `gradle.builds`.
- **A configuration that doesn't resolve fails the run**, on either side: a hole would read as clean. `gradle.ignoreConfigurations` tolerates it at the locations you name; what does resolve there is still scanned.
- **The inventory names its commit**, and `compare` and `scan` check that it matches and covers the builds the tree lists.
- **Base and head stand alone:** a PR can add the first Gradle build or remove the last one, and what the removed one had shows as fixed.
- **What a plugin injects shows up in its consumers' builds,** which run this gate themselves: java-conventions' checkstyle in sqs-codec, for example.
- **Strict versions are the owner's pins:** the tools never plan a move of a strictly pinned coordinate.
- **The build runs its own code** in the inventory job, so a malicious one can alter both inventories: see the [security model](../../docs/security-model.md#the-ci-gate).

`--init-script <file> --define <key>=<value>` runs another init script first. The tools use it to inventory the base with their plan applied by Gradle itself ([`gradle/supply-chain-reference.init.gradle`](gradle/supply-chain-reference.init.gradle)), the reference their edits must match, and secure-it to try removing a floor.

**Paths in failure messages.** The tools compare the failures of ignored configurations between checkouts in different directories, so the repository root is written as `<repository>`, as a path or in a `file:` URI. The match is textual and strict: the whole root, as Gradle printed it or as its real path, followed by `/`, a closing quote, parenthesis or bracket, or the end of the text, with no `..` segment after it (percent-encoded ones in `file:` URIs count too). Everything else stays as Gradle wrote it, so a doubtful path makes the messages differ, and the check fails.

## GitHub Actions

The gate reads every `uses:` of a job or step in `.github/workflows/*.yml`, `.github/actions/**/action.yml`, a root `action.yml`, and every local action or reusable workflow those use (`.yaml` too). Each YAML alias of a step counts as another use. Files are parsed as YAML, and one that doesn't parse fails. A key named `uses` anywhere else counts only when its value reads as an action.

**To resolve to a version**, a use needs a full commit SHA and a comment with the full release tag (`# v7.0.1` or `# tag=v7.0.1`; `# v7` doesn't say what's pinned), and GitHub must say that the tag points at that commit.

| Case | Result |
| --- | --- |
| A new or changed `uses:` that doesn't resolve: a tag or branch, no comment, or a comment whose tag points elsewhere | Fails |
| An unchanged `uses:` that doesn't resolve; `docker://`; a local action or reusable workflow that doesn't exist | Coverage gap: the PR didn't make it worse |
| A local path that leaves the repository (`uses: ./../x`) or, in the working tree, a symbolic link that leads outside | The read fails |

- **Changed** means anything but the same file, action, ref and comment as in base, and no more copies than base had. Dropping a comment, or copying an unpinned ref into another step, is a change.
- **Its age** is the publish time of its immutable GitHub release, because a tag's own date is whatever its author wrote. Without one it has no trusted age and fails, except for trusted owners.
- **An advisory** on `owner/repo` covers every action there; one on `owner/repo/path`, only that path. Each path is its own package, with the repository's tags and releases.
- **A young version** can pass by the young-fix rule. Its candidates are the repository's releases; from 2,000 on, the rule can't be checked.

## Floors: `.github/dependency-floors.json`

A floor forces a minimum version on a dependency, usually a transitive one. Recording it means it can't outlive its reason unnoticed: secure-it removes security floors that are no longer needed.

```json
{
  "floors": [
    {
      "ecosystem": "Maven",
      "package": "com.google.guava:guava",
      "version": "33.7.2-jre",
      "declaredIn": "build.gradle.kts",
      "selector": [":checkstyle", ":errorprone"],
      "purpose": "security",
      "advisories": ["CVE-2026-102554"],
      "reason": "Checkstyle and Error Prone pull an affected Guava",
      "added": "2026-10-04"
    }
  ]
}
```

`purpose` is `security`, naming its advisories, or `compatibility`, naming none. The format is [`dependency-floors.schema.json`](dependency-floors.schema.json); `added` must also be a real date.

| | Gradle | npm |
| --- | --- | --- |
| `selector` | Configurations | `overrides` key paths in `declaredIn`: a key, or a list of keys for a nested one (`[["aws-cdk-lib", "brace-expansion"]]`). Keys may carry version ranges |
| Declared as | An explicit dependency at exactly the floor version, never a constraint, with a `because(...)` naming every advisory (or any reason, for compatibility) | `x`, `^x`, `~x` or `>=x`, with `x` at or above the floor |
| Must resolve | At or above it, by Gradle's own ordering, where `33.7.2-jre` sorts before `33.7.2` | At or above it, in every copy of the lockfile next to it |
| Not recorded | A declaration with `because(...)` and no entry is only noted: a plugin may have injected it | Every override next to a checked lockfile needs an entry |

One package can have several floors in a file if their configurations don't overlap. Two floors can't claim the same configuration or override.

## Release age, source and identity (npm)

Age and identity apply to every version a PR adds or changes; source and bundles, to every package in the lockfile. For npm, separate age and publisher checks apply to new or changed entries with their own tarball URL on an allowed registry. **Bundled copies** normally lack that URL and are checked for advisories.

**Release age.** It must have been published at least `releaseAgeDays` ago, 7 by default, unless it is:

- a trusted package;
- the version the rule picks for [a security fix](#a-young-security-fix-any-ecosystem) or for [a carrier with a bundled fix](#a-young-carrier-with-a-bundled-fix-npm);
- an npm dependency that [such a fix provably requires](#npm-dependencies-required-by-a-security-fix);
- named by a `releaseAge` exception whose advisory affects a version the PR replaces and not this one. Malware advisories don't count.

Passing here isn't enough to merge: [the cooldown](#the-cooldown-young-versions-are-held-however-justified) still holds it.

**Source.** It must come from an allowed registry (`npm.registries`) as its own tarball, so a lockfile can't keep a name and version while fetching another package. On the npm registry that's exactly `<name>/-/<unscoped name>-<version>.tgz`; elsewhere, the full name followed by that same file or by the exact version (GitHub Packages' `download/@scope/name/<version>/…`). Age and identity are checked only against the npm registry, so a package from another one fails unless it's trusted and has an unexpired `identity` exception.

**Same version, other artifact.** It fails when a package keeps its name and version at a lockfile path, but its URL or integrity changes, or it starts or stops being bundled. Adding a missing integrity is fine.

**Identity.** A version that replaces another fails when its publisher breaks with the past: provenance dropped, or from another repository or workflow; provenance from a repository the old version doesn't declare; or, without provenance, a publisher who hadn't published any version by the time of the one it replaces. A replaced version that the registry no longer lists isn't compared. Every provenance statement must name the exact package, version and locked sha512.

**Bundles.** One the lockfile doesn't fully record fails: every `bundleDependencies` entry, and what it depends on, needs an `inBundle` entry inside the package that ships it.

**Signatures.** After a passing comparison or scan, `npm-signatures` runs `npm ci` without scripts and `npm audit signatures` in fresh temporary projects that hold only each lockfile and its manifests. It ignores the repository's npm configuration, uses only allowed registries and disables Git. Git, tarball URL and external file dependencies are refused; workspace links are fine. Its limits are in the [security model](../../docs/security-model.md#npm-signature-verification).

## Release age (Maven)

The wait is the same, trusted packages aside. The publish time is the POM's `Last-Modified` in the first configured repository that has it, by default Maven Central and the Gradle Plugin Portal: both are immutable, so a file's date is its upload. A version none of them has fails, because its age is unknown.

A young security fix passes by the rule below or by a `releaseAge` exception. What a version replaces is read per configuration: upgraded at runtime while tests keep the old one, it still replaces the runtime one.

## A young security fix (any ecosystem)

A version younger than the wait passes without an exception when it's exactly the fix this rule picks. For V replacing R (when it replaces several versions, one is enough):

- **Targets:** the reviewed advisories that affect R and not V. With no target there's no fix, and malware isn't a target. An upgrade that fixes A and leaves B fixes A.
- **Candidates:** the registry's versions above R, up to the end of V's line, without npm's deprecated ones. Prereleases count only if R is one, and a Maven version keeps R's flavor (`-jre`). A candidate fixes when no target affects it and it brings no advisory R doesn't have.

1. Take the first compatible line with a fixing candidate, starting from R's own. A line is npm's caret range, or Maven's first number (`0.N` when it's 0), adjustable with `compatibleLines`. So a backport 1.9.5 beats a mature 2.0.0.
2. In that line, take the lowest fixing candidate that is old enough.
3. If none is, take the lowest fixing candidate, however young.

If an older fix turns 7 days old before CI runs, the check fails on purpose: that one is safer, and secure-it picks it up.

*Example, October 2026:* sqs-codec moved snappy-java from 1.1.10.8 to 1.1.10.10, three days old, with no exception. 1.1.10.9 left two of the seven advisories; 1.1.10.10 was the lowest version that fixed them all. The gate now also needs those advisories to be reviewed.

## A young carrier with a bundled fix (npm)

A package can ship its dependencies inside its tarball (`bundleDependencies`, marked `inBundle` in the lockfile). A vulnerable copy in there moves only with its **carrier**, the nearest locked ancestor that isn't bundled itself. A young carrier V replacing R passes as a `bundle-fix` when all of this holds for every copy of V in head:

- **In place:** base had R at the same lockfile path.
- **Authentic archives:** the gate downloads both from the npm registry, without redirects, and checks each against the sha512 in its lockfile; head's must also be the one the registry publishes. The lockfile's bundled entries must match the archive exactly: path, name and version, both ways.
- **A bundled target:** at least one reviewed advisory of a bundled package that R's bundle has and V's doesn't, wherever in the bundle it sits. R's own reviewed advisories join the choice but can't justify it alone: that needs the ordinary rule or an exception.
- **The rule's choice:** the young-fix rule, applied to the carrier. A candidate fixes when its bundle has none of the targets, adds no advisory R's bundle lacked and holds no malware, and the carrier itself fixes R's own targets without a new advisory.

Whatever can't be established leaves V unjustified, with the reason, and the comparison goes on: an unreadable or truncated archive, an entry npm doesn't pack (links, devices), a repeated path, a bundled package without a `package.json`, an unknown publish time, a failed scan, or a limit reached. The limits are 128 MiB compressed, 512 MiB unpacked and 50,000 entries per archive, 1 MiB per manifest, 3 minutes per download and 1 GiB per run. Archives are read as they stream: nothing is extracted or run.

**Known limitation:** a carrier proved this way doesn't start the required-dependency proof below. If it needs a young dependency outside its bundle, the comparison fails, and secure-it reports the fix instead of publishing it.

## npm dependencies required by a security fix

A fix the rule picked can require a dependency whose only satisfying versions are young. That dependency passes by proof:

- **Only one version qualifies:** the lowest stable, non-deprecated one that satisfies the requirement and the other constraints. If any satisfying version is old enough, the ordinary rule applies. When the requirement reaches another verified fix of the same comparison whose version satisfies every range, that version is chosen.
- **Nothing in the PR can grant it.** The gate finds the fixes itself, from the replaced versions and the shared snapshot, and rebuilds everything they require. Other upgrades in head stay at their base versions in the proof. Base's overrides constrain it; the PR's annotations, new overrides and narrowed declarations don't count.
- **It must land:** each target has to be in head's lockfile, at the location that resolves and at exactly the chosen version. Source, identity, advisory and malware checks still apply, and an unsafe lowest version isn't swapped for a higher young one.
- **Requirements** are dependencies and peers from registry manifests, followed recursively, through aliases, new packages and older dependencies. Optional dependencies count when installed; those absent from the lockfile aren't introduced.
- **Peers** required directly stay in their compatible line and are solved together, reciprocal requirements included. An outgoing peer requirement constrains only the copy its root resolves. Assignments are tried by package name, then location, preferring versions old enough and then lower ones, and an eligible locked version is kept. Each young choice is checked again for an older alternative.
- **Unknown blocks it:** missing dates or manifests, or a limit reached, never give a partial pass. The limits per root are depth 8, 128 nodes and 2,048 satisfying versions per requirement; per group of peers, 128 companions, 2,048 candidates each and 4,096 assignments per search.

Ordinary bumps don't qualify, and neither do Maven, Gradle or Actions.

## The cooldown: young versions are held, however justified

Passing the age rule makes a young version *acceptable*, not *trusted* ([why](../../docs/security-model.md#young-versions-the-cooldown)). Every version whose age the gate checks and that is younger than `releaseAgeDays` is **held**, whether the rule picked it, a fix requires it or an exception names it.

Two checks, two questions. `supply-chain` says whether the change is right. `cooldown` stays red while anything is held, and lists each held version and when it turns old enough. It's also red when it can't tell: a comparison that didn't pass, or a missing report or one for another commit.

- **Taking one early is a person's decision:** every other check green, the reason written on the PR, then the merge past the red check. Where the check is required, only someone allowed to bypass it can. Exceptions don't clear a hold.
- **Re-running:** the hold is judged when the PR is opened, pushed to, reopened or retargeted; nothing rescans an open PR. After the date it gives, push or re-run the **whole** workflow, because re-running `cooldown` alone reads the old report. A re-run uses the original merge commit; a new PR event compares with the current base. A base that raises its wait later doesn't hold again a PR that was already green.
- **The tools:** secure-it opens a PR with young versions only when a person asked (`take-early` on its issue) or for a trusted package. One taken early stays a draft until those versions are old enough; then secure-it retires it and plans again. bump-it never publishes held versions.
- **Head sets the policy,** including the PR's own changes to `releaseAgeDays` or `trustedPackages`, so review that file's diff. The report notes any change to release age, trust or sources, even with nothing held. Without the file, the defaults apply; one that doesn't parse fails the run. In base, one that doesn't parse stops only the tools. The tools can't propose edits to it.
- **The report** lists the advisories each held version fixes (`targets`). They're for people, and never change a verdict.

`compare` writes the held versions in its report (`cooldown`, report schema 2). `supply-chain cooldown --report <file> --head <sha>` reads it, and refuses anything but a complete, passing comparison of that exact head.

## Configuration: `.github/supply-chain.json`

Optional, and read from head. Unknown fields fail, so a typo can't turn a check off.

```json
{
  "npm": { "lockfiles": ["package-lock.json", "docker/cli/package-lock.json"], "registries": ["https://registry.npmjs.org"] },
  "gradle": { "builds": ["."], "ignoreConfigurations": [] },
  "maven": { "repositories": ["https://repo1.maven.org/maven2", "https://plugins.gradle.org/m2"] },
  "releaseAgeDays": 7,
  "trustedPackages": {
    "npm": { "scopes": ["@acme"] },
    "Maven": { "groups": ["com.acme"], "pluginIdPrefixes": ["com.acme."] },
    "GitHub Actions": { "owners": ["acme"] }
  },
  "repositories": { "npm:some-package": "owner/repo", "Maven:group:artifact": "owner/repo" },
  "compatibleLines": { "Maven:org.springframework.boot:*": 2 }
}
```

**What it reads by default** is only the root: `package-lock.json`, and the Gradle build if there's a `settings.gradle(.kts)` or `build.gradle(.kts)`. **List a nested lockfile, or a build that the root one doesn't include, or the gate won't read it.** Workflows are always read. `"builds": []` turns Gradle off, and a repository with none of the three fails.

- `npm.lockfiles`: every one listed must exist in head; one that base doesn't have yet reads as empty there. npm prefers `npm-shrinkwrap.json`, so a `package-lock.json` next to one is refused: list the shrinkwrap explicitly. Without this field, a root shrinkwrap is refused too.
- `trustedPackages`: yours or third parties'. They skip the wait, and trusted Actions also need no immutable release. **It removes the time in which a compromised release would be noticed.** Identity, advisory, malware, source and pin checks still apply, and what a trusted package depends on isn't trusted. Moving away from malware, secure-it's replacement waits even for a trusted package.
- `trustedPackages.Maven`: `groups` match exactly. `pluginIdPrefixes` match only Gradle plugin markers, at dot boundaries: `com.acme` covers that id and what's under it, `com.acme.` only what's under it, and neither covers `com.acmecorp`. Other artifacts in `com.acme.*` groups aren't trusted.
- `repositories`: the GitHub repository to read a package's advisories from. It wins over the manifest or POM.
- `compatibleLines`: how many leading numbers make a compatible line, where the default doesn't fit. A trailing `*` matches a prefix, and the first match applies, so an action's path goes before its repository.

### A PR that checks less

`compare` warns, without failing, when head checks less than base:

- **Sources it stops reading:** each lockfile or Gradle build that base checked, that head still has at the same path, and that head no longer checks. It compares what each side really reads, defaults included, so a build that Gradle still reaches from another one doesn't count.
- **Failures it starts to allow:** each entry added to `gradle.ignoreConfigurations`.

A deleted source gives no warning, and **one moved to another folder and left off the list looks deleted**. A build counts as still there when its folder has a `settings.gradle(.kts)` or `build.gradle(.kts)`, or, for `buildSrc`, sources. If the gate can't tell, for example because base's file doesn't parse, the warning says so.

## Exceptions: `.github/supply-chain-exceptions.json`

Each entry names a package and version, a `reason` and an `expires` date, valid through that UTC day.

| List | Accepts | Also names |
| --- | --- | --- |
| `vulnerabilities` | An advisory on a version | `id` (any alias) and the `paths` it covers. A copy anywhere else still fails |
| `releaseAge` | A young version | The `advisory` it fixes |
| `identity` | A reviewed npm publisher break | |

- `paths` are lockfile paths (`node_modules/aws-cdk-lib/node_modules/brace-expansion`, prefixed with the lockfile's directory if it's nested), Gradle locations (`:checkstyle`, `buildSrc/:runtimeClasspath`), or, for Actions, the file with the `uses:` (`.github/workflows/ci.yml`).
- `ecosystem` is optional in the first two, and narrows the entry.
- For Actions, a repository name covers all its paths, and a full name only that one.
- When several entries name the same version, any that covers it is enough.

**Malware can't be excepted,** apart from what [only the package's own repository calls malware](#how-each-source-counts) and a reviewed source reports as a vulnerability, in npm, once every check of the reviewed sources could finish. Even that fails in a PR that adds it, puts it in a new place or changes the package that ships it. A vulnerability exception only lets the gate pass: secure-it still tracks and fixes the finding, and bump-it still moves the package. It can also name a version you don't have yet, which secure-it takes [when it finds no fix without the exception](#--rule-security).

**The tools clean up after their upgrades.** A PR of theirs that moves versions, floor removals aside, also removes the entries that covered a version in base and cover none in head. Nothing else in the file changes, expired or already unused entries included, and their verification accepts only that exact removal. If either inventory is incomplete, nothing is removed.

## Report

`--report <file>` writes JSON: `schemaVersion`, `mode`, the gate's commit and OSV-Scanner version, a digest of the config, `baseSha`, `headSha`, `startedAt` (before anything is read), `completedAt`, `completed`, `verdict`, the failures, warnings, notes and gaps, the `error` that stopped an incomplete run and, for a comparison, the `cooldown`.

## How the workflow runs

[Adopting the gate](README.md#adopting-the-gate) has the workflow to copy. It calls the reusable [`.github/workflows/supply-chain.yml`](../../.github/workflows/supply-chain.yml), whose jobs all run on GitHub-hosted `ubuntu-26.04`. Pin it to a full commit SHA of v0.4.0 or later: the gate is checked out from that same commit, so it's the only pin, and bump-it updates it like any other action.

| Input or output | Meaning |
| --- | --- |
| `java-version` | For Gradle builds. One line per JDK; the last one runs Gradle |
| `java-distribution` | Default `temurin` |
| `node-version` | Default `24` |
| Outputs | `comparison-passed`, `cooldown-held` |

**On a pull request**, head is the merge commit GitHub builds, and base is its first parent:

1. `inventory` runs the Gradle builds with a read-only token, base first and then head, in separate checkouts. If base fails, head is skipped.
2. `supply-chain` compares those inventories, and the lockfiles and workflows read from git. Its result is the verdict. It always runs, and fails if the inventory didn't succeed.
3. `cooldown` reads that report. It always runs too.

**On pushes to the default branch, every day and on `workflow_dispatch`**, it takes only the head inventory and runs the full `scan` with today's advisories. A scan of another branch, or an event the gate doesn't handle, fails.

**GitHub settings**

- A ruleset on the default branch that requires `supply-chain / supply-chain` and `supply-chain / cooldown` (`<your job id> / …`, or a bridge job's checks), from GitHub Actions. Keep the job names `supply-chain` and `cooldown`, or ones ending in ` / supply-chain` and ` / cooldown`, and the steps `Evaluate the cooldown` and `Hold the young versions`: with any others, secure-it and bump-it take a held PR for a broken one, and end up closing it. Required checks on private repositories need a paid plan.
- Actions enabled, allowing `actions/checkout`, `setup-node`, `setup-java`, `upload-artifact` and `download-artifact`.
- The dependency graph and Dependabot **alerts** on. Dependabot's version and security updates off: secure-it and bump-it open those PRs, under this gate's rules.

**Limits**

- **PRs from forks** run the fork's own workflow files, with a read-only token and no secrets, so their check is only as trustworthy as the PR. Require approval for outside contributors' runs, review workflow and build changes, and check the PR against the default branch yourself before merging.
- **Open PRs aren't rescanned.** An advisory published after the last check shows up on the next push, when you re-run the whole workflow, or in the default branch's scan after merging.
- **Scheduled runs** are best effort ([coverage gaps](../../docs/coverage-gaps.md#limits)).
- **Gradle's two inventories** share one machine and Gradle home. Daemon reuse and the configuration cache are off, but base's build can still leave state, such as local publications, that head's resolution sees.

## Picking a fix: `candidates`

`supply-chain candidates --rule security|bump [--head <rev> | --head worktree] [--head-gradle <file>] [--repo <dir>] [--out <file>]` prints, as JSON, where secure-it and bump-it move versions. It shares the gate's rules; `compare` still judges the resulting change as a whole.

### `--rule security`

It picks a version for everything with a reviewed finding or malware, excepted ones included. What only the package's own repository reports is listed, never a target, malware aside.

| Situation | Choice |
| --- | --- |
| A vulnerability | [The young-fix rule](#a-young-security-fix-any-ecosystem), over every version above the current one. It has to fix every reviewed advisory that some version fixes. One outside its line is flagged `major`, for the agent to adapt the code. Trusted packages skip the wait |
| Malware | The nearest clean version that is old enough, trusted or not: newer in its line, then **older in its line**, then a newer line. The ones that also fix the most of its reviewed advisories go first |
| A bundled copy | A move of its carrier, by [the carrier rule](#a-young-carrier-with-a-bundled-fix-npm). `carries` lists each bundled package, its versions before and after, and its advisories |

- **Downgrades only leave malware.** Elsewhere they could drop APIs and fixes the code relies on, so with no fix above, an older clean version isn't picked: the owner can accept the risk with an exception ([coverage gaps](../../docs/coverage-gaps.md#limits)).
- **A partial fix is fine:** a target no version fixes is reported as `unfixable`, and the rest move. When leaving malware, `unfixable` lists what the chosen version leaves, even if another one fixes it.
- **An excepted version is the last resort.** When no version gives a fix, not even a partial one, the same choice runs again, with the same wait (so leaving malware always takes a version old enough), accepting versions whose added advisories, those in their bundle included, are all covered by unexpired `vulnerabilities` exceptions. `notes` says when that's how one was chosen.
  - The exception names that exact version, the advisory and every path the move puts it at (a bundled copy's own path). If several copies move there, one entry lists all their paths: split into several entries, a move can be proposed and then rejected by `compare`.
  - It never excuses malware, or an advisory the move has to fix. An advisory of a carrier's own that only an excepted version fixes stays `unfixable` when the carrier also moves for its bundle.
  - The age rules ignore these exceptions: a young version chosen this way waits, and so do the young dependencies it requires. A `releaseAge` exception can justify it to the gate, except when it fixes only bundled copies. Even then [the cooldown](#the-cooldown-young-versions-are-held-however-justified) holds it, and secure-it takes it early only with [`take-early`](../../secure-it/reference.md#taking-a-fix-early-take-early).
- **Blockers:** if `compare` would reject the choice's npm publisher, the entry keeps the version and lists the break. It needs an `identity` exception.
- **No choice** always says why: no version fixes, a publish time is unknown, the registry can't list the versions, or the carrier's archive doesn't match the lockfile.
- **An incomplete inventory** is listed under `incomplete` and exits 2, because an empty list then doesn't mean nothing fails.

*Example, October 2026, on sqs-codec:* Guava 33.7.2-jre for 33.5.0-jre and 33.7.1-jre, and snappy-java 1.1.10.10 for 1.1.10.8.

### `--rule bump`

For every direct dependency, it gives the highest version old enough (trusted packages: any age) that adds no advisory, no malware and no npm publisher break. It looks in the current line (`minor`: all together in one PR) and in the highest newer line that has one (`major`: a PR of its own). It weighs the ten newest versions old enough in each line, and says so when none will do. An action's release that isn't immutable has no age to trust, so it's noted and skipped, except for trusted owners.

**Direct** means:

- npm dependencies that the root and the workspaces of every checked lockfile declare, aliases included;
- every `uses:` pinned to a release;
- Gradle dependencies declared with a version whose coordinate the repository's sources name.

Recorded floors, Gradle transitives and strict pins (`strictly(...)`) are never moved. `notes` lists the strict pins, the Gradle dependencies whose coordinate the sources don't name, and what the advisory lookups noted.

`@types/node` never goes above the lowest Node major that the repository declares (`engines.node`, `volta.node`, `.nvmrc`, `.node-version` or a workflow's `node-version`). If none can be read, it stays in its major.

**Why Gradle needs its coordinate in the sources:** plugins declare dependencies too, and no build file can move those. The search is plain text, over every `*.gradle`, `*.gradle.kts` and `*.toml` file and the code under `buildSrc/` and `build-logic/`. It accepts a quoted string starting with `group:name`, `group` and `name` each quoted whole in one file, a version catalog entry, or a plugin's quoted id. Comments count, and a name found anywhere counts for every build.

**Known limitations.** Each costs an automatic update, never a wrong one: the dependency is skipped and noted, or the attempt fails visibly.

- `kotlin("stdlib")` and similar shorthands, escapes inside strings and files outside the repository aren't read.
- A Gradle edit must match the reference, the base with the plan applied by Gradle. That fails when a planned declaration also reaches a configuration the plan doesn't list, when base declares several versions of the package where it's planned, when a shared catalog version also moves another package, when base's build replaces or re-declares what the reference moved, or when base doesn't configure with the new version.
- A dependency a plugin adds through `defaultDependencies`, such as `checkstyle`, gets its floor in a parent configuration that only holds declarations; on the plugin's own configuration it would replace the defaults. A floor that did replace a default can't be removed automatically later.
- A routine update that needs an edit outside the build scripts and the `gradle/libs.versions.toml` catalogs fails. Only a major may change other files.
