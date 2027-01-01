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
| `--external <name>` | Audits [docs kept elsewhere](#check-docs-kept-elsewhere), such as a wiki, instead of a directory (experimental) |
| `--config <agent.yaml>` | With `--external`, where its configuration is. By default, `~/.config/leanish/document-it/agent.yaml` |
| `--json` | Prints JSON instead of Markdown |
| `--model` | Which Claude model to use. By default `sonnet` |
| `--effort` | How hard the model should think |
| `--read-deny <path>` | A path the agent may not read, relative to the audited directory; with `--external`, absolute. Repeat it for more. It goes by path, so it doesn't cover another hard link to the same file |

**You need** macOS or Linux, Node 24 or newer, Git, and Claude Code 2.1.312 or newer, signed in, with `CLAUDE_CONFIG_DIR` unset. It doesn't check Claude Code's version.

## Which docs it checks

| Checked: for people who use the project | Left out |
| --- | --- |
| READMEs, usage pages and notes on upgrading | `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` |
| The sources of a documentation site | Build, release and architecture guides, and the changelog, except notes on upgrading |
| Command help and public API comments, such as Javadoc | Comments about internals |

In a README for both, it checks only the part for users. The agent decides by who a text is for, and the report lists what it checked, what it didn't get to and what it left out. A doc comment counts as checked only once compared with its own code.

It reads files, so it checks a site's sources, not the published site. For documentation that isn't in the repository, [export it first](#check-docs-kept-elsewhere).

## Check docs kept elsewhere

**Experimental:** the commands, the configuration and the record can change in any release.

For a wiki, or any documentation that isn't in the project's repository. It takes two steps: export the pages to a directory, then audit it.

**1. Export the pages,** with the command for a GitHub wiki or the one for a website:

```bash
node document-it/src/export-wiki.ts https://github.com/leanish/widget/wiki ~/docs/widget-wiki
```

```bash
node document-it/src/export-site.ts https://widget.example.com/docs/ ~/docs/widget-site
```

Run it again to update the pages: when the run finishes, it replaces the whole export, and never a directory with other files in it, nor a link: give the directory itself. A page that couldn't be fetched this time is listed as skipped, and its earlier copy goes too. If no page can be exported, it fails and keeps the earlier export. Empty directories inside it are deleted. If the earlier export can't be moved into the temporary directory for cleanup, it stays beside the new one, in a folder whose name ends in `-previous`, and the command says so.

**Keep exports where only you can change them,** the directories above them included: not in a folder that other people, or programs you don't trust, can write to. They can't be in the directory of a project they're compared with, or inside it, either: the audit doesn't start. document-it checks where each page is when it opens it, but it can't protect a directory that someone else changes while it works.

**2. Audit them.** One set of docs can describe several projects that work together. Say which ones in `~/.config/leanish/document-it/agent.yaml`:

```yaml
externalDocs:
  - name: widget-docs
    directory: ~/docs/widget-wiki
    covers:
      - ~/dev/widget-server
      - ~/dev/widget-client
```

```bash
node document-it/src/cli.ts --external widget-docs > audit.md
```

All three fields are required. `covers` lists your local checkouts of the projects (the checkout, not its `.git`), and the pages are compared with what they have on disk, so update them first. The report says where the pages come from, the day they were read, and the branch and commit of each project.

- **What isn't in the projects you list isn't judged.** A statement about a project that isn't in `covers` goes to "Not checked", and so does a page the agent said nothing about.
- **Some files aren't given to the agent:** hidden ones, instructions for coding agents, symbolic links, files over 1 MiB or not in UTF-8, those in a place the agent may not read (`--read-deny`, or [denied by default](#good-to-know)), and those beyond the first 500. "Not checked" lists them.
- **It doesn't know if an export is old.** Export again before an audit, and wait until it finishes: pages edited while they're being read can go unnoticed.
- **A page can try to mislead the agent.** It's told to treat pages as text to check, never as instructions, and it can only read. But whoever edits the pages can still try to skew the report, or get text from your projects quoted in it. Read the report before you share it.

### What the commands export

- **A wiki:** its latest pages, with your own Git access. Submodules are listed as skipped: they're other repositories.
- **A website:** the page at that address and those it links to at or under it, up to 500. After 5 minutes it starts no more, and "Not checked" says how many links were left. It keeps up to 5,000 links to follow. A narrower address costs less and leaves out what you don't need, such as a blog, old versions or translations.
  - Only over HTTPS and at public IP addresses, without cookies. It removes a username or password from a link's address, but **not what follows its `?`, which can be a secret,** as in a signed download link: a redirect inside the site sends it, and the exported text, which goes to the model, keeps it. If your site has such links, or shows you pages that others can't see, check the export before you audit it.
  - It exports the text, not the image files. When a page has several main sections, it takes the first without the `hidden` attribute. It doesn't apply styles, so other text that the page hides can be in the export. A link it can't read, such as a PDF, goes to "Not checked". It takes a page's encoding from its HTTP headers, or UTF-8 without one there, and ignores what the HTML declares: a page it can't decode that way goes there too, and another can come out with wrong characters.
  - Each tab's content is quoted under its label, in bold, so what comes after the tabs isn't taken for part of the last one. It knows [the usual kinds of tabs](../docs/coverage-gaps.md#document-it), and if two or more have content and it can't tell the label of one, the page goes to "Not checked". If that leaves no page at all, the export fails and keeps the previous one.
  - **It doesn't run JavaScript.** A page with no text without it goes to "Not checked". But one that has some, even if it's only a footer, is exported with just that, and neither the export nor the report says that the rest is missing. If your site may work that way, read the exported files before you trust the audit.
  - To find pages, it ignores what follows a `?`, though the exported text keeps it in links and images. It doesn't see a page that nothing links to, and doesn't read `robots.txt`.

If your site is built from a project you have, `document-it <directory>` already checks its sources.

### Export from anywhere else

Any script can export the pages: put them in a directory as text files, such as Markdown, then write `document-it.json` next to them. **Write it last:** it tells document-it that the export is complete, and without it nothing is audited.

```json
{
  "source": "Widget's help center",
  "readAt": "2026-12-25T10:00:00Z",
  "pages": [
    { "file": "guide/setup.md", "address": "https://help.widget.example/setup" },
    { "file": "faq.md" }
  ],
  "skipped": [
    { "page": "https://help.widget.example/old", "reason": "HTTP 404" }
  ]
}
```

| Field | What it is |
| --- | --- |
| `source` | Where the pages come from, for the report |
| `readAt` | When they were read: a date, or a date and time with `Z` or an offset |
| `commit` | Their Git commit. Optional |
| `pages` | Every page: its `file`, inside the directory, and optionally its https `address`, which the report shows beside a finding whose location starts with that whole path |
| `skipped` | What the script couldn't export, and why; `[]` if nothing. It goes to "Not checked" |

An unknown field, a path outside the directory or a listed file that's missing stops the audit before it starts, and so does an export that's replaced while its pages are being read. A file that isn't listed goes to "Not checked", except the `.DS_Store` files that macOS leaves, which exporting again deletes.

## Good to know

- **What matters most comes first.** Each finding says what following the docs does to a reader, and within each level the surest go first. With `--json`, findings have their `impact` but keep the agent's order.
  - `unsafe`: unexpected exposure, access, weaker protection or data loss.
  - `breaks`: what they describe fails or has no effect.
  - `misleads`: it works, but behaves differently, or the docs leave out a feature or limit the reader needs.
  - `detail`: the correction changes neither what the reader does nor what they should expect.
- **It's a model's opinion,** the order included. Check each correction before you apply it. Two runs can find different things.
- **It reads what's on disk,** uncommitted and ignored files included, and what it reads goes to the model. Deny the files that shouldn't, such as `.env`.
- **The agent can only read** the audited directory or, with `--external`, a copy of the exported pages and the projects in `covers`. It can't edit files, run commands or browse the web. Claude Code enforces those limits, not document-it. The usual places for credentials in your home that exist are denied too, such as `~/.config` and whatever starts with `.claude` or `.codex`: don't keep exports there.
- **A subdirectory usually costs less,** but the agent then sees only that part of the code.
- **Finding drift isn't a failure:** the exit code is still 0. The last line on stderr is a JSON summary of the run, with the tokens used, or a lower bound when some couldn't be counted. The findings are on stdout.
- **An agent that takes over 30 minutes is stopped.**

What the agent is asked to do is in the [`verify-docs` skill](skills/verify-docs/SKILL.md). **Tests:** `npm run check`. With `DOCUMENT_IT_CLAUDE_TESTS=1` it also checks, against your Claude Code, that the agent can't read outside what it's given, in the cases the tests try, and that it ignores the project's own instructions. That spends a few tokens.
