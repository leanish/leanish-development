/** Copies an export of documentation that lives outside the repositories it describes to where the agent can read it. */
import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";

import { type Origin, readOwnFile, readRecord, RECORD, unlistedFiles } from "./export-record.ts";
import { type Page, PageWriter, type SkippedPage } from "./pages.ts";
import { withTempDir } from "./temp-dir.ts";

/** One source's pages, copied. */
export interface ExternalDocs {
  readonly name: string;
  readonly origin: Origin;
  readonly workingCopy: WorkingCopy;
  readonly pages: ReadonlyArray<Page>;
  /** The pages that aren't in the copy, each with why. */
  readonly skipped: ReadonlyArray<string>;
}

/**
 * Copies the export in `directory`, except what's in `readDeny`, for as long as `use` runs. One that isn't complete, or has
 * no page to read, fails.
 */
export async function withExternalDocs<T>(name: string, directory: string, readDeny: ReadonlyArray<string>, use: (docs: ExternalDocs) => Promise<T>): Promise<T> {
  return withTempDir(tmpdir(), "document-it-", async (copy) => {
    const docs = await copyExport(name, directory, readDeny, copy).catch((err: Error) => {
      throw new Error(`${name}: ${err.message}`);
    });
    return use(docs);
  });
}

async function copyExport(name: string, directory: string, readDeny: ReadonlyArray<string>, copy: string): Promise<ExternalDocs> {
  const { pages: listed, skipped, ...origin } = readRecord(directory);
  const root = realpathSync(directory);
  const denied = readDeny.map(realPath);
  const pages = new PageWriter(copy);
  for (const { page, reason } of skipped) pages.skip(page, reason);
  for (const page of listed) await copyPage(page, root, denied, pages);
  for (const file of unlistedFiles(root, { ...origin, pages: listed, skipped })) pages.skip(file, `not listed in ${RECORD}`);
  if (pages.written.length === 0) throw new Error(`${directory} has no pages that can be read (${pages.skipped.map(entry).join("; ")})`);
  return {
    name,
    origin,
    workingCopy: { projectId: name, path: copy, branch: "HEAD", headSha: origin.commit ?? "" },
    pages: pages.written,
    skipped: pages.skipped.map(entry),
  };
}

async function copyPage(page: Page, root: string, denied: ReadonlyArray<string>, pages: PageWriter): Promise<void> {
  const path = join(root, page.file);
  let real: string;
  try {
    real = realpathSync(path);
  } catch (err) {
    throw new Error(`${join(root, RECORD)} lists ${page.file}, which can't be read; export the pages again. ${(err as Error).message}`);
  }
  const stat = lstatSync(path);
  if (real !== path) pages.skip(page.address ?? page.file, "a link, or in a directory that is one");
  else if (!stat.isFile()) pages.skip(page.address ?? page.file, "not a file");
  // The agent's own limits can't: it reads a copy, at another path.
  else if (denied.some((parent) => isAtOrInside(realPath(path), parent))) pages.skip(page.address ?? page.file, "denied by --read-deny");
  else await pages.add(page, stat.size, () => readOwnFile(path));
}

function isAtOrInside(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The path as the disk has it, also in its capitals, so that two ways to write it compare equal. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function entry({ page, reason }: SkippedPage): string {
  return `${page}: ${reason}`;
}
