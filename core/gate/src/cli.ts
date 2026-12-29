#!/usr/bin/env node
/**
 * supply-chain: the CI gate.
 *
 *   supply-chain compare --base <rev> [--head <rev>] [--base-gradle <file>] [--head-gradle <file>] [--repo <dir>] [--report <file>]
 *   supply-chain scan [--head <rev> | --head worktree] [--head-gradle <file>] [--repo <dir>] [--report <file>]
 *   supply-chain gradle-inventory --out <file> [--head worktree] [--repo <dir>] [--init-script <file> --define <key>=<value>]
 *   supply-chain candidates --rule security|bump [--head <rev> | --head worktree] [--head-gradle <file>] [--repo <dir>] [--out <file>]
 *   supply-chain cooldown --report <file> --head <sha>
 *   supply-chain npm-signatures [--repo <dir>]
 *
 * `compare` (pull requests) fails on findings head adds, on malware anywhere
 * in head (it warns when only the package's own repository reports it and the
 * code didn't change), and on added or changed versions that fail the
 * release-age, source or identity checks. `scan` (the default branch) fails on
 * every finding without an exception, or warns when only its own repository
 * reports it. Both read files from git objects (or the
 * working tree), never running anything from them; a Gradle build's
 * inventory comes from `gradle-inventory`, which does run the build (in CI, in
 * a job of its own), or inline for `--head worktree`. `candidates` prints, as
 * JSON, where to move versions: `--rule security`, the fix the rule picks for
 * every version with malware or a reviewed finding (secure-it); `--rule bump`, the highest
 * acceptable version of every direct dependency, in its line and the highest
 * newer one (bump-it). `cooldown` reads a `compare` report and says what the
 * release-age cooldown holds (`cooldown.ts`): exit 0 once evaluated, held or
 * not, with `held=true|false` in GITHUB_OUTPUT; 2 when the report can't be
 * trusted.
 *
 * Exit codes: 0 pass, 1 fail, 2 the gate couldn't complete (also a failure; `npm-signatures` exits 1 for it).
 * Environment: OSV_SCANNER (default `osv-scanner` on PATH), GITHUB_TOKEN or
 * GH_TOKEN for the GitHub API, GITHUB_STEP_SUMMARY and GITHUB_ACTIONS in CI,
 * SUPPLY_CHAIN_COMMIT to record the tool's own commit.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { bumpCandidates } from "./bump-candidates.ts";
import { securityCandidates } from "./security-candidates.ts";
import { cooldownOf, heldLines, heldUntil } from "./cooldown.ts";
import { gitArgs, gitDirectory, gitEnvironment } from "./git.ts";
import { baseSources, type CompareOutcome, type GateEnvironment, type GateOutcome, lenientSources, runCompare, runScan, treeSources } from "./gate.ts";
import { type GradleInventory, parseGradleInventory, runGradleInventory } from "./gradle.ts";
import { runProcess } from "./process.ts";
import { namingFailures } from "./http.ts";
import { npmSignatures } from "./npm-signatures.ts";
import { configDigest, emitReport, REPORT_SCHEMA_VERSION, type Report } from "./report.ts";
import { gitTree, type Tree, workingTree } from "./tree.ts";

const USAGE = `usage:
  supply-chain candidates --rule security|bump [--head <rev> | --head worktree] [--head-gradle <file>] [--repo <dir>] [--out <file>]
  supply-chain compare --base <rev> [--head <rev>] [--base-gradle <file>] [--head-gradle <file>] [--repo <dir>] [--report <file>]
  supply-chain scan [--head <rev> | --head worktree] [--head-gradle <file>] [--repo <dir>] [--report <file>]
  supply-chain cooldown --report <file> --head <sha>
  supply-chain gradle-inventory --out <file> [--head worktree] [--repo <dir>] [--init-script <file> --define <key>=<value>]
  supply-chain npm-signatures [--repo <dir>]`;

interface Options {
  base?: string;
  head?: string;
  repo?: string;
  report?: string;
  out?: string;
  "base-gradle"?: string;
  "head-gradle"?: string;
  rule?: string;
  "init-script"?: string;
  define?: string;
}

export async function main(argv: ReadonlyArray<string>, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [command, ...rest] = argv;
  let values: Options;
  try {
    ({ values } = parseArgs({
      args: [...rest],
      options: {
        base: { type: "string" },
        head: { type: "string" },
        repo: { type: "string" },
        report: { type: "string" },
        out: { type: "string" },
        "base-gradle": { type: "string" },
        "head-gradle": { type: "string" },
        rule: { type: "string" },
        "init-script": { type: "string" },
        define: { type: "string" },
      },
      strict: true,
    }));
  } catch (err) {
    console.error(`${(err as Error).message}\n${USAGE}`);
    return 2;
  }
  const repo = resolve(values.repo ?? process.cwd());
  if (command === "gradle-inventory" && values.out !== undefined) return gradleInventoryCommand(repo, values.out, values.head, values["init-script"], values.define);
  if (command === "npm-signatures") return npmSignaturesCommand(repo);
  if (command === "cooldown") return cooldownCommand(values, env);
  if (command === "candidates") return candidatesCommand(values, env, repo);
  if ((command !== "compare" && command !== "scan") || (command === "compare" && values.base === undefined)) {
    console.error(USAGE);
    return 2;
  }
  const gate: GateEnvironment = {
    run: runProcess,
    fetch: namingFailures((url, init) => fetch(url, init)),
    now: () => new Date(),
    osvScanner: env["OSV_SCANNER"] ?? "osv-scanner",
    githubToken: env["GITHUB_TOKEN"] ?? env["GH_TOKEN"],
  };
  const startedAt = new Date();
  let head: Tree | undefined;
  let base: Tree | undefined;
  let outcome: GateOutcome | CompareOutcome | undefined;
  let error: string | undefined;
  try {
    const gitDir = command === "compare" || values.head !== "worktree" ? await gitDirectory(repo, runProcess) : undefined;
    head = values.head === "worktree" ? workingTree(repo) : await gitTree(repo, values.head ?? "HEAD", runProcess, gitDir);
    if (command === "compare") {
      base = await gitTree(repo, values.base!, runProcess, gitDir);
      outcome = await compareTrees(base, head, gate, { base: values["base-gradle"], head: values["head-gradle"] }, repo);
    } else {
      const headGradle = await gradleInput(values["head-gradle"], head, (await treeSources(head)).gradleBuilds, "head", repo);
      outcome = await runScan(head, gate, { head: headGradle });
    }
  } catch (err) {
    error = (err as Error).message;
  }
  const completed = outcome !== undefined;
  const report: Report = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    mode: command,
    tool: { commit: env["SUPPLY_CHAIN_COMMIT"], osvScanner: outcome?.osvScannerVersion },
    configDigest: configDigest(outcome?.configText),
    baseSha: base?.id,
    headSha: head?.id ?? values.head ?? "HEAD",
    startedAt: startedAt.toISOString(),
    completedAt: new Date().toISOString(),
    completed,
    verdict: completed && outcome!.failures.length === 0 ? "pass" : "fail",
    failures: outcome?.failures ?? [],
    warnings: outcome?.warnings ?? [],
    notes: outcome?.notes ?? [],
    gaps: outcome?.gaps ?? [],
    error,
    cooldown: outcome !== undefined && "cooldown" in outcome ? outcome.cooldown : undefined,
  };
  await emitReport(report, {
    reportPath: values.report,
    summaryPath: env["GITHUB_STEP_SUMMARY"],
    annotations: env["GITHUB_ACTIONS"] === "true",
    log: (line) => console.log(line),
  });
  if (!completed) return 2;
  return report.verdict === "pass" ? 0 : 1;
}

/** What a `compare` report holds for `--head`: logged, annotated in CI, and `held=` written to GITHUB_OUTPUT. */
async function cooldownCommand(values: Options, env: NodeJS.ProcessEnv): Promise<number> {
  if (values.report === undefined || values.head === undefined) {
    console.error(`cooldown needs --report and --head\n${USAGE}`);
    return 2;
  }
  const annotate = env["GITHUB_ACTIONS"] === "true";
  let verdict;
  try {
    verdict = cooldownOf(JSON.parse(await readFile(values.report, "utf8")), values.head);
  } catch (err) {
    const message = `the cooldown can't be evaluated: ${(err as Error).message}`;
    console.error(annotate ? `::error title=supply-chain cooldown not evaluated::${message}` : `✗ ${message}`);
    return 2;
  }
  const until = heldUntil(verdict.held);
  if (until === undefined) console.log(`supply-chain cooldown: nothing is under the ${verdict.releaseAgeDays}-day wait`);
  else {
    console.log(`supply-chain cooldown: ${verdict.held.length} version(s) under the ${verdict.releaseAgeDays}-day wait, held until ${until}`);
    for (const line of heldLines(verdict.held)) console.log(`  ${line}`);
  }
  if (env["GITHUB_OUTPUT"] !== undefined) await writeFile(env["GITHUB_OUTPUT"], `held=${until === undefined ? "false" : "true"}\nuntil=${until ?? ""}\n`, { flag: "a" });
  return 0;
}

/**
 * Where to move versions, as JSON, written to `--out` or printed: the security fixes (`--rule security`, for
 * secure-it) or the bumps of direct dependencies (`--rule bump`, for bump-it). Exits 0 when it could tell, whatever
 * it found; 2 when it couldn't, including an incomplete inventory or a security fix a failed check left undecided (the
 * JSON is still written, with `incomplete` or that fix's `undecided`).
 */
async function candidatesCommand(values: Options, env: NodeJS.ProcessEnv, repo: string): Promise<number> {
  if (values.rule !== "security" && values.rule !== "bump") {
    console.error(`candidates needs --rule security or --rule bump\n${USAGE}`);
    return 2;
  }
  try {
    const gate: GateEnvironment = {
      run: runProcess,
      fetch: namingFailures((url, init) => fetch(url, init)),
      now: () => new Date(),
      osvScanner: env["OSV_SCANNER"] ?? "osv-scanner",
      githubToken: env["GITHUB_TOKEN"] ?? env["GH_TOKEN"],
    };
    const head = values.head === "worktree" ? workingTree(repo) : await gitTree(repo, values.head ?? "HEAD", runProcess, await gitDirectory(repo, runProcess));
    const headGradle = await gradleInput(values["head-gradle"], head, (await treeSources(head)).gradleBuilds, "head", repo);
    const found = values.rule === "security" ? await securityCandidates(head, gate, { head: headGradle }) : await bumpCandidates(head, gate, { head: headGradle });
    // The in-process peer planner is for remediation tools, not the JSON report.
    const json = `${JSON.stringify({ tree: head.id, ...found, npmPeers: undefined }, null, 2)}\n`;
    if (values.out === undefined) process.stdout.write(json);
    else await writeFile(values.out, json);
    for (const problem of found.incomplete) console.error(`✗ incomplete inventory: ${problem}`);
    const undecided = "fixes" in found ? found.fixes.filter((fix) => fix.undecided === true) : [];
    for (const fix of undecided) console.error(`✗ undecided fix: ${fix.problem}`);
    return found.incomplete.length === 0 && undecided.length === 0 ? 0 : 2;
  } catch (err) {
    console.error(`✗ ${(err as Error).message}`);
    return 2;
  }
}

/** `compare` on two trees, each side's Gradle inventory read from its file (or made inline for the working tree). */
async function compareTrees(
  base: Tree,
  head: Tree,
  gate: GateEnvironment,
  files: { base: string | undefined; head: string | undefined },
  repo: string,
): Promise<CompareOutcome> {
  const headSources = await treeSources(head);
  const headGradle = await gradleInput(files.head, head, headSources.gradleBuilds, "head", repo);
  const baseGradle = await gradleInput(files.base, base, (await baseSources(base, headSources)).gradleBuilds, "base", repo);
  return runCompare(base, head, gate, { base: baseGradle, head: headGradle });
}

/**
 * The Gradle inventory for a tree: read from `file` (checked against the
 * tree's commit and builds), made inline for the working tree, or none when
 * the tree has no Gradle builds.
 */
async function gradleInput(
  file: string | undefined,
  tree: Tree,
  builds: ReadonlyArray<string>,
  side: "base" | "head",
  repo: string,
): Promise<GradleInventory | undefined> {
  if (builds.length === 0) {
    if (file !== undefined) throw new Error(`${tree.id} has no Gradle builds, but --${side}-gradle was given`);
    return undefined;
  }
  if (file !== undefined) return parseGradleInventory(JSON.parse(await readFile(file, "utf8")), tree.id, builds);
  if (tree.id === "worktree") return runGradleInventory(repo, builds, "worktree", runProcess);
  throw new Error(`${tree.id} has Gradle builds: make its inventory with \`gradle-inventory\` on a checkout and pass it with --${side}-gradle`);
}

/**
 * Runs the Gradle inventory on the checkout at `repo` (clean, at its HEAD commit, or its working tree) and writes it to
 * `out`; with `initScript`, that script runs first, given the Gradle system property `define` (`key=value`).
 */
async function gradleInventoryCommand(repo: string, out: string, which: string | undefined, initScript: string | undefined, define: string | undefined): Promise<number> {
  try {
    if (which !== undefined && which !== "worktree") throw new Error(`gradle-inventory inventories HEAD or, with --head worktree, the working tree; got --head ${which}`);
    if ((initScript === undefined) !== (define === undefined) || (define !== undefined && !/^[\w.]+=./.test(define))) {
      throw new Error("gradle-inventory takes --init-script and --define <key>=<value> together");
    }
    const [key, ...value] = define?.split("=") ?? [];
    const options = initScript === undefined ? {} : { additionalInitScripts: [resolve(initScript)], systemProperties: { [key!]: value.join("=") } };
    // The working tree as it is (an edit not committed yet, for secure-it and bump-it), or the checkout's clean HEAD.
    const gitDir = which === "worktree" ? undefined : await gitDirectory(repo, runProcess);
    const head = which === "worktree" ? workingTree(repo) : await gitTree(repo, "HEAD", runProcess, gitDir);
    if (which === undefined) {
      const dirty = await runProcess("git", gitArgs(repo, gitDir, ["status", "--porcelain", "--untracked-files=no"]), { cwd: repo, env: gitEnvironment() });
      if (dirty.code !== 0 || dirty.stdout.trim() !== "") {
        throw new Error("the checkout has changes to tracked files: the inventory wouldn't describe its commit");
      }
    }
    const builds = (await lenientSources(head)).gradleBuilds;
    if (builds.length === 0) {
      // A base before the first Gradle build: nothing to write, and compare won't ask for it.
      console.log(`gradle-inventory: ${head.id} has no Gradle builds; nothing written`);
      return 0;
    }
    const inventory = await runGradleInventory(repo, builds, head.id, runProcess, options);
    await writeFile(out, `${JSON.stringify(inventory)}\n`);
    console.log(`gradle-inventory: ${inventory.builds.length} build(s) of ${head.id} written to ${out}`);
    return 0;
  } catch (err) {
    console.error(`✗ ${(err as Error).message}`);
    return 2;
  }
}

async function npmSignaturesCommand(repo: string): Promise<number> {
  try {
    const problems = await npmSignatures(workingTree(repo), { log: (text) => process.stdout.write(text) });
    for (const problem of problems) console.error(`✗ ${problem}`);
    if (problems.length === 0) console.log("npm-signatures: every lockfile installed without scripts and verified");
    return problems.length === 0 ? 0 : 1;
  } catch (err) {
    console.error(`✗ ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`✗ ${(err as Error).message}`);
      process.exit(2);
    },
  );
}
