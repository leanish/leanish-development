import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { type ExternalDocs, withExternalDocs } from "../src/external-docs.ts";
import { exportWith, filesIn, publishedAt, put, tempDir, WIKI, wikiWith } from "./fixtures.ts";

/** What the agent would find, and what's said of the rest. */
const copied = (directory: string) => withExternalDocs("docs", directory, [], async (docs) => ({ docs, files: filesIn(docs.workingCopy.path) }));

describe("withExternalDocs", () => {
  it("copies the pages the record lists, and removes the copy afterwards", async () => {
    const directory = exportWith({ "Home.md": "It retries 5 times.", "guides/Setup.md": "x" }, { commit: "abcdef1" });
    let copy = "";
    await withExternalDocs("docs", directory, [], async (docs) => {
      copy = docs.workingCopy.path;
      expect(readFileSync(join(copy, "Home.md"), "utf8")).toBe("It retries 5 times.");
      expect(filesIn(copy)).toEqual(["Home.md", "guides/Setup.md"]);
      expect(docs).toMatchObject({ name: "docs", origin: { source: "https://widget.example/", readAt: "2026-12-25", commit: "abcdef1" }, pages: [{ file: "Home.md" }, { file: "guides/Setup.md" }], skipped: [] });
    });
    expect(existsSync(copy)).toBe(false);
  });

  it("removes the copy when the audit fails", async () => {
    let copy = "";
    const failing = withExternalDocs("docs", exportWith({ "Home.md": "x" }), [], async (docs) => {
      copy = docs.workingCopy.path;
      throw new Error("no model");
    });
    await expect(failing).rejects.toThrow("no model");
    expect(existsSync(copy)).toBe(false);
  });

  it("copies nothing that isn't plain text to read, whatever the record says, and says so", async () => {
    const outside = tempDir();
    put(join(outside, "secret.md"), "secret");
    const files = ["Home.md", "Link.md", "linked/secret.md", "folder.md", ".hidden/a.md", "Claude.md", "sub/AGENTS.md", "Latin.md", "Large.md"];
    const directory = exportWith(
      { "Home.md": "x", ".hidden/a.md": "x", "Claude.md": "x", "sub/AGENTS.md": "x", "Latin.md": Buffer.from([0xe9]), "Large.md": "x".repeat(1024 * 1024 + 1), "extra/Unlisted.md": "x" },
      { pages: files.map((file) => ({ file })), skipped: [{ page: "Old.md", reason: "HTTP 404" }] },
    );
    symlinkSync(join(outside, "secret.md"), join(directory, "Link.md"));
    symlinkSync(outside, join(directory, "linked"));
    mkdirSync(join(directory, "folder.md"));
    const { docs, files: copies } = await copied(directory);
    expect(copies).toEqual(["Home.md"]);
    expect([...docs.skipped].sort()).toEqual([
      ".hidden/a.md: a hidden file",
      "Claude.md: instructions for coding agents",
      "Large.md: larger than 1 MiB",
      "Latin.md: not UTF-8 text",
      "Link.md: a link, or in a directory that is one",
      "Old.md: HTTP 404",
      "extra/Unlisted.md: not listed in document-it.json",
      "folder.md: not a file",
      "linked/secret.md: a link, or in a directory that is one",
      "linked: not listed in document-it.json",
      "sub/AGENTS.md: instructions for coding agents",
    ]);
  });

  it("reads an export through a link to its directory", async () => {
    const link = join(tempDir(), "link");
    symlinkSync(exportWith({ "Home.md": "x" }), link);
    expect(await copied(link)).toMatchObject({ files: ["Home.md"] });
  });

  it("doesn't copy a page that a denied path covers, by whatever path", async () => {
    const directory = exportWith({ "Home.md": "x", "Private.md": "x", "private/a.md": "x", "private-not.md": "x" });
    const link = join(tempDir(), "link");
    symlinkSync(directory, link);
    const denied = [join(link, "Private.md"), join(directory, "private"), "/none"];
    const { docs, files } = await withExternalDocs("docs", directory, denied, async (docs) => ({ docs, files: filesIn(docs.workingCopy.path) }));
    expect(files).toEqual(["Home.md", "private-not.md"]);
    expect(docs.skipped).toEqual(["Private.md: in a place the agent may not read", "private/a.md: in a place the agent may not read"]);
  });

  it("reads nothing when a denied path covers the whole disk", async () => {
    await expect(withExternalDocs("docs", exportWith({ "Home.md": "x" }), ["/"], async () => {})).rejects.toThrow("Home.md: in a place the agent may not read");
  });

  it.each([
    ["has a pipe for a record", () => {
      const directory = tempDir();
      execFileSync("mkfifo", [join(directory, "document-it.json")]);
      return directory;
    }, "isn't a finished export"],
    ["has a link for a record", () => {
      const directory = tempDir();
      symlinkSync(join(exportWith({ "Home.md": "x" }), "document-it.json"), join(directory, "document-it.json"));
      put(join(directory, "Home.md"), "x");
      return directory;
    }, "isn't a finished export"],
    ["has no record, as when the export didn't finish", () => dirname(put(join(tempDir(), "Home.md"), "x")), "isn't a finished export. Export the pages again."],
    ["doesn't exist", () => join(tempDir(), "none"), "isn't a finished export. Export the pages again."],
    ["has a broken record", () => dirname(put(join(tempDir(), "document-it.json"), '{"source":')), "isn't JSON"],
    ["lists a page outside", () => exportWith({ "Home.md": "x" }, { pages: [{ file: "../Home.md" }] }), "must be a path inside the export"],
    ["lists a page that's missing", () => {
      const directory = exportWith({ "Home.md": "x", "Setup.md": "x" });
      rmSync(join(directory, "Setup.md"));
      return directory;
    }, "lists Setup.md, which can't be read; export the pages again."],
    ["has no page to read", () => exportWith({ "AGENTS.md": "x" }), "no pages that can be read (AGENTS.md: instructions for coding agents)"],
  ])("fails when the directory %s", async (_, make, error) => {
    const use = vi.fn<(docs: ExternalDocs) => Promise<void>>();
    const message = await withExternalDocs("docs", make(), [], use).then(() => "", (err: Error) => err.message);
    expect(message).toMatch(/^docs: /);
    expect(message).toContain(error);
    expect(use).not.toHaveBeenCalled();
  });
});

describe("a signal", () => {
  const command = (name: string) => fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url));

  /** Runs a command until `started` exists, with `script` in place of `program`, and ends it. */
  async function interrupted(args: ReadonlyArray<string>, program: string, script: (started: string) => string, env: NodeJS.ProcessEnv, copies: () => ReadonlyArray<string>) {
    const bin = tempDir();
    const started = join(bin, "started");
    chmodSync(put(join(bin, program), `#!/bin/sh\n${script(started)}\n`), 0o755);
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env, PATH: `${bin}:${process.env["PATH"]}` }, stdio: ["ignore", "ignore", "pipe"] });
    const exited = new Promise<NodeJS.Signals | null>((done) => child.on("exit", (_code, signal) => done(signal)));
    const stderr = text(child.stderr);
    while (!existsSync(started)) await setTimeout(20);
    expect(copies()).toHaveLength(1);
    child.kill("SIGTERM");
    child.kill("SIGTERM");
    expect(await exited).toBe("SIGTERM");
    expect(copies()).toEqual([]);
    return stderr;
  }

  // Says it started, then never ends.
  const stuck = (started: string) => `echo > '${started}'; exec sleep 60`;

  it.each(["clone", "cat-file"])("during git's %s leaves the earlier export as it was, and nothing else", async (step) => {
    const directory = exportWith({ "Home.md": "old" });
    const siblings = () => readdirSync(dirname(directory)).filter((name) => name.startsWith(`.${directory.slice(dirname(directory).length + 1)}-`));
    const git = (started: string) => `case "$*" in *${step}*) ${stuck(started)};; esac\nPATH='${process.env["PATH"]}' exec git "$@"`;
    await interrupted([command("export-wiki"), WIKI, directory], "git", git, { GIT_CONFIG_GLOBAL: publishedAt(wikiWith({ "Home.md": "new" })) }, siblings);
    expect(readFileSync(join(directory, "Home.md"), "utf8")).toBe("old");
  }, 30_000);

  it("during the audit leaves no copy behind, and still ends with the run report", async () => {
    const temp = tempDir();
    const project = tempDir();
    execFileSync("git", ["-C", project, "init", "-q"]);
    execFileSync("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "start"]);
    const config = put(join(tempDir(), "agent.yaml"), JSON.stringify({ externalDocs: [{ name: "docs", directory: exportWith({ "Home.md": "x" }), covers: [project] }] }));
    const copies = () => readdirSync(temp).filter((name) => name.startsWith("document-it-"));
    const stderr = await interrupted([command("cli"), "--external", "docs", "--config", config], "claude", stuck, { TMPDIR: temp }, copies);
    expect(JSON.parse((await stderr).trimEnd().split("\n").at(-1)!)).toMatchObject({ msg: "run finished", status: "interrupted", signal: "SIGTERM" });
  }, 30_000);
});
