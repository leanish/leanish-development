import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SecurityFix } from "@leanish/gate/security-candidates";
import { parseConfig } from "@leanish/gate/config";
import type { GateEnvironment } from "@leanish/gate/gate";
import { gradleLocation, gradleResolutionProblems, type GradleInventory, runGradleInventory } from "@leanish/gate/gradle";
import { gradleSourceIndex } from "@leanish/gate/gradle-sources";
import { runProcess, type RunProcess } from "@leanish/gate/process";
import { workingTree } from "@leanish/gate/tree";
import { fakeFetch } from "@leanish/gate/test/fake-fetch";
import { referenceProblems, referenceTransform } from "@leanish/tool-runtime/gradle-reference";
import type { GradleTransform } from "@leanish/tool-runtime/inventories";
import { withGradleParents } from "../src/gradle-parents.ts";
import { planFor } from "../src/plan.ts";

// secure-it's real-Gradle suites share this file on purpose: vitest runs files in parallel, and two real Gradle
// builds at once made one time out connecting to its daemon in CI. Suites of one file run one after the other.
const WRAPPER = fileURLToPath(new URL("../../core/gate/test/fixtures/gradle-wrapper", import.meta.url));
const REMOVE_FLOORS = fileURLToPath(new URL("../gradle/remove-floors.init.gradle", import.meta.url));

/** group:artifact:version → its dependencies, each a POM-only module. */
const MODULES: Record<string, string[]> = {
  "fixture:plugin-lib:1.0": ["fixture:t:1.0"],
  "fixture:t:1.0": [],
  "fixture:t:2.0": [],
  "fixture:tool:1.0": [],
};

function pom(coordinates: string, dependencies: string[]): string {
  const [group, artifact, version] = coordinates.split(":");
  const deps = dependencies.map((dependency) => {
    const [g, a, v] = dependency.split(":");
    return `<dependency><groupId>${g}</groupId><artifactId>${a}</artifactId><version>${v}</version></dependency>`;
  }).join("");
  return `<project><modelVersion>4.0.0</modelVersion><groupId>${group}</groupId><artifactId>${artifact}</artifactId><version>${version}</version><packaging>pom</packaging><dependencies>${deps}</dependencies></project>`;
}

async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

function at(inventory: GradleInventory, location: string) {
  const found = inventory.builds.flatMap((entry) => entry.configurations.map((configuration) => ({ location: gradleLocation(entry.build, configuration.id), configuration })))
    .find((entry) => entry.location === location)?.configuration;
  if (found === undefined) throw new Error(`no ${location}`);
  return {
    resolved: found.resolved.map((module) => `${module.name}:${module.version}`).sort(),
    declared: found.declared.map((declared) => `${declared.name}:${declared.version}`).sort(),
  };
}

let root: string;
let build: string;

describe.skipIf(process.env["SUPPLY_CHAIN_GRADLE_TESTS"] !== "1")("Gradle floor removal, with real Gradle", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "secure-it-floor-removal-"));
    const repo = join(root, "repo");
    for (const [coordinates, dependencies] of Object.entries(MODULES)) {
      const [group, artifact, version] = coordinates.split(":");
      await write(repo, `${group!.replaceAll(".", "/")}/${artifact}/${version}/${artifact}-${version}.pom`, pom(coordinates, dependencies));
    }
    build = join(root, "build");
    await cp(WRAPPER, build, { recursive: true });
    // Each script classpath resolves while its script compiles, before any project is evaluated.
    const classpath = `buildscript {
  repositories { maven { url = uri("${repo}") } }
  dependencies {
    classpath "fixture:plugin-lib:1.0"
    classpath("fixture:t:2.0") { because("GHSA-t: plugin-lib brings a vulnerable t") }
  }
}
`;
    await write(build, "settings.gradle", `${classpath}rootProject.name = "fixture"\n`);
    // Default dependencies, as plugins such as checkstyle give their tool's configuration.
    await write(build, "build.gradle", `${classpath}plugins { id "java" }
repositories { maven { url = uri("${repo}") } }
// tool also declares its default, lazily as checkstyle's users do; defaultTool relies on it; inheritedTool relies on it beside an inherited dependency;
// lateTool gets tool added after the floor removal ran; guardedTool has a withDependencies action.
def toolDefaults = { dependencies -> dependencies.add(project.dependencies.create("fixture:tool:1.0")) }
configurations {
  tool { defaultDependencies(toolDefaults) }
  defaultTool { defaultDependencies(toolDefaults) }
  toolParent
  inheritedTool { extendsFrom(toolParent); defaultDependencies(toolDefaults) }
  lateTool
  // Changes and clears its own dependencies unless they include tool: on a copy of only what it inherits, it would
  // change and clear those.
  guardedTool {
    extendsFrom(toolParent)
    withDependencies { deps -> if (!deps.any { it.name == "tool" }) { deps.each { it.transitive = false }; deps.clear() } }
  }
}
// After the init script's own projectsEvaluated, where the floor removal runs.
gradle.projectsEvaluated { configurations.lateTool.dependencies.add(project.dependencies.create("fixture:tool:1.0")) }
dependencies {
  tool(providers.provider { "fixture:tool:1.0" })
  tool("fixture:plugin-lib:1.0")
  tool("fixture:t:2.0") { because("GHSA-t: plugin-lib brings a vulnerable t") }
  defaultTool("fixture:t:2.0") { because("GHSA-t: plugin-lib brings a vulnerable t") }
  toolParent("fixture:plugin-lib:1.0")
  inheritedTool("fixture:t:2.0") { because("GHSA-t: plugin-lib brings a vulnerable t") }
  lateTool("fixture:plugin-lib:1.0")
  lateTool("fixture:t:2.0") { because("GHSA-t: plugin-lib brings a vulnerable t") }
  guardedTool("fixture:tool:1.0")
  guardedTool("fixture:t:2.0") { because("GHSA-t: plugin-lib brings a vulnerable t") }
}
`);
    await write(build, "buildSrc/build.gradle", classpath);
  }, 600_000);

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it.each([":buildscript.classpath", "settings.classpath", "buildSrc/:buildscript.classpath"])("removes a floor declared on %s, which resolves before projects are evaluated", async (location) => {
    const file = join(root, `removal-${location.replaceAll("/", "_")}.json`);
    await writeFile(file, JSON.stringify({ repositoryRoot: build, floors: [{ package: "fixture:t", version: "2.0", advisories: ["GHSA-t"], locations: [location] }] }));
    const inventory = await runGradleInventory(build, ["."], "worktree", runProcess, { additionalInitScripts: [REMOVE_FLOORS], systemProperties: { "supplyChain.removeFloors.file": file } });
    expect(at(inventory, location)).toEqual({ resolved: ["plugin-lib:1.0", "t:1.0"], declared: ["plugin-lib:1.0"] });
    // The other classpaths keep their floors.
    for (const other of [":buildscript.classpath", "settings.classpath", "buildSrc/:buildscript.classpath"].filter((each) => each !== location)) {
      expect(at(inventory, other)).toEqual({ resolved: ["plugin-lib:1.0", "t:2.0"], declared: ["plugin-lib:1.0", "t:2.0"] });
    }
  }, 600_000);

  // Once the floor goes, each configuration declares tool once: its own declaration, its default, or the late one.
  it.each([
    [":tool", ["plugin-lib:1.0", "tool:1.0"]],
    [":defaultTool", ["tool:1.0"]],
    [":inheritedTool", ["plugin-lib:1.0", "tool:1.0"]],
    [":lateTool", ["plugin-lib:1.0", "tool:1.0"]],
    [":guardedTool", ["plugin-lib:1.0", "tool:1.0"]],
  ])("removes a floor from %s, declaring its tool once", async (location, declared) => {
    const file = join(root, `removal-${location.slice(1)}.json`);
    await writeFile(file, JSON.stringify({ repositoryRoot: build, floors: [{ package: "fixture:t", version: "2.0", advisories: ["GHSA-t"], locations: [location] }] }));
    const inventory = await runGradleInventory(build, ["."], "worktree", runProcess, { additionalInitScripts: [REMOVE_FLOORS], systemProperties: { "supplyChain.removeFloors.file": file } });
    const resolved = declared.includes("plugin-lib:1.0") ? ["plugin-lib:1.0", "t:1.0", "tool:1.0"] : ["tool:1.0"];
    expect(at(inventory, location)).toEqual({ resolved, declared });
  }, 600_000);
});

const CENTRAL = "https://repo1.maven.org/maven2";

/** group:artifact:version → its dependencies, each a POM-only module: d's versions bring x 1.0, 1.5 and 2.0. */
const PARENT_MODULES: Record<string, string[]> = {
  "fixture:d:1.0": ["fixture:x:1.0"],
  "fixture:d:1.1": ["fixture:x:1.5"],
  "fixture:d:1.2": ["fixture:x:2.0"],
  "fixture:x:1.0": [],
  "fixture:x:1.5": [],
  "fixture:x:2.0": [],
};
/** x below 2.0 has the advisory. */
const AFFECTED: Record<string, string[]> = { "fixture:x@1.0": ["GHSA-x"], "fixture:x@1.5": ["GHSA-x"] };

/** Fake osv-scanner from AFFECTED; d's versions listed and dated (all aged) as Maven Central would. */
function environment(): GateEnvironment {
  const run: RunProcess = async (command, args, options) => {
    if (command !== "osv-scanner") return runProcess(command, args, options);
    if (args[0] === "--version") return { code: 0, stdout: "osv-scanner version: 2.6.0\n", stderr: "" };
    const inventory = JSON.parse(await readFile(args[args.indexOf("--lockfile") + 1]!.replace(/^osv-scanner:/, ""), "utf8")) as {
      results: Array<{ packages: Array<{ package: { name: string; version: string; ecosystem: string } }> }>;
    };
    const packages = inventory.results[0]!.packages.map(({ package: pkg }) => ({
      package: pkg, vulnerabilities: (AFFECTED[`${pkg.name}@${pkg.version}`] ?? []).map((id) => ({ id, summary: id })),
    }));
    return { code: 1, stdout: JSON.stringify({ results: [{ packages }] }), stderr: "" };
  };
  const routes: Parameters<typeof fakeFetch>[0] = {
    [`${CENTRAL}/fixture/d/maven-metadata.xml`]: { text: "<metadata><versioning><versions><version>1.0</version><version>1.1</version><version>1.2</version></versions></versioning></metadata>" },
  };
  for (const coordinates of Object.keys(PARENT_MODULES)) {
    const [, artifact, version] = coordinates.split(":");
    routes[`${CENTRAL}/fixture/${artifact}/${version}/${artifact}-${version}.pom`] = { headers: { "last-modified": "Mon, 01 Jun 2026 00:00:00 GMT" }, text: "<project></project>" };
  }
  return { run, fetch: fakeFetch(routes), now: () => new Date("2026-10-10T12:00:00Z"), osvScanner: "osv-scanner", githubToken: undefined };
}

let parentsRoot: string;
let parentsBuild: string;

describe.skipIf(process.env["SUPPLY_CHAIN_GRADLE_TESTS"] !== "1")("Gradle parents, with real Gradle", () => {
  beforeAll(async () => {
    parentsRoot = await mkdtemp(join(tmpdir(), "secure-it-gradle-parents-"));
    const repo = join(parentsRoot, "repo");
    for (const [coordinates, dependencies] of Object.entries(PARENT_MODULES)) {
      const [group, artifact, version] = coordinates.split(":");
      await write(repo, `${group!.replaceAll(".", "/")}/${artifact}/${version}/${artifact}-${version}.pom`, pom(coordinates, dependencies));
    }
    parentsBuild = join(parentsRoot, "build");
    await cp(WRAPPER, parentsBuild, { recursive: true });
    await write(parentsBuild, "settings.gradle", `rootProject.name = "fixture"\n`);
    await write(parentsBuild, "build.gradle", `plugins { id "java" }
repositories { maven { url = uri("${repo}") } }
dependencies { implementation "fixture:d:1.0" }
`);
  }, 600_000);

  afterAll(async () => {
    if (parentsRoot !== undefined) await rm(parentsRoot, { recursive: true, force: true });
  });

  it("proves d's versions with real reference resolutions and moves it to the first that brings a fixed x", async () => {
    const base = await runGradleInventory(parentsBuild, ["."], "worktree", runProcess);
    const probes: string[] = [];
    // The tool's reference resolution, run unsandboxed on the fixture build.
    const inventories = {
      ofCommit: async (_tree: unknown, change?: { readonly transform?: GradleTransform }): Promise<GradleInventory> => {
        const transform = change!.transform!;
        const plan = join(parentsRoot, `plan-${probes.length}.json`);
        const content = transform.content(parentsBuild) as { moves: Array<{ to: string }> };
        probes.push(content.moves[0]!.to);
        await writeFile(plan, JSON.stringify(content));
        return runGradleInventory(parentsBuild, ["."], "worktree", runProcess, { additionalInitScripts: [transform.initScript], systemProperties: { [transform.property]: plan } });
      },
    };
    const tree = workingTree(parentsBuild);
    const { named } = await gradleSourceIndex(tree);
    const fix: SecurityFix = {
      ecosystem: "Maven", name: "fixture:x", from: "1.0", locations: [":compileClasspath", ":runtimeClasspath", ":testCompileClasspath", ":testRuntimeClasspath"],
      targets: ["GHSA-x"], unfixable: [], malicious: false, severity: "HIGH", to: { version: "2.0", line: "2", aged: true, major: true, blockers: [] }, problem: undefined,
    };
    const fixes = await withGradleParents([fix], { base: tree, gradle: base, named, inventories, env: environment(), config: parseConfig({}) });
    expect(probes).toEqual(["1.1", "1.2"]);
    const plan = await planFor(fixes, { named, lockfiles: new Map(), gradle: base, tagCommit: async () => undefined });
    expect(plan.moves).toEqual([expect.objectContaining({
      name: "fixture:d", from: "1.0", to: "1.2", mechanism: "gradle-declared",
      carries: [expect.objectContaining({ name: "fixture:x", from: ["1.0"], to: ["2.0"] })],
    })]);
  }, 600_000);
});


describe.skipIf(process.env["SUPPLY_CHAIN_GRADLE_TESTS"] !== "1")("young Gradle fixes, with real Gradle offline", () => {
  let fixtureRoot: string;
  let fixtureBuild: string;
  const offline: RunProcess = (command, args, options) => runProcess(process.env["SUPPLY_CHAIN_GRADLE_BIN"] ?? command,
    ["--offline", "--gradle-user-home", join(fixtureRoot, "gradle-home"), ...args], options);

  beforeAll(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), "secure-it-held-gradle-"));
    // Its own Gradle home keeps the module cache apart, but a new home also makes the wrapper download its distribution,
    // --offline or not, the likely source of the read timeouts that failed CI. A distribution already on the machine is
    // shared instead. Absolute, as a link's relative target would resolve from the link, not from here.
    const dists = resolve(process.env["GRADLE_USER_HOME"] ?? join(homedir(), ".gradle"), "wrapper", "dists");
    if (existsSync(dists)) {
      await mkdir(join(fixtureRoot, "gradle-home", "wrapper"), { recursive: true });
      await symlink(dists, join(fixtureRoot, "gradle-home", "wrapper", "dists"));
    }
    const repo = join(fixtureRoot, "repo");
    for (const version of ["1.0.0", "1.0.1"]) {
      for (const name of ["a", "b"]) await write(repo, `g/${name}/${version}/${name}-${version}.pom`,
        pom(`g:${name}:${version}`, name === "a" ? [`g:b:${version}`] : []));
    }
    fixtureBuild = join(fixtureRoot, "build");
    await cp(WRAPPER, fixtureBuild, { recursive: true });
    await write(fixtureBuild, "settings.gradle", 'rootProject.name = "held-fixture"\n');
    await write(fixtureBuild, "build.gradle", `plugins { id "java" }
repositories { maven { url = uri("${repo}") } }
configurations.configureEach { resolutionStrategy.failOnVersionConflict() }
dependencies { implementation "g:a:1.0.0"; implementation "g:b:1.0.0" }
`);
  });

  afterAll(async () => {
    if (fixtureRoot !== undefined) await rm(fixtureRoot, { recursive: true, force: true });
  });

  it("resolves the aligned security moves together, but refuses either half", async () => {
    const base = await runGradleInventory(fixtureBuild, ["."], "base", offline);
    expect(gradleResolutionProblems(base, [])).toEqual([]);
    const moves = ["a", "b"].map((name) => ({ name: `g:${name}`, from: "1.0.0", to: "1.0.1", locations: [":compileClasspath", ":runtimeClasspath", ":testCompileClasspath", ":testRuntimeClasspath"] }));
    for (const selected of [[moves[0]!], [moves[1]!], moves]) {
      const transform = referenceTransform(selected, []);
      const file = join(fixtureRoot, "reference.json");
      await writeFile(file, JSON.stringify(transform.content(fixtureBuild)));
      const inventory = await runGradleInventory(fixtureBuild, ["."], "reference", offline, {
        additionalInitScripts: [transform.initScript], systemProperties: { [transform.property]: file },
      });
      const failures = gradleResolutionProblems(inventory, []);
      if (selected.length === 1) {
        // Gradle reports failOnVersionConflict as both requested versions left unresolved, not by the word "conflict";
        // the joint case below resolving proves the fixture itself is complete.
        expect(failures.join("\n")).toMatch(/couldn't resolve g:b:1\.0\.0/);
        expect(failures.join("\n")).toMatch(/couldn't resolve g:b:1\.0\.1/);
      } else {
        expect(failures).toEqual([]);
        expect(referenceProblems(base, inventory, selected, [])).toEqual([]);
        expect(at(inventory, ":runtimeClasspath").resolved).toEqual(["a:1.0.1", "b:1.0.1"]);
      }
    }
  }, 600_000);
});
