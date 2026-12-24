/**
 * document-it's own configuration, `~/.config/leanish/document-it/agent.yaml` by default: the documentation that lives
 * outside the repositories it describes, each source with the local checkouts it covers. Every field is required, and
 * unknown ones fail, so a typo can't leave documentation unchecked.
 */
import { homedir } from "node:os";
import { isIP } from "node:net";
import { isAbsolute, join, resolve } from "node:path";

import { parse } from "yaml";

export interface ExternalDocsSource {
  readonly name: string;
  readonly type: keyof typeof TYPES;
  readonly url: string;
  /** Absolute paths. */
  readonly covers: ReadonlyArray<string>;
}

/** Each type of source, with what its `url` must be. */
const TYPES = {
  "github-wiki": { isUrl: (url: string) => /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/wiki$/.test(url), expected: "like https://github.com/owner/repo/wiki" },
  website: { isUrl: isSiteUrl, expected: "like https://docs.example.com/guide/, with a name and without credentials, ? or #" },
};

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
  if (!isType(type)) throw new Error(`${where}: type must be ${Object.keys(TYPES).join(" or ")}; got ${JSON.stringify(type)}`);
  const fields = object(value, where, ["name", "type", "url", "covers"]);
  const url = string(fields["url"], `${where}: url`);
  const { isUrl, expected } = TYPES[type];
  if (!isUrl(url)) throw new Error(`${where}: url must be ${expected}`);
  return {
    name: string(fields["name"], `${where}: name`),
    type,
    url,
    covers: list(fields["covers"], `${where}: covers`).map((path, i) => absolute(string(path, `${where}: covers[${i}]`), `${where}: covers[${i}]`, home)),
  };
}

function isType(value: unknown): value is keyof typeof TYPES {
  return typeof value === "string" && Object.hasOwn(TYPES, value);
}

function isSiteUrl(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const { protocol, hostname, username, password } = new URL(text);
  // An address in place of a name wouldn't go through the check that it's public.
  return protocol === "https:" && username === "" && password === "" && !/[?#]/.test(text) && isIP(hostname.replace(/^\[|\]$/g, "")) === 0;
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
