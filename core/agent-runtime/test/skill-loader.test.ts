// Copied from leanish/leanish-development core/runtime/test/unit/skill-loader.test.ts at c6282df; see PROVENANCE.md.
// Local changes: imports this package's modules from `../src/` instead of `../../src/`.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EntrypointSchemaError } from "../src/errors.ts";
import { parseSkillFile, SkillLoader } from "../src/skill/skill-loader.ts";

const ASK_SKILL = `---
description: Answer questions about a codebase
inputSchema:
  type: object
  required: [question]
  properties:
    question: { type: string }
outputSchema:
  type: object
  required: [answer]
  properties:
    answer: { type: string }
compatibleCodingAgents: [claude-code, codex]
---

# ask

You answer questions about a codebase. Respond with a final fenced-json block.
`;

describe("parseSkillFile", () => {
  it("parses frontmatter + body", () => {
    const skill = parseSkillFile(ASK_SKILL, "ask", "/skills/ask/SKILL.md");
    expect(skill.name).toBe("ask");
    expect(skill.description).toBe("Answer questions about a codebase");
    expect(skill.inputSchema).toMatchObject({ type: "object" });
    expect(skill.outputSchema).toMatchObject({ type: "object" });
    expect(skill.compatibleCodingAgents).toEqual(["claude-code", "codex"]);
    expect(skill.body).toContain("# ask");
  });

  it("falls back to a body-only skill when frontmatter is absent", () => {
    const skill = parseSkillFile("Plain text body", "support", "/path");
    expect(skill.body).toBe("Plain text body");
    expect(skill.inputSchema).toBeUndefined();
  });

  it.each([
    ["spaces", "  "],
    ["a tab", "\t"],
    ["blank lines", "\n \n\n"],
    ["CRLF blank lines", "\r\n\r\n"],
  ])("reads the frontmatter after %s as it does without them", (_name, space) => {
    const file = space.includes("\r") ? ASK_SKILL.replaceAll("\n", "\r\n") : ASK_SKILL;
    const expected = parseSkillFile(file, "ask", "/path");
    expect(expected.inputSchema).toBeDefined();
    expect(parseSkillFile(space + file, "ask", "/path")).toEqual(expected);
  });

  it.each(["name: ask", "description: Answers", "inputSchema: {}", "outputSchema: {}", "compatibleCodingAgents: [codex]", "description:"])(
    "takes `%s` as enough to tell frontmatter from text after a blank line",
    (field) => {
      expect(parseSkillFile(`\n---\n${field}\n---\nBody`, "ask", "/path").body).toBe("Body");
    },
  );

  it.each([
    ["prose", "Some text."],
    ["text that reads as a YAML mapping", "Note: read this first."],
    ["a list", "- one\n- two"],
    ["nothing", ""],
    ["an empty mapping", "{}"],
    ["text that isn't valid YAML", "description: one: two"],
  ])("keeps a body that starts with a blank line and %s between two Markdown rules", (_name, text) => {
    const body = `---\n${text}\n---\nMore.`;
    expect(parseSkillFile(`\n${body}`, "support", "/path")).toEqual({ name: "support", body, path: "/path" });
  });

  it.each([
    ["one rule after a blank line", "\n---\ndescription: x\n"],
    ["an empty block before a third rule", "\n---\n---\ndescription: read this first\n---\nMore."],
    ["an indented closing rule", "\n---\ndescription: x\n  ---\nMore."],
    ["rules after its first text", "Text\n\n---\ndescription: x\n---\nMore."],
  ])("keeps a body with %s", (_name, raw) => {
    expect(parseSkillFile(raw, "support", "/path")).toEqual({ name: "support", body: raw.trim(), path: "/path" });
  });

  it.each(["\n", "\r\n"])("rejects a skill's broken frontmatter after a blank line, instead of taking it for its text (%j)", (end) => {
    const raw = ["", "---", "description: one: two", "inputSchema:", "  type: object", "---", "Body"].join(end);
    expect(() => parseSkillFile(raw, "ask", "/path")).toThrowError(/frontmatter YAML failed to parse/);
  });

  it("reads a file that starts with a byte order mark as body only", () => {
    expect(parseSkillFile(`\uFEFF${ASK_SKILL}`, "ask", "/path")).toEqual({ name: "ask", body: ASK_SKILL.trim(), path: "/path" });
  });

  it.each([
    ["Some text.", /frontmatter must be a YAML mapping/],
    ["description: one: two", /frontmatter YAML failed to parse/],
  ])("still rejects `%s` as frontmatter when nothing comes before it", (text, message) => {
    expect(() => parseSkillFile(`---\n${text}\n---\nMore.`, "ask", "/path")).toThrowError(message);
  });

  it("rejects invalid frontmatter shapes loudly", () => {
    const bad = `---
inputSchema: not-an-object
---

body`;
    expect(() => parseSkillFile(bad, "ask", "/skills/ask/SKILL.md")).toThrowError(
      EntrypointSchemaError,
    );
    for (const file of [bad, `\n${bad}`]) {
      expect(() => parseSkillFile(file, "ask", "/skills/ask/SKILL.md")).toThrowError(/'inputSchema' must be a mapping/);
    }
  });
});

describe("SkillLoader", () => {
  let skillsDir: string;

  beforeEach(async () => {
    skillsDir = await mkdtemp(join(tmpdir(), "skill-loader-"));
    await mkdir(join(skillsDir, "ask"));
  });

  afterEach(async () => {
    await rm(skillsDir, { recursive: true, force: true });
  });

  it("loads an entry point whose frontmatter comes after blank lines", async () => {
    await writeFile(join(skillsDir, "ask", "SKILL.md"), `\n  \n${ASK_SKILL}`);
    const skill = await new SkillLoader({ skillsDirs: [skillsDir] }).loadEntrypoint("ask");
    expect(skill.inputSchema).toMatchObject({ required: ["question"] });
  });

  it("doesn't take a skill without frontmatter for an entry point because of its Markdown rules", async () => {
    await writeFile(join(skillsDir, "ask", "SKILL.md"), "\n---\nNote: read this first.\n---\nMore.");
    const loader = new SkillLoader({ skillsDirs: [skillsDir] });
    expect((await loader.load("ask")).body).toContain("Note: read this first.");
    await expect(loader.loadEntrypoint("ask")).rejects.toThrowError(/missing 'inputSchema' in frontmatter/);
  });
});
