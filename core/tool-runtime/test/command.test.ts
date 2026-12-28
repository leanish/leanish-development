import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CodingAgentExitError } from "@leanish/agent-runtime/errors";
import { FakeCodingAgentRunner } from "@leanish/agent-runtime/skill/fake-runner";
import type { SkillInvocation } from "@leanish/agent-runtime/skill/runner";
import { InMemoryWorkspace } from "@leanish/agent-runtime/working-copy/in-memory-workspace";
import { ensurePrivateDir, type Machine, runToolCommand, type ToolHandlers, type ToolRunContext } from "../src/command.ts";

const CONFIG = `
repos:
  - repo: leanish/widget
agent: { codingAgent: codex, model: sol, effort: medium }
secrets: { write: tool-write, read: tool-read, signing: tool-signing }
commitIdentity: { name: leanish, email: 5417585+leanish@users.noreply.github.com }
dirs: { state: /tmp/tool-state, cache: /tmp/tool-cache }
`;

const SKILL = `---
name: fix
inputSchema:
  type: object
  properties:
    package: { type: string }
outputSchema:
  type: object
  required: [summary]
  properties:
    summary: { type: string }
---

# fix
`;

let skillsDir: string;

beforeAll(async () => {
  // The commands build the real isolation, which resolves the Codex login; an empty CODEX_HOME keeps them off the
  // machine's own, which may be unreadable (as in a coding agent's sandbox). The signal test's child inherits it.
  vi.stubEnv("CODEX_HOME", await mkdtemp(join(tmpdir(), "tool-codex-home-")));
  // It also lists the home, for other logins.
  vi.stubEnv("HOME", await mkdtemp(join(tmpdir(), "tool-home-")));
  skillsDir = await mkdtemp(join(tmpdir(), "tool-skills-"));
  await mkdir(join(skillsDir, "fix"), { recursive: true });
  await writeFile(join(skillsDir, "fix", "SKILL.md"), SKILL);
});

afterAll(() => {
  vi.unstubAllEnvs();
});

/** A machine with fakes everywhere; `stderr` collects the log and the final line. */
function machine(overrides: Partial<Machine> & { readonly secretValues?: Record<string, string> } = {}) {
  const stderr = new PassThrough();
  let log = "";
  stderr.on("data", (chunk: Buffer) => {
    log += chunk.toString("utf8");
  });
  const invocations: SkillInvocation[] = [];
  const ensured: string[] = [];
  const runner = new FakeCodingAgentRunner("codex");
  runner.register("fix", (invocation) => {
    invocations.push(invocation);
    return { responseText: '```json\n{"summary": "fixed"}\n```' };
  });
  const secretValues = overrides.secretValues ?? { "tool-write": "write-token", "tool-read": "read-token", "tool-signing": "ab".repeat(32) };
  const requested: string[] = [];
  const fake: Partial<Machine> = {
    assertAgentWorkspace: async () => {},
    secrets: {
      async get(name) {
        const value = secretValues[name];
        if (value === undefined) throw new Error(`no Keychain item for service '${name}'`);
        return value;
      },
    },
    stderr,
    now: () => new Date("2026-10-07T05:00:00Z"),
    readText: async (path) => {
      if (path === "/config/agent.yaml") return CONFIG;
      throw new Error(`ENOENT: ${path}`);
    },
    ensureDir: async (path) => { ensured.push(path); },
    workspace: () => new InMemoryWorkspace(),
    runner: () => runner,
    ...overrides,
    // The write token's login, read once per command; anything else goes to the test's fetch, or answers the default
    // branch.
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      requested.push(`${String(url)} ${JSON.stringify(init?.headers)}`);
      if (String(url) === "https://api.github.com/user") return new Response(JSON.stringify({ login: "tool-login" }), { status: 200 });
      if (overrides.fetch !== undefined) return overrides.fetch(url, init);
      return new Response(JSON.stringify({ default_branch: "trunk" }), { status: 200 });
    }) as typeof globalThis.fetch,
  };
  const finalLine = () => JSON.parse(log.trim().split("\n").filter((line) => line.includes('"run finished"')).at(-1)!) as Record<string, unknown>;
  return { fake, finalLine, invocations, ensured, requested, log: () => log };
}

function handlers(run: (context: ToolRunContext) => Promise<Readonly<Record<string, unknown>>>): ToolHandlers {
  return {
    tool: "secure-it",
    skills: { dirs: [skillsDir], entrypoints: ["fix"], support: [] },
    run,
    review: async () => ({ reviewed: [] }),
  };
}

describe("runToolCommand", () => {
  it("creates a missing cache directory with its parents, private to the user, and leaves an existing one alone", async () => {
    const root = await mkdtemp(join(tmpdir(), "tool-cache-"));
    const cache = join(root, "installations", "acme", "secure-it");
    await ensurePrivateDir(cache);
    expect(statSync(cache).isDirectory()).toBe(true);
    expect(statSync(cache).mode & 0o777).toBe(0o700);
    await mkdir(join(root, "shared"), { mode: 0o755 });
    await ensurePrivateDir(join(root, "shared"));
    expect(statSync(join(root, "shared")).mode & 0o777).toBe(0o755);
  });

  it("fails the run clearly, before any GitHub request, when the cache directory can't be created", async () => {
    const { fake, finalLine, requested } = machine({ ensureDir: async () => { throw new Error("EACCES: permission denied, mkdir '/tmp/tool-cache'"); } });
    const run = vi.fn(async () => ({}));
    expect(await runToolCommand(handlers(run), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(1);
    expect(finalLine()).toMatchObject({ status: "error", error: expect.stringContaining("EACCES") });
    expect(requested).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it("creates the configured cache directory before the tool's work starts, since the sandbox can't create it", async () => {
    const { fake, ensured } = machine();
    const seen: string[][] = [];
    expect(await runToolCommand(handlers(async () => { seen.push([...ensured]); return {}; }), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(0);
    expect(seen).toEqual([["/tmp/tool-cache"]]);
  });

  it.each(["secure-it", "bump-it"] as const)("guards every %s invocation and never starts the agent on a rejected workspace", async (tool) => {
    const inputs: unknown[] = [];
    const restores: unknown[] = [];
    const restoredFile = { path: "package-lock.json", sha256: null, executable: false, index: "" };
    const { fake, invocations, finalLine } = machine({ assertAgentWorkspace: async (_wc, input, restoredFiles) => {
      inputs.push(input);
      restores.push(restoredFiles);
      if (inputs.length === 2) throw new Error("agent workspace has undeclared changes against HEAD: README.md");
    } });
    const run = async (context: ToolRunContext) => {
      await context.agent({ entrypoint: "fix", input: { package: "first" }, restoredFiles: [restoredFile] });
      await context.agent({ entrypoint: "fix", input: { package: "second" } });
      return {};
    };
    expect(await runToolCommand({ ...handlers(run), tool }, ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(1);
    expect(inputs).toEqual([{ package: "first" }, { package: "second" }]);
    expect(restores).toEqual([[restoredFile], undefined]);
    expect(invocations[0]?.renderedArguments).not.toContain("restoredFiles");
    expect(invocations).toHaveLength(1);
    expect(finalLine()).toMatchObject({ error: "agent workspace has undeclared changes against HEAD: README.md" });
  });

  it("doesn't start the agent again after its CLI failed, finishes the other units, and ends in error with their result", async () => {
    let starts = 0;
    const runner = new FakeCodingAgentRunner("codex");
    runner.register("fix", () => {
      starts++;
      throw new CodingAgentExitError("CodexRunner: 'codex' exited with code 1: spend cap reached; stderr tail: long echo", "spend cap reached");
    });
    const { fake, finalLine } = machine({ runner: () => runner });
    const run = async (context: ToolRunContext) => {
      const before = context.agentFailure();
      const units: string[] = [];
      for (const name of ["first", "second"]) {
        await context.agent({ entrypoint: "fix", input: { package: name } }).catch((error: Error) => { units.push(error.message); });
      }
      return { before: before ?? "none", units: [...units, "published without the agent"] };
    };
    expect(await runToolCommand(handlers(run), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(1);
    expect(starts).toBe(1);
    expect(finalLine()).toMatchObject({
      status: "error",
      error: "the coding agent failed: spend cap reached",
      result: { before: "none", units: [
        expect.stringContaining("exited with code 1: spend cap reached"),
        "the coding agent wasn't started again: it already failed in this run (spend cap reached)",
        "published without the agent",
      ] },
    });
  });

  it("recognises the CLI's failure behind an error about the login", async () => {
    const runner = new FakeCodingAgentRunner("codex");
    runner.register("fix", () => {
      throw new Error("CodexRunner: Codex replaced the linked login", { cause: new CodingAgentExitError("exited with code 1", "spend cap reached") });
    });
    const { fake, finalLine } = machine({ runner: () => runner });
    const run = async (context: ToolRunContext) => {
      await context.agent({ entrypoint: "fix", input: { package: "first" } }).catch(() => undefined);
      return {};
    };
    expect(await runToolCommand(handlers(run), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(1);
    expect(finalLine()).toMatchObject({ status: "error", error: "the coding agent failed: spend cap reached" });
  });

  it("goes on using the agent after an answer it refused", async () => {
    let starts = 0;
    const runner = new FakeCodingAgentRunner("codex");
    runner.register("fix", () => ({ responseText: ++starts === 1 ? "no JSON here" : '```json\n{"summary": "fixed"}\n```' }));
    const { fake, finalLine } = machine({ runner: () => runner });
    const run = async (context: ToolRunContext) => {
      await context.agent({ entrypoint: "fix", input: { package: "first" } }).catch(() => undefined);
      return { second: await context.agent({ entrypoint: "fix", input: { package: "second" } }) };
    };
    expect(await runToolCommand(handlers(run), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(0);
    expect(finalLine()).toMatchObject({ status: "ok", result: { second: { summary: "fixed" } } });
  });

  it.each(["secure-it", "bump-it"] as const)("summarizes %s's PR and advisory requests once on success and failure", async (tool) => {
    for (const fail of [false, true]) {
      const { fake, log } = machine({ fetch: async (input) => {
        const body = String(input).endsWith("/repos/leanish/widget") ? { default_branch: "trunk" } : [];
        return new Response(JSON.stringify(body));
      } });
      const run = async (context: ToolRunContext) => {
        await context.github.listOpenPullRequests({ repo: "leanish/widget" });
        await context.fetch("https://api.github.com/repos/source/lib/security-advisories?page=2");
        if (fail) throw new Error("unit failed");
        return {};
      };
      const command = fail ? "review" : "run";
      expect(await runToolCommand({ ...handlers(run), tool, review: run }, [command, "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(fail ? 1 : 0);
      const lines = log().trim().split("\n").map((line) => JSON.parse(line));
      expect(lines.filter((line) => line.msg === "GitHub API requests")).toEqual([expect.objectContaining({
        level: "info", tool, command, repo: "leanish/widget", total: 4,
        byKind: { "GET /repos/{owner}/{repo}": 1, "GET /repos/{owner}/{repo}/pulls": 1, "GET /repos/{owner}/{repo}/security-advisories": 1, "GET /user": 1 },
      })]);
      expect(lines.at(-2)?.msg).toBe("GitHub API requests");
      expect(lines.at(-1)?.msg).toBe("run finished");
      expect(Object.keys(lines.at(-2))).toEqual(["ts", "level", "msg", "tool", "command", "repo", "total", "byKind"]);
      expect(lines.at(-2).ts).toBe(lines.at(-1).ts);
    }
  });

  it.each([undefined, "/config/prices.json"])("prices measured calls using built-in rates or the explicit override %s", async (priceFile) => {
    const tokens = { input: 1_000, cachedInput: 0, cacheWriteInput: 0, output: 100, reasoningOutput: 0, total: 1_100 };
    const configured = { inputPerMTok: 1, cachedInputPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 1, basis: "test", source: "test", asOf: "2026-10-07" };
    const { fake, finalLine } = machine({
      readText: async (path) => path === "/config/agent.yaml"
        ? CONFIG + (priceFile === undefined ? "" : `modelPrices: ${priceFile}\n`)
        : JSON.stringify({ "gpt-6.1-sol": configured }),
      runner: () => ({ codingAgent: "codex", async run(invocation) {
        invocation.onUsage?.({
          codingAgent: "codex", durationMs: 1, synthetic: false, measurement: "complete", tokens,
          models: [{ model: "gpt-6.1-sol", tokens, requests: [{ tokens, exact: true }] }],
          quota: { status: "unavailable" }, gaps: [],
        });
        return { responseText: '```json\n{"summary":"fixed"}\n```' };
      } }),
    });
    await runToolCommand(handlers(async (context) => { await context.agent({ entrypoint: "fix", input: { package: "lib" } }); return {}; }), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake);
    expect(finalLine()).toMatchObject({ totals: { estimatedApiCostUsd: priceFile === undefined ? 0.003 : 0.0011, gaps: [] } });
  });

  it.each(["secure-it", "bump-it"] as const)("uses %s's default Keychain services and gives only the read token to the agent", async (tool) => {
    const defaults = { [`leanish-${tool}-write`]: "write-token", [`leanish-${tool}-read`]: "read-token", [`leanish-${tool}-signing`]: "ab".repeat(32) };
    const { fake, invocations, requested } = machine({
      readText: async () => CONFIG.replace(/^secrets:.*\n/m, ""),
      secretValues: defaults,
    });
    const toolHandlers = {
      ...handlers(async (context) => {
        await context.agent({ entrypoint: "fix", input: { package: "vite" } });
        return {};
      }),
      tool,
    };

    expect(await runToolCommand(toolHandlers, ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(0);
    expect(requested[0]).toContain("Bearer write-token");
    expect(invocations[0]?.env?.["GH_TOKEN"]).toBe("read-token");
    expect(JSON.stringify(invocations[0]?.env)).not.toContain("write-token");
  });

  it.each(["secure-it", "bump-it"] as const)("refuses identical token values in %s's default items", async (tool) => {
    const { fake, finalLine } = machine({
      readText: async () => CONFIG.replace(/^secrets:.*\n/m, ""),
      secretValues: { [`leanish-${tool}-write`]: "same-token", [`leanish-${tool}-read`]: "same-token" },
    });
    let ran = false;
    const toolHandlers = {
      ...handlers(async () => {
        ran = true;
        return {};
      }),
      tool,
    };

    expect(await runToolCommand(toolHandlers, ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(1);
    expect(finalLine()).toMatchObject({ error: expect.stringContaining("hold the same token") });
    expect(ran).toBe(false);
  });

  it("allows both tools to use the same explicit pair of Keychain items", async () => {
    for (const tool of ["secure-it", "bump-it"] as const) {
      const { fake } = machine();
      expect(await runToolCommand({ ...handlers(async () => ({})), tool }, ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(0);
    }
  });

  it.each(["codex", "claude-code"] as const)("builds the %s runner the config names, with the same isolation, and the config's effort", async (agent) => {
    const built: Array<{ codingAgent: string; readDenied: ReadonlyArray<string> | undefined; cache: string | undefined }> = [];
    const efforts: Array<string | undefined> = [];
    const { fake } = machine({
      readText: async (path) => {
        if (path !== "/config/agent.yaml") throw new Error(`ENOENT: ${path}`);
        return CONFIG.replace("codingAgent: codex", `codingAgent: ${agent}`).replace("effort: medium", "effort: high");
      },
      runner: (codingAgent, isolation) => {
        built.push({ codingAgent, readDenied: isolation.readDenied, cache: isolation.buildCacheRoot });
        return { codingAgent, async run(invocation) {
          efforts.push(invocation.effort);
          return { responseText: '```json\n{"summary":"fixed"}\n```' };
        } };
      },
    });
    await runToolCommand(handlers(async (context) => { await context.agent({ entrypoint: "fix", input: { package: "lib" } }); return {}; }), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake);
    expect(built).toEqual([{ codingAgent: agent, readDenied: expect.arrayContaining([expect.stringMatching(/auth\.json$/)]), cache: "/tmp/tool-cache" }]);
    expect(efforts).toEqual(["high"]);
  });

  it("wires a run: default branch, working copy, the agent with the read-only token, and the result in the final line", async () => {
    const { fake, finalLine, invocations, requested } = machine();
    let seen: ToolRunContext | undefined;
    const code = await runToolCommand(
      handlers(async (context) => {
        seen = context;
        const answer = await context.agent<{ package: string }, { summary: string }>({ entrypoint: "fix", input: { package: "vite" } });
        return { pullRequest: "https://github.com/leanish/widget/pull/7", summary: answer.summary };
      }),
      ["run", "leanish/widget", "--config", "/config/agent.yaml"],
      fake,
    );
    expect(code).toBe(0);
    expect(seen?.base).toBe("trunk");
    expect(seen?.releaseAgeDays).toBe(7);
    expect(seen?.releaseAgeExclude).toEqual([]);
    expect(seen?.readToken).toBe("read-token");
    expect(seen?.isolation.env?.["npm_config_min_release_age"]).toBe("7");
    expect(seen?.isolation.env?.["PATH"]).toContain("agent-runtime/guard");
    expect(JSON.stringify({ ...seen, github: undefined, workspace: undefined, agent: undefined })).not.toContain("write-token");
    expect(requested).toEqual([expect.stringContaining("https://api.github.com/user"), expect.stringContaining("https://api.github.com/repos/leanish/widget")]);
    expect(requested[0]).toContain("Bearer write-token");
    expect(invocations[0]).toMatchObject({ access: "write", model: "sol", effort: "medium", env: { GH_TOKEN: "read-token" } });
    expect(JSON.stringify(invocations[0]?.env)).not.toContain("write-token");
    expect(finalLine()).toMatchObject({
      msg: "run finished",
      tool: "secure-it",
      repo: "leanish/widget",
      status: "ok",
      exitCode: 0,
      result: { pullRequest: "https://github.com/leanish/widget/pull/7", summary: "fixed" },
      totals: { skillRuns: 1 },
    });
  });

  it("refuses bad arguments, an unlisted repository and identical tokens, always ending with the final line", async () => {
    const bad = machine();
    expect(await runToolCommand(handlers(async () => ({})), ["fix", "leanish/widget"], bad.fake)).toBe(64);
    expect(bad.finalLine()).toMatchObject({ status: "error", exitCode: 64, error: "usage: secure-it run|review <owner/repo> [--config <agent.yaml>]" });
    expect(bad.log().split("\n").filter((line) => line.includes('"GitHub API requests"')).map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ total: 0, byKind: {} }),
    ]);

    const unlisted = machine();
    expect(await runToolCommand(handlers(async () => ({})), ["run", "leanish/other", "--config", "/config/agent.yaml"], unlisted.fake)).toBe(1);
    expect(unlisted.finalLine()).toMatchObject({ status: "error", repo: "leanish/other", error: expect.stringContaining("opts in explicitly") });

    for (const value of ["short", "AB".repeat(32), "not hexadecimal ".repeat(4)]) {
      const refused = machine({ secretValues: { "tool-write": "write-token", "tool-read": "read-token", "tool-signing": value } });
      expect(await runToolCommand(handlers(async () => ({})), ["run", "leanish/widget", "--config", "/config/agent.yaml"], refused.fake)).toBe(1);
      expect(refused.finalLine()).toMatchObject({ status: "error", error: "the Keychain item 'tool-signing' must hold 64 lowercase hexadecimal characters (openssl rand -hex 32)" });
    }
    const same = machine({ secretValues: { "tool-write": "token", "tool-read": "token" } });
    expect(await runToolCommand(handlers(async () => ({})), ["run", "leanish/widget", "--config", "/config/agent.yaml"], same.fake)).toBe(1);
    expect(same.finalLine()).toMatchObject({ error: expect.stringContaining("hold the same token") });
    expect(same.log()).not.toContain('"token"');
  });

  it("stops a signed tool whose key is missing, rather than trusting editors instead", async () => {
    const missing = machine({ secretValues: { "tool-write": "write-token", "tool-read": "read-token" } });
    let ran = false;
    expect(await runToolCommand(handlers(async () => { ran = true; return {}; }), ["run", "leanish/widget", "--config", "/config/agent.yaml"], missing.fake)).toBe(1);
    expect(missing.finalLine()).toMatchObject({ status: "error", error: "no Keychain item for service 'tool-signing'" });
    expect(ran).toBe(false);
  });

  it("never reads the signing key with trusted-editors, and passes the token's login to the tool", async () => {
    const read: string[] = [];
    const { fake } = machine({
      readText: async () => `${CONFIG}records: trusted-editors\n`,
      secrets: { async get(name) { read.push(name); return name === "tool-write" ? "write-token" : "read-token"; } },
    });
    let seen: ToolRunContext | undefined;
    expect(await runToolCommand(handlers(async (context) => { seen = context; return {}; }), ["run", "leanish/widget", "--config", "/config/agent.yaml"], fake)).toBe(0);
    expect(read).toEqual(["tool-write", "tool-read"]);
    expect(seen?.trust).toEqual({ mode: "trusted-editors" });
    expect(seen?.login).toBe("tool-login");
  });

  it("reports a failing run as an error with its message, and runs review on `review`", async () => {
    const failing = machine();
    expect(
      await runToolCommand(
        handlers(async () => {
          throw new Error("compare failed after the change");
        }),
        ["run", "leanish/widget", "--config", "/config/agent.yaml"],
        failing.fake,
      ),
    ).toBe(1);
    expect(failing.finalLine()).toMatchObject({ status: "error", exitCode: 1, error: "compare failed after the change" });

    const reviewing = machine();
    expect(await runToolCommand(handlers(async () => ({})), ["review", "leanish/widget", "--config", "/config/agent.yaml"], reviewing.fake)).toBe(0);
    expect(reviewing.finalLine()).toMatchObject({ status: "ok", result: { reviewed: [] } });
  });

  it("tells run.sh it reported only once the final line is out, and reports even when the marker can't be written", async () => {
    const marker = join(skillsDir, "marker");
    const reportEnv: NodeJS.ProcessEnv = { TOOL_REPORT_MARKER: marker };
    const tracked = machine({ reportEnv });
    let seenDuringRun: boolean | undefined;
    let inheritedDuringRun: string | undefined;
    const listeners = process.listenerCount("SIGTERM");
    expect(
      await runToolCommand(
        handlers(async () => {
          seenDuringRun = existsSync(marker);
          inheritedDuringRun = reportEnv["TOOL_REPORT_MARKER"];
          return {};
        }),
        ["run", "leanish/widget", "--config", "/config/agent.yaml"],
        tracked.fake,
      ),
    ).toBe(0);
    expect(seenDuringRun).toBe(false);
    expect(inheritedDuringRun).toBeUndefined();
    expect(readFileSync(marker, "utf8")).toBe("reported\n");
    expect(tracked.finalLine()).toMatchObject({ status: "ok" });

    const unwritable = machine({ reportEnv: { TOOL_REPORT_MARKER: join(skillsDir, "no-such-dir", "marker") } });
    expect(await runToolCommand(handlers(async () => ({})), ["run", "leanish/widget", "--config", "/config/agent.yaml"], unwritable.fake)).toBe(0);
    expect(unwritable.finalLine()).toMatchObject({ status: "ok" });
    expect(process.listenerCount("SIGTERM")).toBe(listeners);
  });

  it("writes the final line and then the marker when a signal stops the run", async () => {
    const marker = join(skillsDir, "signal-marker");
    const fixture = fileURLToPath(new URL("./fixtures/command-on-signal.ts", import.meta.url));
    const child = spawn(process.execPath, [fixture, marker], { stdio: ["ignore", "ignore", "pipe"] });
    let log = "";
    const waiting = new Promise<void>((ready) =>
      child.stderr.on("data", (chunk: Buffer) => {
        log += chunk.toString("utf8");
        if (log.includes("waiting to be killed")) ready();
      }),
    );
    const exited = new Promise<NodeJS.Signals | null>((done) => child.on("exit", (_code, signal) => done(signal)));
    await waiting;
    expect(existsSync(marker)).toBe(false);
    child.kill("SIGTERM");
    expect(await exited).toBe("SIGTERM");
    const finals = log.split("\n").filter((line) => line.includes('"run finished"'));
    expect(finals.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({ status: "interrupted", exitCode: 143, tool: "secure-it" })]);
    expect(log.split("\n").filter((line) => line.includes('"GitHub API requests"')).map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ tool: "secure-it", command: "run", total: 2, byKind: { "GET /repos/{owner}/{repo}/security-advisories": 1, "GET /user": 1 } }),
    ]);
    expect(readFileSync(marker, "utf8")).toBe("reported\n");
  }, 20_000);
});
