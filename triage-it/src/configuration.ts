import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { SchemaValidator } from "@leanish/agent-runtime/skill/validator";
import { parse } from "yaml";

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["publishIn"],
  properties: { publishIn: { type: "array", items: { type: "string", pattern: "^[\\w-]+/[\\w.-]+$" } } },
};

export function configurationFile(home: string): string {
  return join(home, ".config", "leanish", "triage-it", "agent.yaml");
}

/** Throws unless the user's configuration lists `repository` as one where triage-it may publish. */
export async function assertPublishable(repository: string, home: string): Promise<void> {
  const file = configurationFile(home);
  const content = await readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return "publishIn: []";
    throw err;
  });
  let configuration: { readonly publishIn: ReadonlyArray<string> };
  try {
    configuration = parse(content) as typeof configuration;
  } catch (err) {
    throw new Error(`${file} isn't YAML: ${(err as Error).message}`, { cause: err });
  }
  const errors = new SchemaValidator().validate(SCHEMA, configuration);
  if (errors.length > 0) throw new Error(`${file} isn't valid: ${errors.map(({ pointer, message }) => `${pointer} ${message}`.trim()).join("; ")}`);
  if (!configuration.publishIn.some((name) => name.toLowerCase() === repository.toLowerCase())) throw new Error(`to publish in ${repository}, add it to "publishIn" in ${file}`);
}
