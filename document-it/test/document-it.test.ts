import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { text } from "node:stream/consumers";

import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeCodingAgentRunner } from "@leanish/agent-runtime/skill/fake-runner";

import { documentIt } from "../src/document-it.ts";
import type { Audit } from "../src/report.ts";

const ANSWER = {
  summary: "Checked README.md.",
  codeFound: true,
  audited: ["README.md"],
  notChecked: [],
  leftOut: ["AGENTS.md"],
  findings: [{ type: "stale", file: "README.md", place: "Retries", claim: "It retries 5 times.", correction: "It retries 3 times.", evidence: "src/client.ts#RETRIES is 3", confidence: 0.9 }],
} satisfies Omit<Audit, "unverifiedQuotes">;

const fenced = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const tempDir = () => mkdtempSync(join(tmpdir(), "document-it-"));

function checkout(): string {
  const directory = tempDir();
  const git = (...args: string[]) => execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q", "-b", "main");
  writeFileSync(join(directory, "README.md"), "It retries 5 times.");
  git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "start");
  return directory;
}

/** Runs the command against an agent that answers `answer`. */
async function run(argv: ReadonlyArray<string>, answer: unknown = ANSWER) {
  const agent = new FakeCodingAgentRunner("claude-code", [{ entrypoint: "verify-docs", respond: () => ({ responseText: fenced(answer) }) }]);
  const denied: string[][] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const exitCode = await documentIt(argv, {
    stdout,
    stderr,
    runner: (readDeny) => {
      denied.push([...readDeny]);
      return agent;
    },
  });
  stderr.end();
  const last = (await text(stderr)).trimEnd().split("\n").at(-1)!;
  return { exitCode, stdout: String(stdout.read() ?? ""), final: JSON.parse(last) as Record<string, unknown>, agent, denied };
}

describe("documentIt", () => {
  it("prints the audit as Markdown and ends with the run report, drift or not", async () => {
    const directory = checkout();
    const { exitCode, stdout, final, agent } = await run([directory]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`# Documentation audit: ${basename(directory)}`);
    expect(stdout).toContain("It retries 3 times.");
    expect(final).toMatchObject({ msg: "run finished", tool: "document-it", status: "ok", result: { findings: 1, unverifiedQuotes: 0 } });
    expect(agent.invocations[0]).toMatchObject({ access: "read-only", workingCopies: [{ path: directory, branch: "main" }] });
  });

  it("prints the skill's answer, with its quotes checked, with --json", async () => {
    const { stdout } = await run([checkout(), "--json"]);
    expect(JSON.parse(stdout)).toEqual({ ...ANSWER, unverifiedQuotes: [] });
  });

  it("sets a finding aside when its document doesn't say what it quotes, in both formats and in the run report", async () => {
    const directory = checkout();
    const madeUp = { ...ANSWER.findings[0], claim: "It retries 7 times." };
    const answer = { ...ANSWER, findings: [...ANSWER.findings, madeUp] };
    const { exitCode, stdout, final } = await run([directory, "--json"], answer);
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ ...ANSWER, unverifiedQuotes: [madeUp] });
    expect(final).toMatchObject({ result: { findings: 1, unverifiedQuotes: 1 } });
    expect((await run([directory], answer)).stdout).toContain("## Unverified quotes");
  });

  it("verifies no quote in the places for credentials that the agent can't read", async () => {
    const directory = checkout();
    mkdirSync(join(directory, ".ssh"));
    writeFileSync(join(directory, ".ssh", "config"), "Host example");
    vi.stubEnv("HOME", directory);
    const { final } = await run([directory], { ...ANSWER, findings: [{ ...ANSWER.findings[0], file: ".ssh/config", claim: "Host example" }] });
    vi.unstubAllEnvs();
    expect(final).toMatchObject({ result: { findings: 0, unverifiedQuotes: 1 } });
  });

  it("passes the model, the effort and every denied path on, relative to the audited directory", async () => {
    const directory = checkout();
    const { agent, denied } = await run([directory, "--model", "m", "--effort", "low", "--read-deny", "/a", "--read-deny", "b"]);
    expect(agent.invocations[0]).toMatchObject({ model: "m", effort: "low" });
    expect(denied).toEqual([["/a", join(directory, "b")]]);
  });

  it("asks for Sonnet when no model is given, instead of leaving it to Claude Code", async () => {
    const { agent } = await run([checkout()]);
    expect(agent.invocations[0]).toMatchObject({ model: "sonnet" });
  });

  it("fails without a report when the answer doesn't match the schema", async () => {
    const { exitCode, stdout, final } = await run([checkout()], { summary: "No findings field." });
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(final).toMatchObject({ status: "error", error: expect.stringContaining("outputSchema") });
  });

  it("fails when the agent reports findings without code to check against", async () => {
    const { exitCode, stdout, final } = await run([checkout()], { ...ANSWER, codeFound: false });
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(final).toMatchObject({ status: "error", error: expect.stringContaining("no code") });
  });

  it("reports a failure when the output can't be written", async () => {
    const closed = new Writable({ write: (_chunk, _encoding, done) => done(new Error("EPIPE")) });
    const agent = new FakeCodingAgentRunner("claude-code", [{ entrypoint: "verify-docs", respond: () => ({ responseText: fenced(ANSWER) }) }]);
    const stderr = new PassThrough();
    expect(await documentIt([checkout()], { stdout: closed, stderr, runner: () => agent })).toBe(1);
    stderr.end();
    expect(await text(stderr)).toContain("EPIPE");
  });

  it("starts no agent outside a git checkout", async () => {
    const { exitCode, final, agent } = await run([tempDir()]);
    expect(exitCode).toBe(1);
    expect(final["error"]).toContain("not a git repository");
    expect(agent.invocations).toEqual([]);
  });

  it.each([[["a", "b"]], [["--unknown"]]])("rejects %j as wrong usage", async (argv) => {
    const { exitCode, agent } = await run(argv);
    expect(exitCode).toBe(64);
    expect(agent.invocations).toEqual([]);
  });
});

describe("the real runner", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives Claude Code only read tools, and denies it the credential paths and --read-deny", async () => {
    const bin = tempDir();
    const home = tempDir();
    mkdirSync(join(home, ".ssh"));
    const record = join(bin, "args");
    const answer = join(bin, "answer");
    writeFileSync(answer, `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: fenced(ANSWER) })}\n`);
    writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${record}"\ncat "${answer}"\n`);
    chmodSync(join(bin, "claude"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env["PATH"]}`);
    vi.stubEnv("HOME", home);

    const exitCode = await documentIt([checkout(), "--read-deny", "/private-notes"], { stdout: new PassThrough(), stderr: new PassThrough() });

    expect(exitCode).toBe(0);
    const args = readFileSync(record, "utf8").split("\n");
    expect(args).toContain("--restricted");
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep,Skill");
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]!) as { permissions: { deny: string[] } };
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Bash", "Edit", "Write", `Read(/${home}/.ssh/**)`, "Read(//private-notes)"]));
  });
});
