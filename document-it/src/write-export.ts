/** Exports documentation to a directory that `document-it --external` can audit. */
import { lstatSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type ExportRecord, type Origin, parseRecord, readRecord, RECORD, unlistedFiles } from "./export-record.ts";
import { realPath } from "./own-file.ts";
import { PageWriter } from "./pages.ts";
import { withTempDir } from "@leanish/tool-runtime/temp-dir";
import { oneLine, terminal } from "@leanish/tool-runtime/terminal";

/** Brings the pages published at `source`. `scratch` is an empty directory for its own files. */
export type Gather = (source: string, pages: PageWriter, scratch: string) => Promise<Pick<Origin, "commit">>;

/** `<command> <address> <directory>`; resolves to the exit code. */
export async function exportCommand(usage: string, gather: Gather, argv = process.argv.slice(2)): Promise<number> {
  let source: string | undefined;
  let directory: string | undefined;
  try {
    const { positionals } = parseArgs({ args: argv, allowPositionals: true });
    [source, directory] = positionals;
    if (source === undefined || directory === undefined || positionals.length > 2) throw new Error("it takes an address and a directory");
  } catch (err) {
    terminal(process.stderr).write(`${(err as Error).message}\nusage: ${usage}\n`);
    return 64;
  }
  try {
    const { pages, skipped } = await writeExport(source, directory, gather);
    terminal(process.stdout).write(`Exported to ${directory}: ${pages.length} pages. Skipped: ${skipped.length}${skipped.length === 0 ? "" : `, listed in ${RECORD}`}.\n`);
    return 0;
  } catch (err) {
    terminal(process.stderr).write(`${(err as Error).message}\n`);
    return 1;
  }
}

/** Exports to `directory`, replacing the export it may have only once the new one is complete. */
export async function writeExport(source: string, directory: string, gather: Gather): Promise<ExportRecord> {
  const target = resolve(directory);
  checkReplaceable(target, target);
  mkdirSync(dirname(target), { recursive: true });
  // Next to the target, so that moving it there is a rename.
  return withTempDir("document-it", dirname(target), `.${basename(target)}-`, async (temp) => {
    const fresh = join(temp, "export");
    const scratch = join(temp, "scratch");
    for (const path of [fresh, scratch]) mkdirSync(path);
    const readAt = new Date().toISOString();
    const pages = new PageWriter(fresh);
    const origin = await gather(source, pages, scratch);
    const { written, skipped } = pages;
    if (written.length === 0) throw new Error(`${source} has no pages that can be read${skipped.length === 0 ? "" : ` (${skipped.map(({ page, reason }) => oneLine(`${page}: ${reason}`)).join("; ")})`}`);
    const record = parseRecord({ source, readAt, ...origin, pages: written, skipped }, RECORD);
    writeFileSync(join(fresh, RECORD), `${JSON.stringify(record, null, 2)}\n`);
    replace(target, fresh, temp);
    return record;
  });
}

// Synchronous, so that a signal can't end the process between the renames.
function replace(target: string, fresh: string, temp: string): void {
  // Outside `temp`, which is deleted whatever happens.
  const previous = `${temp}-previous`;
  const exists = moveIfExists(target, previous);
  try {
    // Again, now that nobody finds it by its name: a file may have got there meanwhile.
    if (exists) checkReplaceable(previous, target);
    renameSync(fresh, target);
  } catch (err) {
    if (exists) restore(previous, target, err as Error);
    throw err;
  }
  if (exists) discard(previous, temp);
}

/** Leaves it to be deleted with `temp`. The new export is already in place, so failing here only leaves the old one around. */
function discard(previous: string, temp: string): void {
  try {
    renameSync(previous, join(temp, "previous"));
  } catch (err) {
    terminal(process.stderr).write(`the earlier export couldn't be deleted and is now in ${previous}: ${(err as Error).message}\n`);
  }
}

function moveIfExists(from: string, to: string): boolean {
  try {
    renameSync(from, to);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

function restore(previous: string, target: string, cause: Error): void {
  try {
    renameSync(previous, target);
  } catch {
    throw new Error(`${cause.message}; the earlier export is now in ${previous}`, { cause });
  }
}

/** Fails if `directory` has anything but an earlier export, which is all that may be deleted. `target` is its name for the user. */
function checkReplaceable(directory: string, target: string): void {
  let entries: ReadonlyArray<string>;
  try {
    // Replacing it would leave the export it leads to where it is, and out of date.
    if (lstatSync(directory).isSymbolicLink()) throw new Error(`${target} is a link, so it won't be replaced; give the directory it leads to`);
    entries = readdirSync(directory);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (entries.length === 0) return;
  let unlisted: ReadonlyArray<string>;
  try {
    unlisted = unlistedFiles(directory, readRecord(realPath(directory)));
  } catch (err) {
    throw new Error(`${target} has files and isn't an earlier export, so it won't be replaced; choose another directory. ${(err as Error).message}`);
  }
  if (unlisted.length > 0) throw new Error(`${target} has files that aren't in the earlier export, so it won't be replaced; move them first: ${unlisted.map(oneLine).join(", ")}`);
}
