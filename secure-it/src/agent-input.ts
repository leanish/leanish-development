/** What the agent is asked and answers, and the npm files written before it (or without it, on a clean rebase). */
import type { Tree } from "@leanish/gate/tree";
import type { ToolRunContext } from "@leanish/tool-runtime/command";
import { FLOORS_FILE } from "@leanish/tool-runtime/edit-checks";
import type { FileState } from "@leanish/tool-runtime/git-copies";
import { lockfilesOf } from "@leanish/tool-runtime/inventories";
import { withPlannedDependencyFields } from "@leanish/tool-runtime/npm-file-checks";
import { requireNpmExcludes } from "@leanish/tool-runtime/npm-version";

import { reconcileNpmFloors } from "./npm-floor-history.ts";
import { npmWindowFor } from "./npm-window.ts";
import type { ChangePlan } from "./plan.ts";
import type { Execution } from "./execution.ts";

/** What the agent answers (the skill's output schema). */
export interface SkillAnswer {
  readonly outcome: "applied" | "cannot-apply";
  readonly summary: string;
  readonly publication?: { readonly title: string; readonly body: string; readonly commitMessage: string } | null;
}

interface SkillExtra {
  readonly failingChecks?: ReadonlyArray<string>;
  readonly conflicted?: ReadonlyArray<string>;
  /** Why verification refused the previous attempt at this same plan. */
  readonly rejected?: ReadonlyArray<string>;
}

export function skillInput(context: ToolRunContext, plan: ChangePlan, npmAgeExclusions: ReadonlyArray<string>, mode: "apply" | "adapt" | "resolve", extra: SkillExtra = {}) {
  return {
    repo: context.repo.repo,
    mode,
    today: context.now.toISOString().slice(0, 10),
    moves: plan.moves.map((move) => ({
      ecosystem: move.ecosystem,
      name: move.name,
      from: move.from,
      to: move.to,
      mechanism: move.mechanism,
      locations: [...move.locations],
      advisories: [...move.advisories],
      major: move.major,
      ...(move.commitSha === undefined ? {} : { commitSha: move.commitSha }),
      ...(move.declaredAs === undefined ? {} : { declaredAs: move.declaredAs }),
      ...(move.carries === undefined ? {} : { carries: move.carries.map((carried) => ({ ...carried, from: [...carried.from], to: [...carried.to], locations: [...carried.locations], advisories: [...carried.advisories] })) }),
    })),
    ...(plan.floorRemoval === undefined ? {} : {
      floorRemovals: plan.floorRemoval.floors.filter((floor) => floor.ecosystem === "Maven").map((floor) => ({
        ecosystem: floor.ecosystem, package: floor.package, version: floor.version, declaredIn: floor.declaredIn, locations: floor.locations, advisories: floor.advisories,
      })),
      toolWritten: plan.floorRemoval.files.map((file) => file.path),
    }),
    floorsFile: FLOORS_FILE,
    npmAgeExclusions: [...npmAgeExclusions],
    ...(extra.failingChecks === undefined ? {} : { failingChecks: extra.failingChecks }),
    ...(extra.conflicted === undefined ? {} : { conflicted: [...extra.conflicted] }),
    ...(extra.rejected === undefined ? {} : { rejected: [...extra.rejected] }),
  };
}

/** Every agent mode receives the same explicit npm window, after checking the sandbox's npm. `npmFiles`: what this attempt's verification expects. */
export async function agentInput(
  execution: Execution,
  plan: ChangePlan,
  base: Tree,
  mode: "apply" | "adapt" | "resolve",
  extra: SkillExtra = {},
  restoredFiles?: Map<string, FileState>,
) {
  const { exclude, npmFiles } = await prepareNpmFiles(execution, plan, base, false, restoredFiles);
  return { input: { ...skillInput(execution.context, plan, exclude, mode, extra), toolWritten: [...npmFiles.keys()] }, npmFiles };
}

/** Write the recomputed npm files before either agent work or a clean, model-free rebase verification, which receives them (`npmFiles`). */
export async function prepareNpmFiles(execution: Execution, plan: ChangePlan, base: Tree, reconcileFloors = false, restoredFiles?: Map<string, FileState>) {
  const { context, deps, env } = execution;
  const window = await npmWindowFor(plan, context.releaseAgeDays, context.releaseAgeExclude, context.now, env.fetch, await lockfilesOf(base));
  for (const detail of window.notes) context.logger.warn("secure-it: npm release-age exclusion", { detail });
  if (plan.moves.some((move) => move.ecosystem === "npm")) {
    await requireNpmExcludes((_dir, args) => deps.npm(context, args), context.workingCopy.path, window.exclude, "young security targets or proved requirements, unreadable or young locked base versions, or trusted-package exclusions");
  }
  let npmFiles = await deps.materializeNpm(context, base, plan, window.exclude);
  if (reconcileFloors) npmFiles = reconcileNpmFloors(npmFiles, await deps.trees.working(context.workingCopy).read(FLOORS_FILE));
  for (const [path, text] of npmFiles) {
    let output = text;
    if (path.endsWith("package.json") && plan.moves.some((move) => move.major)) {
      const current = await deps.trees.working(context.workingCopy).read(path);
      if (current !== undefined) output = withPlannedDependencyFields(current, text);
    }
    await deps.writeFile(context.workingCopy, path, output);
    const restored = restoredFiles?.get(path);
    if (restoredFiles !== undefined && restored !== undefined) {
      restoredFiles.set(path, { ...await deps.fileState(context.workingCopy, path), index: restored.index });
    }
  }
  return { exclude: window.exclude, npmFiles };
}

export type Content = NonNullable<SkillAnswer["publication"]>;
