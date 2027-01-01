import { readdirSync, readFileSync } from "node:fs";

import { expect, it } from "vitest";

const SOURCES = new URL("../src/", import.meta.url);

it("prints everything through `terminal`", () => {
  for (const file of readdirSync(SOURCES)) {
    const lines = readFileSync(new URL(file, SOURCES), "utf8").split("\n").filter((line) => /process.*std(?:out|err)|std(?:out|err).*process|\bconsole\./.test(line));
    expect(lines.filter((line) => !/\bterminal\((?:machine\.\w+ \?\? )?process\.std(?:out|err)\)/.test(line)), file).toEqual([]);
  }
});
