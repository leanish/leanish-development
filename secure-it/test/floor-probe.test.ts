import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type Floor, FLOORS_PATH, parseFloors } from "@leanish/gate/floors";
import type { GateEnvironment } from "@leanish/gate/gate";
import { versionKey } from "@leanish/gate/package-version";
import type { RunProcess } from "@leanish/gate/process";
import { Snapshot } from "@leanish/gate/snapshot";
import { takeSnapshot } from "@leanish/gate/take-snapshot";
import type { Tree } from "@leanish/gate/tree";
import type { ToolRunContext } from "@leanish/tool-runtime/command";
import { unlockedGradle } from "../src/floor-gradle.ts";
import { probeInCopy } from "../src/floor-probe.ts";
import { selectRemovals } from "../src/floor-removal.ts";

vi.mock("../src/floor-gradle.ts", () => ({ unlockedGradle: vi.fn(async () => undefined) }));
vi.mock("@leanish/gate/take-snapshot", () => ({ takeSnapshot: vi.fn(async (packages) => new Snapshot(new Map(packages.map((pkg: Parameters<typeof versionKey>[0]) => [versionKey(pkg), []])), [], new Date("2026-10-07"))) }));
const dirs: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const raw = { ecosystem: "npm", package: "lib", version: "2.0.0", declaredIn: "package.json", selector: ["lib"],
  purpose: "security", advisories: ["CVE-2026-12345"], reason: "security", added: "2026-10-01" };
const floors = parseFloors({ floors: [raw] });
const ENV = { run: async () => { throw new Error("not expected"); }, fetch: async () => { throw new Error("no network"); }, now: () => new Date("2026-10-07"), osvScanner: "osv", githubToken: undefined } as GateEnvironment;
const NEW_LOCK = JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { parent: "^1.0.0" } }, "node_modules/parent": { version: "1.1.0" }, "node_modules/lib": { version: "2.1.0" } } });

const lockWith = (lib: string, parent: object = {}): string => JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { parent: "^1.0.0" } }, "node_modules/parent": { version: "1.2.0", ...parent }, "node_modules/lib": { version: lib } } });

async function fixture(options: { unlocked?: string; shrinkwrap?: boolean; exclude?: string[]; version?: string; rewrite?: boolean; fail?: boolean; missingLock?: boolean; strayLock?: boolean; otherLock?: string } = {}) {
  const dir = await mkdtemp(join(process.cwd(), ".floor-probe-"));
  dirs.push(dir);
  const lock = options.shrinkwrap ? "npm-shrinkwrap.json" : "package-lock.json";
  const alternate = options.shrinkwrap ? "package-lock.json" : "npm-shrinkwrap.json";
  const data: Record<string, string> = {
    [FLOORS_PATH]: JSON.stringify({ floors: [raw] }), "package.json": JSON.stringify({ scripts: { test: "vitest" }, dependencies: { parent: "^1.0.0" }, overrides: { lib: "2.0.0" } }),
    [lock]: JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/lib": { version: "2.0.0" } } }),
    ".github/supply-chain.json": JSON.stringify({ npm: { lockfiles: [lock, ...options.otherLock === undefined ? [] : ["tools/package-lock.json"]] } }),
  };
  await mkdir(join(dir, ".github"));
  if (options.otherLock !== undefined) {
    data["tools/package-lock.json"] = options.otherLock;
    await mkdir(join(dir, "tools"));
  }
  for (const [path, text] of Object.entries(data)) {
    if (!(options.missingLock && path === lock)) await writeFile(join(dir, path), text);
  }
  // An unconfigured alternate lockfile must not influence the resolution.
  await writeFile(join(dir, alternate), "stale lock");
  const tree: Tree = { id: "base", read: async (path) => data[path], list: async () => [] };
  const context = { workingCopy: { projectId: "acme/widget", path: dir, gitDir: join(dir, "metadata"), headSha: "a".repeat(40), branch: "main" },
    releaseAgeDays: 7, releaseAgeExclude: options.exclude ?? [], isolation: { readDenied: [], env: {}, buildCacheRoot: "/tmp/secure-it-test-cache" }, now: new Date("2026-10-07") } as unknown as ToolRunContext;
  const calls: string[][] = [];
  let installs = 0;
  const run: RunProcess = async (command, args, opts) => {
    expect(command).toBe("codex");
    expect(args[0]).toBe("sandbox");
    expect(opts?.cwd).toBe(dir);
    const npm = [...args.slice(args.indexOf("--") + 1)];
    calls.push(npm);
    if (npm[1] === "--version") return { code: 0, stdout: options.version ?? "11.20.0", stderr: "" };
    await expect(readFile(join(dir, alternate))).rejects.toMatchObject({ code: "ENOENT" });
    if (++installs === 1 && !options.fail) {
      // First without any lock: npm writes a package-lock.json, whichever format is configured.
      await expect(readFile(join(dir, lock))).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(join(dir, "package-lock.json"), options.unlocked ?? lockWith("2.1.0"));
      return { code: 0, stdout: "", stderr: "" };
    }
    // Then npm reconciles the base's own lock: only the override is gone, and the other format can't shadow it.
    if (!options.fail) expect(await readFile(join(dir, lock), "utf8")).toBe(data[lock]);
    expect(JSON.parse(await readFile(join(dir, "package.json"), "utf8"))).toEqual({ scripts: { test: "vitest" }, dependencies: { parent: "^1.0.0" } });
    if (options.fail) return { code: 1, stdout: "", stderr: "no eligible version" };
    // npm updates the lock it found in place, a shrinkwrap included.
    await writeFile(join(dir, lock), NEW_LOCK);
    if (options.strayLock) await writeFile(join(dir, alternate), "{}");
    if (options.rewrite) await writeFile(join(dir, "package.json"), "{}");
    return { code: 0, stdout: "", stderr: "" };
  };
  return { context, tree, dir, calls, run, lock };
}

describe("sandboxed npm floor proof on the base's lock and without it", () => {
  it.each([false, true])("keeps the configured lock, drops the other format, resolves under the window, and returns exact bytes (shrinkwrap=%s)", async (shrinkwrap) => {
    const f = await fixture({ shrinkwrap, exclude: ["@leanish/*"] });
    const result = await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
    expect(f.calls).toEqual([
      ["npm", "--version"],
      ["npm", "install", "--package-lock-only", "--ignore-scripts", "--audit=false", "--fund=false", "--min-release-age=7", "--min-release-age-exclude=@leanish/*"],
      ["npm", "install", "--package-lock-only", "--ignore-scripts", "--audit=false", "--fund=false", "--min-release-age=7", "--min-release-age-exclude=@leanish/*"],
    ]);
    expect([...result.files.keys()].sort()).toEqual([FLOORS_PATH, f.lock, "package.json"].sort());
    expect(result.files.get(f.lock)).toBe(NEW_LOCK);
    expect(JSON.parse(result.files.get(FLOORS_PATH)!)).toEqual({ floors: [] });
    expect(takeSnapshot).toHaveBeenCalledTimes(2);
    expect(vi.mocked(takeSnapshot).mock.calls[0]?.[0]).toEqual(expect.arrayContaining([expect.objectContaining({ name: "lib", version: "2.1.0" })]));
    expect(unlockedGradle).toHaveBeenCalledOnce();
    expect(result.problems).toEqual([]);
    expect(result.findings).toEqual([]);
  });
  it("judges the version npm picks without the lock too, while publishing the base's lock reconciled", async () => {
    const f = await fixture({ unlocked: lockWith("2.0.5") });
    vi.mocked(takeSnapshot).mockImplementationOnce(async (packages) => new Snapshot(new Map(packages.map((pkg) => [versionKey(pkg), pkg.version === "2.0.5"
      ? [{ id: "CVE-2026-12345", ids: ["CVE-2026-12345"], source: "osv" as const, malicious: false, summary: undefined, severity: undefined }] : []])), [], new Date()));
    const result = await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
    expect(result.files.get(f.lock)).toBe(NEW_LOCK);
    expect(result.findings).toEqual([expect.objectContaining({ name: "lib", version: "2.0.5" })]);
    const { plan, notes } = await selectRemovals(floors, async () => result, (text) => text);
    expect(plan).toBeUndefined();
    expect(notes).toEqual(["lib in package.json: floor retained (without it, lib@2.0.5 can be resolved, which has CVE-2026-12345)"]);
  });
  describe("a finding only the resolution without the lock has", () => {
    const affected = (name: string, version: string, id: string) => async (packages: Parameters<typeof takeSnapshot>[0]) =>
      new Snapshot(new Map(packages.map((pkg) => [versionKey(pkg), pkg.name === name && pkg.version === version
        ? [{ id, ids: [id], source: "osv" as const, malicious: false, summary: undefined, severity: undefined }] : []])), [], new Date());
    it.each([
      ["the floor's own package, under an advisory the floor doesn't record", "lib", "2.0.5", "CVE-2026-99999"],
      ["another package", "parent", "1.2.0", "CVE-2026-77777"],
    ])("keeps the floor for %s", async (_, name, version, id) => {
      const f = await fixture({ unlocked: lockWith("2.0.5") });
      const judged = affected(name, version, id);
      vi.mocked(takeSnapshot).mockImplementationOnce(judged).mockImplementationOnce(judged);
      const result = await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
      expect(result.problems).toEqual([expect.stringContaining(`npm without the lockfile: new: ${name}@${version}: ${id}`)]);
      const { plan } = await selectRemovals(floors, async () => result, (text) => text);
      expect(plan).toBeUndefined();
    });
    it("keeps the floor for its own advisory when only the second snapshot reports it", async () => {
      const f = await fixture({ unlocked: lockWith("2.0.5") });
      const none = affected("none", "0.0.0", "none");
      vi.mocked(takeSnapshot).mockImplementationOnce(none).mockImplementationOnce(affected("lib", "2.0.5", "CVE-2026-12345"));
      const result = await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
      expect(result.problems).toEqual([]);
      const { plan, notes } = await selectRemovals(floors, async () => result, (text) => text);
      expect(plan).toBeUndefined();
      expect(notes).toEqual(["lib in package.json: floor retained (without it, lib@2.0.5 can be resolved, which has CVE-2026-12345)"]);
    });
    it("looks up every configured npm package, unchanged ones included, on both sides", async () => {
      const untouched = JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/untouched": { version: "1.0.0" } } });
      const f = await fixture({ otherLock: untouched });
      await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
      const asked = vi.mocked(takeSnapshot).mock.calls[1]![0].map((pkg) => `${pkg.name}@${pkg.version}`);
      expect(asked.sort()).toEqual(["lib@2.0.0", "lib@2.1.0", "parent@1.2.0", "untouched@1.0.0", "untouched@1.0.0"]);
    });
    it("isn't looked for when the floor's own advisory already keeps it", async () => {
      const f = await fixture({ unlocked: lockWith("2.0.5") });
      vi.mocked(takeSnapshot).mockImplementationOnce(affected("lib", "2.0.5", "CVE-2026-12345"));
      expect((await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run)).findings).toHaveLength(1);
      expect(takeSnapshot).toHaveBeenCalledOnce();
    });
    it("keeps the floor for a finding the base has on another version, which the gate would let the new one inherit", async () => {
      const f = await fixture({ otherLock: JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/parent": { version: "1.1.0" } } }) });
      vi.mocked(takeSnapshot).mockImplementationOnce(affected("none", "0.0.0", "none")).mockImplementationOnce(async (packages) =>
        new Snapshot(new Map(packages.map((pkg) => [versionKey(pkg), pkg.name === "parent"
          ? [{ id: "CVE-2026-77777", ids: ["CVE-2026-77777"], source: "osv" as const, malicious: false, summary: undefined, severity: undefined }] : []])), [], new Date()));
      expect((await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run)).problems).toEqual([expect.stringContaining("npm without the lockfile: new: parent@1.2.0: CVE-2026-77777")]);
    });
    it.each([
      ["in the same lockfile", "2.0.0", {}],
      ["in another configured lockfile", "2.0.5", { otherLock: lockWith("2.0.5") }],
    ])("doesn't keep the floor for a finding on a version the base already has %s", async (_, version, options) => {
      const f = await fixture({ ...options, unlocked: lockWith(version) });
      const judged = affected("lib", version, "CVE-2026-99999");
      vi.mocked(takeSnapshot).mockImplementationOnce(judged).mockImplementationOnce(judged);
      expect((await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run)).problems).toEqual([]);
    });
  });
  it("keeps the floor when the resolution without the lock doesn't record what a package bundles", async () => {
    const f = await fixture({ unlocked: lockWith("2.1.0", { bundleDependencies: ["lib"] }) });
    const result = await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
    expect(result.problems).toEqual([expect.stringMatching(/^package-lock\.json resolved from scratch: node_modules\/parent ships lib/)]);
  });
  it("refuses a configured lock missing from the copy before running npm, and a lock of the other format npm left", async () => {
    const missing = await fixture({ missingLock: true });
    await expect(probeInCopy(missing.context, missing.dir, missing.tree, floors, ENV, missing.run)).rejects.toThrow("package-lock.json: floor removal needs the configured lockfile");
    expect(missing.calls).toEqual([]);
    const stray = await fixture({ shrinkwrap: true, strayLock: true });
    await expect(probeInCopy(stray.context, stray.dir, stray.tree, floors, ENV, stray.run)).rejects.toThrow("npm wrote package-lock.json next to the configured npm-shrinkwrap.json");
  });
  it("checks npm exclusion support before resolution, and adds no exclusion beyond the trusted ones", async () => {
    const old = await fixture({ exclude: ["@leanish/*"], version: "11.14.1" });
    await expect(probeInCopy(old.context, old.dir, old.tree, floors, ENV, old.run)).rejects.toThrow("npm >= 11.17.0");
    expect(old.calls).toEqual([["npm", "--version"]]);
    const supported = await fixture();
    await probeInCopy(supported.context, supported.dir, supported.tree, floors, ENV, supported.run);
    expect(supported.calls).toHaveLength(2);
    expect(supported.calls.flat().some((arg) => arg.startsWith("--min-release-age-exclude="))).toBe(false);
  });
  it("fails closed on npm errors or a rewritten manifest", async () => {
    const failed = await fixture({ fail: true });
    await expect(probeInCopy(failed.context, failed.dir, failed.tree, floors, ENV, failed.run)).rejects.toThrow("no eligible version");
    const rewritten = await fixture({ rewrite: true });
    await expect(probeInCopy(rewritten.context, rewritten.dir, rewritten.tree, floors, ENV, rewritten.run)).rejects.toThrow("rewrote the planned manifest");
  });
  it("reports incomplete snapshots and includes affected aliases in the proof", async () => {
    const f = await fixture();
    vi.mocked(takeSnapshot).mockImplementationOnce(async (packages) => new Snapshot(new Map(packages.map((pkg) => [versionKey(pkg), pkg.name === "lib"
      ? [{ id: "GHSA-rq7h-c2jc-7f22", ids: ["GHSA-rq7h-c2jc-7f22", "CVE-2026-12345"], source: "osv" as const, malicious: false, summary: undefined, severity: undefined }] : []])), ["unreadable repository advisory"], new Date()));
    const result = await probeInCopy(f.context, f.dir, f.tree, floors, ENV, f.run);
    expect(result.findings).toContainEqual(expect.objectContaining({ name: "lib", ids: expect.arrayContaining(["CVE-2026-12345"]) }));
    expect(result.problems).toEqual(["unreadable repository advisory"]);
  });
  it("rejects traversal and unsupported npm declaration files before starting any process", async () => {
    const f = await fixture();
    const unsafe: Floor = { ...floors[0]!, declaredIn: "../package.json" };
    await expect(probeInCopy(f.context, f.dir, f.tree, [unsafe], ENV, f.run)).rejects.toThrow("unsafe floor declaration path");
    expect(f.calls).toEqual([]);
    await expect(probeInCopy(f.context, f.dir, f.tree, [{ ...floors[0]!, declaredIn: "extra.json" }], ENV, f.run)).rejects.toThrow("must be declared in package.json");
    expect(f.calls).toEqual([]);
  });
});
