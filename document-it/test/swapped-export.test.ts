import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { withExternalDocs } from "../src/external-docs.ts";
import { readOwnFile, realPath } from "../src/own-file.ts";
import { exportWith, filesIn, put, tempDir } from "./fixtures.ts";

/** What another process does right before a file whose path ends like `path` is opened, after every check on it. */
const swap = vi.hoisted(() => ({ path: "", run: () => {} }));
const withoutProc = vi.hoisted(() => ({ is: false }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    openSync: (path: string, flags: number) => {
      if (swap.path !== "" && path.endsWith(swap.path)) {
        swap.path = "";
        swap.run();
      }
      return fs.openSync(path, flags);
    },
    readlinkSync: (path: string) => {
      if (withoutProc.is) throw new Error(`ENOENT: ${path}`);
      return fs.readlinkSync(path);
    },
  };
});

function before(path: string, run: () => void): void {
  Object.assign(swap, { path, run });
}

/** Puts a link to `target` where `path` is. */
function replaceWithLink(path: string, target: string): void {
  renameSync(path, `${path}-before`);
  symlinkSync(target, path);
}

function outsideWith(file: string): string {
  const outside = tempDir();
  put(join(outside, file), "secret");
  return outside;
}

const used = (directory: string, readDeny: ReadonlyArray<string> = []) => withExternalDocs("docs", directory, readDeny, async (docs) => filesIn(docs.workingCopy.path).map((file) => readFileSync(join(docs.workingCopy.path, file), "utf8")));

beforeEach(() => before("", () => {}));

describe("an export that changes while it's read", () => {
  it("doesn't give the agent a file that a page became a link to", async () => {
    const directory = exportWith({ "Home.md": "x" });
    before("/Home.md", () => replaceWithLink(join(directory, "Home.md"), join(outsideWith("Home.md"), "Home.md")));
    await expect(used(directory)).rejects.toThrow("ELOOP");
  });

  it("leaves out a page that grew past the limit, and gives back no more of it than that", async () => {
    const limit = 1024 * 1024;
    const directory = exportWith({ "Grew.md": "x", "Largest.md": "x" });
    before("/Grew.md", () => writeFileSync(join(directory, "Grew.md"), "x".repeat(3 * limit)));
    await withExternalDocs("docs", directory, [], async (docs) => {
      expect(filesIn(docs.workingCopy.path)).toEqual(["Largest.md"]);
      expect(docs.skipped).toEqual(["Grew.md: larger than 1 MiB"]);
    });
    before("/Largest.md", () => writeFileSync(join(directory, "Largest.md"), "x".repeat(limit)));
    writeFileSync(join(directory, "Grew.md"), "x");
    expect((await used(directory)).map((text) => text.length)).toEqual([1, limit]);
    expect(readOwnFile(join(realPath(directory), "Largest.md"), 10)).toHaveLength(10);
  });

  it("says what's missing where it can't tell what it opened", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const directory = exportWith({ "Home.md": "x" });
    onTestFinished(() => {
      withoutProc.is = false;
      Object.defineProperty(process, "platform", platform);
    });
    withoutProc.is = true;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    await expect(used(directory)).rejects.toThrow("an export can only be read when /proc/self/fd is accessible");
  });

  it.each(["guide", "guide/deep"])("doesn't follow %s, a folder that became a link", async (folder) => {
    const directory = exportWith({ "guide/deep/Setup.md": "x" });
    const outside = tempDir();
    put(join(outside, "deep/Setup.md"), "secret");
    put(join(outside, "Setup.md"), "secret");
    before("/Setup.md", () => replaceWithLink(join(directory, folder), outside));
    await expect(used(directory)).rejects.toThrow(/ELOOP|is in a directory that is a link/);
  });

  it("doesn't follow the export's own folder either", async () => {
    const directory = exportWith({ "Home.md": "x" });
    before("/Home.md", () => replaceWithLink(directory, outsideWith("Home.md")));
    await expect(used(directory)).rejects.toThrow(/ELOOP|is in a directory that is a link/);
  });

  it("doesn't read a record through a folder that became a link", async () => {
    const directory = exportWith({ "Home.md": "x" });
    before("/document-it.json", () => replaceWithLink(directory, exportWith({ "Home.md": "secret" })));
    await expect(used(directory)).rejects.toThrow("isn't a finished export");
  });

  it("doesn't read a denied folder that became a link's target", async () => {
    const directory = exportWith({ "guide/Setup.md": "x", "private/Setup.md": "secret" });
    before("guide/Setup.md", () => replaceWithLink(join(directory, "guide"), join(directory, "private")));
    await expect(used(directory, [join(directory, "private")])).rejects.toThrow(/ELOOP|is in a directory that is a link/);
  });

  it.each(["2026-12-25", "2026-12-26"])("doesn't mix the pages of two exports, the second read on %s", async (readAt) => {
    const directory = exportWith({ "Home.md": "old", "Setup.md": "old" });
    before("/Setup.md", () => {
      const fresh = exportWith({ "Home.md": "new", "Setup.md": "new" }, { readAt });
      renameSync(directory, `${directory}-before`);
      renameSync(fresh, directory);
    });
    await expect(used(directory)).rejects.toThrow("was replaced while its pages were being read");
  });

  it("reads one that doesn't change, also from a path with a link", async () => {
    const link = join(tempDir(), "link");
    symlinkSync(exportWith({ "guide/Setup.md": "x" }), link);
    await expect(used(link)).resolves.toEqual(["x"]);
  });
});

describe("readOwnFile", () => {
  it("fails on a link anywhere in the path, and on what isn't a file", () => {
    const directory = realPath(tempDir());
    const file = put(join(directory, "folder/a.md"), "x");
    symlinkSync(join(directory, "folder"), join(directory, "link"));
    symlinkSync(file, join(directory, "folder/b.md"));
    mkdirSync(join(directory, "folder/c.md"));
    expect(String(readOwnFile(file))).toBe("x");
    for (const path of ["link/a.md", "folder/b.md", "folder/c.md"]) expect(() => readOwnFile(join(directory, path)), path).toThrow();
    rmSync(directory, { recursive: true });
  });

  it("is the only way the sources read a file, except the user's own settings", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "../src");
    const reading = /\b(?:readFile(?:Sync)?|openSync|open|createReadStream|cp(?:Sync)?|copyFile(?:Sync)?)\(/g;
    const found = readdirSync(src).flatMap((file) => [...readFileSync(join(src, file), "utf8").matchAll(reading)].map(([call]) => `${file}: ${call}`));
    expect(found.toSorted()).toEqual(["document-it.ts: readFile(", "own-file.ts: openSync(", "own-file.ts: readFileSync("]);
  });
});
