/** Prepares the npm peer planner on the scanned lockfiles, for the security and the bump planners. */
import { type Config, isTrustedPackage } from "./config.ts";
import { excusesOf } from "./exceptions.ts";
import type { ScanState } from "./gate.ts";
import { IdentityCheck } from "./identity-check.ts";
import { type PeerMove, prepareNpmPeers } from "./npm-peers.ts";
import { NpmRegistry } from "./npm-registry.ts";
import { requiredPeerTargets } from "./npm-required-peers.ts";
import type { PackageVersion } from "./package-version.ts";
import type { Snapshot } from "./snapshot.ts";
import type { Tree } from "./tree.ts";
import { compatibleLine, exceptedGroups, type VersionCatalog } from "./young-fixes.ts";

export async function preparePeers(head: Tree, state: ScanState, registry: NpmRegistry, catalog: VersionCatalog, seeds: ReadonlyArray<PackageVersion>, identity: IdentityCheck, now: Date, security = false) {
  const locks = new Map<string, unknown>();
  for (const lock of state.inventory.npm) {
    const text = await head.read(lock.path);
    if (text === undefined) throw new Error(`${lock.path} disappeared while reading peers`);
    locks.set(lock.path, JSON.parse(text));
  }
  const config = state.settings.config;
  const excuses = excusesOf(state.settings.exceptions, now.toISOString().slice(0, 10));
  return prepareNpmPeers(locks, seeds, {
    ...(security ? { requiredYoung: (_name: string, _from: string, lockfile: string, path: string, anchors: ReadonlyArray<PeerMove>) =>
      forcedPeerVersion(locks, lockfile, path, anchors, registry, config, now),
      excepted: (name: string, version: string, locations: ReadonlyArray<string>, snapshot: Snapshot) =>
        exceptedGroups(snapshot, { ecosystem: "npm", name, version, locations }, [], excuses) } : {}),
    versions: (name) => catalog.versions({ ecosystem: "npm", name }),
    manifest: async (name, version) => (await registry.packument(name)).versions[version],
    published: (name, version) => catalog.published({ ecosystem: "npm", name, version }),
    // A security unit's moves are judged against every copy they replace together, as `withUnitIdentity` judged them;
    // bump planning keeps checking each source version on its own.
    identity: (name, from, to, replaced) => identity.problems({ ecosystem: "npm", name, version: from }, to, security ? replaced : undefined),
    line: (name, version) => compatibleLine(config, { ecosystem: "npm", name }, version),
    isTrusted: (name) => isTrustedPackage(config.trustedPackages, { ecosystem: "npm", name }),
    now,
    releaseAgeDays: config.releaseAgeDays,
  });
}

async function forcedPeerVersion(locks: ReadonlyMap<string, unknown>, lockfile: string, path: string, anchors: ReadonlyArray<PeerMove>, registry: NpmRegistry, config: Config, now: Date): Promise<string | undefined> {
  const lock = locks.get(lockfile) as { packages: Record<string, unknown> };
  const original = lock.packages;
  const chosen = structuredClone(original);
  const dir = lockfile.includes("/") ? lockfile.slice(0, lockfile.lastIndexOf("/")) : "";
  const inLock = (location: string) => dir === "" ? location : location.startsWith(`${dir}/`) ? location.slice(dir.length + 1) : undefined;
  const roots = anchors.flatMap((anchor) => anchor.locations.flatMap((location) => {
    const key = inLock(location);
    const entry = key === undefined ? undefined : chosen[key];
    if (key === undefined || entry === null || typeof entry !== "object") return [];
    chosen[key] = { ...entry, version: anchor.to };
    return [{ name: anchor.name, version: anchor.to, path: key }];
  }));
  for (const root of roots) {
    const required = await requiredPeerTargets(root, original, chosen, registry, config, now, new Set(roots.map((root) => root.path)));
    const target = required.find((target) => target.path === path);
    if (target !== undefined) return target.version;
  }
  return undefined;
}
