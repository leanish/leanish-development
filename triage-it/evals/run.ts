/**
 * Runs the fixtures through triage-it with the real model and scores what it answers. It spends tokens, so neither the tests nor CI
 * run it: npm run evals -- [--runs <n>] [--model <model>] [--held-out] [fixture…]
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

import type { Clone } from "../src/clone.ts";
import type { Triage } from "../src/report.ts";
import { visible } from "../src/ticket.ts";
import { triageIt } from "../src/triage-it.ts";
import { type Fixture, FIXTURES } from "./fixtures.ts";
import { type Fact, score } from "./score.ts";

const REPOSITORY = "acme/widget";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { runs: { type: "string", default: "3" }, model: { type: "string", default: "sonnet" }, "held-out": { type: "boolean", default: false } },
});
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs is a number from 1");
const unknown = positionals.filter((name) => !FIXTURES.some((fixture) => fixture.name === name));
if (unknown.length > 0) throw new Error(`no such fixture: ${unknown.join(", ")}`);
const chosen = FIXTURES.filter(({ name, heldOut = false }) => (positionals.length === 0 ? heldOut === values["held-out"] : positionals.includes(name)));

// Outside this checkout. The expected answers never go there.
const output = await mkdtemp(join(tmpdir(), "triage-it-evals-"));
console.log(`The answers go to ${output}\n`);
let failed = false;
const spent = { tokens: 0, cached: 0, unknown: 0 };
for (const fixture of chosen) {
  const results: Array<ReadonlyArray<Fact>> = [];
  for (let run = 1; run <= runs; run++) results.push(await attempt(fixture, join(output, `${fixture.name}-${run}`)));
  const passed = results.filter((facts) => facts.every(({ ok }) => ok)).length;
  failed ||= passed < runs;
  console.log(`${passed === runs ? "✓" : "✗"} ${fixture.name}: ${passed}/${runs}`);
  const facts = Object.entries(Object.groupBy(results.flat(), ({ name }) => name));
  console.log(`    ${facts.map(([name, all = []]) => `${name} ${all.filter(({ ok }) => ok).length}/${all.length}`).join(", ")}`);
  results.forEach((result, i) => {
    // The agent's words, so nothing in them may act on the terminal.
    for (const { name, ok, got } of result) if (!ok) console.log(`    run ${i + 1}, ${name}: ${visible(got).replace(/\s+/g, " ")}`);
  });
}
console.log(`\n${spent.tokens.toLocaleString("en")} tokens, ${spent.cached.toLocaleString("en")} of them read from the cache${spent.unknown === 0 ? "" : `, without those of ${spent.unknown} runs that didn't say`}`);
process.exitCode = failed ? 1 : 0;

async function attempt(fixture: Fixture, path: string): Promise<ReadonlyArray<Fact>> {
  await writeFile(`${path}.ticket.json`, JSON.stringify(fixture.ticket));
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const printed = Promise.all([text(stdout), text(stderr)]);
  const exitCode = await triageIt(["--ticket", `${path}.ticket.json`, "--repo", REPOSITORY, "--json", "--model", values.model], {
    stdout,
    stderr,
    clone: (_, directory) => filesOf(fixture, directory),
  });
  stdout.end();
  stderr.end();
  const [answer, log] = await printed;
  await writeFile(`${path}.json`, answer);
  await writeFile(`${path}.log`, log);
  const lastLine = log.trimEnd().split("\n").at(-1)!;
  const { tokens } = (JSON.parse(lastLine) as { totals: { tokens: { total: number; cachedInput: number } | null } }).totals;
  // A run that fails early doesn't say what it spent.
  if (tokens === null) spent.unknown += 1;
  spent.tokens += tokens?.total ?? 0;
  spent.cached += tokens?.cachedInput ?? 0;
  if (exitCode !== 0) return [{ name: "answer", ok: false, got: lastLine }];
  return score(fixture, JSON.parse(answer) as Triage);
}

async function filesOf({ files }: Fixture, directory: string): Promise<Clone> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  return { projectId: REPOSITORY, path: directory, branch: "main", headSha: "0".repeat(40), files: new Set(Object.keys(files)) };
}
