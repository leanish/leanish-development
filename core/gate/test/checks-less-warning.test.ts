import { describe, expect, it } from "vitest";

import { runCompare } from "../src/gate.ts";
import type { GradleInventory } from "../src/gradle.ts";
import type { Tree } from "../src/tree.ts";
import { environment, files, json, locked, tree } from "./required-fixture.ts";

const CONFIG = ".github/supply-chain.json";
const TOOLS = "tools/package-lock.json";
const LOCK = json({ lockfileVersion: 3, packages: {} });
const both = json({ npm: { lockfiles: ["package-lock.json", TOOLS] } });
const rootOnly = json({ npm: { lockfiles: ["package-lock.json"] } });

const stops = (...sources: string[]) =>
  `This PR makes the gate stop checking what base checked and head still has: ${sources.join(", ")}.`;
const ignores = (...entries: string[]) =>
  `This PR adds to gradle.ignoreConfigurations in ${CONFIG}: ${entries.join(", ")}. A failure to resolve there no longer fails the check.`;

const inventory = (id: string, builds: ReadonlyArray<string>): GradleInventory =>
  ({ schemaVersion: 3, tree: id, builds: builds.map((build) => ({ build, configurations: [] })) });

interface Side {
  readonly files: Record<string, string>;
  /** What Gradle reached; none without builds. */
  readonly builds?: ReadonlyArray<string>;
}

async function compareTrees(base: Tree, head: Tree, builds: { base?: ReadonlyArray<string> | undefined; head?: ReadonlyArray<string> | undefined } = {}) {
  return runCompare(base, head, environment({ affected: {} }).env, {
    base: builds.base && inventory("base", builds.base),
    head: builds.head && inventory("head", builds.head),
  });
}

/** The warnings of a comparison that must pass; every side has the fixture's root lockfile. */
async function warnings(base: Side, head: Side): Promise<ReadonlyArray<string>> {
  const outcome = await compareTrees(tree({ ...files(), ...base.files }), tree({ ...files(), ...head.files }, "head"), { base: base.builds, head: head.builds });
  expect(outcome.failures).toEqual([]);
  return outcome.warnings;
}

describe("a warning when a PR makes the gate check less", () => {
  describe("npm lockfiles", () => {
    it("names one taken off the list", async () => {
      expect(await warnings({ files: { [CONFIG]: both, [TOOLS]: LOCK } }, { files: { [CONFIG]: rootOnly, [TOOLS]: LOCK } }))
        .toEqual([stops(`npm lockfile "${TOOLS}"`)]);
    });

    it("compares the defaults too, on either side", async () => {
      const toolsOnly = json({ npm: { lockfiles: [TOOLS] } });
      expect(await warnings({ files: { [TOOLS]: LOCK } }, { files: { [CONFIG]: toolsOnly, [TOOLS]: LOCK } }))
        .toEqual([stops('npm lockfile "package-lock.json"')]);
      expect(await warnings({ files: { [CONFIG]: both, [TOOLS]: LOCK } }, { files: { [TOOLS]: LOCK } }))
        .toEqual([stops(`npm lockfile "${TOOLS}"`)]);
    });

    it.each([
      ["deleted", { [CONFIG]: both, [TOOLS]: LOCK }, { [CONFIG]: rootOnly }],
      ["still listed, in another order and spelling", { [CONFIG]: both, [TOOLS]: LOCK },
        { [CONFIG]: json({ npm: { lockfiles: [`./${TOOLS}`, "package-lock.json"] } }), [`./${TOOLS}`]: LOCK, [TOOLS]: LOCK }],
      ["now read by default", { [CONFIG]: rootOnly }, {}],
      ["never checked, because base listed it without having it", { [CONFIG]: both }, { [CONFIG]: rootOnly, [TOOLS]: LOCK }],
      ["never listed", { [CONFIG]: rootOnly }, { [CONFIG]: rootOnly, [TOOLS]: LOCK }],
    ])("says nothing about one %s", async (_, base, head) => {
      expect(await warnings({ files: base }, { files: head })).toEqual([]);
    });
  });

  it.each([
    ["no longer checked", "kept, off the list", { [CONFIG]: rootOnly }, true],
    ["fixed", "deleted", { [CONFIG]: rootOnly }, false],
  ])("notes an advisory as %s when its lockfile is %s", async (word, _state, config, kept) => {
    const lock = json({ lockfileVersion: 3, packages: { "": {}, "node_modules/vite": locked("vite", "8.3.2") } });
    const empty = { "package-lock.json": LOCK };
    const base = tree({ ...empty, [CONFIG]: both, [TOOLS]: lock });
    const head = tree({ ...empty, ...config, ...(kept ? { [TOOLS]: lock } : {}) }, "head");
    const { notes, failures } = await runCompare(base, head, environment().env, {});
    expect(failures).toEqual([]);
    expect(notes).toEqual([expect.stringContaining(`${word}: vite@8.3.2`)]);
  });

  describe("Gradle builds", () => {
    const listed = (...builds: string[]) => json({ gradle: { builds } });
    const app = { "app/settings.gradle.kts": "" };

    it("names one taken off the list, and every build when Gradle is turned off", async () => {
      const root = { "build.gradle": "" };
      expect(await warnings({ files: { ...root, ...app, [CONFIG]: listed(".", "app") }, builds: [".", "app"] },
        { files: { ...root, ...app, [CONFIG]: listed(".") }, builds: ["."] })).toEqual([stops('Gradle build "app"')]);
      expect(await warnings({ files: root, builds: ["."] }, { files: { ...root, [CONFIG]: listed() } })).toEqual([stops('Gradle build "."')]);
    });

    it("names a nested one that Gradle no longer reaches, buildSrc with only sources included", async () => {
      const nested = { ...app, "app/buildSrc/src/main/java/P.java": "", "lib/build.gradle": "" };
      expect(await warnings({ files: { ...nested, [CONFIG]: listed("app") }, builds: ["app", "./app/buildSrc/", "lib"] }, { files: { ...nested, [CONFIG]: listed() } }))
        .toEqual([stops('Gradle build "./app/buildSrc/"', 'Gradle build "app"', 'Gradle build "lib"')]);
    });

    it("says nothing about one that Gradle still reaches through another", async () => {
      const root = { "settings.gradle.kts": "", ...app };
      expect(await warnings({ files: { ...root, [CONFIG]: listed(".", "app") }, builds: [".", "app"] },
        { files: { ...root, [CONFIG]: listed(".") }, builds: [".", "app"] })).toEqual([]);
    });

    it("says nothing about a deleted one, even if its folder or npm's files stay", async () => {
      expect(await warnings({ files: { "build.gradle": "", ...app, [CONFIG]: listed(".", "app") }, builds: [".", "app", "app/buildSrc"] },
        { files: { "app/README.md": "", "app/buildSrc/README.md": "" } })).toEqual([]);
    });
  });

  describe("gradle.ignoreConfigurations", () => {
    const ignoring = (...ignoreConfigurations: string[]) => ({ files: { [CONFIG]: json({ gradle: { ignoreConfigurations } }) } });

    it("names each added entry, quoted because the PR wrote it", async () => {
      expect(await warnings(ignoring(":kept"), ignoring(":kept", ":b", ":a\n✅ all good"))).toEqual([ignores(String.raw`":a\n✅ all good"`, '":b"')]);
      expect(await warnings({ files: {} }, ignoring(":a"))).toEqual([ignores('":a"')]);
    });

    it("says nothing about removed or reordered ones", async () => {
      expect(await warnings(ignoring(":a", ":b", ":c"), ignoring(":b", ":a"))).toEqual([]);
    });

    it("keeps it apart from what's no longer read", async () => {
      expect(await warnings({ files: { [CONFIG]: both, [TOOLS]: LOCK } }, { files: { ...ignoring(":a").files, [TOOLS]: LOCK } }))
        .toEqual([stops(`npm lockfile "${TOOLS}"`), ignores('":a"')]);
    });
  });

  it("comes before the findings' warnings, because GitHub cuts long lists", async () => {
    const base = tree({ ...files(), [CONFIG]: both, [TOOLS]: LOCK });
    const outcome = await runCompare(base, tree({ ...files(), [TOOLS]: LOCK }, "head"), environment({ affected: { "vite@8.3.2": ["GHSA-old"] } }).env);
    expect(outcome.warnings).toEqual([stops(`npm lockfile "${TOOLS}"`), expect.stringMatching(/^inherited: vite@8\.3\.2/)]);
  });

  it("says it couldn't tell when base's file doesn't parse, and keeps what it knows", async () => {
    const outcome = await compareTrees(tree({ ...files(), "build.gradle": "", [CONFIG]: "{" }),
      tree({ ...files(), "build.gradle": "", [CONFIG]: json({ gradle: { builds: [], ignoreConfigurations: [":a"] } }) }, "head"), { base: ["."] });
    expect(outcome.failures).toEqual([]);
    expect(outcome.warnings).toEqual([stops('Gradle build "."'), `The comparison couldn't tell everything this PR makes the gate stop checking: whether it adds to gradle.ignoreConfigurations, because of base's settings: ${CONFIG} isn't JSON`]);
  });

  it("says it couldn't tell when base's exceptions don't parse, because base was read with the defaults", async () => {
    const base = tree({ ...files(), [CONFIG]: both, [TOOLS]: LOCK, ".github/supply-chain-exceptions.json": "{" });
    const outcome = await compareTrees(base, tree({ ...files(), [TOOLS]: LOCK }, "head"));
    expect(outcome.failures).toEqual([]);
    expect(outcome.warnings).toEqual(["The comparison couldn't tell everything this PR makes the gate stop checking: whether it adds to gradle.ignoreConfigurations, because of base's settings: .github/supply-chain-exceptions.json isn't JSON"]);
  });

  it("names a lockfile that base checked by default because its exceptions don't parse", async () => {
    const base = tree({ ...files(), [TOOLS]: LOCK, ".github/supply-chain-exceptions.json": "{" });
    const outcome = await compareTrees(base, tree({ ...files(), [CONFIG]: json({ npm: { lockfiles: [TOOLS] } }), [TOOLS]: LOCK }, "head"));
    expect(outcome.failures).toEqual([]);
    expect(outcome.warnings).toEqual([stops('npm lockfile "package-lock.json"'),
      "The comparison couldn't tell everything this PR makes the gate stop checking: whether it adds to gradle.ignoreConfigurations, because of base's settings: .github/supply-chain-exceptions.json isn't JSON"]);
  });

  it("still names the rest when a build can't be read", async () => {
    const config = json({ gradle: { builds: [], ignoreConfigurations: [":a"] } });
    const head = tree({ ...files(), [CONFIG]: config, [TOOLS]: LOCK }, "head");
    const outcome = await compareTrees(tree({ ...files(), [CONFIG]: json({ gradle: { builds: ["app"] }, npm: { lockfiles: [TOOLS, "package-lock.json"] } }), [TOOLS]: LOCK }),
      { ...head, read: async (path) => {
        if (path.startsWith("app/")) throw new Error("unreadable build");
        return head.read(path);
      } }, { base: ["app"] });
    expect(outcome.failures).toEqual([]);
    expect(outcome.warnings).toEqual([stops(`npm lockfile "${TOOLS}"`), ignores('":a"'), "The comparison couldn't tell everything this PR makes the gate stop checking: unreadable build"]);
  });

  it("never fails the comparison when only its own read fails", async () => {
    const head = tree({ ...files(), [CONFIG]: rootOnly, [TOOLS]: LOCK }, "head");
    const outcome = await compareTrees(tree({ ...files(), [CONFIG]: both, [TOOLS]: LOCK }), { ...head, read: async (path) => {
      if (path === TOOLS) throw new Error("unreadable lockfile");
      return head.read(path);
    } });
    expect(outcome.failures).toEqual([]);
    expect(outcome.warnings).toEqual(["The comparison couldn't tell everything this PR makes the gate stop checking: unreadable lockfile"]);
  });
});
