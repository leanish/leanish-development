/**
 * GitHub Actions as an ecosystem: every `uses:` in the repository's workflows
 * (`.github/workflows/*.yml`), its composite actions (`.github/actions/**`
 * and any local `./` action a workflow uses) and a root `action.yml`.
 *
 * Files are parsed as YAML (comments kept, so `uses: owner/repo@<sha> #
 * v7.0.1` gives the version), every `uses:` key in the document counts, and a
 * file that doesn't parse fails the run. Local `./` uses are followed: to the
 * workflow file for a reusable workflow (`./.github/workflows/x.yml`), else to
 * the action's `action.yml`; `docker://` uses are coverage gaps.
 *
 * A use resolves to a version when its ref is a full commit SHA and its
 * comment names a tag that points at that commit (checked with GitHub).
 */
import { posix } from "node:path";

import { isAlias, isMap, isScalar, isSeq, parseDocument } from "yaml";

import type { ActionsGitHub } from "./actions-github.ts";
import { normalizeActionName } from "./package-version.ts";
import { isDotSegment } from "./source-repos.ts";
import type { Tree } from "./tree.ts";

export interface ActionUse {
  /** `owner/repo`, lower case. */
  readonly name: string;
  /** What follows `owner/repo` (a subdirectory or a reusable workflow's path), if anything. */
  readonly path: string | undefined;
  readonly ref: string;
  /** The trailing comment, trimmed, if any. */
  readonly comment: string | undefined;
  /** The file it's used in. */
  readonly file: string;
  /** It's only written there, such as in an input: GitHub doesn't run it. */
  readonly idle?: true;
}

export interface ActionsInventory {
  readonly uses: ReadonlyArray<ActionUse>;
  /** `docker://` uses: no advisory source covers them. */
  readonly docker: ReadonlyArray<string>;
  /** Every workflow and action file read, even one without any `uses:`. */
  readonly files: ReadonlyArray<string>;
  /** For each file that others run as a local action or reusable workflow, those others, also through one another. */
  readonly callers: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * What may run any of the action files: each use of a local action that isn't found, as `<value> (<file>)`, and the
   * files that run it. The runner may find one of those read here: a disk that ignores case, `\` on Windows, a link,
   * or a second checkout in a folder.
   */
  readonly possibleCallers?: ReadonlySet<string>;
  /** Local actions a workflow uses that have no `action.yml`, and local reusable workflows that don't exist. */
  readonly gaps: ReadonlyArray<string>;
}

const USES = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(\/[^@\s]+)?@([^@\s]+)$/;

/** A remote action reference; a `.` or `..` owner or repo names none, and would walk every API path the token is sent to. */
function remoteAction(value: string): RegExpExecArray | undefined {
  const match = USES.exec(value);
  return match === null || isDotSegment(match[1]!) || isDotSegment(match[2]!) ? undefined : match;
}

/** The full package name of a parsed action use. */
export function actionUseName(use: Pick<ActionUse, "name" | "path">): string {
  return use.path === undefined ? use.name : `${use.name}/${use.path}`;
}

/** The full package name in a remote `uses:` value, when it names an action. */
export function remoteActionName(value: string): string | undefined {
  const literal = value.trim();
  return remoteAction(literal) === undefined ? undefined : normalizeActionName(literal.slice(0, literal.indexOf("@")));
}
/** A local reusable workflow: GitHub only calls them from `.github/workflows` itself. */
const LOCAL_WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;

/** YAML aliases can nest into exponentially many expansions; no real workflow comes near this. */
const MAX_NODES = 100_000;

/**
 * The `uses:` of one workflow or action file, one per occurrence: YAML aliases are followed wherever they appear
 * (a step and its alias are two uses), keeping the anchor's comment. `called` are the `local` ones that GitHub runs.
 * `runs`: it has the section every action needs. A symbolic link in a commit doesn't: its text is the path it leads to.
 */
export function parseUses(text: string, file: string): { uses: ActionUse[]; local: string[]; called: ReadonlySet<string>; docker: string[]; runs: boolean } {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error(`${file} isn't valid YAML: ${doc.errors[0]!.message}`);
  const uses: ActionUse[] = [];
  const local: string[] = [];
  const called = new Set<string>();
  const docker: string[] = [];
  let nodes = 0;
  const resolve = (node: unknown): unknown => (isAlias(node) ? node.resolve(doc) : node);
  const textOf = (node: unknown): unknown => {
    const scalar = resolve(node);
    return isScalar(scalar) ? scalar.value : undefined;
  };
  const isComposite = (runs: unknown): boolean => isMap(runs) && runs.items.some(({ key, value }) => textOf(key) === "using" && String(textOf(value)).toLowerCase() === "composite");
  // `ancestors` only stops cycles: an alias reached again elsewhere is another occurrence. `place` is where GitHub runs
  // a `uses:`: a job (`jobs.<id>`) or a step (`steps[]`, a composite action's too); its `uses:` must be an action.
  // Elsewhere (`env`, an input) a key named `uses` is counted when it reads as an action, and otherwise left alone.
  // Kept as is on purpose: docs/simplification-candidates.md#reviewed-and-kept-2026-10-16.
  const walk = (start: unknown, ancestors: ReadonlySet<unknown> = new Set(), place: "jobs" | "steps" | "runner" | "other" = "other", spot: Spot = "file"): void => {
    const node = resolve(start);
    if (ancestors.has(node)) return;
    if (++nodes > MAX_NODES) throw new Error(`${file}: too many YAML nodes once aliases are followed`);
    const inside = new Set(ancestors).add(node);
    if (isMap(node)) {
      for (const pair of node.items) {
        // A key can be an alias too (`*k: owner/action@v1` with `k: &k uses`).
        const keyNode = resolve(pair.key);
        const key = isScalar(keyNode) ? keyNode.value : undefined;
        if (key === "uses") {
          const value = resolve(pair.value);
          const comment = (isScalar(pair.value) ? pair.value.comment : undefined) ?? (isAlias(pair.value) ? pair.value.comment : undefined) ?? (isScalar(value) ? value.comment : undefined);
          if (place === "runner") {
            if (!isScalar(value) || typeof value.value !== "string") throw new Error(`${file}: a \`uses:\` isn't a string`);
            record(value.value.trim(), comment?.trim() || undefined, spot === "job" || spot === "step");
          } else if (isScalar(value) && typeof value.value === "string" && readsAsAction(value.value.trim())) {
            record(value.value.trim(), comment?.trim() || undefined, false);
          }
        }
        walk(pair.value, inside, place === "jobs" ? "runner" : key === "jobs" ? "jobs" : key === "steps" ? "steps" : "other", spot === "file" ? sectionOf(key, file, () => isComposite(resolve(pair.value))) : spotAt(spot, key));
      }
    } else if (isSeq(node)) {
      for (const item of node.items) walk(item, inside, place === "steps" ? "runner" : "other", spot === "steps" ? "step" : "data");
    }
  };
  const record = (value: string, comment: string | undefined, runs: boolean) => {
    if (value.startsWith("./")) {
      local.push(value);
      if (runs) called.add(value);
    } else if (value.startsWith("docker://")) docker.push(`${value} (${file})`);
    else {
      const match = remoteAction(value);
      if (match === undefined) throw new Error(`${file}: can't read \`uses: ${value}\``);
      uses.push({ name: `${match[1]}/${match[2]}`.toLowerCase(), path: match[3]?.slice(1), ref: match[4]!, comment, file, ...(runs ? {} : { idle: true }) });
    }
  };
  walk(doc.contents);
  const root = resolve(doc.contents);
  return { uses, local, called, docker, runs: isMap(root) && root.items.some(({ key, value }) => textOf(key) === "runs" && isMap(resolve(value))) };
}

/** Where a node is among those GitHub runs a `uses:` from: `jobs.<id>`, its `steps[]` and an action's `runs.steps[]`. */
type Spot = "file" | "jobs" | "job" | "runs" | "steps" | "step" | "data";

export function isActionFile(file: string): boolean {
  return /^action\.ya?ml$/.test(posix.basename(file)) && !LOCAL_WORKFLOW.test(file);
}

/** What a key at the top of `file` holds: a workflow has jobs, and only a composite action runs its steps. */
function sectionOf(key: unknown, file: string, isComposite: () => boolean): Spot {
  if (!isActionFile(file)) return key === "jobs" ? "jobs" : "data";
  return key === "runs" && isComposite() ? "runs" : "data";
}

function spotAt(spot: Spot, key: unknown): Spot {
  if (spot === "jobs") return "job";
  return (spot === "job" || spot === "runs") && key === "steps" ? "steps" : "data";
}

/** Whether a value outside a job or step reads as an action reference, so counting it errs toward checking more. */
function readsAsAction(value: string): boolean {
  return value.startsWith("./") || value.startsWith("docker://") || remoteAction(value) !== undefined;
}

/** Every `uses:` in the tree's workflows and actions, local actions followed. */
export async function readActionsInventory(tree: Tree): Promise<ActionsInventory> {
  // `missing`: the gap to report when none of `files` exists, and `caller`: who runs them (only for files a `uses:` points at).
  const queue: Array<{ files: string[]; missing: string | undefined; caller?: string | undefined; action?: string }> = [
    ...(await tree.list(".github/workflows")).filter((path) => LOCAL_WORKFLOW.test(path)).map((file) => ({ files: [file], missing: undefined })),
    ...(await tree.list(".github/actions")).filter((path) => /\/action\.ya?ml$/.test(path)).map((file) => ({ files: [file], missing: undefined })),
    { files: ["action.yml", "action.yaml"], missing: undefined },
  ];
  const seen = new Set<string>();
  const uses: ActionUse[] = [];
  const docker: string[] = [];
  const files: string[] = [];
  const gaps: string[] = [];
  const direct = new Map<string, Set<string>>();
  const notFound = new Map<string, string>();
  const withoutRuns = new Set<string>();
  while (queue.length > 0) {
    const { files: candidates, missing, caller, action } = queue.shift()!;
    let found = false;
    let ran: string | undefined;
    for (const file of candidates) {
      const text = seen.has(file) ? undefined : await tree.read(file);
      if (text === undefined && !seen.has(file)) continue;
      // GitHub runs only the first: with both, `action.yaml` is just read.
      if (caller !== undefined && !found) direct.set(file, (direct.get(file) ?? new Set()).add(caller));
      ran ??= file;
      found = true;
      if (text === undefined) continue;
      seen.add(file);
      files.push(file);
      const parsed = parseUses(text, file);
      if (!parsed.runs) withoutRuns.add(file);
      uses.push(...parsed.uses);
      docker.push(...parsed.docker);
      for (const local of parsed.local) {
        // `(?<!\/)`: starting only at the run's first slash, a long run isn't rescanned from each slash.
        const path = posix.normalize(local.replace(/(?<!\/)\/+$/, ""));
        // A working tree would read it from outside the checkout, a commit can't: refused before any read, the same on both.
        if (path === ".." || path.startsWith("../")) throw new Error(`${file}: \`uses: ${local}\` points outside the repository`);
        const caller = parsed.called.has(local) ? file : undefined;
        queue.push(
          LOCAL_WORKFLOW.test(path)
            ? { files: [path], caller, missing: `GitHub Actions local workflow ${local} (${file}) doesn't exist, so what it uses isn't read` }
            : { files: [posix.join(path, "action.yml"), posix.join(path, "action.yaml")], caller, action: local, missing: `GitHub Actions local action ${local} (${file}) has no action.yml, so what it uses isn't read` },
        );
      }
    }
    if (!found && missing !== undefined) gaps.push(missing);
    if (caller !== undefined && action !== undefined && (ran === undefined || withoutRuns.has(ran))) notFound.set(`${action} (${caller})`, caller);
  }
  const callers = new Map([...direct.keys()].map((file) => [file, reaching(file, direct)]));
  const possibleCallers = new Set([...notFound].flatMap(([use, caller]) => [use, caller]));
  for (const caller of new Set(notFound.values())) for (const file of callers.get(caller) ?? []) possibleCallers.add(file);
  return { uses, docker, files, gaps, callers, possibleCallers };
}

/** Every file that runs `file`, directly or through others. */
function reaching(file: string, direct: ReadonlyMap<string, ReadonlySet<string>>): ReadonlySet<string> {
  const callers = new Set(direct.get(file));
  // A set visits what's added while it's walked.
  for (const caller of callers) for (const next of direct.get(caller) ?? []) callers.add(next);
  return callers;
}

export type Resolution =
  | { readonly kind: "pinned"; readonly version: string }
  | { readonly kind: "unpinned" }
  | { readonly kind: "unverified"; readonly reason: string };

const COMMIT = /^[0-9a-f]{40}$/;
/** A full release version (`v7.0.1`): a floating major tag (`v7`) can't name what's pinned. */
const TAG = /^(?:tag=)?(v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/;

/** Whether `tag` names a full release version (`v7.0.1`), the only kind a pin's comment can name. */
export function isFullTag(tag: string): boolean {
  return TAG.test(tag) && !tag.startsWith("tag=");
}

/** The tag a use's comment names, if any. */
export function commentTag(use: Pick<ActionUse, "comment">): string | undefined {
  return use.comment?.split(/\s+/).map((word) => TAG.exec(word)?.[1]).find((word) => word !== undefined);
}

/** Uses that resolve the same way: same action, ref and named tag. Structured, so no field's characters can blur two apart. */
export function resolutionKey(use: ActionUse): string {
  return JSON.stringify([use.name, use.ref, commentTag(use) ?? null]);
}

/**
 * One occurrence: where, what (subdirectory included) and how it's annotated; a changed comment or a new file is a
 * change. Structured, so a ref or comment holding a separator can't pass for another occurrence.
 */
export function occurrenceKey(use: ActionUse): string {
  return JSON.stringify([use.file, use.name, use.path ?? null, use.ref, use.comment ?? null]);
}

/** Whether a use is pinned to a commit whose comment names a tag that GitHub says points at it. */
export async function resolveUse(use: ActionUse, github: ActionsGitHub): Promise<Resolution> {
  if (!COMMIT.test(use.ref)) return { kind: "unpinned" };
  const tag = commentTag(use);
  if (tag === undefined) return { kind: "unverified", reason: "no `# vX.Y.Z` comment names its full version" };
  const commit = await github.tagCommit(use.name, tag);
  if (commit === undefined) return { kind: "unverified", reason: `${use.name} has no tag ${tag}` };
  if (commit !== use.ref) return { kind: "unverified", reason: `tag ${tag} of ${use.name} points at ${commit.slice(0, 12)}, not ${use.ref.slice(0, 12)}` };
  return { kind: "pinned", version: tag };
}
