# @leanish/agent-runtime

**Run Codex or Claude Code from your own program, and get back JSON that matches your schema, or an error.**

You describe the job in a `SKILL.md`, with a schema for what goes in and one for what comes out. The runtime checks the input, runs
the agent in isolation, checks the answer and tells you what it cost.

```ts
import { claudeCodeRunnerOptions, isolationPolicy } from "@leanish/agent-runtime/isolation";
import { ConsoleLogger } from "@leanish/agent-runtime/logger/console-logger";
import { ClaudeCodeRunner } from "@leanish/agent-runtime/skill/claude-code-runner";
import { runSkill } from "@leanish/agent-runtime/skill/run-skill";
import { SkillLoader } from "@leanish/agent-runtime/skill/skill-loader";
import { SchemaValidator } from "@leanish/agent-runtime/skill/validator";

const policy = isolationPolicy({
  readDeny: [], commandPath: [], releaseAgeDays: 7, releaseAgeExclude: [], buildCacheRoot: "/tmp/agent-cache",
});
const runner = new ClaudeCodeRunner(claudeCodeRunnerOptions(policy, "restricted")); // it can only read

const answer = await runSkill(
  {
    entrypoints: ["explain"], // skills/explain/SKILL.md
    supportSkills: [],
    skillLoader: new SkillLoader({ skillsDirs: ["skills"] }),
    runnerFor: () => runner,
    validator: new SchemaValidator(),
    logger: new ConsoleLogger(),
  },
  { entrypoint: "explain", input: { question: "What does this do?" }, workingCopies: [], codingAgent: "claude-code", access: "read-only" },
);
```

## What you get

| You need | It gives you |
| --- | --- |
| Either agent, one interface | Runners for Codex and Claude Code, and a fake one for tests |
| Answers your code can use | Input and output checked against the skill's schemas |
| Distance from your secrets | Commands without your credentials, and without access to sensitive files in your home |
| To know what it cost | Tokens, quota and an estimate at API prices, even when a run fails |
| To publish the agent's edits | Git workspaces whose metadata the agent can't write, and a small GitHub client |

[secure-it and bump-it](https://github.com/leanish/leanish-development) run on it.

## Before you use it

- **You need** Node 24 or newer, and the CLI of the agent you choose. For Claude Code, 2.1.312 or newer.
- **To write files with Claude Code, use the `sandbox` confinement.** `restricted` refuses to write. It blocks editing and running
  commands, but it only blocks reading the paths you list, and Claude Code itself sets the rest of the limit: list your credentials.
- **The `gh` and `git` guards are guard rails, not a wall.** The real limits are the read-only token you give, the read-only git metadata
  and the removal of credentials.
- **Credentials can come from a function,** called once per run. If it fails, no agent starts.
- **The final report is up to you.** Your program starts it with `startRunReport`.
- **Stored secrets** work only with the macOS Keychain, for now.

## Go deeper

[Reference](https://github.com/leanish/leanish-development/blob/main/core/agent-runtime/reference.md):
[credentials](https://github.com/leanish/leanish-development/blob/main/core/agent-runtime/reference.md#credentials),
[isolation](https://github.com/leanish/leanish-development/blob/main/core/agent-runtime/reference.md#isolation-policy),
[the run report](https://github.com/leanish/leanish-development/blob/main/core/agent-runtime/reference.md#run-report) and
[known limits](https://github.com/leanish/leanish-development/blob/main/core/agent-runtime/reference.md#known-limits). Also: the
[security model](https://github.com/leanish/leanish-development/blob/main/docs/security-model.md#secure-it-and-bump-it) and
[where each file came from](PROVENANCE.md).
