/**
 * The checks on actions a change adds or changes, and what the advisory scan
 * gets from them:
 *   - a `uses:` that's new or points elsewhere must be pinned to a full
 *     commit SHA whose `# vX.Y.Z` comment names a tag pointing at it;
 *   - its age is its GitHub release's publish time (a tag's own date is
 *     whatever its author wrote), trusted only from an immutable release (a
 *     mutable one's tag can be moved to newer code, which would inherit the
 *     release's age); no immutable release fails, trusted actions aside (they
 *     skip the wait, so they need no release to date them; the pin rules
 *     above still apply);
 *   - unchanged uses that aren't pinned or verified, `docker://` uses and
 *     local actions without metadata are coverage gaps: the PR didn't make
 *     them worse.
 * Each occurrence is judged on its own; each distinct action, ref and
 * named tag is resolved with GitHub once for both sides.
 */
import type { ActionsGitHub } from "./actions-github.ts";
import { type ActionsInventory, type ActionUse, actionUseName, isActionFile, isFullTag, occurrenceKey, type Resolution, resolutionKey, resolveUse } from "./actions-inventory.ts";
import { type Config, isTrustedPackage } from "./config.ts";
import type { Located } from "./findings.ts";
import { mapLimited } from "./http.ts";
import { type PackageName, type PackageVersion, versionKey } from "./package-version.ts";
import type { ChangedVersion } from "./release-age.ts";
import type { VersionCatalog } from "./young-fixes.ts";

/** Resolves every distinct action, ref and named tag across the given inventories, once each. */
export async function resolveUses(
  inventories: ReadonlyArray<ActionsInventory>,
  github: ActionsGitHub,
): Promise<ReadonlyMap<string, Resolution>> {
  const unique = [...new Map(inventories.flatMap((inventory) => inventory.uses).map((use) => [resolutionKey(use), use])).values()];
  const resolved = await mapLimited(unique, 8, (use) => resolveUse(use, github));
  return new Map(unique.map((use, i) => [resolutionKey(use), resolved[i]!]));
}

/** The pinned, verified actions of an inventory, located in the files that use them. */
export function actionsLocated(inventory: ActionsInventory, resolutions: ReadonlyMap<string, Resolution>): Located[] {
  const byVersion = new Map<string, { pkg: PackageVersion; locations: Set<string>; runBy: Set<string>; inAction: boolean }>();
  for (const use of inventory.uses) {
    const resolution = resolutions.get(resolutionKey(use));
    if (resolution?.kind !== "pinned") continue;
    const pkg = actionVersion(use, resolution.version);
    const key = versionKey(pkg);
    const entry = byVersion.get(key) ?? { pkg, locations: new Set(), runBy: new Set(), inAction: false };
    entry.locations.add(use.file);
    if (use.idle !== true) {
      for (const file of [use.file, ...inventory.callers.get(use.file) ?? []]) entry.runBy.add(file);
      entry.inAction ||= isActionFile(use.file);
    }
    byVersion.set(key, entry);
  }
  const possible = [...inventory.possibleCallers ?? []];
  return [...byVersion.values()].map(({ pkg, locations, runBy, inAction }) => ({
    ...pkg, locations: [...locations], runBy: [...runBy], ...(inAction && possible.length > 0 ? { mayBeRunBy: possible } : {}),
  }));
}

function actionVersion(use: ActionUse, version: string): PackageVersion {
  return { ecosystem: "GitHub Actions", name: actionUseName(use), version };
}

export interface ActionChanges {
  readonly problems: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  readonly changes: ReadonlyArray<ChangedVersion>;
}

/**
 * Each `uses:` occurrence is judged on its own: one is new or changed unless
 * base has the same file, action, ref and comment. So removing a comment,
 * repointing a ref, or copying an unpinned ref into another workflow all
 * count as changes.
 */
export async function actionChanges(
  base: ActionsInventory,
  head: ActionsInventory,
  resolutions: ReadonlyMap<string, Resolution>,
  github: ActionsGitHub,
  config: Config,
): Promise<ActionChanges> {
  const count = (uses: ReadonlyArray<ActionUse>) => uses.reduce((map, use) => map.set(occurrenceKey(use), (map.get(occurrenceKey(use)) ?? 0) + 1), new Map<string, number>());
  const before = count(base.uses);
  const after = count(head.uses);
  const problems: string[] = [];
  const gaps: string[] = [...head.gaps, ...head.docker.map((use) => `GitHub Actions ${use}: no advisory source covers container images`)];
  const changes = new Map<string, ChangedVersion>();
  const seen = new Set<string>();
  const headVersions = new Set(
    head.uses.flatMap((use) => {
      const resolution = resolutions.get(resolutionKey(use));
      return resolution?.kind === "pinned" ? [versionKey(actionVersion(use, resolution.version))] : [];
    }),
  );
  for (const use of head.uses) {
    const occurrence = occurrenceKey(use);
    if (seen.has(occurrence)) continue;
    seen.add(occurrence);
    const resolution = resolutions.get(resolutionKey(use))!;
    const label = labelOf(use);
    const changed = after.get(occurrence)! > (before.get(occurrence) ?? 0);
    if (resolution.kind !== "pinned") {
      // An unchanged use is the base's gap, inherited; a new or changed one must resolve.
      if (!changed) gaps.push(gapOf(use, resolution));
      else if (resolution.kind === "unpinned") problems.push(`${label} is new or changed, so it must be pinned to a full commit SHA with a \`# vX.Y.Z\` comment`);
      else problems.push(`${label}: ${resolution.reason}`);
      continue;
    }
    if (!changed) continue;
    const pkg = actionVersion(use, resolution.version);
    const key = versionKey(pkg);
    if (isTrustedPackage(config.trustedPackages, pkg) || changes.has(key)) continue;
    const published = await github.releasePublished(use.name, resolution.version);
    if (published === undefined) {
      problems.push(`${label}: ${use.name} has no immutable GitHub release for ${resolution.version}, so the gate can't trust its age`);
      continue;
    }
    // Versions of this action that base used and head no longer does.
    const replaced = [
      ...new Set(
        base.uses.flatMap((old) => {
          const was = resolutions.get(resolutionKey(old));
          return actionUseName(old) === pkg.name && was?.kind === "pinned" && !headVersions.has(versionKey(actionVersion(old, was.version))) ? [was.version] : [];
        }),
      ),
    ];
    changes.set(key, { pkg, published, replaced });
  }
  return { problems, gaps, changes: [...changes.values()] };
}

/** What a full scan can't tell about a tree's actions: uses not pinned or not verified, container images, missing local actions. */
export function actionGaps(inventory: ActionsInventory, resolutions: ReadonlyMap<string, Resolution>): string[] {
  const gaps = [...inventory.gaps, ...inventory.docker.map((use) => `GitHub Actions ${use}: no advisory source covers container images`)];
  const seen = new Set<string>();
  for (const use of inventory.uses) {
    const occurrence = occurrenceKey(use);
    if (seen.has(occurrence)) continue;
    seen.add(occurrence);
    const resolution = resolutions.get(resolutionKey(use))!;
    if (resolution.kind !== "pinned") gaps.push(gapOf(use, resolution));
  }
  return gaps;
}

/** How problems and gaps name a use: the action, the folder in its repository when it names one, its ref, and the file. */
function labelOf(use: ActionUse): string {
  return `${actionUseName(use)}@${use.ref} (${use.file})`;
}

/** The gap an unpinned or unverified use leaves, worded alike by compare and a full scan. */
function gapOf(use: ActionUse, resolution: Exclude<Resolution, { readonly kind: "pinned" }>): string {
  const why = resolution.kind === "unpinned" ? "not pinned to a commit, so its version (and advisories) can't be told" : resolution.reason;
  return `GitHub Actions ${labelOf(use)}: ${why}`;
}

/** An action's versions are its releases' tags; their dates, the publish times of the immutable ones (see `releasePublished`). */
export class ActionsCatalog implements VersionCatalog {
  private readonly github: ActionsGitHub;

  constructor(github: ActionsGitHub) {
    this.github = github;
  }

  /**
   * Undefined when the repository has more releases than the gate reads: an older fix could hide past them. Only full
   * release tags (`v1.0.1`, not `v1.1`) are versions: a pin's comment can't name another, so one couldn't be landed.
   */
  async versions(pkg: PackageName): Promise<ReadonlyArray<string> | undefined> {
    const releases = await this.github.releasesOf(pkg.name);
    return releases.complete ? [...releases.byTag.keys()].filter(isFullTag) : undefined;
  }

  published(pkg: PackageVersion): Promise<Date | undefined> {
    return this.github.releasePublished(pkg.name, pkg.version);
  }
}
