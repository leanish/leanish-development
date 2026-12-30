import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const tempDir = () => mkdtempSync(join(tmpdir(), "document-it-test-"));

export function put(path: string, content: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function git(directory: string, ...args: string[]): string {
  return execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgSign=false", ...args], { encoding: "utf8" }).trim();
}

/** The address of a wiki with `pages`, and symbolic links from the names in `links`. */
export function wikiWith(pages: Readonly<Record<string, string | Buffer>>, links: Readonly<Record<string, string>> = {}, submodules: ReadonlyArray<string> = []): string {
  const root = tempDir();
  const wiki = join(root, "widget.wiki.git");
  git(root, "init", "-q", "--bare", "-b", "master", wiki);
  // Written as objects, so a tree can hold names this disk can't.
  const add = (mode: string, path: string, content: string | Buffer) =>
    git(wiki, "update-index", "--add", "--cacheinfo", `${mode},${git(wiki, "hash-object", "-w", put(join(root, "blob"), content))},${path}`);
  for (const [path, content] of Object.entries(pages)) add("100644", path, content);
  for (const [path, target] of Object.entries(links)) add("120000", path, target);
  for (const path of submodules) git(wiki, "update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},${path}`);
  if (Object.keys(pages).length > 0) git(wiki, "update-ref", "refs/heads/master", git(wiki, "commit-tree", git(wiki, "write-tree"), "-m", "pages"));
  return wiki;
}

export const WIKI = "https://github.com/leanish/widget/wiki";

/** Git settings that read the wiki of leanish/widget from `wiki`; for GIT_CONFIG_GLOBAL. */
export function publishedAt(wiki: string, extra = ""): string {
  return put(join(tempDir(), "gitconfig"), `[url "${wiki}"]\n\tinsteadOf = https://github.com/leanish/widget.wiki.git\n${extra}`);
}

/** An export written by hand, as a third party would. */
export function exportWith(files: Readonly<Record<string, string | Buffer>>, record: object = {}): string {
  const directory = tempDir();
  for (const [path, content] of Object.entries(files)) put(join(directory, path), content);
  const pages = Object.keys(files).map((file) => ({ file }));
  put(join(directory, "document-it.json"), JSON.stringify({ source: "https://widget.example/", readAt: "2026-12-25", pages, skipped: [], ...record }));
  return directory;
}

/** Every file in `directory`, sorted. */
export function filesIn(directory: string): ReadonlyArray<string> {
  return readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1)).sort();
}
