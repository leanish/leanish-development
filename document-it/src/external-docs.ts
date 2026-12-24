/** Copies documentation that lives outside the repositories it describes to where the agent can read it as files. */
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { promisify } from "node:util";

import { spawnCapture } from "@leanish/agent-runtime/skill/spawn-capture";
import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";

import type { DocsVersion } from "./report.ts";

const run = promisify(execFile);

/** What GitHub shows as a wiki page. */
const PAGE_EXTENSIONS = new Set([
  ".md", ".mkd", ".mkdn", ".mdown", ".markdown", ".adoc", ".asc", ".asciidoc", ".creole", ".mediawiki", ".wiki", ".org", ".pod", ".rdoc", ".rst", ".rest", ".textile", ".txt",
]);
const AGENT_INSTRUCTIONS = /^(claude(\.local)?|agents(\.override)?)\.md$/i;
export const MAX_PAGES = 500;
export const MAX_PAGE_BYTES = 1024 * 1024;
const CLONE_TIMEOUT_MS = 5 * 60 * 1000;
const SIGNALS: ReadonlyArray<NodeJS.Signals> = ["SIGINT", "SIGTERM", "SIGHUP"];

/** One source's pages, copied. */
export interface ExternalDocs {
  readonly name: string;
  readonly workingCopy: WorkingCopy;
  /** The copied pages, as paths from the working copy. */
  readonly pages: ReadonlyArray<string>;
  /** The pages that weren't copied, each with why. */
  readonly skipped: ReadonlyArray<string>;
  readonly version: DocsVersion;
  /** Where each page is published, when its path doesn't say so. */
  readonly addresses?: ReadonlyMap<string, string>;
}

/** Copies the pages of the wiki that `git clone <url>` gets, for as long as `use` runs. One that can't be read, or has no pages, fails. */
export async function withWiki<T>(name: string, url: string, use: (docs: ExternalDocs) => Promise<T>): Promise<T> {
  return withTempDir(async (parent) => {
    const docs = await copyWiki(name, url, parent).catch((err: Error) => {
      throw new Error(`${name}: ${err.message}`);
    });
    return use(docs);
  });
}

async function copyWiki(name: string, url: string, parent: string): Promise<ExternalDocs> {
  // Bare, and its pages read from the objects: with nothing checked out, the wiki can't bring links, filters or submodules.
  const clone = join(parent, "clone.git");
  await spawnCapture({
    bin: "git",
    // A hook set for every repository would run here too.
    args: ["-c", "core.hooksPath=/dev/null", "clone", "--quiet", "--bare", "--depth", "1", "--template=", "--", url, clone],
    cwd: parent,
    // The user's own Git setup, but nothing that waits for an answer.
    env: { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never", GCM_INTERACTIVE: "never" },
    timeoutMs: CLONE_TIMEOUT_MS,
    captureCapBytes: 64 * 1024,
    label: "cloning the wiki",
  }).catch((err: Error) => {
    throw new Error(withoutCredentials(`can't read ${url}; does the wiki exist, with a page, and can you clone it? ${err.message}`));
  });

  const git = (...args: string[]) => run("git", ["-C", clone, ...args], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }).then(({ stdout }) => stdout);
  const headSha = await git("rev-parse", "--verify", "HEAD").then(String, () => "");
  if (headSha === "") throw new Error(withoutCredentials(`${url} has no pages`));

  const directory = join(parent, "pages");
  await mkdir(directory);
  const pages: string[] = [];
  const skipped: string[] = [];
  for (const entry of String(await git("ls-tree", "-r", "-z", "-l", "HEAD")).split("\0")) {
    const [, mode, object, size, path] = /^(\d+) blob (\w+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
    if (path === undefined || !isPage(path)) continue;
    const reason = pages.length === MAX_PAGES
      ? `beyond the first ${MAX_PAGES} pages`
      : whyNotCopied(path, mode!, Number(size)) ?? copyPage(await git("cat-file", "blob", object!), join(directory, path));
    if (reason === undefined) pages.push(path);
    else skipped.push(`${path}: ${reason}`);
  }
  if (pages.length === 0) throw new Error(withoutCredentials(`${url} has no pages that can be read${skipped.length === 0 ? "" : ` (${skipped.join("; ")})`}`));
  return { name, workingCopy: { projectId: name, path: directory, branch: "HEAD", headSha: headSha.trim() }, pages, skipped, version: { commit: headSha.trim() } };
}

function isPage(path: string): boolean {
  // `.md` is all name and no extension for extname, yet GitHub's wiki takes it as a page.
  return PAGE_EXTENSIONS.has(extname(`x${path.slice(path.lastIndexOf("/") + 1)}`).toLowerCase());
}

function whyNotCopied(path: string, mode: string, size: number): string | undefined {
  const parts = path.split("/");
  // Also keeps out `..`.
  if (parts.some((part) => part.startsWith("."))) return "a hidden file";
  if (AGENT_INSTRUCTIONS.test(parts.at(-1)!)) return "instructions for coding agents";
  // Git's names are bytes, decoded by now: two different ones could look the same.
  if (path.includes("\uFFFD")) return "its name isn't UTF-8";
  if (!mode.startsWith("100")) return "a link, not a file";
  if (size > MAX_PAGE_BYTES) return "larger than 1 MiB";
  return undefined;
}

// Synchronous, so that no write is under way when a signal has the directory removed.
export function copyPage(content: Buffer, target: string): string | undefined {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return "not UTF-8 text";
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: "wx" });
  } catch (err) {
    // Git can tell apart names that this disk can't, such as two that differ only in case.
    const { code = "" } = err as NodeJS.ErrnoException;
    if (["EEXIST", "ENOTDIR"].includes(code)) return "its name clashes with another page's on this disk";
    if (code === "ENAMETOOLONG") return "its name is too long for this disk";
    throw err;
  }
  return undefined;
}

function withoutCredentials(text: string): string {
  return text.replace(/(https?:\/\/)[^\s/]*@/gi, "$1");
}

/** A private directory that's gone when `use` settles, and also when a signal ends the process. */
export async function withTempDir<T>(use: (directory: string) => Promise<T>): Promise<T> {
  let directory: string | undefined;
  let handling = false;
  const stop = (): void => {
    for (const signal of SIGNALS) process.removeListener(signal, listener);
  };
  const removeLast = (signal: NodeJS.Signals): void => {
    // The other listeners kill the child that may be writing in the directory, and write the run report. Only then is it
    // removed, in the same tick as the process ends, so that nothing still running here can write it again.
    if (process.listenerCount(signal) > 1) {
      setTimeout(removeLast, 10, signal);
      return;
    }
    try {
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (err) {
      process.stderr.write(`document-it: couldn't remove ${directory}: ${(err as Error).message}\n`);
    }
    stop();
    process.kill(process.pid, signal);
  };
  const listener = (signal: NodeJS.Signals): void => {
    if (handling) return;
    handling = true;
    removeLast(signal);
  };
  for (const signal of SIGNALS) process.on(signal, listener);
  try {
    directory = await mkdtemp(join(await realpath(tmpdir()), "document-it-"));
    return await use(directory);
  } finally {
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
    if (!handling) stop();
  }
}
