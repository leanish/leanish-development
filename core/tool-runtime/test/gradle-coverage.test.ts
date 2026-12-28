/**
 * The Gradle adapter's coverage proof: a real Gradle run (the pinned wrapper,
 * a local file repository of POM-only modules, no network beyond the wrapper's
 * own distribution) over a build that puts dependencies everywhere they can
 * hide. Needs a JDK; runs when SUPPLY_CHAIN_GRADLE_TESTS=1.
 *
 * Then a repository that limits requests, and the reference init script on another build: a plan applied by Gradle moves declarations in place, keeping a
 * strict version strict, reaches the buildscript classpath, adds floors next to a configuration's defaults, and marks a
 * moved declaration wherever it's inherited (what the tools then check the plan lists). The suites live in this one
 * file so their Gradle runs never overlap (vitest runs files in parallel).
 */
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { gradleLocated, gradleLocation, gradleResolutionProblems, type GradleInventory, parseGradleInventory, runGradleInventory } from "@leanish/gate/gradle";
import { referenceDifferences } from "../src/gradle-reference.ts";
import { runProcess } from "@leanish/gate/process";

const WRAPPER = fileURLToPath(new URL("../../gate/test/fixtures/gradle-wrapper", import.meta.url));

/** group:artifact:version → its dependencies, each a POM-only module. */
const MODULES: Record<string, string[]> = {
  "fixture:runtime-lib:1.0": ["fixture:transitive:2.0"],
  "fixture:transitive:2.0": [],
  "fixture:floored:2.0": [],
  "fixture:test-lib:1.0": [],
  "fixture:processor:1.0": [],
  "fixture:tool:1.0": ["fixture:tool-transitive:3.0"],
  "fixture:tool-transitive:3.0": [],
  "fixture:buildscript-dep:1.0": [],
  "fixture:settings-dep:1.0": [],
  "fixture.plugin:fixture.plugin.gradle.plugin:1.0": ["fixture:plugin-impl:1.0"],
  "fixture:plugin-impl:1.0": ["fixture:plugin-transitive:1.0"],
  "fixture:plugin-transitive:1.0": [],
  "fixture:sub-runtime:1.0": [],
  "fixture:buildsrc-dep:1.0": [],
  "fixture:included-dep:1.0": [],
  "fixture:plugin-build-dep:1.0": [],
  "fixture:ab-colon:1.0": [],
  "fixture:ab-underscore:1.0": [],
  "fixture:defaulted:1.0": [],
  "fixture:sub-defaulted:1.0": [],
};

function pom(coordinates: string, dependencies: string[]): string {
  const [group, artifact, version] = coordinates.split(":");
  const deps = dependencies
    .map((dependency) => {
      const [g, a, v] = dependency.split(":");
      return `<dependency><groupId>${g}</groupId><artifactId>${a}</artifactId><version>${v}</version></dependency>`;
    })
    .join("");
  return `<project><modelVersion>4.0.0</modelVersion><groupId>${group}</groupId><artifactId>${artifact}</artifactId><version>${version}</version><packaging>pom</packaging><dependencies>${deps}</dependencies></project>`;
}

async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

let root: string;
let inventory: GradleInventory;

describe.skipIf(process.env["SUPPLY_CHAIN_GRADLE_TESTS"] !== "1")("Gradle inventory coverage", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "supply-chain-gradle-fixture-"));
    const repo = join(root, "repo");
    for (const [coordinates, dependencies] of Object.entries(MODULES)) {
      const [group, artifact, version] = coordinates.split(":");
      await write(repo, `${group!.replaceAll(".", "/")}/${artifact}/${version}/${artifact}-${version}.pom`, pom(coordinates, dependencies));
    }
    const build = join(root, "build");
    await cp(WRAPPER, build, { recursive: true });
    const repository = `repositories { maven { url = uri("${repo}") } }`;
    // A settings plugin from an included plugin build: that build is evaluated before the root's settings finish.
    await write(build, "settings.gradle", `pluginManagement {
  includeBuild("build-logic")
  ${repository}
}
buildscript {
  ${repository}
  dependencies { classpath "fixture:settings-dep:1.0" }
}
plugins { id "fixture.settings" }
rootProject.name = "fixture"
include "sub", "a:b", "a_b"
includeBuild "included"
`);
    await write(build, "build-logic/settings.gradle", `rootProject.name = "build-logic"\n`);
    await write(build, "build-logic/build.gradle", `plugins { id "java-gradle-plugin" }
${repository}
dependencies { implementation "fixture:plugin-build-dep:1.0" }
gradlePlugin { plugins { settingsPlugin { id = "fixture.settings"; implementationClass = "fixture.SettingsPlugin" } } }
`);
    await write(build, "build-logic/src/main/java/fixture/SettingsPlugin.java", `package fixture;
public class SettingsPlugin implements org.gradle.api.Plugin<org.gradle.api.initialization.Settings> {
  public void apply(org.gradle.api.initialization.Settings settings) {}
}
`);
    // Two projects whose paths once mapped to the same file name.
    await write(build, "a/b/build.gradle", `plugins { id "java" }\n${repository}\ndependencies { implementation "fixture:ab-colon:1.0" }\n`);
    await write(build, "a_b/build.gradle", `plugins { id "java" }\n${repository}\ndependencies { implementation "fixture:ab-underscore:1.0" }\n`);
    await write(build, "build.gradle", `buildscript {
  ${repository}
  dependencies { classpath "fixture:buildscript-dep:1.0" }
}
plugins { id "java" }
${repository}
// Defaults are added only when the configuration resolves, as a code-quality plugin adds its tool.
configurations {
  tool
  defaulted { defaultDependencies { it.add(project.dependencies.create("fixture:defaulted:1.0")) } }
}
dependencies {
  implementation "fixture:runtime-lib:1.0"
  implementation("fixture:floored:2.0") { because "GHSA-test-floor: lowest fixed version" }
  testImplementation "fixture:test-lib:1.0"
  annotationProcessor "fixture:processor:1.0"
  tool "fixture:tool:1.0"
  constraints { implementation("fixture:constrained") { version { strictly "1.5" } } }
}
`);
    await write(build, "sub/build.gradle", `plugins {
  id "java"
  id "fixture.plugin" version "1.0" apply false
}
${repository}
configurations { defaulted { defaultDependencies { it.add(project.dependencies.create("fixture:sub-defaulted:1.0")) } } }
dependencies { runtimeOnly "fixture:sub-runtime:1.0" }
`);
    await write(build, "buildSrc/build.gradle", `plugins { id "java" }
${repository}
dependencies { implementation "fixture:buildsrc-dep:1.0" }
`);
    await write(build, "included/settings.gradle", `rootProject.name = "included"\n`);
    await write(build, "included/build.gradle", `plugins { id "java" }
${repository}
dependencies { implementation "fixture:included-dep:1.0" }
`);
    inventory = await runGradleInventory(build, [".", "included"], "worktree", runProcess);
  }, 600_000);

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  const locations = (coordinates: string) => {
    const [group, artifact, version] = coordinates.split(":");
    return gradleLocated(inventory).find((pkg) => pkg.name === `${group}:${artifact}` && pkg.version === version)?.locations ?? [];
  };

  it("covers runtime, transitive, test, annotation-processor and tool dependencies", () => {
    expect(locations("fixture:runtime-lib:1.0")).toEqual(expect.arrayContaining([":compileClasspath", ":runtimeClasspath", ":testRuntimeClasspath"]));
    expect(locations("fixture:transitive:2.0")).toEqual(expect.arrayContaining([":runtimeClasspath"]));
    expect(locations("fixture:test-lib:1.0")).toEqual(expect.arrayContaining([":testCompileClasspath", ":testRuntimeClasspath"]));
    expect(locations("fixture:processor:1.0")).toEqual([":annotationProcessor"]);
    expect(locations("fixture:tool:1.0")).toEqual([":tool"]);
    expect(locations("fixture:tool-transitive:3.0")).toEqual([":tool"]);
    expect(locations("fixture:sub-runtime:1.0")).toEqual(expect.arrayContaining([":sub:runtimeClasspath"]));
  });

  it("records who brought what, so a declared dependency that brings a vulnerable one can be found", () => {
    const runtime = inventory.builds.find((entry) => entry.build === ".")!.configurations.find((configuration) => configuration.id === ":runtimeClasspath")!;
    expect(runtime.edges).toEqual(expect.arrayContaining([
      { from: "root project 'fixture'", to: "fixture:runtime-lib:1.0", constraint: false },
      { from: "fixture:runtime-lib:1.0", to: "fixture:transitive:2.0", constraint: false },
    ]));
  });

  it("covers the buildscript, plugins DSL and settings classpaths", () => {
    expect(locations("fixture:buildscript-dep:1.0")).toEqual([":buildscript.classpath"]);
    expect(locations("fixture:plugin-impl:1.0")).toEqual([":sub:buildscript.classpath"]);
    expect(locations("fixture:plugin-transitive:1.0")).toEqual([":sub:buildscript.classpath"]);
    expect(locations("fixture.plugin:fixture.plugin.gradle.plugin:1.0")).toEqual([":sub:buildscript.classpath"]);
    expect(locations("fixture:settings-dep:1.0")).toEqual(["settings.classpath"]);
  });

  it("covers buildSrc, included and plugin builds, under their own location prefix", () => {
    expect(inventory.builds.map((build) => build.build).sort()).toEqual([".", "build-logic", "buildSrc", "included"]);
    expect(locations("fixture:plugin-build-dep:1.0")).toEqual(expect.arrayContaining(["build-logic/:runtimeClasspath"]));
    expect(locations("fixture:buildsrc-dep:1.0")).toEqual(expect.arrayContaining(["buildSrc/:compileClasspath", "buildSrc/:runtimeClasspath"]));
    expect(locations("fixture:included-dep:1.0")).toEqual(expect.arrayContaining(["included/:runtimeClasspath"]));
  });

  it("exports declared dependencies, inherited ones included, with their because(...) reason", () => {
    const declared = inventory.builds
      .find((build) => build.build === ".")!
      .configurations.flatMap((configuration) => configuration.declared.map((dependency) => ({ id: configuration.id, ...dependency })))
      .filter((dependency) => dependency.name === "floored");
    expect(declared.map((dependency) => dependency.id).sort()).toEqual([
      ":compileClasspath",
      ":runtimeClasspath",
      ":testCompileClasspath",
      ":testRuntimeClasspath",
    ]);
    expect(declared[0]).toMatchObject({ group: "fixture", version: "2.0", reason: "GHSA-test-floor: lowest fixed version" });
    expect(declared[0]!.strict).toBeUndefined();
    expect(gradleResolutionProblems(inventory, [])).toEqual([]);
  });

  it("exports strict dependency constraints, inherited ones included, apart from the declarations", () => {
    const configurations = inventory.builds.find((build) => build.build === ".")!.configurations;
    const pinned = configurations.filter((configuration) => (configuration.strictConstraints ?? []).length > 0);
    expect(pinned.map((configuration) => configuration.id).sort()).toEqual([":compileClasspath", ":runtimeClasspath", ":testCompileClasspath", ":testRuntimeClasspath"]);
    expect(pinned[0]!.strictConstraints).toEqual([{ group: "fixture", name: "constrained", version: "1.5" }]);
    expect(configurations.flatMap((configuration) => configuration.declared).some((declared) => declared.name === "constrained")).toBe(false);
  });

  it("exports dependencies a configuration only gets when it resolves (defaults), in every project, as declared", () => {
    const declaredAt = (id: string) => inventory.builds.find((build) => build.build === ".")!.configurations.find((configuration) => configuration.id === id)?.declared;
    expect(declaredAt(":defaulted")).toEqual([{ group: "fixture", name: "defaulted", version: "1.0", reason: undefined }]);
    expect(declaredAt(":sub:defaulted")).toEqual([{ group: "fixture", name: "sub-defaulted", version: "1.0", reason: undefined }]);
  });

  it("exports full rich versions from active dependencies and constraints on project, inherited, buildscript and settings classpaths", async () => {
    const build = join(root, "rich-versions");
    const repo = join(root, "rich-repo");
    await cp(WRAPPER, build, { recursive: true });
    for (const name of ["rich", "constrained"]) {
      for (const version of ["1.5", "2.0"]) {
        await write(repo, `fixture/${name}/${version}/${name}-${version}.pom`, pom(`fixture:${name}:${version}`, []));
      }
      await write(repo, `fixture/${name}/maven-metadata.xml`, `<metadata><groupId>fixture</groupId><artifactId>${name}</artifactId><versioning><versions><version>1.5</version><version>2.0</version></versions></versioning></metadata>`);
    }
    const dependencies = (reject: boolean) => `
      add("CLASSPATH", "fixture:rich") { version { strictly "[1.0,3.0["; prefer "1.5"; ${reject ? 'reject "2.0";' : ''} branch = "main" } }
      add("CLASSPATH", "fixture:constrained")
      constraints { add("CLASSPATH", "fixture:constrained") { version { require "[1.0,3.0["; prefer "1.5"; reject "2.0"; branch = "release" } } }
    `;
    const classpath = `buildscript {
      repositories { maven { url = uri("${repo}") } }
      dependencies { ${dependencies(true).replaceAll("CLASSPATH", "classpath")} }
    }\n`;
    await write(build, "settings.gradle", `${classpath}rootProject.name = "rich-versions"\n`);
    const script = (reject: boolean) => `${classpath}
      repositories { maven { url = uri("${repo}") } }
      configurations { active; inherited { extendsFrom active } }
      dependencies { ${dependencies(reject).replaceAll("CLASSPATH", "active")} }
    `;
    await write(build, "build.gradle", script(true));
    const reference = await runGradleInventory(build, ["."], "worktree", runProcess);
    expect(gradleResolutionProblems(reference, [])).toEqual([]);
    const expected = { strictVersion: "[1.0,3.0[", requiredVersion: "[1.0,3.0[", preferredVersion: "1.5", rejectedVersions: ["2.0"], branch: "main" };
    const configurations = reference.builds[0]!.configurations;
    for (const id of [":active", ":inherited", ":buildscript.classpath", "settings.classpath"]) {
      const configuration = configurations.find((configuration) => configuration.id === id)!;
      expect(configuration.declared.find((entry) => entry.name === "rich")!.versionConstraint).toEqual(expected);
      expect(configuration.constraints!.find((entry) => entry.name === "constrained")!.versionConstraint).toEqual({ ...expected, strictVersion: "", branch: "release" });
    }
    // The reviewer's active strictly(range) + reject case: dropping reject must fail even with identical resolution.
    await write(build, "build.gradle", script(false));
    const head = await runGradleInventory(build, ["."], "worktree", runProcess);
    expect(gradleResolutionProblems(head, [])).toEqual([]);
    expect(gradleLocated(head)).toEqual(gradleLocated(reference));
    expect(referenceDifferences(reference, head)).toContainEqual(expect.stringContaining("no longer declares fixture:rich"));
  }, 600_000);

  it("keeps projects apart whose paths look alike", () => {
    expect(locations("fixture:ab-colon:1.0")).toEqual(expect.arrayContaining([":a:b:runtimeClasspath"]));
    expect(locations("fixture:ab-underscore:1.0")).toEqual(expect.arrayContaining([":a_b:runtimeClasspath"]));
  });

  it("skips ungrouped project constraints while comparing grouped project and external constraints", async () => {
    const build = join(root, "project-constraints");
    await cp(WRAPPER, build, { recursive: true });
    await write(build, "settings.gradle", 'rootProject.name = "ungrouped"\ninclude "sub", "grouped"\n');
    await write(build, "build.gradle", `plugins { id "java" }
assert group == ""
version = "1.0"
repositories { maven { url = uri("${join(root, "repo")}") } }
dependencies { implementation "fixture:runtime-lib:1.0" }
`);
    await write(build, "grouped/build.gradle", 'plugins { id "java" }\ngroup = "fixture.project"\nversion = "1.0"\n');
    const subproject = (version: string) => `plugins { id "java" }
repositories { maven { url = uri("${join(root, "repo")}") } }
dependencies {
  implementation project(":")
  implementation project(":grouped")
  constraints {
    implementation(project(":"))
    implementation(project(":grouped"))
    implementation("fixture:constrained:${version}")
    implementation("fixture:pinned") { version { strictly "1.5" } }
  }
}
`;
    await write(build, "sub/build.gradle", subproject("1.0"));
    const plan = join(build, "plan.json");
    await writeFile(plan, JSON.stringify({ repositoryRoot: build, moves: [], floors: [] }));
    const reference = await runGradleInventory(build, ["."], "worktree", runProcess, {
      additionalInitScripts: [REFERENCE], systemProperties: { "supplyChain.reference.file": plan },
    });
    const reread = parseGradleInventory(JSON.parse(JSON.stringify(reference)), "worktree", ["."]);
    expect(gradleResolutionProblems(reread, [])).toEqual([]);
    const runtime = reread.builds[0]!.configurations.find((configuration) => configuration.id === ":sub:runtimeClasspath")!;
    expect(runtime.constraints).toEqual([
      { group: "fixture.project", name: "grouped", version: "1.0" },
      { group: "fixture", name: "constrained", version: "1.0" },
      { group: "fixture", name: "pinned", version: "1.5", versionConstraint: {
        strictVersion: "1.5", requiredVersion: "1.5", preferredVersion: "", rejectedVersions: [], branch: null,
      } },
    ]);
    expect(runtime.strictConstraints).toEqual([{ group: "fixture", name: "pinned", version: "1.5" }]);
    expect(runtime.declared).toEqual([]);
    expect(runtime.resolved).toContainEqual({ group: "fixture", name: "runtime-lib", version: "1.0" });
    const unchanged = await runGradleInventory(build, ["."], "worktree", runProcess);
    expect(referenceDifferences(reference, unchanged)).toEqual([]);
    await write(build, "sub/build.gradle", subproject("2.0"));
    const changed = await runGradleInventory(build, ["."], "worktree", runProcess);
    expect(gradleResolutionProblems(changed, [])).toEqual([]);
    expect(gradleLocated(changed)).toEqual(gradleLocated(reference));
    expect(referenceDifferences(reference, changed)).toContainEqual(expect.stringContaining("no longer declares fixture:constrained 1.0 (constraint)"));
  }, 600_000);

  it.each(["dependency", "constraint"])("handles missing external %s coordinates before exporting them", async (kind) => {
    const build = join(root, `malformed-${kind}`);
    await cp(WRAPPER, build, { recursive: true });
    await write(build, "settings.gradle", 'rootProject.name = "malformed"\n');
    for (const [field, value] of [["group", null], ["group", ""], ["name", ""]] as const) {
      const coordinates = { group: "fixture", name: "invalid", version: "1.0", [field]: value };
      const notation = Object.entries(coordinates).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(", ");
      const declaration = `add("active", [${notation}])`;
      await write(build, "build.gradle", `configurations { active }\ndependencies { ${kind === "constraint" ? `constraints { ${declaration} }` : declaration} }\n`);
      if (kind === "constraint" && field === "group") {
        // Public constraint coordinates cannot distinguish an ungrouped project from a malformed external module.
        const inventory = await runGradleInventory(build, ["."], "worktree", runProcess);
        const active = inventory.builds[0]!.configurations.find((configuration) => configuration.id === ":active")!;
        expect(active.constraints).toEqual([]);
        expect(active.strictConstraints).toEqual([]);
        continue;
      }
      // Gradle rejects an empty name during model construction, before the exporter can inspect it.
      const expected = field === "name"
        ? "Could not create an instance of type"
        : `:active external ${kind} has a malformed ${field}`;
      await expect(runGradleInventory(build, ["."], "worktree", runProcess)).rejects.toThrow(expected);
    }
  }, 600_000);

  it("inventories included builds Gradle configures from the root build without listing them, in a form compare accepts", async () => {
    // A relative path, as the workflow passes it (`--repo repo`).
    const rootOnly = await runGradleInventory(relative(process.cwd(), join(root, "build")), ["."], "worktree", runProcess);
    expect(rootOnly.builds.map((build) => build.build).sort()).toEqual([".", "build-logic", "buildSrc", "included"]);
    // What `gradle-inventory` writes, read back as `compare` reads it, against the default sources.
    const reread = parseGradleInventory(JSON.parse(JSON.stringify(rootOnly)), "worktree", ["."]);
    expect(gradleLocated(reread)).toEqual(gradleLocated(rootOnly));
  }, 600_000);

  it("reports a dependency that doesn't resolve", async () => {
    await write(join(root, "build"), "sub/build.gradle", `plugins { id "java" }
repositories { maven { url = uri("${join(root, "repo")}") } }
dependencies { runtimeOnly "fixture:missing:9.9" }
`);
    const broken = await runGradleInventory(join(root, "build"), ["."], "worktree", runProcess);
    expect(gradleResolutionProblems(broken, [])).toEqual([
      expect.stringMatching(/^Gradle :sub:runtimeClasspath couldn't resolve fixture:missing:9.9: /),
      expect.stringMatching(/^Gradle :sub:testRuntimeClasspath couldn't resolve fixture:missing:9.9: /),
    ]);
    expect(gradleResolutionProblems(broken, [":sub:runtimeClasspath", ":sub:testRuntimeClasspath"])).toEqual([]);
  }, 600_000);

  it("names the root in a missing local repository's failure, so two exports of one build compare equal where it's ignored", async () => {
    // Two copies of one build, as the tools export the plan's reference and their edit; one root needs percent-encoding.
    const exported = async (name: string) => {
      const build = join(root, name);
      await cp(WRAPPER, build, { recursive: true });
      await write(build, "settings.gradle", `rootProject.name = "exported"\n`);
      await write(build, "build.gradle", `repositories { maven { url = uri("local-m2") } }
configurations { broken }
dependencies { broken "fixture:missing:1.0" }
`);
      return parseGradleInventory(JSON.parse(JSON.stringify(await runGradleInventory(build, ["."], "worktree", runProcess))), "worktree", ["."]);
    };
    const reference = await exported("export-one");
    const edit = await exported("export #2 100%");
    const broken = edit.builds[0]!.configurations.find((configuration) => configuration.id === ":broken")!;
    expect(broken.unresolved).toEqual([{ requested: "fixture:missing:1.0", failure: expect.stringContaining("file:<repository>/local-m2/fixture/missing/1.0/missing-1.0.pom") }]);
    expect(broken.unresolved[0]!.failure).not.toContain(root);
    expect(referenceDifferences(reference, edit, [":broken"])).toEqual([]);
    expect(referenceDifferences(reference, edit)).toEqual([
      expect.stringMatching(/^:broken doesn't resolve in the plan's reference: fixture:missing:1.0: Could not find fixture:missing:1.0\./),
      expect.stringMatching(/^:broken doesn't resolve in the edit: fixture:missing:1.0: Could not find fixture:missing:1.0\./),
    ]);
  }, 600_000);

  it("fails when resolving a configuration makes another resolvable, rather than leaving it out", async () => {
    const late = join(root, "late");
    await cp(WRAPPER, late, { recursive: true });
    await write(late, "settings.gradle", `rootProject.name = "late"\n`);
    // A plugin's callback can do this; the inventory resolved the set it found first, so zLate would be missing.
    await write(late, "build.gradle", `configurations {
  aEarly
  zLate { canBeResolved = false }
}
configurations.aEarly.incoming.afterResolve { configurations.zLate.canBeResolved = true }
`);
    await expect(runGradleInventory(late, ["."], "worktree", runProcess)).rejects.toThrow(/resolvable configurations of : appeared while resolving \(zLate\)/);
  }, 600_000);
});

// The reference suite is in this file, not its own, on purpose: vitest runs files in parallel, and two real Gradle
// builds at once made one time out connecting to its daemon in CI. Suites of one file run one after the other.
const REFERENCE = fileURLToPath(new URL("../../gate/gradle/supply-chain-reference.init.gradle", import.meta.url));

/** group:artifact:version → its dependencies, each a POM-only module. */
const REFERENCE_MODULES: Record<string, string[]> = {
  "fixture:plain:1.0": ["fixture:transitive:1.0"],
  "fixture:plain:2.0": ["fixture:transitive:1.0"],
  "fixture:transitive:1.0": [],
  "fixture:transitive:2.0": [],
  "fixture:strict:1.0": [],
  "fixture:strict:2.0": [],
  "fixture:strict:3.0": [],
  "fixture:wants-strict:1.0": ["fixture:strict:3.0"],
  "fixture:classpath-dep:1.0": [],
  "fixture:classpath-dep:2.0": [],
  "fixture:defaulted:1.0": [],
  "fixture:defaulted-extra:1.0": [],
};
const IMPLEMENTATION = [":compileClasspath", ":runtimeClasspath", ":testCompileClasspath", ":testRuntimeClasspath"];

let referenceRoot: string;
let referenceBuild: string;

async function reference(plan: { moves?: unknown[]; floors?: unknown[] }): Promise<GradleInventory> {
  const file = join(referenceRoot, `plan-${Math.random().toString(36).slice(2)}.json`);
  await writeFile(file, JSON.stringify({ repositoryRoot: referenceBuild, moves: plan.moves ?? [], floors: plan.floors ?? [] }));
  return runGradleInventory(referenceBuild, ["."], "worktree", runProcess, { additionalInitScripts: [REFERENCE], systemProperties: { "supplyChain.reference.file": file } });
}

function at(inventory: GradleInventory, location: string) {
  const found = inventory.builds.flatMap((entry) => entry.configurations.map((configuration) => ({ location: gradleLocation(entry.build, configuration.id), configuration })))
    .find((entry) => entry.location === location)?.configuration;
  if (found === undefined) throw new Error(`no ${location}`);
  return {
    resolved: found.resolved.map((module) => `${module.name}:${module.version}`).sort(),
    declared: found.declared.map((declared) => `${declared.name}:${declared.version}`).sort(),
    error: found.error,
  };
}

describe.skipIf(process.env["SUPPLY_CHAIN_GRADLE_TESTS"] !== "1")("Gradle reference", () => {
  beforeAll(async () => {
    referenceRoot = await mkdtemp(join(tmpdir(), "supply-chain-gradle-reference-"));
    const repo = join(referenceRoot, "repo");
    for (const [coordinates, dependencies] of Object.entries(REFERENCE_MODULES)) {
      const [group, artifact, version] = coordinates.split(":");
      await write(repo, `${group!.replaceAll(".", "/")}/${artifact}/${version}/${artifact}-${version}.pom`, pom(coordinates, dependencies));
    }
    referenceBuild = join(referenceRoot, "build");
    await cp(WRAPPER, referenceBuild, { recursive: true });
    const repository = `repositories { maven { url = uri("${repo}") } }`;
    await write(referenceBuild, "settings.gradle", `buildscript { ${repository} }\nrootProject.name = "fixture"\n`);
    await write(referenceBuild, "buildSrc/build.gradle", `buildscript {
  ${repository}
  dependencies { classpath "fixture:classpath-dep:1.0" }
}
`);
    await write(referenceBuild, "build.gradle", `buildscript {
  ${repository}
  dependencies { classpath "fixture:classpath-dep:1.0" }
}
plugins { id "java" }
${repository}
configurations { defaulted { defaultDependencies { it.add(project.dependencies.create("fixture:defaulted:1.0")) } } }
dependencies {
  implementation "fixture:plain:1.0"
  implementation("fixture:strict") { version { strictly "1.0" } }
  implementation "fixture:wants-strict:1.0"
}
`);
  }, 600_000);

  afterAll(async () => {
    if (referenceRoot !== undefined) await rm(referenceRoot, { recursive: true, force: true });
  });

  it("moves declarations in place, on the buildscript classpath too, leaving a strict pin and recording it as strict", async () => {
    const inventory = await reference({ moves: [
      { name: "fixture:plain", from: "1.0", to: "2.0", locations: IMPLEMENTATION },
      { name: "fixture:classpath-dep", from: "1.0", to: "2.0", locations: [":buildscript.classpath"] },
    ] });
    for (const location of IMPLEMENTATION) {
      // wants-strict asks for strict 3.0, but the build's own strictly 1.0 wins.
      expect(at(inventory, location)).toMatchObject({ resolved: ["plain:2.0", "strict:1.0", "transitive:1.0", "wants-strict:1.0"], declared: ["plain:2.0", "strict:1.0", "wants-strict:1.0"], error: undefined });
    }
    const runtime = inventory.builds[0]!.configurations.find((configuration) => configuration.id === ":runtimeClasspath")!;
    expect(runtime.declared.filter((declared) => declared.strict === true).map((declared) => declared.name)).toEqual(["strict"]);
    expect(at(inventory, ":buildscript.classpath")).toMatchObject({ resolved: ["classpath-dep:2.0"], declared: ["classpath-dep:2.0"] });
  }, 600_000);

  it("refuses to move a strict version, failing the configurations it reaches: the pin is the owner's", async () => {
    const inventory = await reference({ moves: [{ name: "fixture:strict", from: "1.0", to: "2.0", locations: IMPLEMENTATION }] });
    for (const location of IMPLEMENTATION) {
      expect(at(inventory, location).error).toContain("fixture:strict is pinned with strictly(1.0), the owner's pin, which no plan moves");
    }
  }, 600_000);

  it("adds floors through a parent, next to a configuration's defaults", async () => {
    const inventory = await reference({ floors: [
      { name: "fixture:transitive", version: "2.0", reason: "GHSA-test", locations: [":runtimeClasspath"] },
      { name: "fixture:defaulted-extra", version: "1.0", reason: "GHSA-test", locations: [":defaulted"] },
    ] });
    expect(at(inventory, ":runtimeClasspath")).toMatchObject({ resolved: expect.arrayContaining(["transitive:2.0"]), declared: expect.arrayContaining(["transitive:2.0"]) });
    expect(at(inventory, ":compileClasspath").resolved).toContain("transitive:1.0");
    expect(at(inventory, ":defaulted")).toMatchObject({ resolved: ["defaulted-extra:1.0", "defaulted:1.0"], declared: ["defaulted-extra:1.0", "defaulted:1.0"] });
  }, 600_000);

  it("adds floors to the buildscript and settings classpaths directly, which Gradle 9 won't give a parent", async () => {
    const inventory = await reference({ floors: [
      { name: "fixture:classpath-dep", version: "2.0", reason: "GHSA-test", locations: [":buildscript.classpath"] },
      { name: "fixture:classpath-dep", version: "2.0", reason: "GHSA-test", locations: ["settings.classpath"] },
    ] });
    expect(at(inventory, ":buildscript.classpath")).toMatchObject({ resolved: ["classpath-dep:2.0"], declared: ["classpath-dep:1.0", "classpath-dep:2.0"], error: undefined });
    expect(at(inventory, "settings.classpath")).toMatchObject({ resolved: ["classpath-dep:2.0"], declared: ["classpath-dep:2.0"], error: undefined });
  }, 600_000);

  it("moves and floors in a nested build such as buildSrc, under its own location prefix", async () => {
    const inventory = await reference({
      moves: [{ name: "fixture:classpath-dep", from: "1.0", to: "2.0", locations: ["buildSrc/:buildscript.classpath"] }],
      floors: [{ name: "fixture:transitive", version: "2.0", reason: "GHSA-test", locations: ["buildSrc/:buildscript.classpath"] }],
    });
    expect(at(inventory, "buildSrc/:buildscript.classpath")).toMatchObject({ resolved: ["classpath-dep:2.0", "transitive:2.0"], declared: ["classpath-dep:2.0", "transitive:2.0"], error: undefined });
    expect(at(inventory, ":buildscript.classpath")).toMatchObject({ resolved: ["classpath-dep:1.0"], declared: ["classpath-dep:1.0"] });
  }, 600_000);

  it("marks a moved declaration wherever it's inherited, at a configuration the plan doesn't list too, its reason untouched", async () => {
    const inventory = await reference({ moves: [{ name: "fixture:plain", from: "1.0", to: "2.0", locations: [":runtimeClasspath"] }] });
    const plain = (location: string) => inventory.builds[0]!.configurations.find((configuration) => configuration.id === location)!.declared.filter((declared) => declared.name === "plain");
    for (const location of [":runtimeClasspath", ":compileClasspath"]) expect(plain(location)).toEqual([{ group: "fixture", name: "plain", version: "2.0", reason: undefined, moved: true }]);
  }, 600_000);
});

describe.skipIf(process.env["SUPPLY_CHAIN_GRADLE_TESTS"] !== "1")("Gradle against a repository that limits requests", () => {
  it("tells what it answered 429 for apart from what it doesn't have", { timeout: 300_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "supply-chain-gradle-429-"));
    const server = createServer((request, response) => {
      response.statusCode = request.url!.includes("/limited/") ? 429 : 404;
      response.end();
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    try {
      await cp(WRAPPER, root, { recursive: true });
      await writeFile(join(root, "settings.gradle.kts"), 'rootProject.name = "limited"\n');
      await writeFile(join(root, "build.gradle.kts"), `plugins { java }
repositories { maven { url = uri("http://127.0.0.1:${(server.address() as AddressInfo).port}/"); isAllowInsecureProtocol = true } }
dependencies {
  implementation("fixture:limited:1.0")
  implementation("fixture:gone:1.0")
}
`);
      const inventory = await runGradleInventory(root, ["."], "worktree", runProcess);
      const classpath = inventory.builds[0]!.configurations.find((entry) => entry.id === ":runtimeClasspath")!;
      expect(classpath.unresolved.map((entry) => [entry.requested, entry.rateLimited])).toEqual([["fixture:limited:1.0", true], ["fixture:gone:1.0", undefined]]);
      const parsed = parseGradleInventory(JSON.parse(JSON.stringify(inventory)), "worktree", ["."]);
      expect(gradleResolutionProblems(parsed, []).filter((problem) => problem.includes("answered 429"))).toEqual([expect.stringContaining("couldn't resolve fixture:limited:1.0, because")]);
    } finally {
      await new Promise((resolve) => { server.close(resolve); });
      await rm(root, { recursive: true, force: true });
    }
  });
});
