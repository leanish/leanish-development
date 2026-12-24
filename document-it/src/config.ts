/**
 * document-it's own configuration, `~/.config/leanish/document-it/agent.yaml` by default: the documentation that lives
 * outside the repositories it describes, each source with the local checkouts it covers. Every field is required, and
 * unknown ones fail, so a typo can't leave documentation unchecked.
 */
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { parse } from "yaml";

export interface ExternalDocsSource {
  readonly name: string;
  readonly type: "github-wiki";
  readonly url: string;
  /** Absolute paths. */
  readonly covers: ReadonlyArray<string>;
}

const WIKI_URL = /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/wiki$/;

export function defaultConfigPath(home = homedir()): string {
  return join(home, ".config", "leanish", "document-it", "agent.yaml");
}

/** The sources in `text`, the YAML of `where`. */
export function parseExternalDocs(text: string, where: string, home = homedir()): ReadonlyArray<ExternalDocsSource> {
  let root: unknown;
  try {
    root = parse(text);
  } catch (err) {
    throw new Error(`${where} isn't YAML: ${(err as Error).message}`);
  }
  const { externalDocs } = object(root, where, ["externalDocs"]);
  const sources = list(externalDocs, `${where}: externalDocs`).map((entry, i) => source(entry, `${where}: externalDocs[${i}]`, home));
  const repeated = sources.find(({ name }, i) => sources.findIndex((other) => other.name === name) !== i);
  if (repeated !== undefined) throw new Error(`${where}: externalDocs has '${repeated.name}' twice`);
  return sources;
}

function source(value: unknown, where: string, home: string): ExternalDocsSource {
  // Before the fields, which depend on the type.
  const type = typeof value === "object" && value !== null && "type" in value ? value.type : undefined;
  if (type !== "github-wiki") throw new Error(`${where}: type must be github-wiki, the only one supported; got ${JSON.stringify(type)}`);
  const fields = object(value, where, ["name", "type", "url", "covers"]);
  const url = string(fields["url"], `${where}: url`);
  if (!WIKI_URL.test(url)) throw new Error(`${where}: url must be like https://github.com/owner/repo/wiki`);
  return {
    name: string(fields["name"], `${where}: name`),
    type,
    url,
    covers: list(fields["covers"], `${where}: covers`).map((path, i) => absolute(string(path, `${where}: covers[${i}]`), `${where}: covers[${i}]`, home)),
  };
}

function absolute(path: string, where: string, home: string): string {
  const expanded = path.startsWith("~/") ? join(home, path.slice(2)) : path;
  if (!isAbsolute(expanded)) throw new Error(`${where} must be an absolute path, or start with ~/; got '${path}'`);
  return resolve(expanded);
}

function object(value: unknown, where: string, allowed: ReadonlyArray<string>): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${where} must have ${allowed.join(", ")}`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw new Error(`${where}: unknown field(s): ${unknown.join(", ")}`);
  return value as Record<string, unknown>;
}

function list(value: unknown, where: string): ReadonlyArray<unknown> {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} must be a list with at least one entry`);
  return value;
}

function string(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} must be a non-empty string`);
  return value;
}
