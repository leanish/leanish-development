import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { PackageVersion } from "@leanish/gate/package-version";
import type { RepositorySource } from "@leanish/gate/repository-advisories";
import { type CoverageState, coverageTransitions, FileCoverageStore } from "../src/coverage-loss.ts";

const pkg = (name: string, version: string): PackageVersion => ({ ecosystem: "npm", name, version });
const sources = (entries: ReadonlyArray<[string, string, RepositorySource]>) => new Map(entries.map(([name, version, source]) => [`npm|${name}|${version}`, source]));
const read = (repo: string): RepositorySource => ({ repo, readable: true });
const gone = (repo: string): RepositorySource => ({ repo, readable: false });
const none: RepositorySource = { repo: undefined, readable: false };
const state = (readable: Record<string, string>): CoverageState => ({ version: 1, readable });

describe("coverage transitions", () => {
  it("records a baseline on the first run without warning", () => {
    const result = coverageTransitions(undefined, [pkg("a", "1.0.0"), pkg("b", "1.0.0")], sources([["a", "1.0.0", read("acme/a")], ["b", "1.0.0", none]]));
    expect(result).toEqual({ lost: [], next: state({ "npm|a": "acme/a" }) });
  });

  it("warns once when a present package's readable source becomes unreadable or unmapped, and re-arms on recovery", () => {
    const previous = state({ "npm|a": "acme/a", "npm|b": "acme/b" });
    const lost = coverageTransitions(previous, [pkg("a", "1.0.0"), pkg("b", "2.0.0")], sources([["a", "1.0.0", gone("acme/a")], ["b", "2.0.0", none]]));
    expect(lost).toEqual({
      lost: [
        { ecosystem: "npm", name: "a", previousRepository: "acme/a", reason: "source repository acme/a isn't readable" },
        { ecosystem: "npm", name: "b", previousRepository: "acme/b", reason: "no GitHub source repository found" },
      ],
      next: state({}),
    });
    const again = coverageTransitions(lost.next, [pkg("a", "1.0.0")], sources([["a", "1.0.0", gone("acme/a")]]));
    expect(again.lost).toEqual([]);
    const recovered = coverageTransitions(again.next, [pkg("a", "1.0.0")], sources([["a", "1.0.0", read("acme/a")]]));
    expect(recovered).toEqual({ lost: [], next: state({ "npm|a": "acme/a" }) });
    expect(coverageTransitions(recovered.next, [pkg("a", "1.0.0")], sources([["a", "1.0.0", none]])).lost).toHaveLength(1);
  });

  it("counts a package readable while any of its versions is, and forgets absent packages", () => {
    const previous = state({ "npm|a": "acme/a", "npm|gone": "acme/gone" });
    const result = coverageTransitions(previous, [pkg("a", "1.0.0"), pkg("a", "2.0.0")], sources([["a", "1.0.0", none], ["a", "2.0.0", read("acme/a-next")]]));
    expect(result).toEqual({ lost: [], next: state({ "npm|a": "acme/a-next" }) });
  });

  it("keeps a package's baseline while a version without source evidence could still be readable", () => {
    expect(coverageTransitions(state({ "npm|a": "acme/a" }), [pkg("a", "1.0.0")], new Map())).toEqual({ lost: [], next: state({ "npm|a": "acme/a" }) });
    const partial = coverageTransitions(state({ "npm|a": "acme/a" }), [pkg("a", "1.0.0"), pkg("a", "2.0.0")], sources([["a", "1.0.0", none]]));
    expect(partial).toEqual({ lost: [], next: state({ "npm|a": "acme/a" }) });
  });

  it("picks the same repository on every run when several versions are readable", () => {
    const result = coverageTransitions(undefined, [pkg("a", "1.0.0"), pkg("a", "2.0.0")], sources([["a", "2.0.0", read("acme/b")], ["a", "1.0.0", read("acme/a")]]));
    expect(result.next).toEqual(state({ "npm|a": "acme/a" }));
  });
});

describe("file coverage store", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });
  const scratch = async () => {
    const dir = await mkdtemp(join(process.cwd(), ".coverage-store-"));
    dirs.push(dir);
    return dir;
  };

  it("round-trips per repository and branch, with no baseline before the first write", async () => {
    const dir = await scratch();
    const main = new FileCoverageStore(dir, [], "acme/widget", "main");
    const release = new FileCoverageStore(dir, [], "acme/widget", "release/1.x");
    expect(await main.read()).toBeUndefined();
    await main.write(state({ "npm|a": "acme/a" }));
    expect(await main.read()).toEqual(state({ "npm|a": "acme/a" }));
    expect(await release.read()).toBeUndefined();
    expect((await readdir(join(dir, "coverage-v1"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses a malformed or linked baseline, and a directory sandboxed commands can write", async () => {
    const dir = await scratch();
    const store = new FileCoverageStore(dir, [], "acme/widget", "main");
    await store.write(state({}));
    const [file] = await readdir(join(dir, "coverage-v1"));
    await writeFile(join(dir, "coverage-v1", file!), JSON.stringify({ version: 2, readable: {} }));
    await expect(store.read()).rejects.toThrow("malformed");
    await writeFile(join(dir, "elsewhere.json"), JSON.stringify(state({})));
    await rm(join(dir, "coverage-v1", file!));
    await symlink(join(dir, "elsewhere.json"), join(dir, "coverage-v1", file!));
    await expect(store.read()).rejects.toThrow();
    await mkdir(join(dir, "writable"));
    expect(() => new FileCoverageStore(join(dir, "writable"), [dir], "acme/widget", "main")).toThrow("sandboxed commands can write");
  });
});
