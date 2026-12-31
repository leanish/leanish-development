// Copied from leanish/leanish-development core/runtime/src/errors.ts at c6282df; see PROVENANCE.md.
// Local changes: only the base and the entry-point errors every host shares, plus CodingAgentExitError; parameter
// properties written as fields.

/**
 * Common base of the runtime's typed errors, so callers can branch on
 * `instanceof RuntimeError` without listing each subclass. Other failures are
 * plain `Error`s, such as a wrong option or a failed git call. A host's
 * own runtime errors extend this class rather than declaring another base, so
 * there is one `RuntimeError` and `instanceof` holds for them across the
 * package boundary (errors that aren't the runtime's needn't extend it).
 */
export class RuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The coding agent's CLI ended with a failing exit code: no login or quota, say, rather than an answer that was refused. */
export class CodingAgentExitError extends RuntimeError {
  /** Why, as the CLI said it, at most its last 500 UTF-16 code units, since a CLI usually gives the reason last; may be empty. */
  readonly reason: string;

  constructor(message: string, reason: string) {
    super(message);
    // Without the half of a character that the cut can leave first.
    this.reason = reason.slice(-500).replace(/^[\uDC00-\uDFFF]/, "");
  }
}

/**
 * A `SKILL.md` with invalid frontmatter, or an Entry-point Skill with missing
 * or invalid `inputSchema` / `outputSchema`. Thrown when the skill is loaded.
 */
export class EntrypointSchemaError extends RuntimeError {
  readonly entrypoint: string;

  constructor(entrypoint: string, message: string) {
    super(`Entry-point skill '${entrypoint}' schema invalid: ${message}`);
    this.entrypoint = entrypoint;
  }
}

/**
 * A concrete skill call failed the entrypoint contract. Locked reason set.
 */
export class EntrypointInvocationError extends RuntimeError {
  readonly reason: EntrypointInvocationReason;
  readonly entrypoint: string;
  readonly schemaErrors: ReadonlyArray<SchemaErrorItem> | undefined;
  #captured: EntrypointInvocationCapture | undefined;

  constructor(
    reason: EntrypointInvocationReason,
    entrypoint: string,
    message: string,
    schemaErrors?: ReadonlyArray<SchemaErrorItem>,
    captured?: EntrypointInvocationCapture,
  ) {
    super(message);
    this.reason = reason;
    this.entrypoint = entrypoint;
    this.schemaErrors = schemaErrors;
    this.#captured = captured;
  }

  /** Diagnostic capture bag (terminal JSON block, trailing content, stdout/stderr tails). */
  get captured(): EntrypointInvocationCapture | undefined {
    return this.#captured;
  }

  /**
   * Merge a stderr tail into the capture bag after construction. The parse
   * step that throws this error only sees stdout; the skill call merges in the
   * runner's stderr tail here so the class — not an external cast — owns the
   * mutation of its own diagnostic state.
   */
  attachStderrTail(stderrTail: string): void {
    if (stderrTail.length === 0) return;
    this.#captured = { ...(this.#captured ?? {}), stderrTail };
  }
}

export type EntrypointInvocationReason =
  | "entrypoint-not-declared"
  | "write-without-working-copy"
  | "input-validation-fail"
  | "missing-terminal-json-block"
  | "trailing-content-after-final-json"
  | "json-parse-fail"
  | "output-validation-fail";

export interface SchemaErrorItem {
  readonly pointer: string;
  readonly keyword: string;
  readonly message: string;
}

export interface EntrypointInvocationCapture {
  readonly jsonBlock?: string;
  readonly trailingContent?: string;
  readonly stdoutTail?: string;
  readonly stderrTail?: string;
}
