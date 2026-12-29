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

it("names the pages by their addresses, except in what it quotes or proposes", async () => {
  const addresses = { "index.txt": "https://widget.example/", "guide/index.txt": "https://widget.example/guide/", "guide/setup.txt": "https://widget.example/guide/setup" };
  const docs = { ...docsWith(addresses, ["https://widget.example/old: HTTP 404"]), pages: Object.entries(addresses).map(([file, address]) => ({ file, address })) };
  const finding = { type: "wrong", impact: "breaks", location: "guide/setup.txt#port", claim: "See index.txt.", correction: "See index.txt!", evidence: "widget/index.txt says 1, and guide/index.txt 2", confidence: 1 };
  const { result } = await audit(docs, { summary: "Read index.txt.", audited: ["index.txt, except News"], leftOut: ["guide/index.txt: for developers"], findings: [finding] });
  expect(result).toMatchObject({
    summary: "Read https://widget.example/.",
    audited: ["https://widget.example/, except News"],
    leftOut: ["https://widget.example/guide/: for developers"],
    notChecked: ["https://widget.example/old: HTTP 404", "https://widget.example/guide/setup: the agent didn't say whether it checked it"],
    findings: [{ ...finding, location: "https://widget.example/guide/setup #port", evidence: "widget/index.txt says 1, and https://widget.example/guide/ 2" }],
  });
});

it("doesn't take a page for another whose name it starts with", async () => {
  const pages = [{ file: "Home.md", address: "https://widget.example/" }, { file: "Home.md-extra.md" }];
  const { result } = await audit({ ...docsWith({ "Home.md": "x", "Home.md-extra.md": "x" }), pages }, { audited: ["Home.md", "Home.md-extra.md"], summary: "Home.mdx, Home.md.bak and Home.md." });
  expect(result.audited).toEqual(["https://widget.example/", "Home.md-extra.md"]);
  expect(result.summary).toBe("Home.mdx, Home.md.bak and https://widget.example/.");
});

it.each(["guide.txt. Checked the setup section.", "guide.txt (all of it)", "`guide.txt`: all of it", "\"guide.txt\"", "[guide.txt]", "**guide.txt**", "- guide.txt, Checked.", "* `guide.txt`: all", "1. guide.txt", "- [x] guide.txt", "guide.txt — all of it", "guide.txt#port", "guide.txt"])("takes %s for the page's own entry, and doesn't list it as not checked too", async (entry) => {
  const pages = [{ file: "guide.txt", address: "https://widget.example/guide" }];
  const { result } = await audit({ ...docsWith({ "guide.txt": "x" }), pages }, { audited: [entry] });
  expect(result.audited).toEqual([entry.replace("guide.txt", "https://widget.example/guide").replace("#port", " #port")]);
  expect(result.notChecked).toEqual([]);
});

it.each([
  ["guide.txt:12", "https://widget.example/guide (line 12 of the export)"],
  ["guide.txt:12:3, the port", "https://widget.example/guide (line 12:3 of the export), the port"],
  ["`guide.txt:12-15`: the port", "`https://widget.example/guide (line 12-15 of the export)`: the port"],
  ["setup.txt#port, except News", "https://widget.example/?lang=en#install #port, except News"],
  ["setup.txt#version-1.2.", "https://widget.example/?lang=en#install #version-1.2."],
  ["`setup.txt#std:option`: the flag", "`https://widget.example/?lang=en#install #std:option`: the flag"],
  ["`setup.txt#Getting started`", "`https://widget.example/?lang=en#install #Getting started`"],
  ["`setup.txt#Migrating guide.txt`, see guide.txt", "`https://widget.example/?lang=en#install #Migrating guide.txt`, see guide.txt"],
  ["``setup.txt#Using `npm` and guide.txt``", "``https://widget.example/?lang=en#install #Using `npm` and guide.txt``"],
  ["`setup.txt:12#Migrating guide.txt`", "`https://widget.example/?lang=en#install (line 12 of the export) #Migrating guide.txt`"],
  ["setup.txt#port\nguide.txt", "https://widget.example/?lang=en#install #port\nhttps://widget.example/guide"],
  ["setup.txt#Migrating guide.txt", "https://widget.example/?lang=en#install #Migrating guide.txt"],
  ["guide.txt:12#port", "https://widget.example/guide (line 12 of the export) #port"],
  ["`guide.txt#Getting started`", "`https://widget.example/guide #Getting started`"],
  ["guide.txt#version-1.2, except News", "https://widget.example/guide #version-1.2, except News"],
  ["setup.txt:3", "https://widget.example/?lang=en#install (line 3 of the export)"],
])("keeps the page's address whole in %s", async (written, shown) => {
  const pages = [{ file: "guide.txt", address: "https://widget.example/guide" }, { file: "setup.txt", address: "https://widget.example/?lang=en#install" }];
  const finding = { type: "wrong", impact: "breaks", location: written, claim: "c", correction: "d", evidence: written, confidence: 1 };
  const other = written.includes("setup.txt") ? "guide.txt" : "setup.txt";
  const { result } = await audit({ ...docsWith({ "guide.txt": "x", "setup.txt": "x" }), pages }, { audited: [written, other], findings: [finding] });
  expect(result.audited[0]).toBe(shown);
  expect(result.findings).toMatchObject([{ location: shown, evidence: shown }]);
  expect(result.notChecked).toEqual([]);
});

it("leaves another file's name whole wherever it's written", async () => {
  const pages = [{ file: "guide.txt", address: "https://widget.example/guide" }];
  const text = "See caféguide.txt, old—guide.txt, @guide.txt and guide.txté.";
  const finding = { type: "wrong", impact: "breaks", location: "caféguide.txt:3", claim: "c", correction: "d", evidence: text, confidence: 1 };
  const { result } = await audit({ ...docsWith({ "guide.txt": "x" }), pages }, { audited: ["guide.txt"], summary: text, findings: [finding] });
  expect(result).toMatchObject({ summary: text, findings: [finding] });
});

it.each(["guide.txt@old, Checked.", "guide.txt?old.txt", "guide.txt—old.txt", "guide.txt,old.txt", "guide.txt:old.txt", "guide.txt:12.txt", "guide.txt)old.txt", "guide.txt~: checked", "guide.txt.~1", "The rest of guide.txt", "docs/guide.txt"])("leaves %s as written, and lists the page as not checked", async (entry) => {
  const pages = [{ file: "guide.txt", address: "https://widget.example/guide" }];
  const { result } = await audit({ ...docsWith({ "guide.txt": "x" }), pages }, { audited: [entry] });
  expect(result.audited).toEqual([entry]);
  expect(result.notChecked).toEqual(["https://widget.example/guide: the agent didn't say whether it checked it"]);
});

it.each(["Setup.md.backup", "Setup.md+old, except Development"])("doesn't take %s, which isn't in the export, for the page its name starts with", async (entry) => {
  const { result } = await audit(docsWith({ "Setup.md": "x" }), { audited: [entry] });
  expect(result.notChecked).toEqual(["Setup.md: the agent didn't say whether it checked it"]);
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
