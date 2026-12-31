import { describe, expect, it } from "vitest";

import { plainMarkdown } from "../src/plain.ts";

describe("plainMarkdown", () => {
  it.each([
    ["ordinary text, `code` and lists", "`toCsv` takes the columns.\n- One.\n- Two.", "`toCsv` takes the columns.\n- One.\n- Two."],
    ["a mention", "Ask @octocat now", "Ask `@` octocat now"],
    ["a mention in code, which other programs read", "Run `@claude fix it`", "Run `@ claude fix it`"],
    ["a reference", "Duplicate of #12", "Duplicate of `#12`"],
    ["a reference to another repository", "See acme/widget#12, GH-12.", "See `acme/widget#12,` `GH-12.`"],
    ["a reference that the repository defined", "See TICKET-ABC", "See `TICKET-ABC`"],
    ["half a character", "a\uD800", "a\uFFFD"],
    ["a commit", "Since 1a2b3c4d", "Since `1a2b3c4d`"],
    ["an address", "Go to https://x.example or WWW.x.example", "Go to `https://x.example` or `WWW.x.example`"],
    ["a link", "[a link](https://x.example)", "\\[a `link](https://x.example)`"],
    ["a relative link and an image", "[a](b) ![c](d)", "\\[a\\](b) !\\[c\\](d)"],
    ["part of an issue's address, which GitHub links too", "See ../issues/8 or km/h", "See `../issues/8` or km/h"],
    ["HTML", "<img src=x> <b>a</b>", "\\<img src=x\\> \\<b\\>a\\</b\\>"],
    ["an entity", "&commat;octocat &#64;octocat", "\\&commat;octocat `&#64;octocat`"],
    ["a hidden comment", "a <!-- b -->", "a \\[hidden HTML comment starts\\] b \\[hidden HTML comment ends\\]"],
    ["what can't be seen", "a\u200Bb\u001B", "a\\[U+200B\\]b\\[U+001B\\]"],
    ["a command for a bot", "Hello\n  /close now", "Hello\n`/close` now"],
    ["a formula", "$x$", "`$x$`"],
    ["emphasis and a task", "*a* __b__ ~~c~~ [ ] d\\", "\\*a\\* \\_\\_b\\_\\_ \\~\\~c\\~\\~ \\[ \\] d\\\\"],
    ["a block of code", "```js\n#12\n```", "'js\n`#12`\n'"],
    ["code left open", "`a #12", "'a `#12`"],
    ["code next to a reference", "`a`#12`b`", "`a` `#12` `b`"],
  ])("disables %s", (_, text, plain) => expect(plainMarkdown(text)).toBe(plain));

  it("leaves nothing that could act outside code, whatever the mix", () => {
    const pieces = ["`", "``", "\\", "@octocat", "#12", "<b>", "](", "[", "https://x.example", " ", "\n", "a", "&", "/close", "$", "issues/8"];
    // Every sequence of four pieces.
    for (let n = 0; n < pieces.length ** 4; n++) {
      const text = Array.from({ length: 4 }, (_, i) => pieces[Math.floor(n / pieces.length ** i) % pieces.length]!).join("");
      const plain = plainMarkdown(text);
      for (const line of plain.split("\n")) {
        // Runs of one backtick, in pairs: so what's between them is code, and the rest isn't.
        expect(line, text).not.toContain("``");
        const parts = line.split("`");
        expect(parts.length % 2, text).toBe(1);
        const outside = parts.filter((_, i) => i % 2 === 0).join(" ");
        expect(outside, text).not.toMatch(/[@#$]|:\/\/|^\/|\/\d|(?<!\\)(?:\\\\)*[[\]<>&]/);
        expect(line, text).not.toMatch(/@\S*[a-z]/);
      }
    }
  });
});
