/**
 * Reads one ticket against the code of its project, read-only, and prints what to do with it. The ticket is a GitHub issue,
 * or comes from a JSON file, so that another tracker needs only something that gives a `Ticket`. With `--publish`, once the
 * agent has finished, other code does the one action on the issue that the verdict calls for.
 */
import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { claudeCodeRunnerOptions, isolationPolicy } from "@leanish/agent-runtime/isolation";
import { ConsoleLogger } from "@leanish/agent-runtime/logger/console-logger";
import { type StartedRunReport, startRunReport } from "@leanish/agent-runtime/report/run-report";
import { ClaudeCodeRunner } from "@leanish/agent-runtime/skill/claude-code-runner";
import { runSkill } from "@leanish/agent-runtime/skill/run-skill";
import type { CodingAgentRunner } from "@leanish/agent-runtime/skill/runner";
import { SkillLoader } from "@leanish/agent-runtime/skill/skill-loader";
import { SchemaValidator } from "@leanish/agent-runtime/skill/validator";
import { withTempDir } from "@leanish/tool-runtime/temp-dir";
import { terminal } from "@leanish/tool-runtime/terminal";

import { type Clone, cloneOf } from "./clone.ts";
import { assertPublishable } from "./configuration.ts";
import { ghApi, type GitHubApi, isRepository, type IssueAddress, issueAddress, readIssue } from "./github.ts";
import { ghSend, type GitHubSend, gitHubTracker } from "./github-tracker.ts";
import { decide, type Decision, isSame } from "./proposal.ts";
import { publish } from "./publish.ts";
import { type Answer, assertActionable, markdownReport, type Triage, triageOf } from "./report.ts";
import { type Ticket, ticketFrom, ticketText } from "./ticket.ts";
import { ownVersion, type Version } from "./version.ts";

export const USAGE = "usage: triage-it <owner/repo#number | issue address> | --ticket <file.json> --repo <owner/repo> [--json | --publish] [--model <model>]; --publish needs an issue";

const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url));
// Claude Code's own default can be Haiku, which wasn't enough for document-it.
const DEFAULT_MODEL = "sonnet";
// The runner's own default is made to fit a Lambda function; a large repository needs longer.
const TIMEOUT_MS = 30 * 60 * 1000;
// Far more than the agent gets of one, so that long discussions lose only their oldest comments.
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** What a run touches outside itself; each defaults to the real one, tests replace them. */
export interface Machine {
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  readonly api: GitHubApi;
  readonly clone: (repository: string, directory: string) => Promise<Clone>;
  readonly runner: () => CodingAgentRunner;
  /** What only `--publish` uses. */
  readonly send: GitHubSend;
  readonly version: () => Promise<Version>;
  readonly home: string;
}

interface Options {
  readonly source: IssueAddress | { readonly repository: string; readonly file: string };
  readonly json: boolean;
  readonly publish: boolean;
  readonly model: string;
}

/** Triages the ticket that `argv` names; resolves to the exit code, which is 0 whatever the verdict. */
export async function triageIt(argv: ReadonlyArray<string>, machine: Partial<Machine> = {}): Promise<number> {
  const stdout = terminal(machine.stdout ?? process.stdout);
  const stderr = terminal(machine.stderr ?? process.stderr);
  const { api = ghApi, clone = cloneOf, runner = claudeRunner } = machine;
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

  const { source } = options;
  report.identified({ tool: "triage-it", repo: source.repository, ticket: "file" in source ? source.file : `#${source.number}` });
  try {
    const publication = options.publish && !("file" in source) ? await preparePublication(source, { ...machine, stdout, stderr }) : undefined;
    const ticket = publication !== undefined ? publication.ticket : "file" in source ? await readTicket(source.file) : await readIssue(source, api);
    if (ticket === "secure-it") {
      await write(stderr, "Nothing to triage: secure-it opened this issue and keeps it up to date by itself.\n");
      await report.end({ status: "ok", exitCode: 0, result: { skipped: "secure-it's own issue" } });
      return 0;
    }
    const triage = await triageTicket(ticket, source.repository, { ...options, agent: runner(), clone, report, stderr });
    if (publication !== undefined) {
      const published = await publication.finish(ticket, triage);
      await report.end({ status: "ok", exitCode: 0, result: { verdict: triage.verdict, published } });
      return 0;
    }
    await write(stdout, options.json ? `${JSON.stringify(triage, null, 2)}\n` : markdownReport(triage));
    await report.end({ status: "ok", exitCode: 0, result: { verdict: triage.verdict } });
    return 0;
  } catch (err) {
    return fail(1, err);
  }
}

interface Publication {
  readonly ticket: Ticket | "secure-it";
  /** Prints the report and, if there's something to publish, publishes it. Resolves to what it published, or "nothing". */
  readonly finish: (ticket: Ticket, triage: Triage) => Promise<string>;
}

/** Checks all that publishing needs before the agent spends anything, and keeps the issue as it is before the agent reads it. */
async function preparePublication(address: IssueAddress, machine: Partial<Machine> & Pick<Machine, "stdout" | "stderr">): Promise<Publication> {
  const { stdout, stderr, api = ghApi, send = ghSend, version: versionOf = ownVersion, home = homedir() } = machine;
  await assertPublishable(address.repository, home);
  const version = await versionOf();
  const tracker = gitHubTracker(address, api, send);
  const account = await tracker.account();
  // Both from the same answers of GitHub, so that what the agent reads is what is compared later.
  const once = remembering(api);
  const ticket = await readIssue(address, once);
  const discussion = await gitHubTracker(address, once, send).read();
  // The agent's comments are chosen by how many the issue says it has, and one can arrive before they're read.
  if (ticket !== "secure-it" && ticket.comments.length + (ticket.omittedComments ?? 0) !== discussion.comments.length) throw new Error("the issue changed while it was being read; run it again");
  return {
    ticket,
    finish: async (ticket, triage) => {
      const stop = (nothing: string): Decision => ({ nothing, needsOwner: true });
      // Every comment says what wrote it, and the agent's instructions were read after the version.
      const updated = await versionOf().then(({ commit }) => commit !== version.commit, () => true);
      const now = await tracker.read().catch(async (err: unknown) => {
        // The agent's work is already paid for.
        await write(stdout, markdownReport(triage, "Nothing was published: the issue couldn't be read again, so it may have changed. Run it again, or answer by hand."));
        throw err;
      });
      const changed = !isSame(discussion, now);
      const decision = updated ? stop("triage-it was updated while it was running. Run it again.") : changed ? stop("The issue changed while it was being read. Run it again.") : decide(triage, { discussion, account, version, now: new Date() });
      if ("nothing" in decision) {
        await write(stdout, markdownReport(triage, decision.needsOwner ? decision.nothing : ""));
        await write(stderr, `Nothing was published. ${decision.needsOwner ? "The report starts with what you need to do." : decision.nothing}\n`);
        return "nothing";
      }
      await write(stdout, markdownReport(triage));
      const done = await publish(decision, discussion, account, tracker);
      await write(stderr, `Published in ${ticket.id}: ${done.join(", ")}.\n`);
      return decision.action;
    },
  };
}

function remembering(api: GitHubApi): GitHubApi {
  const answers = new Map<string, Promise<unknown>>();
  return (path) => {
    const answer = answers.get(path) ?? api(path);
    answers.set(path, answer);
    return answer;
  };
}

async function readTicket(file: string): Promise<Ticket> {
  // `end` is included, so a file over the limit gives one byte more than it.
  const content = await buffer(createReadStream(file, { end: MAX_FILE_BYTES }));
  if (content.length > MAX_FILE_BYTES) throw new Error(`${file} is too large: a ticket can have ${MAX_FILE_BYTES} bytes`);
  return ticketFrom(JSON.parse(content.toString("utf8")), file);
}

interface TriageRun extends Pick<Options, "model">, Pick<Machine, "clone" | "stderr"> {
  readonly agent: CodingAgentRunner;
  readonly report: Pick<StartedRunReport, "usageRecorder">;
}

/** Everything the agent can read is in a directory made for this run: a new clone, never a checkout with someone's work in it. */
async function triageTicket(ticket: Ticket, repository: string, run: TriageRun): Promise<Triage> {
  return withTempDir("triage-it", tmpdir(), "triage-it-", async (directory) => {
    const code = await run.clone(repository, join(directory, "repository"));
    const ticketDirectory = join(directory, "ticket");
    const ticketFile = join(ticketDirectory, "ticket.md");
    await mkdir(ticketDirectory);
    await writeFile(ticketFile, ticketText(ticket));

    const { agent } = run;
    const answer = await runSkill<object, Answer>(
      {
        entrypoints: ["triage"],
        supportSkills: [],
        skillLoader: new SkillLoader({ skillsDirs: [SKILLS_DIR] }),
        runnerFor: () => agent,
        validator: new SchemaValidator(),
        logger: new ConsoleLogger({ minLevel: "warn", stream: run.stderr }),
        usageRecorder: run.report.usageRecorder,
      },
      {
        entrypoint: "triage",
        // Only its path: Claude Code would act on some of a ticket's text if it were in the prompt, such as "@" and a file's path.
        input: { ticketFile },
        workingCopies: [code, { projectId: "ticket", path: ticketDirectory, branch: "none", headSha: "none" }],
        codingAgent: agent.codingAgent,
        access: "read-only",
        model: run.model,
      },
    );
    assertActionable(answer);
    return triageOf(ticket, code, answer);
  });
}

function parseOptions(argv: ReadonlyArray<string>): Options {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      ticket: { type: "string" },
      repo: { type: "string" },
      json: { type: "boolean", default: false },
      publish: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
    },
    allowPositionals: true,
  });
  if (values.publish && (values.json || values.ticket !== undefined)) throw new Error(USAGE);
  return {
    source: sourceFrom(positionals, values.ticket, values.repo),
    json: values.json,
    publish: values.publish,
    model: values.model,
  };
}

function sourceFrom(positionals: ReadonlyArray<string>, file: string | undefined, repository: string | undefined): Options["source"] {
  const [issue, ...others] = positionals;
  if (file !== undefined && repository !== undefined && issue === undefined) {
    if (!isRepository(repository)) throw new Error(`'${repository}' isn't a GitHub repository; write it as owner/repo`);
    return { repository, file };
  }
  if (issue === undefined || others.length > 0 || file !== undefined || repository !== undefined) throw new Error(USAGE);
  const address = issueAddress(issue);
  if (address === undefined) throw new Error(`'${issue}' isn't a GitHub issue; write owner/repo#number or its address`);
  return address;
}

function write(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((done, reject) => {
    // Without a listener, a reader that closes early (`triage-it … | head`) would crash the process.
    stream.once("error", reject);
    stream.write(text, (err) => (err ? reject(err) : done()));
  });
}

/** Claude Code with only its read tools: it can't write files, run commands or reach the web. */
export function claudeRunner(): CodingAgentRunner {
  const policy = isolationPolicy({
    readDeny: [],
    // The policy asks for these, but a run without commands never uses them.
    commandPath: [],
    releaseAgeDays: 7,
    releaseAgeExclude: [],
    buildCacheRoot: join(tmpdir(), "triage-it-cache"),
  });
  return new ClaudeCodeRunner(claudeCodeRunnerOptions(policy, "restricted", { timeoutMs: TIMEOUT_MS }));
}
