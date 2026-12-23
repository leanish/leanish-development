import { describe, expect, it } from "vitest";

import type { SecurityFix } from "@leanish/gate/security-candidates";
import type { Floor } from "@leanish/gate/floors";
import type { GradleInventory } from "@leanish/gate/gradle";
import { selectRemovals } from "../src/floor-removal.ts";
import { selectWork } from "../src/plan.ts";
import { withStrictPinsBlocked } from "../src/unit-planning.ts";

const maven = (name: string, locations = [":runtimeClasspath"]): SecurityFix => ({
  ecosystem: "Maven", name, from: "1.0", locations, targets: ["GHSA-a"], unfixable: [], malicious: false, severity: "HIGH",
  to: { version: "1.1", line: "1", aged: true, major: false, blockers: [] }, problem: undefined,
});
const gradle: GradleInventory = { schemaVersion: 3, tree: "base", builds: [{ build: ".", configurations: [
  { id: ":runtimeClasspath", kind: "project", resolved: [], unresolved: [], error: undefined,
    declared: [{ group: "g", name: "pinned", version: "1.0", reason: undefined, strict: true }, { group: "g", name: "free", version: "1.0", reason: undefined }] },
  { id: ":testRuntimeClasspath", kind: "project", resolved: [], unresolved: [], error: undefined, declared: [],
    strictConstraints: [{ group: "g", name: "constrained", version: "1.0" }] },
  // As Gradle pins its embedded Kotlin on every buildscript classpath: it says nothing about the project's classpaths.
  { id: ":buildscript.classpath", kind: "buildscript", resolved: [], unresolved: [], error: undefined, declared: [],
    strictConstraints: [{ group: "g", name: "kotlin", version: "2.0" }] },
] }] };

describe("strict pins in secure-it", () => {
  it("blocks the fixes of coordinates pinned strictly where they'd act, declared or constrained, and keeps planning the rest", () => {
    const fixes = withStrictPinsBlocked([maven("g:pinned"), maven("g:free"), maven("g:constrained", [":runtimeClasspath", ":testRuntimeClasspath"]), maven("g:kotlin"),
      { ...maven("pinned"), ecosystem: "npm" }], gradle);
    const selection = selectWork(fixes);
    expect(selection.units.map((unit) => unit.work.map((fix) => `${fix.ecosystem}|${fix.name}`))).toEqual([["Maven|g:free", "Maven|g:kotlin", "npm|pinned"]]);
    expect(selection.blocked).toHaveLength(2);
    expect(selection.blocked).toEqual(expect.arrayContaining([
      { packages: ["Maven|g:constrained"], reasons: ["g:constrained@1.0: g:constrained is pinned with strictly(...) at :testRuntimeClasspath: the owner's pin, which the tools never move"] },
      { packages: ["Maven|g:pinned"], reasons: ["g:pinned@1.0: g:pinned is pinned with strictly(...) at :runtimeClasspath: the owner's pin, which the tools never move"] },
    ]));
  });

  it("blocks a fix whose declaration also reaches a configuration that pins it, even one already resolving a clean version", () => {
    // implementation("g:shared:1.0") reaches both; compile pins a clean 1.5 with a strict constraint, so only runtime is vulnerable.
    const shared: GradleInventory = { schemaVersion: 3, tree: "base", builds: [{ build: ".", configurations: [
      { id: ":runtimeClasspath", kind: "project", resolved: [], unresolved: [], error: undefined, declared: [{ group: "g", name: "shared", version: "1.0", reason: undefined }] },
      { id: ":compileClasspath", kind: "project", resolved: [], unresolved: [], error: undefined, declared: [{ group: "g", name: "shared", version: "1.0", reason: undefined }],
        strictConstraints: [{ group: "g", name: "shared", version: "1.5" }] },
    ] }] };
    const selection = selectWork(withStrictPinsBlocked([maven("g:shared"), maven("g:free")], shared));
    expect(selection.units.map((unit) => unit.work.map((fix) => fix.name))).toEqual([["g:free"]]);
    expect(selection.blocked).toEqual([{ packages: ["Maven|g:shared"], reasons: [expect.stringContaining("g:shared is pinned with strictly(...) at :compileClasspath")] }]);
  });

  it("blocks a repository-only report of a pinned coordinate as the pin, no longer as a report", () => {
    const report: SecurityFix = { ...maven("g:pinned"), to: undefined, problem: "g:pinned@1.0 is affected by GHSA-repo, only in the project's repository advisories", unreviewedOnly: true };
    const [blocked] = withStrictPinsBlocked([report], gradle);
    expect(blocked).toEqual(expect.objectContaining({ problem: expect.stringContaining("g:pinned is pinned with strictly(...)") }));
    expect(blocked!.unreviewedOnly).toBeUndefined();
    expect(selectWork([blocked!]).blocked).toEqual([{ packages: ["Maven|g:pinned"], reasons: [expect.stringContaining("pinned with strictly(...)")] }]);
  });

  it("keeps a floor the owner declares with strictly(...) and still proves removing the others", async () => {
    const floor = (pkg: string): Floor => ({ ecosystem: "Maven", package: pkg, version: "2.0", declaredIn: "build.gradle.kts", locations: [":runtimeClasspath"],
      overridePaths: [], purpose: "security", advisories: ["GHSA-a"], reason: "fix", added: "2026-10-01" });
    const probed: string[][] = [];
    const removal = await selectRemovals([floor("g:pinned"), floor("g:free")], async (floors) => {
      probed.push(floors.map((entry) => entry.package));
      return { problems: [], findings: [], files: new Map() };
    }, () => "hash", (candidate) => (candidate.package === "g:pinned" ? "pinned with strictly(...)" : undefined));
    expect(probed.flat()).not.toContain("g:pinned");
    expect(removal.plan?.floorRemoval?.floors.map((entry) => entry.package)).toEqual(["g:free"]);
    expect(removal.notes).toEqual(["g:pinned in build.gradle.kts: floor retained (pinned with strictly(...))"]);
  });
});
