import { SchemaValidator } from "@leanish/agent-runtime/skill/validator";

export interface Person {
  readonly name: string;
  /** Who they are to the project, in the tracker's own words, such as "owner" or "none". */
  readonly relation?: string;
}

export interface Comment {
  readonly author?: Person;
  readonly createdAt: string;
  readonly body: string;
}

/** A ticket from any tracker. All of it is untrusted: whoever wrote it may want to mislead the agent. */
export interface Ticket {
  /** What people call it, such as "leanish/widget#12" or "ABC-123". */
  readonly id: string;
  readonly url?: string;
  readonly title: string;
  readonly body: string;
  /** In the tracker's own words, such as "open", "closed as completed" or "In Progress". */
  readonly state: string;
  readonly author?: Person;
  readonly createdAt?: string;
  readonly labels: ReadonlyArray<string>;
  /** Oldest first. */
  readonly comments: ReadonlyArray<Comment>;
  /** How many older comments aren't in `comments`. */
  readonly omittedComments?: number;
}

/** About the most text of a ticket that the agent gets, in UTF-16 units, with what was hidden already shown. */
export const MAX_TICKET_CHARS = 200_000;
/** The most that a title, a name, a label or any other short field can have. */
const MAX_SHORT_CHARS = 1_000;

const short = { type: "string", minLength: 1, maxLength: MAX_SHORT_CHARS };
const person = { type: "object", additionalProperties: false, required: ["name"], properties: { name: short, relation: short } };
const TICKET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "body", "state", "labels", "comments"],
  properties: {
    id: short,
    url: short,
    title: short,
    body: { type: "string" },
    state: short,
    author: person,
    createdAt: short,
    labels: { type: "array", items: short },
    comments: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["createdAt", "body"], properties: { author: person, createdAt: short, body: { type: "string" } } },
    },
    omittedComments: { type: "integer", minimum: 0 },
  },
};

/** The ticket in `value`, whatever tracker it came from; throws when it isn't one. Leaves out the oldest comments that don't fit. */
export function ticketFrom(value: unknown, source: string): Ticket {
  const errors = new SchemaValidator().validate(TICKET_SCHEMA, value);
  if (errors.length > 0) throw new Error(`${source} isn't a valid ticket: ${errors.map(({ pointer, message }) => `${pointer} ${message}`.trim()).join("; ")}`);
  return bounded(value as Ticket, source);
}

function bounded(ticket: Ticket, source: string): Ticket {
  let left = MAX_TICKET_CHARS - ticketText({ ...ticket, comments: [] }).length;
  if (left < 0) throw new Error(`${source} is too long: without its comments it can have ${MAX_TICKET_CHARS} characters`);
  let first = ticket.comments.length;
  while (first > 0) {
    left -= commentText(ticket.comments[first - 1]!, first).length;
    if (left < 0) break;
    first -= 1;
  }
  const omittedComments = (ticket.omittedComments ?? 0) + first;
  return { ...ticket, comments: ticket.comments.slice(first), ...(omittedComments > 0 ? { omittedComments } : {}) };
}

/**
 * The ticket as the agent reads it. Each line someone wrote starts with "> " and every other field is on one line, so
 * that nothing in the ticket can pass for this file's own headings.
 */
export function ticketText(ticket: Ticket): string {
  const { author, createdAt, labels, comments, omittedComments = 0 } = ticket;
  return [
    `# Ticket ${oneLine(ticket.id)}`,
    [
      ...(ticket.url === undefined ? [] : [`- Address: ${oneLine(ticket.url)}`]),
      `- State: ${oneLine(ticket.state)}`,
      `- Author: ${nameOf(author)}`,
      ...(createdAt === undefined ? [] : [`- Written: ${oneLine(createdAt)}`]),
      `- Labels: ${labels.length === 0 ? "none" : labels.map(oneLine).join(", ")}`,
      `- Older comments left out, too many to read: ${omittedComments}`,
    ].join("\n"),
    "## Title",
    quoted(ticket.title),
    "## Description",
    quoted(ticket.body),
    ...comments.map((comment, i) => commentText(comment, omittedComments + i + 1)),
  ].join("\n\n") + "\n";
}

function commentText({ author, createdAt, body }: Comment, number: number): string {
  return `## Comment ${number}, by ${nameOf(author)}, ${oneLine(createdAt)}\n\n${quoted(body)}`;
}

function nameOf(person: Person | undefined): string {
  if (person === undefined) return "unknown";
  return oneLine(person.relation === undefined ? person.name : `${person.name} (relation to the project: ${person.relation})`);
}

function oneLine(text: string): string {
  return visible(text).replace(/\s+/g, " ").trim();
}

function quoted(text: string): string {
  if (text.trim() === "") return "(empty)";
  return visible(text).split("\n").map((line) => `> ${line}`).join("\n");
}

/** `text` with what a reader of the page wouldn't see, HTML comments and invisible characters, shown as such. */
export function visible(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replaceAll("<!--", "[hidden HTML comment starts]")
    .replaceAll("-->", "[hidden HTML comment ends]")
    // Not U+FE0F, which many ordinary emoji end with.
    .replace(/(?![\n\t\uFE0F])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
}
