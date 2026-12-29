import { describe, expect, it } from "vitest";

import { carrierFixes, type CarrierSearch, type CarrierServices, chooseCarrier, type CompleteBundle, removedTargets } from "../src/carrier-fixes.ts";
import { parseConfig } from "../src/config.ts";
import type { BundleContents } from "../src/npm-bundles.ts";
import { type PackageVersion, versionKey } from "../src/package-version.ts";
import { type Advisory, Snapshot } from "../src/snapshot.ts";

const NOW = new Date("2026-10-10T12:00:00Z");
const DAY = 86_400_000;

/** `repo:GHSA-x` is GHSA-x as only the project's repository advisories publish it. */
const advisory = (label: string): Advisory => {
  const id = label.replace(/^repo:/, "");
  return { id, ids: [id], source: label.startsWith("repo:") ? "repository" : "osv", malicious: id.startsWith("MAL-"), summary: undefined, severity: undefined };
};

/** `name@version` → advisory ids, for every version any test reads. */
const ADVISORIES: Record<string, string[]> = {
  "brace@5.0.9": ["GHSA-brace"],
  "brace@4.0.0": ["GHSA-brace"],
  "glob@1.0.0": ["GHSA-glob"],
  "evil@1.0.0": ["MAL-evil"],
  "cdk@2.9.0": ["GHSA-cdk-own"],
  "cdk@2.12.0": ["GHSA-cdk-new"],
  "cdk@2.15.0": ["repo:GHSA-cdk-repo"],
  "glob@2.0.0": ["repo:GHSA-glob-repo"],
  "glob@2.0.1": ["GHSA-glob-repo"],
  "fresh@1.0.0": ["repo:GHSA-fresh-repo", "MAL-fresh"],
  "other@1.0.0": ["repo:GHSA-other-repo"],
};

function bundle(...packages: string[]): CompleteBundle {
  return {
    complete: true,
    packages: packages.map((label) => {
      const [path, pkg] = label.includes("=") ? label.split("=") as [string, string] : [`node_modules/${label.slice(0, label.lastIndexOf("@"))}`, label];
      const at = pkg.lastIndexOf("@");
      return {
        path, installedAs: path.slice(path.lastIndexOf("node_modules/") + 13), name: pkg.slice(0, at), version: pkg.slice(at + 1),
        dependencies: {}, optionalDependencies: {}, peerDependencies: {}, peerDependenciesMeta: {}, bundleDependencies: false,
      };
    }),
  };
}

interface Release {
  readonly days?: number;
  readonly bundle: BundleContents;
}

function setup(releases: Record<string, Release>) {
  const reads: string[] = [];
  const scans: number[] = [];
  const services: CarrierServices = {
    bundles: async (version) => {
      reads.push(version);
      const release = releases[version];
      if (release === undefined) throw new Error(`no release ${version}`);
      return release.bundle;
    },
    scan: async (packages: ReadonlyArray<PackageVersion>) => {
      scans.push(packages.length);
      const map = new Map<string, Advisory[]>();
      for (const pkg of packages) map.set(versionKey(pkg), (ADVISORIES[`${pkg.name}@${pkg.version}`] ?? []).map(advisory));
      return new Snapshot(map, [], NOW);
    },
    catalog: {
      versions: async () => Object.keys(releases),
      published: async (pkg) => {
        const days = releases[pkg.version]?.days;
        return days === undefined ? undefined : new Date(NOW.getTime() - days * DAY);
      },
    },
    config: parseConfig({}),
    now: NOW,
  };
  return { services, reads, scans };
}

const FROM = bundle("brace@5.0.9", "minimatch@10.2.5");

function search(versions: string[], overrides: Partial<CarrierSearch> = {}): CarrierSearch {
  return {
    carrier: "cdk", from: "2.9.0", fromBundle: FROM, carried: [{ name: "brace", advisory: "GHSA-brace" }], own: [],
    malicious: false, versions, trustedPackage: false, ...overrides,
  };
}

const fixed = bundle("brace@5.0.12", "minimatch@10.2.5");

/** Exceptions for these `name@version advisory` findings, at the carrier's own path. */
const excepting = (...covered: string[]): Partial<CarrierSearch> => ({
  exceptions: { locations: ["node_modules/cdk"], excuses: (finding) => !finding.malicious && covered.includes(`${finding.name}@${finding.version} ${finding.advisory}`) },
});

describe("choosing a carrier version under exceptions", () => {
  const withGlob = bundle("brace@5.0.12", "glob@1.0.0");

  it("prefers a version that needs none", async () => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: withGlob }, "3.0.0": { days: 20, bundle: fixed } });
    const choice = await chooseCarrier(search(["2.10.0", "3.0.0"], excepting("glob@1.0.0 GHSA-glob")), services);
    expect(choice).toMatchObject({ kind: "chosen", version: "3.0.0" });
    expect(choice).not.toHaveProperty("excepted");
  });

  it("falls back on an excepted one, by the same age rule and without reading any bundle again", async () => {
    const { services, reads } = setup({ "2.10.0": { days: 1, bundle: withGlob }, "2.11.0": { days: 20, bundle: withGlob } });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"], excepting("glob@1.0.0 GHSA-glob")), services))
      .toMatchObject({ kind: "chosen", version: "2.11.0", aged: true, excepted: ["glob@1.0.0 GHSA-glob"] });
    expect(reads).toEqual(["2.10.0", "2.11.0"]);
  });

  it("doesn't leave malware through one", async () => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: withGlob }, "2.11.0": { days: 1, bundle: fixed } });
    const leaving = { ...excepting("glob@1.0.0 GHSA-glob"), fromBundle: bundle("evil@1.0.0"), carried: [], malicious: true };
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"], leaving), services)).toMatchObject({ kind: "none" });
  });

  it("takes only one that's old enough, in whatever line, unless the carrier is trusted", async () => {
    const versions = { "2.10.0": { days: 1, bundle: withGlob }, "3.0.0": { days: 20, bundle: withGlob } };
    const asked = search(["2.10.0", "3.0.0"], excepting("glob@1.0.0 GHSA-glob"));
    expect(await chooseCarrier(asked, setup(versions).services)).toMatchObject({ kind: "chosen", version: "3.0.0", aged: true });
    expect(await chooseCarrier({ ...asked, trustedPackage: true }, setup(versions).services)).toMatchObject({ kind: "chosen", version: "2.10.0" });
    expect(await chooseCarrier({ ...asked, versions: ["2.10.0"] }, setup(versions).services)).toMatchObject({
      kind: "none", reason: expect.stringContaining("; exceptions cover 2.10.0, but a version taken through them has to be at least 7 days old"),
    });
  });

  it("covers the carrier's own advisories too", async () => {
    const { services } = setup({ "2.12.0": { days: 30, bundle: fixed } });
    expect(await chooseCarrier(search(["2.12.0"], excepting("cdk@2.12.0 GHSA-cdk-new")), services)).toMatchObject({ version: "2.12.0", excepted: ["cdk@2.12.0 GHSA-cdk-new"] });
  });

  it("names every advisory they cover, also one its bundle already had", async () => {
    const { services } = setup({ "2.12.0": { days: 30, bundle: withGlob } });
    const covering = excepting("cdk@2.12.0 GHSA-cdk-new", "glob@1.0.0 GHSA-glob");
    expect(await chooseCarrier(search(["2.12.0"], { ...covering, fromBundle: bundle("brace@5.0.9", "glob@1.0.0") }), services)).toMatchObject({ version: "2.12.0", excepted: ["cdk@2.12.0 GHSA-cdk-new", "glob@1.0.0 GHSA-glob"] });
  });

  it("still refuses a kept target, malware, and an advisory another bundled copy has uncovered", async () => {
    for (const [held, ...covered] of [
      [bundle("brace@4.0.0"), "brace@4.0.0 GHSA-brace"],
      [bundle("brace@5.0.12", "evil@1.0.0"), "evil@1.0.0 MAL-evil"],
      [bundle("glob@2.0.0", "node_modules/a/node_modules/glob=glob@2.0.1"), "glob@2.0.0 GHSA-glob-repo"],
    ] as Array<[CompleteBundle, ...string[]]>) {
      const { services } = setup({ "2.10.0": { days: 30, bundle: held } });
      expect(await chooseCarrier(search(["2.10.0"], excepting(...covered)), services)).toMatchObject({ kind: "none" });
    }
  });
});

describe("choosing a carrier version", () => {
  it("takes the lowest aged version whose bundle drops the target", async () => {
    const { services, reads } = setup({ "2.10.0": { days: 30, bundle: FROM }, "2.11.0": { days: 20, bundle: fixed }, "2.12.0": { days: 10, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0", "2.12.0"]), services)).toMatchObject({ kind: "chosen", version: "2.11.0", aged: true, line: "2" });
    expect(reads).toEqual(["2.10.0", "2.11.0", "2.12.0"]);
  });

  it("prefers a later aged fix in the line over a lower young one, reading no young bundle after the first fix", async () => {
    const { services, reads } = setup({ "2.10.0": { days: 1, bundle: fixed }, "2.10.1": { days: 0, bundle: fixed }, "2.11.0": { days: 30, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "2.10.1", "2.11.0"]), services)).toMatchObject({ kind: "chosen", version: "2.11.0", aged: true });
    expect(reads.filter((version) => version === "2.10.1").length).toBeLessThanOrEqual(1);
  });

  it("takes the lowest young fix when no fix in its line is aged", async () => {
    const { services } = setup({ "2.10.0": { days: 2, bundle: fixed }, "2.11.0": { days: 1, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"]), services)).toMatchObject({ kind: "chosen", version: "2.10.0", aged: false });
  });

  it("stays in the first line with a fix: a later major isn't read", async () => {
    const { services, reads } = setup({ "2.10.0": { days: 2, bundle: fixed }, "3.0.0": { days: 300, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "3.0.0"]), services)).toMatchObject({ version: "2.10.0", aged: false });
    expect(reads).not.toContain("3.0.0");
  });

  it("crosses into the next line only when its own has no fix", async () => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: FROM }, "3.0.0": { days: 300, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "3.0.0"]), services)).toMatchObject({ version: "3.0.0", line: "3", aged: true });
  });

  it("finds the vulnerable package wherever the bundle moved it", async () => {
    const moved = bundle("node_modules/minimatch/node_modules/brace=brace@5.0.9", "minimatch@10.2.5");
    const { services } = setup({ "2.10.0": { days: 30, bundle: moved } });
    expect(await chooseCarrier(search(["2.10.0"]), services)).toMatchObject({ kind: "none" });
  });

  it("accepts a bundle that drops the vulnerable package altogether", async () => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: bundle("minimatch@10.2.5") } });
    expect(await chooseCarrier(search(["2.10.0"]), services)).toMatchObject({ version: "2.10.0" });
  });

  it.each([
    ["adds another vulnerable package", bundle("brace@5.0.12", "glob@1.0.0")],
    ["ships malware", bundle("brace@5.0.12", "evil@1.0.0")],
    ["keeps the advisory in a second copy", bundle("brace@5.0.12", "node_modules/x/node_modules/brace=brace@4.0.0")],
  ])("rejects a bundle that %s", async (_, candidate) => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: candidate } });
    expect(await chooseCarrier(search(["2.10.0"]), services)).toMatchObject({ kind: "none" });
  });

  it("rejects a carrier version with an advisory of its own the old one lacked", async () => {
    const { services } = setup({ "2.12.0": { days: 30, bundle: fixed }, "2.13.0": { days: 20, bundle: fixed } });
    expect(await chooseCarrier(search(["2.12.0", "2.13.0"]), services)).toMatchObject({ version: "2.13.0" });
  });

  it("makes every candidate fix the carrier's own targets too", async () => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: fixed } });
    ADVISORIES["cdk@2.10.0"] = ["GHSA-cdk-own"];
    try {
      expect(await chooseCarrier(search(["2.10.0"], { own: ["GHSA-cdk-own"] }), services)).toMatchObject({ kind: "none" });
    } finally {
      delete ADVISORIES["cdk@2.10.0"];
    }
  });

  it("ends the search as incomplete on an unreadable bundle before any fix", async () => {
    const { services } = setup({ "2.10.0": { days: 30, bundle: { complete: false, reason: "budget" } }, "2.11.0": { days: 30, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"]), services)).toEqual({ kind: "incomplete", reason: "cdk@2.10.0's bundle can't be read: budget" });
  });

  it("ends the search as incomplete when a fix's publish time is unknown", async () => {
    const { services } = setup({ "2.10.0": { bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0"]), services)).toMatchObject({ kind: "incomplete" });
  });

  it("lets trusted packages take the lowest fix whatever its age", async () => {
    const { services } = setup({ "2.10.0": { days: 0, bundle: fixed }, "2.11.0": { days: 30, bundle: fixed } });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"], { trustedPackage: true }), services)).toMatchObject({ version: "2.10.0", aged: false });
  });

  it("judges on one snapshot covering every bundle read so far", async () => {
    const { services, scans } = setup({ "2.10.0": { days: 30, bundle: FROM }, "2.11.0": { days: 30, bundle: FROM }, "2.12.0": { days: 30, bundle: FROM }, "2.13.0": { days: 30, bundle: FROM }, "2.14.0": { days: 30, bundle: fixed } });
    await chooseCarrier(search(["2.10.0", "2.11.0", "2.12.0", "2.13.0", "2.14.0"]), services);
    expect(scans).toHaveLength(2);
    expect(scans[1]!).toBeGreaterThan(scans[0]!);
  });

  it("judges a remembered fix again on the last snapshot: a later batch can add an advisory to it", async () => {
    const releases: Record<string, Release> = {
      "2.10.0": { days: 1, bundle: fixed }, "2.10.1": { days: 1, bundle: FROM }, "2.10.2": { days: 1, bundle: FROM },
      "2.10.3": { days: 1, bundle: FROM }, "2.10.4": { days: 30, bundle: fixed },
    };
    const { services, scans } = setup(releases);
    const scan = services.scan;
    const late: CarrierServices = {
      ...services,
      // From the second snapshot on, the fixed brace has an advisory of its own.
      scan: async (packages) => {
        const snapshot = await scan(packages);
        if (scans.length < 2) return snapshot;
        const map = new Map(packages.map((pkg) => [versionKey(pkg), [...snapshot.advisories(pkg), ...(pkg.name === "brace" && pkg.version === "5.0.12" ? [advisory("GHSA-late")] : [])]]));
        return new Snapshot(map, [], NOW);
      },
    };
    const choice = await chooseCarrier(search(Object.keys(releases)), late);
    expect(choice).toMatchObject({ kind: "none" });
  });

  describe("leaving malware", () => {
    const malicious = bundle("evil@1.0.0");
    const clean = bundle("minimatch@10.2.5");
    const malwareSearch = (versions: string[]) => search(versions, { from: "2.9.0", fromBundle: malicious, carried: [], malicious: true });

    it("takes the nearest clean aged version newer in its line", async () => {
      const { services } = setup({ "2.8.0": { days: 90, bundle: clean }, "2.10.0": { days: 1, bundle: clean }, "2.11.0": { days: 30, bundle: clean } });
      expect(await chooseCarrier(malwareSearch(["2.8.0", "2.10.0", "2.11.0"]), services)).toMatchObject({ version: "2.11.0", aged: true });
    });

    it("then an older clean version in its line", async () => {
      const { services } = setup({ "2.7.0": { days: 200, bundle: clean }, "2.8.0": { days: 90, bundle: clean }, "2.10.0": { days: 1, bundle: clean } });
      expect(await chooseCarrier(malwareSearch(["2.7.0", "2.8.0", "2.10.0"]), services)).toMatchObject({ version: "2.8.0" });
    });

    it("never takes a young version", async () => {
      const { services } = setup({ "2.10.0": { days: 1, bundle: clean } });
      expect(await chooseCarrier(malwareSearch(["2.10.0"]), services)).toMatchObject({ kind: "none" });
    });

    it("never takes a young version for a trusted carrier either", async () => {
      const { services } = setup({ "2.8.0": { days: 90, bundle: clean }, "2.10.0": { days: 1, bundle: clean } });
      const trusted = { ...malwareSearch(["2.8.0", "2.10.0"]), trustedPackage: true };
      expect(await chooseCarrier(trusted, services)).toMatchObject({ version: "2.8.0", aged: true });
      expect(await chooseCarrier({ ...malwareSearch(["2.10.0"]), trustedPackage: true }, services)).toMatchObject({ kind: "none" });
    });

    it("can't decide for a trusted carrier whose candidate has no publish time, as for any other", async () => {
      const { services } = setup({ "2.10.0": { bundle: clean } });
      expect(await chooseCarrier({ ...malwareSearch(["2.10.0"]), trustedPackage: true }, services)).toMatchObject({ kind: "incomplete" });
    });
  });
});

describe("carrier versions ruled out only by unreviewed advisories", () => {
  it("records a bundle that adds one, and the carrier's own, taking the next fix", async () => {
    const { services } = setup({
      "2.10.0": { days: 30, bundle: bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0") },
      "2.15.0": { days: 30, bundle: fixed },
      "2.16.0": { days: 30, bundle: fixed },
    });
    expect(await chooseCarrier(search(["2.10.0", "2.15.0", "2.16.0"]), services)).toMatchObject({
      kind: "chosen", version: "2.16.0",
      vetoed: [{ version: "2.10.0", advisories: ["GHSA-glob-repo"] }, { version: "2.15.0", advisories: ["GHSA-cdk-repo"] }],
    });
  });

  it("returns the vetoes apart from the reason when they rule out every version it read", async () => {
    const vetoing = bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0");
    const { services } = setup({ "2.10.0": { days: 30, bundle: vetoing }, "2.11.0": { days: 30, bundle: vetoing } });
    const choice = await chooseCarrier(search(["2.10.0", "2.11.0"]), services);
    expect(choice).toMatchObject({
      kind: "none",
      vetoed: [{ version: "2.10.0", advisories: ["GHSA-glob-repo"] }, { version: "2.11.0", advisories: ["GHSA-glob-repo"] }],
    });
    // Verification reports the reason too (bundle-fix proof), so it stays v0.8.0's and names no veto.
    expect(choice.kind === "none" ? choice.reason : "").toBe("no cdk version above 2.9.0 ships a bundle without brace GHSA-brace");
  });

  it("records the nearest ten it read and counts the rest", async () => {
    const vetoing = bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0");
    const passed = Array.from({ length: 12 }, (_, i) => `2.10.${i}`);
    const { services } = setup({ ...Object.fromEntries(passed.map((version) => [version, { days: 30, bundle: vetoing }])), "2.11.0": { days: 30, bundle: fixed } });
    const choice = await chooseCarrier(search([...passed, "2.11.0"]), services);
    expect(choice).toMatchObject({ kind: "chosen", version: "2.11.0", vetoesLeftOut: 2 });
    expect(choice.kind === "chosen" ? choice.vetoed.map((veto) => veto.version) : []).toEqual(passed.slice(2));
  });

  it("records a vetoed aged version above a young fallback, and no version it didn't read", async () => {
    const vetoing = bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0");
    // 2.10.0 fixes but is young. Its batch of four is read and judged: the aged 2.11.0 is vetoed. Past the first fix, a
    // young version isn't read, so 2.12.0's bundle (it would be vetoed) never is.
    const { services, reads } = setup({
      "2.10.0": { days: 1, bundle: fixed }, "2.11.0": { days: 30, bundle: vetoing }, "2.11.1": { days: 1, bundle: fixed }, "2.11.2": { days: 1, bundle: fixed },
      "2.12.0": { days: 1, bundle: vetoing },
    });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0", "2.11.1", "2.11.2", "2.12.0"]), services)).toMatchObject({
      kind: "chosen", version: "2.10.0", aged: false, vetoed: [{ version: "2.11.0", advisories: ["GHSA-glob-repo"] }], vetoesLeftOut: 0,
    });
    expect(reads).not.toContain("2.12.0");
  });

  it("records, leaving malware, a newer version it tried before a downgrade", async () => {
    const vetoing = bundle("minimatch@10.2.5", "glob@2.0.0");
    const { services } = setup({ "2.7.0": { days: 200, bundle: vetoing }, "2.8.0": { days: 90, bundle: bundle("minimatch@10.2.5") }, "2.10.0": { days: 30, bundle: vetoing } });
    const leaving = search(["2.7.0", "2.8.0", "2.10.0"], { from: "2.9.0", fromBundle: bundle("minimatch@10.2.5", "evil@1.0.0"), carried: [], malicious: true });
    expect(await chooseCarrier(leaving, services)).toMatchObject({ kind: "chosen", version: "2.8.0", vetoed: [{ version: "2.10.0", advisories: ["GHSA-glob-repo"] }], vetoesLeftOut: 0 });
  });

  it("doesn't ignore a pair another copy of that name in the bundle corroborates", async () => {
    const { services } = setup({
      "2.10.0": { days: 30, bundle: bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0", "node_modules/x/node_modules/glob=glob@2.0.1") },
      "2.11.0": { days: 30, bundle: fixed },
    });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"]), services)).toMatchObject({ kind: "chosen", version: "2.11.0", vetoed: [] });
  });

  it("names nothing inherited, and never ignores malware", async () => {
    const inherited = bundle("brace@5.0.9", "minimatch@10.2.5", "glob@2.0.0");
    const { services } = setup({
      "2.10.0": { days: 30, bundle: bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0") },
      "2.11.0": { days: 30, bundle: bundle("brace@5.0.12", "fresh@1.0.0") },
      "2.12.1": { days: 30, bundle: fixed },
    });
    expect(await chooseCarrier(search(["2.10.0"], { fromBundle: inherited }), services)).toMatchObject({ kind: "chosen", version: "2.10.0", vetoed: [] });
    expect(await chooseCarrier(search(["2.11.0", "2.12.1"]), services)).toMatchObject({ kind: "chosen", version: "2.12.1", vetoed: [] });
  });
});

describe("bundled pairs inherited by review status", () => {
  // glob@2.0.0 has GHSA-glob-repo only from the repository's advisories; glob@2.0.1 has it from OSV.
  const nested = "node_modules/x/node_modules/glob";

  it("doesn't let a repository-only pair in the old bundle make a reviewed one inherited, nor call it a veto", async () => {
    const fromBundle = bundle("brace@5.0.9", "minimatch@10.2.5", "glob@2.0.0");
    const { services } = setup({
      "2.10.0": { days: 30, bundle: bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.1") },
      "2.11.0": { days: 30, bundle: bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.1", "other@1.0.0") },
      "2.13.0": { days: 30, bundle: bundle("brace@5.0.12", "minimatch@10.2.5", "glob@2.0.0") },
    });
    // 2.11.0 has an unreviewed blocker too; ignoring it still leaves the reviewed pair, so it isn't a veto either.
    expect(await chooseCarrier(search(["2.10.0", "2.11.0", "2.13.0"], { fromBundle }), services)).toMatchObject({ kind: "chosen", version: "2.13.0", vetoed: [] });
    expect(await chooseCarrier(search(["2.10.0", "2.11.0"], { fromBundle }), services)).toMatchObject({ kind: "none", vetoed: [] });
  });

  it.each([[false], [true]])("counts every copy of a name in each bundle together (reviewed copy first: %s)", async (reviewedFirst) => {
    const copies = (repository: string, reviewed: string) => (reviewedFirst ? [reviewed, repository] : [repository, reviewed]);
    const { services } = setup({});
    const snapshot = await services.scan(["cdk@2.9.0", "cdk@2.10.0", "brace@5.0.9", "brace@5.0.12", "glob@2.0.0", "glob@2.0.1"].map((label): PackageVersion => {
      const at = label.lastIndexOf("@");
      return { ecosystem: "npm", name: label.slice(0, at), version: label.slice(at + 1) };
    }));
    const judged = (from: CompleteBundle, to: CompleteBundle) => carrierFixes(search([], { fromBundle: from }), "2.10.0", to, snapshot);
    const reviewedOld = bundle("brace@5.0.9", ...copies("glob@2.0.0", `${nested}=glob@2.0.1`));
    const repositoryOld = bundle("brace@5.0.9", "glob@2.0.0");
    // A reviewed copy in the old bundle covers the candidate's reviewed pair, whichever copy comes first.
    expect(judged(reviewedOld, bundle("brace@5.0.12", "glob@2.0.1"))).toBe(true);
    // A repository-only copy in the candidate bundle can't mask a reviewed copy beside it.
    expect(judged(repositoryOld, bundle("brace@5.0.12", ...copies("glob@2.0.0", `${nested}=glob@2.0.1`)))).toBe(false);
    expect(judged(repositoryOld, bundle("brace@5.0.12", "glob@2.0.0"))).toBe(true);
  });
});

describe("what a bundle change removes", () => {
  it("lists each package and advisory group the old bundle has and the new one doesn't", async () => {
    const { services } = setup({});
    const snapshot = await services.scan([
      { ecosystem: "npm", name: "brace", version: "5.0.9" }, { ecosystem: "npm", name: "glob", version: "1.0.0" },
      { ecosystem: "npm", name: "brace", version: "5.0.12" }, { ecosystem: "npm", name: "evil", version: "1.0.0" },
    ]);
    expect(removedTargets(bundle("brace@5.0.9", "glob@1.0.0", "evil@1.0.0"), bundle("brace@5.0.12", "glob@1.0.0"), snapshot)).toEqual([
      { name: "brace", advisory: "GHSA-brace" },
    ]);
  });
});
