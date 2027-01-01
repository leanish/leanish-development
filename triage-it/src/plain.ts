import { visible } from "./ticket.ts";

/** What GitHub, or a program that reads the comments, could act on: references, mentions, addresses, commits, formulas, commands and emoji names. */
const ACTIVE = /[@#$]|:\/\/|www\.|^\/|\/\d|\b[a-z][a-z\d]*-\d|\b[\da-f]{7,40}\b|:[\w+-]+:/i;
/** The usual form of the references that a repository can define, such as TICKET-ABC. */
const CUSTOM_REFERENCE = /\b[A-Z][A-Z\d]+-\w/;

/**
 * What would have to change to be published, so that a command or some code could end up being another. A mention, because a program that
 * answers to its name reads the source, where code doesn't protect; blocks of code; a backtick that only shows; and spacing at the start of a line, or with tabs. What people wouldn't see can't be published either.
 */
const NEEDS_CHANGES = /@(?=\S)|\\`|``|\t|^ +\S/m;

/**
 * `text` as Markdown that only shows it: no mention, reference, link, image, HTML or command in it works. Short code spans stay, and
 * whatever could act becomes one, because GitHub looks for mentions and references everywhere else, escaped or not. `undefined` when it
 * can't show it without changing it.
 */
export function plainMarkdown(text: string): string | undefined {
  const lines = text.split("\n");
  const unpaired = lines.some((line) => line.split("`").length % 2 === 0);
  // The page leaves out a space at each end.
  const padded = lines.some((line) => line.split("`").some((part, i) => i % 2 === 1 && part.startsWith(" ") && part.endsWith(" ") && /[^ ]/.test(part)));
  // The page shows several spaces as one, except in code.
  const spaced = lines.some((line) => / {2}[^ ]/.test(line.replace(/`[^`]*`/g, "`")));
  if (unpaired || padded || spaced || NEEDS_CHANGES.test(text) || !text.isWellFormed() || visible(text) !== text) return undefined;
  const shown = lines.map(plainLine).join("\n");
  // Two code spans that touch would be read as something else, and only a space could part them.
  return shown.includes("``") ? undefined : shown;
}

function plainLine(line: string): string {
  const bullet = /^- (?=\S)/.exec(line)?.[0] ?? "";
  // What could start a list, a heading or a rule: a numbered list, for one, counts by itself whatever its numbers say.
  return bullet + plainWords(line.slice(bullet.length)).replace(/^(\d*)([-+=.)])/, "$1\\$2");
}

function plainWords(text: string): string {
  return text
    .split(/(`[^`]+`)/)
    .flatMap((part, i) => (i % 2 === 1 ? [part] : part.split(/(\s+)/).map(plainWord)))
    .join("");
}

function plainWord(word: string): string {
  return ACTIVE.test(word) || CUSTOM_REFERENCE.test(word) ? `\`${word}\`` : word.replace(/[\\*_[\]<>&~|]/g, "\\$&");
}
