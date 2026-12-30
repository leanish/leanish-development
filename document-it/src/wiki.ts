/** Brings the pages of a GitHub wiki. */
import { execFile } from "node:child_process";
import { extname, join } from "node:path";
import { promisify } from "node:util";

import { spawnCapture } from "@leanish/agent-runtime/skill/spawn-capture";

import { noOtherRepository } from "./git-environment.ts";
import type { Gather } from "./write-export.ts";

const run = promisify(execFile);

/** What GitHub shows as a wiki page. */
const PAGE_EXTENSIONS = new Set([
  ".md", ".mkd", ".mkdn", ".mdown", ".markdown", ".adoc", ".asc", ".asciidoc", ".creole", ".mediawiki", ".wiki", ".org", ".pod", ".rdoc", ".rst", ".rest", ".textile", ".txt",
]);
const CLONE_TIMEOUT_MS = 5 * 60 * 1000;

export const gatherWiki: Gather = async (source, pages, scratch) => {
  // Without quoting it: one that isn't just an address can have a token anywhere.
  if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/wiki$/.test(source)) throw new Error("the wiki's address must be like https://github.com/owner/repo/wiki");
  // Bare, and its pages read from the objects: with nothing checked out, the wiki can't bring links, filters or submodules.
  const clone = join(scratch, "clone.git");
  const unset = await noOtherRepository();
  await spawnCapture({
    bin: "git",
    // A hook set for every repository would run here too.
    args: ["-c", "core.hooksPath=/dev/null", "clone", "--quiet", "--bare", "--depth", "1", "--template=", "--", source.replace(/\/wiki$/, ".wiki.git"), clone],
    cwd: scratch,
    // The user's own Git setup, but nothing that waits for an answer.
    env: { ...unset, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never", GCM_INTERACTIVE: "never" },
    timeoutMs: CLONE_TIMEOUT_MS,
    captureCapBytes: 64 * 1024,
    label: "cloning the wiki",
  }).catch((err: Error) => {
    // Git's own settings can add credentials to the address.
    throw new Error(withoutCredentials(`can't read ${source}; does the wiki exist, with a page, and can you clone it? ${err.message}`));
  });

  const env = { ...process.env, ...unset };
  const git = (...args: string[]) => run("git", ["-C", clone, ...args], { env, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }).then(({ stdout }) => stdout);
  const commit = await git("rev-parse", "--verify", "HEAD").then((sha) => String(sha).trim(), () => "");
  if (commit === "") throw new Error(`${source} has no pages`);
  for (const entry of String(await git("ls-tree", "-r", "-z", "-l", "HEAD")).split("\0")) {
    const [, mode, object, size, file] = /^(\d+) blob (\w+) +(\d+)\t(.+)$/s.exec(entry) ?? [];
    const submodule = /^160000 commit [^\t]+\t(.+)$/s.exec(entry)?.[1];
    if (submodule !== undefined) pages.skip(submodule, "a submodule, which is another repository");
    if (file === undefined || !isPage(file)) continue;
    if (mode!.startsWith("100")) await pages.add({ file }, Number(size), () => git("cat-file", "blob", object!));
    else pages.skip(file, "a link, not a file");
  }
  return { commit };
};

function isPage(path: string): boolean {
  // `.md` is all name and no extension for extname, yet GitHub's wiki takes it as a page.
  return PAGE_EXTENSIONS.has(extname(`x${path.slice(path.lastIndexOf("/") + 1)}`).toLowerCase());
}

function withoutCredentials(text: string): string {
  return text.replace(/(https?:\/\/)[^\s/]*@/gi, "$1");
}
