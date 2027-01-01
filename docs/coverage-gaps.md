# Coverage gaps

What the gate and the tools can't see or don't do. **Reported gaps** appear in every report, next to a verdict that can still pass. **Limits** don't, because nothing detects them at that moment. For the overview, read [what it handles](what-it-handles.md).

## Reported gaps

| Gap | What it means |
| --- | --- |
| A dependency names no GitHub repository | OSV still covers it. Its own repository's advisories can't be read |
| Its repository is gone or private (404) | The same |
| A repository's advisory has a range that can't be read | Common ways to write one are understood (`< 1.1.21, >= 2.0.0 < 2.1.7`, `6.x <6.1.2`, `≤ 3.4.1`). Prose such as `< 2.245.0 (on Windows, < 2.246.0)` is reported, not guessed |
| A finding that only the package's repository reports, when the lookup in the reviewed sources failed, or their record doesn't say whether it affects the version | The finding stays, and counts as a reviewed one: it fails a full scan without an exception, and malware fails a PR that didn't touch it. A version is cleared only if every reviewed record that names the package clears it. At most 16 ids are looked up |
| An action the PR didn't touch isn't pinned, or its pin can't be verified | Its version, and so its advisories, are unknown. A new or changed one fails instead |
| `docker://` actions | No source here covers container images |
| A local action named with `./` and without `action.yml`, or a local reusable workflow named with `./` that doesn't exist | There is nothing to read. With `$/`, [it fails](../core/gate/reference.md#github-actions) |

## Limits

### What no check sees

- **Operating-system packages and container images.** Dockerfile CLIs are covered only through configured npm manifests and lockfiles.
- **Code copied into a package.** JavaScript vendored without its own manifest and shaded Java classes aren't packages anywhere, so their advisories can't match.
- **What a Gradle build hides or changes** in [the inventory](security-model.md#the-ci-gate), and its local files and JARs.
- **When a PR moves an npm lockfile and takes it off the gate's list,** the notes can say `fixed` for its advisories, and there's no warning about the moved lockfile. Moved or not, list every lockfile you want checked.
- **Whether the scheduled scan still runs.** GitHub can delay or skip it, and disables it after 60 days without activity in a public repository.

### Advisories

- **A repository's range can be read too wide.** `< 3.0.0, >= 1.0.0 < 2.0.0` means either part, as maintainers usually intend. A reviewed record that clears the version wins.
- **Some addresses give the wrong GitHub repository:** a host that only ends in `github.com`, or an address with a port. It only adds or misses that repository's own advisories.
- **An action's advisory filed under another form of its name,** such as its full address, isn't found. The gate asks for `owner/repo` and `owner/repo/path`, in lower case and with the repository's own capitals. If GitHub doesn't find the repository, or it was renamed, it asks only in lower case.
- **Whoever controls a repository can tag an advisory as malware** and start a fix with no reviewed source, even to an older version. That version must be past the wait and can't bring malware. A person merges the PR.
- **A malware tag from the package's repository counts as reviewed** when a reviewed source has the same advisory as a vulnerability. It fails the default branch and every PR, with no exception possible, while a version the advisory covers remains and the tag is there.
- **There is no limit per run on the requests for advisory evidence,** so many waiting versions can use much of GitHub's quota.

### GitHub Actions

- **A local action named with `./` behind a symbolic link isn't read** when checking a commit. GitHub does run it, so a PR can hide a remote `uses:` there, which can go without a reported gap. GitHub refuses workflows behind a link, and the tools refuse edits that add links. With `$/`, it fails.
- **Moving an unpinned `uses:`** from another key into a step of the same workflow doesn't change the count, so it's a gap, not a failure.
- **A new use of an action** that only its repository reports, as malware too, only warns when it's the same version in a file that already had it, or when a workflow starts to call a local action that already used it. It could run with other permissions. In a file that didn't have that version, malware fails.
- **An action without an immutable release** can't be newly used, unless you [trust its owner](../core/gate/reference.md#configuration-githubsupply-chainjson). This repository trusts `leanish`, `actions` and `aws-actions`.

### Gradle

- **Strict pins that Gradle doesn't interpret aren't checked,** by choice: one in an inactive branch, an unused catalog entry, or a build left out of the inventory. The agent is told not to move them, and the diff shows it.
- **When a PR takes a Gradle build off the gate's list and leaves it in the repository,** the notes can say `fixed` for the advisories in it. The warning that the gate checks less names the build.
- **A fix behind a `strictly(...)` pin is blocked** until the owner moves the pin, and the default branch's scan fails meanwhile.
- **The comparison of an edit covers versions,** not `because(...)` reasons, graph edges, local files, artifacts, attributes or capabilities. secure-it checks the reasons of floors apart.
- **A configuration that you told the gate to ignore** and that resolves nothing is compared as text. A rule that doesn't change that text goes unseen, and a path that varies can refuse a valid edit.
- **Removing a floor can need a person:** when the build adds dependencies to a parent configuration late, or when the floor was the configuration's only dependency and its defaults come back. An edit that also changes a shared parent goes unnoticed only if no inventoried configuration changes.

### Young versions

- **secure-it doesn't guarantee that no young version runs before it's held.** Planning resolves Gradle candidates, and floor removals and dynamic versions can bring a young transitive. If only verification finds it, the fix stops, its issue names it, and the agent runs again on each run until it ages.
- **A Maven version that the base already had in any configuration isn't new,** so an update that takes it to another one isn't held.
- **One young version can hold a whole batch.** If a Gradle candidate brings one, the routine decision waits, unrelated fixes included. An unreadable date also waits.
- **Fixes that can only be planned together wait together,** and a failed plan can block young npm fixes too, for as long as it fails ([rules](../secure-it/reference.md#what-a-run-does), step 2).
- **A fix that waited can fail when its PR finally opens,** and need adapting then.
- **A young npm package that fixes only its own advisories can be refused late,** after the agent worked on it. Nothing is published.
- **`take-early` ends on any failure,** even a passing one. Another attempt needs a new reason and label. Planning refuses beforehand what it can tell that the gate will, but not all of it. It also doesn't reach an ordinary PR that was already open for the same plan, which review can mark ready once CI passes.

### secure-it's issues

- **They're as public as the repository.** On a public one they show what is still vulnerable and until when. Nothing in them shows that the code is reachable, and an advisory only the package's repository reports may be wrong.
- **A base branch that no run covers any more keeps its issues.** Only runs on a branch of that exact name update or close them. If it's renamed or deleted, or the configured or default branch changes, its open issues stay until a person closes them, and the new name starts without their dismissals and `take-early` labels. A branch created again with the old name goes on with them. Issues from before they named their branch belong to none: a run notes the numbers of the open ones it can read.
- **They belong to one login.** With a write PAT from another account, secure-it starts over: old dismissals and attempts don't count. Both tools also leave the other account's PRs alone.
- **Only a complete scan closes one as fixed.** If the repository always has a gap, the issue stays open until the gap goes or a person closes it. It also stays open while another fix can't be planned. An issue can close as resolved when the file with the advisory leaves the gate's configuration, though it's still in the repository.
- **A run with an incomplete inventory changes no issue** and executes nothing, so new findings have none yet. When only some fixes can't be chosen, the rest go on.
- **Without its label, an issue is unmanaged:** a run opens another for the same findings, and the old one's dismissal stops counting. A PR taken early under it stays open.
- **A run reads at most** 5,000 labelled entries, and 1,000 comments or events per issue. Past that, it fails rather than use half a history.
- **GitHub's list can lag for seconds,** so two runs in a row can open a duplicate. The next one closes it, unless a person labelled it `take-early` or it's running an early attempt.
- **An issue's title names its base branch only if [`repos[].branch`](tool-configuration.md) sets it,** and only when it's opened: titles already there don't change. The title may abbreviate a long name; the text always has it whole.
- **A `take-early` authorization belongs to the decision on its issue.** If secure-it replaces that issue, wait for the fix decision to appear again. A new authorization needs its own reason and label.
- **A failed lookup can cost you a `take-early` authorization.** When secure-it can't tell who published a version, or its Maven POM is missing, that run can replace the fix's issue with another that has no authorization. The findings stay tracked: when the fix appears again, give it its own reason and label.
- **An early PR that was moved to another base branch is missing from the issue's attempts** if secure-it hadn't recorded the PR's number yet, several PRs came from its branch and none targets the base any more, because nothing says which one it was. Without that number, it's also missing if the attempt was to update a PR that was already open, even when it's the only one from its branch.
- **An early attempt already recorded as failed stays failed after upgrade,** even if its PR could now be identified: recovery doesn't look at it again.
- **The upgrade reminder for open issues from before 0.13.0 appears in the run's log and in the `notes` of its result.** The scheduled summary only counts it. If you use that one, follow [0.13.0's upgrade steps](../CHANGELOG.md#0130---2026-12-30) to identify which issues to close.

**Closing an issue:**

- **It dismisses only what it fully covers.** If a finding that you didn't dismiss shares the fix, the PR fixes the dismissed ones too. An ordinary PR that was open stays open: close it as well.
- **Automation with a person's token looks like that person,** so its closing counts as a dismissal. A bot's doesn't, nor does a PR's or a commit's.
- **If GitHub fails to say who closed an issue,** the run stops before any fix. To unblock it, reopen the issue and close it by hand. When GitHub only refuses to show a PR or commit from a private repository, secure-it takes it as not closed by a person.
- **If you close one just as secure-it was about to,** it counts as the tool's. If the finding is still there, a new issue opens: close that one.
- **If you use the tool's own account** to close and reopen issues, secure-it can take your action for its own, and retire or dismiss the issue.
- **Turning an issue into a discussion** counts as removing it, but the review of a PR that names it can still try to write there.

**PRs that need you to choose:**

- After a reference closes an issue, a later fix can open beside a PR that a person pushed to.
- After an interruption, or when a fix taken early can now go with others, one run can open a PR that overlaps with an earlier one taken early. Merge one and close the other.
- If publishing fails and GitHub's list doesn't show the PR yet, the early attempt ends and the PR is left alone.
- PRs from before issues existed, without a `Tracks` line, are left to their owner. Close them before upgrading.

### Records and signatures

- **A signature proves that the tool wrote something, not when.** Someone who can edit can put back an older signed text, and with it what it allowed: an attempt already used, or an older dismissal. A record copied to another issue of the same repository counts there too. Nobody can invent a new target or pass their code as the tool's.
- **Only the record is signed, not the text people read.** Someone who can edit issues can show other versions than those a label will allow, until the next run rewrites the text.
- **Breaking a record** stops new issues in that repository until a person restores it or closes the issue. A closed issue without a valid record no longer counts as a dismissal.
- **Whoever holds the key can sign anything.** Not built: binding a record to its issue, refusing older ones, a GitHub App, or a rule on who can push to the tools' branches.
- **With `records: trusted-editors`, the record is worth as much as whoever can edit issues.** In an organization that includes the Triage role. An edited record can stretch a writer's label to other young versions or another attempt, which run in the sandbox before any PR; close a draft PR too early; or hide a finding. Give Triage only to people you'd trust with `take-early`.
- **A push that the tool didn't notice** looks like someone else's: if the process dies right after pushing, or GitHub's answer is lost, the PR is left alone. Close it, and a later run starts over.

### Choosing versions

- **secure-it doesn't downgrade to fix a vulnerability,** only to leave malware. If only an older version is safe, move by hand or add an exception.
- **A publish-date lookup that fails with an error stops secure-it's whole run,** for example when a Maven repository answers HTTP 429. The run fails with the reason, before it updates issues or opens PRs, and the next one tries again. If the lookup returns no date, secure-it can leave the affected fix blocked and continue planning. If it can't find an old-enough replacement for malware, the other fixes still wait. A carrier's date blocks only that carrier or, if it's malware, the fixes that wait for it too.
- **Leaving malware needs a version that also fixes the package's other advisories,** all the ones that some version fixes, even one still too new. If no version old enough does, secure-it finds no move (it says there's no clean version), and the other fixes of that run wait too. The run reports it, and the gate keeps failing: move the package by hand.
- **Malware inside another npm package's tarball** needs a version of that package that is old enough and also fixes its other advisories, the bundled copies' included. If the only one old enough keeps one of them, secure-it finds no move, and the malware moves of that run wait too. The run reports it, and the gate keeps failing: move the package by hand.
- **Leaving malware in a transitive npm copy that needs a new override** fails when the package has no other advisory, because a floor has to name one. The run reports it: add the override by hand.
- **secure-it doesn't take a fix that brings another advisory,** even one that an exception covers. The run reports the package without a fix: move it by hand, and the exception lets the gate pass.
- **An exception names one version.** If bump-it moves the package to another affected one, the PR passes with a warning, and the default branch's next scan fails until you update the exception. The person who reviews the PR has to notice it.
- **When npm leaves a copy at its old version** after an override is raised, or removes the package, the whole routine update fails, and majors go on.
- **Some npm overrides need a person when a fix is young or nested.** secure-it doesn't plan these: an override with both a version of its own and nested rules, copies under one root override that need different versions, and an alias whose real package has the override. The fix fails and the run says so: move the override and its floor by hand.
- **If every copy an override governs is nested,** secure-it can't raise it again after bump-it did. A person has to move the override and its floor.
- **secure-it only raises a plain root override** (`"lib": "1.0.0"`). If a scoped one (`"parent": { "lib": … }`) or one for a range (`"lib@^1"`) keeps a package from its fix, the fix fails and the run reports it. Move the override by hand.
- **bump-it can't always set the version of a transitive npm package reached only through workspaces or other local links,** because npm ignores its temporary override there. If npm picks a version bump-it refuses, the whole routine can fail when the package is nested, has several copies, is optional or limited to some systems, or already has an override in the repository.
- **npm aliases without a version** (`"compat": "npm:lib"`) can't be updated by the tools.
- **When a lookup of a reviewed advisory fails,** bump-it can choose a version that the gate later refuses, or keep the current one. If there is none to keep, the whole routine fails until the lookup works.
- **An incomplete list of versions can be just a note:** an action with too many releases, a Maven package that no repository lists, or an npm transitive.
- **Publisher checks can be stricter while planning** than at the end, and refuse a move that the gate would accept.
- **bump-it's deferred majors mix the branches that share a `dirs.state`.** Which ones go first next time is kept per repository, so a run on one branch reorders the next on another. To keep them apart, give each branch's configuration its own `dirs.state`.
- **Copies from npm mirrors** skip bump-it's check for deprecated versions in a major.
- **Majors computed late in a run** don't recheck the PRs that the run already handled.
- **A version or name that makes an invalid branch name,** with `..` or ending in `.lock`, fails that update.
- **A PR description has a length limit,** and a held one can lose table rows or be refused earlier than GitHub would.
- **bump-it's notes about split packages count toward that limit too.** A routine whose plan barely fit can go over it and fail visibly. The other units go on.
- **With Claude Code, a very large input fails before it starts:** it goes as one argument of the command, and the system limits those. On Linux, 32 memory pages each, which is 128 KiB with the usual 4 KiB pages; on macOS, about 1 MB for all of them and the environment, so a bit less is left for it. No test covers this.

### Reviews of PRs

- **Check `attention` even when the scheduled summary says the commands succeeded.** It includes PRs that are waiting and PRs that need a person.

### document-it

- **An export's own list, `document-it.json`, has no size limit:** it's read whole before any page. The export commands write a small one; check it if you write your own.
- **Website export knows tabs only by their usual markup:** Docusaurus, Material for MkDocs, VitePress, and ARIA roles that name each tab's panel. If a page has several tabs or panels and the label of one with content can't be told, it goes to "Not checked", even if the tabs only link to other pages. A label can't be told when two tabs side by side have the same label, when its main content repeats an `id` that they use, when a tab takes its name from another element (`aria-labelledby`), when a panel is in a table's cell or, in Material and VitePress, when the labels aren't in the order of their radio buttons. Docusaurus's `lazy` tabs leave only the default one in the page, usually without saying which, so the page goes there as well. A label can keep text that only the site's styles hide. With any other markup, their labels can end up apart from their content: check that commands still have the right platform or version before relying on the audit.
- **Auditing an external export on Linux requires `/proc/self/fd`.**

### triage-it

- **With `--publish`, nobody reads the comment first.** It can quote private code, or miss a vulnerability and discuss it in public.
- **Its comments aren't signed.** A pre-acceptance is recognized by the account that wrote it and a mark in the comment, so any program that uses your login can write one.
- **It only recognizes its own comments from the account it runs with.** If two people publish on the same repository, each with their own account, one run can contradict the other's.
- **On a disk that ignores case, as a Mac's usually does, folders whose names differ only in case are mixed** in the copy it reads, so it can miss a problem that only other systems have.
- **The report's prose is Markdown:** a name written there without code marks can lose its underscores, and a link can be clicked. The evidence, the proposed change and the criteria show names as they are.
- **It can ask a question on a locked issue,** where its author may not be able to answer.
- **An issue can change during the last check, or between it and the write,** because GitHub can't do all that at once. The gap is small.
- **It doesn't see your other issues or the Git history, and doesn't open the issue's images and links.** [The rest of its limits](../triage-it/README.md#good-to-know).

### Publishing @leanish/agent-runtime

The workflow waits up to 20 minutes for the release commit's CI. If CI takes longer or hasn't started, nothing is published: rerun the failed jobs when it's green.

### Reports shown on GitHub

- **GitHub draws text between dollar signs as math,** even escaped, so a finding with two of them can look different in the gate's summary, or in document-it's report if you post it there. The text itself is right.

### The agent's sandbox

- **A name in the home that starts with `.codex` or `.claude` and has a glob character,** such as `.claude[old]`, stops the run with an error, because the agent's CLI would read it as a pattern. Rename it.
- **The state and cache directories can't be inside something with such a name,** as in `~/.codex-cache/leanish`: the run stops with an error.

## Checks that fail rather than leave a gap

For versions that a PR adds or changes:

- **A package from another npm registry** fails, because its age and publisher can't be checked. A trusted one needs a reviewed `identity` exception.
- **A Maven version outside Maven Central and the Gradle Plugin Portal** fails, unless its repository is in `maven.repositories` or the package is trusted.
- **In bump-it's majors, any new version from npm** that the registry can't confirm as not deprecated fails, except bundled copies.

## Automated test coverage

[gate-workflow.test.ts](../core/gate/test/gate-workflow.test.ts) runs the workflow's event checks and failure guards, and [publish-workflow.test.ts](../core/gate/test/publish-workflow.test.ts), with mocked commands, the publisher's choice of checks. Neither emulates how Actions schedules jobs, nor runs both Gradle inventories on a runner: real runs of a release candidate cover that when the gate changes.

## Gradle wrapper updates

bump-it chooses and checks the root wrapper itself, outside the gate's inventory:

- **It reads** stable releases from services.gradle.org and the advisories of gradle/gradle. It doesn't scan the distribution.
- **It doesn't update** nested wrappers, mirrors, custom distributions or prerelease versions.
- **It checks** the wrapper JAR's checksum. The generated scripts aren't compared with official ones, but the agent can't change any of the four files.
- **If an advisory's range can't be read,** it leaves the wrapper out, says why, and goes on with the rest. If a planned wrapper fails verification, nothing is published.
