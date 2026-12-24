import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { FakeCodingAgentRunner } from "@leanish/agent-runtime/skill/fake-runner";

import { auditExternalDocs } from "../src/document-it.ts";
import type { ExternalDocs } from "../src/external-docs.ts";
import { markdownReport } from "../src/report.ts";
import { put, tempDir } from "./wiki-fixture.ts";

const at = (path: string) => ({ projectId: "p", path, branch: "main", headSha: "0".repeat(40) });

function docsWith(pages: Readonly<Record<string, string>>, skipped: ReadonlyArray<string> = []): ExternalDocs {
  const directory = tempDir();
  for (const [path, text] of Object.entries(pages)) put(join(directory, path), text);
  return { name: "widget-docs", workingCopy: at(directory), pages: Object.keys(pages), skipped };
}

async function audit(docs: ExternalDocs, answer: object, projects = [tempDir()]) {
  const response = { summary: "s", codeFound: true, audited: [], notChecked: [], leftOut: [], findings: [], ...answer };
  const agent = new FakeCodingAgentRunner("claude-code", [{ entrypoint: "verify-docs", respond: () => ({ responseText: `\`\`\`json\n${JSON.stringify(response)}\n\`\`\`` }) }]);
  const usageRecorder = { started: () => {}, record: () => {} };
  const result = await auditExternalDocs(docs, projects.map(at), { agent, model: "m", readDeny: [], stderr: process.stderr, report: { usageRecorder } });
  return { result, invocation: agent.invocations[0]! };
}

it("gives the agent the pages to work in and every project, by a name of its own", async () => {
  const root = tempDir();
  const projects = [join(root, "api", "widget"), join(root, "ui", "widget")];
  for (const project of projects) mkdirSync(project, { recursive: true });
  const docs = docsWith({ "Home.md": "x" });
  const { invocation } = await audit(docs, {}, projects);
  expect(invocation).toMatchObject({ access: "read-only", workingCopies: [{ path: docs.workingCopy.path }, { path: projects[0] }, { path: projects[1] }] });
  expect(invocation.renderedArguments).toBe(`projects:\n  - name: api/widget\n    directory: ${projects[0]}\n  - name: ui/widget\n    directory: ${projects[1]}`);
});

it("says which commit the pages come from", async () => {
  const docs = docsWith({ "Home.md": "x" });
  const { result } = await audit({ ...docs, workingCopy: { ...docs.workingCopy, headSha: "abcdef1".padEnd(40, "0") } }, { audited: ["Home.md"] });
  expect(result.docs).toEqual({ name: "widget-docs", commit: "abcdef1".padEnd(40, "0") });
  expect(markdownReport("widget-docs", result)).toContain("**Pages from:** widget-docs (abcdef1)\n");
});

it("lists as not checked the pages that weren't copied and those the agent has no entry for", async () => {
  const docs = docsWith({ "Home.md": "x", "Home.md-old.md": "x", "Setup.md": "x", "Usage.md": "x" }, ["AGENTS.md: instructions for coding agents"]);
  const { result } = await audit(docs, { audited: ["Home.md-old.md, except Development", "Usage.md, which links to Setup.md"] });
  expect(result.notChecked).toEqual([
    "AGENTS.md: instructions for coding agents",
    "Home.md: the agent didn't say whether it checked it",
    "Setup.md: the agent didn't say whether it checked it",
  ]);
});
