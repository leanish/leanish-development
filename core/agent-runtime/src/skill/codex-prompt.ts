import { readFile } from "node:fs/promises";

import type { SkillInvocation } from "./runner.ts";

/**
 * The prompt `codex exec` gets: the entrypoint's whole `SKILL.md`, then the rendered input. Codex has no `/<skill>`
 * command: sent that way it's plain text, and the agent has to notice the skill and open its file by itself, which it
 * doesn't always do, so it works without the skill's rules or answer format. The frontmatter goes too, since the
 * answer's schema is there.
 *
 * It all rides inside a single CLI argument because the runner spawns the process directly — no shell parsing.
 */
export async function buildCodexPrompt(invocation: SkillInvocation, skillFile: string): Promise<string> {
  const parts = [
    "Do the task this skill describes, and answer in the format it defines.",
    `<skill>\n<name>${invocation.entrypoint.name}</name>\n<path>${skillFile}</path>\n${(await readFile(skillFile, "utf8")).trim()}\n</skill>`,
  ];
  if (invocation.renderedArguments.length > 0) parts.push(`The skill's input:\n\n${invocation.renderedArguments}`);
  return parts.join("\n\n");
}
