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
| `--external <name>` | Audits [a wiki](#check-a-github-wiki) or [a website](#check-a-website) instead of a directory (experimental) |
| `--config <agent.yaml>` | With `--external`, where its configuration is. By default, `~/.config/leanish/document-it/agent.yaml` |
| `--json` | Prints JSON instead of Markdown |
| `--model` | Which Claude model to use. By default `sonnet`: in our trials, Haiku found nothing useful |
| `--effort` | How hard the model should think |
| `--read-deny <path>` | A path the agent may not read, relative to the audited directory; with `--external`, absolute. Repeat it for more |

**You need** Node 24, Git, and Claude Code 2.1.312 or newer, signed in.

## Which docs it checks

| Checked: for people who use the project | Left out |
| --- | --- |
| READMEs, usage pages and notes on upgrading | `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` |
| The sources of a documentation site | Build, release and architecture guides, and the changelog, except notes on upgrading |
| Command help and public API comments, such as Javadoc | Comments about internals |

In a README for both, it checks only the part for users. The agent decides by who a text is for, and the report lists what it checked, what it didn't get to and what it left out. A doc comment counts as checked only once compared with its own code.

In a directory it reads files, so it checks a site's sources, not the published site. If your site is built from a project you have, that's all you need. For documentation kept elsewhere, set up [a GitHub wiki](#check-a-github-wiki) or [a website](#check-a-website).

## Check a GitHub wiki

**Experimental:** `--external` and its configuration can change in any release.

One wiki can describe several projects that work together. Say which ones in `~/.config/leanish/document-it/agent.yaml`:

```yaml
externalDocs:
  - name: widget-docs
    type: github-wiki
    url: https://github.com/leanish/widget/wiki
    covers:
      - ~/dev/widget-server
      - ~/dev/widget-client
```

```bash
node document-it/src/cli.ts --external widget-docs > audit.md
```

All four fields are required. `covers` lists your local checkouts of the projects, and the wiki is compared with what they have on disk, so update them first. The report names the branch and commit of each one, and the wiki's commit.

- **The wiki is only read.** document-it copies its latest pages to a temporary directory with your own Git access, and deletes the copy at the end.
- **What isn't in the projects you list isn't judged.** A statement about another project goes to "Not checked", and so does a page the agent said nothing about.
- **Some files aren't copied:** hidden ones, instructions for coding agents, links, pages over 1 MiB or not in UTF-8, and those beyond the first 500. The report lists the pages among them.
- **A page can try to mislead the agent.** It's told to treat pages as text to check, never as instructions, and it can only read. But whoever edits the wiki can still try to skew the report, or get text from your projects quoted in it. Read the report before you share it.

## Check a website

**Experimental,** like the wiki. In the same file, with the same `covers`:

```yaml
externalDocs:
  - name: widget-site
    type: website
    url: https://widget.example.com/docs/
    covers:
      - ~/dev/widget-server
```

It reads the page at `url`, and those it links to at or under that address, up to 500 pages. After 5 minutes it starts no more. A narrower `url` costs less and leaves out what you don't need, such as a blog, old versions or translations. The report gives each page's address and the date it was read.

- **Public pages only.** It uses HTTPS, sends no credentials or cookies, and doesn't connect to private addresses.
- **It reads text, not images.** A page that needs JavaScript to show its text goes to "Not checked" with the reason, like any other link it can't read, such as a PDF.
- **It finds pages by their links,** ignoring what follows a `?`. It doesn't see a page that nothing links to, and doesn't read `robots.txt`.
- **A page can try to mislead the agent,** as in a wiki.

## Good to know

- **What matters most comes first.** Each finding says what it does to a reader: `unsafe` (following the docs exposes something or loses data), `breaks` (it fails or does nothing), `misleads` or `detail`. Within each, the surest go first.
- **It's a model's opinion,** the order included. Check each correction before you apply it. Two runs can find different things.
- **It reads what's on disk,** uncommitted and ignored files included, and what it reads goes to the model. Deny the files that shouldn't, such as `.env`.
- **The agent can only read** the audited directory or, with `--external`, the published pages and the projects in `covers`. It can't edit files, run commands or browse the web. Claude Code enforces those limits, not document-it. The usual places for credentials in your home are denied too.
- **A subdirectory usually costs less,** but the agent then sees only that part of the code.
- **Finding drift isn't a failure:** the exit code is still 0. The last line on stderr is a JSON summary, with the tokens used.
- **An agent that takes over 30 minutes is stopped.**

What the agent is asked to do is in the [`verify-docs` skill](skills/verify-docs/SKILL.md). **Tests:** `npm run check`. With `DOCUMENT_IT_CLAUDE_TESTS=1` it also checks the limits above against your Claude Code, which spends a few tokens.
