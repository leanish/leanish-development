/** What a tool prints can carry text from strangers, such as a wiki, a website or an issue, and none of it may act on the terminal, or on GitHub Actions. */

/**
 * Characters that nobody sees, and that could hide text from a person and not from an agent: zero-width marks and
 * Unicode tags. Without the joiners (U+200C and U+200D), which several scripts and emoji need.
 */
export const HIDDEN = String.raw`\u200B\u2060-\u2064\uFEFF\u{E0000}-\u{E007F}`;

/** What `terminal` writes as an escape. */
const ESCAPED = new RegExp(String.raw`[^\P{Cc}\n\t]|[\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069${HIDDEN}]`, "gu");

/** What starts a command in the output of an Actions step. `::` only does at the start of a line, but looking for that is slow on lines with many spaces. */
const ACTIONS_COMMANDS = /:(?=:)|(?<=##)\[/g;

/** `stream`, writing control characters, and those that break a line, show text in another order or can't be seen (`HIDDEN`), as JSON does (`\u001b`), which also keeps JSON the same. Everything printed goes through one, as text: it doesn't take a `Buffer`. */
export function terminal(stream: NodeJS.WritableStream): NodeJS.WritableStream {
  return new Proxy(stream, {
    get(target, property) {
      if (property === "write") {
        return (text: string, ...rest: []) => {
          const shown = text.replace(ESCAPED, escaped);
          return target.write(process.env["GITHUB_ACTIONS"] === "true" ? shown.replace(ACTIONS_COMMANDS, escaped) : shown, ...rest);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** A name from outside, for a message: also without line breaks, which could pass for a line of ours. */
export function oneLine(name: string): string {
  return name.replace(/[\p{Cc}\u2028\u2029]/gu, escaped);
}

/** As JSON does: a character beyond U+FFFF takes two. */
function escaped(character: string): string {
  return character.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
}
