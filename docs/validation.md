# Validation evidence

Each section is dated with when its results were observed. The evidence supplements the automated
tests; it doesn't replace verification of a new plan or its current-head CI. It uses PAT mode (GitHub
App mode is deferred). Where an agent ran, it was Codex, except in the section on Claude Code.
Two of the fixture repositories are private; they appear as private-npm and private-gradle.

On 2026-12-24 the public fixture repositories were replaced with new copies. The numbers of their pull requests, issues and commits before that date refer to the previous repositories, which are no longer public.

## Gradle wrapper generation (E2) — 2026-10-07

bump-it opened the owner-approved wrapper fixture's PR #1, moving the official
root wrapper from **9.7.1 to 9.8.0**. The tool generated it twice under the sandbox
with `--no-daemon`, verified the distribution URL/checksum and official wrapper JAR
checksum, and recorded all four wrapper files' bytes and executable modes.
`gradlew` was unchanged; the other three files changed. The PR's `check` passed on
head `83f2850d3a3a91f3220efc10d29aa4d7410d2955`.

The run completed successfully with **zero skill calls and zero model tokens**.
This proves real wrapper generation and publication without a model, beyond the
earlier public-catalog selection checks and network-free unit tests. No fixture
source or private configuration is reproduced here. The PR was still unmerged
when this evidence was recorded.

## Joint unlocked floor removal (D2) — 2026-10-07

Real sandboxed probes and final secure-it verification ran on synthetic projects
using public packages. The Gradle probe used `--no-daemon` and disabled dependency
locking; npm resolved without its lockfile under the configured seven-day window.

| Fixture | Parent and unlocked resolution | Security floor | Compatibility floor | Result |
|---|---|---|---|---|
| Gradle | `org.apache.commons:commons-compress:1.27.1` resolves `commons-io:commons-io:2.16.1` in `:probeClasspath` | Commons IO 2.16.1 for CVE-2024-47554 / GHSA-78wr-2p64-hpwj | `commons-codec:commons-codec:1.17.1` | Security floor **REMOVED**, compatibility floor **KEPT** |
| npm | `express@4.21.2` requires `path-to-regexp@0.1.12` | path-to-regexp 0.1.12 for CVE-2024-52798 / GHSA-rhx6-c78j-4q9w | `ms@2.1.3` override | Security floor **REMOVED**, compatibility floor **KEPT** |

Both joint proofs passed. The computed removal was applied to separate copies;
final verification passed with no problems. No PR or package was published by
these probes.

The real java-conventions Guava probe also exercised the refusal path: the
security floor was **retained** because its parents still resolved vulnerable
Guava without it. A successful removal on a fixture is not permission to remove
that repository's still-needed floor.

## Real runs on the fixture repositories — 2026-10-12

supply-chain v0.4.2 ran for real on the owner's fixture repositories, private test inputs kept out of regular
passes. Heads, costs and details were recorded in each one's `VALIDATION.md`:
gradle,
npm-actions,
npm-bundles,
conventions and
bump-it-wrapper.

- **Majors that need code.** secure-it adapted code while building a security major
  (gradle case 12: SnakeYAML 1.33 → 2.0) and during review after a later break (case 17).
  bump-it adapted failing majors during review (gradle case 11: JUnit 6; npm-actions case 16:
  glob 13). Each review sequence ran `rebased` → red CI → `adapted` → green → `marked-ready`.
- **npm selection.** bump-it capped `@types/node` at 24 from `engines.node` and the CI matrix
  (npm-actions case 13), skipped the deprecated mimic-fn 5.0.0 for 4.0.0 (case 14), moved stylelint
  16.17.0 → 16.18.0 inside the stylelint-order 8.1.1 major for its peer range, and blocked a
  stylelint 17 major no installed plugin accepted (case 15). A first seed of case 15 failed
  verification on the npm publisher-identity check (`file-entry-cache`/`flat-cache` moved to
  another repository), as intended; it was re-seeded.
- **Renames.** The fixtures were renamed from `test-*`; a read-only check confirmed all 28 open
  tool PRs were still recognised, and real reviews plus a full pass found no duplicates.

## Strict pins on a new fixture — 2026-10-13

The `strictly(...)` handling ran for real, from its branch, on
supply-chain_TEST_strict, whose
`EXPECTED.md` lists nine cases (strict declarations, a strict constraint, a strict pin in one configuration only, a
strict vulnerable version, a strict parent, a strict security floor, and an inactive strict branch).

- **secure-it** blocked and reported the fixes of strictly pinned coordinates (snakeyaml, commons-io, guava,
  jackson-databind), floored okio and jackson-core instead of moving their strict parents (okhttp,
  jackson-databind), kept the strict commons-compress floor, and fixed the plain ones (commons-text, commons-lang3).
- **bump-it** moved only the plain declarations (commons-lang3, commons-text and the active joda-time line), left
  the inactive `strictly` line byte for byte, and noted each pin.
- **A finding:** Gradle pins its embedded Kotlin strictly on every buildscript and settings classpath; the first run
  treated that as the owner's pin and blocked fixing kotlin-stdlib on the runtime classpath. Pins now count only in
  the configurations a change touches; the second run floored kotlin-stdlib (its parent okhttp is strict).
- No PR changed a `strictly` line; CI passed on all three PRs.

## Claude Code as the agent — 2026-10-14

Both tools ran with `codingAgent: claude-code` (`claude-haiku-5-5`, effort `high`) on
supply-chain_TEST_strict, from the branch that adds it.

- **bump-it** published the routine (#4): the plain
  declarations and the wrapper moved, every strict pin was left alone, and the PR text named its checks with their
  results and no local paths.
- **secure-it**, first run: the agent declared the new okio, jackson-core and kotlin-stdlib floors with
  `strictly(...)`, and verification refused both units. The skills now say floors use a plain version, never `strictly`.
- **secure-it**, second run: the floor was plain, but its `because(...)` said "okhttp is strictly pinned", and the
  check refused any line containing the word. It now looks for `strictly` in a line's code only, outside strings and
  comments.
- **secure-it**, third run: published the security batch with its floors
  (#5) and the okio floor
  (#6), and blocked the four strictly pinned
  coordinates as before.
- CI passed on all three PRs.

## Release review findings, closed in 0.5.2 — 2026-10-14

The 0.5.1 release review found six ways verification or the gate could let something through; all predated 0.5.0.
Each is closed by refusing the case visibly rather than handling it in full, and each fix has a test that fails without
it (checked by removing the fix):

- **Edits published unverified.** A process left running could change the working tree after verification. Both
  tools now verify a snapshot commit and publish exactly its tree; a real-git test writes after the snapshot and
  publication refuses, pushing nothing.
- **Symbolic links.** A changed path that is a link (mode 120000 in the snapshot), a directory replaced by one
  included, fails verification in both tools.
- **Mutable GitHub Actions releases.** Only an immutable release dates an action; a mutable one fails the gate and
  bump-it notes why it skips it.
- **Gradle configurations appearing during resolution.** A real-Gradle fixture (`SUPPLY_CHAIN_GRADLE_TESTS=1`) makes
  one configuration resolvable from another's resolution; the inventory left it out before, and now fails.
- **Same-version npm artifacts.** A lockfile entry that keeps its version but changes `resolved`, `integrity` or
  bundling fails the gate.
- **`strictly` in string interpolation.** A line with a Kotlin or Groovy `${…}` that mentions `strictly`, or an
  interpolation that doesn't close on its line or holds comments, escapes or triple-quoted strings, fails the
  strict-pin check. The final review's bypasses (a comment, an escaped quote and a nested Groovy triple-quoted string
  hiding where the interpolation ends) are regression tests.

## Release-candidate review of 0.5.2-rc.1 — 2026-10-15

The candidate pass for `v0.5.2-rc.1` (`4f75b1b`) recorded 52 commands, 0 failed, running both tools on the real
adopting repositories and all six fixture repositories.

Sol reviewed the candidate unprimed; Astra then critically reviewed those findings. The second pass kept the three
blocking findings below, rightly overturned the bundle finding as already-documented scope, and found nothing new:
per the [release review rule](releasing.md), its worth this time was the overturn.

- **Shadowed npm lockfiles — blocking, fixed by refusal.** A selected `package-lock.json` with a sibling
  `npm-shrinkwrap.json` in head fails with instructions to list the effective lockfile. The selection never changes
  automatically; baseline discovery and missing-lockfile handling stay lenient.
- **`v`-prefixed compatible lines — blocking, fixed.** Configured numeric segments start after one leading `v` or
  `V`. Tests keep `v1.2.0` and `v2.2.0` in different lines and select the latter as an Actions major, not a minor.
- **Nested Kotlin block comments — blocking, fixed by refusal.** A nested `/*` in a changed Gradle build, settings
  or catalog file fails verification instead of letting comment boundaries hide a changed `strictly(...)` pin.
- **Aged bundle archive versus lockfile metadata — overturned.** This is already a documented limit in
  [what it handles](what-it-handles.md) and the [security model](security-model.md); no code change was made.
- **Two target lines of one action in one workflow — non-blocking limitation.** secure-it rejects the conflicting
  planned pins visibly. Documented for a person to update them by hand.
- **Immutable-release wording — documentation corrected.** The CI README and requirements now say that an
  action's age counts only from an immutable GitHub release, matching the existing policy.

Mutation checks failed as expected: removing shrinkwrap refusal failed five selection, comparison and signature
tests; removing prefix normalization failed three line/selection tests; removing nested-comment refusal failed
three tests. Each source was restored byte for byte. These automated checks exercise the edge cases separately
from the candidate's real-repository pass above.

## Release-candidate review of 0.5.2-rc.2 — 2026-10-15

The candidate pass for `v0.5.2-rc.2` (`f4cfd8b`) recorded 52 commands, 0 failed, running both tools on the real
adopting repositories and all six fixture repositories.

Sol's unprimed review found the Groovy slashy-string strict-pin bypass and three non-blocking findings. Astra's
critical pass kept the bypass, narrowed/downgraded two findings, and added two blockers: a shrinkwrap replacing the
default lockfile and multiline TOML strict values. Under the [release review rule](releasing.md), this second pass
added concrete coverage beyond the first review and calibrated the non-blocking findings.

- **Implicit shrinkwrap replacement — blocking, fixed by refusal.** A root `npm-shrinkwrap.json` without explicit
  `npm.lockfiles` fails compare, scan and signature discovery, with or without a package lock beside it. Explicit
  shrinkwrap selection works; baseline discovery remains lenient.
- **Strict-pin approach — real parsers chosen over hand lexing.** Astra's multiline TOML finding is fixed in 0.5.2
  by parsing `*.versions.toml` with `smol-toml` and comparing the ordered strict key paths and values. Changed pins
  and non-parsing catalogs fail; unrelated changes beside unchanged pins pass. Sol's Groovy slashy-string finding
  is documented as a known deficiency for 0.6.0: string/comment forms the hand-written Kotlin/Groovy lexer doesn't
  understand can hide strict-pin changes in inactive branches. Active pins remain checked by the inventory and
  reference. At this review, version 0.6.0 planned to use the official parsers Gradle ships (its Groovy and Kotlin
  compilers). That plan was later superseded by the owner's decision to use Gradle's interpreted inventory and
  reference comparison only; see the [deliberate inactive-pin limit](coverage-gaps.md).
- **Scalar YAML aliases — non-blocking limitation.** An action pin supplied through a scalar anchor cannot be
  updated automatically; verification refuses it visibly. Documented for manual updating.
- **Mixed mutable/immutable releases — non-blocking limitation.** An undated mutable release in a fixing line
  prevents selecting that line even if an immutable fix exists; the existing problem explains the skip.
- **Agent checks — documentation corrected.** Checks run whenever the agent is invoked. Mechanical bump-it
  routines with npm/wrapper moves only verify dependencies and rely on PR CI for repository tests.

Removing the implicit-shrinkwrap refusal failed three discovery, comparison and signature regression tests. The
source was restored byte for byte; explicit shrinkwrap selection and lenient baseline handling are also tested.
Removing the TOML strict-value comparison failed the multiline-value regression: the changed pin was accepted.
The source was restored byte for byte before the full automated check.

## Release-candidate review of 0.5.2-rc.3 — 2026-10-15

The candidate pass for `v0.5.2-rc.3` (`33cc96f`) recorded 52 commands, 0 failed, running both tools on the real
adopting repositories and all six fixture repositories.

Sol's unprimed review found three blockers and one non-blocking issue. Astra's critical pass overturned the bundle
finding as already-documented scope (only the CI README's wording overpromised), kept the other two, and found that
one of them was also a regression in this release: per the [release review rule](releasing.md), it added the most
important finding of the round.

- **Symlinked workflow or action metadata — blocking, fixed by refusal.** A commit records a link as its target
  path, which the gate parsed as YAML with no `uses:`, while the runner reads through the link: actions behind it
  were never checked (pre-existing in the gate). The 0.5.2 snapshot made the tools' verification read commits too,
  so an inherited link also hid an unplanned action edit there, which 0.5.1's working-tree read had caught. Reading
  that metadata now refuses symbolic links in commits and working trees alike, inherited or new.
- **secure-it's branch numbering — blocking, fixed.** The `-2`, `-3` suffix was added before the topic was cut to
  60 characters, so a long topic whose branch was taken looped forever. Both tools now share one helper that cuts
  first, as bump-it already did.
- **Bundled lock metadata — overturned; wording fixed.** The CI README now says a bundled package is scanned as the
  lockfile records it, with the archive compared only where documented.
- **Partial release tags — non-blocking limitation.** bump-it can pick `v1.1`, which verification refuses for want
  of a full tag; documented.

Removing the metadata refusal made the symlink regression test fail; restoring the old branch numbering made the
long-topic test hang until stopped. Each source was restored byte for byte.

## Release-candidate review of 0.5.2-rc.4 — 2026-10-15

The candidate pass for `v0.5.2-rc.4` (`c70fda5`) recorded 52 commands, 0 failed, running both tools on the real
adopting repositories and all six fixture repositories.

Sol's unprimed review found four blockers and one non-blocking limitation. Astra's critical pass compared each with
0.5.1 and split them: two were made worse or newly reachable by 0.5.2, three were already in 0.5.1. Every round so far
had found three or four more pre-existing findings, so the owner chose to block this release only on what is new or
worse than the deployed 0.5.1 and to document the rest as known deficiencies, fixed next. Astra's comparison against
0.5.1 is what made that decision possible: per the [release review rule](releasing.md), its worth this time.

- **Linked directory over action metadata — regression, fixed.** rc.3 refused a linked metadata file but not a linked
  directory above it: a commit has no file there, so the gate reported a missing local action (pre-existing), and the
  tools' snapshot verification missed an edit behind it that 0.5.1's working-tree read had refused. Every directory
  above the file is now checked too.
- **secure-it PR recognition — partly newly reachable, fixed.** Recognition compared branch topics, which are cut and
  made branch-safe. Two packages could share one (`@scope/foo`, `scope-foo`; pre-existing), and rc.3's numbering made
  a cut, numbered branch reachable that recognition then missed, opening another PR each run. PRs are now recognized
  by the unit their recorded plan names.
- **Carried as known deficiencies** ([coverage gaps](coverage-gaps.md)): a Gradle wrapper release a malware advisory
  also covers, deprecated transitives a bump-it major brings in, and npm aliases without a version (non-blocking).

Removing the parent-directory check failed the linked-directory test; restoring branch-topic recognition failed both
recognition tests. Each source was restored byte for byte.

## Release-candidate review of 0.5.2-rc.5 — 2026-10-15

The candidate pass for `v0.5.2-rc.5` (`287637b`) recorded 52 commands, 0 failed, running both tools on the real
adopting repositories and all six fixture repositories. The review blocked only on what is new or worse than 0.5.1.

Sol's unprimed review found one regression, from rc.4's parent-link check: asking git about a file's parents also
lists their other entries, so an unrelated linked sibling (`.github/notes-link`) failed the whole inventory, where
0.5.1 read it. Astra's critical pass confirmed it, found no other regression, and warned that comparing the paths as
written would miss `uses: ././linked`: per the [release review rule](releasing.md), it improved the fix rather than
adding a finding. Only entries that are the file or one of its parents now count, compared after dropping `.` and
empty segments; a `..` segment is refused, since a link before it decides where it leads.

Removing the exact-path filter failed the sibling test; keeping `.` segments failed the `././linked` case. Each source
was restored byte for byte.

## Release-candidate review of 0.5.2-rc.6 — 2026-10-15

The candidate pass for `v0.5.2-rc.6` (`e6229ed`) recorded 52 commands, 0 failed. Sol's unprimed review found one
regression: reading the base with the same link refusal as head made a PR that replaces inherited linked metadata
with the file fail the comparison, so the repair could never pass, where 0.5.1 compared it. The base is now read as
before (a commit gives a link's target path, with no uses), so head's uses count as changes; head stays strict. From
this candidate on, Astra's pass runs only on a candidate Sol finds clean, as the final validation. Making the base
strict again failed the repair test; the source was restored byte for byte.

## Fixture coverage

What the fixture repositories exercise, by evidence state. Case identifiers refer to the expectations
kept outside the fixture repositories, alongside validation evidence, for human and release validation.
Keep these records outside the tool agent's workspace when running fixture trials.

- **real tool run:** the tools ran for real and the outcome is recorded.
- **real tool run, branch only:** the tool's branch is recorded, not its CI or comparison results.
- **seed/probe:** seeded and probed locally; no tool-run outcome recorded yet.
- **unit tests only:** no fixture end-to-end evidence; covered by this repository's tests.

| Behaviour | Fixture case | Evidence |
|---|---|---|
| Gate: new findings fail, inherited ones warn; finding identity | gradle 4, npm-actions 7; npm-bundles A | real tool run; npm-bundles: branch only |
| Gate: default-branch scan; PR judged when it changes | gradle, npm-actions, bump-it-wrapper (push and PR runs); npm-bundles, conventions | real tool run; npm-bundles, conventions: branch only |
| Malware fails and can't be excepted; malware repairs first | — | unit tests only (no real malware can be published) |
| Release age and cooldown hold; proven young fix | npm-bundles A (young carrier) | real tool run, branch only (held draft); its retirement wasn't checked |
| npm required young-dependency proof | — | unit tests only |
| npm publisher identity | npm-actions 7 (minimist blocker), 15 (first seed) | real tool run |
| npm signature or provenance failure | — | unit tests only |
| Actions pins: full SHA plus release tag | gradle 8, npm-actions 8; conventions 8 | real tool run; conventions: branch only |
| Gradle inventory: buildSrc, plugins, configurations | gradle 3/5; conventions 1/5 | real tool run; conventions: branch only |
| Gradle declared versus resolved | gradle 10 | seed/probe |
| npm root and nested copies of one package moving independently | npm-actions 10 | seed/probe |
| secure-it npm direct fix | npm-actions 7 (JSON5) | real tool run |
| secure-it npm parent search, override and floor | npm-actions B, 7 (glob/minimatch) | real tool run |
| secure-it bundled fix through its carrier | npm-bundles A | real tool run, branch only |
| secure-it Gradle parent search and floor | gradle 4/C (consumed seeds; re-seed steps retained outside the fixture repositories) | real tool run |
| secure-it floor removal | gradle (#13) | real tool run (#13 marked ready, CI green) |
| `strictly(...)` pins left to the owner (both tools); Gradle's own Kotlin pins not counted | strict 1–9 | real tool run, from the branch before release |
| secure-it verification retry | — | unit tests only |
| Major needing code, adapted while building the PR | gradle 12 | real tool run |
| Major needing code, adapted during review | gradle 11, 17; npm-actions 16 | real tool run |
| bump-it routine and separate majors | gradle 2/3/5, npm-actions 7/10, 8 | real tool run |
| bump-it `@types/node` cap | npm-actions 13 | real tool run |
| bump-it deprecated targets skipped | npm-actions 14 | real tool run |
| bump-it peer companions; impossible set blocked | npm-actions 15 | real tool run |
| bump-it Gradle wrapper | bump-it-wrapper | real tool run |
| bump-it young locked npm copies (0.4.1) and remembered aged moves (0.4.2) | — | unit tests only (a seed stops being young after seven days) |
| bump-it major cap and deferral | — | unit tests only |
| Human pushes left alone; a failed body update closes the PR; publication races | — | unit tests only |
| Local advisory cache | — | unit tests only (real passes use it) |
| Claude Code as the coding agent | TEST_strict | real tool run (see above) |
| Local paths kept out of published PR text | TEST_strict | real tool run: no local path in the three PRs; the cleanup itself is unit-tested |

## Automated checks and skips

`npm run check` runs the root tests, the regex lint and all workspace typechecks and tests. Some suites skip unless
their environment allows them. Report these skips separately from passed tests:

- **Real Gradle** (the gate's inventory coverage, reference and rate-limit tests, secure-it's floor-removal,
  parent-search and young-fix tests): only with `SUPPLY_CHAIN_GRADLE_TESTS=1`, which CI sets.
- **Seatbelt** (`runSandboxed`): only on macOS where `codex sandbox` can apply a sandbox inside the current process.
- **macOS only:** the launchd plist checks and `run.sh`'s contract tests.
- **Real Claude Code** (document-it's read limits): only with `DOCUMENT_IT_CLAUDE_TESTS=1`, which CI doesn't set. It needs
  a signed-in Claude Code and spends tokens. triage-it's are the same, with `TRIAGE_IT_CLAUDE_TESTS=1`.

The reusable workflow also inventories base/head and runs the gate on the exact PR candidate.

## Release-candidate review of 0.5.2-rc.7 — 2026-10-15

The candidate pass for `v0.5.2-rc.7` (`39f8965`) recorded 52 commands, 0 failed. Sol's unprimed review found one
regression, again from reading commits instead of the working tree: a linked `.github/actions` (or `.github/workflows`,
or `.github`) lists as the link itself in a commit, which the inventory's filename filters dropped, so the tools'
snapshot verification stopped reading the actions behind it where 0.5.1 had. The inventory now checks each root and its
parents for links before listing, outside a baseline. Removing that check failed the linked-root test; the source was
restored byte for byte. Two pre-existing gaps are documented in [coverage gaps](coverage-gaps.md): linked folders inside
`.github/actions`, and custom conflict-marker sizes.

## Release-candidate review of 0.5.2-rc.8 — 2026-10-15

The candidate pass for `v0.5.2-rc.8` (`c1022f8`) recorded 52 commands, 0 failed. Sol's unprimed review found two more
regressions from verifying a commit instead of the working tree: a submodule's files aren't in the snapshot, and the
linked-root probe of rc.7 failed a working-tree scan where `.github/actions/action.yml` is a folder. Since rc.3, each
round had found another way a link changed what verification reads (the file, a parent folder, the base, a root).

The owner changed the rule instead of adding another check: what this PR does with links is the tools' concern; links
already in the repository that the PR leaves alone are not. The tools now refuse an edit that adds or changes a link or
a submodule, or that changes anything an existing link, in the base or the edit, leads to (links in parent folders and
chains followed, a link leading outside the repository ignored, since nothing there is published). The gate reads links
as 0.5.1 did, a pre-existing gap now documented in [coverage gaps](coverage-gaps.md), and the per-file, parent, root
and baseline link checks of rc.3 to rc.7 are gone. A pre-existing lookalike-host finding (`notgithub.com` read as
GitHub) is carried to the next release.

Dropping the behind-a-link check failed both link tests; dropping the submodule check failed the added-links test;
following only the first link of a chain failed the chained case. Each source was restored byte for byte.

## Release-candidate review of 0.5.2-rc.9 — 2026-10-15

The candidate pass for `v0.5.2-rc.9` (`99f6f7b`) recorded 52 commands, 0 failed. Sol's unprimed review found that rc.9's
link resolution could be slipped past: it compared paths case-sensitively (`../TOOLS/recipe.txt` reaches
`tools/recipe.txt` on macOS), and it ignored links leading out of the repository, which can come back in through an
absolute path or `../<repository>/…`; v0.5.1 had caught the modeled edit. Paths are now matched regardless of case and
Unicode normalization, and a link leading out of the repository fails any edit. Sol's non-blocking finding, untouched
links in a loop failing every unit, is fixed too: a loop, or more links than a checkout follows, leads nowhere it can
read, so it's ignored. Removing the folding, ignoring outside links again, or failing on a loop each failed its test;
each source was restored byte for byte.

## Release-candidate review of 0.5.2-rc.10 — 2026-10-15

The candidate pass for `v0.5.2-rc.10` (`8cd14d4`) recorded 52 commands, 0 failed. Sol's unprimed review found that
rc.10's case folding still let a link through: lowercasing gives a final sigma (`AΣ` → `aς`) where the repository has
a medial one (`aσ`), which a case-insensitive checkout matches. Rather than fold names the way some filesystem might,
the rule now resolves links by exact name, and a link leading to a path the commit has only by another case or
Unicode form (compared with a folding looser than any filesystem's, so that no variant is missed) fails any edit;
a link whose target is missing under every name leads nowhere and is ignored. Replacing the loose folding with plain
lowercasing failed the sigma case, and disabling the variant refusal failed the case test; each source was restored
byte for byte. Sol also found a pre-existing Maven comparison gap (`1.0-0.1` equal to `1.0`), documented in
[coverage gaps](coverage-gaps.md).

## Release-candidate review of 0.5.2-rc.11 — 2026-10-15

The candidate pass for `v0.5.2-rc.11` (`ee0b3f9`) recorded 52 commands, 0 failed. Sol's unprimed review was clean, so
Astra ran the final validation, and found one regression: the TOML strict-pin check of rc.2 compared only each
`strictly` value and its key path, so changing the `module` beside it moved the owner's pin to another dependency,
which 0.5.1's line comparison had caught. Catalogs now compare every entry a strict version belongs to, whole, and the
entries whose `version.ref` names one. Dropping the `version.ref` part, or comparing only the values again, each failed
its test; the source was restored byte for byte. Astra also found that the link rule checks case variants only at the
final target, not through an intermediate link: new protection that is incomplete rather than a regression, planned
for 0.6.0 and listed in [coverage gaps](coverage-gaps.md). Per the [release review rule](releasing.md), the final
validation earned its cost this time.

## Release candidates of 0.6.0 — 2026-10-16

Each candidate ran a real pass with the fixture repositories (52 commands, 0 failed, apart from npm registry 502s on
rc.6 that passed on rerun), then two Haiku reviews, Sol unprimed and, on the clean candidate, Astra. Findings blocked
only when new or worse than v0.5.2.

- **rc.1 and rc.2 (`d1c5f11`, `0fd5e9b`)**: Sol found the Kotlin/Groovy strict-pin parsers could be bypassed or misled
  (rc.1: parser jars read from a cache the agent's sandbox can write, Groovy parameter defaults, inputs under `/tmp`;
  rc.2: columns counted in UTF-16 rather than code points, and calls enclosing a pin dropped). The owner chose to stop
  parsing build scripts: `supply-chain` interprets what Gradle resolves rather than parsing files. rc.3 (`70e1ccd`)
  was superseded before review.
- **rc.4 (`f41cefb`)**: strict pins through Gradle's inventory only. Sol found that the inventory didn't export
  dependency constraints, and that declarations without a version were dropped unnoticed.
- **rc.5 (`8096ff3`)**: Sol found that a rich strict range lost its `reject` without verification noticing, since the
  inventory didn't export rejected versions. Every rich-version facet is now compared.
- **rc.6 (`4499a1e`)**: Sol found two regressions: tightening the GitHub repository matcher lost scp-style SCM URLs
  without a user, and a project constraint on a root without a group aborted the inventory.
- **rc.7 and rc.8 (`84c536a`, `a77bdea`)**: further matcher forms v0.5.2 read (`git+ssh` with a colon, surrounding
  whitespace, numeric scp owners, `ssh.github.com`) were lost by each tightening. The owner kept v0.5.2's matcher
  instead; its host and port limits are in [coverage gaps](coverage-gaps.md).
- **rc.9 (`8ed5a32`)**: the matcher is v0.5.2's byte for byte, pinned by a 201-case fixture. Both Haiku reviews were
  clean; the gap-hunter ran v0.5.2 and rc.9 on 56 repository-lookup inputs with identical results. Sol found no
  blocker, and two defects v0.5.2 also has, for the next release: an unpinned action moved from an `env` map into a
  step of the same workflow isn't required to be pinned (the occurrence count is unchanged), and an optional root peer
  can skip the new npm deprecation check on a bump-it major. Astra, as final validation, confirmed both and their
  classification by running both versions and found nothing more: this time it confirmed rather than added.

v0.6.0 (`738ec35`) is rc.9 plus its release metadata.

## Release candidates of 0.7.0 — 2026-10-19

0.7.0 adds guided setup, so each candidate was accepted by installing it for real with `release --candidate` on the
fixture repositories: configure, enroll (existing tokens), verify-tokens, gate adoption (the fixture gate PR), test
runs, the app's scheduled task with its readback, and unattended runs from a Claude scheduled task (bump-it) and a
Codex automation (secure-it). Reviews followed the three steps; findings blocked only when new or worse than v0.6.1.

- **rc.1 (`c2739ec`)**: acceptance found that a fresh installation's sandboxed npm failed with `EPERM` (the cache
  directory didn't exist yet, and the sandbox can write inside it but not create it), and that `gate` rewrote the
  workflow's flow collections with extra padding. Fixed in #177.
- **rc.2 (`83131e5`)**: the Claude task ran unattended (12 commands, 0 failed, 18 PRs on GitHub). The Codex
  automation refused the prompt's completion-notification step, which Codex doesn't have: the prompt now says how
  each app waits for one long command (#178).
- **rc.3 (`467101c`)**: both Haiku reviews found nothing blocking. Sol, unprimed, found two blockers: fixture cleanup
  trusted a redirected repository (a renamed fixture could have had another repository's tool branches deleted),
  and batch summaries dropped review outcomes a person must see (closed after failing CI, held, no checks). Fixed in
  #179.
- **rc.4 (`ed6e0a3`)**: the Codex automation couldn't run the launcher: its sandbox blocks it (macOS sandboxes don't
  nest, and the launcher sandboxes repository code itself). `schedule` now prints each app's exact command rule (#180,
  #181). The Haiku reviews raised one point a real run overturned: a repeated `--owner` is already refused.
- **rc.5 (`f9a2cde`)**: both apps ran unattended (Claude 11 of 12, one transient failure that passed when rerun;
  Codex 12 of 12). Astra, as the final step, found what every earlier review missed: the task's folder was the
  release checkout, which a Codex automation can write, while the command rule runs that launcher outside its
  sandbox. Confirmed with `codex sandbox -P :workspace`. The fix (#182) gives each task its own private folder; on
  its PR the Haiku reviews added the creation race and the launcher reading its configuration from the caller's
  folder, and Sol added overlap with configured state paths and `link/..` paths resolved lexically.
- **rc.6 (`b2b934e`)**: the same sandbox probe denied every write to the release, its modules, the installation
  state and config. Haiku found nothing blocking; Sol, unprimed on a fresh thread, found that batch summaries hid
  coverage gaps that v0.6.1's reports showed. Fixed in #183.
- **rc.7 (`1d0da9e`)**: both apps ran unattended (12 of 12 each) and reported coverage gaps (31 and 30, matching the
  tools' reports); the Codex task folder stayed empty and the release checkout clean. Astra found no blocker and
  corrected one classification: a `HOME` with a trailing slash hanging guided setup is new in 0.7.0, not older.

Known limitations, for 0.7.1: that trailing-slash `HOME`; the task-folder overlap check doesn't catch a case variant
on case-insensitive APFS (in a config the person writes); a raw `ENOTDIR` when a task folder's parent is a file;
`core/setup` tests that assume a umask of 022; a batch error reaches the scheduled agent without its reason, by design.

What each step added: Haiku, cheap and fast, caught local defects in each fix (creation race, launcher cwd, a
contradiction in install.md, `CODEX_HOME`) and once was rightly overturned. Sol, unprimed, found the three
correctness blockers (rc.3's two, rc.6's gaps) and, on the fix PRs, the overlap and `..` cases. Astra was decisive
once: on rc.5 it found the sandbox escalation the others missed, by looking at the folder and the command rule
together; on rc.7 it confirmed.

v0.7.0 (`ec5d884`) is rc.7 plus its release metadata.

## Release reviews and candidate of 0.7.1 — 2026-10-20

0.7.1 ran the review steps on `main` before tagging a candidate, so that review fixes wouldn't each cost one. Each
round reviewed `v0.7.0..main`: two Haiku reviews, Sol unprimed on a fresh thread, then Astra on that thread. A
blocker was fixed on `main` through its own PR and the next round started over; findings blocked only when new or
worse than v0.7.0.

- **Round 1 (`5ae5ba2`)**: Haiku and Sol found nothing blocking. Astra found that keeping a green draft as
  `waiting-required` deadlocks a required check whose workflow starts only on `ready_for_review`, confirmed by
  running v0.7.0's and the candidate's review side by side. Fixed in #191: the draft is marked ready, with the
  outcome `ready-missing-required`.
- **Round 2 (`0227fa0`)**: Sol found that the gate's own major, now written by the tool without the agent, skipped
  the agent's workspace guard, while verification let a major change any file. Fixed in #192: a pass the tool writes
  alone may change only the files it wrote. On that PR, Haiku caught a first version that also tightened agent passes,
  and Sol a remaining manifest-field gap.
- **Round 3 (`a72cb49`)**: Astra found the same gap on conflict resolution of a routine pin PR, which also skips the
  agent but dropped what the tool wrote. Fixed in #193.
- **Round 4 (`e78dae2`, then `5331a85`)**: every Haiku round had flagged that a failed read of the required checks
  (a 5xx, a rate limit) kept a green draft as `error`, where v0.7.0 marked it ready. Fixed in #194: such a read counts
  as unknown, with a note and a warning. Sol and Astra found nothing blocking.
- **rc.1 (`5331a85`)**: both tools ran unattended from Claude scheduled tasks on the fixture repositories. secure-it
  ran 12 of 12. bump-it's first run failed on one repository; the new batch log named the cause, an HTTP 502 from
  `plugins.gradle.org`, and the rerun ran 12 of 12. Coverage gaps (30) matched the tools' reports, every PR they
  opened was green, the task folders stayed empty and the release checkout clean.

Known limitations, for 0.7.2: classic branch protection isn't read at readiness; `ready-missing-required` is listed
only on the tick that marks the PR ready; the batch log keeps raw tool output unredacted (private, 30 days).

What each step added: Haiku, in every round, raised the failed-read inconsistency that became #194, and on the fix
PRs caught a first fix's overreach and its documentation gaps; it was rightly overturned on calling the bypass-actor
exposure of a ready PR a blocker (v0.7.0 has it too). Sol, unprimed, found round 2's blocker and, on its PR, the
manifest-field gap that led to the exact tool-written boundary. Astra was decisive twice (rounds 1 and 3), both times
by comparing v0.7.0 and the candidate in memory.

v0.7.1 (`3f3a08d`) is rc.1 plus its release metadata.

## Release reviews and candidate of 0.7.2 — 2026-10-20

0.7.2 followed 0.7.1's order: reviews of `v0.7.1..main` on `main` first (two Haiku reviews, Sol unprimed on a fresh
thread, then Astra on that thread), then one candidate. It carries two secure-it fixes that the daily passes needed:
npm overrides in projects with workspaces ([npm/cli#4834](https://github.com/npm/cli/issues/4834), #199) and Gradle
floor removal beside default dependencies (#200).

- **Fix PRs**: on #200, Haiku's gap-hunter found that a first version, which cleared whatever the configuration
  gained at resolution, also dropped the defaults it inherits beside a parent's dependencies; Sol found it also
  dropped dependencies the build adds later. Both were checked with real Gradle against `main` and the fix.
- **Round 1 (`b223b11`, then `540c212`)**: Haiku found nothing blocking. Its note that materialization accepts a new
  copy at a vulnerable base version led to #201, an end-to-end test that verification still refuses it. Sol, unprimed,
  raised the late-addition case again; it fails visibly, so it was a known limitation. Astra found that it also let a
  wrong edit through: a late project dependency missing from the reference, deleted along with the floor, matched it.
- **Fix (#202)**: the configuration keeps its own dependencies minus the floors, and the filtered copy resolves fresh
  copies of what it inherited. Haiku ran its own Gradle builds; Sol found two more shapes (a copied `withDependencies`
  action clearing or changing the copy), both fixed on that PR. Each shape has a real-Gradle case that fails on
  v0.7.1, on #200's version or on an intermediate fix.
- **Round 2 (`a215b73`)**: Astra found nothing blocking. The pre-existing limits it and Haiku listed went to
  [coverage gaps](coverage-gaps.md) in #203, narrowed on Sol's review.
- **rc.1 (`e49f900`)**: both tools ran unattended from Claude scheduled tasks on the fixture repositories. secure-it
  ran 12 of 12 and published a floor removal (`TEST_gradle#359`) that passed the gate. bump-it's first run failed one
  unit on a GitHub push error (`fatal error in commit_refs`); a rerun of that repository ran with no failure. One gate
  run hit an HTTP 502 from Maven Central and passed on rerun. Coverage gaps (29 and 30) matched earlier candidates;
  every PR the tools opened was green except one held by the cooldown, as planned.

Known limitations, for 0.7.3: classic branch protection isn't read at readiness; `ready-missing-required` is listed
only on the tick that marks the PR ready; the batch log keeps raw tool output unredacted (private, 30 days); after
npm's update, a copy of an overridden name moved to a version the plan doesn't give it still fails the fix; the Gradle
floor-removal limits in [coverage gaps](coverage-gaps.md).

What each step added: Haiku's gap-hunter found the inherited-defaults regression on #200; its notes led to #201's test
and the documented limits, and it was rightly overturned on calling the new-copy case a bypass. Sol found three shapes
on the fix PRs (late additions, a clearing action, a mutating action) and narrowed the docs. Astra was decisive once:
the late project dependency that turned a visible failure into a wrong edit passing.

v0.7.2 (`81c683c`) is rc.1 plus its release metadata.

## Release reviews and candidate of 0.7.3 — 2026-10-20

The v0.7.2 passes still failed fast-uri in leanish-development and the incubator ("did not land exactly at 3.1.9").
fast-uri's dependents already admit the fix, so the plan moves the lockfile only (`npm-lock`), through a temporary
pin; npm/cli#4834 ignores that pin as it does a lasting override, and #199's `npm update` covered overrides only.

- **Fix (#208)**: install leaving any planned target unlanded triggers the update. Before review, a probe ran real
  secure-it from the branch on both repositories, stopped before the agent: the plan was fast-uri 3.1.8 → 3.1.9
  (`npm-lock`) and it landed; main failed there with the production error; the gate's `compare` passed the result,
  which changed fast-uri's three lockfile lines only. On the PR, Sol found the copy check had lost v0.7.2's coverage
  of every planned name; restored.
- **Round 1 (`d844bf0`)**: Haiku's notes became #209 (what the copy check covers). Its blocker, a young transitive
  version an update brings, was overturned: the gate's cooldown holds every version a change adds or changes. Sol,
  unprimed, found that checking every planned name in the final lockfile refused copies install moved legitimately,
  which v0.7.2 accepted. Fixed in #210: the check covers what the update itself moved, measured around it in each
  install pass; what install moves is judged as without an update.
- **Round 2 (`a55efc9`)**: Sol and Astra found nothing blocking; Astra's note added #211, a test variant that fails
  on v0.7.2.
- **rc.1 (`c7a8a1c`)**: secure-it ran 12 of 12; bump-it 11 of 12, one unit failing on an osv.dev network timeout; a
  rerun of that repository ran with no failure. Every PR the tools opened was green except fast-uri, held by the
  cooldown as planned. Coverage gaps (29 and 30) matched earlier candidates.

Known limitations, for 0.7.4: those listed for 0.7.3 under 0.7.2, and bump-it's 43,000-character limit on its PR's
plan section, which a large routine batch exceeded on leanish-development (pre-existing; the next pass fit).

What each step added: Sol was decisive twice (the lost coverage on #208 and the over-broad check in round 1), and
Astra added a discriminating test. Haiku's findings on this release were mostly overturned or documentation.

v0.7.3 (`cd10a45`) is rc.1 plus its release metadata.

## Release reviews and candidate of 0.7.4 — 2026-10-23

secure-it's fast-uri pass over leanish-development (#215) hit the 840 s agent limit once and took 797 s the next time.
The agent spent that time on this repository's own checks under the agent `git` guard. The guard started processes on
every call, which doubled real-git test suites in the sandbox, and it refused `-c credential.helper=` and
`git remote add`, which failed 23 release-installer tests. #217 made the guard check only pushes.

- **#217**: Sol reviewed four rounds of a version that still parsed `git config`, `git remote` and `-c`. Two Haiku
  reviews then found more ways around that parsing (abbreviated write options, values that look like keys). The owner
  chose to keep only the push check and leave the rest to the boundaries that already held: read-only git metadata,
  the read-only token, and a sandbox that can't read the Keychain. Astra asked to hold it over
  `-c remote.<name>.receivePack`, then agreed it doesn't block: the agent can run any command anyway, and can't write
  to GitHub without a credential. Measured in the sandbox:
  - agent-runtime: 33.3 → 18.5 s.
  - tool-runtime: 13.1 s with one timeout → 5.7 s.
  - setup: 23 failures → 395 passing.
- **Release reviews on main** (#218 added the CHANGELOG entry #217 lacked):
  - Haiku ×2: both flagged `-c credential.helper` as a credential route. Measured in the tools' write sandbox, it
    finds no credential. `security find-internet-password -s github.com` returns 44 there and 0 outside, and
    `git credential fill` with `osxkeychain` fails with 128. The real finding was that the docs credited "git reads no
    home or system config" instead of the sandbox (#219).
  - Sol, unprimed: no blocker. The CHANGELOG overstated what `receivePack` can't do (#220).
  - Astra: no blocker. One more overstated sentence: in a write run any command reaches the network, so what the
    read-only token rules out is writing to GitHub (#221).
- **rc.1 (`8bd29ea`)**: `batch` for both tools on all fixtures.
  - secure-it: 12 of 12, 9 PRs. bump-it: 12 of 12, 15 PRs.
  - Every PR was green except fast-uri 3.1.9, held by the cooldown until 2026-10-26 as planned.
  - The longest agent run was 173 s. On 0.7.3's candidate, one took 384 s; the rest were comparable.
- **Passes on v0.7.4**: two regular passes of both tools, 28 commands each.
  - Failures: secure-it on private-gradle in both, pre-existing since 2026-10-21 (a fix that brings jackson 3.2.4,
    younger than the wait). The second pass also had one Maven Central 502 on sqs-codec; a rerun found nothing to fix.
  - The agent had no work on leanish-development in either pass: fast-uri's PR was already open, and bump-it's unit
    needed no agent. #215 was then closed by hand so secure-it would plan it again (#225). The agent ran this
    repository's full `npm run check`, every workspace passing (setup's 395 tests included), in 169 s and 255K
    tokens, against 840 s (timed out) and 797 s with about 425K tokens on v0.7.3.

Known limitations, for 0.7.5:
- Those listed for 0.7.4 under 0.7.3, including bump-it's and secure-it's 43,000-character limit on a PR's plan
  section.
- The `git` guard doesn't recognise a push under an alias or one whose `receivePack` runs another command.
- The incubator's Claude Code runner keeps Claude Code's `/doctor` and its builtin plugins' skills (incubator#31).

What each step added:
- The owner's question about the guard's purpose turned a growing parser into one check.
- Haiku found the parsing holes that led there, but its release "blockers" were overturned by measuring in the
  sandbox.
- Sol and Astra each found an overstated claim in the docs; Astra's hold was settled on its own thread before merging.

v0.7.4 (`1ba1779`) is rc.1 plus its release metadata.

## Release reviews and candidates of 0.7.5 — 2026-10-23

bump-it and secure-it refused a PR whose plan section passed 43,000 characters. #227 writes the plan uncompressed
whenever the whole section fits (so v0.7.4 reads every PR it could have written), compresses it with brotli when it
doesn't, and cuts the people's part only if even that doesn't fit. A body over GitHub's 65,536 characters fails before
anything is published.

- **rc.1 (`2f6e174`)**: `batch` for both tools on all fixtures: secure-it 12 of 12 (9 PRs), bump-it 12 of 12
  (15 PRs). A Haiku review found that reading only the first plan marker, strictly, refused PRs v0.7.4 read: v0.7.4
  takes the first well-formed block. #228 restored that and cleared stray markers on rewrite; CodeQL then flagged the
  cleanup's regex as polynomial, replaced by a linear scan.
- **rc.2 (`55afa39`)**: the same fixture results. A Haiku review found the cleanup could delete a person's text next
  to a stray marker. Asked how much code the change added, the owner judged the cleanup dispensable: #229 removed it
  (`plan-blocks.ts` from 104 to 81 code lines), keeping v0.7.4's rewrite plus the body check. Sol accepted the
  rollback limit below.
- **rc.3 (`989e9ed`)**: the same fixture results. Every PR was green except fast-uri, held by the cooldown until
  2026-10-26 as planned; one TEST_gradle check was rerun after a plugins.gradle.org timeout. Haiku ×2 and Sol,
  unprimed: documentation only. #230 took Sol's wording for the rollback and body-size notes.
- **rc.4 (`d807fe5`)**: the CHANGELOG only. Astra, on Sol's thread: no findings.
- **Passes on v0.7.5**: two regular passes of both tools, 28 commands each, one failure each: secure-it on private-gradle.
  FasterXML's own repository advisories (2026-10-20, not yet in GitHub's database or OSV) affect jackson-core and
  jackson-databind 3.2.3, GHSA-m8xf-2cr7-77ph critical among them, fixed in 3.2.4 (published 2026-10-18). private-gradle
  gets both through `jackson-dataformat-yaml:3.2.3`, whose 3.2.4 is still under the wait, so secure-it planned a floor
  on 3.2.4, the young fix the version rule allows. The agent moved `jackson-dataformat-yaml` and added `jackson-bom`
  3.2.4 instead, and the gate refused both: young, and no fix themselves. The first pass also published the repin PRs;
  the second found nothing new.

Known limitations, for 0.7.6:
- After rolling back to v0.7.4, its review ticks act on PRs with a compressed plan block; remove duplicate blocks
  before rolling back (CHANGELOG).
- A hand-typed malformed `:br` block before the plan hides the plan.
- The early body check doesn't count the state markers (about 160 characters) added at publication, as before.
- secure-it's agent can replace a planned Gradle floor with a parent move. The gate refuses it, so the fix waits for
  the parent to age (private-gradle, above).
- The `git` guard doesn't recognise a push under an alias or one whose `receivePack` runs another command.

What each step added, with rough API-equivalent cost:
- Haiku, six reviews (about 3.5 to 6 minutes each, 25K to 46K tokens of context, cents each): the two findings behind
  #228 and #229.
- Sol: the design of the limit and its PR reviews (11 calls, about $7); unprimed on rc.3, documentation only (about
  $0.60).
- Astra: clean on rc.4 (about $4).
- The owner's question about the change's size removed the code each round had been fixing.
- Claude implemented the release; the strict read, the polynomial regex and the deleted text were all its own.

v0.7.5 (`310925f`) is rc.4 plus its release metadata.

## Release reviews and candidates of 0.8.0 — 2026-10-25

A project's own repository advisories are unreviewed: whoever controls the repository can publish one at will. From
0.8.0 they only detect and veto; a fix or a young version needs a reviewed source, GitHub's reviewed database or OSV
(#235). Held PRs open with a notice of where each advisory behind their young versions appears, the agent is asked
once more with the gate's refusal (#235), and secure-it opens one held PR per group of young fixes that can move apart
(#236). The policy change isn't backward compatible, so 0.7.6 became 0.8.0.

Every candidate with code changes ran `batch` for both tools on all fixtures, as a rule secure-it 12 of 12 (9 PRs)
and bump-it 12 of 12 (15 PRs); rc.2 and rc.11 below were the exceptions. Every PR was green except fast-uri, held by the cooldown until 2026-10-26 as planned. Then
Haiku ×2 reviewed `git diff v0.7.5` (sources only), Sol reviewed it unprimed on a fresh clone and label, and Astra
followed on Sol's thread when Sol found nothing. From rc.3, Sol double-checked every Haiku point Claude dismissed.
From rc.13, by the owner's call, a finding blocked only if it weakened a gate or aborted a run in a realistic case.
Wrong or missing data in the notice's edge cases became a known limit.

- **rc.1 (`e34d167`)**: Haiku's checklist found that when the agent's second attempt couldn't apply or threw, the
  unit failed before the reduced retry, which v0.7.5 published through. #237 restored it, along with a retry note two
  targets share and a guard against `.`/`..` in Actions names.
- **rc.2 (`2217c14`)**: secure-it 11 of 12: cleanup closed TEST_strict#51 a second before review listed it
  (`git fetch` 128), so later runs waited 90 s after cleanup. Haiku found three blockers: OSV ranges with consecutive
  or unsorted `introduced` events were misread, an unreviewed advisory on a version with a reviewed fix was dropped
  silently, and a held PR losing its claim closed saying nothing remained. #238 fixed all three.
- **rc.3 (`950156c`)**: Haiku found no blocker. Sol, unprimed, found two. The notice said every advisory was backed
  while another fix's evidence was missing, and its table could push a held body past 65,536 (a 70,707-character
  warning). Haiku had raised the size risk, and it had been deferred as a known limit. #239 lists unchecked fixes and
  bounds every name and version.
- **rc.4 (`e04d9c8`)**: Haiku and Sol found nothing. Astra found two. Advisory text could carry a plan block read
  before the verified plan (P1), and an own plan without a topic aborted the run (#240).
- **rc.5 (`6a375fb`) and rc.6 (`4d4d2ab`)**: rc.5 was clean for Haiku and Sol. Astra ran out of Codex credits. Four
  Haiku audits of the docs (the owner's ask) led to #241, which is docs only: rc.6 kept rc.5's runs and Haiku reviews.
  On rc.6, Sol found that one malformed journal aborted the run and that a reduced retry kept the omitted moves'
  notes (#242).
- **rc.7 (`a36048b`)**: Haiku and Sol found nothing. Astra found that the retry still kept a note naming a kept
  package. #243 attributes each note to its leading `name@version`.
- **rc.8 (`194b30f`) to rc.10 (`b257625`)**: Sol found a blocker on each:
  - rc.8: a young carrier's evidence left out its bundle targets, and lookups dropped aliases known from other
    versions (#244).
  - rc.9: split held units lost the joint plan two npm roots need for one exact companion, so both failed where
    v0.7.5 published (#245).
  - rc.10: the evidence could push the plan past 1 MiB and stop a verified fix (#246 writes the PR without evidence
    on a size error).
- **rc.11 (`5b66dd1`)**: one bump-it unit failed: the agent wrote text after its final JSON (a model flake). A rerun
  was clean. Sol found nothing. Astra found that `required` and excepted npm holds recorded no targets, so the
  notice could claim every advisory was backed (#247).
- **rc.12 (`ca25f7b`)**: Haiku and Sol found nothing. Astra ran out of credits. The owner then cut the notice down
  (#248): it reports only problems, records held targets in one place, and cuts its table to fit with ⚠ rows first.
- **rc.13 (`1b715b0`) to rc.17 (`6013c18`)**: Sol or Astra found a blocker on each candidate, the first three from size
  limits:
  - rc.13, Sol: a body with no rows left could be within the marker's length of the limit, so GitHub refused it
    after the push (#249).
  - rc.14, Sol then Astra: veto records could pass 1 MiB. Sol withdrew this as unrealistic; Astra reinstated it with
    one repository-only advisory over about 2,000 candidates and eight moves, 1.2 MB (#251). A Haiku docs audit led
    to #250.
  - rc.15, Astra: the body was sized before publication's cleaning, which lengthens short local paths (#252). CodeQL
    then flagged two existing regexes the change made reachable, now linear scans.
  - rc.16, Sol: #251's ten recorded vetoes could leave out the one that forced a young choice. #253 keeps the
    nearest on either side. The owner replaced exact sizing with raw budgets: 61,440 for fresh text and 65,280 for
    published text. The cleaned title and body are checked against the client's limits before any push.
  - rc.17, Sol: lockstep Gradle fixes (`failOnVersionConflict()`) were split, and both failed verification. #254
    resolves held Maven plans through Gradle's reference before splitting; the real-Gradle tests passed 10 of 10 by
    hand.
- **rc.18 (`a46ba49`)**: Sol found nothing. Haiku's gap-hunter found a blocker, which Sol confirmed: #244 let a
  carrier that fixes only its own advisories through the bundle proof, so a young version the young-fix rule refused
  passed. v0.7.5 refused it (#255).
- **rc.19 (`28699bd`)**: Haiku found no gate weakening, only one report-only gap (below). Sol and Astra found
  nothing. Astra confirmed the thirteen blockers from rc.4 to rc.18 were closed, with no other route to them.
- **Passes on v0.8.0**: the six fixture repins (`fixture-repin`) merged green.
  - Pass 1 (2026-10-25 21:44): 28 commands, no errors. bump-it opened the repins leanish-skills#40,
    java-conventions#100, private-npm#55, leanish-development#259, leanish-development-incubator#36, private-gradle#19 and
    sqs-codec#176. It also opened updates private-npm#54, leanish-development#258, leanish-development-incubator#35 and
    sqs-codec#175 (zstd-jni). On private-gradle, secure-it reported the jackson advisories behind 0.7.5's failures as
    repository-only and proposed no fix.
  - Pass 2 (23:39): 28 commands, no errors. It reviewed the four open update PRs, kept them current and published
    nothing new.
  - `main` of leanish-development failed the gate on fast-uri 3.1.8's four advisories while the held fix waited for
    the cooldown. The owner took the young 3.1.9 (#225, leanish-development-incubator#28), as the held PR intends.

Known limitations, for 0.8.1 (the release notes give each in full):
- The notice's cells escape `|` and `<` but no other markdown; plan notes escape none. The notice also trusts the
  evidence stored in the plan.
- Held bodies use raw UTF-16 budgets, which can cut rows, drop evidence or refuse a publishable body.
- GitHub's update store differs from create (262,144 against 65,536); the tools never send more than 65,536.
- A malformed optional field on a draft repository advisory fails the gate. v0.7.5 skipped drafts first.
- Evidence lookups have no run-level budget.
- A transient npm planning error or a Gradle reference failure can regroup held work.
- The all-candidates-vetoed message doesn't name the veto, and retry notes match by package name only.
- Gradle reference checks include `gradle.ignoreConfigurations`.
- A local `./../x` action read from the working tree can resolve outside the root (as in v0.7.5).
- New in 0.8.0: when a package's reviewed fix is blocked, secure-it's report leaves out an unreviewed-only finding on
  another version (the gate still fails on it).
- A non-malware repository advisory is dropped when OSV has the same id for the package, whatever its ranges (as in
  v0.7.5).
- New in 0.8.0: secure-it may pick a young own-only carrier the ordinary proof refuses. Verification stops it.

What each step added, with rough API-equivalent cost:
- Haiku, 99 runs (about $5.70, each 1 to 25 minutes, under 68K tokens of context): 36 release reviews (about $0.17
  per candidate), 51 on fix PRs, 6 docs audits and 6 on #235/#236. It found 5 of the 22 blockers first (rc.1, three
  on rc.2, rc.18), plus older issues: the Actions next-page host pin, fixed in 0.8.0, and the OSV-range drop above.
  It was clean on 12 candidates where Sol or Astra then found one.
- Sol:
  - 17 unprimed reviews (rc.3 to rc.19), about $11. rc.3's cost is unknown, and rc.4's is estimated.
  - The implementation thread, about $22 over 91 rounds: plans, reviews of every fix, a second opinion on each
    dismissed Haiku point, and #254, #255 and part of #253, which it wrote.
  - It found 12 blockers first. It withdrew rc.14's under Claude's argument, and Astra reinstated it.
- Astra, six reviews (about $24, one estimated): 5 blockers first, including the only P1, plus rc.14's reinstated.
  rc.19 was its only clean pass.
- The owner set the blocking bar and simplified the notice and the sizing (#248, #253). Size limits took three
  candidates (rc.13 to rc.15), and each of those blockers came from an earlier fix.
- Claude implemented the rest. Five blockers came from its own fixes in this release: #242 (rc.7), #244 (rc.18),
  #248 (rc.13), #249 (rc.15) and #251 (rc.16).

v0.8.0 (`10b09ec`) is rc.19 plus its release metadata (#256).

## Release reviews and candidate of 0.8.1 — 2026-10-26

0.8.1 splits the runtime: `@leanish/agent-runtime` becomes the shared core the incubator is to consume, packable for
npm (#268 to #272). It hardens the Claude Code runner and adds a required `confinement` (#268, #269). It also brings
small fixes from 0.8.0's known limits: draft advisories and `..` local paths in the gate (#263), secure-it's report
(#264), literal code spans (#267), `npm run clean` (#262), and docs consolidation (#265, #266, #273).

Most implementation PRs had a Haiku pair, then Sol; #264 had three Haiku runs, #266 and #273 none, some PRs shared a
Sol thread, and Astra reviewed #263 to #265 and #268 to #271. Astra blocked #264 once: the carrier refusal's veto
note sat in the reason verification reports, which a retry can publish in a PR body; 2daf8bb keeps it in planning's
report only. Astra also asked #265 to restore a dropped fact (Gradle's native constraints). Sol raised 8 findings on
5 PRs. All were fixed before merge except one on #262: its guard against a symlinked `node_modules` was replaced by
plain `rm -rf` commands, and Sol's final review accepted that `clean` can follow such a link to delete `.vite`.

- **rc.1 (`7b80fb7`)**: `batch` for both tools on all fixtures: secure-it 12 of 12 (9 PRs), bump-it 12 of 12 (15
  PRs), no failed command. Every PR was green except fast-uri, held by the cooldown (the review prompt gave its
  deadline as 2026-10-26T23:05Z). Haiku ×2 reviewed `git diff v0.8.0` (code only, at `f22696b`; the later changes
  were #264's fix, reviewed by Astra, Haiku and Sol, and the docs in #273, checked by Sol). They found no regression.
  Their seven points were dismissed and agreed by Sol. The checklist's one "blocker" (an outside `uses: ./..`
  aborting the run) was disproved: `git ls-tree` refuses paths outside the repository, so v0.8.0 aborted the same
  way. Sol, unprimed on a fresh clone and label, found nothing; Astra, on its thread, found nothing and confirmed
  #264's leak was closed.
- **Passes on v0.8.1**: the six fixture repins (`fixture-repin`) merged green.
  - Pass 1 (2026-10-26 19:52Z): 28 commands, no errors. bump-it now carries the repin inside each repository's
    routine PR. The repin-only ones merged: leanish-development#276, leanish-skills#41 and private-npm#57 (private-npm's CI is off at
    the owner's request). The ones that also move other dependencies merged on the owner's OK: sqs-codec#178 and
    java-conventions#101 once green (the latter's supply-chain check first failed on a POM lookup with HTTP 429 and
    passed on a rerun); leanish-development-incubator#37 and private-gradle#20, whose CI is off, after local checks
    passed (the incubator's workspace checks and CDK synthesis, private-gradle's Gradle build; the incubator's LocalStack
    integration job wasn't run).
  - Pass 2 (20:55Z): 28 commands, one failed: bump-it's routine run on sqs-codec stopped when the Claude CLI hit
    its session limit. Its bump-it half rerun after the reset (22:24Z): 14 commands, no errors. It opened
    leanish-development-incubator#38 and sqs-codec#179, merged once green (sqs-codec's 12 checks; the incubator
    checked locally).

Known limitations, for 0.8.2 (listed in [coverage gaps](coverage-gaps.md) and the runtime's README):
- secure-it's report keeps a blocked package's unreviewed-only findings only for the copies blocked themselves.
- bump-it's plan table cells aren't literal.
- Two bump-it topics with the same branch name in one run make the second unit fail visibly.
- A local action reached through a symbolic link pointing outside the repository is read from the working tree.
- The agent runtime's `restricted` confinement relies on Claude Code's file-tool permissions beyond `readDenied`.
- Its `check-runs-then-jobs` mode reads a 403 without rate-limit headers as missing permission.

What each step added, with rough API-equivalent cost:
- Haiku, 26 runs (about $1.00, at most 67,053 prompt tokens each): its points led to changes on #263, #264, #265
  and #267. It found no blocker first, and its release pair's only claimed blocker was disproved.
- Sol, 33 completed calls of 34 attempts (about $5.70): 8 findings on 5 PRs, including #267's two change requests;
  nothing on rc.1 unprimed. Its plan thread triaged the release's scope.
- Astra, 6 reviews (about $20.50): one blocker (#264) and one documentation correction (#265). It approved rc.1.
- Claude implemented the release (main session about $87, an upper bound; sub-agents about $14.50). Ten of the issues
  reviewers found came from its PRs; none reached rc.1 except #262's accepted `clean` behavior.

v0.8.1 (`fab31b9`) is rc.1 plus its release metadata (#274).

## Release reviews and candidate of 0.8.2 — 2026-10-27

0.8.2 fixes four of 0.8.1's known limits: bump-it's literal plan cells and branch names kept per run (#278), a
working-tree read that symbolic links lead outside the repository refused (#279), and secure-it's report keeping the
notes of every copy of a blocked package (#280). It also consolidates small pieces: Actions-gap wording and one CI
read per review (#281), the final description checked before any remote effect (#282), and the vetoed versions named
in verification's carrier refusal (#283). Four more limits are documented, with a characterization test for the identity baselines (#284).

Each PR had a Haiku pair, then Sol; Astra reviewed only rc.1. Sol raised one finding (#280: a peer veto after
`selectWork` still lost the notes of the package's other copies, fixed in 651354b) and one documentation correction
(#284: the baselines carry no provenance either). On #282 it called a wiring test for the early refusal optional;
it was added. Haiku's points on #278, #279 and #284 were dismissed with Sol's agreement.

- **rc.1 (`b87bdbc`)**: `batch` for both tools on all fixtures: secure-it 12 of 12 (8 PRs), bump-it 12 of 12 (15
  PRs), every PR green. secure-it opened one PR fewer than on 0.8.1 because fast-uri aged into the routine PR. Haiku
  ×2 reviewed `git diff v0.8.1 v0.8.2-rc.1` and raised three points, settled with Sol. The gap-hunter found a new
  abort: with `--head worktree`, a repository whose `gradle/libs.versions.toml` links outside it now fails the run,
  where v0.8.1 read the outside file. Sol and Astra kept it as a deliberate exception to the release rule: what lies
  outside isn't the repository's, normal CI compares commits, and the CHANGELOG and README say so. The other two
  points (uncapped notes in the run report, the workflow pin) were dismissed. Sol, unprimed on a fresh clone and
  label, found nothing; Astra, on its thread, found nothing.
- **Passes on v0.8.2**: the six fixture repins (`fixture-repin`) merged green.
  - Pass 1 (2026-10-27 01:55Z): 28 commands, no errors. Its seven PRs only repin the released workflow:
    leanish-development#287, java-conventions#102, sqs-codec#180 and leanish-skills#42 merged once green;
    leanish-development-incubator#39, private-npm#58 and private-gradle#21, whose CI is off, merged as they were.
  - Pass 2 (02:56Z): 28 commands, one failed: secure-it on private-gradle hit a DNS error (`ENOTFOUND
    plugins.gradle.org`). That command alone was rerun at 03:23Z: nothing to fix. The pass opened
    leanish-development-incubator#40 (aws-cdk 2.1145.0 to 2.1146.0, a devDependency), merged.

Known limitations, for 0.9.0 (listed in [coverage gaps](coverage-gaps.md)):
- Planning and verification read different publisher-identity baselines (0.9.0 aligns planning with verification).
- Held PR bodies keep raw length budgets.
- Transient errors can regroup held secure-it work.
- secure-it's Gradle reference checks include `gradle.ignoreConfigurations`.

The runtime's two adoption limits from 0.8.1 remain unchanged; see its README.

What each step added, with rough API-equivalent cost:
- Haiku, 16 runs (about $0.50, at most 67,254 prompt tokens each): no blocker; the rc.1 pair found the new abort that
  was kept on purpose.
- Sol, 13 completed calls of 14 attempts (about $2.30; the failed attempt's cost is unknown): one finding (#280) and
  one documentation correction (#284); nothing on rc.1 unprimed. Its plan thread set the scope and the details of
  each PR.
- Astra, 1 review (about $2.70): approved rc.1 and agreed to keep the symlink refusal.
- Claude implemented the release (about $25 for the PRs, fixtures and the release; about $36 for the measured window
  with the work around it, leaving out about $8 for the earlier plan draft). Two of the issues reviewers found came
  from its PRs; none reached rc.1.

v0.8.2 (`fe93583`) is rc.1 plus its release metadata (#285).

## Release reviews and candidates of 0.9.0 — 2026-10-27

0.9.0 settles four architecture candidates before the incubator adopts `@leanish/agent-runtime`, in nine planned
changes agreed with Sol: young versions judged in one gate module (#289), planning's identity baseline aligned with
verification's (#290), PR ownership decided in one module (#291), an agent-neutral `isolationPolicy` (#292),
`startRunReport` owning a run report's lifecycle (#293), the repository-advisory precedence (#294), held units no longer
regrouped by errors (#296), `gradle.ignoreConfigurations` in secure-it's reference checks (#295) and a regular-expression
lint (#297). Item 9's own gate found a tenth: npm's SLSA v0.2 provenance aborted the gate (#298). The candidates' reviews
found four more (#300 to #303).

Each PR had a Haiku pair, then Sol; most were written by a Claude sub-agent from a brief Sol had agreed, and read by
Claude before review. Sol raised nine P2 and one P3 on six PRs (#289, #290, #291, #293, #296, #301), all fixed before
merge; Haiku's real findings were fixed on eight PRs. One Haiku point on #302 (an identity outage reading as a quiet run)
became an amendment Sol agreed to: such a unit is reported under `errors`.

- **rc.1 (`ff0d769`)**: `batch` for both tools on all fixtures, with both adapters. Claude Code: secure-it 12 of 12
  (8 PRs), bump-it 12 of 12 after rerunning one repository whose units hit the Claude CLI's session limit (reported per
  unit). Codex: secure-it 12 of 12 (8 PRs), bump-it 12 of 12 (15 PRs). Every PR green. Haiku ×2 on
  `git diff v0.8.2 v0.9.0-rc.1` found no blocker (their points settled with Sol); Sol, unprimed, found nothing. Astra
  found a blocker: #294 kept a repository-only finding on the base, so it made a reviewed finding the head introduced
  look inherited, a PR passing with a warning that v0.8.2 failed. Fixed in #300: a reviewed finding inherits only from
  reviewed evidence.
- **rc.2 (`762e325`)**: Sol, unprimed, found a blocker and a minor point. Blocker: since #290 an ordinary npm fix's identity check reads its
  unit's carrier copy too, so one carrier's unreadable provenance (HTTP 503) aborted candidate discovery for the whole
  repository (#302: the unit is blocked and reported under `errors`). Minor, already in v0.8.2: a final-line write that
  fails made the stream's later `error` end the process with exit code 1 (#301; Sol then found two listener leaks on
  dead streams, fixed). Fixtures with Claude Code: 12 of 12 each, CI green on every open fixture PR.
- **rc.3 (`f0bf06f`)**: Sol, unprimed, found one major, a consequence of #302: review read a move lost to a failed
  identity check as work the base no longer needed, retiring valid PRs and deleting their branches on a provenance
  503 (an undecided malware fix retired the malware PR), and a run rewrote an existing PR without the undecided
  package. Fixed in #303: when a review recomputes a PR after its base moved, it keeps the PR while any publisher
  identity is undecided; a run doesn't rewrite a PR that moves an undecided package. Fixtures: the first attempt hit
  the Claude CLI's weekly limit (still logged in to the exhausted account; reported per unit); after the owner
  switched it, secure-it 12 of 12 (8 PRs) and bump-it 12 of 12 (15 PRs), CI green on every open fixture PR.
- **rc.4 (`34b9da0`)**: fixtures with Claude Code, secure-it 12 of 12 (8 PRs) and bump-it 12 of 12 (15 PRs), CI green
  on every open fixture PR; the adapters are unchanged since rc.1.
  Sol, unprimed on a fresh clone and label, found nothing; Astra, on its thread, found nothing.
- **Passes on v0.9.0**: the six fixture repins (`fixture-repin`) merged green.
  - Pass 1 (2026-10-27 18:29Z): 28 commands, two failed on infrastructure: secure-it on private-npm (`ENOTFOUND
    registry.npmjs.org`) and bump-it on private-gradle (GitHub's advisories API answered HTTP 500 for one unit). Both were
    rerun at 18:31Z, clean. Its seven repins came as PRs of their own: leanish-development#306, java-conventions#103,
    sqs-codec#181 and leanish-skills#43 merged once green; leanish-development-incubator#42, private-npm#59 and private-gradle#22,
    whose CI is off, merged as they were. Two dependency refreshes (leanish-development#305,
    leanish-development-incubator#41) are left for the owner.
  - Pass 2 (2026-10-27 19:32Z): 28 commands, each exited 0 and none reported `errors` (only
    notes); it opened nothing new and kept the two refreshes up to date.

Known limitations, for 0.9.1 (listed in [coverage gaps](coverage-gaps.md)):
- bump-it's Gradle reference checks still include `gradle.ignoreConfigurations`.
- secure-it compares a failure in an ignored Gradle configuration verbatim, so an export's absolute path can make the
  same failure read as different (it fails closed).
- A hand-built `IsolationPolicy` without a build cache root fails at the cache path rather than at its boundary.
- A carrier's other read failures and a direct peer's identity error still block quietly (`waiting`), not under
  `errors`.

The runtime's limits are in its README, including the `start` marker's failure notice written without a listener; the
incubator gets 0.9.0's runtime fixes only when it adopts the published package.

What each step added, with rough API-equivalent cost (about $209.5 in all, the sub-agents' cache writes priced at the
1-hour rate; about $197 at the 5-minute rate they were logged at):
- Haiku, 32 runs (about $1.55, at most 67,979 prompt tokens each): no blocker; real findings fixed on eight PRs, and
  the #302 visibility point that became its amendment.
- Sol, 38 calls (about $11.40): the plan and the architecture opinion, ten findings on six PRs, and, as an unprimed
  reviewer, rc.2's blocker and minor point and rc.3's blocker; nothing on rc.1 or rc.4 unprimed.
- Astra, 3 calls (about $11.50): the architecture opinion, rc.1's blocker, and a clean rc.4.
- Claude implemented the release with sub-agents (about $122 in the main sessions across two accounts, about $63 for
  eleven implementing sub-agents and four explorations). The candidates' reviews found four problems: three
  blocking regressions from earlier 0.9.0 changes (#294, #290, #302), caught by the release reviews and not by the
  per-PR ones, and one reporting problem already in v0.8.2, fixed during the release (#301).

v0.9.0 (`86f5f22`) is rc.4 plus its release metadata (#299).

## Release reviews and candidate of 0.9.1 — 2026-10-28

0.9.1 makes `@leanish/agent-runtime` ready for the incubator, publishes it from stable releases, and fixes four
problems set aside in 0.9.0, in eight PRs:
- isolation policies validated at their boundary (#310);
- bump-it's Gradle reference checks honour `gradle.ignoreConfigurations` (#311);
- the trusted-publishing workflow (#312);
- the run report's `start` notice written through the guarded write (#313);
- the exports and lazy credentials the incubator needs (#314);
- quiet read failures reported under `errors` (#315);
- Gradle failures compared without the export root (#316);
- npm re-hoists shown as moves in bump-it's table (#317).

The release review added a ninth, #318.

Each PR had a Haiku pair, then Sol. Claude sub-agents wrote the first versions and the main session read every diff.
From the afternoon on, Sol wrote the fix rounds (`--write`), and a fresh Sol label gave the final review. Sol raised 12
P2 and 2 P3 on #312 to #317, all fixed before merge. Four of them came from a fresh label after Sol's own fix rounds,
one on #316 and three on #317.

- **rc.1 (`3197eca`)**:
  - The Haiku pair on `git diff v0.9.0 6c9060b` found one real point. `prepare` in `publish-agent-runtime.yml` reads
    the `npm` environment, which GitHub lists under Actions read, without that permission. #318 added it before the
    tag. Its other points were settled with it.
  - Sol, unprimed, found nothing.
  - Astra found one should-fix: a release created before the merge commit's checks pass makes `prepare` fail, and
    nothing retries it. Settled with Sol as not blocking, since it fails closed and can be re-run. The release waited
    for those checks, and `releasing.md` now says so.
  - Fixtures with Claude Code: secure-it 12 of 12 (8 PRs) and bump-it 12 of 12 (15 PRs), with no `errors` and CI
    green on every open fixture PR. TEST_npm-actions#600 shows a re-hoist as two `moved` rows plus a copy gained.
  - The incubator passed its checks (856 tests), its local smoke run and `cdk synth` against the candidate's packed
    package.
- **Release**:
  - v0.9.1 (`293e9dd`) is rc.1 plus its release metadata (#319).
  - The GitHub release was created once `293e9dd`'s checks were green.
  - `publish-agent-runtime.yml` ran and stopped at the `npm`-environment check, before fetching or packing, because that environment doesn't exist yet;
    nothing was packed or published.
  - The owner published `@leanish/agent-runtime` 0.9.1 by hand, as with 0.9.0. The registry's shasum `e0bfcd22…`
    matches the tarball packed from the tag.
- **Adoption**: leanish-development-incubator#44 replaced the runtime's copied modules with the published package.
  - Haiku ×2 found one real point: a relative `XDG_CACHE_HOME` now failed `run-local`. It's now ignored, as the XDG
    spec says.
  - Sol, final, found a should-fix: a catalog credential mapped to `CLAUDE_CONFIG_DIR` made the package's refusal print
    the secret before redaction. The incubator now reserves the name; the package's message is for 0.9.2.
  - 861 tests, the smoke run and `cdk synth` pass.
  - Both of the Docker image's installs were reproduced locally with only the files it copies. A real `docker build`
    wasn't run.
- **Passes on v0.9.1**:
  - The six fixture repins (`fixture-repin`) merged green.
  - Pass 1 (2026-10-28, ending 21:03Z): 28 commands, none failed, none reported `errors`. As a patch, the repin came inside
    each adopter's routine PR.
    - Three moved only the pin and merged: leanish-skills#45 and java-conventions#104 once green, and private-gradle#22
      as it was, since its CI is off.
    - Four also refresh dependencies and are left for the owner: sqs-codec#182, leanish-development#321, private-npm#60 and
      leanish-development-incubator#43. leanish-development#321 shows the `ajv` re-hoist #305 had misreported, now as
      moves.
  - Pass 2 (2026-10-28 22:05Z): 28 commands, each exited 0, and none reported `errors`. It opened nothing new and kept
    the four refreshes up to date (leanish-development-incubator#43 adapted to the adoption).

Known limitations, for 0.9.2:
- A new occurrence of an action with no immutable release fails the gate (in [coverage gaps](coverage-gaps.md)).
- Publishing races the release's CI (in coverage gaps; `releasing.md` now says to wait for the checks).
- The runtime's `CLAUDE_CONFIG_DIR` refusal prints the variable's value; the incubator reserves the name meanwhile.

After the release, #322 changed the code behind the two open CodeQL alerts (both false positives); GitHub marked both
fixed at 21:49Z.

What each step added, with rough API-equivalent cost (about $105.6 in all, the sub-agents' cache writes priced at the
1-hour rate; about $99.6 at the 5-minute rate they were logged at):
- Haiku, 24 runs (about $1.01): real findings on most PRs. On rc.1, the missing `actions: read` (#318), which had
  also been raised on #312.
- Sol, 33 calls (about $11.13, 8 of them `--write` fix rounds): 14 findings on six PRs, the adoption's secret leak,
  a clean unprimed review of rc.1, and agreement on how Astra's finding was settled.
- Astra, 1 call (about $4.68): rc.1's only finding, the publishing race.
- Claude main session (about $47.7) and sub-agents (about $41.1): five Opus and three Sonnet implementers wrote the
  first versions. The main session wrote #312 and #318, cut and ran the candidate, released and repinned.

## Release reviews and candidate of 0.10.0 — 2026-10-29

0.10.0 renames the release-age exemption, judges a PR by the policy it lands, and runs the gate in fewer jobs, in
eleven PRs:
- `ownPackages` renamed `trustedPackages`, with the old name as an alias until 0.11.0 (#324, #326);
- this repository trusts the `actions` and `aws-actions` owners (#327);
- agent-runtime's `CLAUDE_CONFIG_DIR` refusal no longer prints the value (#328);
- a PR is judged by head's `releaseAgeDays` and `trustedPackages`, at the owner's request (#329);
- the production-install test keeps core/gate's nested dependencies (#331);
- tests for the workflow's guards, deprecation checks on new copies, and notes on policy changes (#332);
- stale docs fixed, one owner per repeated rule (#333, from an independent Sol and Astra survey);
- fixture passes per adapter from a script, and a bounded wait for CI before publishing (#334);
- a reviewed record's ranges clear versions the package's repository advisory names too broadly (#335);
- the gate in three jobs instead of five (#336), at the owner's request.

An exploratory PR for exact-version ignores (#325) was closed with the owner's OK, and `batch --agent` was paused.

Each PR had a Haiku pair, then Sol. Sol implemented most of them (`--write`: #324, #329, #332, #333, #335, #336); Claude
wrote #326, #327, #328, #331 and #334 and read every diff. On #335 a fresh Sol label found six points over three
rounds (alias contradictions, strict validation of anything that can authorize a drop, record identity, SemVer ranges,
alias bridges, notes in the tools' results), all applied.

- **rc.1 (`38652f7`)**:
  - Haiku ×2 on `git diff v0.9.1 v0.10.0-rc.1` raised eleven points, all dismissed and checked by Sol. Both flagged
    the same two: head's policy now judges the PR (#329) and head's build can rewrite base's inventory in the shared
    inventory job (#336). Both are the owner's decisions, documented in the security model. The gap-hunter also found
    that the code skips the immutable-release lookup for trusted actions while a comment said "only the wait"; not new
    (v0.9.1 skips it the same way), the wording is for 0.10.1.
  - Sol, unprimed, raised the same two weakenings and accepted them as the owner's decisions.
  - Astra found no blocker.
  - The gate through Actions, pinned to the candidate: a PR comparison on TEST_gradle#564 (green); default-branch
    scans on this repository (no Gradle, passes) and on TEST_gradle (fails only on snakeyaml GHSA-mjmj-j48q-9wg2,
    which the fixture keeps on purpose).
  - Fixtures, once per adapter (`fixture-pass.sh`): Claude Code (Haiku, high) and Codex (Sol, medium) each ran
    secure-it 12 of 12 (8 PRs) and bump-it 12 of 12 (15 PRs) with no failures, and every check on all 23 PRs passed.
    The first Claude Code attempt stopped at `batch`'s release check because the candidate wasn't installed yet; the
    script now checks that first.
- **Release**:
  - v0.10.0 (`d858e28`) is rc.1 plus its release metadata (#337).
  - `publish-agent-runtime.yml` stopped at the missing `npm` environment; nothing was published. The owner published
    `@leanish/agent-runtime` 0.10.0 by hand; the registry's shasum `85ab4413…` matches the tarball packed from the tag.
  - This repository's ruleset now requires `gate / supply-chain` and `gate / cooldown`; the bridge job is gone.
- **Repins**: the six fixtures (`fixture-repin`) and this repository's `released-supply-chain.yml` (#338) moved to
  v0.10.0. The adopters' repins and the runtime's adoption are tracked separately.
- **`trustedPackages` migration**: this repository and its fixtures renamed `ownPackages` to `trustedPackages`.

Known limitations, fixed for 0.10.1:
- `fixture-pass.sh` didn't check that the release is installed.
- Comments said trusted actions skip only the wait; they also skip the immutable-release lookup.

What each step added, with rough API-equivalent cost (about $98.6 in all):
- Haiku, 22 runs (about $1.0): real findings on most PRs; on rc.1, the trusted-actions wording.
- Sol, 34 calls (about $16.1, most of them `--write` implementations and fix rounds): six of the eleven PRs, the
  findings on #335, a clean unprimed review of rc.1 apart from the two accepted decisions, and the check of every
  dismissal.
- Astra, 2 calls (about $7.5): the docs survey behind #333 ($3.7) and rc.1's final review, no blocker ($3.8).
- Claude main session (about $74.0): planned, wrote five PRs, ran the reviews, cut and ran the candidate, released and
  repinned. No implementer sub-agents ran.
- The Codex fixture pass's agents had an API-equivalent estimate of about $1.9. The Claude Code pass had none, since
  no Haiku price was configured; Claude Code's own per-call estimate (`providerCostUsd`) was recorded per run but isn't
  summed here.

## Release reviews and candidates of 0.11.0 — 2026-11-04 to 2026-11-05

0.11.0 makes secure-it track findings in issues and wait before opening a version-fix PR. A trusted package's ordinary
fix still goes ahead right away, and a person with write access can take a waiting decision early with `take-early`
(#352–#356). Trusted packages wait when leaving malware (#351), and the `ownPackages` alias is gone (#357). The
simplification landed in #375–#377 and #379–#383, recorded in #384, all in rc.7; #378 names known planning causes in
unassessed issues. The other PRs fixed review findings and real-run problems, alongside the minimatch security update
(#367) and temporary exceptions for the young XML fixes (#389).

It took 26 candidates. Each was installed and run for real (`secure-it review` and `run` on this repository), had a
Haiku pair on the diff from the previous candidate, then a fresh unprimed Sol review; Astra ran only on candidates Sol
found clean. Fixture passes ran once per adapter on most candidates (Claude Code with Haiku medium, Codex with Terra
medium), through `core/setup/scripts/fixture-pass.sh` driven by the owner's bench wrapper, each compared with earlier
candidates' cells.

- **rc.2**: the real run on this repository opened duplicate issues, because GitHub's filtered issue listing lags its
  writes by seconds. Fixed by reading issues back by number (#366); rc.3's run closed the duplicates as superseded.
- **rc.3 to rc.22**: the reviews found wrong issue state and text (a waiting issue claiming a resolution, a candidate
  only undecided reported as refused, a dismissal's reach) and run-wide failures (a label's casing opening a duplicate
  issue every run, a sync failure reading as success in a batch). rc.18 fixed transferred issues, whose 301 deferred
  every unit (#396); rc.19 and rc.20 corrected the Issues-permission docs (#397, #398). Sol's rc.20 review was clean;
  Astra found an incorrect early-PR graduation comment, corrected in rc.21 (#399).
- **rc.23**: from here on, at the owner's request, a release review is one exhaustive pass that reports every finding
  at once. Sol found that the hidden record in an issue's description can be edited by anyone who can edit issues,
  Triage included. An edited record can widen an early attempt a writer authorized, while its label and reason stand;
  without one, it can still retire a draft early, resolve an issue falsely or track a dismissal wrongly. Fixing it
  needs record provenance; the owner made it a documented known limitation for the next release, and #402 kept
  notices and markers to the tool's own comments and documented Issues as a prerequisite.
- **rc.24 and rc.25**: #403 told another account's closing apart from the tool's, kept notices off foreign `Tracks`
  issues, and removed a retired PR from its issue's "In progress". #404 (rc.26) named every ecosystem in mixed titles
  and documented issues shared across base branches and recovery's stale retirement snapshot.
- **rc.26 (`73a5588`)**: from here on, at the owner's request, only regressions against v0.10.1 block; a tool that
  skips or delays something with a visible note doesn't. Haiku ×2 found no regression. Sol found none, and reported
  as not blocking that `take-early` can't reach an existing ordinary PR whose new base brings in a young version
  through a Gradle parent probe. Astra, challenging, called that case a regression and found the coverage-gaps line
  on already-present Maven versions overstated. After my rebuttal, Astra accepted both for 0.11.1: the stricter wait is
  intended, the verified PR is deferred visibly, and the unreachable authorization is a limit of the new
  `take-early`. Both fixture cells matched the references (12 of 12 tool+repo runs, 18 skill runs each, none
  failed); Haiku's 22 PRs were green, and Terra's after re-running gate jobs that failed on network errors (a Gradle
  read timeout, a 504 from services.gradle.org, a 429 from Maven Central).
- **Release**: v0.11.0 (`3d537dd`) is rc.26 plus its release metadata (#405). `publish-agent-runtime.yml` stopped at
  the missing `npm` environment again, so `@leanish/agent-runtime` is published by hand.
- **Repins**: the gate changed (#351, #357), so the six fixtures (`fixture-repin`) and the adopters moved to v0.11.0,
  this repository's `released-supply-chain.yml` included (#406). The incubator's repin stays open: its CI is off,
  so no CI ran on it.

Known limitations, for the next release ([coverage gaps](coverage-gaps.md#limits)): an issue's record is only as
trusted as whoever can edit issues; issues carry no base branch; a person using the token's account who closes and
reopens an issue after the recorded closing boundary can be mistaken for the tool's closing; review keeps a foreign
`Tracks` line's issue number; a recovered early PR isn't retired in the same run. Not yet in coverage gaps, recorded
here for 0.11.1: an existing ordinary PR whose recorded plan stays the same keeps `take-early` from being used when a
parent probe newly finds an induced young version; review says why it defers, and a later review updates it once the
version ages; closing the PR instead lets a later run open a new early PR through the issue, while a valid
`take-early` stands. The coverage-gaps line, and CHANGELOG 0.11.0, saying an already-present Maven version
publishes without a grant need the parent-probe qualification; that correction is planned for 0.11.1.

What each step added, with rough API-equivalent cost (about $594 counted; the first part is missing):
- Real runs: the rc.2 duplicate-issue blocker, which no review had found, and a clean check on every later candidate.
- Haiku, 1,535 requests (about $1.9): a few real findings on fix PRs (a README contradiction on #402, a missed
  wording on #399); every candidate-level point they raised was settled with Sol: dismissed, or
  accepted as a non-blocking limitation for later.
- Sol, 97 retained calls (about $384): candidate review findings and fix planning. The four-eyes logs keep only the
  last 100 calls, so the calls before 2026-11-04 17:29 (the simplification and rc.2 to rc.9) aren't counted.
- Astra, 3 calls (about $37): rc.20's incorrect graduation comment; on rc.26, the ordinary-PR limitation and the
  coverage-gaps overstatement, accepted for 0.11.1 after challenge and rebuttal.
- Claude main session (about $161 from 2026-11-04; the earlier session of the same day isn't counted): planned and
  wrote most fix PRs, ran the reviews, cut and ran the candidates, released and repinned.
- Fixture passes: 13 Terra cells (about $6.9) and 14 Haiku cells (about $3.1, Claude Code's own estimate).

## Release reviews and candidate of 0.11.1 — 2026-11-06 to 2026-11-07

0.11.1 fixes what 0.11.0 left, after sorting each open point by who could trigger it, whom it affects and how much:
the expired exceptions went (#442), the issue flow promises less where it promised too much (#457), a carrier's work
is pinned when what it carries can't be decided (#454), both tools match their PR label in any casing (#449),
secure-it uses every blocked group naming a package (#452), CI downloads the tests' Gradle first (#456), and every
refused issue write says to check the PAT's Issues permission (#458). #459 documented that a closing reference can
look like a dismissal, and what brings in a young version through a Gradle parent probe. Points that didn't hold up
were closed or moved to 0.12.0. A real-merge probe on a disposable repository showed which closing references GitHub
honors; asking GitHub what closed an issue is planned for 0.12.0 (#426), instead of more text defusing.

One candidate, rc.1 (a2d3671), installed from its prerelease:

- **Haiku pair** on the diff from v0.11.0: no blocker. Sol upheld the six points dismissed as not new or not worse.
- **Sol, unprimed**: no blocker; two pre-existing doc imprecisions for the next patch (an early PR's cooldown warning
  in requirements, the Maven parent-probe qualification in the 0.11.0 CHANGELOG).
- **Astra**, last: no blocker; one new minor for the next patch. Combining every blocked group's reasons can make an
  update of an issue with a large record fail visibly (the issue keeps its text), so the CHANGELOG's "no longer keeps
  the issue from being written" is too strong.
- **Fixture passes**: Codex with Terra medium matched both rc.26 cells (22/22 PRs green). Claude Code with Haiku medium
  had 21/21 green, but its agent refused the java-conventions plugin major on TEST_conventions, reading the plan's
  `:buildscript.classpath` location as missing. Rerun alone from clean branches, it applied the same plan.

The real runs on the owner's repositories come from the scheduled passes, which moved to v0.11.1 with the release.

## Release reviews and candidates of 0.12.0 — 2026-12-22 to 2026-12-23

Nine candidates. Each one but the last had a blocker, fixed on main before the next was cut:

| Candidate | Why it wasn't released | Fix |
|---|---|---|
| rc.1 | the agent refused a Gradle fix whose declared version was older than the plan's `from` | #515 |
| rc.2 | a finding only the package's own repository listed just warned, though a reviewed record confirmed it | #519 |
| rc.3 | among others, a PR was closed when GitHub's answer was lost, and an npm floor was removed too early | #520 |
| rc.4 | an issue converted to a discussion stopped the issue sync | #521 |
| rc.5 | a repository's finding just warned when the reviewed sources couldn't settle it; a deleted issue deferred a repository's fixes | #522 |
| rc.6 | work for an action in a subfolder was taken as done; a record another machine wrote could be overwritten | #523 |
| rc.7 | earlier unsigned PRs for subfolder actions could be rewritten or closed | #524 |
| rc.8 | automatic closing comments could give wrong advice; the upgrade notes were wrong | #525 |

Before rc.9 was tagged, the review of main found that an npm floor could be removed although an install without the
lockfile would bring another vulnerable version (#526). A run with the real npm and OSV-Scanner reproduced it on the
earlier code and showed the floor kept on the fix.

rc.9 (1422749), installed from its prerelease:

- **Gate**: pinned on TEST_gradle, it passed the PR; its scan of main
  failed only for the vulnerable snakeyaml kept there on purpose.
- **Claude Code with Haiku medium**: all 20 PRs it published were green and none of its 17 skill runs failed
  ($0.23 in skill runs, 953 s of wall time). One unit failed on a non-JSON response from the GitHub PR search; the Codex
  pass published it.
- **Codex with Terra medium**: all 21 PRs it published were green and none of its 18 skill runs failed ($0.53,
  949 s).
- In both passes bump-it refused a routine whose minimatch target has a known advisory, as it should.
- **Unattended run of the app's scheduled task**: created in the Claude app, its saved prompt matched the generated one, and
  one run of secure-it on the six fixture repositories finished without a prompt: 12 commands, none failed. It opened no
  new PR: it found the seven the Codex pass had left open. It reported 29 advisory
  coverage gaps.

What each reviewer added:

- **Haiku**, on every candidate and fix PR: from rc.4 on, minor findings, mostly wording and docs, and no blocker.
- **Sol**, unprimed: the blockers of rc.4 to rc.8 and the floor removal before rc.9, plus gaps in the first version of
  that fix. One blocker raised on rc.9's commit was withdrawn after discussion.
- **Astra**, last, on rc.9's commit: no blocker; the branch-name limit in [coverage gaps](coverage-gaps.md#limits) and two wording points for the next patch.
- **Usage**: 97 Haiku reviews, about 4.1M tokens. Sol and Astra, 38 calls together, about 5M new input tokens, 153M
  cached and 0.35M of output; their logs don't name the model, so they aren't split or priced here. (Corrected with
  0.12.1's record: each call's log gives its whole thread's total, and the first figures added those up.)

Released as v0.12.0 (0a0a561), rc.9 plus its release metadata (#527). `publish-agent-runtime.yml` stopped at the missing
`npm` environment, so `@leanish/agent-runtime` 0.12.0 wasn't
published to npm at release time. The six fixtures and the adopters moved to
v0.12.0 with their checks green, this repository's `released-supply-chain.yml` included (#528).

## Release reviews and candidates of 0.12.1 — 2026-12-23

Two candidates. rc.1 (72e0dfd, #531) had the fixes; rc.2 (9e937a1, #532) only corrected two CHANGELOG entries, one of
which claimed more than bump-it's change does. rc.1's runs therefore count for rc.2.

- **Gate**: pinned to each candidate on TEST_gradle, it passed the PR. Both kinds of partial rerun
  passed on rc.1. rc.2's scan of the fixture's main failed only for the vulnerable snakeyaml kept
  there on purpose, as 0.12.0's did.
- **Live lookup**: rc.1's code finds GHSA-q5pw-pp6j-mvfc for `samsung/credsweeper` v1.12.0, which 0.12.0 missed because GitHub
  files it under `Samsung/CredSweeper`; neither reports v1.17.0.
- **Claude Code with Haiku medium** (rc.1): all 21 PRs it published were green and none of its 18 skill runs failed ($0.23, 972 s
  of wall time).
- **Codex with Terra medium** (rc.1): 19 of its 20 PRs were green and none of its 17 skill runs failed ($0.45, 1,204 s). The
  network explains the rest: the red PR's gate run got HTTP 429 from Maven Central and passed when repeated, and bump-it on
  TEST_strict stopped before any agent ran because DNS couldn't find Maven Central; repeated, it opened its PR, also green.
- In both passes bump-it refused the same routine as in 0.12.0's, whose minimatch target has a known advisory.
- **Not repeated**: the guided setup's acceptance; only one error's detail changed there, covered by its test.

What each reviewer added:

- **Haiku**, three reviews of the fixes and three of rc.1: minor findings, no blocker.
- **Sol**: narrowed the claim about bump-it, which is why there is an rc.2. It withdrew a second blocker, about the
  extra request per Action repository, after discussion.
- **Astra**, last, on rc.2: no blocker; the CHANGELOG says the check fails when the request for an Action's
  repository does, which isn't so for a 404 ([coverage gaps](coverage-gaps.md#limits)).
- **Usage**: 6 Haiku reviews, about 184,000 tokens. Sol, 4 calls, and Astra, 1: about 0.6M new input tokens, 9.7M cached and
  33,000 of output.

Released as v0.12.1 (086dce5), rc.2 plus its release metadata (#533). `publish-agent-runtime.yml` staged
`@leanish/agent-runtime` on npm for the first time; once the owner approved it there, the registry's integrity was the one
the run had staged. The six fixtures and the adopters moved to v0.12.1 in PRs whose checks were green, this repository's
`released-supply-chain.yml` included (#535).

## Release reviews and candidates of 0.12.2 — 2026-12-24

Three candidates. rc.1 (ad9b157) had the cleanup (#537–#544, #546–#549). rc.2 (220c4d2) changed only documentation (#550,
#551). rc.3 (5727a79) added bump-it's note about packages that split into several versions (#516) and README corrections
(#553). The fixtures' passes ran on rc.1 and again on rc.3. No gate code changed after rc.1, so its gate runs count for rc.3.

- **Gate**: pinned to rc.1 on TEST_gradle, it passed the PR, and its scan of the fixture's main failed only for the
  vulnerable snakeyaml kept there on purpose.
- **Claude Code with Haiku medium**: no skill run failed (rc.1: 18 skill runs, $0.24, 909 s; rc.3: 19, $0.26, 1,257 s). On
  rc.1, 19 of the 21 PRs were green at first and the other two once their checks were repeated, one of them after a dropped
  connection. On rc.3 all 21 were green at once.
- **Codex with Terra medium**: none of the 18 skill runs of each pass failed (rc.1: $0.45, 681 s; rc.3: $0.48, 617 s). On rc.1
  all 21 PRs were green at once. On rc.3, 17 were, and the other four once five CI runs were repeated: Maven Central had
  answered HTTP 429, an artifact couldn't be downloaded, or it had answered 404 for versions it has, which the gate reports
  as versions that aren't there.
- In every pass bump-it refused the same routine as in 0.12.0's and 0.12.1's, whose minimatch target has a known advisory.
- **Not seen in a real run**: the note of #516, because no qualifying split was observed on the fixtures. Its tests cover it.
- **Not repeated**: the guided setup's acceptance; its code was reorganized, covered by its tests.

What each reviewer added:

- **Haiku**, 13 reviews (seven of the cleanup before its PRs, five of rc.1 and one of rc.2's documentation): minor findings,
  no blocker.
- **Sol**, three calls on the cleanup's plan and code, and four on the candidates: two missing tests, and false statements in
  the texts, which it blocked on: exports the CHANGELOG called internal, what the README said about problems, and what the gate's
  README said `compare` fails on. It approved rc.3 pending its real runs. This time it also did the last review, instead of Astra.
- **Usage**: 13 Haiku reviews, about 509,000 tokens. Sol, 7 calls: about 0.9M new input tokens, 22.7M cached and 57,000 of output.

Released as v0.12.2 (7c22588), rc.3 plus its release metadata (#552). The six fixtures and the adopters moved to v0.12.2 in
PRs whose checks were green, this repository's `released-supply-chain.yml` included (#557).

## Release reviews and candidates of 0.12.3 — 2026-12-26 to 2026-12-27

v0.12.2 plus one fix: git gets the write token through a pipe instead of its arguments, where another local process could
read it ([GHSA-r3rm-4r8f-3wp4](https://github.com/leanish/leanish-development/security/advisories/GHSA-r3rm-4r8f-3wp4)). The
four candidates stayed on the owner's machine until the release. The reviews stopped the first three:

| Candidate | Why it wasn't released |
|---|---|
| rc.1 | a token with a line break could give git other fields; helpers for other hosts were dropped too; the new one needed programs from the `PATH` |
| rc.2 | git used an account in `~/.netrc` instead of the token |
| rc.3 | a repository URL with its own password went before the token |

rc.4 (397a15b), on macOS:

- **Tests**: all workspace tests passed, including the Gradle tests, with none skipped.
- **Private GitHub repository**: clone, push, fetch and branch deletion worked with git 2.49.0 and Apple's 2.54.0, and the
  token appeared in none of about 140 process listings per run. A wrong token failed with GitHub's reason.
- **Two valid accounts**, on a local TLS server with the other one in `~/.netrc`: every read and write used the token's.
- **Public GitHub repository**: cloned without git asking for the token.
- **Both tools on the incubator**: the token appeared in none of 3,351 listings. bump-it published a PR whose checks were
  green. secure-it had nothing to fix, so it pushed nothing.
- **Not repeated**: the passes over the fixtures. The gate's code didn't change.
- **Linux**: not tried by hand. CI ran the tests there on the released commit (#584).

Haiku, Sol and Astra found nothing that blocked rc.4. The new limits they left need a clone whose git config someone edited,
such as one with several push URLs, a password in its push URL, or its own `http.extraHeader`, cookies or client certificates.

Released as v0.12.3 (a7f2ce7), rc.4 with only the CHANGELOG's date changed, and merged into main with #583. npm has
`@leanish/agent-runtime` 0.12.3, with the integrity the workflow staged. The scheduled tools moved to it.

## Release reviews and candidates of 0.13.0 — 2026-12-27 to 2026-12-30

0.13.0 adds document-it, scopes secure-it issues to their base branch, and fixes the gate and the tools. It took 22
candidates. Late in the cycle, a second blocker in the same feature prompted a decision about whether to keep, narrow or
remove it.

| Candidates | What changed before release |
|---|---|
| rc.1 to rc.8 | Fixed defects in the new features and corrected their documentation. rc.7 also included #606. |
| rc.9 to rc.19 | Reworked and withdrew experimental changes to security decisions and draft review. Restored the earlier behavior for failed publish-date lookups. |
| rc.20 | The next candidate clarified the website export's handling of link credentials. |
| rc.21 | A newly reported minimatch advisory made the default-branch scan fail. rc.22 added a temporary exception through 2027-01-02. |

rc.22 (2d53e6c), on macOS:

- **Tests**: `npm run check` passed with 37 skips. A separate document-it run passed all 339 tests, including the four
  opt-in tests with real Claude Code. The 14-test `runSandboxed` suite also passed on macOS, including its two tests
  with real `codex sandbox`.
- **Website export**: a real one-page site was exported, with nothing skipped.
- **Gate**: pinned to rc.22, it passed the PRs of TEST_npm-actions and TEST_gradle, and its scan of their main branches failed only
  for the vulnerable packages kept there on purpose. On two PRs that took checks out of `.github/supply-chain.json`, it gave
  the new warning. The Gradle one also failed, because its floors had no build left to check, as with rc.1.
- **Claude Code with Haiku medium**: 21 of 21 PRs green, none of the 18 skill runs failed, $0.25, 1,167 s.
- **Codex with Terra medium**: 21 of 21 PRs green, none of the 18 skill runs failed, $0.65, 718 s.
- **Compared with v0.12.2**, each model finished every update the same way, including the npm-bundles routine that bump-it refuses.
- **Not exercised live**: a staggered upgrade with open 0.12.3 issues, retargeting an early PR, and running on several
  branches of one repository. Automated tests cover how old issue records are handled, retargeted attempts, and separate
  branch state. Linux verification came from CI.

What each reviewer added:

- **Haiku**, on every candidate, eight to eleven reviewers on most: many small mismatches between the docs and the code, and
  no blocker from rc.13 on. Some of its claims were wrong, so each one was checked against the code.
- **Sol**, on every candidate's fixes and on the whole of most candidates, found nearly all the blockers. Its rc.22
  review initially raised three blockers. On reconsideration, it judged that none required a new candidate. The release
  PR added the missing CHANGELOG entry about the `candidates --rule security` exit status. The other two findings went
  to the next patch.
- **Astra**, only on rc.6, unfinished: one lead, which wasn't a blocker. The owner waived its review of the final candidate because of its cost,
  so Sol's was the last one.
- **Usage**: a full review by Sol took about a third of a five-hour Codex window. Haiku's rounds on rc.20 to rc.22 used about
  1.9M tokens in 44 passes.

Released as v0.13.0 (ad1ffa9), rc.22 plus its release metadata and that CHANGELOG line (#593). The workflow staged
`@leanish/agent-runtime` 0.13.0 on npm. The six fixtures moved to v0.13.0 in PRs whose checks were green.

## Release reviews and candidate of 0.13.1 — 2026-12-30 to 2026-12-31

0.13.1 fixes the minor findings of 0.13.0's reviews, and two security problems:
[GHSA-5f8q-xrff-9f7g](https://github.com/leanish/leanish-development/security/advisories/GHSA-5f8q-xrff-9f7g) and
[GHSA-pxwv-qcmr-j6j2](https://github.com/leanish/leanish-development/security/advisories/GHSA-pxwv-qcmr-j6j2).

The reviews ran on a local branch before publication. After the final review, #639 updated minimatch and its companions.
#640 published the reviewed fixes, with the security regression cases and explanatory comments held for the advisory
follow-up. That tree became rc.1. Stable added only release metadata.

rc.1 (a4c1d57), on macOS:

- **Tests**: the candidate's Mac check passed 5,031 workspace tests with 37 skips. After release, restoring the deferred
  security regression cases brought the count to 5,054 passes with 37 skips.
- **Local runs before the candidate**: document-it's suite with real Claude Code passed (356 tests), and so did the 14-test
  `runSandboxed` suite. `scan` and `candidates` gave the same results as 0.13.0 on TEST_npm-actions, TEST_npm-bundles and leanish-skills.
- **Gate**: pinned to rc.1, it passed the PRs of TEST_npm-actions and TEST_gradle. Its scans of their main branches failed only for
  known vulnerable packages: the same findings as 0.13.0, and one advisory for js-yaml that came out in between.
- **Claude Code with Haiku medium**: 21 of 21 PRs green, none of the 18 skill runs failed, $0.24, 953 s.
- **Codex with Terra medium**, run twice: 21 of 21 PRs green and none of the 18 skill runs failed in either, $0.63 and $0.64,
  679 s and 726 s.
- **Compared with 0.13.0's rc.22**, both agents finished every update the same way.
- **A false alarm in the benchmark**: its check for agents that read the expected answers flagged both Codex passes. A web
  search had returned a standard javac message that the answers also quote. Sol checked the transcripts separately and agreed. The
  verdicts were corrected with the originals kept, and the check still needs the fix.
- **minimatch**: 11.0.25 was taken on the owner's decision when it was almost six days old, before the seven-day wait (#639).
  It fixed the advisory that had turned main's gate red, and removed both exceptions.
- **Not exercised live**: the action in a folder named like a workflow file, in GitHub Actions; it was reproduced locally in 0.13.0
  and passes in the tests. Neither was an upgrade with open 0.13.0 PRs.

What each reviewer added:

- **Haiku**: small mismatches between texts and code. Its last two rounds found nothing that blocked.
- **Sol**: nearly all the blockers. Among them, a Gradle build that stopped at a folder named `settings.gradle`, which led to one rule
  for folders where files are read, instead of an exception per caller. It also corrected both advisories.
- **Astra**, once, on the final code: no blocker and four minor findings. One went in, and the rest wait for the next patch.
- **Usage** wasn't measured per model.

Released as v0.13.1 (a9cff81), rc.1 plus its release metadata (#641). `@leanish/agent-runtime` 0.13.1 is on npm, with the same
sha512 as a local pack. The six fixtures moved to v0.13.1 in PRs whose checks were green.

## Release reviews and candidate of 0.14.0 — 2027-01-01

0.14.0 adds triage-it, and `doctor` blocks in two cases it used to let through.

It took eleven review rounds of `main` and one candidate. Each round was three Haiku reviews and a new Sol thread over everything since
0.13.1, and the fixes of each one were reviewed by that same Sol (#647, #649 to #657). Nearly all the blockers were in `--publish`, which
writes on GitHub without anyone reading it first.

rc.1 (3e2d1d6), on macOS:

- **Tests**: the release commit's full check passed 5,325 workspace tests with 38 skips. The opt-in test that tries to make the real Claude
  Code read outside the clone passed too.
- **triage-it's evals**: 42 of 42 runs on 14 fixtures, with the real model, on an earlier commit (90b1ec6). Its prompt didn't change after that; the
  scorer did.
- **triage-it on GitHub**, installed as a user would, with four issues written for it in leanish-development-rattle. It pre-accepted one,
  asked on another, answered and closed a question, and closed one as not advisable: the four right, in 23 to 38 seconds each.
  Running it again on three of them published nothing. With the label removed by hand, it said so and didn't put it back.
- **Setup**: the candidate installed by name. `doctor` passed with a stored login, and blocked with a `GH_TOKEN` that doesn't work.
- **Gate**: `gate` opened the adoption PRs of TEST_npm-actions and TEST_gradle, and their checks passed, pinned to rc.1.
- **Claude Code with Haiku medium**: 21 of 21 PRs green, none of the 18 skill runs failed, 936 s.
- **Codex with Terra medium**: 21 of 21 PRs green, none of the 18 skill runs failed, 770 s.
- **One bump-it run reported an error in both passes, as it did with 0.13.1**: in TEST_npm-bundles it refuses an update that brings known
  vulnerabilities inside a package.
- **Not measured**: the cost of both passes, because their configs had no prices for those models.
- **Not exercised live**: the scheduled task, whose code didn't change; triage-it on Linux; and a repository without the `pre-accepted` label,
  though GitHub creates a missing label in the same request, tried separately.

What each reviewer added:

- **Haiku**: mostly small mismatches between texts and code, and cases for Sol to settle.
- **Sol**: nearly all the blockers, such as commands changed when published, closing an issue on an old answer, and losing a paid report if GitHub
  failed at the end. It withdrew or lowered several others, as limits already written down. About $7.60 at API prices.
- **Astra**, three times: `doctor` no longer noticed an expired token, and the report showed `__init__.py` as `init.py`. Its last review found
  nothing that blocked. About $7.30, at the prices of Astra 6.

Released as v0.14.0 (c552f25), rc.1 plus its release metadata (#658).
