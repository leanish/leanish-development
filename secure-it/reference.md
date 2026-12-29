# secure-it: reference

Every rule secure-it follows. New here? Start with the [README](README.md).

| You want to know | Read |
| --- | --- |
| What its issues mean, and what you can do with them | [Issues](#issues-decide-what-runs), [dismissing](#dismissing-findings), [taking a fix early](#taking-a-fix-early-take-early) |
| How it plans, edits and checks a fix | [What a run does](#what-a-run-does) |
| What happens to an open pull request | [What a review does](#what-a-review-does), [the cooldown warning](#the-cooldown-warning) |
| When it removes a floor | [Removing redundant security floors](#removing-redundant-security-floors) |
| How it's isolated and set up | [Isolation](#isolation), [setup](#setup) |

secure-it fixes what the [supply-chain gate](../core/gate)'s full scan finds, at any depth, with the smallest change the gate's version rule allows. **Code picks every version and checks the result.** The tool writes npm files itself; a coding agent (Codex or Claude Code) edits the rest and adapts code to major versions.

```bash
core/tool-runtime/run.sh secure-it run leanish/sqs-codec      # daily: batch fixes, majors apart
core/tool-runtime/run.sh secure-it review leanish/sqs-codec   # every few hours: look after its PRs
```

## Issues decide what runs

Every finding on the base branch (the default one, unless [`repos[].branch`](../docs/tool-configuration.md) names another) gets an issue, the ones an exception covers included. The issue belongs to that branch, which its text names: [other branches' runs](../docs/tool-configuration.md#several-branches-of-one-repository) don't go by it or change it. It tracks one subject:

| Subject | What happens |
| --- | --- |
| **A decision**, the exact moves of one PR, all old enough or trusted | The run tries to fix it right away. The PR says `Tracks #N.`, never a closing keyword |
| **A decision that takes a young version** | No PR. The issue says when each version is past the wait, and a run tries then. Age counts from the registry's publication. A malware fix always waits, trusted packages included |
| **A package without a decision** | Nothing runs. It's *blocked* (no version fixes it, or the rule refused them all), *informational* (no reviewed source confirms the advisory) or *unassessed* (planning or a check failed; the issue shows the cause, with credentials and local paths removed; or malware went first in this run) |

**What you can do**

| You do | secure-it does |
| --- | --- |
| Close an issue | [Dismisses its findings](#dismissing-findings) |
| Comment `take-early: <reason>` and add the `take-early` label | [Fixes a waiting decision now](#taking-a-fix-early-take-early) |
| Remove the `leanish:secure-it-issue` label | Stops seeing the issue: it opens another for the same findings, and a dismissal there no longer counts |
| Edit the description | Nothing: issue text never selects versions |

**How an issue ends**

- **Resolved:** a complete scan sees none of its findings. While some remain, it stays open and records the ones that are gone.
- **Superseded:** the decision changed (another version, another grouping). The run opens the new issue first, then closes the old one.
- **Not on partial evidence:** a scan with coverage gaps never takes a finding for gone. A run whose inventory is incomplete, or that can't choose versions, executes nothing and changes no issue. When one decision can't be assessed, its issue says so and keeps its record, grant and attempts.

A PR may carry out only part of its decision, when verification refused a package. The PR says what it left out, and the issue stays open for the rest.

**An exception doesn't stop secure-it.** It only lets the gate pass: the finding is still tracked and fixed. A fix covers every reviewed advisory of its package that some version fixes, excepted ones included, so it may need a larger move than the others alone, or find no version that fixes them all. Leaving malware is different, except for a package moved for what it bundles: it takes the version that fixes the most of them, and the ones it leaves stay tracked. When [the rule](../core/gate/reference.md#--rule-security) finds no fix without adding advisories, secure-it can take a version whose added advisories are covered by valid exceptions. It lists those advisories in the plan's footer, after any cooldown warning and before the agent's description. If the footer cannot fit, secure-it does not publish the PR. To keep secure-it off a finding, close its issue.

**The issue keeps a hidden record,** signed by default, so an edited one reads as none. The visible text isn't signed. With `records: trusted-editors`, secure-it trusts whoever edited it last ([limits](../docs/coverage-gaps.md#limits)). Labels match in any casing, as on GitHub.

### Dismissing findings

When a person closes an issue, its findings are dismissed and the run never reopens it. A new issue opens only when:

- a dismissed finding comes back after a complete assessment recorded it gone;
- its subject also has a finding that isn't dismissed. That issue shows them all, and its PR fixes the ones its plan names, dismissed ones included.

**Only a person's closing dismisses.** If a bot closed it, or a PR or commit that referenced it (`Fixes #12`), nobody decided anything: a finding still there opens a new issue, without the old one's grant or attempts. To dismiss after such a closing, reopen the issue and close it by hand, or close by hand the new one that replaced it. Automation with a person's token closes as that person, so it does dismiss ([limits](../docs/coverage-gaps.md#limits)).

- **Closing an issue doesn't close its PR.** Review keeps an ordinary PR going, so close that too. One taken early is left to its owner while a granted version is still young; after that, review retires it.
- **Reopening** undoes the dismissal, unless another issue a person closed dismisses the same findings.
- **An issue converted to a discussion**, deleted or transferred counts as gone: a finding still there opens a new one.
- **After a non-dismissing closing,** an open PR carries on, and the next run that finds it up to date points its `Tracks` line at the new issue. If a person pushed to that PR, the run leaves it alone and may open another.

A stale bot would close its issues and get new ones forever. Exempt the label:

```yaml
- uses: actions/stale@<full commit SHA> # v10.4.0
  with:
    exempt-issue-labels: 'leanish:secure-it-issue'
```

### Taking a fix early: `take-early`

Someone with write, maintain or admin access comments `take-early: <reason>`, with that prefix in lower case, and then adds the `take-early` label themselves. The next run tries to fix exactly that decision and opens a draft PR with [the cooldown warning](#the-cooldown-warning). It stays a draft until the young versions it was granted are old enough; then review retires it, and the next run fixes that work again, in the batch it now belongs to.

- **One label, one attempt**, recorded before anything executes. It ends if the agent can't apply it, if it fails, if a crash interrupts it before its PR is out, if a person moves its PR to another base branch, or if the PR closes without merging. Trying again takes a new reason and a new label.
- **A label covers what the issue showed when it was added.** A young version shown later needs a new one. It counts as shown once a later read of the issue confirms it was published, plus two minutes for clock differences.
- **When a label is refused, the issue says why**, once. For example: no write access, no reason before the label, a reason edited since, a young version the label didn't cover, a missing `releaseAge` exception (next point), or an issue that isn't a current decision.
- **A young version chosen through a vulnerability exception may need a second one,** a `releaseAge` exception, when the gate's own age proofs can't justify taking it early. The issue says so. A label added before that exception is merged isn't spent: it counts once it is. In npm, the fix also has to be the only npm move in its plan, and not of a package moved for what it bundles: [the others wait](#what-a-run-does).
- **Removing the label withdraws it:** review leaves the PR to its owner. So does a moved base that changes the decision or takes a young version the label didn't cover.
- **Who can forge a grant:** anyone who can edit issues, GitHub's Triage role included, can change the hidden record. Signed, an edited record reads as none, and it blocks new issues until a person restores it or closes the issue. With `records: trusted-editors` it's trusted, so give Triage only to people you'd trust with this label.

If verification finds a young version that planning didn't choose, nothing is published: the issue names it, and a later run tries again. An early attempt ends there, and needs a new reason and label.

**Upgrading from 0.10.x:** first close secure-it's open version-fix PRs by hand, keeping any human change you need. Review leaves a version-fix PR without a `Tracks` line to its owner, though a run can still match one to a fix it plans and take it over. Don't close its issues to start over: that dismisses their findings. The exception is the issues of earlier versions, which don't name their base branch: the [changelog](../CHANGELOG.md) says when to close those, and the draft PRs to close with them.

## What a run does

1. **Finds what fails.** It runs the gate's [`candidates --rule security`](../core/gate/reference.md#picking-a-fix-candidates) on the base branch, with the Gradle build [sandboxed](#isolation).

2. **Groups the fixes.**

   | PR | Holds |
   | --- | --- |
   | Routine | Every fix that isn't a major, across npm, Gradle and Actions |
   | One per major | One package, with all its failing copies if any needs a major, and whatever must move with it |
   | Malware | Every malicious package together. While malware remains, nothing else runs; if one can't move, nothing is planned |
   | Young | Each group that needs a young version, apart from the rest, so it doesn't hold back the others |

   - **A package with a blocked copy is left out** and reported, without blocking other packages: no fix, or a publisher identity break. When the cause is a check that failed, the repository also counts as failed.
   - **Strict Gradle pins are the owner's.** A coordinate pinned with `strictly(...)` where the fix would act is blocked and reported, and the gate keeps failing until they decide. It's never used as the parent that carries another fix, either. Pins only elsewhere, such as Gradle's own on its embedded Kotlin, don't count.
   - **Young groups are as small as they can be,** so no young fix waits for another. Together: npm peers, a carrier and what it bundles, a root that needs another root's fix, and old-enough fixes that wait for the same young companion. Two young fixes that merely share a young companion stay apart: each PR proves the version its own requirements need.
   - **A failure never regroups them.** Each is planned alone and fails alone. If planning the old-enough batch fails, which npm fixes belong with the young ones is unknown, so young units with npm work fail too.

3. **Plans each move**, the smallest that works (`plan.ts`):

   | Ecosystem | Situation | Change |
   | --- | --- | --- |
   | npm | A direct dependency | Its range and lock |
   | npm | A transitive one that every parent's range allows, unless the row below applies | The lock, at exactly the target |
   | npm | A transitive one that a plain override in the root `package.json` keeps from the target | That override, raised, and its floor entry |
   | npm | One that a parent's range excludes, when a version of that parent in its own line admits the fix, is old enough or trusted, adds no advisory of its own and no malware, keeps its publisher and needs no override itself. Never for malware or a bundled parent | That parent too. Among several, the one that admits the most copies, then the lowest |
   | npm | Otherwise | A lasting override and a floor entry. The PR says why no parent could move |
   | npm | A copy its parent bundles | The carrier, to the version [the gate's carrier rule](../core/gate/reference.md#a-young-carrier-with-a-bundled-fix-npm) picks. One that would need an override is reported instead |
   | Gradle | A dependency the repository's sources declare | Its version |
   | Gradle | A transitive one, or one only a plugin declares, that a declared dependency brings in every affected configuration. Never for malware | That declaration, to its lowest version old enough, in its line, that brings the fix. Gradle proves it, in at most 6 resolutions per vulnerable module |
   | Gradle | Otherwise | A floor: an explicit dependency with `because(...)` and its entry in `.github/dependency-floors.json` |
   | Actions | Any | The pin, to the tag's commit |

   **npm peers move together.** Code reads the locked and candidate manifests for direct peer constraints in both directions. The fixes stay fixed; a companion that must move gets the lowest safe version of its own line that makes the set consistent, even if that's a lower one. An impossible set is blocked and reported with its conflicting ranges, and unrelated fixes go on. If a locked manifest can't be read, npm work is blocked, because its constraints are unknown.

4. **Looks at its open PRs.**

   | The open PR | What the run does |
   | --- | --- |
   | Has the same plan | Keeps it (`already-open`): review takes care of it |
   | Has another plan, and only the tool's commits | Redoes it from a clean base and appends the result as a normal commit |
   | Someone else pushed to it | Leaves it alone. An ordinary fix gets a PR of its own |
   | Moves a package that can't be decided now, because a check failed | Fails that unit and keeps the PR as it is |

   A PR taken early belongs to its exact decision: sharing a package with another, or a branch name, never transfers the grant. An attempt is recorded only when its unit is about to execute.

5. **Edits.** The tool resolves npm; the agent does the rest, with the [`secure-it` skill](skills/secure-it/SKILL.md).

   - **npm, by the tool, in a sandboxed copy of base.** It pins every planned dependency at its exact target, installs, restores the intended ranges and formatting, installs again and requires every target to land. A placement npm can't represent is reported, and nothing in that unit is published. In workspaces, npm can ignore a new pin for a locked package ([npm/cli#4834](https://github.com/npm/cli/issues/4834)); the tool then runs `npm update` for those names and refuses any copy that ends at an unplanned version.
   - **A dependency only young versions satisfy.** Code proves the requirement and pins the lowest stable, non-deprecated version; [the gate proves it again](../core/gate/reference.md#npm-dependencies-required-by-a-security-fix) on its own. The requirement and its reason appear in the PR. A fix chosen [through an exception](../core/gate/reference.md#--rule-security) can't justify one: when planning finds that it needs such a dependency, the plan fails until the dependency is old enough. So does one with any version still too new where that fix isn't the only npm move, or is of a package moved for what it bundles. No `take-early` label is spent on them.
   - **Everything else npm moves is npm's choice,** within the release-age window. `compare` judges each of those versions, and the PR lists the required ones.
   - **The agent never touches npm dependency fields or lockfiles.** Only a major may change code, or a manifest's scripts and config. In Gradle, its edit must resolve and declare exactly what the reference does: the base with the plan applied by Gradle itself.
   - **The skill asks it for** small edits in each file's style, no comment left false, the repository's own checks, the release notes each major crosses, and a PR text that maps advisories to packages and gives each major's verdict.

6. **Verifies before publishing** (`verify.ts`). All of this must hold:

   - `compare` passes against base;
   - every move landed everywhere it was planned, at exactly its target. Gradle must declare that target, and may resolve above it;
   - no targeted advisory affects what's left;
   - no other direct dependency or action changed, and only dependency files did, unless a move is a major;
   - the gate's own policy is untouched: its config, workflows, unplanned pins and exceptions, except [the entries the PR leaves unused](../core/gate/reference.md#exceptions-githubsupply-chain-exceptionsjson), which secure-it removes itself;
   - Gradle's declarations and constraints match the reference, strict pins included ([how, and its limit](../docs/security-model.md#secure-it-and-bump-it)). A configuration the gate ignores may fail to resolve, but only the way the reference does;
   - floors: compatibility ones never change, and security ones only as planned. When a security floor's record doesn't change, a planned plugin may add declarations of it, but every base declaration must remain, and what resolves must be at or above it. A location where it no longer resolves is accepted only if base didn't resolve it there either.

   **If it's refused,** the agent is asked once more, from base, with the reasons. If that fails too, a routine batch may retry once without the packages its problems name, along with their peers. The PR, its plan and the run report say what was left out, and the next run reconsiders it. A problem that can't be tied to a planned move gets no such retry, and malware, majors and fixes taken early are never reduced.

7. **Publishes draft PRs**, at most one per unit. A failed unit is reported, and the others go on.

   | Branch | For |
   | --- | --- |
   | `secure-it/<date>-security` | The routine |
   | `secure-it/<date>-security-young-<ecosystem>-<package>` | The routine's fixes to a young version, one branch per group that moves together. A major keeps its own branch |
   | `secure-it/<date>-<package>-major` | Each major |
   | `secure-it/<date>-malware` | Malware |
   | `secure-it/<date>-take-early-<label event>` | A decision taken early |
   | `secure-it/<date>-floor-removal` | [Floor removals](#removing-redundant-security-floors) |

   If the repository already has a branch with that name, a suffix such as `-2` goes at the end; a decision taken early ends its attempt instead.

   The tool adds the table of moves and a hidden plan to the agent's text, and keeps local paths out of it.

**Advisories only the package's own repository publishes** don't start a fix, malware aside: they're reported, and wait for a reviewed source. They still rule candidates out, and the plan names the ones they did ([how each source counts](../core/gate/reference.md#how-each-source-counts)).

## Removing redundant security floors

After the fixes, unless malware remains, a run checks which **security** floors are no longer needed, and removes those in a draft PR of their own. It never touches compatibility floors, nor mixes this with version fixes.

A floor goes only with proof: without it, every advisory it recorded stays absent from every resolved copy of the package. Each one is tried alone, then all of them together. If the joint result fails, it drops one floor from the set and tries again. An incomplete inventory, or missing advisory data for those packages, proves nothing. Kept floors and their reasons appear in the report and the PR.

- **npm.** In a scratch copy without the overrides, `npm install --package-lock-only --ignore-scripts` runs twice: on base's lockfile, which gives the files to publish, and without one, only to judge. The second matters because a lockfile can keep a fixed copy that npm wouldn't pick by itself. The floor also stays if that resolution brings a version base doesn't have with an unexcepted finding. No agent is involved.
- **Gradle.** An init script removes only the selected declarations, and the sandboxed inventory resolves again without dependency locks. A floor stays, with a reason, if its declaration was already used in resolution, if it's `strictly(...)`, or if any configuration fails to resolve. The agent then removes just those declarations from the build files.

**Verification** requires exactly the planned records and declarations to be gone, every other floor and direct version as in base, and `compare` to pass without the removed floors' advisories. It doesn't check a transitive copy that npm simply drops.

**Review** proves it again when the base moves. It closes the PR when base has no security floors left. If some remain but none can be removed, it reports an error and keeps the PR. Failed CI is reported, not adapted: there's no other legitimate edit. The PR stays open.

## What a review does

It follows the shared steps of [`core/tool-runtime`](../core/tool-runtime), with these of its own.

**When the base moved**, it plans again on the new base, the whole batch for the routine and only its package for a major:

| Result | Review |
| --- | --- |
| Nothing left to fix | Closes the PR |
| The same moves | Merges base and writes the npm files again. If the merge conflicts, the agent reapplies the rest and resolves it. Then it verifies and pushes |
| Another decision | Leaves the PR, says why on its issue, and the next run handles it |
| Something can't be decided, because a check failed | Keeps the PR as it is and reports an `error` |
| New malware on base | Other PRs can't verify until it's fixed |

**When CI failed**, the agent adapts the change, at most twice, and the result is verified before pushing.

**Ordinary PRs** become ready when every check that has reported is green, even if a required one hasn't started, unless the gate's cooldown holds them. If the PR's tree has an expired exception, the gate judges it again first, since its checks may have run while the exception was valid. A PR the gate now rejects stays a draft (`gate-rejects`, with the gate's reasons). If the reason is the exception, renewing or removing it on base makes review plan again. One already marked ready stays ready: rerun its checks before merging it after the exception's date.

**A PR taken early** stays a draft while any granted version is young, even if the gate's cooldown holds nothing. Green CI, or only the `cooldown` job red, reads as `held`. Once every version is old enough, review closes it and returns the label (`graduated`), and the next run plans again. If a person marks it ready, it's theirs, and review leaves it alone.

**A version-fix PR without a `Tracks` line** is left to its owner. Floor-removal PRs track no issue, on purpose, and have their own review.

## The cooldown warning

When a PR brings young versions, its description opens with a warning that the code writes, never the agent:

- each version, when it was published, until when it's held, and why it came early;
- for npm, its provenance, publisher changes and new install scripts, for information;
- that passing every check doesn't rule out malware;
- how a person can take it earlier: every other check green, the reason written on the PR, then the merge. Where the `cooldown` check is required, only someone allowed to bypass it can;
- granted versions the gate doesn't hold, because it sees them elsewhere in base. If only those are young, the `cooldown` check can be green, and merging early is still a person's call.

**Where the advisories appear.** For every held version that fixes something, a table shows what the dependency's own repository, GitHub's database and OSV each say now: the fix they declare, and whether they list the old and new versions as affected. Rows that no reviewed source backs any more are marked ⚠ and come first. A failed lookup reads "couldn't be fully checked", never "not found". This informs people; the comparison's verdict doesn't change.

**When it doesn't fit** in GitHub's description limit, the table loses its last rows, with a count, and the plan keeps all the evidence. If the body doesn't fit even without rows, the evidence is left out of the plan too, and those fixes are listed as unchecked. A body that still doesn't fit is refused before the push. The size budgets are conservative, so this can happen a little before GitHub's own limit.

## Isolation

Tokens, sandboxes, trust boundaries and npm's release-age exclusions are in the [security model](../docs/security-model.md#secure-it-and-bump-it). The exclusions apply to first edits, rebases, CI adaptations and the proof for removing a floor, and need npm 11.17.0 or later ([prerequisites](../docs/adopting-tools.md#prerequisites)).

## Setup

[Adopting the tools](../docs/adopting-tools.md) goes from the prerequisites to the schedules, and the [config reference](../docs/tool-configuration.md) covers every field. The config is `~/.config/leanish/secure-it/agent.yaml`; the default Keychain services are `leanish-secure-it-write` and `leanish-secure-it-read`. The write token needs **Issues: read and write**. The OSV-Scanner pinned in [`core/gate/tools.json`](../core/gate/tools.json) is installed out of the sandbox's reach and checked by sha256 before every run.

## Tests

To reproduce young Gradle fixes against a real Gradle, from the repository root:

```sh
SUPPLY_CHAIN_GRADLE_TESTS=1 SUPPLY_CHAIN_GRADLE_BIN=/path/to/installed/gradle npm test --workspace secure-it -- gradle-real.test.ts -t 'aligned security moves'
```

It uses a local POM repository and its own Gradle cache.
