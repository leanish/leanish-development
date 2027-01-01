import { visible } from "./ticket.ts";

/** What GitHub, or a program that reads the comments, could act on: references, mentions, addresses, commits, formulas and commands. */
const ACTIVE = /[@#$]|:\/\/|www\.|^\/|\/\d|\b[a-z][a-z\d]*-\d|\b[\da-f]{7,40}\b/i;
/** The usual form of the references that a repository can define, such as TICKET-ABC. */
const CUSTOM_REFERENCE = /\b[A-Z][A-Z\d]+-\w/;

/**
 * `text` as Markdown that only shows it: no mention, reference, link, image, HTML or command in it works. Short code spans stay, and
 * whatever could act becomes one, because GitHub looks for mentions and references everywhere else, escaped or not.
 */
export function plainMarkdown(text: string): string {
  return visible(text.toWellFormed())
    // A program that answers to its name reads the source, where code doesn't protect.
    .replace(/@(?=\S)/g, "@ ")
    .replace(/`{2,}/g, "'")
    .split("\n")
    .map((line) => plainLine(line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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
  const unticked = word.replaceAll("`", "'");
  return ACTIVE.test(unticked) || CUSTOM_REFERENCE.test(unticked) ? `\`${unticked}\`` : unticked.replace(/[\\*_[\]<>&~|]/g, "\\$&");
}
