/**
 * GitHub Actions as an ecosystem: every `uses:` in the repository's workflows
 * (`.github/workflows/*.yml`), its composite actions (`.github/actions/**`
 * and any local `./` or `$/` action a workflow uses) and a root `action.yml`.
 *
 * Files are parsed as YAML (comments kept, so `uses: owner/repo@<sha> #
 * v7.0.1` gives the version), every `uses:` key in the document counts, and a
 * file that doesn't parse fails the run. Local uses are followed: to the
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
}

export interface ActionsInventory {
  readonly uses: ReadonlyArray<ActionUse>;
  /** `docker://` uses: no advisory source covers them. */
  readonly docker: ReadonlyArray<string>;
  /** Every workflow and action file read, even one without any `uses:`. */
  readonly files: ReadonlyArray<string>;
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

/** A `uses:` of the same repository: `job` when a job has it, which calls a reusable workflow; a step runs an action. */
interface LocalUse {
  readonly value: string;
  readonly job: boolean;
}

/**
 * The `uses:` of one workflow or action file, one per occurrence: YAML aliases are followed wherever they appear
 * (a step and its alias are two uses), keeping the anchor's comment.
 */
export function parseUses(text: string, file: string): { uses: ActionUse[]; local: LocalUse[]; docker: string[] } {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error(`${file} isn't valid YAML: ${doc.errors[0]!.message}`);
  const uses: ActionUse[] = [];
  const local: LocalUse[] = [];
  const docker: string[] = [];
  let nodes = 0;
  const resolve = (node: unknown): unknown => (isAlias(node) ? node.resolve(doc) : node);
  // `ancestors` only stops cycles: an alias reached again elsewhere is another occurrence. `place` is where GitHub runs
  // a `uses:`: a job (`jobs.<id>`) or a step (`steps[]`, a composite action's too); its `uses:` must be an action.
  // Elsewhere (`env`, an input) a key named `uses` is counted when it reads as an action, and otherwise left alone. A `$/`
  // path is left alone there: it would fail the run when it isn't an action.
  // Kept as is on purpose: docs/simplification-candidates.md#reviewed-and-kept-2026-10-16.
  const walk = (start: unknown, ancestors: ReadonlySet<unknown> = new Set(), place: "jobs" | "steps" | "job" | "step" | "other" = "other"): void => {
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
          if (place === "job" || place === "step") {
            if (!isScalar(value) || typeof value.value !== "string") throw new Error(`${file}: a \`uses:\` isn't a string`);
            record(value.value.trim(), comment?.trim() || undefined, place === "job");
          } else if (isScalar(value) && typeof value.value === "string" && readsAsAction(value.value.trim())) {
            record(value.value.trim(), comment?.trim() || undefined, false);
          }
        }
        walk(pair.value, inside, place === "jobs" ? "job" : key === "jobs" ? "jobs" : key === "steps" ? "steps" : "other");
      }
    } else if (isSeq(node)) {
      for (const item of node.items) walk(item, inside, place === "steps" ? "step" : "other");
    }
  };
  const record = (value: string, comment: string | undefined, job: boolean) => {
    if (isLocal(value)) local.push({ value, job });
    else if (value.startsWith("docker://")) docker.push(`${value} (${file})`);
    else {
      const match = remoteAction(value);
      if (match === undefined) throw new Error(`${file}: can't read \`uses: ${value}\``);
      uses.push({ name: `${match[1]}/${match[2]}`.toLowerCase(), path: match[3]?.slice(1), ref: match[4]!, comment, file });
    }
  };
  walk(doc.contents);
  return { uses, local, docker };
}

/** Whether a value outside a job or step reads as an action reference, so counting it errs toward checking more. */
function readsAsAction(value: string): boolean {
  return value.startsWith("./") || value.startsWith("docker://") || remoteAction(value) !== undefined;
}

/** A path in the same repository. GitHub reads `$/` from the repository and commit of the file that has it, which here is the tree itself, so it takes no `@ref`. */
function isLocal(value: string): boolean {
  return value.startsWith("./") || (value.startsWith("$/") && !value.startsWith("$//") && !value.includes("@") && !["", "."].includes(posix.normalize(value.slice(2)).replace(/\/$/, "")));
}

/**
 * Every `uses:` in the tree's workflows and actions, local actions followed. One that isn't there is a gap for `./`,
 * which a job can make before it's used. `$/` names a file of this very commit, so it fails, as it does behind a
 * symbolic link, which a commit's tree doesn't follow and GitHub does; `missingAreGaps` is for a base, which a PR may
 * be repairing.
 */
export async function readActionsInventory(tree: Tree, { missingAreGaps = false }: { readonly missingAreGaps?: boolean } = {}): Promise<ActionsInventory> {
  // `missing`: what to say when none of `files` exists (only for files a `uses:` points at). `committed`: a `$/` path's.
  const queue: Array<{ files: string[]; missing: string | undefined; committed?: boolean }> = [
    ...(await tree.list(".github/workflows")).filter((path) => LOCAL_WORKFLOW.test(path)).map((file) => ({ files: [file], missing: undefined })),
    ...(await tree.list(".github/actions")).filter((path) => /\/action\.ya?ml$/.test(path)).map((file) => ({ files: [file], missing: undefined })),
    { files: ["action.yml", "action.yaml"], missing: undefined },
  ];
  const seen = new Set<string>();
  const unlinked = new Set<string>();
  const uses: ActionUse[] = [];
  const docker: string[] = [];
  const files: string[] = [];
  const gaps: string[] = [];
  while (queue.length > 0) {
    const { files: candidates, missing, committed } = queue.shift()!;
    let found = false;
    let linked: string | undefined;
    for (const file of candidates) {
      // Before `seen`: the file may have been read on its own, or for a `./`, which accept a link.
      let text: string | undefined;
      if (committed === true && !unlinked.has(file)) {
        text = await tree.read(file, { links: false });
        if (text === undefined && await tree.read(file) !== undefined) {
          linked = `GitHub Actions file ${file}, which a \`$/\` path names, is spelled differently or behind a symbolic link, so what it uses isn't read`;
          break;
        }
        unlinked.add(file);
      }
      if (seen.has(file)) {
        found = true;
        continue;
      }
      text ??= await tree.read(file);
      if (text === undefined) continue;
      seen.add(file);
      found = true;
      files.push(file);
      const parsed = parseUses(text, file);
      uses.push(...parsed.uses);
      docker.push(...parsed.docker);
      for (const { value: local, job } of parsed.local) {
        // `(?<!\/)`: starting only at the run's first slash, a long run isn't rescanned from each slash.
        const path = posix.normalize(local.replace(/^\$\//, "./").replace(/(?<!\/)\/+$/, ""));
        // A working tree would read it from outside the checkout, a commit can't: refused before any read, the same on both.
        if (path === ".." || path.startsWith("../")) throw new Error(`${file}: \`uses: ${local}\` points outside the repository`);
        const committed = local.startsWith("$/");
        const isWorkflow = LOCAL_WORKFLOW.test(path);
        const action = [posix.join(path, "action.yml"), posix.join(path, "action.yaml")];
        queue.push(
          // `$/` is held to what GitHub runs there; `./` goes by its name, which a step's action can share with a workflow.
          (committed ? job : isWorkflow)
            ? { committed, files: !isWorkflow ? [] : job ? [path] : [path, ...action], missing: `GitHub Actions local workflow ${local} (${file}) doesn't exist, so what it uses isn't read` }
            : { committed, files: action, missing: `GitHub Actions local action ${local} (${file}) has no action.yml, so what it uses isn't read` },
        );
      }
    }
    const problem = linked ?? (found ? undefined : missing);
    if (problem === undefined) continue;
    if (committed === true && !missingAreGaps) throw new Error(problem);
    gaps.push(problem);
  }
  return { uses, docker, files, gaps };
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
