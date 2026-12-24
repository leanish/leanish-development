# document-it

**Docs drift from the code in silence. document-it tells you where, and what they should say instead.**

It compares the README, `docs/` and the comments that describe behavior with what the code really does. You get a report of what looks **stale**, **wrong** or **missing**, how sure it is, and a proposed correction for each.

It doesn't touch style, change files or open pull requests. You apply what you agree with.

## Run it

From this repository, after `npm ci --ignore-scripts`:

```bash
node document-it/src/cli.ts ../widget > audit.md
```

| Option | What it does |
| --- | --- |
| `[directory]` | What to audit, inside a git repository. By default, where you are |
| `--json` | Prints JSON instead of Markdown |
| `--model`, `--effort` | Which Claude model to use, and how hard it should think |
| `--read-deny <path>` | A path the agent may not read. Repeat it for more |

**You need** Node 24, Git, and Claude Code 2.1.312 or newer, signed in.

## Good to know

- **It's a model's opinion.** Check each correction before you apply it. Two runs can find different things.
- **It reads what's on disk,** uncommitted and ignored files included, and what it reads goes to the model. Deny the files that shouldn't, such as `.env`.
- **It can't write files, run commands, browse the web or read outside the directory.** Claude Code sets those limits, and document-it also denies the usual places for credentials in your home.
- **A subdirectory costs less,** but the agent then sees only that part of the code.
- **Finding drift isn't a failure:** the exit code is still 0. The last line on stderr is a JSON summary, with the tokens used.
- **It checks files, not web pages.** The agent is told to look at READMEs, `docs/` and comments. It may also check other documentation in the directory, such as `AGENTS.md` or a site's sources, but that isn't guaranteed. A published site is never opened.
- **A GitHub wiki is a separate repository.** Alone, it has no code to compare with. Clone it inside the directory so the agent can see both.
- **An audit that takes over 30 minutes is stopped.**

What the agent is asked to do is in the [`verify-docs` skill](skills/verify-docs/SKILL.md). **Tests:** `npm run check`.
