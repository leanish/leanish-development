# Releasing

Releases follow [release-flow](https://github.com/leanish/leanish-skills/blob/main/skills/wip/release-flow/SKILL.md): the reviews come first, by someone who didn't implement the changes, on a fixed commit of main. Only a commit that passed them is tagged as a candidate. This page has only what is specific to this repository.

- **The root version is the release.** Every workspace package stays private, and adopters use a reviewed commit.
- **One package goes to npm:** [`@leanish/agent-runtime`](#publishing-leanishagent-runtime), staged from each stable release.
- **The docs keep describing PAT mode.** GitHub App mode will be an alternative, not a replacement.

## Candidates

A candidate has already passed its reviews and this repository's CI. What's left is to try it for real:

**1. Publish the tag as a prerelease,** so that the guided installer can install it by name: `gh release create v<version>-rc.<n> --prerelease --verify-tag`. This repository's settings make it immutable, and the installer refuses one that isn't.

**2. If guided setup changed, install the candidate for real:** `release --candidate v<version>-rc.<n>`, then that tag as `--release`, with the fixture repositories opted in. Go through adopting the gate, a test run, the scheduled task, its readback and one unattended run. A candidate can touch only fixture repositories: `gate`, `batch`, `test-run` and `schedule` refuse any other. After the stable release, move the task to it (`schedule ... --release v<version>`) or delete it.

**3. If the gate changed, get its CI evidence from Actions,** with a PR (compare) and a push to the default branch (scan) in repositories pinned to the candidate. Running the tools doesn't move those pins.

**4. Last, the benchmark: run the fixture repositories once per agent,** Claude Code first and then Codex, with nothing else writing their configs. Do it only when every other check of the candidate found no blocker, and just the final release is left. If any of these steps finds a blocker, the fix makes a new commit, which goes through the reviews before it gets a new candidate.

```bash
node core/setup/src/cli.ts release --candidate v<version>-rc.<n>
bash core/setup/scripts/fixture-pass.sh --release v<version>-rc.<n> --owner <owner> \
  --agent claude-code|codex --model <model> --effort <effort> --out <directory>
```

- The output directory has to be outside the repository, and the installation's configs must list only fixture repositories.
- **Each pass starts by deleting every tool branch there,** which closes their PRs. To see which ones first, run `fixture-cleanup` on the same configs without `--apply`. It stops if a branch is blocked.
- Then it runs secure-it and bump-it with `batch`. It changes the configs' `agent:` section for the pass, and restores it at the end.
- **Save the evidence of a pass, its PRs and their CI, before starting the next one.** Closed PRs stay readable; their branches don't.

Runs from a candidate's checkout follow the [adoption guide](adopting-tools.md). Fixture repositories take part only in a candidate's passes, never in regular ones.

## Release PR

- **Set the version** in `package.json` and in both root version fields of `package-lock.json`. Leave every `private: true` and workspace version as it is.
- **Move the README's "current release" line** together with the CHANGELOG heading. `npm run check` fails while they differ.
- **Check what can skip in CI:** [the list](validation.md#automated-checks-and-skips).

## After the release

- **If the workflow or the gate changed, repin the adopters** to `leanish/leanish-development/.github/workflows/supply-chain.yml@<full-sha> # v<version>`. A release with only tool changes doesn't need it.
- **Fixture repositories follow every stable release:** `node core/setup/src/cli.ts fixture-repin --bump-it-config <path> --secure-it-config <path> --release v<version>`, first as it is and then with `--apply`. It opens one PR per repository, merged by hand once green.
- **Install the release and move the scheduled runner to it,** as the [adoption guide](adopting-tools.md) says.

Releases of the repositories that use these tools are separate decisions.

## trustedPackages migration

A config with the old `ownPackages` field fails as an unknown field since 0.12.0. A repository that still has it should follow [the guide in v0.11.1](https://github.com/leanish/leanish-development/blob/v0.11.1/docs/releasing.md#trustedpackages-migration), the last release that explains the change, and then move to a later one.

## Publishing @leanish/agent-runtime

The package lets other repositories run a coding agent the same way. Publishing a stable GitHub release starts [publish-agent-runtime.yml](../.github/workflows/publish-agent-runtime.yml), which stages it on npm with trusted publishing: no npm token is stored, and npm adds the provenance. **Nothing is public until the owner approves it on npm.**

1. **`prepare` checks and packs.** It accepts only a stable release whose commit is on main with `check` and `gate / supply-chain` green, and waits up to 20 minutes for CI that is still running. It packs the package, installs it in an empty project, imports every export, and records its sha512. It needs npm 11.15.0 or later, and can't publish. A tarball over 256 KiB encoded fails here, and is published by hand.
2. **`publish` stages exactly that tarball,** in the `npm` environment, after comparing its checksum.
3. **The owner approves it,** on npmjs.com or with `npm stage list @leanish/agent-runtime` and `npm stage approve <stage-id>`, with the second factor. To check the tarball first, `npm stage download <stage-id>` and compare its sha512 with the run's summary. The rest of the release doesn't wait for this.

**If `publish` fails,** look at the staged versions on npm before anything else, because npm keeps one per number and the workflow can't read them. If one has the expected checksum, approve it. If there is none, rerun `publish` alone, which GitHub allows for 30 days; after that, publish by hand. Once the version is public, a rerun only confirms its checksum.

The workflow passes the tarball between jobs as an output, not as an artifact, because the artifact actions have no immutable releases.

**Setup, once, by the owner:**

- **GitHub:** an environment called `npm`, limited to tags `v*`. It needs no reviewer, because the approval that counts is npm's.
- **npmjs.com:** a trusted publisher for GitHub Actions, with repository `leanish/leanish-development`, workflow `publish-agent-runtime.yml` and environment `npm`, **allowed only to `npm stage publish`**. If any publisher of the package may run `npm publish`, a workflow could skip the approval. Create it shortly before its first use, because it expires if unused. When it works, set "require two-factor authentication and disallow tokens".

**By hand,** if the workflow isn't available:

1. Check that the version isn't already staged. If it is, with the expected checksum, approve it; otherwise reject it with `npm stage reject <stage-id>`.
2. On the stable tag, run `npm ci` and `npm run pack -w @leanish/agent-runtime -- --out <absolute-dir>`. The last line it prints is the tarball's path ([what it contains](../core/agent-runtime/reference.md#publishing)).
3. Run `npm publish <tarball> --access public` with the owner's login. This way adds no provenance.

The manifest in the repository keeps `private: true` and `0.0.0`: only the one that the pack script generates is published.
