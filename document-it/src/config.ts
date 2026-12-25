/**
 * document-it's own configuration, `~/.config/leanish/document-it/agent.yaml` by default: the documentation that lives
 * outside the repositories it describes, each with the directory its pages were exported to and the local checkouts it
 * covers. Every field is required, and unknown ones fail, so a typo can't leave documentation unchecked.
 */
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { parse } from "yaml";

import { nonEmptyList, object, string } from "./fields.ts";

export interface ExternalDocsSource {
  readonly name: string;
  /** Where the pages were exported to. Absolute, as `covers`. */
  readonly directory: string;
  readonly covers: ReadonlyArray<string>;
}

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
  const sources = nonEmptyList(externalDocs, `${where}: externalDocs`).map((entry, i) => source(entry, `${where}: externalDocs[${i}]`, home));
  const repeated = sources.find(({ name }, i) => sources.findIndex((other) => other.name === name) !== i);
  if (repeated !== undefined) throw new Error(`${where}: externalDocs has '${repeated.name}' twice`);
  return sources;
}

function source(value: unknown, where: string, home: string): ExternalDocsSource {
  const fields = object(value, where, ["name", "directory", "covers"]);
  return {
    name: string(fields["name"], `${where}: name`),
    directory: absolute(fields["directory"], `${where}: directory`, home),
    covers: nonEmptyList(fields["covers"], `${where}: covers`).map((path, i) => absolute(path, `${where}: covers[${i}]`, home)),
  };
}

function absolute(value: unknown, where: string, home: string): string {
  const path = string(value, where);
  const expanded = path.startsWith("~/") ? join(home, path.slice(2)) : path;
  if (!isAbsolute(expanded)) throw new Error(`${where} must be an absolute path, or start with ~/; got '${path}'`);
  return resolve(expanded);
}
