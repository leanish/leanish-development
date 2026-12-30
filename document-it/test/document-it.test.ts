import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { text } from "node:stream/consumers";

import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeCodingAgentRunner } from "@leanish/agent-runtime/skill/fake-runner";

import { documentIt } from "../src/document-it.ts";
import type { Audit } from "../src/report.ts";
import { exportWith, put, wikiWith } from "./fixtures.ts";

const AUDIT: Audit = {
  summary: "Checked README.md.",
  codeFound: true,
  audited: ["README.md"],
  notChecked: [],
  leftOut: ["AGENTS.md"],
  findings: [{ type: "stale", impact: "unsafe", location: "README.md#retries", claim: "It retries 5 times.", correction: "It retries 3 times.", evidence: "src/client.ts#RETRIES is 3", confidence: 0.9 }],
};

/** An answer about the pages of an export. */
const PAGES_AUDIT: Audit = { ...AUDIT, audited: ["Home.md"], leftOut: [], findings: AUDIT.findings.map((finding) => ({ ...finding, location: "Home.md#retries" })) };

const fenced = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const tempDir = () => mkdtempSync(join(tmpdir(), "document-it-"));

function checkout(): string {
  const directory = tempDir();
  const git = (...args: string[]) => execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "start");
  return directory;
}

const head = (directory: string) => execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

/** Runs the command against an agent that answers `answer`. */
async function run(argv: ReadonlyArray<string>, answer: unknown = AUDIT) {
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
  afterEach(() => vi.unstubAllEnvs());

  it("prints the audit as Markdown and ends with the run report, drift or not", async () => {
    const directory = checkout();
    const { exitCode, stdout, final, agent } = await run([directory]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`# Documentation audit: ${basename(directory)}`);
    expect(stdout).toContain("It retries 3 times.");
    expect(final).toMatchObject({ msg: "run finished", tool: "document-it", status: "ok", result: { findings: 1 } });
    expect(agent.invocations[0]).toMatchObject({ access: "read-only", workingCopies: [{ path: directory, branch: "main" }] });
  });

  it("prints the skill's answer as is with --json", async () => {
    const { stdout } = await run([checkout(), "--json"]);
    expect(JSON.parse(stdout)).toEqual(AUDIT);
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
    const { exitCode, stdout, final } = await run([checkout()], { ...AUDIT, codeFound: false });
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(final).toMatchObject({ status: "error", error: expect.stringContaining("no code") });
  });

  it("counts nothing as audited without code to compare it with", async () => {
    const { exitCode, stdout } = await run([checkout()], { ...AUDIT, codeFound: false, findings: [] });
    expect(exitCode).toBe(0);
    expect(stdout).not.toContain("Checked README.md");
    expect(stdout).toContain("**Summary:** Nothing was checked: there is no code to compare the documentation with.\n");
    expect(stdout).toContain("**Audited:** nothing\n");
    expect(stdout).toContain("**Not checked:** README.md: there was no code to compare it with\n");
    expect(stdout).toContain("Nothing was checked: there is no code here to compare the documentation with.");
  });

  it("reports a failure when the output can't be written", async () => {
    const closed = new Writable({ write: (_chunk, _encoding, done) => done(new Error("EPIPE")) });
    const agent = new FakeCodingAgentRunner("claude-code", [{ entrypoint: "verify-docs", respond: () => ({ responseText: fenced(AUDIT) }) }]);
    const stderr = new PassThrough();
    expect(await documentIt([checkout()], { stdout: closed, stderr, runner: () => agent })).toBe(1);
    stderr.end();
    expect(await text(stderr)).toContain("EPIPE");
  });

  it("audits the directory it's given when the environment names another repository", async () => {
    const directory = checkout();
    const commit = head(directory);
    mkdirSync(join(directory, "package"));
    const other = checkout();
    execFileSync("git", ["-C", other, "checkout", "-q", "-b", "elsewhere"]);
    for (const gitDir of [".git", join(other, ".git")]) {
      vi.stubEnv("GIT_DIR", gitDir);
      const { exitCode, agent } = await run([join(directory, "package")]);
      expect(exitCode).toBe(0);
      expect(agent.invocations[0]).toMatchObject({ workingCopies: [{ branch: "main", headSha: commit }] });
    }
  });

  it("starts no agent outside a git checkout", async () => {
    const { exitCode, final, agent } = await run([tempDir()]);
    expect(exitCode).toBe(1);
    expect(final["error"]).toContain("not a git repository");
    expect(agent.invocations).toEqual([]);
  });

  it.each([[["a", "b"]], [["--unknown"]], [["a", "--external", "docs"]], [["--config", "agent.yaml"]], [["--external", "docs", "--read-deny", "b"]]])("rejects %j as wrong usage", async (argv) => {
    const { exitCode, agent } = await run(argv);
    expect(exitCode).toBe(64);
    expect(agent.invocations).toEqual([]);
  });
});

describe("documentIt --external", () => {
  afterEach(() => vi.unstubAllEnvs());

  function config(covers: ReadonlyArray<string>, name = "widget-docs", directory = exportWith({ "Home.md": "It retries 5 times.", "Setup.md": "x" })): string {
    const entry = { name, directory, covers };
    return put(join(tempDir(), "agent.yaml"), JSON.stringify({ externalDocs: [entry] }));
  }

  it("audits an export against every checkout it covers, and says which versions they were", async () => {
    const projects = [checkout(), checkout()].map((path) => realpathSync(path));
    const args = ["--external", "widget-docs", "--config", config(projects), "--read-deny", "/a"];
    const { exitCode, stdout, final, agent, denied } = await run(args, PAGES_AUDIT);
    expect(exitCode).toBe(0);
    expect(agent.invocations[0]?.workingCopies.slice(1).map(({ path }) => path)).toEqual(projects);
    expect(denied).toEqual([["/a"]]);
    expect(final).toMatchObject({ status: "ok", external: "widget-docs", result: { findings: 1 } });
    const [first, second] = projects.map((path) => `${basename(path)} (main, ${head(path).slice(0, 7)})`);
    expect(stdout).toContain(`# Documentation audit: widget-docs\n`);
    expect(stdout).toContain(`**Compared with the files in:** ${first}; ${second}\n`);
    expect(stdout).toContain("**Not checked:** Setup.md: the agent didn't say whether it checked it\n");

    const { stdout: json } = await run([...args, "--json"], PAGES_AUDIT);
    expect(JSON.parse(json)).toMatchObject({ projects: projects.map((path) => ({ name: basename(path), branch: "main", commit: head(path) })) });
  });

  it("takes an export beside a checkout whose name it starts with", async () => {
    const project = checkout();
    const directory = `${project}-docs`;
    renameSync(exportWith({ "Home.md": "x" }), directory);
    expect((await run(["--external", "widget-docs", "--config", config([project], "widget-docs", directory)], PAGES_AUDIT)).exitCode).toBe(0);
  });

  it("gives the agent no copy of a page that --read-deny covers", async () => {
    const directory = exportWith({ "Home.md": "x", "Private.md": "x" });
    const { stdout } = await run(["--external", "widget-docs", "--config", config([checkout()], "widget-docs", directory), "--read-deny", join(directory, "Private.md")], PAGES_AUDIT);
    expect(stdout).toContain("**Not checked:** Private.md: in a place the agent may not read\n");
  });

  it("gives the agent no copy of a page in a place that is denied by default", async () => {
    const directory = exportWith({ "Home.md": "x", "login/auth.md": "x" });
    const home = tempDir();
    symlinkSync(join(directory, "login"), join(home, ".claude-work"));
    vi.stubEnv("HOME", home);
    const { stdout } = await run(["--external", "widget-docs", "--config", config([checkout()], "widget-docs", directory)], PAGES_AUDIT);
    expect(stdout).toContain("**Not checked:** login/auth.md: in a place the agent may not read\n");
  });

  it.each([
    ["the configuration doesn't exist", () => join(tempDir(), "agent.yaml"), "agent.yaml"],
    ["no source has the name", () => config([checkout()], "gadget-docs"), "it has 'gadget-docs'"],
    ["a checkout doesn't exist", () => config([checkout(), "/none/widget"]), "/none/widget"],
    ["a covered directory isn't in a checkout", () => config([tempDir()]), "not a git repository"],
    ["a link lists a checkout twice", () => {
      const directory = checkout();
      const link = join(tempDir(), "link");
      symlinkSync(directory, link);
      return config([directory, link]);
    }, "twice"],
    ["the export is inside a checkout it covers", () => {
      const project = checkout();
      renameSync(exportWith({ "Home.md": "x" }), join(project, "docs-export"));
      return config([checkout(), project], "widget-docs", join(project, "docs-export"));
    }, "one of the projects it covers"],
    ["a link leads to an export inside a checkout it covers", () => {
      const project = checkout();
      renameSync(exportWith({ "Home.md": "x" }), join(project, "docs-export"));
      const link = join(tempDir(), "export");
      symlinkSync(join(project, "docs-export"), link);
      return config([project], "widget-docs", link);
    }, "one of the projects it covers"],
    ["the export is the checkout it covers", () => {
      const project = checkout();
      return config([project], "widget-docs", project);
    }, "one of the projects it covers"],
    ["a covered project isn't there", () => config([checkout(), "/nowhere/widget"]), "widget-docs: can't open /nowhere/widget, one of the projects it covers"],
    ["a covered path is Git's own data", () => config([join(checkout(), ".git")]), "has Git's own data and no files of the project; give its checkout"],
    ["a covered path is a bare repository", () => config([wikiWith({ "Home.md": "x" })]), "has Git's own data and no files of the project; give its checkout"],
    ["the export isn't finished", () => config([checkout()], "widget-docs", tempDir()), "isn't a finished export"],
  ])("starts no agent when %s", async (_, configPath, error) => {
    const { exitCode, final, agent } = await run(["--external", "widget-docs", "--config", configPath()]);
    expect(exitCode).toBe(1);
    expect(final["error"]).toContain(error);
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
    writeFileSync(answer, `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: fenced(AUDIT) })}\n`);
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
