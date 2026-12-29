/**
 * Audits the documentation for a project's users against its code, read-only, and prints the report. `document-it [directory]`
 * audits the documentation in a git checkout; `document-it --external <name>`, an export of pages published elsewhere, against every checkout they cover.
 */
import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { claudeCodeRunnerOptions, type IsolationPolicy, isolationPolicy } from "@leanish/agent-runtime/isolation";
import { ConsoleLogger } from "@leanish/agent-runtime/logger/console-logger";
import { type StartedRunReport, startRunReport } from "@leanish/agent-runtime/report/run-report";
import { ClaudeCodeRunner } from "@leanish/agent-runtime/skill/claude-code-runner";
import { runSkill } from "@leanish/agent-runtime/skill/run-skill";
import type { CodingAgentRunner } from "@leanish/agent-runtime/skill/runner";
import { SkillLoader } from "@leanish/agent-runtime/skill/skill-loader";
import { SchemaValidator } from "@leanish/agent-runtime/skill/validator";
import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";

import { defaultConfigPath, type ExternalDocsSource, parseExternalDocs } from "./config.ts";
import { type ExternalDocs, withExternalDocs } from "./external-docs.ts";
import { noOtherRepository } from "./git-environment.ts";
import type { Page } from "./pages.ts";
import { projectNames } from "./projects.ts";
import { type Audit, type ExternalAudit, markdownReport } from "./report.ts";
import { terminal } from "./terminal.ts";

export const USAGE = "usage: document-it [directory | --external <name> [--config <agent.yaml>]] [--json] [--model <model>] [--effort <effort>] [--read-deny <path>]...";

const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url));
// Claude Code's own default can be Haiku, which found nothing useful in the trials.
const DEFAULT_MODEL = "sonnet";
// The runner's own default is made to fit a Lambda function; a large repository needs longer.
const TIMEOUT_MS = 30 * 60 * 1000;

/** What a run touches outside itself; each defaults to the real one, tests replace them. */
export interface Machine {
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  readonly runner: (readDeny: ReadonlyArray<string>) => CodingAgentRunner;
}

interface Options {
  readonly target: { readonly directory: string } | { readonly external: string; readonly config: string };
  readonly json: boolean;
  readonly readDeny: ReadonlyArray<string>;
  readonly model: string;
  readonly effort?: string;
}

/** Runs the audit `argv` describes; resolves to the exit code. Finding drift isn't a failure. */
export async function documentIt(argv: ReadonlyArray<string>, machine: Partial<Machine> = {}): Promise<number> {
  const { runner = claudeRunner } = machine;
  const stdout = terminal(machine.stdout ?? process.stdout);
  const stderr = terminal(machine.stderr ?? process.stderr);
  const report = startRunReport({ stream: stderr });
  const fail = async (exitCode: number, err: unknown): Promise<number> => {
    await report.end({ status: "error", exitCode, error: (err as Error).message });
    return exitCode;
  };

  let options: Options;
  try {
    options = parseOptions(argv);
  } catch (err) {
    return fail(64, err);
  }

  const { target } = options;
  report.identified({ tool: "document-it", ...target });
  try {
    const run = { ...options, agent: runner(options.readDeny), report, stderr };
    const { name, audit } = "external" in target ? await auditExternal(target, run) : await auditDirectory(target.directory, run);
    await write(stdout, options.json ? `${JSON.stringify(audit, null, 2)}\n` : markdownReport(name, audit));
    await report.end({ status: "ok", exitCode: 0, result: { findings: audit.findings.length } });
    return 0;
  } catch (err) {
    return fail(1, err);
  }
}

interface AuditRun extends Pick<Options, "readDeny" | "model" | "effort"> {
  readonly agent: CodingAgentRunner;
  readonly report: Pick<StartedRunReport, "usageRecorder">;
  readonly stderr: NodeJS.WritableStream;
}

async function auditDirectory(directory: string, run: AuditRun): Promise<{ name: string; audit: Audit }> {
  const workingCopy = await checkoutAt(directory);
  return { name: workingCopy.projectId, audit: await runAudit([workingCopy], {}, run) };
}

async function auditExternal({ external, config }: { external: string; config: string }, run: AuditRun): Promise<{ name: string; audit: ExternalAudit }> {
  const { directory, covers } = await sourceNamed(external, config);
  // By their real paths, so that a link can't list a checkout twice.
  const projects = await Promise.all(covers.map(async (path) => checkoutAt(await realpath(path))));
  projectNames(projects.map(({ path }) => path));
  return { name: external, audit: await withExternalDocs(external, directory, isolation(run.readDeny).readDenied, (docs) => auditExternalDocs(docs, projects, run)) };
}

async function sourceNamed(name: string, config: string): Promise<ExternalDocsSource> {
  const sources = parseExternalDocs(await readFile(config, "utf8"), config);
  const source = sources.find((entry) => entry.name === name);
  if (source === undefined) throw new Error(`${config} has no externalDocs called '${name}'; it has ${sources.map((entry) => `'${entry.name}'`).join(", ")}`);
  return source;
}

/** Audits the documentation in the first directory; the agent can read the others too. */
async function runAudit(workingCopies: readonly [WorkingCopy, ...WorkingCopy[]], input: object, run: AuditRun): Promise<Audit> {
  const { agent } = run;
  const audit = await runSkill<object, Audit>(
    {
      entrypoints: ["verify-docs"],
      supportSkills: [],
      skillLoader: new SkillLoader({ skillsDirs: [SKILLS_DIR] }),
      runnerFor: () => agent,
      validator: new SchemaValidator(),
      logger: new ConsoleLogger({ minLevel: "warn", stream: run.stderr }),
      usageRecorder: run.report.usageRecorder,
    },
    {
      entrypoint: "verify-docs",
      input,
      workingCopies,
      codingAgent: agent.codingAgent,
      access: "read-only",
      model: run.model,
      ...(run.effort !== undefined ? { effort: run.effort } : {}),
    },
  );
  if (!audit.codeFound && audit.findings.length > 0) throw new Error("the agent reported findings but said there was no code to check against");
  return audit;
}

/** Audits pages published outside the repositories against the `projects` they describe. */
export async function auditExternalDocs(docs: ExternalDocs, projects: ReadonlyArray<WorkingCopy>, run: AuditRun): Promise<ExternalAudit> {
  const names = projectNames(projects.map(({ path }) => path));
  const input = { projects: projects.map(({ path }, i) => ({ name: names[i], directory: path })) };
  // The pages first: they are what's audited, and no project comes before another.
  const audit = await runAudit([docs.workingCopy, ...projects], input, run);
  const paths = docs.pages.map(({ file }) => file);
  const pageOf = entryPage(paths);
  const elsewhere = audit.findings.filter(({ location }) => pageOf(location) === undefined);
  const complete = {
    ...audit,
    // The agent's own summary can repeat what's left out.
    ...(elsewhere.length === 0 ? {} : { summary: `Corrections to these pages: ${audit.findings.length - elsewhere.length}. Left out, about something else: ${elsewhere.length}; the agent's own summary too, since it can be about those.` }),
    findings: audit.findings.filter((finding) => !elsewhere.includes(finding)),
    notChecked: [
      ...audit.notChecked,
      ...docs.skipped,
      ...unmentioned(paths, audit).map((page) => `${page}: the agent didn't say whether it checked it`),
      ...elsewhere.map(({ location, claim }) => `${location}: not one of these pages, so what the agent says of it is left out: ${claim}`),
    ],
  };
  return {
    ...withAddresses(complete, docs.pages),
    docs: { name: docs.name, ...docs.origin },
    projects: projects.map(({ branch, headSha }, i) => ({ name: names[i]!, branch, commit: headSha })),
  };
}

/**
 * The audit with each page that has an address named by it instead of by its path, in the texts that are about a page: the
 * locations and the lists. Elsewhere, the same path can be a project's file.
 */
function withAddresses(audit: Audit, pages: ReadonlyArray<Page>): Audit {
  const addresses = new Map(pages.flatMap(({ file, address }) => (address === undefined ? [] : [[file, address] as const])));
  if (addresses.size === 0) return audit;
  // Also those without an address: one path can start with another.
  const files = pages.map(({ file }) => file);
  const pageOf = entryPage(files);
  const page = new RegExp(pagePattern(files));
  const located = (text: string): string => (pageOf(text) === undefined ? text : text.replace(page, (written: string, path: string, line = "", heading = "") => {
    const address = addresses.get(path);
    if (address === undefined) return written;
    // Apart: appended, a heading would read as the address of a section, and the site's can be another.
    return [address, ...(line === "" ? [] : [`(line ${line} of the export)`]), ...(heading === "" ? [] : [heading])].join(" ");
  }));
  return {
    ...audit,
    audited: audit.audited.map(located),
    notChecked: audit.notChecked.map(located),
    leftOut: audit.leftOut.map(located),
    findings: audit.findings.map((finding) => ({ ...finding, location: located(finding.location) })),
  };
}

/**
 * Matches the path of any of `pages`, the line after it (`:12`) and the heading (`#port`), its three groups. Nothing
 * says where a heading ends, and it can name another page, so it takes the rest of the line. Without one, the path has to be a whole word, quotes and punctuation around it aside: a name that only starts or ends
 * like a page's, such as a project's file or `Setup.md—old.md`, is another file's.
 */
function pagePattern(pages: ReadonlyArray<string>): string {
  const paths = pages.toSorted((a, b) => b.length - a.length).map((path) => path.replace(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`)).join("|");
  return `(?<![^\\s"'\`*(<[])(${paths})(?::(\\d+(?:[:-]\\d+)*))?(?:(#[^\\n]*)|(?=["'\`*)>\\],;:.!?…]*(?:$|\\s)))`;
}

/** Reads which of `pages` a location, or an entry of the agent's lists, is about: it starts with its path, maybe as a list item or quoted. */
function entryPage(pages: ReadonlyArray<string>): (entry: string) => string | undefined {
  const start = new RegExp(`^\\s*?(?:(?:[-+*•]|\\d+[.)])\\s+)??(?:\\[[ xX]\\]\\s+)??["'\`*(<[]*?${pagePattern(pages)}`);
  return (entry) => start.exec(entry)?.[1];
}

/** The pages without an entry of their own. */
function unmentioned(pages: ReadonlyArray<string>, audit: Audit): ReadonlyArray<string> {
  const mentioned = new Set([...audit.audited, ...audit.notChecked, ...audit.leftOut].map(entryPage(pages)));
  return pages.filter((page) => !mentioned.has(page));
}

function parseOptions(argv: ReadonlyArray<string>): Options {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      json: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      effort: { type: "string" },
      external: { type: "string" },
      config: { type: "string" },
      "read-deny": { type: "string", multiple: true, default: [] },
    },
    allowPositionals: true,
  });
  const { external, config, "read-deny": readDeny } = values;
  if (positionals.length > (external === undefined ? 1 : 0) || (config !== undefined && external === undefined)) throw new Error(USAGE);
  const directory = resolve(positionals[0] ?? ".");
  // With several checkouts, a relative path wouldn't say which one it's in.
  if (external !== undefined && !readDeny.every((path) => isAbsolute(path))) throw new Error("with --external, --read-deny takes absolute paths");
  return {
    target: external === undefined ? { directory } : { external, config: resolve(config ?? defaultConfigPath()) },
    json: values.json,
    model: values.model,
    readDeny: readDeny.map((path) => resolve(directory, path)),
    ...(values.effort !== undefined ? { effort: values.effort } : {}),
  };
}

function write(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((done, reject) => {
    // Without a listener, a reader that closes early (`document-it | head`) would crash the process.
    stream.once("error", reject);
    stream.write(text, (err) => {
      if (err) return reject(err);
      stream.removeListener("error", reject);
      done();
    });
  });
}

async function checkoutAt(directory: string): Promise<WorkingCopy> {
  const env = { ...process.env, ...await noOtherRepository() };
  const { stdout } = await promisify(execFile)("git", ["-C", directory, "rev-parse", "HEAD", "--abbrev-ref", "HEAD"], { env });
  const [headSha, branch] = stdout.trim().split("\n") as [string, string];
  return { projectId: basename(directory), path: directory, branch, headSha };
}

/** Claude Code with only its read tools: it can't write files, run commands or reach the web. */
export function claudeRunner(readDeny: ReadonlyArray<string>): CodingAgentRunner {
  return new ClaudeCodeRunner(claudeCodeRunnerOptions(isolation(readDeny), "restricted", { timeoutMs: TIMEOUT_MS }));
}

/** What the agent may not read: `readDeny` and the usual places for credentials. */
function isolation(readDeny: ReadonlyArray<string>): IsolationPolicy {
  return isolationPolicy({
    readDeny,
    // The policy asks for these, but a run without commands never uses them.
    commandPath: [],
    releaseAgeDays: 7,
    releaseAgeExclude: [],
    buildCacheRoot: join(tmpdir(), "document-it-cache"),
  });
}
