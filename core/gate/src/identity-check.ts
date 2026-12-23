/** The npm publisher identity check, made on a move before the change exists. */
import type { Exceptions } from "./exceptions.ts";
import { type NpmLockfile, npmLocation } from "./inventory.ts";
import type { LockedPackage } from "./npm-lock.ts";
import { identityBaseline, NpmRegistry } from "./npm-registry.ts";
import type { PackageVersion } from "./package-version.ts";

/**
 * The npm publisher identity check `compare` runs on a version that replaces
 * others, made before the change exists: in each lockfile that ships `from`
 * from the registry, against the copies there the change replaces with it, as
 * verification reads them (`identityBaseline`), with the same exceptions. No
 * lockfile lends another its copies. By default the change replaces the copies
 * of `from` alone; a planner that knows which copies its unit replaces together
 * names them. Other ecosystems have none.
 */
export class IdentityCheck {
  readonly #registry: NpmRegistry;
  readonly #lockfiles: ReadonlyArray<NpmLockfile>;
  readonly #exceptions: Exceptions;
  readonly #today: string;

  constructor(registry: NpmRegistry, lockfiles: ReadonlyArray<NpmLockfile>, exceptions: Exceptions, today: string) {
    this.#registry = registry;
    this.#lockfiles = lockfiles;
    this.#exceptions = exceptions;
    this.#today = today;
  }

  /** `replaced`: the locations (`npmLocation`) of every copy of the package the unit replaces along with `from`. */
  async problems(from: PackageVersion, to: string, replaced?: ReadonlyArray<string>): Promise<string[]> {
    if (from.ecosystem !== "npm") return [];
    const taken = replaced === undefined ? undefined : new Set(replaced);
    const baselines = this.#lockfiles
      .map((lockfile) => identityBaseline(lockfile.packages.filter((copy) => copy.name === from.name
        && (taken === undefined ? copy.version === from.version : taken.has(npmLocation(lockfile.path, copy.path))))))
      .filter((baseline) => baseline.has(from.version));
    const doc = await this.#registry.packument(from.name);
    const manifest = doc.versions[to] as { dist?: { integrity?: unknown; tarball?: unknown } } | undefined;
    const candidate: LockedPackage = {
      name: from.name,
      version: to,
      path: `node_modules/${from.name}`,
      resolved: typeof manifest?.dist?.tarball === "string" ? manifest.dist.tarball : undefined,
      bundled: false,
      integrity: typeof manifest?.dist?.integrity === "string" ? manifest.dist.integrity : undefined,
    };
    // With no registry copy of `from` there's no baseline to compare, so no break is reported, but the candidate's
    // own provenance is still read and validated: a malformed or mismatched statement fails.
    const problems: string[] = [];
    for (const baseline of baselines.length === 0 ? [new Map<string, string | undefined>()] : baselines) {
      problems.push(...await this.#registry.identityProblems(candidate, baseline, this.#exceptions, this.#today));
    }
    return [...new Set(problems)];
  }
}
