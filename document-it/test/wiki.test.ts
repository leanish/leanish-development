import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { gatherWiki } from "../src/wiki.ts";
import { writeExport } from "../src/write-export.ts";
import { filesIn, publishedAt, put, tempDir, WIKI, wikiWith } from "./fixtures.ts";

/** Exports the wiki at `url` to a new directory. */
async function exported(url: string, settings = "") {
  vi.stubEnv("GIT_CONFIG_GLOBAL", publishedAt(url, settings));
  const directory = join(tempDir(), "wiki");
  return { directory, record: await writeExport(WIKI, directory, gatherWiki) };
}

afterEach(() => vi.unstubAllEnvs());

describe("gatherWiki", () => {
  it("exports the wiki's pages, and records its commit", async () => {
    const { directory, record } = await exported(wikiWith({ "Home.md": "It retries 5 times.", "guides/Réglages.asciidoc": "= Setup", "logo.png": "png" }));
    expect(record).toEqual({
      source: WIKI,
      readAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      commit: expect.stringMatching(/^[\da-f]{40}$/),
      pages: [{ file: "Home.md" }, { file: "guides/Réglages.asciidoc" }],
      skipped: [],
    });
    expect(filesIn(directory)).toEqual(["Home.md", "document-it.json", "guides/Réglages.asciidoc"]);
    expect(readFileSync(join(directory, "Home.md"), "utf8")).toBe("It retries 5 times.");
  });

  it("exports the wiki when the environment names another repository", async () => {
    const url = wikiWith({ "Home.md": "x" });
    const other = tempDir();
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) vi.stubEnv(name, other);
    expect((await exported(url)).record.pages).toEqual([{ file: "Home.md" }]);
    expect(filesIn(other)).toEqual([]);
  });

  it("exports nothing that isn't plain text to read, and says so", async () => {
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
      ["shared", "sub/Module.md"],
    );
    const { directory, record } = await exported(url);
    expect(filesIn(directory)).toEqual(["Home.md", "document-it.json"]);
    expect(record.skipped.map(({ page, reason }) => `${page}: ${reason}`).sort()).toEqual([
      ".claude/skills/a/SKILL.md: a hidden file",
      ".md: a hidden file",
      "Claude.md: instructions for coding agents",
      "Large.md: larger than 1 MiB",
      "Latin.md: not UTF-8 text",
      "Link.md: a link, not a file",
      "shared: a submodule, which is another repository",
      "sub/AGENTS.md: instructions for coding agents",
      "sub/Module.md: a submodule, which is another repository",
    ]);
  });

  // Only a disk that ignores case, such as macOS's by default, has the clash.
  it.skipIf(existsSync(import.meta.filename.toUpperCase()) === false)("skips a page whose name clashes with another's on this disk", async () => {
    const { record } = await exported(wikiWith({ "Guides.md": "x", "guides.md/A.md": "x", "home.md": "x", "Home.md": "x" }));
    const reason = "its name clashes with another page's on this disk";
    expect(record).toMatchObject({ pages: [{ file: "Guides.md" }, { file: "Home.md" }], skipped: [{ page: "guides.md/A.md", reason }, { page: "home.md", reason }] });
  });

  it("skips a page whose name this disk can't hold", async () => {
    const long = `${"a".repeat(300)}.md`;
    const { record } = await exported(wikiWith({ "Home.md": "x", [long]: "x" }));
    expect(record).toMatchObject({ pages: [{ file: "Home.md" }], skipped: [{ page: long, reason: "its name is too long for this disk" }] });
  });

  it.each([
    ["doesn't exist", () => join(tempDir(), "none.wiki.git"), "does the wiki exist"],
    ["is empty", () => wikiWith({}), "has no pages"],
    ["has no page to read", () => wikiWith({ "AGENTS.md": "x", "logo.png": "x" }), "no pages that can be read (AGENTS.md: instructions for coding agents)"],
  ])("fails when the wiki %s", async (_, make, message) => {
    await expect(exported(make())).rejects.toThrow(message);
  });

  it.each(["http://github.com/leanish/widget/wiki", "https://github.com/leanish/widget", "https://example.com/leanish/widget/wiki", "--upload-pack=x"])("doesn't take %s as a wiki", async (address) => {
    await expect(writeExport(address, join(tempDir(), "wiki"), gatherWiki)).rejects.toThrow("must be like https://github.com/owner/repo/wiki");
  });

  it.each([
    ["Git's settings", () => exported("https://user:s3cret@127.0.0.1:1/acme/widget.wiki.git")],
    ["the address", () => writeExport("https://user:s3cret@github.com/leanish/widget/wiki", join(tempDir(), "wiki"), gatherWiki)],
    ["the address's query", () => writeExport("https://github.com/leanish/widget/wiki?token=s3cret", join(tempDir(), "wiki"), gatherWiki)],
  ])("keeps the credentials in %s out of the error", async (_, failing) => {
    const message = await failing().then(() => "", (err: Error) => err.message);
    expect(message).toContain("https://");
    expect(message).not.toContain("s3cret");
  });

  it("runs no hook set for every repository", async () => {
    const hooks = tempDir();
    const ran = join(hooks, "ran");
    chmodSync(put(join(hooks, "reference-transaction"), `#!/bin/sh\ntouch '${ran}'\n`), 0o755);
    await exported(wikiWith({ "Home.md": "x" }), `[core]\n\thooksPath = ${hooks}\n`);
    expect(existsSync(ran)).toBe(false);
  });
});
