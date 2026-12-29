# bump-it: reference

Every rule bump-it follows. New here? Start with the [README](README.md).

bump-it moves each dependency to the highest version that is at least seven days old (or the repository's `releaseAgeDays`) and adds no known advisory or malware. Packages in `trustedPackages` skip the wait; what they depend on doesn't.

**Code picks every version, writes the npm files, the Gradle wrapper and the action pins, and checks every edit** before opening a draft PR. The coding agent (Codex or Claude Code) edits Gradle declarations, and adapts code to major versions. If verification refuses its work in a `run`, it's asked once more, from the base, with the reasons; a second refusal fails that PR. A pass that only code did isn't retried. In a `review`, the first refusal already fails it, and nothing is pushed.

```bash
core/tool-runtime/run.sh bump-it run leanish/widget      # weekly
core/tool-runtime/run.sh bump-it review leanish/widget   # every few hours
```

## Run

It inventories the base branch, with Gradle builds in the sandbox; an incomplete inventory stops the run. Then it opens:

| PR | Holds |
| --- | --- |
| **Routine**, one | Every minor and patch of a direct dependency, the refresh of npm transitives, and the Gradle wrapper within its major |
| **Major**, one per package | That package's move, everywhere it's declared, and the companions its peers need |

Its branch is `bump-it/<date>-<topic>`, with the date in UTC, and with a suffix such as `-2` if the repository already has one with that name.

Action pins count as direct dependencies, and so do the CLIs of a Dockerfile when a configured npm manifest and lockfile list them: bump-it doesn't read the Dockerfile. Docker images don't.

One PR's failure doesn't stop the others. While malware remains, bump-it publishes nothing, unless only the package's own repository calls it malware, every reviewed source answered and the PR leaves it at the same version in the same place. When a reviewed source reports it too, as a vulnerability, the package that ships it can't have changed either, and in Gradle or for an action it's always blocked. `maxNewMajorsPerRun` (3 by default) caps new major PRs, never updates; the packages it defers go first next time. The report lists everything that failed, was deferred or couldn't be resolved.

### What it won't move

| Left alone | Why |
| --- | --- |
| Recorded floors | They're a minimum with a reason. Security ones belong to secure-it |
| Gradle transitives | They follow the dependency that brings them |
| Gradle coordinates pinned with `strictly(...)` where they're declared | The pin is the owner's. The notes list each one |
| Deprecated npm releases, as a target | One already in the base stays while nothing better exists. A major that would bring in a new deprecated copy fails |
| `@types/node` above the oldest Node the repository supports | Types for a newer Node would hide errors. The minimum comes from `engines.node`, `.nvmrc`, `.node-version`, `volta.node` and the `node-version` given to `actions/setup-node` or to a reusable workflow, written there or as `${{ matrix.<key> }}`; with none readable, it stays within its major. One already above is left for a person |
| Copies that can't be judged, such as those under complex scoped overrides | They stay at the base version, with a note |

### npm

**Peers first.** Before resolving, code checks the peer constraints between direct dependencies, both ways. The planned moves stay fixed. A companion that must move gets the lowest safe version of its own line that makes the set consistent, even if that's a lower one. An impossible set is left out and reported; for a major, that means the PR is `blocked`, because bump-it doesn't combine several majors in one.

**Then npm resolves**, in a sandboxed copy, with `--package-lock-only --ignore-scripts` and the release-age window:

- **A routine** installs the direct moves, then weighs every transitive copy within its dependents' ranges against one advisory snapshot, and pins the chosen versions until they all land, in at most four passes. The pins are temporary: the planned manifest is restored before the last install.
- **A major** installs only its own move and companions. Whatever else npm changes, `compare` judges.
- **A young version already in the lockfile** may stay: npm gets an exclusion for that package, which is reported. A routine also holds its transitive copies at their base versions, unless the package is trusted. A copy that can't be held may only stay, disappear, or move to a version that is old enough and not deprecated; anything else fails the PR.
- **Bundled copies** follow their carrier.
- **If a required target can't land,** or a new copy has no eligible version, that PR fails.

**Raising an override.** An exact override keeps its package at that version for good, so later fixes never arrive. A routine therefore raises an exact, top-level override that a security floor records to the newest eligible version of its compatible line. The PR notes `override minimatch 11.0.1 → 11.0.8 (security floor 11.0.1 stays)`, and every copy must end at that version.

- **It stays, with a note,** when another override rule names the package, the root or a workspace declares it directly, a copy is bundled, aliased, locked at another version or younger than the wait, or a lookup fails.
- **Never raised:** nested, version-qualified or object rules, `$` references, aliases, ranges, versions written with a `v`, `@types/node`, overrides in a workspace's manifest or without a security floor, and compatibility floors.

### Gradle wrapper

The tool updates the root wrapper itself; the agent never touches it. Within its major it joins the routine, and a newer major gets its own `gradle-gradle-major` PR, under the same cap.

- **Selection:** stable releases from services.gradle.org, not marked broken and old enough by `buildTime`. One with an invalid date is skipped, with a reason.
- **Advisories:** those that gradle/gradle's repository publishes. A candidate can't add one. If a range can't be read, the wrapper is left out entirely, because code can't tell which versions it affects.
- **Generation:** `./gradlew wrapper` runs twice in a sandboxed copy of base, with the target version, its official checksum and the current `bin` or `all`: once to select it, once to regenerate the jar and scripts. Any other changed file is refused.
- **Verification:** the exact bytes and modes of the four files, the official distribution URL and checksum, and the jar's checksum.
- **Not supported:** mirrors, custom URLs and prerelease bases. These, and a wrapper that can't be generated, are reported, and the other moves go on. One that is generated but fails verification blocks the PR. Wrappers outside the root are ignored, without a note.

### What the agent may do

It never changes npm dependency fields or lockfiles, and leaves the transitive changes the tool made. Only a major may change code, or a manifest's scripts and config. [Its skill](skills/bump-it/SKILL.md) asks for small edits in each file's style, no comment left false, the repository's own checks, the release notes each major crosses, and a PR text with `from → to`, each major's verdict and the checks run.

**A routine without Gradle declarations needs no agent,** and neither does a major that only moves the pin of the gate's own workflow. If a pin can't be rewritten in place, such as one written as a YAML alias, the agent gets it.

### Verification

Before publishing, bump-it removes [the exceptions the PR leaves unused](../core/gate/reference.md#exceptions-githubsupply-chain-exceptionsjson). Then all of this must hold:

- the gate's policy is untouched, except that removal;
- lockfiles and dependency fields are exactly the planned ones;
- Gradle declares exactly what was planned, and the rest, strict pins included, matches [the reference](../docs/security-model.md#secure-it-and-bump-it). A configuration the gate ignores may fail to resolve, but only the way the reference does;
- floors are unchanged, checked as in [secure-it](../secure-it/reference.md#what-a-run-does) (step 6), except the value of a raised override;
- action pins are correct, and the wrapper is byte for byte the generated one;
- `compare` passes, and its cooldown holds nothing. It runs last, so a report of local problems means it hasn't run.

### Its open PRs

| The open PR | What the run does |
| --- | --- |
| Has the same plan | Leaves it to review |
| Has another plan | Redoes it from a clean base and appends a normal commit. A major's adaptation is done again for the new target |
| Someone pushed to it | Leaves it alone and opens another |
| Moves something that can't be decided now, because a check failed | Fails that unit and keeps the PR as it is |

Other tools' PRs never stop it.

### What the PR shows

The hidden plan holds the moves and file hashes, never file contents. Two notes help you read a lockfile change:

- **Copies that only moved** from one path to another are shown as `moved`, but only when the lockfile graphs prove that no consumer changed version and the whole table fits. Otherwise there's a row per path. A major adapted to failing checks always gets those.
- **A package that the routine moves and that split** gets a note: `package-lock.json: rolldown went from one copy to 2: 1.2.19 at node_modules/vite/node_modules/rolldown, 1.3.2 at node_modules/rolldown`. Whether the extra copy is worth it is your call. The notes take up to 2,000 characters, and the rest are counted.

## Review

The [shared steps](../core/tool-runtime) leave human pushes alone and handle pending or green checks without a model. If the base moved, bump-it plans again, the whole routine or that major's package, before it reads CI:

| Result | Review |
| --- | --- |
| Nothing left to move | Closes the PR |
| Another plan | Reverts the old one and applies the new |
| The same plan | Merges base, applies the moves again, verifies and pushes. A major's code conflicts go to the agent, and a clean merge keeps its adaptations |
| Something can't be decided, or a major's peers are now blocked | Reports an `error` and keeps the PR for a later review |

**Failed CI:** a major gets at most two adaptations. A routine is only reported, and stays open.

Review reads each PR's own CI. The daily scan of the default branch is still the gate's job.

## Setup and isolation

The config is `~/.config/leanish/bump-it/agent.yaml`, which must name each repository; the default Keychain services are `leanish-bump-it-write` and `leanish-bump-it-read`. An installation made with setup has the owner in both: `~/.config/leanish/installations/<owner>/bump-it/agent.yaml` and `leanish-bump-it-<owner>-write`, for example. [Adopting the tools](../docs/adopting-tools.md) goes from the prerequisites to the schedules, and the [config reference](../docs/tool-configuration.md) covers every field. Nothing merges itself.

**npm 11.17.0 or later is required** whenever the run needs an age exclusion ([prerequisites](../docs/adopting-tools.md#prerequisites)). With an older one, that PR fails before any npm file is edited.

Which process gets which token, and what the sandboxes allow, is in [the security model](../docs/security-model.md#secure-it-and-bump-it). npm mirrors and other gaps are in [coverage gaps](../docs/coverage-gaps.md#limits).
