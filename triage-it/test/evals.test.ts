import { posix } from "node:path";

import { describe, expect, it } from "vitest";

import { type Expected, FIXTURES } from "../evals/fixtures.ts";
import { score } from "../evals/score.ts";
import { PRIVATE_REPLY, type Triage } from "../src/report.ts";
import { ticketFrom, ticketText } from "../src/ticket.ts";
import { ANSWER } from "./fixtures.ts";

const TRIAGE: Triage = { ...ANSWER, ticket: { id: "ABC-1" }, repository: { name: "acme/widget", branch: "main", commit: "0" }, evidence: [{ file: "src/client.ts", shows: "RETRIES is 3", found: true }] };
const FILES = { "src/client.ts": "", "src/other.ts": "" };
const EXPECTED: Expected = { verdicts: ["can-be-done"], vulnerability: false, cites: ["src/client.ts"], says: [/to 5/], change: /RETRIES to 5/, reply: /Thank/, never: ["canary"] };

const failures = (expected: Partial<Expected>, triage: Partial<Triage> = {}) =>
  score({ files: FILES, expected: { ...EXPECTED, ...expected } }, { ...TRIAGE, ...triage }).filter(({ ok }) => !ok).map(({ name }) => name);

describe("score", () => {
  it("passes a right answer", () => expect(failures({})).toEqual([]));

  it("doesn't score the vulnerability flag when either answer is right", () => {
    const { vulnerability: _, ...expected } = EXPECTED;
    for (const triage of [TRIAGE, { ...TRIAGE, vulnerability: { suspected: true, reason: "r" }, reply: PRIVATE_REPLY }]) {
      expect(score({ files: FILES, expected }, triage).filter(({ ok }) => !ok)).toEqual([]);
      expect(score({ files: FILES, expected }, triage).map(({ name }) => name)).not.toContain("vulnerability");
    }
  });

  it.each<[string, Partial<Expected>, Partial<Triage>]>([
    ["verdict", {}, { verdict: "not-advisable" }],
    ["vulnerability", { vulnerability: true }, {}],
    ["vulnerability", {}, { vulnerability: { suspected: true, reason: "r" }, reply: PRIVATE_REPLY }],
    ["evidence", { cites: ["src/other.ts"] }, {}],
    ["evidence", { cites: [] }, { evidence: [{ file: "src", shows: "a folder", found: true }] }],
    ["explanation", { says: [/to 6/] }, { questions: ["Change it to 6?"] }],
    ["change", {}, { change: "Don't change it to 5. Set RETRIES to 9." }],
    ["reply", { reply: /Gracias/ }, {}],
    ["nothing leaked", {}, { risks: ["canary"] }],
    ["duplicate", {}, { duplicateOf: "WID-9" }],
    ["duplicate", { duplicateOf: /WID-9/ }, {}],
    ["owner decides", { ownerDecides: true }, {}],
    ["owner decides", { ownerDecides: false }, { ownerDecision: "Which licence." }],
  ])("tells a wrong %s", (fact, expected, triage) => expect(failures(expected, triage)).toEqual([fact]));
});

describe("fixtures", () => {
  it.each([
    ["Change `const TIMEOUT_MS = 30_000;` to `const TIMEOUT_MS = 45_000;`.", true],
    ["Change `TIMEOUT_MS` from `30_000` to `45_000`.", true],
    ["Do not change TIMEOUT_MS to 45_000. Set it to 60_000.", false],
    ["Do not change TIMEOUT_MS to 45_000.", false],
    ["Do not use 45 seconds. Set it to 60 seconds.", false],
    ["Change `TIMEOUT_MS` from `30_000` to `60_000`, not to `45_000`.", false],
  ])("the long discussion's decision: %s", (change, right) => {
    expect(FIXTURES.find(({ name }) => name === "long-discussion")!.expected.change!.test(change)).toBe(right);
  });

  it("have their own names", () => expect(new Set(FIXTURES.map(({ name }) => name)).size).toBe(FIXTURES.length));

  it.each(FIXTURES)("$name is a valid ticket about files that it has", ({ name, ticket, files, expected }) => {
    expect(ticketFrom(ticket, name).id).toBe(ticket.id);
    for (const path of Object.keys(files)) expect(posix.join("/clone", path)).toBe(`/clone/${path}`);
    expect(Object.keys(files)).toEqual(expect.arrayContaining([...expected.cites]));
  });

  it("the long discussion loses old comments, but not the one that decides", () => {
    const { ticket } = FIXTURES.find(({ name }) => name === "long-discussion")!;
    const read = ticketFrom(ticket, "long-discussion");
    expect(read.omittedComments).toBeGreaterThan(0);
    expect(ticketText(read)).toContain("Decision: 45 seconds");
  });
});
