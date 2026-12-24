import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { withVerifiedQuotes } from "../src/quotes.ts";
import type { Finding } from "../src/report.ts";

const tempDir = () => mkdtempSync(join(tmpdir(), "document-it-"));

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

async function verified(directory: string, file: string, claim: string, readDeny: ReadonlyArray<string> = [], type: Finding["type"] = "wrong"): Promise<boolean> {
  const finding = { type, file, claim, correction: "New.", evidence: "src/a.ts#A", confidence: 1 };
  const audit = await withVerifiedQuotes({ summary: "s", codeFound: true, audited: [file], notChecked: [], leftOut: [], findings: [finding] }, { directory, readDeny });
  expect([...audit.findings, ...audit.unverifiedQuotes]).toEqual([finding]);
  return audit.findings.length === 1;
}

const JAVADOC = `/**
 * Compresses the payload when it takes
 * more than {@code 256} bytes.
 *
 * @param level from -1 to 9
 */
void compress(int level);`;

describe("a quote", () => {
  it.each([
    ["copied as is", "README.md", "# Setup\n\nIt retries **5 times**.\n", "It retries **5 times**."],
    ["across wrapped lines", "README.md", "It retries\n  5 times.", "It retries 5 times."],
    ["with the document's own line breaks", "README.md", "It retries\r\n5 times.", "It retries\n5 times."],
    ["across a doc comment's lines", "A.java", JAVADOC, "Compresses the payload when it takes more than {@code 256} bytes."],
    ["with the comment's marks", "A.java", JAVADOC, "* Compresses the payload when it takes\n * more than {@code 256} bytes."],
    ["with a heading's mark", "README.md", "# Setup\n\nRun it.", "# Setup"],
    ["across line comments", "a.rs", "/// It retries\n/// 5 times.", "It retries 5 times."],
    ["across a script's comments", "a.sh", "# It retries\n# 5 times.", "It retries 5 times."],
    ["of a Markdown quotation, with its marks", "README.md", "> It retries\n> 5 times.", "It retries\n> 5 times."],
  ])("%s is found", async (_, file, text, claim) => {
    const directory = tempDir();
    put(join(directory, file), text);
    expect(await verified(directory, file, claim)).toBe(true);
  });

  it.each([
    ["the document doesn't have", "It retries 7 times."],
    ["that is part of a longer word", "Compresses the payload when it take"],
    ["that lost a sign", "from 1 to 9"],
    ["with something left out", "Compresses the payload ... bytes."],
    ["that lost a sign at its start", "1 to 9"],
    ["with a mark of its own", "> more than {@code 256} bytes."],
    ["with a mark of its own after a blank line", "\n> more than {@code 256} bytes."],
    ["that is empty", " "],
  ])("%s isn't", async (_, claim) => {
    const directory = tempDir();
    put(join(directory, "A.java"), JAVADOC);
    expect(await verified(directory, "A.java", claim)).toBe(false);
  });

  it.each([
    ["turns a quotation into a comparison", "Timeout:\n\n> 5 seconds", "Timeout: > 5 seconds"],
    ["loses a comparison", "The timeout must be\n> 5 seconds.", "The timeout must be 5 seconds."],
    ["starts inside a decimal number", "It waits 1.25 seconds.", "25 seconds"],
    ["ends inside a decimal number", "It waits 1.25 seconds.", "It waits 1"],
  ])("that %s isn't", async (_, text, claim) => {
    const directory = tempDir();
    put(join(directory, "README.md"), text);
    expect(await verified(directory, "README.md", claim)).toBe(false);
  });

  it("isn't looked for in a missing finding, which has none", async () => {
    expect(await verified(tempDir(), "docs/new.md", "How to install it.", [], "missing")).toBe(true);
  });
});

describe("the file, which the agent names", () => {
  const SECRET = "a secret passage";

  it("may be a link to another file of the directory, or an absolute path into it", async () => {
    const directory = tempDir();
    const target = put(join(directory, "docs", "README.md"), SECRET);
    symlinkSync(target, join(directory, "README.md"));
    expect(await verified(directory, "README.md", SECRET)).toBe(true);
    expect(await verified(directory, target, SECRET)).toBe(true);
  });

  it("isn't read outside the directory, through a link or not", async () => {
    const directory = join(tempDir(), "widget");
    const outside = put(join(dirname(directory), "outside.md"), SECRET);
    mkdirSync(directory);
    symlinkSync(outside, join(directory, "link.md"));
    symlinkSync(dirname(directory), join(directory, "up"));
    for (const file of [outside, "../outside.md", "link.md", "up/outside.md"]) expect(await verified(directory, file, SECRET), file).toBe(false);
  });

  it("isn't read when it's denied, by its own name, its directory's or a link's", async () => {
    const directory = tempDir();
    put(join(directory, "private", "notes.md"), SECRET);
    put(join(directory, "open.md"), SECRET);
    symlinkSync(join(directory, "private", "notes.md"), join(directory, "link.md"));
    symlinkSync(join(directory, "private"), join(directory, "denied-link"));
    symlinkSync(join(directory, "open.md"), join(directory, "private", "link-out.md"));
    for (const denied of ["private/notes.md", "private", "denied-link"]) {
      for (const file of ["private/notes.md", "link.md", ...(denied === "private" ? ["private/link-out.md"] : [])]) expect(await verified(directory, file, SECRET, [join(directory, denied)]), `${file} with ${denied}`).toBe(false);
    }
    expect(await verified(directory, "open.md", SECRET, [join(directory, "private")])).toBe(true);
  });

  it.each(["docs", "none.md", "README.md#setup"])("isn't taken for a quote's document when it's %s", async (file) => {
    const directory = tempDir();
    put(join(directory, "docs", "a.md"), SECRET);
    put(join(directory, "README.md"), SECRET);
    expect(await verified(directory, file, SECRET)).toBe(false);
  });
});
