/** The floor-removal unit: what can go, proved on the base, and its edit. */
import { createHash } from "node:crypto";
import type { Floor } from "@leanish/gate/floors";
import { pinnedAmong, strictPinNote, strictPins } from "@leanish/gate/gradle";

import { type ComputedRemoval, floorsOf, selectRemovals } from "./floor-removal.ts";
import { planSection } from "./plan-block.ts";
import type { Execution, PlanBase } from "./execution.ts";
import { type Content, type SkillAnswer, skillInput } from "./agent-input.ts";

// Automatic floor removal, kept on purpose: docs/simplification-candidates.md#reviewed-and-kept-2026-10-16.
/**
 * Proves which security floors can go, by probing the base without them (npm on its lockfile and without it, Gradle unlocked). The probe is how
 * secure-it learns what removing them would resolve, so no disposition precedes it: it runs only versions the base's
 * own requirements select. A young one it resolves is a known limit, and the removal it proves still asks before
 * executing (`runRemoval`, review's rebase).
 */
export async function computeRemoval(execution: Execution, base: PlanBase): Promise<ComputedRemoval> {
  const pins = strictPins(base.gradle);
  // A floor declared with strictly(...) is the owner's pin too: it stays, whatever the proof would say.
  const strict = (floor: Floor) => {
    const pinned = floor.ecosystem === "Maven" ? pinnedAmong(pins, floor.package, floor.locations) : [];
    return pinned.length === 0 ? undefined : strictPinNote(floor.package, pinned);
  };
  return selectRemovals(await floorsOf(base.tree), (floors) => execution.deps.floorProbe(execution.context, base.tree, floors, execution.env),
    (text) => createHash("sha256").update(text).digest("hex"), strict);
}

export async function applyRemoval(execution: Execution, removal: ComputedRemoval): Promise<Content> {
  const plan = removal.plan!;
  for (const [path, content] of removal.files) await execution.deps.writeFile(execution.context.workingCopy, path, content);
  const content = { title: "removing redundant security floors", body: planSection(plan), commitMessage: "removing redundant security floors" };
  if (!plan.floorRemoval!.floors.some((floor) => floor.ecosystem === "Maven")) return content;
  const answer = await execution.context.agent<ReturnType<typeof skillInput>, SkillAnswer>({
    entrypoint: "secure-it", input: skillInput(execution.context, plan, [], "apply"),
  });
  if (answer.outcome !== "applied") throw new Error(`the agent couldn't remove the planned Gradle declarations: ${answer.summary}`);
  return content;
}
