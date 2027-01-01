/** Copies an export of documentation that lives outside the repositories it describes to where the agent can read it. */
import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { WorkingCopy } from "@leanish/agent-runtime/types/working-copy";

import { type ExportRecord, type Origin, readRecord, RECORD, unlistedFiles } from "./export-record.ts";
import { readOwnFile, realPath } from "./own-file.ts";
import { MAX_PAGE_BYTES, type Page, PageWriter, type SkippedPage } from "./pages.ts";
import { withTempDir } from "@leanish/tool-runtime/temp-dir";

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
 * Copies the export in `directory`, except what's in `readDenied`, for as long as `use` runs. One that isn't complete, or has
 * no page to read, fails.
 */
export async function withExternalDocs<T>(name: string, directory: string, readDenied: ReadonlyArray<string>, use: (docs: ExternalDocs) => Promise<T>): Promise<T> {
  return withTempDir("document-it", tmpdir(), "document-it-", async (copy) => {
    const docs = await copyExport(name, directory, readDenied, copy).catch((err: Error) => {
      throw new Error(`${name}: ${err.message}`);
    });
    return use(docs);
  });
}

async function copyExport(name: string, directory: string, readDenied: ReadonlyArray<string>, copy: string): Promise<ExternalDocs> {
  // Once: if `directory` is a link, it can lead elsewhere later.
  const root = realPath(directory);
  const found = exportAt(root);
  const { pages: listed, skipped, ...origin } = found.record;
  const denied = readDenied.map(realPath);
  const pages = new PageWriter(copy);
  for (const { page, reason } of skipped) pages.skip(page, reason);
  for (const page of listed) await copyPage(page, root, denied, pages);
  for (const file of unlistedFiles(root, { ...origin, pages: listed, skipped })) pages.skip(file, `not listed in ${RECORD}`);
  if (!isDeepStrictEqual(exportAt(root), found)) throw new Error(`${directory} was replaced while its pages were being read; run the audit again`);
  if (pages.written.length === 0) throw new Error(`${directory} has no pages that can be read (${pages.skipped.map(entry).join("; ")})`);
  return {
    name,
    origin,
    workingCopy: { projectId: name, path: copy, branch: "HEAD", headSha: origin.commit ?? "" },
    pages: pages.written,
    skipped: pages.skipped.map(entry),
  };
}

/** Its record, and which directory it is: another export can have the same record. */
function exportAt(root: string): { readonly record: ExportRecord; readonly dev: number; readonly ino: number } {
  const record = readRecord(root);
  const { dev, ino } = lstatSync(root);
  return { record, dev, ino };
}

async function copyPage(page: Page, root: string, denied: ReadonlyArray<string>, pages: PageWriter): Promise<void> {
  const path = join(root, page.file);
  let real: string;
  try {
    real = realpathSync.native(path);
  } catch (err) {
    throw new Error(`${join(root, RECORD)} lists ${page.file}, which can't be read; export the pages again. ${(err as Error).message}`);
  }
  const stat = lstatSync(path);
  // `real` has the disk's own spelling, which the denied paths are compared with below.
  if (spelling(real) !== spelling(path)) pages.skip(page.address ?? page.file, "a link, or in a directory that is one");
  else if (!stat.isFile()) pages.skip(page.address ?? page.file, "not a file");
  // The agent's own limits can't: it reads a copy, at another path.
  else if (denied.some((parent) => isAtOrInside(real, parent))) pages.skip(page.address ?? page.file, "in a place the agent may not read");
  else await pages.add(page, stat.size, () => readOwnFile(path, MAX_PAGE_BYTES + 1));
}

/** What tells a path from another: macOS usually ignores capitals, and always how an accent is written. */
function spelling(path: string): string {
  return process.platform === "darwin" ? path.normalize("NFC").toLowerCase() : path;
}

/** Both as `realPath` writes them. */
export function isAtOrInside(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function entry({ page, reason }: SkippedPage): string {
  return `${page}: ${reason}`;
}
