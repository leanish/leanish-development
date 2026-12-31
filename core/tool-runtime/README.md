# tool-runtime

**secure-it and bump-it decide what to change. This package publishes those changes, and guards them on the way.**

It's the code both tools share: configuration, their pull requests, the review loop and the sandbox. Read this if you maintain them. To use them, start with [Adopting the tools](../../docs/adopting-tools.md).

## The rules it holds

| Rule | How | Where |
| --- | --- | --- |
| **Touch only your own pull requests** | It must be open against the configured base, opened by the write token's login, from a `<tool>/<date>-<topic>` branch of the same repository, and carry the tool's marker or label. It's read again before the tool updates it, closes it or marks it ready: if someone pushed to it, the tool leaves it alone. With signed records, also if someone changed what the tool recorded | `own-pr.ts`, `ownership.ts` |
| **Trust only what the tool wrote** | The hidden state in the pull request is signed by default, with a key only the tool's process holds. The signature covers the state, the branches, the plan and lines such as `Tracks`, never the prose. With `records: trusted-editors`, nothing is signed | `record-signature.ts` |
| **Publish only what was verified** | The working tree must be exactly the one verification read. A changed plan starts again from a clean base, and joins the pull request as a new commit, never a force push | `reconcile.ts`, `publication.ts` |
| **Give the agent a clean desk** | Before each call, any change the tool can't explain stops the work. It accepts the files it wrote, the dependency files it restored and, when resolving a merge, the conflicted files and what Git merged cleanly (`AUTO_MERGE`). What it restored and what Git merged must still match, in the index and on disk | `agent-workspace.ts` |
| **Never run the repository's code loose** | When the tool runs Gradle or npm itself, it uses `codex sandbox`, whichever agent you use, with the agent's own policy: the same denied paths, environment and cache. Its Gradle commands pass `--no-daemon`; `runSandboxed` doesn't add it, so a new one has to | `sandboxed.ts` |
| **Keep your machine out of the text** | In titles, descriptions and commit messages, a path in the working copy becomes relative, and one in your home, temp, state or cache folders becomes `<local path>`. Names and notes from registries are shown as code, so they can't become links or mentions | `publication-text.ts`, `pr-text.ts` |
| **Respect the owner's pins** | The strict versions Gradle reports must match the planned reference | `gradle-reference.ts` |
| **Use a scanner nobody swapped** | OSV-Scanner is pinned, kept where the sandbox can't write and checked by sha256 before each use | `osv-scanner.ts` |

What each token and sandbox allows is in the [security model](../../docs/security-model.md#secure-it-and-bump-it).

## The review loop

`review` goes through the tool's open pull requests. For each one, the first case that applies wins:

1. **Someone else pushed, or the state isn't the tool's:** leave it alone.
2. **The tool has its own reason to stop:** stop. A reason to wait, such as a fix taken early, only keeps the draft from becoming ready: the next cases still apply.
3. **The base moved:** recompute the plan on the new base. The agent runs only if code has to be adapted again, because of conflicts or because the plan changed, and to make a removal of Gradle floors again on the new base.
4. **CI is pending, and nothing failed:** wait. **It's green:** mark the draft ready. **There are no checks:** report it. **The only failure is the gate's cooldown holding a version:** keep the draft and wait.
5. **CI failed:** the agent adapts secure-it's version fixes and bump-it's majors, twice at most. Other failures are only reported, and their pull requests stay open. When the attempts run out, the tool closes the pull request and says why.

Waiting and marking ready use no model. A failed CI adaptation uses one attempt. Once the agent's CLI has failed, everything else in that `review` that needs it waits for the next one, without spending an attempt. A problem with one pull request doesn't stop the rest.

**What it can't see:** CI is read from GitHub Actions and commit statuses, so other apps' check runs don't count. If a check your ruleset requires from Actions hasn't reported, the draft is still marked ready, with the outcome `ready-missing-required`, because some workflows start only then. GitHub still blocks the merge. If GitHub doesn't let it read the rulesets, it can't notice that one is missing. Required checks of classic branch protection aren't read.

## When publishing goes wrong

If the push works but updating the description fails, the tool tries once more. If that fails too, and it can't confirm the new description is there, it reports an error and tries to close the pull request, so a later run can start again. It closes it only if it's still the tool's draft, at the commit it pushed, and its description still names an earlier one.

The length is checked before the push: at most 256 UTF-16 units for the title and 65,536 for the description.

## The command

```bash
core/tool-runtime/run.sh <tool> run|review <owner/repo> [--config <file>]
```

- One run at a time per tool and repository: a second one exits with `75`.
- It reads two tokens from the Keychain and refuses them if they're equal. The agent only gets the read-only one.
- Its configuration is strict: an unknown field fails. [Every field](../../docs/tool-configuration.md).
- It ends with a `run finished` line of JSON on stderr. If the tool can't confirm it wrote one, `run.sh` writes its own.

Some of this code comes from another project: [PROVENANCE.md](PROVENANCE.md).
