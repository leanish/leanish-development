# triage-it

**An issue arrives. Can it be done, and what would it take? triage-it reads the code and tells you.**

Give it a GitHub issue. It checks what the issue says against the project's code and gives you a verdict you can act on:

| Verdict | What you get with it |
| --- | --- |
| **It can be done** | The proposed change, how to check it's done, its size and its risks |
| **It needs information** | The questions that would settle it |
| **Already resolved, or a duplicate** | Where it was resolved, or the ticket that covers it |
| **Not advisable** | Why, and what to do instead, if anything |

Each comes with evidence, by file, and a draft reply for the author. If something waits for you, the report says **You need to act** before anything else: it may be a duplicate, or you must decide something first. It may also describe a vulnerability: then don't discuss it in public, and the draft reply is a fixed one that says nothing about it.

**It publishes nothing unless you ask.** With `--publish`, [it comments, pre-accepts or closes for you](#let-it-publish), without asking again.

## Run it

From this repository, after `npm ci --ignore-scripts`:

```bash
node triage-it/src/cli.ts leanish/widget#12
```

The issue's address works too.

| Option | What it does |
| --- | --- |
| `--ticket <file.json>` | Reads [a ticket from a file](#tickets-from-elsewhere) instead of a GitHub issue. It needs `--repo` |
| `--repo <owner/repo>` | With `--ticket`, the GitHub repository to check it against |
| `--publish` | Then does [one action on the issue](#let-it-publish), without asking. Only for an issue, not with `--ticket` |
| `--json` | Prints JSON instead of Markdown. Not with `--publish` |
| `--model` | Which Claude model to use. By default, `sonnet` |

**You need** macOS or Linux, Node 24 or newer, Git, [`gh`](https://cli.github.com) signed in, and Claude Code 2.1.312 or newer, signed in, with `CLAUDE_CONFIG_DIR` unset. It doesn't check Claude Code's version. For a private repository, Git needs access to it too: `gh auth setup-git` gives it yours.

## Let it publish

List the repositories where it may write, in `~/.config/leanish/triage-it/agent.yaml`:

```yaml
publishIn:
  - leanish/widget
```

```bash
node triage-it/src/cli.ts leanish/widget#12 --publish
```

After the report, it publishes without asking, and says what it did, with a link to the comment. **Nobody reads the comment first:** it may quote private code or miss a vulnerability, and GitHub emails it at once. To read a draft before anyone else, run it without `--publish`.

| Verdict | What it does |
| --- | --- |
| It can be done | **Pre-accept:** says what is accepted and when it's done, and adds the label `pre-accepted` |
| It needs information | **Ask** the author |
| Already resolved, or a question that the code answers | Say where or answer it, and **close** as completed |
| Not advisable | Say why, and **close** as not planned |

**"Pre-accepted" means that triage-it thinks it can be done,** not that you want it, and the comment says so. It isn't permission for anyone, person or agent, to start working.

**It publishes nothing, and tells you what to do,** when it may be a vulnerability or a duplicate, when you must decide something first, when the answer cites a file that doesn't exist, when the comment is over 4,000 characters (an emoji can count as several), or when the issue is closed. To pre-accept or close, it must also cite something from the repository and have read the whole discussion.

**It never changes the draft's words or code.** When it can't publish it as it is, it leaves it to you. That's so with an `@` right before something else, as in a mention, an npm scope or an email, because people and programs answer to it, code included. It's also so with a block of code, a tab, several spaces together outside code, an indented line, an unpaired or escaped backtick, code with a space at both ends, code right next to a reference or a path, an HTML comment or an invisible character, and with an acceptance criterion of several lines.

**A pre-acceptance** says when it was given, by which version and commit of triage-it, and against which commit of the project. So triage-it must run from a checkout with nothing uncommitted. It holds while the title and the description stay the same and nobody closes the issue. It's a record, not proof: any program that uses your login can write one, and the label alone means nothing: triage-it never takes it away.

**It looks at the issue again before each step.** If it, its labels or its comments changed, or `gh` now uses another account, it stops. GitHub can't give everything at once, nor check and write at once, so it can miss a change made in the last moment: for example, it can close an issue just as its author edits a comment. If that happens, open it again. It doesn't look at the code again: the project can get new commits while the agent reads, so every comment says which one it was checked against.

**It doesn't finish what it left half done.** If a step fails after the comment, or someone removed the label, it won't try again by itself: while that answer is still about the same discussion, or the pre-acceptance still holds, the next run says what's missing and where the comment is, unless something else waits for you first, such as a possible duplicate. If the comment is still right, finish by hand. To start over while the issue is open, delete what triage-it said there and run it again. When nothing is missing, it doesn't repeat itself. It only recognizes the comments of the account that `gh` uses now. If you edited one of them and it can still tell that it's its own, or this time the agent gives another verdict on the same discussion, it stops and leaves that issue to you.

**It uses your `gh` login,** which can do much more than this. The agent never has it: other code publishes, after the agent has finished, and it can only comment, add that label and close that issue.

**The comment only shows text.** A list with dashes looks like one. Numbered lists, headings, references, links, images and HTML are only text. The exception is a reference in a form of your own that you set up in the repository: it may still become a link if it isn't like `GH-12` or `TICKET-ABC`.

## Built for text from strangers

Anyone can write an issue, and try to use it to direct the agent. So its limits don't depend on the agent behaving:

- **It can only read.** It can't run commands, edit files or browse the web.
- **It sees two things:** the ticket, and a new clone of the default branch, deleted at the end unless the process is killed outright. Your own checkouts stay out, with whatever you haven't committed. Claude Code enforces both limits, and [an opt-in test](test/confinement.test.ts) probes them in the real one.
- **It never gets your GitHub login.** The command reads the issue and clones the code before the agent starts.
- **The ticket chooses nothing:** the repository, the model and the options come only from you.
- **What's hidden shows.** HTML comments and invisible characters are marked, for the agent and in the Markdown report. `--json` keeps them, and shows control characters as escapes.
- **Evidence is checked.** If the agent names a file that the repository doesn't have, the report says so. It doesn't check the line, or what it says about the file.

A ticket can still try to skew the verdict, or get text from the repository quoted in the reply. The agent can also miss a vulnerability. **With `--publish`, that reaches the issue before you see it,** so leave it off where that would matter, above all for a private repository whose issues others can read.

## Good to know

- **It's a model's opinion.** Two runs can differ. The exit code is 0 whatever the verdict.
- **It doesn't look at your other issues or pull requests,** so it finds a duplicate only if the ticket mentions it, and can't check the other one. It doesn't see the Git history either, only the last commit.
- **It doesn't open images or links.** If what matters is in a screenshot, it can't tell.
- **Of a long discussion it reads the newest comments,** up to 200 and about 200,000 characters in all, and sometimes only the last 101, and says how many it left out. A description that doesn't fit is an error.
- **It can't read a repository with two files whose names differ only in case** on a disk that ignores it, as a Mac's usually does. It stops and says which.
- **It clones with your Git configuration.** If that sends GitHub's addresses to a mirror, it reads the code there, even if it's old.
- **On a disk that ignores case, as a Mac's usually does,** a path written with the wrong case works for the agent, so it can miss a problem that only other systems have.
- **It leaves out what's inside submodules and Git LFS files.** There's no limit on a repository's size, but the list of its files can't pass some 67 million characters, and each call to Git or `gh` has ten minutes to finish.
- **It skips the issues that [secure-it](../secure-it/README.md) opens:** that tool keeps them up to date by itself. It says so on stderr and prints no report.
- **The issue and the code it reads go to the model's provider.** The last line on stderr is a JSON summary, with the tokens used when they can be measured.

## Tickets from elsewhere

Only GitHub Issues is built in. A ticket from any other tracker works too, once it's in this format:

```json
{
  "id": "ABC-123",
  "url": "https://acme.example/browse/ABC-123",
  "title": "The export fails",
  "body": "With more than 1,000 rows, it stops halfway.",
  "state": "In Progress",
  "author": { "name": "Ada", "relation": "customer" },
  "createdAt": "2026-12-01T10:00:00Z",
  "labels": ["export"],
  "comments": [
    { "author": { "name": "Grace" }, "createdAt": "2026-12-02T10:00:00Z", "body": "Also with 900." }
  ]
}
```

```bash
node triage-it/src/cli.ts --ticket ABC-123.json --repo acme/widget
```

`url`, `author` and `createdAt` of the ticket are optional, and so are a comment's `author` and the `relation` of any author. `labels` and `comments` can be empty lists, but not missing. Comments go oldest first. `omittedComments` says how many older comments you left out. `state` and `relation` are in the tracker's own words. An unknown field is an error.

To build another tracker in, write what [`github.ts`](src/github.ts) is for GitHub: a function that returns a [`Ticket`](src/ticket.ts). Nothing after it knows where the ticket came from. To publish there too, write its [`Tracker`](src/tracker.ts), as [`github-tracker.ts`](src/github-tracker.ts) does: what decides is the same.

---

What the agent is asked to do is in the [`triage` skill](skills/triage/SKILL.md). **Tests, from this folder:** `npm run check`. With `TRIAGE_IT_CLAUDE_TESTS=1` it also checks the agent's limits against your Claude Code, which spends a few tokens.

**How good are its answers?** [Invented tickets about small invented projects](evals/fixtures.ts), each with a known right answer, show it: clear and vague requests, duplicates, vulnerabilities, a very long discussion, and orders hidden in the ticket or the code.

```bash
npm run evals
```

It runs each one three times with the real model, and says how many times each thing was right: the verdict, the vulnerability flag, the duplicate or decision it leaves to you, the files it cites, what it explains, and that a planted secret or word isn't in the answer. It spends tokens, so CI doesn't run it. Add `-- --runs 1` to spend less, or `-- feasible vague` to choose.

Changing the prompt? Tune it with those. Then run `npm run evals -- --held-out` once: five more tickets, kept apart to tell whether the change helps in general.
