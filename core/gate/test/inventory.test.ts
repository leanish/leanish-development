import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseConfig } from "../src/config.ts";
import { baseSources } from "../src/gate.ts";
import { hasGradleBuild, readInventory, sourcesOf } from "../src/inventory.ts";
import { type Tree, workingTree } from "../src/tree.ts";

const LOCK = JSON.stringify({ lockfileVersion: 3, packages: {} });
const tree = (files: Record<string, string>, id = "head"): Tree => ({ id, read: async (path) => files[path], list: async () => [] });

describe("npm lockfile selection", () => {
  it.each([
    ["package-lock.json", "npm-shrinkwrap.json", undefined],
    ["package-lock.json", "npm-shrinkwrap.json", ["package-lock.json"]],
    ["tools/package-lock.json", "tools/npm-shrinkwrap.json", ["tools/package-lock.json"]],
  ] as const)("refuses selected %s when %s shadows it", async (path, shrinkwrap, lockfiles) => {
    const head = tree({ [path]: LOCK, [shrinkwrap]: LOCK });
    const config = parseConfig(lockfiles === undefined ? {} : { npm: { lockfiles } });
    await expect(sourcesOf(head, config)).rejects.toThrow(
      lockfiles === undefined
        ? "head has npm-shrinkwrap.json: npm installs from the shrinkwrap; list npm-shrinkwrap.json in supply-chain.json npm.lockfiles instead"
        : `${path} in head is shadowed by ${shrinkwrap}: npm installs from the shrinkwrap; list ${shrinkwrap} in supply-chain.json npm.lockfiles instead`,
    );
  });

  it("refuses implicit discovery of a root shrinkwrap without a package lock", async () => {
    await expect(sourcesOf(tree({ "npm-shrinkwrap.json": LOCK }), parseConfig({}))).rejects.toThrow(
      "list npm-shrinkwrap.json in supply-chain.json npm.lockfiles instead",
    );
  });

  it("reads an explicitly selected shrinkwrap even when a package lock is beside it", async () => {
    const head = tree({ "package-lock.json": LOCK, "npm-shrinkwrap.json": LOCK });
    const sources = await sourcesOf(head, parseConfig({ npm: { lockfiles: ["npm-shrinkwrap.json"] } }));
    expect(sources.lockfiles).toEqual(["npm-shrinkwrap.json"]);
    expect((await readInventory(head, sources)).npm.map((lock) => lock.path)).toEqual(["npm-shrinkwrap.json"]);
  });

  it("does not reject a package lock because another directory has a shrinkwrap", async () => {
    const head = tree({ "package-lock.json": LOCK, "tools/npm-shrinkwrap.json": LOCK });
    expect((await sourcesOf(head, parseConfig({}))).lockfiles).toEqual(["package-lock.json"]);
  });

  it.each([
    [{ gradle: { builds: ["app"] } }, ["app"]],
    [{ gradle: { builds: [] } }, []],
  ])("reads a base's lockfiles and Gradle builds from its own settings (%j)", async (sources, builds) => {
    const config = JSON.stringify({ ...sources, npm: { lockfiles: ["tools/package-lock.json"] } });
    const base = tree({ ".github/supply-chain.json": config, "settings.gradle.kts": "", "tools/package-lock.json": LOCK }, "base");
    expect(await baseSources(base, { lockfiles: ["package-lock.json"], gradleBuilds: [] }))
      .toEqual({ lockfiles: ["package-lock.json", "tools/package-lock.json"], gradleBuilds: builds });
  });

  it("falls back to the defaults for a base whose settings don't parse", async () => {
    const base = tree({ ".github/supply-chain.json": JSON.stringify({ gradle: { builds: "app" } }), "settings.gradle.kts": "" }, "base");
    expect((await baseSources(base, { lockfiles: [], gradleBuilds: [] })).gradleBuilds).toEqual(["."]);
  });

  it.each([true, false])("keeps baseline lockfile handling when the shadowed lock exists: %s", async (exists) => {
    const base = tree({ "npm-shrinkwrap.json": LOCK, ...(exists ? { "package-lock.json": LOCK } : {}) }, "base");
    const sources = await baseSources(base, { lockfiles: ["package-lock.json"], gradleBuilds: [] });
    expect(sources.lockfiles).toEqual(["package-lock.json"]);
    expect((await readInventory(base, sources, { missingLockfilesAreEmpty: true })).npm)
      .toEqual([{ path: "package-lock.json", packages: [], bundleProblems: [] }]);
  });
});

describe("whether a Gradle build is still there", () => {
  it("takes a buildSrc's own sources, but not a link to sources outside the repository", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gradle-build-"));
    try {
      const repo = join(dir, "repo");
      await mkdir(join(repo, "app/buildSrc"), { recursive: true });
      await mkdir(join(repo, "lib/buildSrc/src"), { recursive: true });
      await mkdir(join(dir, "outside"));
      await writeFile(join(repo, "lib/buildSrc/src/P.java"), "");
      await writeFile(join(dir, "outside/P.java"), "");
      await symlink(join(dir, "outside"), join(repo, "app/buildSrc/src"));
      expect(await hasGradleBuild(workingTree(repo), "lib/buildSrc")).toBe(true);
      expect(await hasGradleBuild(workingTree(repo), "app/buildSrc")).toBe(false);
      await mkdir(join(repo, "linked"));
      await mkdir(join(dir, "elsewhere/src"), { recursive: true });
      await writeFile(join(dir, "elsewhere/src/P.java"), "");
      await symlink(join(dir, "elsewhere"), join(repo, "linked/buildSrc"));
      await expect(hasGradleBuild(workingTree(repo), "linked/buildSrc")).rejects.toThrow("linked/buildSrc leads outside the repository");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
