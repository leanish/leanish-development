import { describe, expect, it } from "vitest";

import { plainMarkdown } from "../src/plain.ts";

describe("plainMarkdown", () => {
  it.each([
    ["ordinary text, `code` and lists", "`toCsv` takes the columns.\n- One.\n- Two.", "`toCsv` takes the columns.\n- One.\n- Two."],
    ["an @ on its own", "3 @ 2", "3 `@` 2"],
    ["a reference", "Duplicate of #12", "Duplicate of `#12`"],
    ["a reference to another repository", "See acme/widget#12, GH-12.", "See `acme/widget#12,` `GH-12.`"],
    ["a reference that the repository defined", "See TICKET-ABC", "See `TICKET-ABC`"],
    ["a commit", "Since 1a2b3c4d", "Since `1a2b3c4d`"],
    ["an address", "Go to https://x.example or WWW.x.example", "Go to `https://x.example` or `WWW.x.example`"],
    ["a link", "[a link](https://x.example)", "\\[a `link](https://x.example)`"],
    ["a relative link and an image", "[a](b) ![c](d)", "\\[a\\](b) !\\[c\\](d)"],
    ["part of an issue's address, which GitHub links too", "See ../issues/8 or km/h", "See `../issues/8` or km/h"],
    ["HTML", "<img src=x> <b>a</b>", "\\<img src=x\\> \\<b\\>a\\</b\\>"],
    ["an entity", "&commat;octocat &#64;octocat", "\\&commat;octocat `&#64;octocat`"],
    ["a command for a bot", "Hello\n/close now", "Hello\n`/close` now"],
    ["a formula", "$x$", "`$x$`"],
    ["emphasis and a task", "*a* __b__ ~~c~~ [ ] d\\", "\\*a\\* \\_\\_b\\_\\_ \\~\\~c\\~\\~ \\[ \\] d\\\\"],
  ])("disables %s", (_, text, plain) => expect(plainMarkdown(text)).toBe(plain));

  it("keeps the spacing", () => expect(plainMarkdown("Use `a  b`.  \n\n\n\nBye \n")).toBe("Use `a  b`.  \n\n\n\nBye \n"));

  it.each([
    ["a package's scope", "Run `npm install @example/widget`"],
    ["a mention", "Ask @octocat now"],
    ["a mention in code, which other programs read", "Run `@claude fix it`"],
    ["a block of code", "```yaml\na: 1\n```"],
    ["code between two backticks", "``a ` b``"],
    ["code left open", "`a #12"],
    ["code over two lines", "`a\nb`"],
    ["code with a space at both ends, which the page leaves out", "Use `  10  `"],
    ["an indented line", "Use:\n  a: 1"],
    ["a first line that is indented", "    retries: 5"],
    ["code next to what would become code", "Use `src`/2"],
    ["a tab", "a\tb"],
    ["a hidden comment", "a <!-- b -->"],
    ["what can't be seen", "a\u200Bb"],
    ["half a character", "a\uD800"],
  ])("doesn't change %s, so it can't show it", (_, text) => expect(plainMarkdown(text)).toBeUndefined());

  it("leaves nothing that could act outside code, and changes nothing, whatever the mix", () => {
    const pieces = ["`", "``", "\\", "@octocat", "#12", "<b>", "](", "[", "https://x.example", " ", "\n", "a", "&", "/close", "$", "issues/8"];
    let shown = 0;
    // Every sequence of four pieces.
    for (let n = 0; n < pieces.length ** 4; n++) {
      const text = Array.from({ length: 4 }, (_, i) => pieces[Math.floor(n / pieces.length ** i) % pieces.length]!).join("");
      const plain = plainMarkdown(text);
      if (plain === undefined) continue;
      shown += 1;
      // Without the code marks and the escapes that it adds, it's the same text.
      const same = plain.split("`").map((part, i) => (i % 2 === 1 ? part : part.replace(/\\([\\*_[\]<>&~|])/g, "$1"))).join("");
      expect(same).toBe(text.replaceAll("`", ""));
      for (const line of plain.split("\n")) {
        // Runs of one backtick, in pairs: so what's between them is code, and the rest isn't.
        expect(line, text).not.toContain("``");
        const parts = line.split("`");
        expect(parts.length % 2, text).toBe(1);
        const outside = parts.filter((_, i) => i % 2 === 0).join(" ");
        expect(outside, text).not.toMatch(/[@#$]|:\/\/|^\/|\/\d|(?<!\\)(?:\\\\)*[[\]<>&]/);
        expect(line, text).not.toMatch(/@`?[\w-]/);
      }
    }
    expect(shown).toBeGreaterThan(pieces.length ** 3);
  });
});
