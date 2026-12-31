import { readdirSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { oneLine, terminal } from "../src/terminal.ts";

const SOURCES = new URL("../src/", import.meta.url);

describe("terminal", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("shows control characters instead of sending them, but for tabs and line breaks", () => {
    const stream = new PassThrough();
    terminal(stream).write("a\tb\nc\r\u001b[2J\u007f\u009b\0é\u202E\u2066\u200F\u061C\u2028\n");
    expect(String(stream.read())).toBe("a\tb\nc\\u000d\\u001b[2J\\u007f\\u009b\\u0000é\\u202e\\u2066\\u200f\\u061c\\u2028\n");
  });

  it("shows zero-width marks and Unicode tags, but for the joiners that text and emoji need", () => {
    const stream = new PassThrough();
    terminal(stream).write("a\u200B\u2060\uFEFF\u{E0041}b \u0646\u200C\u0647 👩\u200D💻");
    expect(String(stream.read())).toBe("a\\u200b\\u2060\\ufeff\\udb40\\udc41b \u0646\u200C\u0647 👩\u200D💻");
  });

  it("leaves JSON with the same value", () => {
    const stream = new PassThrough();
    const value = { name: "a\u001b\u007f\u009b\r\nb\u200B\u{E0041}" };
    terminal(stream).write(JSON.stringify(value));
    expect(JSON.parse(String(stream.read()))).toEqual(value);
  });

  it.each([
    ["true", "\\u003a:error\\u003a:x\n \t\\u003a:add-mask\\u003a:y\nstd\\u003a:string ##\\u005bgroup]z\n"],
    ["", "::error::x\n \t::add-mask::y\nstd::string ##[group]z\n"],
  ])("starts no GitHub Actions command in a step's output, and changes nothing elsewhere (GITHUB_ACTIONS=%j)", (actions, shown) => {
    vi.stubEnv("GITHUB_ACTIONS", actions);
    const stream = new PassThrough();
    terminal(stream).write("::error::x\n \t::add-mask::y\nstd::string ##[group]z\n");
    expect(String(stream.read())).toBe(shown);
  });

  it("otherwise is the stream it wraps", async () => {
    const stream = new PassThrough();
    const wrapped = terminal(stream);
    await new Promise<void>((done) => wrapped.write("x", () => done()));
    const failed = new Promise((done) => wrapped.once("error", done));
    const closed = new Error("closed");
    stream.destroy(closed);
    expect(await failed).toBe(closed);
  });

  it("is where everything the package prints goes", () => {
    for (const file of readdirSync(SOURCES)) {
      const lines = readFileSync(new URL(file, SOURCES), "utf8").split("\n").filter((line) => /process.*std(?:out|err)|std(?:out|err).*process|\bconsole\./.test(line));
      expect(lines.filter((line) => !/\bterminal\((?:machine\.\w+ \?\? )?process\.std(?:out|err)\)/.test(line)), file).toEqual([]);
    }
  });
});

describe("oneLine", () => {
  it("leaves no line break either", () => {
    expect(oneLine("Home\nExported to /tmp: 9 pages.\t\u2028.md")).toBe("Home\\u000aExported to /tmp: 9 pages.\\u0009\\u2028.md");
  });
});
