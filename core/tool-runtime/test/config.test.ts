import { describe, expect, it } from "vitest";

import { defaultConfigPath, parseToolConfig, repoOf } from "../src/config.ts";

const HOME = "/Users/dev";
const VALID = `
repos:
  - repo: leanish/sqs-codec
  - repo: acme/widget
    branch: main
agent: { codingAgent: codex, model: sol, effort: medium }
secrets: { write: leanish-secure-it-github, read: leanish-secure-it-github-read }
commitIdentity: { name: leanish, email: 5417585+leanish@users.noreply.github.com }
readDeny: [~/dev/private, /Volumes/vault]
`;

describe("tool config", () => {
  it.each(["secure-it", "bump-it"] as const)("defaults %s's Keychain services, allowing either or both to be overridden", (tool) => {
    const withoutSecrets = VALID.replace(/^secrets:.*\n/m, "");
    const defaults = { write: `leanish-${tool}-write`, read: `leanish-${tool}-read`, signing: `leanish-${tool}-signing` };
    const secretsOf = (text: string) => parseToolConfig(tool, text, "agent.yaml", HOME).secrets;

    expect(secretsOf(withoutSecrets)).toEqual(defaults);
    expect(secretsOf(`${withoutSecrets}secrets: {}\n`)).toEqual(defaults);
    expect(secretsOf(`${withoutSecrets}secrets: { write: shared-write }\n`)).toEqual({ ...defaults, write: "shared-write" });
    expect(secretsOf(`${withoutSecrets}secrets: { read: shared-read }\n`)).toEqual({ ...defaults, read: "shared-read" });
    expect(secretsOf(`${withoutSecrets}secrets: { write: shared-write, read: shared-read }\n`)).toEqual({ ...defaults, write: "shared-write", read: "shared-read" });
    expect(() => secretsOf(`${withoutSecrets}secrets: { write: ${defaults.read} }\n`)).toThrow("must be different items");
    expect(secretsOf(`${withoutSecrets}secrets: { signing: shared-signing }\n`)).toEqual({ ...defaults, signing: "shared-signing" });
    for (const token of [defaults.write, defaults.read]) {
      expect(() => secretsOf(`${withoutSecrets}secrets: { signing: ${token} }\n`)).toThrow("must be its own item");
      expect(() => secretsOf(`${withoutSecrets}secrets: { signing: ${token} }\nrecords: signed\n`)).toThrow("must be its own item");
      // Nothing is signed, so the key is never read: a token's item named like it is no clash.
      expect(secretsOf(`${withoutSecrets}secrets: { signing: ${token} }\nrecords: trusted-editors\n`)).toEqual({ ...defaults, signing: token });
    }
  });

  it.each([
    ["null", "secrets must be a mapping"],
    ["[]", "secrets must be a mapping"],
    ["shared-write", "secrets must be a mapping"],
    ["{ reads: shared-read }", "unknown field(s): reads"],
    ['{ write: "" }', "secrets.write must be a non-empty string"],
    ["{ read: null }", "secrets.read must be a non-empty string"],
    ["{ write: 12 }", "secrets.write must be a non-empty string"],
  ])("rejects invalid secret overrides: %s", (secrets, message) => {
    expect(() => parseToolConfig("secure-it", VALID.replace(/^secrets:.*$/m, `secrets: ${secrets}`), "agent.yaml", HOME)).toThrow(message);
  });

  it("rejects repository-specific secrets", () => {
    const text = VALID.replace("- repo: leanish/sqs-codec", "- repo: leanish/sqs-codec\n    secrets: { write: repo-write, read: repo-read }");
    expect(() => parseToolConfig("secure-it", text, "agent.yaml", HOME)).toThrow("unknown field(s): secrets");
  });

  it("reads the repos, agent, secrets and identity, with defaults under the home and ~ expanded", () => {
    const config = parseToolConfig("secure-it", VALID, "agent.yaml", HOME);
    expect(config).toEqual({
      tool: "secure-it",
      repos: [
        { repo: "leanish/sqs-codec", branch: undefined },
        { repo: "acme/widget", branch: "main" },
      ],
      agent: { codingAgent: "codex", model: "sol", effort: "medium" },
      secrets: { write: "leanish-secure-it-github", read: "leanish-secure-it-github-read", signing: "leanish-secure-it-signing" },
      records: "signed",
      commitIdentity: { name: "leanish", email: "5417585+leanish@users.noreply.github.com" },
      dirs: { state: "/Users/dev/.local/share/leanish/secure-it", cache: "/Users/dev/.cache/leanish/secure-it" },
      readDeny: ["/Users/dev/dev/private", "/Volumes/vault"],
      modelPrices: undefined,
      maxNewMajorsPerRun: undefined,
    });
    expect(defaultConfigPath("bump-it", HOME)).toBe("/Users/dev/.config/leanish/bump-it/agent.yaml");
    expect(repoOf(config, "Leanish/SQS-codec").repo).toBe("leanish/sqs-codec");
    expect(() => repoOf(config, "leanish/java-conventions")).toThrow("opts in explicitly");
  });

  it("accepts Claude Code as the coding agent", () => {
    const text = VALID.replace("codingAgent: codex, model: sol", "codingAgent: claude-code, model: claude-haiku-5-5").replace("effort: medium", "effort: high");
    expect(parseToolConfig("bump-it", text, "agent.yaml", HOME).agent).toEqual({ codingAgent: "claude-code", model: "claude-haiku-5-5", effort: "high" });
  });

  it("signs records unless the config chooses trusted-editors explicitly", () => {
    expect(parseToolConfig("secure-it", VALID, "agent.yaml", HOME).records).toBe("signed");
    expect(parseToolConfig("secure-it", `${VALID}records: signed\n`, "agent.yaml", HOME).records).toBe("signed");
    expect(parseToolConfig("bump-it", `${VALID}records: trusted-editors\n`, "agent.yaml", HOME).records).toBe("trusted-editors");
    expect(() => parseToolConfig("secure-it", `${VALID}records: unsigned\n`, "agent.yaml", HOME)).toThrow("records must be one of signed, trusted-editors; got 'unsigned'");
    expect(() => parseToolConfig("secure-it", `${VALID}records: ""\n`, "agent.yaml", HOME)).toThrow("records must be a non-empty string");
  });

  it("fails on what would quietly change behaviour", () => {
    const failing: Array<[string, string]> = [
      [VALID.replace("readDeny:", "readDenny:"), "unknown field(s): readDenny"],
      [VALID.replace("leanish/sqs-codec", "../sqs-codec"), "repository id '../sqs-codec' isn't owner/slug"],
      [VALID.replace("acme/widget", "leanish/sqs-codec"), "lists leanish/sqs-codec twice"],
      [VALID.replace("codingAgent: codex", "codingAgent: copilot"), "must be one of codex, claude-code; got 'copilot'"],
      [VALID.replace("read: leanish-secure-it-github-read", "read: leanish-secure-it-github"), "must be different items"],
      [VALID.replace("[~/dev/private, /Volumes/vault]", "[dev/private]"), "readDeny[0] must be an absolute path"],
      [`${VALID}staleScanHours: 36\n`, "unknown field(s): staleScanHours"],
      [VALID.replace(/repos:[\s\S]*?agent:/, "repos: []\nagent:"), "lists no repository"],
      ["repos: [", "isn't YAML"],
    ];
    for (const [text, message] of failing) expect(() => parseToolConfig("secure-it", text, "agent.yaml", HOME)).toThrow(message);
    expect(() => parseToolConfig("secure-it", `${VALID}maxNewMajorsPerRun: 2\n`, "agent.yaml", HOME)).toThrow("maxNewMajorsPerRun is bump-it's");
    expect(() => parseToolConfig("bump-it", `${VALID}maxNewMajorsPerRun: -1\n`, "agent.yaml", HOME)).toThrow("non-negative integer");
    expect(parseToolConfig("bump-it", VALID, "agent.yaml", HOME).maxNewMajorsPerRun).toBe(3);
    expect(parseToolConfig("bump-it", `${VALID}maxNewMajorsPerRun: 0\n`, "agent.yaml", HOME).maxNewMajorsPerRun).toBe(0);
  });
});
