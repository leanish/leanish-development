import fs, { readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { exportCommand, type Gather, writeExport } from "../src/write-export.ts";
import { exportWith, filesIn, put, tempDir } from "./fixtures.ts";

const SOURCE = "https://widget.example/";

const gatherOf = (text: string): Gather => async (_source, pages) => {
  await pages.add({ file: "Home.md", address: SOURCE }, text.length, () => Buffer.from(text));
  pages.skip("Old.md", "gone");
  return {};
};

/** Has `act` make the first rename, with whatever else happens around it. */
function atFirstRename(act: (rename: () => void) => void): void {
  const original = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementationOnce((from, to) => act(() => original(from, to)));
  syncBuiltinESMExports();
  onTestFinished(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });
}

describe("writeExport", () => {
  it("writes the pages and their record, and leaves nothing else around", async () => {
    const directory = join(tempDir(), "docs", "widget");
    await writeExport(SOURCE, directory, gatherOf("x"));
    expect(filesIn(dirname(directory))).toEqual(["widget/Home.md", "widget/document-it.json"]);
    expect(JSON.parse(readFileSync(join(directory, "document-it.json"), "utf8"))).toEqual({
      source: SOURCE,
      readAt: expect.any(String),
      pages: [{ file: "Home.md", address: SOURCE }],
      skipped: [{ page: "Old.md", reason: "gone" }],
    });
    expect(readdirSync(dirname(directory))).toEqual(["widget"]);
  });

  it.each([
    ["an earlier export", () => exportWith({ "a/Gone.md": "x", ".DS_Store": "x", "a/.DS_Store": "x" }, { pages: [{ file: "a/Gone.md" }] })],
    ["an earlier export that lost a page", () => {
      const directory = exportWith({ "Gone.md": "x" });
      rmSync(join(directory, "Gone.md"));
      return directory;
    }],
    ["an empty directory", tempDir],
  ])("replaces %s", async (_, make) => {
    const directory = make();
    await writeExport(SOURCE, directory, gatherOf("new"));
    expect(filesIn(directory)).toEqual(["Home.md", "document-it.json"]);
  });

  it.each<[string, Readonly<Record<string, string>>, string]>([
    ["files and no record", { "widget/thesis.txt": "x" }, "isn't an earlier export"],
    ["a record that isn't one", { "widget/document-it.json": "{}" }, "isn't an earlier export"],
    ["a file added to an export", { "widget/document-it.json": JSON.stringify({ source: SOURCE, readAt: "2026-12-25", pages: [{ file: "Home.md" }], skipped: [] }), "widget/notes/mine.txt": "x" }, "move them first: notes/mine.txt"],
    ["a file in place of the directory", { widget: "x" }, "ENOTDIR"],
  ])("doesn't touch %s, nor asks for the pages", async (_, files, error) => {
    const target = join(tempDir(), "widget");
    for (const [path, content] of Object.entries(files)) put(join(dirname(target), path), content);
    const before = readdirSync(dirname(target), { recursive: true });
    const gather = vi.fn<Gather>();
    await expect(writeExport(SOURCE, target, gather)).rejects.toThrow(error);
    expect(gather).not.toHaveBeenCalled();
    expect(readdirSync(dirname(target), { recursive: true })).toEqual(before);
  });

  it.each(["export", "missing"])("doesn't replace a link, whether what it leads to exists or not: %s", async (name) => {
    const parent = tempDir();
    await writeExport(SOURCE, join(parent, "export"), gatherOf("old"));
    const link = join(parent, "link");
    symlinkSync(name, link);
    const gather = vi.fn<Gather>();
    await expect(writeExport(SOURCE, link, gather)).rejects.toThrow(`${link} is a link, so it won't be replaced`);
    expect(gather).not.toHaveBeenCalled();
    expect(readlinkSync(link)).toBe(name);
    expect(readFileSync(join(parent, "export", "Home.md"), "utf8")).toBe("old");
  });

  it("puts back a link that took the directory's place during the export", async () => {
    const parent = tempDir();
    const directory = join(parent, "widget");
    await writeExport(SOURCE, join(parent, "other"), gatherOf("other"));
    await expect(writeExport(SOURCE, directory, async (...args) => {
      symlinkSync("other", directory);
      return gatherOf("new")(...args);
    })).rejects.toThrow("is a link");
    expect(readlinkSync(directory)).toBe("other");
  });

  it("doesn't delete a file that someone adds during the export", async () => {
    const directory = exportWith({ "Home.md": "old" });
    await expect(writeExport(SOURCE, directory, async (...args) => {
      put(join(directory, "mine.txt"), "x");
      return gatherOf("new")(...args);
    })).rejects.toThrow("move them first: mine.txt");
    expect(filesIn(directory)).toEqual(["Home.md", "document-it.json", "mine.txt"]);
  });

  it("keeps the earlier export when something else takes its place during the swap", async () => {
    const parent = tempDir();
    const directory = join(parent, "widget");
    await writeExport(SOURCE, directory, gatherOf("old"));
    atFirstRename((rename) => {
      rename();
      put(join(directory, "mine.txt"), "x");
    });
    const message = await writeExport(SOURCE, directory, gatherOf("new")).then(() => "", (err: Error) => err.message);
    const kept = /the earlier export is now in (\S+)$/.exec(message)?.[1];
    expect(readFileSync(join(kept!, "Home.md"), "utf8")).toBe("old");
    expect(filesIn(directory)).toEqual(["mine.txt"]);
  });

  it("finishes, and says where the earlier export is, when it can't delete it", async () => {
    const parent = tempDir();
    const directory = join(parent, "widget");
    await writeExport(SOURCE, directory, gatherOf("old"));
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const original = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementationOnce(original).mockImplementationOnce(original).mockImplementationOnce(() => {
      throw new Error("EIO");
    });
    syncBuiltinESMExports();
    onTestFinished(() => {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
    });
    await writeExport(SOURCE, directory, gatherOf("new"));
    expect(readFileSync(join(directory, "Home.md"), "utf8")).toBe("new");
    const kept = /the earlier export couldn't be deleted and is now in (\S+): EIO\n$/.exec(String(stderr.mock.calls[0]?.[0]))?.[1];
    expect(readFileSync(join(kept!, "Home.md"), "utf8")).toBe("old");
  });

  it("doesn't take a link for the .DS_Store that macOS leaves", async () => {
    const directory = exportWith({ "Home.md": "old" });
    symlinkSync("/none", join(directory, ".DS_Store"));
    await expect(writeExport(SOURCE, directory, gatherOf("new"))).rejects.toThrow("move them first: .DS_Store");
  });

  it("puts the earlier export back when a file reached it just before the swap", async () => {
    const directory = join(tempDir(), "widget");
    await writeExport(SOURCE, directory, gatherOf("old"));
    atFirstRename((rename) => {
      put(join(directory, "mine.txt"), "x");
      rename();
    });
    await expect(writeExport(SOURCE, directory, gatherOf("new"))).rejects.toThrow(`${directory} has files that aren't in the earlier export`);
    expect(filesIn(directory)).toEqual(["Home.md", "document-it.json", "mine.txt"]);
    expect(readdirSync(dirname(directory))).toEqual(["widget"]);
  });

  it.each<[string, Gather, string]>([
    ["fails halfway", async (...args) => {
      await gatherOf("new")(...args);
      throw new Error("connection lost");
    }, "connection lost"],
    ["finds no pages", async (_source, pages) => {
      pages.skip("Home.md", "HTTP 500");
      return {};
    }, "no pages that can be read (Home.md: HTTP 500)"],
  ])("keeps the earlier export when the new one %s", async (_, gather, error) => {
    const parent = tempDir();
    const directory = join(parent, "widget");
    await writeExport(SOURCE, directory, gatherOf("old"));
    const record = readFileSync(join(directory, "document-it.json"), "utf8");
    await expect(writeExport(SOURCE, directory, gather)).rejects.toThrow(error);
    expect(readFileSync(join(directory, "Home.md"), "utf8")).toBe("old");
    expect(readFileSync(join(directory, "document-it.json"), "utf8")).toBe(record);
    expect(readdirSync(parent)).toEqual(["widget"]);

    await expect(writeExport(SOURCE, join(parent, "first"), gather)).rejects.toThrow(error);
    expect(readdirSync(parent)).toEqual(["widget"]);
  });

  it("skips a page in the place of its own record", async () => {
    const directory = join(tempDir(), "widget");
    const record = await writeExport(SOURCE, directory, async (_source, pages) => {
      for (const file of ["Document-it.json/Guide.md", "Home.md"]) await pages.add({ file }, 1, () => Buffer.from("x"));
      return {};
    });
    expect(record.pages).toEqual([{ file: "Home.md" }]);
    expect(record.skipped).toEqual([{ page: "Document-it.json/Guide.md", reason: "in the place of the export's own document-it.json" }]);
    expect(filesIn(directory)).toEqual(["Home.md", "document-it.json"]);
  });

  it("accounts for the pages over the limit", async () => {
    const record = await writeExport(SOURCE, join(tempDir(), "widget"), async (_source, pages) => {
      for (let i = 1000; i < 1502; i++) await pages.add({ file: `${i}.md` }, 1, () => Buffer.from("x"));
      return {};
    });
    expect(record.pages).toHaveLength(500);
    expect(record.skipped).toEqual(["1500.md", "1501.md"].map((page) => ({ page, reason: "beyond the first 500 pages" })));
  });
});

describe("exportCommand", () => {
  async function run(...argv: string[]) {
    return runWith(gatherOf("x"), ...argv);
  }

  async function runWith(gather: Gather, ...argv: string[]) {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      return { exitCode: await exportCommand("export <address> <directory>", gather, argv), stdout: out.mock.calls.join(""), stderr: err.mock.calls.join("") };
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  }

  it("says what it exported", async () => {
    const directory = join(tempDir(), "widget");
    expect(await run(SOURCE, directory)).toEqual({ exitCode: 0, stdout: `Exported to ${directory}: 1 pages. Skipped: 1, listed in document-it.json.\n`, stderr: "" });
  });

  it("exits with 1 when it can't export", async () => {
    expect(await run(SOURCE, dirname(put(join(tempDir(), "thesis.txt"), "x")))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("isn't an earlier export") });
  });

  it("doesn't let a page's name act on the terminal, nor pass for another line", async () => {
    const { stderr } = await runWith(async (_source, pages) => {
      pages.skip("a\u001b[2J\r\nExported.md", "a link, not a file");
      return {};
    }, SOURCE, join(tempDir(), "widget"));
    expect(stderr).toBe(`${SOURCE} has no pages that can be read (a\\u001b[2J\\u000d\\u000aExported.md: a link, not a file)\n`);
  });

  it.each([[[]], [[SOURCE]], [[SOURCE, "a", "b"]], [[SOURCE, "a", "--force"]]])("rejects %j as wrong usage", async (argv) => {
    expect(await run(...argv)).toMatchObject({ exitCode: 64, stderr: expect.stringContaining("usage: export <address> <directory>") });
  });
});
