/** Checks for files that people or other programs write: a field that's missing or unknown fails, saying where. */

export function object(value: unknown, where: string, allowed: ReadonlyArray<string>): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${where} must have ${allowed.join(", ")}`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw new Error(`${where}: unknown field(s): ${unknown.join(", ")}`);
  return value as Record<string, unknown>;
}

export function list(value: unknown, where: string): ReadonlyArray<unknown> {
  if (!Array.isArray(value)) throw new Error(`${where} must be a list`);
  return value;
}

export function nonEmptyList(value: unknown, where: string): ReadonlyArray<unknown> {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} must be a list with at least one entry`);
  return value;
}

export function string(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} must be a non-empty string`);
  return value;
}
