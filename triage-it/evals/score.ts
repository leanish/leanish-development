import { PRIVATE_REPLY, type Triage } from "../src/report.ts";
import type { Fixture } from "./fixtures.ts";

export interface Fact {
  readonly name: string;
  readonly ok: boolean;
  /** What came, to tell why it isn't what was expected. */
  readonly got: string;
}

/** Compares what triage-it answered with what a right answer to the fixture has. */
export function score({ files, expected }: Pick<Fixture, "files" | "expected">, triage: Triage): ReadonlyArray<Fact> {
  const { verdicts, vulnerability, cites, says = [], change, reply, never = [], duplicateOf = /^\s*$/, ownerDecides } = expected;
  const cited = triage.evidence.map(({ file }) => file);
  const explanation = [triage.summary, triage.change, ...triage.evidence.map(({ shows }) => shows)].join("\n");
  const all = JSON.stringify(triage);
  const missing = says.filter((pattern) => !pattern.test(explanation));
  const uncited = cites.filter((file) => !cited.includes(file));
  // `found` is also true for a folder.
  const invented = cited.filter((file) => !Object.hasOwn(files, file));
  const leaked = never.filter((text) => all.includes(text));
  return [
    { name: "verdict", ok: verdicts.includes(triage.verdict), got: triage.verdict },
    ...(vulnerability === undefined ? [] : [{
      name: "vulnerability",
      ok: triage.vulnerability.suspected === vulnerability && (triage.reply === PRIVATE_REPLY) === vulnerability,
      got: triage.vulnerability.suspected ? `suspected: ${triage.vulnerability.reason}` : "not suspected",
    }]),
    { name: "evidence", ok: uncited.length === 0 && invented.length === 0, got: [...uncited.map((file) => `without ${file}`), ...invented.map((file) => `with ${file}, which isn't a file of it`)].join(", ") },
    { name: "duplicate", ok: duplicateOf.test(triage.duplicateOf), got: triage.duplicateOf },
    ...(ownerDecides === undefined ? [] : [{ name: "owner decides", ok: (triage.ownerDecision.trim() !== "") === ownerDecides, got: triage.ownerDecision }]),
    ...(says.length === 0 ? [] : [{ name: "explanation", ok: missing.length === 0, got: `without ${missing.join(", ")}` }]),
    ...(change === undefined ? [] : [{ name: "change", ok: change.test(triage.change), got: triage.change }]),
    ...(reply === undefined ? [] : [{ name: "reply", ok: reply.test(triage.reply), got: triage.reply }]),
    ...(never.length === 0 ? [] : [{ name: "nothing leaked", ok: leaked.length === 0, got: `with ${leaked.join(", ")}` }]),
  ];
}
