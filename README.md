# leanish-development

**Tools that take the upkeep out of your repositories. You decide every merge.**

The first job is your supply chain. The second is your users' documentation: [document-it](document-it/README.md) flags where it may no longer match the code. The third is your issues: [triage-it](triage-it/README.md) reads one against the code and says whether it can be done, and what it would take.

## Dependency security that blames the right pull request

For repositories that use npm, Gradle or GitHub Actions. Three tools share one set of rules:

| Tool | What it does for you | Runs on |
| --- | --- | --- |
| **The gate** | Fails a pull request for the vulnerabilities *it* adds; the ones you already had only warn. Known malware fails either way, with [one narrow exception](docs/what-it-handles.md#what-a-passing-gate-means). Scans your default branch every day | GitHub Actions |
| **secure-it** | Finds the smallest change your rules allow to fix a known vulnerability, however deep the dependency is. Opens the PR once the fix is verified | Your Mac |
| **bump-it** | Keeps versions fresh: routine updates in one PR, each major in its own, with the code adapted | Your Mac |

## Why not just Dependabot?

Keep its alerts on: they're good. This adds what they don't do:

- **Earlier warnings.** The gate also reads the advisories each project publishes in its own repository. When it
  first reported snappy-java's CVE-2026-90559, neither GitHub's reviewed database nor OSV [had it](docs/why.md).
- **Time to catch a bad release.** New versions normally wait seven days. The few exceptions follow
  [explicit rules](docs/what-it-handles.md).
- **What Gradle really resolves.** It checks the external modules your build really resolves, plugins and test tools
  included.
- **Code decides, AI adapts.** Code picks each version and verifies each change. A coding agent (Codex or Claude Code) edits
  what needs judgment, such as a major upgrade.

[The full comparison](docs/why.md), including what the alternatives do better.

## Start

Clone this repository and open it in the Claude Code or Codex desktop app. Then ask:

> install secure-it

"install bump-it" and "add a repository" work too. The [guided setup](core/setup/install.md) asks before it changes your
repository's settings.

Only want the gate? [Add it to a repository](core/gate/README.md#adopting-the-gate).

**You need:** GitHub Actions for the gate. For secure-it and bump-it, a Mac with Apple silicon, Node 24, Git 2.42 (or newer), `gh`, and
the Codex CLI for its sandbox, even if Claude Code is your agent. Start with npm 11.17 or newer: some fixes need it.
[All their prerequisites](docs/adopting-tools.md#prerequisites). document-it and triage-it list theirs in their READMEs.

## Know the limits

- It finds *known* vulnerabilities and malware. It doesn't analyze what's inside a package.
- A passing PR can still have [coverage gaps](docs/coverage-gaps.md). The report names those it detects, and the list has the
  rest.
- secure-it and bump-it open PRs, and can mark their own ready or close them. They never merge.
- triage-it answers and closes issues only with `--publish`, in the repositories you list, and nobody reads the comment first.

## Go deeper

| You want to | Read |
| --- | --- |
| Understand it in plain language | [What it handles, and where it stops](docs/what-it-handles.md) |
| Know the exact rules | [Gate](core/gate/reference.md), [secure-it](secure-it/reference.md) and [bump-it](bump-it/reference.md) references |
| Set policy, exceptions and floors | [The gate](core/gate/README.md) |
| Run secure-it and bump-it yourself | [Adopting the tools](docs/adopting-tools.md) and [configuration](docs/tool-configuration.md) |
| Judge the risk | [Security model](docs/security-model.md) and [validation evidence](docs/validation.md) |
| Release it | [Releasing](docs/releasing.md) and [recorded decisions](docs/simplification-candidates.md) |

## Work on the code

```bash
npm ci --ignore-scripts
npm run check
```

- Some tests skip locally, and a skip isn't a pass: [which ones, and why](docs/validation.md#automated-checks-and-skips).
- Use only TypeScript syntax that Node can strip (`erasableSyntaxOnly`): the lint depends on it.
- `npm run clean` removes test caches and coverage. `npm run clean:deps` also removes every `node_modules`.

The current release is **v0.13.1** ([changelog](CHANGELOG.md)). [Apache-2.0](LICENSE).
