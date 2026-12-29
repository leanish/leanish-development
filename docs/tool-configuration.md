# Tool configuration

secure-it and bump-it each read `~/.config/leanish/<tool>/agent.yaml`, or the file you pass with `--config /absolute/path/agent.yaml`. Start from a complete example: [secure-it](examples/secure-it-agent.yaml) or [bump-it](examples/bump-it-agent.yaml).

- **Each tool has its own** repositories, Keychain items, state and schedules.
- **Unknown fields fail,** a field of the other tool included.
- **Paths** can be absolute or start with `~/`. Variables such as `$HOME` aren't expanded.

Setup, permissions and schedules are in the [adoption guide](adopting-tools.md).

## agent.yaml

| Field | Default | What it does |
|---|---|---|
| `repos` | Required | The repositories you opt in, each with `repo: owner/repo`. A command always names one of them |
| `repos[].branch` | The repository's default branch | The base to plan against and open PRs to. A file lists a repository once, with one branch: [each other branch](#several-branches-of-one-repository) needs its own file |
| `agent.codingAgent` | Required | `claude-code` or `codex`. Both edit only inside [their sandbox](security-model.md#secure-it-and-bump-it) |
| `agent.model` | Required | For `claude-code`, a model its CLI accepts, such as `claude-haiku-5-5`. For `codex`, a model id, or a family (`sol`, `astra`, `luna`), which means the newest one in the CLI's catalog |
| `agent.effort` | Required | The effort of every agent call. The examples use `high` |
| `commitIdentity.name`, `commitIdentity.email` | Required | Author and committer of the tool's commits. Your global git identity isn't used |
| `records` | `signed` | How the tool trusts what it wrote in its PRs and issues. `signed`: with the signing key; what doesn't verify is ignored. `trusted-editors`: nothing is signed, and whoever can edit them is trusted. A missing key never switches to it. [More](security-model.md#secure-it-and-bump-it) |
| `secrets.write` | `leanish-<tool>-write` | Keychain service with the tool's write PAT |
| `secrets.read` | `leanish-<tool>-read` | Keychain service with the agent's read-only PAT. It must differ from the write one, in name and value |
| `secrets.signing` | `leanish-<tool>-signing` | Keychain service with the signing key: 64 lowercase hexadecimal characters (`openssl rand -hex 32`). Read only with `records: signed`, and never given to the agent. Without it, a signed tool doesn't start |
| `dirs.state` | `~/.local/share/leanish/<tool>` | Workspaces, git metadata, OSV-Scanner, the advisory cache and bump-it's deferred majors. Keep it outside temporary folders and the cache |
| `dirs.cache` | `~/.cache/leanish/<tool>` | Gradle's and npm's cache, which the sandbox can write. Keep it apart from the state, and one per tool |
| `readDeny` | `[]` | More absolute paths that sandboxed commands can't read, besides the usual sensitive ones. The model can see their names, never their contents. Anything else that is readable can reach the model's provider. A path with a glob character is refused: `* ? [ ]` and, with `claude-code`, also `{ } ! \` |
| `modelPrices` | OpenAI's Standard prices | Path to your own [price table](#optional-price-table) |
| `maxNewMajorsPerRun` | `3`, bump-it only | How many new major PRs a run opens. `0` defers them all. Updates to open ones don't count, and deferred ones go first next time |

Every repository in the file uses the same secrets. The two tools can share one pair of PATs through `secrets`.

**Locks** are in `${XDG_STATE_HOME:-$HOME/.local/state}/leanish/<tool>/locks`, and `dirs.state` doesn't move them. So everything that launches the same tool on the same repository should use the same user and `XDG_STATE_HOME`.

## Several branches of one repository

To keep a release branch fixed too, copy `agent.yaml` and change the branch:

```yaml
# ~/.config/leanish/secure-it/widget-1.x.yaml
repos:
  - repo: acme/widget
    branch: release/1.x
```

Then run each branch in turn, `run` and `review` alike:

```bash
core/tool-runtime/run.sh secure-it run acme/widget
core/tool-runtime/run.sh secure-it run acme/widget --config ~/.config/leanish/secure-it/widget-1.x.yaml
core/tool-runtime/run.sh secure-it review acme/widget
core/tool-runtime/run.sh secure-it review acme/widget --config ~/.config/leanish/secure-it/widget-1.x.yaml
```

- **Each branch has its own issues.** A finding fixed on `main` stays tracked on `release/1.x`, and a dismissal or a `take-early` label counts only on its issue's branch.
- **Each branch uses its own settings and exceptions files.** A fix that needs an exception for an advisory it brings is planned only on the branches that have the exception. On the others, the finding's issue says it's blocked.
- **Never run two at once.** They share the checkout in `dirs.state`, and the lock, one per tool and repository, refuses the second. The lock goes by the repository's name as you type it, so always use the same casing.
- **A renamed branch starts over,** and the old name's open issues [stay as they were](coverage-gaps.md#secure-its-issues).

## GitHub API usage and advisory cache

**Requests.** Just before `run finished`, every command writes one line to stderr with how many GitHub API requests it made and of which kind:

```json
{"ts":"2026-10-11T19:00:00.000Z","level":"info","msg":"GitHub API requests","tool":"secure-it","command":"run","repo":"acme/widget","total":3,"byKind":{"GET /repos/{owner}/{repo}/pulls":1,"GET /repos/{owner}/{repo}/security-advisories":2}}
```

Pages, retries and refused requests count one by one. Cache hits, git traffic and what the agent or other commands request don't count. The line has no addresses, values or credentials.

**Cache.** The local tools reuse a repository's security advisories for **one hour**, so an advisory published meanwhile can wait for a later run. The CI gate always reads them fresh. To force a read, delete `repository-advisories-v1` in `dirs.state`.

- **The agent and the builds can't write it,** because a build that could edit it could hide an advisory.
- **Each token has its own entries,** so another one can't reuse a private answer.
- **Only complete answers are kept,** empty ones included. Errors and partial lists never are.
- **If the cache fails,** the tool just asks again.

## Repository policy

The policy lives in the repository, and the gate's reference documents it:

| File | What it has |
|---|---|
| [`.github/supply-chain.json`](../core/gate/reference.md#configuration-githubsupply-chainjson) | Lockfiles and builds, registries, `releaseAgeDays`, trusted packages, repository mappings and compatible lines |
| [`.github/supply-chain-exceptions.json`](../core/gate/reference.md#exceptions-githubsupply-chain-exceptionsjson) | Exceptions for a vulnerability, a release age or a reviewed identity. For malware, only [what just its own repository calls that](../core/gate/reference.md#how-each-source-counts), in a full scan |
| [`.github/dependency-floors.json`](../core/gate/reference.md#floors-githubdependency-floorsjson) | Security and compatibility floors, and npm overrides |

The gate judges a PR by the policy that the PR itself has. The tools read it from the base, and can't change it, with two exceptions: a PR that moves versions removes the [exceptions it leaves unused](../core/gate/reference.md#exceptions-githubsupply-chain-exceptionsjson), and secure-it adds, raises and [removes](../secure-it/reference.md#removing-redundant-security-floors) security floors. Compatibility floors stay.

## Optional price table

`modelPrices` names a JSON file with one entry per **model id as it appears in the report**, not a family such as `sol`. It replaces the built-in table, so include every model you want priced:

| Field | What it has |
| --- | --- |
| `inputPerMTok`, `cachedInputPerMTok`, `cacheWritePerMTok`, `outputPerMTok` | US dollars per million tokens, 0 or more |
| `basis`, `source`, `asOf` | What the prices assume, the provider's page, and the date you checked it (`YYYY-MM-DD`) |
| `longContextThresholdTokens` and `longContext` | Optional: a whole number of tokens above 0, and the four prices for requests above it. With the threshold alone, one request above it leaves the whole call without a cost estimate |

Unknown fields fail. A model without an entry shows a gap instead of a cost, and prices older than 90 days add a gap beside it.

**The built-in table** has OpenAI's models: GPT-6.2 Sol, checked on 2026-12-04, and GPT-6.1 Sol, GPT-6 Sol, Astra and Luna, and GPT-5.6 Sol, Terra and Luna, checked on 2026-10-08 against [OpenAI's prices](https://developers.openai.com/api/docs/pricing). It assumes the Standard tier without a regional premium, cache writes at 1.25 times the input, and long context above 272,000 input tokens per request. For Claude, Fast, Flex or any other price, use your own table.

**The result is an estimate, not a bill or a spending limit.** So is Claude Code's own, `providerCostUsd`, which is recorded next to it. When Claude Code's totals have more tokens than its streamed requests, the difference is added to the largest one and marked as inexact; if that one is above the long-context threshold, the estimate is incomplete and says why.
