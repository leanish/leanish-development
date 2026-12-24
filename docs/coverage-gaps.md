# Coverage gaps

What the gate can't see, in two kinds: **reported gaps**, which every report lists next to its verdict (a verdict can pass with them), and **limits**, which no report mentions because the gate can't detect them. For a plain-language overview of coverage, see [What supply-chain handles](what-it-handles.md).

## Reported gaps

- **Dependencies without a GitHub source repository** (npm `repository` and POM `scm` name none): OSV still covers them; their own repository advisories can't be read.
- **A known source repository whose advisories can't be read**: renamed, deleted or made private (404).
- **Reviewed advisory lookups that fail**: when a repository-only finding's GHSA id or CVE alias can't be checked
  in OSV (GitHub's reviewed global database for Actions), the repository finding stays and the failure is reported.
  Nothing says then that only the repository reports it, so a full scan fails on it without a valid exception, and a
  PR fails on malware it leaves as it was; the same goes for a reviewed record that can't say whether the version is
  affected. secure-it's issue shows such a finding as not confirmed by a reviewed source; malware keeps its own label.
  Failures are reported per package and advisory group, even when the request was shared. Successful drops are
  separate notes: every known and discovered alias is checked, including those known from other versions of the
  same package in the snapshot, and every reviewed record naming the same full
  package and ecosystem must independently clear the version without being withdrawn. Invalid response identity,
  malformed decision fields and the 16-id lookup budget also keep the finding with a gap. Entries whose `package`
  is absent or null describe source repositories and neither authorize nor block a package drop; a present but
  malformed package remains a gap. Affected, unknown and
  withdrawn records keep the finding; scan disagreements, unknown verdicts and withdrawals are notes too. Reconciliation notes
  propagate to secure-it and bump-it planning results, even when no security fix remains. Auxiliary carrier and
  bundle-fix scans preserve notes for dependencies discovered only inside candidate archives too.
- **Repository advisory ranges the gate can't read**: free-text ranges are read as maintainers write them (`< 1.1.21, >= 2.0.0 < 2.1.7`, `6.x <6.1.2`, `4.0–33.7.1`, `≤ 3.4.1`, `4.1.91.Final =< 4.1.117.Final`), but prose such as `< 2.245.0 (on Windows, < 2.246.0)` is reported, not guessed.
- **Unpinned or unverified remote actions** a PR didn't touch (`uses: actions/checkout@v7`): their version (and advisories) can't be told. A new or changed remote action or reusable workflow must be pinned; that fails, it isn't a gap.
- **`docker://` actions**, new or not: no advisory source covers container images.
- **Local actions without an `action.yml`**, and local reusable workflows that don't exist.

## Limits

- **Young versions a run finds while executing (secure-it)**: issues defer the young versions planning chose
  before a unit executes, including what a Gradle parent search's chosen probe resolved beyond the base. The probe
  itself runs before any issue decides, so a young version it brings in has already been resolved by then; only what
  follows waits. A floor removal isn't gated by an issue (only deferred, with the rest, when a run's issues couldn't be
  synced): its resolution can settle on a different
  version of a parent whose own dependencies include a recently published one (a parent's age doesn't bound its
  dependencies'), and nothing dates those before the removal is applied and verified. A young version only verification finds (a transitive
  move, say) stops that unit at once, with no retry, and is named on the issue, but the agent runs again on every run
  until that version ages. Gradle dynamic versions (ranges, `latest`) can bring one in the same way, as can a young
  version already in the repository. A Maven version already resolved anywhere on the base isn't new to the
  comparison at all, so an aged update that brings it into another configuration (a young X runtime didn't have but
  another configuration did) is neither held nor refused: it publishes without a grant, as in v0.10.1. A version a
  Gradle parent probe brings into a configuration is the exception: the assessment counts it there, so its decision
  still waits for it, even when the comparison sees it elsewhere on the base. secure-it doesn't guarantee refusing every
  young version before build code loads it: keeping young direct dependencies out is the repository's responsibility,
  and young transitive ones are a known limit.
- **One young version a parent probe brings holds its whole batch (secure-it)**: splitting fixes by age looks only at
  the targets the rule chose, so a young version a Gradle parent probe resolved makes the whole routine decision wait,
  unrelated fixes included, until it ages. A parent past the wait doesn't bound every version Gradle resolves after its
  move: dynamic selections, constraints or resolution rules can bring in a younger one even with exact declarations. A
  publication date that can't be read also keeps the decision waiting.
- **`take-early` doesn't reach an existing ordinary PR (secure-it)**: when an open PR's recorded plan stays the same but
  a Gradle parent probe newly finds a young version, a run keeps that PR before any issue decides, so a valid label isn't
  used. On a moved base review then leaves the PR until the version ages; on an unchanged base it goes by the recorded
  plan and CI, so it can mark the PR ready while its issue still waits.
- **How much of its issues a run reads (secure-it)**: 5,000 entries of its labelled listing, closed issues and any
  labelled PR included, and 1,000 comments or events per issue. Past either, the read fails and the run says so: it never
  goes on with part of a history.
- **Removing an issue's label (secure-it)**: a run lists only labelled issues, so it opens another for what an open one
  tracked, leaving that one open and unmanaged, and a closed one's dismissal stops holding back its findings. Review still reads an issue a PR names by its
  number, but a run's retirement goes by the listing: a PR taken early under such an issue stays open past its wait, and
  a regrouped fix opens beside it.
- **A run whose planning fails changes no issue (secure-it)**: when candidate planning throws or the inventory is
  incomplete, the run executes nothing and leaves the issues as they are. While that persists (on a repository's first
  run, say), a finding the scan sees has no issue yet.
- **`take-early` can miss that a carrier needs a `releaseAge` exception (secure-it)**: when two locked versions of one
  carrier move to the same young version, and only one of them needed a vulnerability exception for what the new bundle
  brings, the issue doesn't ask for the `releaseAge` exception, and the attempt can end refused by the gate. The fix
  still goes ahead once the version is past the wait.
- **A `take-early` attempt ends on any failure (secure-it)**: an agent that couldn't apply it, a failed verification
  or a crash ends it, a transient one included; only a new reason and label start another.
- **A fix that only breaks once its versions aged has no deadline (secure-it)**: a waiting decision's PR opens only
  then, and may still need adapting.
- **A dismissal holds back only what it fully covers (secure-it)**: a subject that also has a finding not dismissed
  opens an issue showing them all, and a decision's PR fixes the dismissed ones too. Closing an issue leaves an open
  ordinary PR for it to review, which may adapt it or mark it ready; close that PR by hand
  ([dismissing findings](../secure-it/reference.md#dismissing-findings)).
- **A person's token reads as a person (secure-it)**: only a closing GitHub records with a user account as its actor and
  no closer is a dismissal. Checked on private repositories: a PR merged by squash, merge commit or rebase, a commit
  reaching the default branch (rebased in or pushed directly) and a PR from another private repository of the same owner
  all name a closer, and the Actions token closes as a bot. Automation running on a person's token closes as that person
  with no closer, so it reads as a dismissal and findings still there get no new issue or fix until the issue is reopened.
  A closing GitHub reports with no actor, as it may for an account since deleted (not checked on one), isn't a dismissal
  either. A bot that keeps closing the tool's issues gets a new one for each finding still there. The gate's findings
  aren't affected. secure-it also defuses the references it recognizes in what it publishes, as best effort: that doesn't
  prove GitHub reads no other form as one, and it can't cover what people write.
- **A closing whose origin can't be read stops the issue sync (secure-it)**: an error reading what closed an issue fails
  the sync, and the run then defers every fix for that repository, rather than guess. One error doesn't: a closer GitHub
  refuses to show the token (a PR or commit in a private repository the token doesn't cover). Checked with a fine-grained
  token limited to the repository and to Issues read-only: GitHub answers every closing that has a closer with that
  closer null and a `FORBIDDEN` error on that very field, and none for a closing by hand. secure-it takes such a closing
  for no person's, which rests on GitHub refusing only a closer that exists; if that ever failed, a person's dismissal
  would get a new issue and maybe a fix, never the other way round. Any other error lasts until it clears; when it comes from one
  issue's closing, a person can also reopen that issue and close it by hand (no help for a failing token or connection).
- **A closing reference can leave two PRs (secure-it)**: when a reference closes an issue, a finding still there opens a new
  one, and a later eligible fix can publish a PR beside one a person pushed to, which the tool never reuses. Close whichever isn't wanted.
- **Version-fix PRs from before issues (secure-it)**: review leaves a version-fix PR without a `Tracks` line to its
  owner for good, and nothing closes it. A run still matches one to a fix it plans by its kind and topic alone: it
  keeps it, refreshing only its plan notes, when the plan is unchanged, or redoes it, then with a `Tracks` line, when the plan changed. The
  owner closes such PRs by hand before upgrading (see the upgrade note in the CHANGELOG).
- **GitHub's lagging issue listing (secure-it)**: the filtered listing a run reads its issues from shows a write only
  seconds later. A run reads back by number every issue it wrote, and every issue before executing through it, but a
  run starting within seconds of another's writes can open a duplicate; the next run closes it as superseded (on an
  incomplete scan, only when the issue kept covers every finding the duplicate was opened for). A duplicate a person
  labelled `take-early`, or one running an early attempt, stays open, and the decision runs through neither until a
  person closes one. A notice is posted once
  per run even if the comment listing lags; whether label events and comments can lag the same way, which grants read,
  isn't established.
- **What an issue record's signature doesn't stop (secure-it)**: with signed records, an issue's hidden record reads
  only with the tool's signature over it, its tool and its repository, so an edited or written record reads as none.
  The signature proves the tool wrote that record at some point, not when or for which issue: restoring a record it
  signed earlier repeats what it allowed then (a `take-early` attempt already used, or a dismissal's older scope), and
  a signed record copied into another issue of the same repository reads there too, with the versions it says were
  shown and the attempts it lists, which a `take-early` label on that issue then goes by. Only the record is signed,
  not the text people read above it: someone who can edit issues can make that text show other young versions than
  the record, and a label grants what the record shows, until the next run writes the text again. Removing or breaking
  a record makes an open issue unreadable, which stops secure-it from opening any new issue in that repository until a
  person restores it or closes the issue; a closed issue without a valid record no longer counts as a dismissal. Not
  built: anything against restoring an older record, or binding a record to its issue number.
- **With `records: trusted-editors`, an issue's record is only as trusted as whoever can edit issues (secure-it)**:
  secure-it reads its decisions back from a hidden record in its own issue's description and trusts it, whoever
  edited it last. GitHub lets anyone with
  the Triage role edit issues (the description included), though not other people's comments, and a `take-early`
  label they add doesn't authorize (secure-it takes it only from write access). So in an organization's repository a
  Triage member can edit a record into authorizing more than a writer did, while that writer's current label and
  unedited reason still stand: another early attempt after one ended, or young versions the label didn't cover. That
  attempt runs before its versions are past the wait: it can execute the young versions in the agent's sandboxed
  repository checks and in Gradle inventory and reference builds before any PR is published, even when it then
  publishes nothing, and what it publishes is a draft PR, which still takes write access to merge. With no label at all,
  an edited record can make secure-it retire one of its own tracked draft PRs too early: review closes it and deletes
  its branch, under the usual ownership and head checks. And an edited record can make an issue close as
  resolved while its advisories are still there, or make a dismissal hide a finding that returned. On a personal
  account's repository, which has no Triage role, everyone who can edit secure-it's issues can push anyway.
  secure-it keeps trusting a record someone else edited, so give Triage only to people you'd trust with a `take-early`
  label. With `records: trusted-editors`, a PR's `Tracks` line is read from the PR's description the same way:
  review reads its last recognized `Tracks` line and keeps that issue number when it publishes an update, even when
  it names an unrelated issue (it posts no notice there); a regular run that redoes the PR replaces it with the
  current decision's issue. With signed records, editing a PR's `Tracks` line makes the tool leave that PR alone.
- **What a PR's signature doesn't stop (secure-it, bump-it)**: it proves the tool wrote that state, plan and `Tracks`
  line for that branch at some point. Restoring a body it signed earlier, at the same head (or after resetting the
  branch to an older signed head), repeats what that body allowed then: an adaptation attempt already used, for
  example. Nothing is invented: no new target, no code of someone else's taken as the tool's. Anyone using the write
  token's account, the owner by hand or other automation, passes the author check, but can't write valid signed data
  without the key; whoever holds the key can sign anything. The PR number isn't signed, so a PR is born signed.
  secure-it's attempt bookkeeping recognizes a PR by its origin (author, branch, marker or label), not its signature,
  since it must also recognize the tool's closed and merged PRs: it settles an attempt from such a PR's state, and
  executes nothing on it. `records: trusted-editors` trusts everyone who can edit the tools' PRs, as described above. Not built: anything
  against restoring an older signed body, a GitHub App or a dedicated user, and a branch ruleset limiting who can
  push to the tools' prefixes.
- **Issues are as visible as the repository (secure-it)**: on a public repository they join what was already public,
  the lockfile and the advisory, and add where it stands: still installed, waiting until a date, or left alone. That
  makes picking a target cheaper, even by searching titles across GitHub, but it reveals no exploit and doesn't show the
  code is reachable, and an advisory only the package's own repository reports may simply be wrong. The ones waiting
  for the release-age period say the most. Outsiders see nothing of a private repository's issues. A closed issue
  doesn't by itself mean dismissed: the tool also closes resolved and superseded ones. Draft repository advisories would
  hide this, but need a token user who's an owner, administrator or security manager and have no labels, which
  `take-early` depends on. If confidentiality ever becomes a requirement, a separate private repository for the issues fits best,
  with cross-repository references and permissions checked against the source repository still to work out.
- **A person using the token's account can look like secure-it closing an issue (secure-it)**: secure-it tells its
  own closing from a person's by the token's login and the event boundary it recorded with the closing (for a closing
  recorded before boundaries were kept, any reopening counts as a person's). A person using that same account who closes and
  reopens the issue after that boundary can be mistaken for reopening it after secure-it closed it. That can retire
  the issue while it's open, or make it count as dismissed once secure-it closes it, so no new issue opens for its
  findings while they're still there. The boundary survives an interrupted run, so the window lasts until a later run
  finishes that closing.
- **A person closing an issue secure-it was about to close (secure-it)**: secure-it records a closing before making it.
  A person who closes the issue between the two, or after a run interrupted there, isn't told apart: the closing counts
  as the tool's, not as a dismissal, so a finding still there or back later opens a new issue. Closing that one by hand
  dismisses it.
- **Review of a PR whose issue became a discussion (secure-it)**: the issue sync counts such an issue as gone, but
  review of an open PR that still names it reads it as the PR's issue. It can try to post a notice there or, for a PR
  taken early whose versions have aged, retire the draft and then try to end its attempt there. How GitHub answers those
  writes hasn't been checked. The next run opens a new issue for a finding still there.
- **A base branch no run covers any more keeps its issues (secure-it)**: an issue belongs to the exact name of the base
  branch it was opened for, and only runs on that name update or close it. Once none does (the branch was renamed or
  deleted, or the configuration's `branch` or the repository's default branch changed), its open issues stay as they
  were until a person closes them, and another name starts without their dismissals and `take-early` authorizations. A
  branch created again with the same name goes on with them. An issue opened before issues named their branch belongs to
  none, the same way: a run warns with the numbers of the open ones it can read.
- **bump-it's deferred majors mix the branches that share a state directory**: which majors go first next run is kept
  per repository in `dirs.state`, not per branch, so a run on one branch reorders the next one on another. Give each
  branch's configuration its own `dirs.state` to keep them apart.
- **A recovered early PR isn't retired in the same run (secure-it)**: after an interruption leaves a published early
  PR unattached to its attempt, recovery attaches it, but that run's retirement still reads the earlier snapshot. If
  its granted versions have aged and the fixes regroup, the run can open an overlapping PR before a later run or
  review retires the old draft.
- **An early attempt whose PR the listing doesn't show yet (secure-it)**: when publication fails after its PR was
  created, the attempt ends as failed if the PR listing doesn't show that PR yet, and review then leaves the PR alone
  as not taken early (with a notice).
- **A lasting gap keeps a fixed finding's issue open (secure-it)**: only a complete scan can conclude that findings
  are gone and record a resolution (a later run finishes that recorded closing even with gaps), so on a repository the gate always reports a gap for (an advisory range it can't read, say), an issue whose
  findings are gone stays open until that gap goes or a person closes it. It says meanwhile that the run couldn't assess
  it, naming what it tracks, rather than its last status.
- **A different token login (secure-it, bump-it)**: issues and PRs are found by their creator, with signed records or
  without, so a write PAT from another account starts over. secure-it opens new issues, and the old ones' dismissals
  and attempts no longer count. Both tools leave the other account's open PRs alone and may open new ones beside them.

- **A push that lands without the tool knowing (secure-it, bump-it)**: if the process dies right after a push, or
  `git push` reports a failure GitHub didn't have, the PR's body still names the previous head. Runs read that as
  someone else's push and leave the PR alone. Review reports it and says to close the PR if nobody took it over, after
  which a later run recomputes it. Until then a new PR may open beside it. When both answers to the body update are lost
  and GitHub still shows the old head, the run reports an error for a PR that was in fact updated; the next one goes on.
- **An action with no immutable release, newly used (gate)**: a new or additional occurrence fails unless its
  owner is listed in `trustedPackages["GitHub Actions"].owners`. Existing uses do not authorize more copies.
  The gate documents the [scope and risks of trusting an owner](../core/gate/reference.md#configuration-githubsupply-chainjson).
  This repository trusts `actions` and `aws-actions`; adopters choose their own policy.
- **Publishing waits for the release's CI only so long**: `publish-agent-runtime.yml` requires the tag's commit to have
  its `check` and `gate / supply-chain` checks green, watching main's `ci` runs still in progress on it for up to 20 minutes.
  A run that outlasts that, or one that doesn't exist yet when the publish lists them, fails it before packing (nothing
  publishes), and it isn't retried when they pass: re-run the publish run's failed jobs once they're green.
- **No downgrade for a vulnerability without a newer fix (secure-it)**: when no newer version fixes an advisory, it's
  reported as unfixable even if an older version in the same line isn't affected (a bug a later minor or patch
  introduced). Moving down only to leave malware is deliberate: doing it for vulnerabilities too would touch planning,
  what counts as unfixable, floors and the npm and Gradle writers for a case we expect to be rare. A person can move down by hand or
  add an exception.
- **A repository advisory tagged as malware can start a fix (secure-it)**: whoever controls a dependency's repository
  can tag an advisory CWE-506 on the installed version, and secure-it plans a malware move with no reviewed source,
  possibly to an older version; tagging the other versions too could steer it. The version it lands on must be past
  the release-age wait and bring no advisory the installed version lacks, in OSV, GitHub's database or that
  repository, and a person merges the PR, so it stays as it is.
- **A second use of an Action only its repository tags as malware (gate)**: the gate tracks each action path by
  workflow file. A PR adding another use of the same action path and version in the same file warns. A new workflow
  file or another affected action path fails. A repeated use can run in a job with different permissions or access
  to secrets.
- **A repository advisory range read too wide**: a lone upper bound followed by a closed interval
  (`< 3.0.0, >= 1.0.0 < 2.0.0`) reads as either of them, as maintainers' comma-as-OR lists mean, so an AND range
  written that way counts versions outside it as affected when no reviewed record names the same package and
  ecosystem. A non-withdrawn reviewed record that independently clears the version takes precedence; the drop is
  reported as a note. The two-bound form (`< 2.0.0, >= 1.0.0`) reads as its interval.
- **GitHub source repository matching stays as in v0.5.2**: a repository URL whose host only ends in `github.com`
  (`notgithub.com/acme/lib`), or names it in a path, query or fragment, can be read as the wrong GitHub repository.
  A numeric port in a URL (`https://github.com:443/acme/lib`) can be read as the owner (`443/acme`). These limits
  only add or miss repository advisories; OSV still covers the package.
- **A GitHub Actions advisory filed under a URL**: the gate asks GitHub for `owner/repo` and `owner/repo/path`. An advisory
  GitHub's database files under another form of the name, such as the action's full URL, isn't found. GitHub's filter
  distinguishes case: the gate asks in lower case and with the repository's own capitals, not with any other.
- **An override whose copies are all nested**: bump-it can raise a security floor's exact override when every copy it
  governs is nested, but secure-it's next raise of it, starting from the raised version, is refused unless the plan also
  covers a copy at `node_modules/<package>`. The refusal is visible; until a person moves the override and its floor, the
  finding stays open.
- **An override raise that leaves a copy behind**: when npm keeps a copy of the package at its old version after
  bump-it raises its override (one bundled in another package, say), or the update leaves no copy of the package at
  all, the run refuses the whole routine update, unrelated moves included, and says why. Major units continue on their
  own.
- **Very large inputs with Claude Code (`@leanish/agent-runtime`)**: the input travels as one command-line argument,
  which the operating system limits (about 1 MB in all on macOS; 128 KB per argument on Linux with its usual 4 KB
  pages). A larger one fails before Claude Code starts.
- **Operating-system packages** in container images: no scanner here reads them (Trivy or similar, later). Dockerfile CLIs are covered only through configured npm manifests and locks.
- **Code copied into a package without its own manifest**: npm bundles are read package by package (each bundled `node_modules/<name>/package.json`); JavaScript vendored into a package's own files isn't a package anywhere, so its advisories can't match.
- **Shaded Java dependencies**: classes a library copies (and usually relocates) into its own jar aren't a module in the Gradle inventory, only the jar that ships them is; an advisory on the shaded library doesn't match it, and the only fix is another version of the shading artifact.
- **What a Gradle build hides or changes in either inventory** in the shared inventory job (see the [security model](security-model.md)), and dependencies that aren't external modules: the inventory exports module coordinates only, so local files and JARs aren't covered.
- **Advisories behind a `strictly(...)` pin**: the tools never move the owner's strict versions, so secure-it reports a fix that needs one as blocked, and the default branch's scan keeps failing until the owner moves the pin.
- **Strict pins Gradle doesn't resolve, by deliberate choice**: verification relies on Gradle's inventory and the planned reference comparison ([what it compares](security-model.md#secure-it-and-bump-it)), and doesn't parse source files or unused catalog entries separately. A pin in an inactive branch, an unused catalog entry, any code Gradle doesn't interpret for the inventoried configuration, or a build the inventory doesn't run (left out of `gradle.builds`, or not discovered) isn't checked. The owner chose this scope: the agent's instructions still forbid moving any strict pin, and the PR diff lets the owner review the ones Gradle didn't see.
- **Gradle metadata outside the reference comparison**: declaration `because(...)` reasons and resolved graph edges are exported but not compared with the planned reference; secure-it checks floor reasons separately. Local files, artifacts, attributes and capabilities are outside the exported module/version comparison.
- **A local action behind a link (gate)**: the gate reads a symbolic link in a commit as the path it points to, so a local action behind a linked `action.yml` or a linked parent folder isn't read. GitHub does run such an action, so a PR can place a remote `uses:` behind one, and the gate can miss it without reporting any gap (a linked folder can instead report a misleading gap about a missing `action.yml`). A real run shows GitHub refuses a workflow or reusable workflow behind a link as invalid, and starts no run from a linked `.github`. This is pre-existing in 0.5.1. The tools refuse edits that add links or change what's behind one.
- **An unpinned action moved into a step (gate)**: the comparison counts each action's occurrences in a file, so moving `uses: acme/action@main` from an `env` map (or another non-step key read as an action) into a step of the same workflow leaves the count unchanged and isn't required to be pinned: it's only reported as an unpinned-action gap, not failed. Pre-existing in 0.5.2.
- **Gradle floor removal and parent configurations (secure-it)**: the reference build that checks a floor removal
  snapshots what the configuration inherits, after the projects are evaluated. A dependency the build adds to a
  parent configuration later is missing from it, so a correct removal fails verification and needs a person. An
  edit that also changes a shared parent goes unnoticed only when the change leaves every inventoried
  configuration's declarations and resolution as the reference has them. Both are pre-existing in 0.7.1.
- **Removing a configuration's only declared floor (secure-it)**: when the floor is the configuration's only
  dependency of its own, removing it lets its default dependencies apply (checkstyle's tool version, for instance),
  which exact declaration preservation refuses; the removal fails visibly. Pre-existing in 0.7.1.
- **A young npm carrier fixing only its own advisories is refused late (secure-it)**: when a carrier's bundle fixes nothing reviewed (its
  bundled findings are only in the project's repository advisories), secure-it may still pick a young carrier version
  for the carrier's own advisories that the ordinary young-fix rule refuses. Unless another justification applies (a
  required-dependency proof or a valid release-age exception), verification refuses it before anything is published,
  after the agent's work. Refusing it while planning would need what only verification knows (versions
  another fix requires, the whole PR's candidates), so it's left to verification. New in 0.8.0.
- **No run-level budget for advisory evidence (secure-it)**: evidence is collected separately per held version, with up
  to 16 id lookups per advisory group for each of GitHub's advisory database and OSV; repository-advisory pagination
  has a separate cap. No request budget spans the run, so many held versions can spend much of the shared GitHub API
  quota. New in 0.8.0.
- **Failed advisory lookups while choosing direct versions and npm peers (bump-it)**: when a reviewed lookup fails, the
  repository's own finding is judged as if no reviewed source reported it. A version that adds that finding is passed
  over. One whose finding the current version already has can still be chosen, even if a reviewed source would report it
  only for the newer version; verification and the PR's gate ask again, and refuse it if the answer confirms a finding
  the gate treats as new and no exception covers. The run's coverage gaps name the failed lookup. For a transitive npm
  version that depends on the answer, bump-it stays on an admissible base version instead, or fails visibly without one.
- **Branch names Git refuses (secure-it, bump-it)**: when the name made from an update's topic has two periods in a
  row or ends in `.lock`, Git doesn't accept it, so that unit fails visibly and opens no PR.
- **Publisher identity before the change exists (secure-it, bump-it)**: verification judges a version's publisher
  against every copy of the package the change replaces in that lockfile. secure-it's security fixes are planned the
  same way, since a package's copies move in one unit. Other planners don't know yet which copies npm will replace
  together: secure-it's parent and direct-peer moves and bump-it's npm moves check each source version on its own,
  and a required version is checked against the copy at its own path. They can refuse a move verification would
  accept (when another copy replaced with it widens the publisher's history), and leave the rest to verification on
  the materialized change. The gate's verdict on a PR is unaffected. Narrowed in 0.9.0.
- **Held bodies keep raw length budgets (secure-it)**: a held PR's body is composed within raw UTF-16 budgets (61,440
  for fresh text, 65,280 with its marker), which can cut table rows, drop evidence or refuse a body publication
  would accept. Publication checks every body as it sends it. Kept since 0.8.0.
- **Held work that only plans together fails until it ages (secure-it)**: held groups that cannot be planned or
  resolved separately fail visibly until their versions age into the aged batch or a person moves them. An aged
  batch planning failure can also block young npm work; existing affected PRs are kept. References run only in final
  verification after authorization. The coupling and failure-propagation rules are in [secure-it](../secure-it/reference.md#what-a-run-does), step 3. Narrowed in 0.9.0.
- **Ignored Gradle configurations' failures compared as text (secure-it, bump-it)**: when an ignored configuration
  resolves nothing, its failure text, declarations and constraints are all the reference can compare. A resolution
  rule that leaves those unchanged is unseen. Variable paths the inventory cannot normalize can also make equivalent
  failures differ and refuse a valid edit. See the [gate's normalization rules](../core/gate/reference.md#gradle-builds).
  New in 0.9.0 (bump-it in 0.9.1); narrowed in 0.9.1.
- **Some listing failures stay quiet notes (secure-it, bump-it)**: an action with more releases than the gate reads
  has an incomplete version listing, which neither tool reports under `errors`: secure-it blocks that action's fix
  with the note "the registry doesn't list …'s versions completely, so the rule can't be applied", and bump-it gives
  it no move with "the registry doesn't list …'s versions completely" among its waiting problems. The same notes cover
  a Maven package that no configured repository lists (each answers 404). bump-it's npm resolution also leaves a
  transitive copy whose versions the registry couldn't list, or didn't list completely, where it is, with a plain
  note ("… stays at …: the registry couldn't list …'s versions: …"). Other listing failures fail the run: a Maven
  repository that answers another error, or metadata without `<versions>`, and the npm listing of a package the gate
  reads for a fix or a direct dependency. Pre-existing in 0.8.x.
- **Late-computed new majors (bump-it)**: the first pass computes the routine, majors with an open PR and the first
  `maxNewMajorsPerRun` new majors. Their failed direct-peer sets protect every unit's PR before any acts. Later new
  majors aren't computed if deferred; their failed reads become known when they run. If an earlier new major doesn't
  publish, a later one can still run in the same run and is computed in its turn. Its undecided sets block its moves
  and reach `errors`, and protect subsequent units' PRs, but PRs already handled aren't rechecked and may already have
  been rewritten. This accepted limit keeps execution order and the cap on actual new publications. New in 0.9.1.
- **npm aliases without a version** (`"compat": "npm:lib"`): the inventory reads them, but neither tool can rewrite them, so an update fails visibly and a person makes it.
- **An excepted version moved to another affected one (bump-it)**: a vulnerability exception names an exact version.
  When a routine moves an excepted package to a newer version the same advisory still affects, the PR's gate takes the
  finding for inherited (a warning) and passes, but the exception no longer covers it, so the default branch's next
  full scan fails until the exception names the new version too (one only the package's own repository reports just
  warns there). Seen with vite 8.3.4 → 8.3.5 (#477, #479): the person reviewing the PR has to notice it.
- **Induced versions from npm mirrors (bump-it)**: a major's induced-version deprecation check skips copies whose lockfile `resolved` URL is outside `https://registry.npmjs.org/`, including mirrors; the gate's source rules still apply. Pre-existing.
- **An Action repository GitHub doesn't find (gate)**: the gate asks for the repository's own spelling to look up its advisories
  under it. When GitHub answers 404, or the repository was renamed, it looks them up in lower case only, as before 0.12.1;
  any other error fails the check.
- **Notes about split packages count toward the plan's size (bump-it)**: a routine whose recorded plan barely fit in its PR
  can go over the limit with them. That routine then fails visibly, and the other units go on. New in 0.12.2.
- **A routine with nothing to stay on (bump-it)**: candidates are tried newest first, and a reviewed advisory lookup that
  fails for one leaves the copy at an admissible base version: its own, or another copy's of the same package in that
  lockfile. With none (a package npm adds, say), the whole routine fails visibly, other packages' moves included. Other
  units go on, and a later run tries again; it fails each time if what stopped the lookup is an advisory with more ids
  than the 16 it covers. New in 0.12.1.
- **Scheduled runs are best effort**: GitHub may delay or skip them, and disables them after 60 days without activity in a public repository. Nothing else watches that the scheduled scan still runs.

## Checks that fail rather than leave a gap

These apply to versions a PR adds or changes, in `compare`; unchanged versions and the full `scan` don't get them.

- **Packages from another npm registry**: age and identity are checked against the npm registry only, so they fail, or (trusted packages) need a reviewed `identity` exception.
- **Maven versions outside Maven Central and the Gradle Plugin Portal**: their release age can't be checked, so they fail unless their repository is listed in `maven.repositories`. Trusted Maven packages skip the age check.

bump-it's major computation refuses every npmjs-resolved version absent from base and not at a checked direct target
unless its registry catalog can be read and lists it as non-deprecated. Newly declared root/workspace dependencies
are included, peers or not; bundled copies are exempt.

## Automated test coverage

- **Reusable workflow required-check guards**: [gate-workflow.test.ts](../core/gate/test/gate-workflow.test.ts)
  executes both jobs' event/ref validator and the inventory/comparison failure guards; it checks sequential inventory
  wiring, required-job conditions, cooldown report handling and this repository's downstream `check` condition.
  [publish-workflow.test.ts](../core/gate/test/publish-workflow.test.ts) executes the publisher's check-selection step
  with mocked commands, checking the `check` and `gate / supply-chain` query arguments. These tests do not emulate
  Actions scheduling or run both Gradle inventories together on a runner; candidate-pinned PR and default-branch
  scan runs provide that evidence.

## Gradle wrapper updates

bump-it selects and verifies the root Gradle wrapper outside the gate's dependency inventory:

- It reads stable, non-broken releases from services.gradle.org and published repository advisories from
  gradle/gradle; it doesn't scan the distribution archive.
- Nested wrappers, mirrors, custom distributions and prerelease base wrappers are not upgraded.
- The official wrapper jar is checksummed. The generated shell/batch scripts aren't compared with official ones, but
  all four generated files are protected against agent edits, byte for byte and by executable mode.
- A missing or unreadable advisory range leaves the wrapper out with a reported reason; other moves continue.
  Verification of a planned wrapper fails closed.
