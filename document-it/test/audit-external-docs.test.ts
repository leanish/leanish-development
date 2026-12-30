import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { FakeCodingAgentRunner } from "@leanish/agent-runtime/skill/fake-runner";

import { auditExternalDocs } from "../src/document-it.ts";
import type { ExternalDocs } from "../src/external-docs.ts";
import { markdownReport } from "../src/report.ts";
import { put, tempDir } from "./fixtures.ts";

const at = (path: string) => ({ projectId: "p", path, branch: "main", headSha: "0".repeat(40) });

function docsWith(pages: Readonly<Record<string, string>>, skipped: ReadonlyArray<string> = []): ExternalDocs {
  const directory = tempDir();
  for (const [path, text] of Object.entries(pages)) put(join(directory, path), text);
  return { name: "widget-docs", origin: { source: "https://widget.example/", readAt: "2026-12-24T10:00:00.000Z", commit: "abcdef1".padEnd(40, "0") }, workingCopy: at(directory), pages: Object.keys(pages).map((file) => ({ file })), skipped };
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

it("says where the pages come from, when they were read and their commit", async () => {
  const docs = docsWith({ "Home.md": "x" });
  const { result } = await audit(docs, { audited: ["Home.md"] });
  expect(result.docs).toEqual({ name: "widget-docs", ...docs.origin });
  expect(markdownReport("widget-docs", result)).toContain("**Pages from:** https://widget.example/, read on 2026-12-24 (abcdef1)\n");
  const { commit: _, ...withoutCommit } = result.docs;
  expect(markdownReport("widget-docs", { ...result, docs: { ...withoutCommit, source: "<b>Widget</b>\n![x](https://evil.example)" } })).toContain("**Pages from:** \\<b>Widget\\</b> !\\[x](https://evil.example), read on 2026-12-24\n");
});

it("doesn't say it compared the pages with projects that have no code", async () => {
  const { result } = await audit(docsWith({ "Home.md": "x" }), { codeFound: false, audited: ["Home.md"] });
  expect(result).toMatchObject({ audited: [], notChecked: ["Home.md: there was no code to compare it with"] });
  const report = markdownReport("widget-docs", result);
  expect(report).toContain("**Projects given, not compared:** ");
  expect(report).not.toContain("Compared with");
});

it("gives a finding its page's address beside the location, and changes no text", async () => {
  const addresses = { "index.txt": "https://widget.example/", "guide/index.txt": "https://widget.example/guide/", "guide/setup.txt": "https://widget.example/guide/setup" };
  const docs = { ...docsWith(addresses, ["https://widget.example/old: HTTP 404"]), pages: Object.entries(addresses).map(([file, address]) => ({ file, address })) };
  const finding = { type: "wrong", impact: "breaks", location: "guide/setup.txt#port", claim: "See index.txt.", correction: "See index.txt!", evidence: "index.txt:12 contains new", confidence: 1 };
  const elsewhere = { ...finding, location: "app/index.txt:3" };
  const { result } = await audit(docs, { summary: "Read index.txt.", audited: ["index.txt, compared with guide/index.txt"], leftOut: ["guide/index.txt: for developers"], findings: [finding, elsewhere] });
  expect(result).toMatchObject({
    summary: "Read index.txt.",
    audited: ["index.txt, compared with guide/index.txt"],
    leftOut: ["guide/index.txt: for developers"],
    notChecked: ["https://widget.example/old: HTTP 404", "guide/setup.txt: the agent didn't say whether it checked it"],
  });
  // One about a file that isn't an exported page stays as the agent wrote it, without an address.
  expect(result.findings).toEqual([{ ...finding, address: "https://widget.example/guide/setup" }, elsewhere]);
  const report = markdownReport("widget-docs", result);
  expect(report).toContain("## 1. guide/setup.txt#port\n\n**Page:** https://widget.example/guide/setup\n");
  expect(report.match(/\*\*Page:\*\*/g)).toHaveLength(1);
});

it.each(["guide.txt. Checked the setup section.", "guide.txt (all of it)", "`guide.txt`: all of it", "\"guide.txt\"", "**guide.txt**", "- guide.txt, Checked.", "guide.txt — all of it", "guide.txt#port", "guide.txt:12", "guide.txt:12-15, the port", "`guide.txt:12:3`", "guide.txt:12#port", "guide.txt"])("takes %s for the page's own", async (entry) => {
  const finding = { type: "wrong", impact: "breaks", location: entry, claim: "c", correction: "d", evidence: "e", confidence: 1 };
  const { result } = await audit({ ...docsWith({ "guide.txt": "x" }), pages: [{ file: "guide.txt", address: "https://widget.example/guide" }] }, { audited: [entry], findings: [finding] });
  expect(result.notChecked).toEqual([]);
  expect(result.findings).toEqual([{ ...finding, address: "https://widget.example/guide" }]);
});

it.each(["guide.txt@old, Checked.", "guide.txt?old.txt", "guide.txt—old.txt", "guide.txt,old.txt", "guide.txt)old.txt", "guide.txt.backup", "guide.txt-old.txt", "The rest of guide.txt", "docs/guide.txt", "../guide.txt:12", "/guide.txt:12", "guide.txt:12.txt", "guide.txt:12-old.txt"])("takes %s for another file's", async (entry) => {
  const finding = { type: "wrong", impact: "breaks", location: entry, claim: "c", correction: "d", evidence: "e", confidence: 1 };
  const { result } = await audit({ ...docsWith({ "guide.txt": "x" }), pages: [{ file: "guide.txt", address: "https://widget.example/guide" }] }, { audited: [entry], findings: [finding] });
  expect(result.notChecked).toEqual(["guide.txt: the agent didn't say whether it checked it"]);
  expect(result.findings).toEqual([finding]);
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
