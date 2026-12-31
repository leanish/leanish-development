import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readActionsInventory } from "../src/actions-inventory.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { namingFailures } from "../src/http.ts";
import { sourcesOf } from "../src/inventory.ts";
import { gitTree, workingTree } from "../src/tree.ts";
import { runProcess } from "../src/process.ts";

let root: string;

describe("the working tree", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "supply-chain-tree-"));
    await mkdir(join(root, ".github/workflows"), { recursive: true });
    await writeFile(join(root, ".github/workflows/ci.yml"), "on: push\n");
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it("has no file under a path whose parent is a file", async () => {
    const tree = workingTree(root);
    expect(await tree.read(".github/workflows/ci.yml")).toBe("on: push\n");
    expect(await tree.read(".github/workflows/ci.yml/action.yml")).toBeUndefined();
    expect(await tree.read("missing/action.yml")).toBeUndefined();
    expect(await tree.list(".github/workflows/ci.yml")).toEqual([]);
  });

  it("lists symlinks that lead to files only when asked, never links to directories or broken ones", async () => {
    await mkdir(join(root, "gradle"), { recursive: true });
    await writeFile(join(root, "catalog-data.txt"), "[libraries]\n");
    await symlink("../catalog-data.txt", join(root, "gradle/tools.toml"));
    await symlink("../.github", join(root, "gradle/linked-dir"));
    await symlink("../missing.txt", join(root, "gradle/broken.toml"));
    const tree = workingTree(root);
    expect(await tree.list("gradle")).toEqual([]);
    expect(await tree.list("gradle", { symlinks: true })).toEqual(["gradle/tools.toml"]);
    expect(await tree.read("gradle/tools.toml")).toBe("[libraries]\n");
  });
});

describe("symbolic links leading outside", () => {
  let fixture: string;
  let repo: string;

  beforeAll(async () => {
    // `repo-other` shares the repository's name as a prefix: it's still outside.
    fixture = await mkdtemp(join(tmpdir(), "supply-chain-links-"));
    repo = join(fixture, "repo");
    await mkdir(join(repo, "actions/inside"), { recursive: true });
    await mkdir(join(fixture, "repo-other/action"), { recursive: true });
    await writeFile(join(repo, "actions/inside/action.yml"), "runs: inside\n");
    await writeFile(join(fixture, "repo-other/action/action.yml"), "runs: outside\n");
    await symlink("../../repo-other/action/action.yml", join(repo, "actions/file-out.yml"));
    await symlink("../../repo-other/action", join(repo, "actions/dir-out"));
    await symlink("inside", join(repo, "actions/dir-in"));
    await symlink("../missing/action.yml", join(repo, "actions/broken.yml"));
    await symlink("repo", join(fixture, "linked-repo"));
  });

  afterAll(async () => {
    if (fixture !== undefined) await rm(fixture, { recursive: true, force: true });
  });

  it("refuses them in the working tree, and still follows links that stay inside", async () => {
    const tree = workingTree(repo);
    await expect(tree.read("actions/file-out.yml")).rejects.toThrow("actions/file-out.yml leads outside the repository");
    await expect(tree.read("actions/dir-out/action.yml")).rejects.toThrow("actions/dir-out/action.yml leads outside the repository");
    await expect(tree.list("actions/dir-out")).rejects.toThrow("actions/dir-out leads outside the repository");
    expect(await tree.list("actions")).not.toContain("actions/dir-out/action.yml");
    expect(await tree.read("actions/dir-in/action.yml")).toBe("runs: inside\n");
    expect(await tree.read("actions/broken.yml")).toBeUndefined();
    expect(await tree.read("actions/dir-in/action.yml", { links: false })).toBeUndefined();
    expect(await tree.read("actions/inside/action.yml", { links: false })).toBe("runs: inside\n");
    expect(await workingTree(join(fixture, "linked-repo")).read("actions/dir-in/action.yml")).toBe("runs: inside\n");
  });

  it("reads a commit's links as the paths they point to, and has nothing under a linked folder", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "fixture");
    const tree = await gitTree(repo, "HEAD", runProcess, join(repo, ".git"));
    expect(await tree.read("actions/file-out.yml")).toBe("../../repo-other/action/action.yml");
    expect(await tree.read("actions/broken.yml")).toBe("../missing/action.yml");
    expect(await tree.read("actions/dir-out/action.yml")).toBeUndefined();
    expect(await tree.read("actions/broken.yml", { links: false })).toBeUndefined();
    expect(await tree.read("actions/inside/action.yml", { links: false })).toBe("runs: inside\n");
  });

  it.each(["./", "$/"])("reads the action in a folder called like a workflow, named with `%s`", async (prefix) => {
    const folder = await mkdtemp(join(fixture, "folder-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" });
    const commit = () => {
      git("add", ".");
      git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "fixture");
      return gitTree(folder, "HEAD", runProcess, join(folder, ".git"));
    };
    git("init", "--quiet");
    await mkdir(join(folder, ".github/workflows/x.yml"), { recursive: true });
    await writeFile(join(folder, ".github/workflows/ci.yml"), `jobs:\n  a:\n    steps:\n      - uses: ${prefix}.github/workflows/x.yml\n`);
    await writeFile(join(folder, ".github/workflows/x.yml/action.yml"), "runs:\n  using: composite\n  steps:\n    - uses: someone/thing@main\n");
    for (const tree of [await commit(), workingTree(folder)]) {
      const { files, uses, gaps } = await readActionsInventory(tree);
      expect(files).toEqual([".github/workflows/ci.yml", ".github/workflows/x.yml/action.yml"]);
      expect(uses.map((use) => `${use.name}@${use.ref}`)).toEqual(["someone/thing@main"]);
      expect(gaps).toEqual([]);
    }

    // Without an action in it, there's nothing to read.
    await rename(join(folder, ".github/workflows/x.yml/action.yml"), join(folder, ".github/workflows/x.yml/other.yml"));
    const missing = prefix === "$/"
      ? "GitHub Actions local action $/.github/workflows/x.yml (.github/workflows/ci.yml) has no action.yml, so what it uses isn't read"
      : "GitHub Actions local workflow ./.github/workflows/x.yml (.github/workflows/ci.yml) doesn't exist, so what it uses isn't read";
    for (const tree of [await commit(), workingTree(folder)]) {
      expect((await readActionsInventory(tree, { missingAreGaps: true })).gaps).toEqual([missing]);
      if (prefix === "$/") await expect(readActionsInventory(tree)).rejects.toThrow(missing);
      else expect((await readActionsInventory(tree)).gaps).toEqual([missing]);
    }
  });

  it("has no file where a folder is, and still finds the build beside it", async () => {
    const folder = await mkdtemp(join(fixture, "folder-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" });
    await mkdir(join(folder, "settings.gradle"));
    await writeFile(join(folder, "settings.gradle/notes.md"), "text");
    await writeFile(join(folder, "settings.gradle.kts"), "rootProject.name = \"x\"\n");
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "fixture");
    for (const tree of [await gitTree(folder, "HEAD", runProcess, join(folder, ".git")), workingTree(folder)]) {
      expect(await tree.read("settings.gradle")).toBeUndefined();
      expect((await sourcesOf(tree, DEFAULT_CONFIG)).gradleBuilds).toEqual(["."]);
    }
  });

  it.each(["./", "$/"])("takes a folder for no file where a workflow or an action's file goes (`%s`)", async (prefix) => {
    const trees = async (files: Record<string, string>) => {
      const folder = await mkdtemp(join(fixture, "folder-"));
      const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" });
      for (const [path, text] of Object.entries(files)) {
        await mkdir(join(folder, path, ".."), { recursive: true });
        await writeFile(join(folder, path), text);
      }
      git("init", "--quiet");
      git("add", ".");
      git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "fixture");
      return [await gitTree(folder, "HEAD", runProcess, join(folder, ".git")), workingTree(folder)];
    };
    const action = "runs:\n  using: composite\n  steps:\n    - uses: someone/thing@main\n";
    const step = `jobs:\n  a:\n    steps:\n      - uses: ${prefix}tools/build\n`;

    // The other name is read, at the root and where a step says.
    for (const tree of await trees({ ".github/workflows/ci.yml": step, "tools/build/action.yml/notes.md": "text", "tools/build/action.yaml": action, "action.yml/notes.md": "text", "action.yaml": action })) {
      const { files, gaps } = await readActionsInventory(tree);
      expect(files).toEqual([".github/workflows/ci.yml", "action.yaml", "tools/build/action.yaml"]);
      expect(gaps).toEqual([]);
    }

    // Nothing else to read: missing, as any other target that isn't there.
    const noAction = `GitHub Actions local action ${prefix}tools/build (.github/workflows/ci.yml) has no action.yml, so what it uses isn't read`;
    const noWorkflow = `GitHub Actions local workflow ${prefix}.github/workflows/x.yml (.github/workflows/ci.yml) doesn't exist, so what it uses isn't read`;
    for (const [files, missing] of [
      [{ ".github/workflows/ci.yml": step, "tools/build/action.yml/notes.md": "text" }, noAction],
      [{ ".github/workflows/ci.yml": `jobs:\n  a:\n    uses: ${prefix}.github/workflows/x.yml\n`, ".github/workflows/x.yml/action.yml": action }, noWorkflow],
    ] as const) {
      for (const tree of await trees(files)) {
        expect((await readActionsInventory(tree, { missingAreGaps: true })).gaps).toEqual([missing]);
        if (prefix === "$/") await expect(readActionsInventory(tree)).rejects.toThrow(missing);
        else expect((await readActionsInventory(tree)).gaps).toEqual([missing]);
      }
    }
  });

  it("fail a `$/` action, even one already read on its own or with an `action.yaml` beside the link", async () => {
    const linked = join(fixture, "linked-action");
    const action = (name: string) => `runs:\n  using: composite\n  steps:\n    - uses: actions/${name}@v7\n`;
    await mkdir(join(linked, ".github/workflows"), { recursive: true });
    await mkdir(join(linked, ".github/actions/build"), { recursive: true });
    await mkdir(join(linked, "real"));
    await writeFile(join(linked, ".github/workflows/ci.yml"), "on: push\njobs:\n  a:\n    steps:\n      - uses: $/.github/actions/build\n");
    await writeFile(join(linked, "real/action.yml"), action("setup-node"));
    await symlink("../../../real/action.yml", join(linked, ".github/actions/build/action.yml"));
    await writeFile(join(linked, ".github/actions/build/action.yaml"), action("cache"));
    execFileSync("git", ["init", "--quiet"], { cwd: linked });
    execFileSync("git", ["add", "."], { cwd: linked });
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "fixture"], { cwd: linked });
    const message = "GitHub Actions file .github/actions/build/action.yml, which a `$/` path names, is spelled differently or behind a symbolic link, so what it uses isn't read";
    for (const tree of [workingTree(linked), await gitTree(linked, "HEAD", runProcess, join(linked, ".git"))]) {
      await expect(readActionsInventory(tree)).rejects.toThrow(message);
      expect((await readActionsInventory(tree, { missingAreGaps: true })).gaps).toEqual([message]);
    }
  });
});

describe("commit trees", () => {
  it("keeps the recorded baseline despite a redirected .git and replace refs in either metadata directory", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "supply-chain-baseline-"));
    try {
      const path = join(fixture, "tree");
      const metadata = join(fixture, "metadata");
      const redirected = join(fixture, "redirected");
      const git = (...args: string[]) => execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
      await mkdir(path);
      git("init", "--quiet", `--separate-git-dir=${metadata}`);
      await writeFile(join(path, "baseline.txt"), "original baseline");
      git("add", ".");
      const commit = () => git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "fixture");
      commit();
      const sha = git("rev-parse", "HEAD");
      const tree = await gitTree(path, sha, runProcess, metadata);
      await writeFile(join(path, "baseline.txt"), "forged baseline");
      await writeFile(join(path, "forged.txt"), "extra");
      git("add", ".");
      commit();
      const forged = git("rev-parse", "HEAD");
      git("clone", "--quiet", "--bare", metadata, redirected);
      git(`--git-dir=${metadata}`, "replace", sha, forged);
      git(`--git-dir=${redirected}`, "replace", sha, forged);
      await writeFile(join(path, ".git"), `gitdir: ${redirected}\n`);
      expect(git("show", `${sha}:baseline.txt`)).toBe("forged baseline");
      expect(await tree.read("baseline.txt")).toBe("original baseline");
      expect(await tree.read("forged.txt")).toBeUndefined();
      expect(await tree.list(".")).toEqual(["baseline.txt"]);
      expect((await gitTree(path, "HEAD~1", runProcess, metadata)).id).toBe(sha);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });
});

describe("network errors", () => {
  it("name the request and the reason undici keeps in the cause", async () => {
    const failing = namingFailures(async () => {
      throw new TypeError("fetch failed", { cause: new Error("read ECONNRESET") });
    });
    await expect(failing("https://registry.npmjs.org/vite", { method: "GET" })).rejects.toThrow(
      "GET https://registry.npmjs.org/vite failed: read ECONNRESET",
    );
    const plain = namingFailures(async () => {
      throw new Error("aborted");
    });
    await expect(plain("https://api.github.com/x", { method: "HEAD" })).rejects.toThrow("HEAD https://api.github.com/x failed: aborted");
    const codeOnly = namingFailures(async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error(""), { code: "UND_ERR_SOCKET" }) });
    }, { sleep: async () => {}, random: () => 0.5 });
    await expect(codeOnly("https://plugins.gradle.org/m2/x.pom")).rejects.toThrow("GET https://plugins.gradle.org/m2/x.pom failed: UND_ERR_SOCKET");
  });
});
