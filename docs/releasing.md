# Releasing supply-chain

Releases follow [release-flow](https://github.com/leanish/leanish-skills/blob/main/skills/wip/release-flow/SKILL.md).
This page only adds what is specific to this repository.

All workspace packages stay private in this repository, and adopters use a
reviewed Git commit. The root version identifies the release. One package,
`@leanish/agent-runtime`, is also staged on npm from each stable release; see
[Publishing @leanish/agent-runtime](#publishing-leanishagent-runtime). Keep PAT
mode documented; GitHub App mode remains deferred and will be an alternative to PAT
mode when implemented.

## Candidates

Publish each candidate tag as a GitHub prerelease
(`gh release create v<version>-rc.<n> --prerelease --verify-tag`), so the guided
installer can install it by name. The repository's immutable releases setting
makes it immutable on publication; `release --candidate` refuses it otherwise.

A candidate's real runs, before any release PR:

- When the release changes guided setup, accept it from the candidate: run the
  guided installation for real with `release --candidate v<version>-rc.<n>` and
  that tag as `--release`, with the fixture repositories as its opted-in
  repositories, through gate adoption, a test run, the app's scheduled task,
  its readback and one unattended run. A candidate only ever touches fixture
  repositories: `gate`, `batch`, `test-run` and `schedule` refuse anything
  else. After the stable release, move the acceptance task to the release
  (`schedule ... --release v<version>`) or delete it.
- Run the owner's fixture repositories once per coding-agent adapter, Claude
  Code first and then Codex, with the tools idle and nothing else writing
  their configs. Install the candidate first (`node core/setup/src/cli.ts
  release --candidate v<version>-rc.<n>`); a pass refuses an uninstalled
  release before touching anything. Then, per adapter:
  `bash core/setup/scripts/fixture-pass.sh --release v<version>-rc.<n> --owner
  <owner> --agent claude-code|codex --model <model> --effort <effort> --out
  <directory>` (the output directory outside the repository). The owner's
  installation configs must list only the fixture repositories. Each pass
  first deletes every tool branch on those repositories so it starts clean
  (GitHub closes their PRs with them; `fixture-cleanup` run on the same
  configs without `--apply` lists them), stopping if a branch is reported
  blocked, then runs secure-it and bump-it with `batch`. For the pass it
  switches the `agent:` section of those configs to the requested agent and
  restores them on any exit, so the regular configs stay as they are; it
  writes nothing to Git. Record each pass's evidence (its PRs and their CI)
  before starting the next one or cleaning: closed PRs stay readable, their
  branches don't.
- Runs from a candidate's checkout follow the
  [adoption guide](adopting-tools.md) and include the owner's fixture
  repositories (never in regular passes; only a candidate pass opts them in).
  A candidate's tool code doesn't change those repositories' gate pins: when
  the candidate changes the gate, get its CI evidence from runs pinned to it:
  a PR (compare) and a default-branch push (scan) through Actions, not only
  the CLI.

## Release PR

The version is the root's: set it in `package.json` and in both root version fields
of `package-lock.json`, and keep every `private: true` and workspace version intact.

CI exercises the real Gradle inventory acceptance tests, and
[validation](validation.md#automated-checks-and-skips) lists the checks and what
can skip. The docs that name the current release are the README's "current release"
line: it names the latest published version until the release PR moves it, together
with the CHANGELOG heading, to the one about to be published
(`test/documented-version.test.mjs`, part of `npm run check`, fails while they
differ).

## After the release

- When the reusable workflow or gate code changes, repin adopting workflows to
  `leanish/leanish-development/.github/workflows/supply-chain.yml@<full-sha> # v<version>`.
  Tool-only releases do not require gate repins. The owner's fixture repositories
  follow every stable release instead, through `node core/setup/src/cli.ts
  fixture-repin --bump-it-config <path> --secure-it-config <path> --release
  v<version>` (dry run, then `--apply`): one PR per fixture changing only the gate
  caller's ref and `# v<version>` comment, merged by hand once green. Their docs
  point at the workflow instead of repeating the version, so nothing else needs
  updating.
- The [adoption guide](adopting-tools.md) says how to install the tools. Switch the
  scheduled runner to the new install.

These steps release supply-chain only; consumer repository releases are separate
decisions.

## trustedPackages migration

This migration is over: a config with the old `ownPackages` field fails. Since 0.12.0 it
fails as an unknown field, without saying to rename it. A repository still on it should follow
[the guide in v0.11.1](https://github.com/leanish/leanish-development/blob/v0.11.1/docs/releasing.md#trustedpackages-migration),
the last release whose gate explains the rename and keeps the base's lockfiles and
Gradle builds during it, and move to a later release afterwards.

## Publishing @leanish/agent-runtime

`@leanish/agent-runtime` is published to npm as compiled JavaScript with
declarations, so other repositories can run a coding agent the same way. Its
first version, 0.9.0, was published by hand. Publishing a stable GitHub release
runs [publish-agent-runtime.yml](../.github/workflows/publish-agent-runtime.yml),
which stages the package with npm's trusted publishing (OIDC): no npm token is
stored anywhere, and npm adds provenance (it does for a public repository like
this one). A staged version isn't public until the owner approves it on npm.

1. `prepare` skips prereleases (candidates never publish) and accepts only a
   stable `v<major>.<minor>.<patch>` release. It requires the tag's commit on main with its
   `check` and `gate / supply-chain` checks green (`cooldown` runs on pull requests
   only; main's `ci` runs still in progress on that commit are watched to the
   end first, for up to 20 minutes; otherwise it fails before packing, and the
   run's failed jobs can be re-run), and npm 11.15.0 or later. It runs `npm ci`, packs the package
   (`npm run pack -w @leanish/agent-runtime`), checks the tarball's name and
   version against the tag, installs it in an empty project and imports every
   export, and records its sha512 integrity. It has no publishing permission.
   It hands the tarball to `publish` through its job outputs (base64, at most
   256 KiB encoded; a bigger tarball fails here and is published by hand). The
   workflow uses plain `git` and no artifact actions. This repository now trusts
   `actions`, so the gate permits them; the workflow still avoids the artifact
   actions because they have no immutable releases, using job outputs for the handoff.
2. `publish` runs in the `npm` environment and stages (`npm stage publish`)
   exactly the tarball `prepare` checked (its integrity is compared first). A
   rerun once the version is public only confirms the published integrity; one
   while it's still staged fails, since npm keeps one version of each number and
   the workflow can't read staged ones: look at the staged versions on npm first,
   and approve one with the expected integrity. Rerun `publish` alone while GitHub
   still lets the run be rerun (up to 30 days); after that, no rerun is
   possible (the workflow only starts from a release being published), so
   publish by hand (below).
3. The owner approves the staged version on npmjs.com, or with
   `npm stage list @leanish/agent-runtime` and `npm stage approve <stage-id>`,
   confirming with their second factor. `npm stage download <stage-id>` fetches
   the tarball to check it first: its sha512 is in the run's summary. Nothing
   else in the release flow waits for this.

**One-time setup, by the owner:**

- GitHub: an environment `npm` with deployments limited to tags `v*`. It needs
  no required reviewer: the approval that counts is npm's.
- npmjs.com, package settings: a trusted publisher for GitHub Actions with
  repository `leanish/leanish-development`, workflow `publish-agent-runtime.yml`
  and environment `npm`, allowed only to `npm stage publish`: with `npm publish`
  allowed too, by this publisher or another of the package's, a workflow could
  skip the approval on npm. Coming from a publisher that allowed `npm publish`,
  change that before publishing the first release that stages.
  Set it up shortly before the first staging through the workflow: it expires
  if it isn't used. Once that works, set "require two-factor
  authentication and disallow tokens".

**By hand** (the fallback, e.g. while the workflow is unavailable): check out
the stable tag, run `npm ci`, then
`npm run pack -w @leanish/agent-runtime -- --out <absolute-dir>` (it prints the
tarball's path as its last line; its
[reference](../core/agent-runtime/reference.md#publishing) says what it contains), and
`npm publish <tarball> --access public` with the owner's npm login, which asks
for the second factor itself and adds no provenance. If that version is already
staged with the expected integrity, approve it instead; otherwise reject it first
(`npm stage reject <stage-id>`), since npm takes each number once.

The repository's manifest keeps `private: true` and `0.0.0`; only the one the
pack script generates is published.
