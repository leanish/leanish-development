import { describe, expect, it } from "vitest";

import { excusesOf, NO_EXCEPTIONS, parseExceptions } from "../src/exceptions.ts";
import { compareFindings, findingsOf, type Located } from "../src/findings.ts";
import { comparisonVerdict, scanVerdict } from "../src/policy.ts";
import { type Advisory, Snapshot } from "../src/snapshot.ts";

const TODAY = "2026-10-06";

function advisory(id: string, aliases: string[] = [], options: Partial<Advisory> = {}): Advisory {
  return { id, ids: [id, ...aliases], source: "osv", malicious: false, summary: undefined, severity: undefined, ...options };
}

function npm(name: string, version: string, locations = [`node_modules/${name}`]): Located {
  return { ecosystem: "npm", name, version, locations };
}

/** A snapshot from `name@version` → advisories. */
function snapshot(affecting: Record<string, Advisory[]>): Snapshot {
  const entries = Object.entries(affecting).map(([key, advisories]) => {
    const at = key.lastIndexOf("@");
    return [`npm|${key.slice(0, at)}|${key.slice(at + 1)}`, advisories] as const;
  });
  return new Snapshot(new Map(entries), [], new Date(`${TODAY}T12:00:00Z`));
}

function verdict(base: Located[], head: Located[], snap: Snapshot, exceptions = NO_EXCEPTIONS) {
  return comparisonVerdict(compareFindings(findingsOf(base, snap), findingsOf(head, snap), new Set()), exceptions, snap, TODAY);
}

describe("comparison policy", () => {
  it("passes an upgrade that fixes A while B stays, reporting B as inherited and A as fixed", () => {
    const snap = snapshot({
      "lib@1.0.0": [advisory("GHSA-a"), advisory("GHSA-b")],
      "lib@1.1.0": [advisory("GHSA-b")],
    });
    const result = verdict([npm("lib", "1.0.0")], [npm("lib", "1.1.0")], snap);
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual(["inherited: lib@1.1.0: GHSA-b"]);
    expect(result.notes).toEqual(["fixed: lib@1.0.0: GHSA-a"]);
  });

  it("warns on a new advisory for a dependency both sides share", () => {
    // Published after base was merged: both sides read it from the same snapshot.
    const snap = snapshot({ "lib@1.0.0": [advisory("GHSA-new")], "other@2.0.0": [] });
    const result = verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.0"), npm("other", "2.0.0")], snap);
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual(["inherited: lib@1.0.0: GHSA-new"]);
  });

  it("fails a finding the PR adds, by a new package or by a version that brings a new advisory", () => {
    const snap = snapshot({
      "lib@1.0.0": [advisory("GHSA-b")],
      "lib@2.0.0": [advisory("GHSA-b"), advisory("GHSA-c")],
      "added@1.0.0": [advisory("GHSA-d")],
    });
    const result = verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0"), npm("added", "1.0.0")], snap);
    expect(result.failures).toEqual(["new: lib@2.0.0: GHSA-c has no exception", "new: added@1.0.0: GHSA-d has no exception"]);
  });

  it.each([
    { difference: "package", ecosystem: "npm", name: "added" },
    { difference: "ecosystem", ecosystem: "Maven", name: "lib" },
  ] as const)("blocks the same advisory on an added finding with a different $difference", ({ ecosystem, name }) => {
    const existing = npm("lib", "1.0.0");
    const added: Located = { ecosystem, name, version: "1.0.0", locations: ["added"] };
    const snap = new Snapshot(new Map([existing, added].map((pkg) => [
      `${pkg.ecosystem}|${pkg.name}|${pkg.version}`, [advisory("GHSA-shared")],
    ])), [], new Date(`${TODAY}T12:00:00Z`));
    const result = verdict([existing], [existing, added], snap);
    expect(result.failures).toEqual([`new: ${name}@1.0.0: GHSA-shared has no exception`]);
    expect(result.warnings).toEqual(["inherited: lib@1.0.0: GHSA-shared"]);
  });

  it("counts a finding as the same across versions and copies of a package", () => {
    const snap = snapshot({ "lib@1.0.0": [advisory("GHSA-b")], "lib@1.0.1": [advisory("GHSA-b")] });
    const result = verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.0"), npm("lib", "1.0.1", ["node_modules/x/node_modules/lib"])], snap);
    expect(result.failures).toEqual([]);
    expect(result.warnings).toHaveLength(2);
  });

  it("fails malware in head even when base already had it, bundled copies included", () => {
    const mal = advisory("MAL-2026-1", [], { malicious: true });
    const snap = snapshot({ "evil@1.0.0": [mal] });
    const bundled = npm("evil", "1.0.0", ["node_modules/cdk/node_modules/evil"]);
    const result = verdict([bundled], [bundled], snap);
    expect(result.failures).toEqual(["inherited: evil@1.0.0: MAL-2026-1 is a known-malicious package (no exception can cover it)"]);
  });

  it("passes removing malware", () => {
    const snap = snapshot({ "evil@1.0.0": [advisory("MAL-2026-1", [], { malicious: true })] });
    expect(verdict([npm("evil", "1.0.0")], [], snap).failures).toEqual([]);
  });

  it("matches findings across sources and ids through their aliases", () => {
    // Base's version is known to OSV under the CVE; head's to the repository under the GHSA.
    const snap = snapshot({
      "lib@1.0.0": [advisory("CVE-2026-1", ["GHSA-x"])],
      "lib@1.0.1": [advisory("GHSA-x", [], { source: "repository" })],
    });
    const result = verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.1")], snap);
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual(["inherited: lib@1.0.1: GHSA-x"]);
  });

  it("joins alias chains into one group with a stable canonical id", () => {
    const snap = snapshot({ "lib@1.0.0": [advisory("CVE-2026-1", ["GHSA-zz"]), advisory("PYSEC-1", ["CVE-2026-1", "GHSA-aa"])] });
    expect(snap.group("PYSEC-1")).toBe("GHSA-aa");
    expect(snap.group("GHSA-zz")).toBe("GHSA-aa");
    expect(findingsOf([npm("lib", "1.0.0")], snap).map((f) => [f.advisory, f.ids])).toEqual([
      ["GHSA-aa", ["CVE-2026-1", "GHSA-aa", "GHSA-zz", "PYSEC-1"]],
    ]);
  });

  it("lets an exception cover an added finding by any alias, only at the paths it names and until it expires", () => {
    const snap = snapshot({ "lib@1.0.0": [advisory("GHSA-v", ["CVE-2026-9"])] });
    const head = [npm("lib", "1.0.0", ["node_modules/lib", "node_modules/cdk/node_modules/lib"])];
    const excepted = (paths: string[], expires = "2026-12-31", id = "CVE-2026-9") =>
      parseExceptions({ vulnerabilities: [{ id, package: "lib", version: "1.0.0", paths, reason: "not reachable", expires }] });
    expect(verdict([], head, snap, excepted(["node_modules/lib", "node_modules/cdk/node_modules/lib"])).failures).toEqual([]);
    expect(verdict([], head, snap, excepted(["node_modules/cdk/node_modules/lib"])).failures).toEqual([
      "new: lib@1.0.0: GHSA-v at node_modules/lib isn't covered by its exception's paths",
    ]);
    expect(verdict([], head, snap, excepted(["node_modules/lib", "node_modules/cdk/node_modules/lib"], "2026-10-05")).failures).toEqual([
      "new: lib@1.0.0: GHSA-v: its exception expired on 2026-10-05",
    ]);
  });

  it("excuses a finding any of its exceptions covers, whatever their order", () => {
    const name = "acme/tools/setup";
    const snap = new Snapshot(new Map([[`GitHub Actions|${name}|1.0.0`, [advisory("GHSA-a")]]]), [], new Date(0));
    const head: Located[] = [{ ecosystem: "GitHub Actions", name, version: "1.0.0", locations: [".github/workflows/ci.yml"] }];
    const entry = { id: "GHSA-a", version: "1.0.0", paths: [".github/workflows/ci.yml"], reason: "not reachable" };
    const expired = { ...entry, package: "acme/tools", expires: "2026-10-05" };
    const valid = { ...entry, package: name, expires: "2026-12-31" };
    for (const vulnerabilities of [[expired, valid], [valid, expired]]) {
      expect(verdict([], head, snap, parseExceptions({ vulnerabilities })).failures).toEqual([]);
    }
    // None covers it: the first one's reason shows.
    expect(verdict([], head, snap, parseExceptions({ vulnerabilities: [expired, { ...valid, paths: [".github/workflows/other.yml"] }] })).failures).toEqual([
      `new: ${name}@1.0.0: GHSA-a: its exception expired on 2026-10-05`,
    ]);
  });

  it("chooses no version by an advisory with several exceptions in force, since each could cover only some copies", () => {
    const snap = snapshot({ "lib@1.0.0": [advisory("GHSA-v", ["CVE-2026-9"])] });
    const [finding] = findingsOf([npm("lib", "1.0.0", ["a/node_modules/lib"])], snap);
    const entry = { id: "GHSA-v", package: "lib", version: "1.0.0", paths: ["a/node_modules/lib"], reason: "not reachable", expires: "2026-12-31" };
    const other = { ...entry, id: "CVE-2026-9", paths: ["b/node_modules/lib"] };
    const excuses = (...vulnerabilities: object[]) => excusesOf(parseExceptions({ vulnerabilities }), "2026-10-07")(finding!, snap);
    expect(excuses(entry)).toBe(true);
    expect(excuses(entry, other)).toBe(false);
    expect(excuses(entry, { ...other, expires: "2026-10-06" })).toBe(true);
    expect(excuses(entry, { ...other, version: "2.0.0" })).toBe(true);
  });

  it("never lets an exception cover malware, even under a GHSA id tagged CWE-506", () => {
    const snap = snapshot({ "hijacked@0.7.29": [advisory("GHSA-m", [], { malicious: true })] });
    const excepted = parseExceptions({
      vulnerabilities: [{ id: "GHSA-m", package: "hijacked", version: "0.7.29", paths: ["node_modules/hijacked"], reason: "trust me", expires: "2027-01-01" }],
    });
    expect(verdict([], [npm("hijacked", "0.7.29")], snap, excepted).failures).toEqual([
      "new: hijacked@0.7.29: GHSA-m is a known-malicious package (no exception can cover it)",
    ]);
  });
});

describe("inheritance by review status", () => {
  const sourced = (id: string, source: Advisory["source"], aliases: string[] = [], malicious = false) => advisory(id, aliases, { source, malicious });
  const action = (name: string, version: string): Located => ({ ecosystem: "GitHub Actions", name, version, locations: [".github/workflows/ci.yml"] });

  it.each([
    { base: "osv", head: "osv", inherited: true },
    { base: "osv", head: "repository", inherited: true },
    { base: "repository", head: "repository", inherited: true },
    { base: "repository", head: "osv", inherited: false },
  ] as const)("a $head finding over a $base one on base is inherited: $inherited", ({ base, head, inherited }) => {
    const snap = snapshot({ "lib@1.0.0": [sourced("GHSA-x", base)], "lib@2.0.0": [sourced("GHSA-x", head)] });
    const comparison = compareFindings(findingsOf([npm("lib", "1.0.0")], snap), findingsOf([npm("lib", "2.0.0")], snap), new Set());
    expect(comparison.inherited.map((finding) => finding.version)).toEqual(inherited ? ["2.0.0"] : []);
    expect(comparison.added.map((finding) => finding.version)).toEqual(inherited ? [] : ["2.0.0"]);
    // The key stays the same: base's finding isn't fixed either way.
    expect(comparison.fixed).toEqual([]);
    const result = verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], snap);
    expect(result.failures).toEqual(inherited ? [] : ["new: lib@2.0.0: GHSA-x has no exception"]);
    expect(result.warnings).toEqual(inherited ? ["inherited: lib@2.0.0: GHSA-x"] : []);
  });

  it.each([["1.0.0", "1.5.0"], ["1.5.0", "1.0.0"]])("counts every base finding with the key together, in any order (%s first)", (first, second) => {
    const snap = snapshot({ "lib@1.0.0": [sourced("GHSA-x", "repository")], "lib@1.5.0": [sourced("GHSA-x", "osv")], "lib@2.0.0": [sourced("GHSA-x", "osv")] });
    const base = [npm("lib", first, [`node_modules/${first}/lib`]), npm("lib", second, [`node_modules/${second}/lib`])];
    expect(verdict(base, [npm("lib", "2.0.0")], snap)).toMatchObject({ failures: [], warnings: ["inherited: lib@2.0.0: GHSA-x"] });
    const repositoryOnly = snapshot({ "lib@1.0.0": [sourced("GHSA-x", "repository")], "lib@1.5.0": [sourced("GHSA-x", "repository")], "lib@2.0.0": [sourced("GHSA-x", "osv")] });
    expect(verdict(base, [npm("lib", "2.0.0")], repositoryOnly).failures).toEqual(["new: lib@2.0.0: GHSA-x has no exception"]);
  });

  it("judges an alias group whatever ids its records carry", () => {
    // Base's repository record and head's OSV record name the group by different ids; a reviewed base record does too.
    const repositoryBase = snapshot({ "lib@1.0.0": [sourced("GHSA-x", "repository", ["CVE-2026-1"])], "lib@2.0.0": [sourced("CVE-2026-1", "osv", ["GHSA-x"])] });
    expect(verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], repositoryBase).failures).toEqual(["new: lib@2.0.0: GHSA-x has no exception"]);
    const reviewedBase = snapshot({
      "lib@1.0.0": [sourced("GHSA-x", "repository", ["CVE-2026-1"]), sourced("PYSEC-2026-1", "osv", ["CVE-2026-1"])],
      "lib@2.0.0": [sourced("CVE-2026-1", "osv", ["GHSA-x"])],
    });
    expect(findingsOf([npm("lib", "1.0.0")], reviewedBase).map((finding) => [finding.advisory, finding.reviewed])).toEqual([["GHSA-x", true]]);
    expect(verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], reviewedBase)).toMatchObject({ failures: [], warnings: ["inherited: lib@2.0.0: GHSA-x (CVE-2026-1)"] });
  });

  it("fails malware either way: reported new over a repository-only base record, inherited over a reviewed one", () => {
    const mal = (source: Advisory["source"]) => sourced("MAL-2026-1", source, [], true);
    const problem = "lib@2.0.0: MAL-2026-1 is a known-malicious package (no exception can cover it)";
    const overRepository = snapshot({ "lib@1.0.0": [mal("repository")], "lib@2.0.0": [mal("osv")] });
    expect(verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], overRepository).failures).toEqual([`new: ${problem}`]);
    const overReviewed = snapshot({ "lib@1.0.0": [mal("osv")], "lib@2.0.0": [mal("repository")] });
    expect(verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], overReviewed).failures).toEqual([`inherited: ${problem}`]);
  });

  describe("a reviewed vulnerability that only the package's own repository calls malware", () => {
    const records = (reviewGap?: "lookup-failed") => [
      sourced("GHSA-v", "osv", ["CVE-2026-1"]),
      { ...sourced("GHSA-m", "repository", ["CVE-2026-1"], true), ...(reviewGap === undefined ? {} : { reviewGap }) },
    ];
    const snap = snapshot({ "lib@1.0.0": records(), "lib@2.0.0": records() });
    const exceptions = parseExceptions({
      vulnerabilities: ["1.0.0", "2.0.0"].map((version) => ({ id: "CVE-2026-1", package: "lib", version, paths: ["node_modules/lib"], reason: "build only", expires: "2027-01-01" })),
    });
    const scan = (snap: ReturnType<typeof snapshot>, exceptions = NO_EXCEPTIONS) => scanVerdict(findingsOf([npm("lib", "1.0.0")], snap), exceptions, snap, TODAY);
    const warning = expect.stringContaining("only the package's own repository calls it malware");
    const malware = expect.stringContaining("is a known-malicious package (no exception can cover it)");

    it("warns on a PR that leaves the version as it was", () => {
      expect(verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.0")], snap)).toMatchObject({ failures: [], warnings: [warning] });
    });

    it("still fails as malware when the copy's code can be another at the same version", () => {
      const findings = findingsOf([npm("lib", "1.0.0")], snap);
      const compared = (replaced: string[]) => comparisonVerdict(compareFindings(findings, findings, new Set(replaced)), exceptions, snap, TODAY);
      expect(compared(["node_modules/lib"])).toMatchObject({ failures: [malware], warnings: [] });
      expect(compared(["node_modules/other"])).toMatchObject({ failures: [], warnings: [warning] });
    });

    it("fails a full scan as the vulnerability it is, and an exception covers it", () => {
      expect(scan(snap)).toMatchObject({ failures: [expect.stringContaining("has no exception")], warnings: [warning] });
      expect(scan(snap, exceptions)).toMatchObject({ failures: [], warnings: [warning], notes: [expect.stringContaining("excepted: lib@1.0.0")] });
    });

    it("still fails as malware when the PR adds it or moves to it, whatever the exceptions", () => {
      expect(verdict([], [npm("lib", "1.0.0")], snap, exceptions).failures).toEqual([malware]);
      expect(verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], snap, exceptions).failures).toEqual([malware]);
    });

    it.each([["GitHub Actions", "action.yaml"], ["Maven", ":runtimeClasspath"]] as const)("still fails as malware in %s, even in the same place, on a PR and a full scan", (ecosystem, location) => {
      const pkg: Located = { ecosystem, name: "lib", version: "1.0.0", locations: [location] };
      const found = new Snapshot(new Map([[`${ecosystem}|lib|1.0.0`, records()]]), [], new Date(`${TODAY}T12:00:00Z`));
      expect(verdict([pkg], [pkg], found)).toMatchObject({ failures: [malware], warnings: [] });
      const excepted = parseExceptions({ vulnerabilities: [{ id: "CVE-2026-1", package: "lib", version: "1.0.0", paths: [location], reason: "build only", expires: "2027-01-01" }] });
      expect(scanVerdict(findingsOf([pkg], found), excepted, found, TODAY)).toMatchObject({ failures: [malware], warnings: [] });
    });

    it("still fails as malware when a reviewed source says so too, or couldn't be asked", () => {
      const reviewed = snapshot({ "lib@1.0.0": [...records(), sourced("MAL-2026-1", "osv", ["GHSA-m"], true)] });
      for (const strict of [reviewed, snapshot({ "lib@1.0.0": records("lookup-failed") })]) {
        expect(scan(strict, exceptions)).toMatchObject({ failures: [malware], warnings: [] });
        expect(verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.0")], strict, exceptions)).toMatchObject({ failures: [malware], warnings: [] });
      }
    });
  });

  describe("a finding only the package's own repository reports", () => {
    const note = "; only the package's own repository reports it, which doesn't fail code that didn't change";
    const malware = "lib@1.0.0: GHSA-m is a known-malicious package (no exception can cover it)";

    it("warns when tagged as malware on a version the PR leaves as it was", () => {
      const snap = snapshot({ "lib@1.0.0": [sourced("GHSA-m", "repository", [], true)] });
      expect(verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.0")], snap)).toMatchObject({ failures: [], warnings: [`inherited: ${malware}${note}`] });
    });

    it("still fails malware the PR moves to, or adds", () => {
      const snap = snapshot({ "lib@1.0.0": [sourced("GHSA-m", "repository", [], true)], "lib@2.0.0": [sourced("GHSA-m", "repository", [], true)] });
      const problem = "lib@2.0.0: GHSA-m is a known-malicious package (no exception can cover it)";
      expect(verdict([npm("lib", "1.0.0")], [npm("lib", "2.0.0")], snap).failures).toEqual([`inherited: ${problem}`]);
      expect(verdict([], [npm("lib", "2.0.0")], snap).failures).toEqual([`new: ${problem}`]);
    });

    it("still fails malware the PR brings to a new location, at a version base already has", () => {
      const snap = snapshot({ "lib@1.0.0": [sourced("GHSA-m", "repository", [], true)] });
      const head = npm("lib", "1.0.0", ["node_modules/lib", "node_modules/other/node_modules/lib"]);
      expect(verdict([npm("lib", "1.0.0")], [head], snap).failures).toEqual([`inherited: ${malware}`]);
    });

    it("still fails malware a reviewed source reports too, on a version the PR leaves as it was", () => {
      const snap = snapshot({ "lib@1.0.0": [sourced("GHSA-m", "repository", [], true), sourced("MAL-2026-1", "osv", ["GHSA-m"], true)] });
      const result = verdict([npm("lib", "1.0.0")], [npm("lib", "1.0.0")], snap);
      expect(result.failures).toHaveLength(1);
      expect(result.warnings).toEqual([]);
    });

    it("warns on a full scan, tagged as malware or not, while a reviewed one fails", () => {
      const snap = snapshot({
        "lib@1.0.0": [sourced("GHSA-m", "repository", [], true)],
        "plain@1.0.0": [sourced("GHSA-p", "repository")],
        "seen@1.0.0": [sourced("GHSA-s", "osv")],
      });
      const result = scanVerdict(findingsOf([npm("lib", "1.0.0"), npm("plain", "1.0.0"), npm("seen", "1.0.0")], snap), NO_EXCEPTIONS, snap, TODAY);
      expect(result.failures).toEqual(["seen@1.0.0: GHSA-s has no exception"]);
      expect(result.warnings).toEqual([`${malware}${note}`, `plain@1.0.0: GHSA-p has no exception${note}`]);
    });

    it("fails as any other when whether a reviewed source reports it couldn't be determined, unless an exception covers it", () => {
      const unchecked = (id: string, malicious = false) => ({ ...sourced(id, "repository", [], malicious), reviewGap: "lookup-failed" as const });
      const why = "; whether a reviewed source reports it too couldn't be determined, so it fails like one that does";
      const snap = snapshot({ "lib@1.0.0": [unchecked("GHSA-m", true)], "plain@1.0.0": [unchecked("GHSA-p")] });
      const packages = [npm("lib", "1.0.0"), npm("plain", "1.0.0")];
      const exceptions = parseExceptions({
        vulnerabilities: [{ id: "GHSA-p", package: "plain", version: "1.0.0", paths: ["node_modules/plain"], reason: "build only", expires: "2027-01-01" }],
      });
      expect(scanVerdict(findingsOf(packages, snap), NO_EXCEPTIONS, snap, TODAY)).toMatchObject({
        failures: [`${malware}${why}`, `plain@1.0.0: GHSA-p has no exception${why}`], warnings: [],
      });
      expect(scanVerdict(findingsOf(packages, snap), exceptions, snap, TODAY)).toMatchObject({ failures: [`${malware}${why}`], notes: ["excepted: plain@1.0.0: GHSA-p"] });
      // On a PR that leaves both as they were, a vulnerability is inherited as always; malware isn't let through.
      expect(verdict(packages, packages, snap)).toMatchObject({ failures: [`inherited: ${malware}${why}`], warnings: ["inherited: plain@1.0.0: GHSA-p"] });
    });

    it("counts as reviewed, and nothing else, once another record of the group is", () => {
      const snap = snapshot({ "lib@1.0.0": [{ ...sourced("GHSA-x", "repository"), reviewGap: "lookup-failed" as const }, sourced("CVE-1", "osv", ["GHSA-x"])] });
      expect(findingsOf([npm("lib", "1.0.0")], snap)).toMatchObject([{ reviewed: true, repositoryOnly: false }]);
      expect(scanVerdict(findingsOf([npm("lib", "1.0.0")], snap), NO_EXCEPTIONS, snap, TODAY).failures).toEqual([expect.stringMatching(/has no exception$/)]);
    });

    it("stays a note on a full scan when an exception covers it", () => {
      const snap = snapshot({ "plain@1.0.0": [sourced("GHSA-p", "repository")] });
      const exceptions = parseExceptions({
        vulnerabilities: [{ id: "GHSA-p", package: "plain", version: "1.0.0", paths: ["node_modules/plain"], reason: "build only", expires: "2027-01-01" }],
      });
      expect(scanVerdict(findingsOf([npm("plain", "1.0.0")], snap), exceptions, snap, TODAY)).toMatchObject({ failures: [], warnings: [], notes: ["excepted: plain@1.0.0: GHSA-p"] });
    });
  });

  it("treats GitHub's advisory database as reviewed for GitHub Actions", () => {
    const actions = (base: Advisory["source"], head: Advisory["source"]) => new Snapshot(new Map([
      ["GitHub Actions|acme/tool|v1.0.0", [sourced("GHSA-act", base)]],
      ["GitHub Actions|acme/tool|v2.0.0", [sourced("GHSA-act", head)]],
    ]), [], new Date(`${TODAY}T12:00:00Z`));
    const judged = (snap: Snapshot) => verdict([action("acme/tool", "v1.0.0")], [action("acme/tool", "v2.0.0")], snap);
    expect(judged(actions("repository", "github")).failures).toEqual(["new: acme/tool@v2.0.0: GHSA-act has no exception"]);
    expect(judged(actions("github", "repository"))).toMatchObject({ failures: [], warnings: ["inherited: acme/tool@v2.0.0: GHSA-act"] });
  });
});

describe("full scan policy", () => {
  it("fails every finding without a valid exception and notes the excepted ones", () => {
    const snap = snapshot({ "a@1.0.0": [advisory("GHSA-a")], "b@1.0.0": [advisory("GHSA-b")] });
    const exceptions = parseExceptions({
      vulnerabilities: [{ id: "GHSA-b", package: "b", version: "1.0.0", paths: ["node_modules/b"], reason: "build only", expires: "2027-01-01" }],
    });
    const result = scanVerdict(findingsOf([npm("a", "1.0.0"), npm("b", "1.0.0")], snap), exceptions, snap, TODAY);
    expect(result.failures).toEqual(["a@1.0.0: GHSA-a has no exception"]);
    expect(result.notes).toEqual(["excepted: b@1.0.0: GHSA-b"]);
  });
});

describe("exceptions file", () => {
  const entry = { package: "a", version: "1.0.0", advisory: "GHSA-a", reason: "fixes GHSA-a", expires: "2027-01-01" };

  it("requires trimmed, nonempty fields and a real YYYY-MM-DD expiry", () => {
    expect(() => parseExceptions({ releaseAge: [{ ...entry, reason: "  " }] })).toThrow(/reason is required/);
    expect(() => parseExceptions({ releaseAge: [{ ...entry, reason: " padded" }] })).toThrow(/reason is required/);
    expect(() => parseExceptions({ releaseAge: [{ ...entry, ecosystem: "" }] })).toThrow(/ecosystem is required/);
    expect(() => parseExceptions({ releaseAge: [{ ...entry, expires: "soon" }] })).toThrow(/real YYYY-MM-DD/);
    expect(() => parseExceptions({ releaseAge: [{ ...entry, expires: "2027-02-30" }] })).toThrow(/real YYYY-MM-DD/);
  });

  it("rejects malware ids and duplicates", () => {
    expect(() => parseExceptions({ releaseAge: [{ ...entry, advisory: "MAL-2026-1" }] })).toThrow(/known-malicious/);
    expect(() => parseExceptions({ releaseAge: [entry, { ...entry, reason: "again" }] })).toThrow(/duplicates/);
    expect(parseExceptions({ releaseAge: [entry, { ...entry, ecosystem: "Maven" }] }).releaseAge).toHaveLength(2);
    expect(() => parseExceptions({ vulnerabilities: "nope" })).toThrow(/must be an array/);
  });

  it("requires a vulnerability exception to name the paths it covers", () => {
    const vulnerability = { id: "GHSA-v", package: "lib", version: "1.0.0", reason: "not reachable", expires: "2027-01-01" };
    expect(() => parseExceptions({ vulnerabilities: [vulnerability] })).toThrow(/paths must be a nonempty list/);
    expect(() => parseExceptions({ vulnerabilities: [{ ...vulnerability, paths: [] }] })).toThrow(/paths must be a nonempty list/);
    expect(() => parseExceptions({ vulnerabilities: [{ ...vulnerability, paths: [" node_modules/lib"] }] })).toThrow(/paths/);
    expect(() => parseExceptions({ vulnerabilities: [{ ...vulnerability, paths: ["node_modules/lib", "node_modules/lib"] }] })).toThrow(
      /distinct/,
    );
  });
});
