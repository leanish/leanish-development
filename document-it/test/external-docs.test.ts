import { spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { type ExternalDocs, withWiki } from "../src/external-docs.ts";
import { put, tempDir, wikiWith } from "./wiki-fixture.ts";

/** The copied files' contents by path, as the agent would find them. */
async function gathered(url: string) {
  return withWiki("docs", url, async (docs) => {
    const files = readdirSync(docs.workingCopy.path, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory());
    return { docs, files: files.map((entry) => join(entry.parentPath, entry.name).slice(docs.workingCopy.path.length + 1)).sort() };
  });
}

afterEach(() => vi.unstubAllEnvs());

describe("withWiki", () => {
  it("copies the wiki's pages, and removes them afterwards", async () => {
    const url = wikiWith({ "Home.md": "It retries 5 times.", "guides/Réglages.asciidoc": "= Setup", "logo.png": "png" });
    let copy = "";
    const pages = await withWiki("docs", url, async (docs) => {
      copy = docs.workingCopy.path;
      expect(readFileSync(join(copy, "Home.md"), "utf8")).toBe("It retries 5 times.");
      expect(docs).toMatchObject({ name: "docs", skipped: [] });
      return docs.pages;
    });
    expect(pages).toEqual(["Home.md", "guides/Réglages.asciidoc"]);
    expect(existsSync(dirname(copy))).toBe(false);
  });

  it("removes the copy when the audit fails", async () => {
    let copy = "";
    const failing = withWiki("docs", wikiWith({ "Home.md": "x" }), async (docs) => {
      copy = docs.workingCopy.path;
      throw new Error("no model");
    });
    await expect(failing).rejects.toThrow("no model");
    expect(existsSync(dirname(copy))).toBe(false);
  });

  it("copies nothing that isn't plain text to read, and says so", async () => {
    const url = wikiWith(
      {
        "Home.md": "x",
        ".md": "",
        ".claude/skills/a/SKILL.md": "x",
        "Claude.md": "x",
        "sub/AGENTS.md": "x",
        "Latin.md": Buffer.from([0xe9]),
        "Large.md": "x".repeat(1024 * 1024 + 1),
      },
      { "Link.md": "/etc/hosts" },
    );
    const { docs, files } = await gathered(url);
    expect(files).toEqual(["Home.md"]);
    expect([...docs.skipped].sort()).toEqual([
      ".claude/skills/a/SKILL.md: a hidden file",
      ".md: a hidden file",
      "Claude.md: instructions for coding agents",
      "Large.md: larger than 1 MiB",
      "Latin.md: not UTF-8 text",
      "Link.md: a link, not a file",
      "sub/AGENTS.md: instructions for coding agents",
    ]);
  });

  // Only a disk that ignores case, such as macOS's by default, has the clash.
  it.skipIf(existsSync(import.meta.filename.toUpperCase()) === false)("skips a page whose name clashes with another's on this disk", async () => {
    const url = wikiWith({ "Guides.md": "x", "guides.md/A.md": "x", "home.md": "x", "Home.md": "x" });
    const { docs, files } = await gathered(url);
    expect(files).toEqual(["Guides.md", "Home.md"]);
    expect(docs.skipped).toEqual(["guides.md/A.md: its name clashes with another page's on this disk", "home.md: its name clashes with another page's on this disk"]);
  });

  it("skips a page whose name this disk can't hold", async () => {
    const long = `${"a".repeat(300)}.md`;
    const { docs } = await gathered(wikiWith({ "Home.md": "x", [long]: "x" }));
    expect(docs).toMatchObject({ pages: ["Home.md"], skipped: [`${long}: its name is too long for this disk`] });
  });

  it("accounts for the pages over the limit", async () => {
    const url = wikiWith(Object.fromEntries(Array.from({ length: 502 }, (_, i) => [`${1000 + i}.md`, "x"])));
    const { docs } = await gathered(url);
    expect(docs.pages).toHaveLength(500);
    expect(docs.skipped).toEqual(["1500.md: beyond the first 500 pages", "1501.md: beyond the first 500 pages"]);
  }, 60_000);

  it.each([
    ["doesn't exist", () => join(tempDir(), "none.wiki.git"), "does the wiki exist"],
    ["is empty", () => wikiWith({}), "has no pages"],
    ["has no page to read", () => wikiWith({ "AGENTS.md": "x", "logo.png": "x" }), "no pages that can be read (AGENTS.md: instructions for coding agents)"],
  ])("fails when the wiki %s", async (_, make, message) => {
    const use = vi.fn<(docs: ExternalDocs) => Promise<void>>();
    const failure = await withWiki("docs", make(), use).catch((err: Error) => err.message);
    expect(failure).toMatch(/^docs: /);
    expect(failure).toContain(message);
    expect(use).not.toHaveBeenCalled();
  });

  it("keeps the address's credentials out of the error", async () => {
    const failure = await gathered("https://user:s3cret@127.0.0.1:1/acme/widget.wiki.git").catch((err: Error) => err.message);
    expect(failure).toContain("https://127.0.0.1:1/acme/widget.wiki.git");
    expect(failure).not.toContain("s3cret");
  });

  it("runs no hook set for every repository", async () => {
    const url = wikiWith({ "Home.md": "x" });
    const hooks = tempDir();
    const ran = join(hooks, "ran");
    chmodSync(put(join(hooks, "reference-transaction"), `#!/bin/sh\ntouch '${ran}'\n`), 0o755);
    vi.stubEnv("GIT_CONFIG_GLOBAL", put(join(hooks, "config"), `[core]\n\thooksPath = ${hooks}\n`));
    await gathered(url);
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a signal", () => {
  const AUDIT = fileURLToPath(new URL("./fixtures/stuck-agent.ts", import.meta.url));

  // Stands in for a git command or for the agent: says it started, then never ends.
  const stuck = (started: string) => `echo > '${started}'; exec sleep 60`;

  it.each([
    ["the clone", "git", (started: string) => `#!/bin/sh\ncase "$*" in *clone*) ${stuck(started)};; esac\nPATH='${process.env["PATH"]}' exec git "$@"\n`],
    ["the copy", "git", (started: string) => `#!/bin/sh\ncase "$*" in *cat-file*) ${stuck(started)};; esac\nPATH='${process.env["PATH"]}' exec git "$@"\n`],
    ["the agent", "claude", (started: string) => `#!/bin/sh\n${stuck(started)}\n`],
  ])("during %s leaves no copy behind, and still ends with the run report", async (_, command, script) => {
    const url = wikiWith({ "Home.md": "x" });
    const bin = tempDir();
    const temp = tempDir();
    const started = join(bin, "started");
    chmodSync(put(join(bin, command), script(started)), 0o755);
    const child = spawn(process.execPath, [AUDIT, url], { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, TMPDIR: temp }, stdio: ["ignore", "ignore", "pipe"] });
    const exited = new Promise<NodeJS.Signals | null>((done) => child.on("exit", (_code, signal) => done(signal)));
    const stderr = text(child.stderr);
    const copies = () => readdirSync(temp).filter((name) => name.startsWith("document-it-"));
    while (!existsSync(started)) await setTimeout(20);
    expect(copies()).toHaveLength(1);

    child.kill("SIGTERM");
    child.kill("SIGTERM");

    expect(await exited).toBe("SIGTERM");
    expect(copies()).toEqual([]);
    expect(JSON.parse((await stderr).trimEnd().split("\n").at(-1)!)).toMatchObject({ msg: "run finished", status: "interrupted", signal: "SIGTERM" });
  }, 30_000);
});
