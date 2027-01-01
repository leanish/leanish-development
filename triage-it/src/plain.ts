import { visible } from "./ticket.ts";

/** What GitHub, or a program that reads the comments, could act on: references, mentions, addresses, commits, formulas and commands. */
const ACTIVE = /[@#$]|:\/\/|www\.|^\/|\/\d|\b[a-z][a-z\d]*-\d|\b[\da-f]{7,40}\b/i;
/** The usual form of the references that a repository can define, such as TICKET-ABC. */
const CUSTOM_REFERENCE = /\b[A-Z][A-Z\d]+-\w/;

/**
 * What would have to change to be published, so that a command or some code could end up being another. A mention, because a program that
 * answers to its name reads the source, where code doesn't protect; blocks of code; and spacing at the start of a line, or with tabs. What people wouldn't see can't be published either.
 */
const NEEDS_CHANGES = /@(?=\S)|``|\t|^ +\S/m;

/**
 * `text` as Markdown that only shows it: no mention, reference, link, image, HTML or command in it works. Short code spans stay, and
 * whatever could act becomes one, because GitHub looks for mentions and references everywhere else, escaped or not. `undefined` when it
 * can't show it without changing it.
 */
export function plainMarkdown(text: string): string | undefined {
  const lines = text.trim().split("\n").map((line) => line.trimEnd());
  const unpaired = lines.some((line) => line.split("`").length % 2 === 0);
  if (unpaired || NEEDS_CHANGES.test(lines.join("\n")) || !text.isWellFormed() || visible(text) !== text) return undefined;
  return lines
    .map(plainLine)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

function plainLine(line: string): string {
  return line
    .split(/(`[^`]+`)/)
    .flatMap((part, i) => (i % 2 === 1 ? [part] : part.split(/(\s+)/).map(plainWord)))
    .filter((part) => part !== "")
    // Two code spans that touch would be read as something else.
    .reduce((all, part) => (all.endsWith("`") && part.startsWith("`") ? `${all} ${part}` : all + part), "");
}

function plainWord(word: string): string {
  return ACTIVE.test(word) || CUSTOM_REFERENCE.test(word) ? `\`${word}\`` : word.replace(/[\\*_[\]<>&~|]/g, "\\$&");
}
