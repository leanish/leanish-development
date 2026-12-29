import { describe, expect, it } from "vitest";

import { type CarrierGroup, decideCarrier, replacedLocations, splitBundled } from "../src/carrier-candidates.ts";
import { NpmCatalog } from "../src/catalogs.ts";
import { type Config, parseConfig } from "../src/config.ts";
import type { Finding } from "../src/findings.ts";
import type { NpmLockfile } from "../src/inventory.ts";
import { BundleReader, tarballUrl } from "../src/npm-bundles.ts";
import { lockedPackages } from "../src/npm-lock.ts";
import { NpmRegistry } from "../src/npm-registry.ts";
import { npmPackageUrl } from "../src/npm-url.ts";
import { type PackageVersion, versionKey } from "../src/package-version.ts";
import { type Advisory, Snapshot } from "../src/snapshot.ts";
import { fakeFetch } from "./fake-fetch.ts";
import { archive, manifest, serving } from "./tarballs.ts";

const NOW = new Date("2026-10-10T12:00:00Z");
const OLD = "2026-01-01T00:00:00Z";
const tarball = (name: string, version: string) => `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`;

function carrierArchive(name: string, version: string, bundles: ReadonlyArray<string>) {
  return archive([
    { path: "package/package.json", body: manifest(name, version) },
    ...bundles.map((label) => {
      const [bundled, at] = [label.slice(0, label.lastIndexOf("@")), label.slice(label.lastIndexOf("@") + 1)];
      return { path: `package/node_modules/${bundled}/package.json`, body: manifest(bundled, at) };
    }),
  ]);
}

function lockfile(path: string, entries: Record<string, object>): NpmLockfile {
  return { path, packages: lockedPackages({ lockfileVersion: 3, packages: { "": { name: "app" }, ...entries } }), bundleProblems: [] };
}

function finding(name: string, version: string, advisory: string, locations: string[], extra: Partial<Finding> = {}): Finding {
  return { ecosystem: "npm", name, version, advisory, ids: [advisory], malicious: false, reviewed: true, repositoryOnly: false, repositoryMalware: false, summary: undefined, severity: "HIGH", locations, ...extra };
}

describe("splitting bundled findings off to their carriers", () => {
  const app = lockfile("package-lock.json", {
    "node_modules/carrier": { version: "1.0.0", resolved: tarball("carrier", "1.0.0"), integrity: "sha512-A" },
    "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
    "node_modules/carrier/node_modules/minimatch": { version: "10.2.5", inBundle: true },
    "node_modules/carrier/node_modules/minimatch/node_modules/brace": { version: "5.0.9", inBundle: true },
    "node_modules/brace": { version: "5.0.9", resolved: tarball("brace", "5.0.9"), integrity: "sha512-B" },
  });
  const infra = lockfile("infra/package-lock.json", {
    "node_modules/carrier": { version: "1.0.0", resolved: tarball("carrier", "1.0.0"), integrity: "sha512-A" },
    "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
  });

  it("keeps unbundled copies for an ordinary fix and groups bundled ones by carrier version, nested bundles included", () => {
    const { rest, carriers } = splitBundled([
      finding("brace", "5.0.9", "GHSA-brace", [
        "node_modules/brace", "node_modules/carrier/node_modules/brace", "node_modules/carrier/node_modules/minimatch/node_modules/brace", "infra/node_modules/carrier/node_modules/brace",
      ]),
    ], [app, infra]);
    expect(rest).toEqual([expect.objectContaining({ name: "brace", locations: ["node_modules/brace"] })]);
    expect(carriers).toHaveLength(1);
    const [group] = carriers as [CarrierGroup];
    expect(group).toMatchObject({ name: "carrier", version: "1.0.0", malicious: false });
    expect(group.copies.map(({ lockfile: lock, copy }) => `${lock.path}:${copy.path}`)).toEqual(["package-lock.json:node_modules/carrier", "infra/package-lock.json:node_modules/carrier"]);
    expect([...group.carried.get("brace")!.locations]).toHaveLength(3);
  });

  it("leaves Gradle and Actions findings alone", () => {
    const maven = { ...finding("org:lib", "1.0", "GHSA-x", [":runtimeClasspath"]), ecosystem: "Maven" as const };
    expect(splitBundled([maven], [app])).toEqual({ rest: [maven], carriers: [] });
  });
});

describe("the copies whose code can be another at the same version", () => {
  const app = (carrier: object, nested = "1.0.0") => lockfile("infra/package-lock.json", {
    "node_modules/carrier": { version: "1.0.0", resolved: tarball("carrier", "1.0.0"), integrity: "sha512-A", ...carrier },
    "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
    "node_modules/carrier/node_modules/brace/node_modules/nested": { version: nested, inBundle: true },
    "node_modules/lib": { version: "1.0.0", resolved: tarball("lib", "1.0.0"), integrity: "sha512-B" },
  });
  const carrier = "infra/node_modules/carrier";
  const whole = [carrier, `${carrier}/node_modules/brace`, `${carrier}/node_modules/brace/node_modules/nested`];

  it.each([
    ["another version", { version: "1.1.0", resolved: tarball("carrier", "1.1.0"), integrity: "sha512-C" }],
    ["other bytes", { integrity: "sha512-C" }],
    ["another source", { resolved: "https://npm.acme.dev/carrier.tgz" }],
  ])("are a package with %s and everything it ships", (_, changed) => {
    expect([...replacedLocations([app({})], [app(changed)])]).toEqual(whole);
  });

  it("are none when the archives are the same, and all when base has no such lockfile", () => {
    expect([...replacedLocations([app({})], [app({})])]).toEqual([]);
    expect([...replacedLocations([], [app({})])]).toEqual([...whole, "infra/node_modules/lib"]);
  });
});

describe("deciding a carrier move", () => {
  const releases: Record<string, { published: string; bundles: string[] }> = {
    "1.0.0": { published: OLD, bundles: ["brace@5.0.9"] },
    "1.1.0": { published: "2026-09-01T00:00:00Z", bundles: ["brace@5.0.12"] },
  };
  const archives = Object.fromEntries(Object.entries(releases).map(([version, release]) => [version, carrierArchive("carrier", version, release.bundles)]));
  const registry = new NpmRegistry(fakeFetch({
    "https://registry.npmjs.org/carrier": { body: {
      time: Object.fromEntries(Object.entries(releases).map(([version, release]) => [version, release.published])),
      versions: Object.fromEntries(Object.keys(releases).map((version) => [version, { dist: { integrity: archives[version]!.integrity } }])),
    } },
  }));
  /** `repoOnly` adds, per `name@version`, advisories only the project's repository publishes. */
  const context = (repoOnly: Record<string, string[]> = {}) => ({
    reader: new BundleReader(serving(Object.fromEntries(Object.entries(archives).map(([version, { bytes }]) => [tarball("carrier", version), bytes])))),
    registry, catalog: new NpmCatalog(registry), config: parseConfig({}), now: NOW, excuses: () => false, excusesAge: () => false,
    scan: async (packages: ReadonlyArray<PackageVersion>) => new Snapshot(new Map(packages.map((pkg) => [versionKey(pkg), [
      ...(pkg.name === "brace" && pkg.version === "5.0.9" ? ["GHSA-brace"] : []).map((id): Advisory => ({ id, ids: [id], source: "osv", malicious: false, summary: undefined, severity: undefined })),
      ...(repoOnly[`${pkg.name}@${pkg.version}`] ?? []).map((id): Advisory => ({ id, ids: [id], source: "repository", malicious: false, summary: undefined, severity: undefined })),
    ]])), [], NOW),
  });
  const group = (lockedBundle: string): CarrierGroup => {
    const { carriers } = splitBundled([finding("brace", "5.0.9", "GHSA-brace", ["node_modules/carrier/node_modules/brace"])], [lockfile("package-lock.json", {
      "node_modules/carrier": { version: "1.0.0", resolved: tarball("carrier", "1.0.0"), integrity: archives["1.0.0"]!.integrity },
      "node_modules/carrier/node_modules/brace": { version: lockedBundle, inBundle: true },
    })]);
    return carriers[0]!;
  };

  it("picks the carrier version whose bundle drops the target, and says what it ships", async () => {
    // Identity is judged by the caller, against every copy the unit replaces (`withUnitIdentity` in security-candidates.ts).
    expect(await decideCarrier(group("5.0.9"), [], false, context())).toEqual({
      from: "1.0.0",
      locations: ["node_modules/carrier"],
      carries: [{ name: "brace", from: ["5.0.9"], locations: ["node_modules/carrier/node_modules/brace"], advisories: ["GHSA-brace"], to: ["5.0.12"] }],
      unfixable: [],
      to: { version: "1.1.0", line: "1", aged: true, major: false, blockers: [] },
      problem: undefined,
    });
  });

  it("names in its refusal the versions only unreviewed advisories ruled out", async () => {
    const decision = await decideCarrier(group("5.0.9"), [], false, context({ "brace@5.0.12": ["GHSA-brace-repo"] }));
    expect(decision).toMatchObject({
      to: undefined,
      problem: "no carrier version above 1.0.0 ships a bundle without brace GHSA-brace; advisories no reviewed source corroborates ruled out 1.1.0 (GHSA-brace-repo)",
    });
  });

  it("fixes the carrier's own advisory with a version the exceptions cover, when there's nothing else to move it for", async () => {
    const own = context({ "carrier@1.0.0": ["GHSA-own"], "carrier@1.1.0": ["GHSA-brought"] });
    const excepted = { ...own, excuses: (finding: Finding) => finding.advisory === "GHSA-brought" };
    const alone = { ...group("5.0.9"), carried: new Map() };
    expect(await decideCarrier(alone, ["GHSA-own"], false, own)).toMatchObject({ to: undefined, unfixable: ["GHSA-own"], problem: "no version of carrier fixes GHSA-own" });
    expect(await decideCarrier(alone, ["GHSA-own"], false, excepted)).toMatchObject({ to: { version: "1.1.0" }, unfixable: [], notes: [expect.stringContaining("GHSA-brought")] });
    const bundling = context({ "carrier@1.0.0": ["GHSA-own"], "carrier@1.1.0": ["GHSA-brought"], "brace@5.0.12": ["GHSA-uncovered"] });
    expect(await decideCarrier(alone, ["GHSA-own"], false, { ...bundling, excuses: excepted.excuses })).toMatchObject({
      to: undefined, problem: expect.stringMatching(/^no carrier version above 1\.0\.0 fixes GHSA-own without adding an advisory/),
    });
  });

  it("refuses a lockfile whose bundle isn't what the archive ships", async () => {
    const decision = await decideCarrier(group("5.0.8"), [], false, context());
    expect(decision).toMatchObject({ to: undefined, problem: expect.stringContaining("the lockfile records brace@5.0.8") });
  });
});

describe("deciding a trusted carrier's move", () => {
  // The carrier's fix is two days old: young under the default seven-day wait.
  const TRUSTED = "@trusted/carrier";
  const releases: Record<string, { published: string; bundles: string[] }> = {
    "1.0.0": { published: OLD, bundles: ["brace@5.0.9"] },
    "1.1.0": { published: "2026-10-08T12:00:00Z", bundles: ["brace@5.0.12"] },
  };
  const archives = Object.fromEntries(Object.entries(releases).map(([version, release]) => [version, carrierArchive(TRUSTED, version, release.bundles)]));
  const registry = new NpmRegistry(fakeFetch({
    [npmPackageUrl(TRUSTED)]: { body: {
      time: Object.fromEntries(Object.entries(releases).map(([version, release]) => [version, release.published])),
      versions: Object.fromEntries(Object.keys(releases).map((version) => [version, { dist: { integrity: archives[version]!.integrity } }])),
    } },
  }));
  const context = (config: Config) => ({
    reader: new BundleReader(serving(Object.fromEntries(Object.entries(archives).map(([version, { bytes }]) => [tarballUrl(TRUSTED, version), bytes])))),
    registry, catalog: new NpmCatalog(registry), config, now: NOW, excuses: () => false, excusesAge: () => false,
    scan: async (packages: ReadonlyArray<PackageVersion>) => new Snapshot(new Map(packages.map((pkg) => [versionKey(pkg), (pkg.name === "brace" && pkg.version === "5.0.9" ? ["GHSA-brace"] : [])
      .map((id): Advisory => ({ id, ids: [id], source: "osv", malicious: false, summary: undefined, severity: undefined }))])), [], NOW),
  });
  const { carriers } = splitBundled([finding("brace", "5.0.9", "GHSA-brace", [`node_modules/${TRUSTED}/node_modules/brace`])], [lockfile("package-lock.json", {
    [`node_modules/${TRUSTED}`]: { version: "1.0.0", resolved: tarballUrl(TRUSTED, "1.0.0"), integrity: archives["1.0.0"]!.integrity },
    [`node_modules/${TRUSTED}/node_modules/brace`]: { version: "5.0.9", inBundle: true },
  })]);

  it("plans a young trusted carrier as aged, since the gate never holds a trusted package", async () => {
    const others = await decideCarrier(carriers[0]!, [], false, context(parseConfig({})));
    expect(others.to).toMatchObject({ version: "1.1.0", aged: false });
    const trusted = await decideCarrier(carriers[0]!, [], false, context(parseConfig({ trustedPackages: { npm: { scopes: ["@trusted"] } } })));
    expect(trusted.to).toMatchObject({ version: "1.1.0", aged: true });
  });
});
