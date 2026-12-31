import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveExact } from "../src/npm-exact.ts";
import { NpmGraph } from "../src/npm-graph.ts";
import { repositoryOverrides } from "../src/npm-overrides.ts";
import { pinnedManifests } from "../src/npm-pins.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("temporary exact npm declarations", () => {
  it.each(["", "ws"])("anchors a peer at root/workspace '%s' instead of an ignored override", (owner) => {
    const path = `${owner === "" ? "" : `${owner}/`}node_modules/vite`;
    const dependent = `${owner === "" ? "" : `${owner}/`}node_modules/parent`;
    const graph = new NpmGraph({ packages: { "": {}, [owner]: {}, [dependent]: { version: "1.0.0", peerDependencies: { vite: "^8" } }, [path]: { version: "8.3.2" } } });
    const manifests = new Map([["", {}], ["ws", {}]]);
    const result = pinnedManifests(graph, [{ copy: graph.copies().find((copy) => copy.path === path)!, target: "8.3.3" }], manifests, repositoryOverrides({}));
    expect(result.get(owner)).toEqual({ devDependencies: { vite: "8.3.3" } });
    expect(result.get(owner)?.["overrides"]).toBeUndefined();
    expect(manifests.get(owner)).toEqual({});
  });

  it("anchors mixed peer/ordinary edges and preserves an npm alias", () => {
    const graph = new NpmGraph({ packages: { "": {}, "node_modules/a": { version: "1.0.0", peerDependencies: { compat: "npm:lib@^1" } }, "node_modules/b": { version: "1.0.0", dependencies: { compat: "npm:lib@^1" } }, "node_modules/compat": { name: "lib", version: "1.0.0" } } });
    const result = pinnedManifests(graph, [{ copy: graph.copies().find((copy) => copy.name === "lib")!, target: "1.1.0" }], new Map([["", {}]]), repositoryOverrides({}));
    expect(result.get("")).toEqual({ devDependencies: { compat: "npm:lib@1.1.0" } });
  });

  it("does not trust peer:true when only ordinary edges point at a copy", () => {
    const graph = new NpmGraph({ packages: { "": {}, "node_modules/a": { version: "1.0.0", dependencies: { lib: "^1" } }, "node_modules/lib": { version: "1.0.0", peer: true } } });
    const result = pinnedManifests(graph, [{ copy: graph.copies().find((copy) => copy.name === "lib")!, target: "1.1.0" }], new Map([["", {}]]), repositoryOverrides({}));
    expect(result.get("")).toEqual({ overrides: { "lib@1.0.0": "1.1.0" } });
  });

  it("keeps distinct root/workspace peer targets separate", () => {
    const graph = new NpmGraph({ packages: { "": {}, ws: {}, "node_modules/a": { version: "1.0.0", peerDependencies: { lib: "^1" } }, "node_modules/lib": { version: "1.0.0" }, "ws/node_modules/a": { version: "2.0.0", peerDependencies: { lib: "^2" } }, "ws/node_modules/lib": { version: "2.0.0" } } });
    const pins = graph.copies().filter((copy) => copy.name === "lib").map((copy) => ({ copy, target: copy.version === "1.0.0" ? "1.1.0" : "2.1.0" }));
    const result = pinnedManifests(graph, pins, new Map([["", {}], ["ws", {}]]), repositoryOverrides({}));
    expect(result.get("")).toEqual({ devDependencies: { lib: "1.1.0" } });
    expect(result.get("ws")).toEqual({ devDependencies: { lib: "2.1.0" } });
  });

  it("reports a nested peer that cannot be represented by a repository declaration", () => {
    const graph = new NpmGraph({ packages: { "": {}, "node_modules/a": { version: "1.0.0", peerDependencies: { lib: "^1" } }, "node_modules/a/node_modules/lib": { version: "1.0.0" } } });
    expect(() => pinnedManifests(graph, [{ copy: graph.copies()[1]!, target: "1.1.0" }], new Map([["", {}]]), repositoryOverrides({}))).toThrow("unsupported npm peer placement");
  });

  describe("a transitive copy when workspace copies may be anchored", () => {
    const pinLib = (packages: Record<string, object>, options = { anchorWorkspaceCopies: true }, root: Record<string, unknown> = {}) => {
      const graph = new NpmGraph({ packages });
      const copy = graph.copies().find((candidate) => candidate.path.endsWith("node_modules/lib"))!;
      return pinnedManifests(graph, [{ copy, target: "1.1.0" }], new Map([["", root], ["ws", {}]]), repositoryOverrides(root), options).get("");
    };
    const lib = { version: "1.2.0" };
    const inWorkspace = { "": { workspaces: ["ws"] }, ws: { devDependencies: { parent: "^1" } }, "node_modules/ws": { link: true, resolved: "ws" }, "node_modules/parent": { version: "1.0.0", dependencies: { middle: "^1" } }, "node_modules/middle": { version: "1.0.0", dependencies: { lib: "^1" } }, "node_modules/lib": lib };
    const overridden = { overrides: { "lib@1.2.0": "1.1.0" } };

    it("declares one that only workspaces reach in the root, because npm ignores its override", () => {
      expect(pinLib(inWorkspace)).toEqual({ devDependencies: { lib: "1.1.0" } });
    });

    it("follows dependency cycles once", () => {
      expect(pinLib({ ...inWorkspace, "node_modules/lib": { ...lib, dependencies: { middle: "^1" } } })).toEqual({ devDependencies: { lib: "1.1.0" } });
    });

    it("keeps the override without the option", () => {
      expect(pinLib(inWorkspace, { anchorWorkspaceCopies: false })).toEqual(overridden);
    });

    it("keeps the override for one the root reaches too", () => {
      expect(pinLib({ ...inWorkspace, "": { workspaces: ["ws"], dependencies: { middle: "^1" } } })).toEqual(overridden);
    });

    it("declares one that the root only reaches through a link, because npm ignores its override there too", () => {
      expect(pinLib({ ...inWorkspace, "": { workspaces: ["ws"], dependencies: { ws: "*" } } })).toEqual({ devDependencies: { lib: "1.1.0" } });
      expect(pinLib({ ...inWorkspace, "": { dependencies: { ws: "file:ws" } } })).toEqual({ devDependencies: { lib: "1.1.0" } });
    });

    it("keeps the override when another copy, or the repository's own rule, could contradict the declaration", () => {
      expect(pinLib({ ...inWorkspace, "node_modules/parent/node_modules/lib": { version: "1.1.0" } })).toEqual(overridden);
      const root = { overrides: { "lib@^2": "2.1.0" } };
      expect(pinLib(inWorkspace, undefined, root)).toEqual({ overrides: { ...root.overrides, "lib@1.2.0": "1.1.0" } });
    });

    it("names an alias's package in its declaration", () => {
      expect(pinLib({ ...inWorkspace, "node_modules/lib": { ...lib, name: "real-lib" } })).toEqual({ devDependencies: { lib: "npm:real-lib@1.1.0" } });
    });

    it.each([{ optional: true }, { devOptional: true }, { os: ["darwin"] }, { cpu: ["arm64"] }, { libc: ["musl"] }])("keeps the override for one that not every install needs: %j", (limits) => {
      expect(pinLib({ ...inWorkspace, "node_modules/lib": { ...lib, ...limits } })).toEqual(overridden);
    });

    it("keeps the override for a nested one", () => {
      const { "node_modules/lib": nested, ...packages } = inWorkspace;
      expect(pinLib({ ...packages, "node_modules/middle/node_modules/lib": nested })).toEqual(overridden);
    });
  });

  it.each(["success", "failure", "rewrite"])("restores formatting and temporary declarations after %s", async (outcome) => {
    const dir = await mkdtemp(join(process.cwd(), ".exact-test-"));
    dirs.push(dir);
    const original = '{\r\n\t"dependencies": {\r\n\t\t"a": "^1",\r\n\t\t"b": "~1"\r\n\t}\r\n}';
    await writeFile(join(dir, "package.json"), original);
    let restored = false;
    const run = resolveExact(dir, new Map([["", original]]), new Map([["", { dependencies: { a: "1.1.0", b: "1.1.0" }, devDependencies: { peer: "1.1.0" } }]]), async () => {
      const text = await readFile(join(dir, "package.json"), "utf8");
      expect(text).toContain('\r\n\t"dependencies"');
      expect(text.endsWith("\n")).toBe(false);
      expect(JSON.parse(text)).toEqual({ dependencies: { a: "1.1.0", b: "1.1.0" }, devDependencies: { peer: "1.1.0" } });
      if (outcome === "failure") throw new Error("npm failed");
      if (outcome === "rewrite") await writeFile(join(dir, "package.json"), json({ surprise: true }));
    }, async () => {
      restored = true;
      expect(await readFile(join(dir, "package.json"), "utf8")).toBe(original);
    });
    if (outcome === "success") await run;
    else await expect(run).rejects.toThrow(outcome === "failure" ? "npm failed" : "npm rewrote");
    expect(restored).toBe(outcome === "success");
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(original);
  });
  it("pins an alias's package under the alias's name for the install, and puts its declaration back", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".exact-test-"));
    dirs.push(dir);
    const manifest = { dependencies: { lib: "npm:real-lib@^1.0.0" } };
    const graph = new NpmGraph({ packages: { "": manifest, "node_modules/lib": { name: "real-lib", version: "1.0.0" } } });
    const pinned = pinnedManifests(graph, [{ copy: graph.copies()[0]!, target: "1.1.0" }], new Map([["", manifest]]), repositoryOverrides(manifest));
    await writeFile(join(dir, "package.json"), json(manifest));
    const seen: unknown[] = [];
    const read = async () => void seen.push(JSON.parse(await readFile(join(dir, "package.json"), "utf8")));
    await resolveExact(dir, new Map([["", json(manifest)]]), pinned, read, read);
    expect(seen).toEqual([{ dependencies: { lib: "npm:real-lib@1.1.0" } }, manifest]);
  });

  it("keeps a plain root override consistent with its temporary direct spec", () => {
    const manifest = { dependencies: { lib: "^1.0.0" }, overrides: { lib: "^1.0.0" } };
    const graph = new NpmGraph({ packages: { "": manifest, "node_modules/lib": { version: "1.0.0" } } });
    const result = pinnedManifests(graph, [{ copy: graph.copies()[0]!, target: "1.0.0" }], new Map([["", manifest]]), repositoryOverrides(manifest));
    expect(result.get("")).toEqual({ dependencies: { lib: "1.0.0" }, overrides: { lib: "1.0.0" } });
    expect(manifest.overrides.lib).toBe("^1.0.0");
  });

  it.each(["^8", "$vite"])("preserves peer-anchor child rules and self-reference %s", (self) => {
    const manifest = { overrides: { vite: { ".": self, child: "2.0.0" } } };
    const graph = new NpmGraph({ packages: { "": manifest, "node_modules/parent": { version: "1.0.0", peerDependencies: { vite: "^8" } }, "node_modules/vite": { version: "8.3.2" } } });
    const result = pinnedManifests(graph, [{ copy: graph.copies().find((copy) => copy.name === "vite")!, target: "8.3.3" }], new Map([["", manifest]]), repositoryOverrides(manifest));
    expect(result.get("")).toEqual({ overrides: { vite: { ".": self.startsWith("$") ? self : "8.3.3", child: "2.0.0" } }, devDependencies: { vite: "8.3.3" } });
    expect(manifest.overrides.vite["."]).toBe(self);
  });

  it("keeps an existing plain peer override compatible with the temporary root declaration", () => {
    const manifest = { overrides: { vite: "^8" } };
    const graph = new NpmGraph({ packages: { "": manifest, "node_modules/parent": { version: "1.0.0", peerDependencies: { vite: "^8" } }, "node_modules/vite": { version: "8.3.2" } } });
    const result = pinnedManifests(graph, [{ copy: graph.copies().find((copy) => copy.name === "vite")!, target: "8.3.3" }], new Map([["", manifest]]), repositoryOverrides(manifest));
    expect(result.get("")).toEqual({ overrides: { vite: "8.3.3" }, devDependencies: { vite: "8.3.3" } });
    expect(manifest.overrides.vite).toBe("^8");
  });

});
