// Copied from leanish/leanish-development core/runtime/src/logger/redactor.ts at c6282df; see PROVENANCE.md.
/**
 * Substring-replace each known secret value with `<redacted:NAME>`. Used by
 * the runtime to scrub log lines and captured `EntrypointInvocationError`
 * fields before they leave the process (ADR-0004 §Secret redaction).
 *
 * No regex heuristics — exact-string match against the values it's given
 * (for `runSkill`, the call's `credentials.secrets`), so a secret that isn't
 * among them isn't redacted.
 */
export interface SecretEntry {
  /** The env-var name, used to label the redaction placeholder. */
  readonly name: string;
  /** The actual secret bytes/string the runtime loaded. */
  readonly value: string;
}

export class Redactor {
  readonly #entries: ReadonlyArray<SecretEntry>;

  constructor(entries: ReadonlyArray<SecretEntry>) {
    // Sort by descending length so longer matches win when one secret is a
    // substring of another (rare, but predictable).
    this.#entries = [...entries]
      .filter((e) => e.value.length > 0)
      .sort((a, b) => b.value.length - a.value.length);
  }

  /** How long the longest secret is; 0 with none. */
  get longest(): number {
    return this.#entries[0]?.value.length ?? 0;
  }

  /** Where to start a text cut at `index`. */
  cutAfter(text: string, index: number): number {
    return this.#cut(text, index, (at, length) => at + length);
  }

  /** Where to end one. */
  cutBefore(text: string, index: number): number {
    return this.#cut(text, index, (at) => at);
  }

  #cut(text: string, index: number, moved: (at: number, length: number) => number): number {
    let cut = index;
    for (let split = true; split; ) {
      split = false;
      for (const { value } of this.#entries) {
        const from = Math.max(0, cut - value.length + 1);
        const at = text.slice(from, cut + value.length - 1).indexOf(value);
        if (at === -1) continue;
        cut = moved(from + at, value.length);
        split = true;
      }
    }
    return cut;
  }

  redact(text: string): string {
    if (this.#entries.length === 0) return text;
    let out = text;
    for (const entry of this.#entries) {
      if (out.includes(entry.value)) {
        out = out.split(entry.value).join(`<redacted:${entry.name}>`);
      }
    }
    return out;
  }
}

export const NOOP_REDACTOR = new Redactor([]);
