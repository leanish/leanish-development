/**
 * A tool's own configuration, `~/.config/leanish/<tool>/agent.yaml` by
 * default. What's about the repository (release age, trusted packages,
 * registries) comes from the repository's `.github/supply-chain.json`
 * instead; this file says where the tool works and how:
 *
 *   repos:                       # each an explicit opt-in
 *     - repo: leanish/sqs-codec
 *       branch: main             # optional: the default branch otherwise
 *   agent:
 *     codingAgent: codex         # or claude-code
 *     model: sol                 # a model the coding agent accepts (claude-code: e.g. claude-haiku-5-5)
 *     effort: medium             # every agent call, majors included
 *   secrets:                     # optional macOS Keychain service overrides
 *     write: leanish-secure-it-write       # default: leanish-<tool>-write
 *     read: leanish-secure-it-read         # default: leanish-<tool>-read
 *     signing: leanish-secure-it-signing   # default: leanish-<tool>-signing; read only when records are signed
 *   records: signed              # default; or trusted-editors: nothing signed, whoever can edit the tool's PRs is trusted
 *   commitIdentity: { name: leanish, email: 5417585+leanish@users.noreply.github.com }
 *   dirs: { state: ~/.local/share/leanish/secure-it, cache: ~/.cache/leanish/secure-it }  # optional
 *   readDeny: [~/dev/private]    # optional: paths the agent's commands can't read
 *   modelPrices: ~/.config/leanish/model-prices.json   # optional
 *   maxNewMajorsPerRun: 3        # bump-it only: new major PRs one run may open
 *
 * Unknown fields fail, so a typo can't turn something off.
 */
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { parse } from "yaml";

import type { GitIdentity } from "@leanish/agent-runtime/isolation";
import { assertRepoSourceId } from "@leanish/agent-runtime/types/repo-source";

import type { ToolName } from "./own-pr.ts";
import { RECORD_MODES, type RecordMode } from "./record-signature.ts";

export interface ToolRepo {
  /** `owner/repo`. */
  readonly repo: string;
  /** The branch to work on; undefined: the repository's default branch. */
  readonly branch: string | undefined;
}

/** The coding agents whose runners can edit a working copy. */
export const CODING_AGENTS = ["codex", "claude-code"] as const;
export type CodingAgent = (typeof CODING_AGENTS)[number];

export interface ToolConfig {
  readonly tool: ToolName;
  readonly repos: ReadonlyArray<ToolRepo>;
  readonly agent: { readonly codingAgent: CodingAgent; readonly model: string; readonly effort: string };
  /** Resolved Keychain service names: per-tool defaults with optional per-field overrides. */
  readonly secrets: { readonly write: string; readonly read: string; readonly signing: string };
  /**
   * How the records the tool keeps in GitHub are trusted (record-signature.ts): `signed` with the key in
   * `secrets.signing`, or `trusted-editors`, where the key is never read.
   */
  readonly records: RecordMode;
  readonly commitIdentity: GitIdentity;
  readonly dirs: { readonly state: string; readonly cache: string };
  readonly readDeny: ReadonlyArray<string>;
  readonly modelPrices: string | undefined;
  /** bump-it: how many new major PRs one run may open (updating an open one is never capped). */
  readonly maxNewMajorsPerRun: number | undefined;
}

/** New major PRs one bump-it run may open when its config doesn't say. */
export const DEFAULT_MAX_NEW_MAJORS_PER_RUN = 3;

export function defaultConfigPath(tool: ToolName, home = homedir()): string {
  return join(home, ".config", "leanish", tool, "agent.yaml");
}

/** Parses and validates `text` (the YAML of `where`) for `tool`. */
export function parseToolConfig(tool: ToolName, text: string, where: string, home = homedir()): ToolConfig {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    throw new Error(`${where} isn't YAML: ${(err as Error).message}`);
  }
  const root = object(raw, where, ["repos", "agent", "secrets", "records", "commitIdentity", "dirs", "readDeny", "modelPrices", "maxNewMajorsPerRun"]);
  const path = (value: unknown, field: string): string => {
    const text = string(value, `${where}: ${field}`);
    const expanded = text === "~" ? home : text.startsWith("~/") ? join(home, text.slice(2)) : text;
    if (!isAbsolute(expanded)) throw new Error(`${where}: ${field} must be an absolute path (or start with ~/); got '${text}'`);
    return expanded;
  };

  const repos = list(root["repos"], `${where}: repos`).map((entry, i) => {
    const item = object(entry, `${where}: repos[${i}]`, ["repo", "branch"]);
    const repo = string(item["repo"], `${where}: repos[${i}].repo`);
    assertRepoSourceId(repo);
    return { repo, branch: item["branch"] === undefined ? undefined : string(item["branch"], `${where}: repos[${i}].branch`) };
  });
  if (repos.length === 0) throw new Error(`${where}: repos lists no repository; each one is an explicit opt-in`);
  const duplicate = repos.find((entry, i) => repos.findIndex((other) => other.repo.toLowerCase() === entry.repo.toLowerCase()) !== i);
  if (duplicate !== undefined) throw new Error(`${where}: repos lists ${duplicate.repo} twice`);

  const agent = object(root["agent"], `${where}: agent`, ["codingAgent", "model", "effort"]);
  const codingAgent = string(agent["codingAgent"], `${where}: agent.codingAgent`);
  if (!(CODING_AGENTS as ReadonlyArray<string>).includes(codingAgent)) {
    throw new Error(`${where}: agent.codingAgent must be one of ${CODING_AGENTS.join(", ")}; got '${codingAgent}'`);
  }
  const secrets = root["secrets"] === undefined ? {} : object(root["secrets"], `${where}: secrets`, ["write", "read", "signing"]);
  const write = secrets["write"] === undefined ? `leanish-${tool}-write` : string(secrets["write"], `${where}: secrets.write`);
  const read = secrets["read"] === undefined ? `leanish-${tool}-read` : string(secrets["read"], `${where}: secrets.read`);
  if (write === read) throw new Error(`${where}: secrets.write and secrets.read must be different items: the agent only gets the read-only one`);
  const signing = secrets["signing"] === undefined ? `leanish-${tool}-signing` : string(secrets["signing"], `${where}: secrets.signing`);
  // Never inferred from a missing key: a key that can't be read stops a signed tool, it doesn't turn signing off.
  const records = root["records"] === undefined ? "signed" : string(root["records"], `${where}: records`);
  if (!(RECORD_MODES as ReadonlyArray<string>).includes(records)) throw new Error(`${where}: records must be one of ${RECORD_MODES.join(", ")}; got '${records}'`);
  // Without signed records the item is never read, so its name can't clash with anything.
  if (records === "signed" && (signing === write || signing === read)) throw new Error(`${where}: secrets.signing must be its own item, not a token's`);
  const identity = object(root["commitIdentity"], `${where}: commitIdentity`, ["name", "email"]);
  const dirs = root["dirs"] === undefined ? {} : object(root["dirs"], `${where}: dirs`, ["state", "cache"]);

  const maxNewMajorsPerRun = root["maxNewMajorsPerRun"];
  if (maxNewMajorsPerRun !== undefined && tool !== "bump-it") throw new Error(`${where}: maxNewMajorsPerRun is bump-it's`);
  if (maxNewMajorsPerRun !== undefined && !isNonNegativeInteger(maxNewMajorsPerRun)) throw new Error(`${where}: maxNewMajorsPerRun must be a non-negative integer`);

  return {
    tool,
    repos,
    agent: {
      codingAgent: codingAgent as CodingAgent,
      model: string(agent["model"], `${where}: agent.model`),
      effort: string(agent["effort"], `${where}: agent.effort`),
    },
    secrets: { write, read, signing },
    records: records as RecordMode,
    commitIdentity: {
      name: string(identity["name"], `${where}: commitIdentity.name`),
      email: string(identity["email"], `${where}: commitIdentity.email`),
    },
    dirs: {
      state: dirs["state"] === undefined ? join(home, ".local", "share", "leanish", tool) : path(dirs["state"], "dirs.state"),
      cache: dirs["cache"] === undefined ? join(home, ".cache", "leanish", tool) : path(dirs["cache"], "dirs.cache"),
    },
    readDeny: root["readDeny"] === undefined ? [] : list(root["readDeny"], `${where}: readDeny`).map((entry, i) => path(entry, `readDeny[${i}]`)),
    modelPrices: root["modelPrices"] === undefined ? undefined : path(root["modelPrices"], "modelPrices"),
    maxNewMajorsPerRun: tool === "bump-it" ? (maxNewMajorsPerRun ?? DEFAULT_MAX_NEW_MAJORS_PER_RUN) : undefined,
  };
}

/** The configured entry for `repo`; a repository the config doesn't list is refused (it never opted in). */
export function repoOf(config: ToolConfig, repo: string): ToolRepo {
  const found = config.repos.find((entry) => entry.repo.toLowerCase() === repo.toLowerCase());
  if (found === undefined) throw new Error(`${repo} isn't in ${config.tool}'s repos: each repository opts in explicitly`);
  return found;
}

function object(value: unknown, where: string, allowed: ReadonlyArray<string>): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${where} must be a mapping`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw new Error(`${where}: unknown field(s): ${unknown.join(", ")}`);
  return value as Record<string, unknown>;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be a list`);
  return value;
}

function string(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} must be a non-empty string`);
  return value;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
