# Security model

What can run where, and which credential it can reach. Two ideas hold it together:

- **Code from the repository never runs next to a credential that can write.**
- **The verdict and the versions come from this code,** not from the repository's build or the coding agent.

## The CI gate

| Job | Runs code from the repository | Token | Writes |
|---|---|---|---|
| `inventory`: base, then head | Yes: Gradle runs the build to learn what it resolves | `contents: read` | Both inventories, as one artifact |
| `supply-chain`: the verdict | No: it reads lockfiles and workflows from git, and the inventories as data | `contents: read` | Its report |
| `cooldown`, on PRs | No: it reads the verdict's report | `contents: read` | Nothing. It's red while young versions are held |

**What protects the verdict:**

- **It never leaves the job that computes it.** The job's result is the check, so an artifact from another job can't replace it. The verdict and the cooldown run whatever happened before them, and fail if the previous step did.
- **The build gets no token.** Checkouts keep no credentials, and the GitHub and Actions tokens are removed from Gradle's environment.
- **Only the expected events count:** PRs are compared; pushes, schedules and manual runs scan the default branch; anything else fails.

**What it can't prevent:**

- **A malicious build can lie about its dependencies.** Gradle runs the build's own code, so a script or plugin can alter both inventories, in one job that shares the machine and Gradle's home. The split keeps that code away from the comparison and the credentials, not from lying. Review changes to the build.
- **A PR from a fork is judged by its own workflow file,** with a read-only token and no secrets. Its check is only as trustworthy as the PR ([more](../core/gate/reference.md#how-the-workflow-runs)).

### npm signature verification

After a passing comparison, the `supply-chain` job checks npm's signatures and attestations. It has to run npm, so it does it away from the repository:

- **In a clean project per lockfile,** with only that lockfile and the `package.json` files of the root and the workspaces. The repository's `.npmrc`, executables and installed modules aren't copied, and links can't leave the project.
- **Without scripts, Git, tokens, proxies or npm settings** from the environment, and with an empty home and cache. It runs `npm ci` and then `npm audit signatures`.
- **Only from the registries in the gate's configuration.** Git, URL and external file dependencies are refused. A scope recorded from two registries fails.

It is not an operating-system sandbox for npm: it trusts the runner's Node and npm, and how npm reads archives and checks signatures. It has no credentials for private registries.

### Reading npm archives for bundled fixes

To prove that a young package fixes something it carries inside, the gate reads its archive itself. It downloads it only from the npm registry, without redirects, within fixed limits of size and time, and checks its sha512 against the one in the lockfile (or, for a candidate, in the registry) before using anything.

It reads the archive in memory and keeps only the package manifests: nothing is written or executed. Links, repeated or absolute paths, `..`, and a bundled package without a manifest make it unreadable. **An archive it can't read never counts as empty or clean:** the young version stays unjustified. What counts as a fix is in the [gate's reference](../core/gate/reference.md#a-young-carrier-with-a-bundled-fix-npm).

## Young versions: the cooldown

**New versions wait because malicious releases tend to be noticed and pulled within days.** A stolen publishing token or a hijacked release workflow is enough to publish one.

**A young security fix is what such an attacker would imitate:** the advisory creates the urgency, and its severity says nothing about whether the release is genuine. The gate can prove that a version is the one the rule picks. That limits which young version comes in; it doesn't make it safe, and the build, the tests and CI run it either way. So a proven fix is still [held](../core/gate/reference.md#the-cooldown-young-versions-are-held-however-justified) until it ages or a person accepts it early, after reading [secure-it's warning](../secure-it/reference.md#the-cooldown-warning).

**For actions, only an immutable release has an age.** Otherwise, whoever controls the action could move an old tag to new code, which would arrive already "old".

**An advisory that only the package's own repository publishes can detect, but not justify.** It can arrive days before GitHub or OSV review it, but whoever controls the repository could publish an advisory and a "fixed" version together. So, malware aside, it never triggers a fix or excuses a young version, and it doesn't fail what didn't change. It can still rule a version out, which the plan records ([how each source counts](../core/gate/reference.md#how-each-source-counts)).

**A PR can change its own policy.** The gate notes changes to the wait, the trusted packages and the registries in `.github/supply-chain.json`. It [warns when the PR makes it check less](../core/gate/reference.md#a-pr-that-checks-less): a lockfile or Gradle build that's still in the repository and it no longer reads, or a new entry in `gradle.ignoreConfigurations`. None of this fails the check, and nothing points out the rest, such as `repositories` or `compatibleLines`: review that file's whole diff, and the exceptions'. The tools can't edit that file.

## The gate itself

- **It's pinned:** the workflow and its code to one commit, OSV-Scanner to a version and sha256 ([`tools.json`](../core/gate/tools.json)), and its few dependencies to this repository's lockfile, installed without scripts.
- **It fails when it can't judge.** An unreachable registry, OSV or GitHub, data that doesn't parse, or a build that doesn't resolve is never "clean". What it can't read but doesn't need is a [reported gap](coverage-gaps.md#reported-gaps).
- **A version can't change silently.** A lockfile entry with the same name and version, but another source, checksum or bundling, fails. npm may only fill in a missing checksum.
- **It distrusts what it reads.** XML has limits of size, nesting and entities, and fetches nothing. Over a limit, a POM gives no source repository (a gap), and Maven metadata fails the check. Package names from a lockfile can't change the address the gate asks.
- **It retries only lost connections:** GET and HEAD, at most twice, after 250 to 750 ms and then 500 to 1,500 ms. HTTP errors, malformed answers and writes aren't retried. If it still fails, the check fails and names the request. Lookups of source repositories run 16 at a time.

## secure-it and bump-it

### Credentials

| Secret, in the macOS Keychain | Who gets it |
| --- | --- |
| Write PAT | The tool's own process, and `git` when GitHub asks it to authenticate, through a pipe. It's never in a command's arguments, an environment variable or the clone's Git configuration |
| Read-only PAT | The coding agent, as `GH_TOKEN` |
| Signing key | Only the tool's own process, and only with signed records |

The two PATs must differ. [Names and overrides](tool-configuration.md#agentyaml).

### Sandbox

**The repository's code and the agent run in a sandbox,** never in the tool's process. Under it, checked on macOS:

- they can write only in the working copy, the temporary folders and the build cache;
- they can't reach the Keychain or read sensitive places in the home, such as `~/.ssh`, `~/.aws`, shell startup files and the agents' logins; their commands can't through a symbolic link either. As logins count whatever is directly in the home when the run starts with a name that starts with `.codex` or `.claude`, and the one in `CODEX_HOME`: put any other in [`readDeny`](tool-configuration.md#agentyaml);
- they can reach the network.

**The tool runs npm and Gradle there too:** npm without scripts and only on the lockfile, and Gradle always with `--no-daemon`, because a reused daemon keeps the permissions of the sandbox that started it. The agent is asked to pass the flag too, but its own commands may start daemons; the tool's never connect to them.

**Claude Code gets the same limits through its own settings,** without the user's, the project's or MCP servers:

- every command runs in the sandbox, with no way out, and the file tools have the same denied paths;
- it has no tools to publish, send messages, schedule, browse or start sub-agents, and no hooks but those of a managed policy;
- its sandbox can reach macOS's certificate service, because without it `gh` can't verify TLS. That service is a possible way to leak data, as Claude Code's documentation says.

Codex is required either way: the tool's own commands run under `codex sandbox`.

### What the agent can change

**The agent edits files, and the tool decides what gets published.**

- **It can't commit or push.** Git's metadata is out of its reach. The tool takes a snapshot when the agent finishes, verifies it, and publishes exactly that. Nothing written later is published.
- **It finds none of your GitHub credentials,** even through a credential helper. The `git` and `gh` guards on its PATH catch mistakes early, but the limit is the read-only token.
- **It can't publish a link that reaches other places.** This is a check of the finished edit, not a limit while the agent runs: what it can read then depends only on the denied paths above. The tools refuse an edit that adds or changes a symbolic link or submodule, or changes what a link leads to. They also refuse any edit while a link leads out of the repository, unless the edit removes it.
- **It can't choose versions.** The tool writes npm files itself, and compares a Gradle edit with what Gradle resolves when it applies the plan to the base. `compare` then judges every version, with no exemption for those that npm's age rule was told to ignore. secure-it tells it to ignore the trusted scopes, the young versions it planned, and those already locked that are young or have no readable date, and reports all but the scopes.
- **It never writes the Gradle wrapper.** The tool [generates it](../bump-it/reference.md#gradle-wrapper) twice in the sandbox, and protects the files from later edits.
- **It can't change floors or policy.** secure-it changes security floors only as planned, and removes them only with [a proof](../secure-it/reference.md#removing-redundant-security-floors). Incomplete data keeps them.

**Strict pins stay the owner's.** Neither tool plans to move a Gradle `strictly(...)` pin where the change acts. After the edit, each configuration must declare the same versions and constraints as the plan: strict, required, preferred and rejected ones. Adding, removing or weakening a pin fails, even if what resolves is the same. Pins that Gradle doesn't interpret [aren't checked](coverage-gaps.md#gradle).

### Pull requests

- **A PR is the tool's only if its write login opened it, from a branch in the repository itself.** Copying a branch name, label or text gets nothing.
- **What the tool will act on is signed, by default:** the published commit, the branches, the plan, how many times it was adapted, and secure-it's `Tracks` line. If any of it was edited, or someone pushed, the tool leaves the PR alone. Prose can be edited. With `records: trusted-editors` nothing is signed, and whoever can edit the PR is trusted. [What a signature doesn't stop](coverage-gaps.md#records-and-signatures).
- **Before every write, the tool reads the PR again,** and stops if it's no longer its own at the expected commit.
- **A push and its description stay together.** If the description can't be updated after a push, the tool tries again, and reads the PR in case the update did land. If it can't confirm that, the run reports an error and tries to close the PR, as long as it's still its own draft at that commit, so that a later run recomputes it. A PR that stays open with an older commit's description, because closing it failed or the tool died in between, is left alone until a person closes it.
- **Your machine stays out of the text.** Local paths in the title, description and commit message become relative or `<local path>`, if they are in the working copy, home, temporary, state or cache folders ([rules](../core/tool-runtime/README.md)).
- **Nothing merges by itself,** and the repository's rules apply as to any PR.

### secure-it's issues

An issue never chooses a version: the code does. secure-it reads only issues that its own login opened, so someone who can only open issues can't start or steer anything. **A person has two inputs:**

- **Closing an issue dismisses its findings.** It's a decision, not housekeeping: no new issue opens for them until they are gone and come back. It doesn't close an open PR for the same fix ([details](../secure-it/reference.md#dismissing-findings)).
- **The `take-early` label runs one early attempt,** for the exact young versions the issue showed. It counts only if someone with write access added it after their own unedited comment, `take-early: <reason>` ([details](../secure-it/reference.md#taking-a-fix-early-take-early)).

secure-it keeps its record hidden in the issue's description, which anyone who can edit issues can change. A signed record that was edited reads as none: an open issue with one stops new issues until a person restores or closes it. With `records: trusted-editors`, an edited record is believed, and can [stretch what a label allowed](coverage-gaps.md#records-and-signatures).

### Scheduled app tasks

An app task runs one exact launcher command outside the app's sandbox. So run it from its own folder (`~/.local/share/leanish/tasks/<task>`), never the tools' checkout: the task can write in its folder, and must not be able to change what it launches. [Setup](../core/setup/commands.md#local-app-schedules) prepares that folder. For a Claude task, check yourself which folder it really runs in, and that its permission mode doesn't approve edits outside it.

## triage-it

It reads issues that anyone can write, and the rules above for secure-it and bump-it aren't its own: it has no tokens, and uses your `gh` and Git logins.

- **The agent never gets them.** The command reads the issue and clones the code before the agent starts, and other code publishes after it finishes.
- **The agent can only read** the ticket and a new clone of the default branch. It can't run commands, edit files or browse the web.
- **The issue chooses nothing.** The repository, the model and `--publish` come from your command, and `publishIn` in your configuration says where it may write.
- **What it can write is fixed:** one comment, the label `pre-accepted`, and closing that issue. The code does nothing else, though your login could.
- **It publishes without asking,** so what the agent wrote reaches the issue before anyone reads it. Leave `--publish` off where that would matter. [What it checks first](../triage-it/README.md#let-it-publish), and [its limits](coverage-gaps.md#triage-it).
