# document-it

**Docs drift from the code in silence. document-it flags where they may have, and what they should say instead.**

It compares the documentation for the people who use your project with what the code really does. You get a report of what looks **stale**, **wrong** or **missing**, what shows it, and a proposed correction for each. When two documents contradict each other and the code doesn't say which is right, it tells you what to confirm.

It doesn't touch style, change files or open pull requests. You apply what you agree with.

## Run it

From this repository, after `npm ci --ignore-scripts`:

```bash
node document-it/src/cli.ts ../widget > audit.md
```

| Option | What it does |
| --- | --- |
| `[directory]` | What to audit, inside a git repository with a commit. By default, where you are |
| `--json` | Prints JSON instead of Markdown |
| `--model` | Which Claude model to use. By default `sonnet`: in our trials, Haiku found nothing useful |
| `--effort` | How hard the model should think |
| `--read-deny <path>` | A path the agent may not read, relative to the audited directory. Repeat it for more |

**You need** Node 24, Git, and Claude Code 2.1.312 or newer, signed in.

## Which docs it checks

| Checked: for people who use the project | Left out |
| --- | --- |
| READMEs, usage pages and notes on upgrading | `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` |
| The sources of a documentation site | Build, release and architecture guides, and the changelog, except notes on upgrading |
| Command help and public API comments, such as Javadoc | Comments about internals |

In a README for both, it checks only the part for users. The agent decides by who a text is for, and the report lists what it checked, what it didn't get to and what it left out. A doc comment counts as checked only once compared with its own code.

It reads files, so a published site or a GitHub wiki isn't checked.

## Good to know

- **It's a model's opinion.** Check each correction before you apply it. Two runs can find different things.
- **It checks the quotes.** Each stale or wrong finding quotes a document. If document-it can't find the passage there, the finding goes to a section of its own, for you to check by hand, and doesn't count as a finding. That doesn't say whether the correction is right.
- **It reads what's on disk,** uncommitted and ignored files included, and what it reads goes to the model. Deny the files that shouldn't, such as `.env`.
- **The agent can't edit files, run commands, browse the web or read outside the directory.** Claude Code enforces those limits, not document-it. The usual places for credentials in your home are denied too.
- **A subdirectory usually costs less,** but the agent then sees only that part of the code.
- **Finding drift isn't a failure:** the exit code is still 0. The last line on stderr is a JSON summary, with the tokens used.
- **An audit that takes over 30 minutes is stopped.**

What the agent is asked to do is in the [`verify-docs` skill](skills/verify-docs/SKILL.md). **Tests:** `npm run check`. With `DOCUMENT_IT_CLAUDE_TESTS=1` it also checks the limits above against your Claude Code, which spends a few tokens.
