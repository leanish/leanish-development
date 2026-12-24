/** `document-it [directory]`: audits the documentation for a project's users against its code, in a git checkout, read-only, and prints the report. */
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { claudeCodeRunnerOptions, isolationPolicy } from "@leanish/agent-runtime/isolation";
import { ConsoleLogger } from "@leanish/agent-runtime/logger/console-logger";
import { type StartedRunReport, startRunReport } from "@leanish/agent-runtime/report/run-report";
import { ClaudeCodeRunner } from "@leanish/agent-runtime/skill/claude-code-runner";
import { runSkill } from "@leanish/agent-runtime/skill/run-skill";
import type { CodingAgentRunner } from "@leanish/agent-runtime/skill/runner";
import { SkillLoader } from "@leanish/agent-runtime/skill/skill-loader";
import { SchemaValidator } from "@leanish/agent-runtime/skill/validator";
import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";

import type { ExternalDocs } from "./external-docs.ts";
import { projectNames } from "./projects.ts";
import { type Audit, markdownReport } from "./report.ts";

export const USAGE = "usage: document-it [directory] [--json] [--model <model>] [--effort <effort>] [--read-deny <path>]...";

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
  readonly directory: string;
  readonly json: boolean;
  readonly readDeny: ReadonlyArray<string>;
  readonly model: string;
  readonly effort?: string;
}

/** Runs the audit `argv` describes; resolves to the exit code. Finding drift isn't a failure. */
export async function documentIt(argv: ReadonlyArray<string>, machine: Partial<Machine> = {}): Promise<number> {
  const { stdout = process.stdout, stderr = process.stderr, runner = claudeRunner } = machine;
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

  report.identified({ tool: "document-it", directory: options.directory });
  try {
    const workingCopy = await checkoutAt(options.directory);
    const agent = runner(options.readDeny);
    const audit = await runAudit([workingCopy], {}, { ...options, agent, report, stderr });
    await write(stdout, options.json ? `${JSON.stringify(audit, null, 2)}\n` : markdownReport(workingCopy.projectId, audit));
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
export async function auditExternalDocs(docs: ExternalDocs, projects: ReadonlyArray<WorkingCopy>, run: AuditRun): Promise<Audit> {
  const names = projectNames(projects.map(({ path }) => path));
  const input = { projects: projects.map(({ path }, i) => ({ name: names[i], directory: path })) };
  // The pages first: they are what's audited, and no project comes before another.
  const audit = await runAudit([docs.workingCopy, ...projects], input, run);
  return { ...audit, notChecked: [...audit.notChecked, ...docs.skipped, ...unmentioned(docs.pages, audit).map((page) => `${page}: the agent didn't say whether it checked it`)] };
}

/** The pages without an entry of their own. An entry starts with its page's path, and one path can start with another. */
function unmentioned(pages: ReadonlyArray<string>, audit: Audit): ReadonlyArray<string> {
  const longestFirst = pages.toSorted((a, b) => b.length - a.length);
  const mentioned = new Set([...audit.audited, ...audit.notChecked, ...audit.leftOut].map((entry) => longestFirst.find((page) => entry.startsWith(page))));
  return pages.filter((page) => !mentioned.has(page));
}

function parseOptions(argv: ReadonlyArray<string>): Options {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      json: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      effort: { type: "string" },
      "read-deny": { type: "string", multiple: true, default: [] },
    },
    allowPositionals: true,
  });
  if (positionals.length > 1) throw new Error(USAGE);
  const directory = resolve(positionals[0] ?? ".");
  return {
    directory,
    json: values.json,
    model: values.model,
    readDeny: values["read-deny"].map((path) => resolve(directory, path)),
    ...(values.effort !== undefined ? { effort: values.effort } : {}),
  };
}

function write(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((done, reject) => {
    // Without a listener, a reader that closes early (`document-it | head`) would crash the process.
    stream.once("error", reject);
    stream.write(text, (err) => (err ? reject(err) : done()));
  });
}

async function checkoutAt(directory: string): Promise<WorkingCopy> {
  const { stdout } = await promisify(execFile)("git", ["-C", directory, "rev-parse", "HEAD", "--abbrev-ref", "HEAD"]);
  const [headSha, branch] = stdout.trim().split("\n") as [string, string];
  return { projectId: basename(directory), path: directory, branch, headSha };
}

/** Claude Code with only its read tools: it can't write files, run commands or reach the web. */
export function claudeRunner(readDeny: ReadonlyArray<string>): CodingAgentRunner {
  const policy = isolationPolicy({
    readDeny,
    // The policy asks for these, but a run without commands never uses them.
    commandPath: [],
    releaseAgeDays: 7,
    releaseAgeExclude: [],
    buildCacheRoot: join(tmpdir(), "document-it-cache"),
  });
  return new ClaudeCodeRunner(claudeCodeRunnerOptions(policy, "restricted", { timeoutMs: TIMEOUT_MS }));
}
