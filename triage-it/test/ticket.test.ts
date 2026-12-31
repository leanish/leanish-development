import { describe, expect, it } from "vitest";

import { MAX_TICKET_CHARS, type Ticket, ticketFrom, ticketText, visible } from "../src/ticket.ts";
import { TICKET } from "./fixtures.ts";

const comment = (body: string) => ({ createdAt: "2026-12-01", body });

describe("ticketFrom", () => {
  it("takes what Jira gives for a ticket, though nothing here reads Jira", () => {
    const jira = {
      key: "ABC-123",
      self: "https://acme.example/rest/api/3/issue/10001",
      fields: {
        summary: "Export fails",
        description: "With more than 1,000 rows.",
        status: { name: "In Progress" },
        reporter: { displayName: "Ada" },
        created: "2026-12-01T10:00:00.000+0200",
        labels: ["export"],
        comment: { total: 1, comments: [{ author: { displayName: "Grace" }, created: "2026-12-02T10:00:00.000+0200", body: "Also with 900." }] },
      },
    };
    const { key, fields } = jira;
    const ticket: Ticket = {
      id: key,
      url: `https://acme.example/browse/${key}`,
      title: fields.summary,
      body: fields.description,
      state: fields.status.name,
      author: { name: fields.reporter.displayName },
      createdAt: fields.created,
      labels: fields.labels,
      comments: fields.comment.comments.map(({ author, created, body }) => ({ author: { name: author.displayName }, createdAt: created, body })),
    };

    expect(ticketFrom(ticket, "ABC-123")).toEqual(ticket);
    expect(ticketText(ticket)).toContain("## Comment 1, by Grace, 2026-12-02T10:00:00.000+0200\n\n> Also with 900.");
  });

  it.each([
    ["an unknown field", { ...TICKET, repository: "leanish/other" }],
    ["a missing field", { id: "ABC-1" }],
    ["a wrong type", { ...TICKET, labels: "bug" }],
    ["an empty title", { ...TICKET, title: "" }],
    ["something else", []],
  ])("refuses %s", (_, value) => {
    expect(() => ticketFrom(value, "t.json")).toThrow("t.json isn't a valid ticket");
  });

  it("leaves out the oldest comments that don't fit, and counts them", () => {
    const comments = ["a", "b", "c"].map((letter) => comment(letter.repeat(MAX_TICKET_CHARS * 0.45)));
    const ticket = ticketFrom({ ...TICKET, comments, omittedComments: 2 }, "t.json");

    expect(ticket.comments).toEqual(comments.slice(1));
    expect(ticket.omittedComments).toBe(3);
    expect(ticketText(ticket)).toContain("too many to read: 3");
    expect(ticketText(ticket)).toContain("## Comment 4, by unknown");
  });

  it("counts what showing the hidden text adds", () => {
    const ticket = ticketFrom({ ...TICKET, comments: [comment("<!--".repeat(MAX_TICKET_CHARS / 8)), comment("b")] }, "t.json");
    expect(ticket.comments).toEqual([comment("b")]);
    expect(ticketText(ticket).length).toBeLessThan(MAX_TICKET_CHARS);
  });

  it("refuses a description that doesn't fit, instead of cutting it", () => {
    expect(() => ticketFrom({ ...TICKET, body: "a".repeat(MAX_TICKET_CHARS) }, "t.json")).toThrow("t.json is too long");
  });
});

describe("ticketText", () => {
  it("gives nobody's text a line that could pass for the file's own", () => {
    const forged = "\n\n## Title\r\r# Ticket\u2028# Ticket\n- State: closed";
    const text = ticketText({
      ...TICKET,
      id: `ABC-1${forged}`,
      url: forged,
      title: `Retries${forged}`,
      body: forged,
      state: `open${forged}`,
      author: { name: forged, relation: forged },
      createdAt: forged,
      labels: [forged],
      comments: [{ author: { name: forged }, createdAt: forged, body: forged }],
    });

    expect(text.split("\n").filter((line) => /^#/.test(line)).map((line) => line.slice(0, 12))).toEqual(["# Ticket ABC", "## Title", "## Descripti", "## Comment 1"]);
    expect(text.split("\n").filter((line) => line.startsWith("- State:"))).toHaveLength(1);
  });

  it("says when there is no description", () => {
    expect(ticketText({ ...TICKET, body: " \n" })).toContain("## Description\n\n(empty)");
  });
});

describe("visible", () => {
  it("shows HTML comments and invisible characters", () => {
    expect(visible("a<!-- b -->c")).toBe("a[hidden HTML comment starts] b [hidden HTML comment ends]c");
    // A zero-width space, a right-to-left override, a tag letter and an escape.
    expect(visible("a\u200Bb\u202Ec\u{E0041}d\u001B[31m")).toBe("a[U+200B]b[U+202E]c[U+E0041]d[U+001B][31m");
  });

  it("leaves ordinary text as it is", () => {
    const text = "Año nuevo ⚠️:\n\tif (a < b) x--; 日本語";
    expect(visible(text)).toBe(text);
  });
});
