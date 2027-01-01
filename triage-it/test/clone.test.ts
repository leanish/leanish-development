import { linkSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { assertKeptApart } from "../src/clone.ts";
import { put, tempDir } from "./fixtures.ts";

describe("assertKeptApart", () => {
  it("stops when two files with names that differ only in case are one on the disk", () => {
    const directory = tempDir();
    put(join(directory, "src/Parser.ts"), "");
    try {
      // What a disk that ignores case does by itself.
      linkSync(join(directory, "src/Parser.ts"), join(directory, "src/parser.ts"));
    } catch (err) {
      expect((err as NodeJS.ErrnoException).code).toBe("EEXIST");
    }
    expect(() => assertKeptApart(["README.md", "src/Parser.ts", "src/parser.ts"], directory)).toThrow('this disk can\'t keep "src/Parser.ts" and "src/parser.ts" apart');
  });

  it("accepts the rest without looking at the disk", () => {
    assertKeptApart(["src/a.ts", "src/b.ts", "Src/c.ts"], "/nowhere");
  });
});
