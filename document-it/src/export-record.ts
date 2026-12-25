/**
 * `document-it.json`, the record at the root of an export: where its pages come from and which they are. It's written last, so
 * an export that has one is complete. Any script can write it, so nothing in it is taken on trust.
 */
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { list, nonEmptyList, object, string } from "./fields.ts";
import type { Page, SkippedPage } from "./pages.ts";

export const RECORD = "document-it.json";

/** Which version of the documentation the pages are. */
export interface Origin {
  readonly source: string;
  /** An ISO 8601 date, with or without the time. */
  readonly readAt: string;
  readonly commit?: string;
}

export interface ExportRecord extends Origin {
  readonly pages: ReadonlyArray<Page>;
  readonly skipped: ReadonlyArray<SkippedPage>;
}

/** The record of the export in `directory`. */
export function readRecord(directory: string): ExportRecord {
  const where = join(directory, RECORD);
  let text: string;
  try {
    text = String(readOwnFile(where));
  } catch (err) {
    throw new Error(`can't read ${where}; without it, ${directory} isn't a finished export. Export the pages again. ${(err as Error).message}`);
  }
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where} isn't JSON: ${(err as Error).message}`);
  }
  return parseRecord(root, where);
}

export function parseRecord(root: unknown, where: string): ExportRecord {
  const fields = object(root, where, ["source", "readAt", "commit", "pages", "skipped"]);
  const pages = nonEmptyList(fields["pages"], `${where}: pages`).map((entry, i) => page(entry, `${where}: pages[${i}]`));
  const repeated = pages.find(({ file }, i) => pages.findIndex((other) => other.file === file) !== i);
  if (repeated !== undefined) throw new Error(`${where}: pages has '${repeated.file}' twice`);
  return {
    source: string(fields["source"], `${where}: source`),
    readAt: date(fields["readAt"], `${where}: readAt`),
    ...("commit" in fields ? { commit: commit(fields["commit"], `${where}: commit`) } : {}),
    pages,
    skipped: list(fields["skipped"], `${where}: skipped`).map((entry, i) => skippedPage(entry, `${where}: skipped[${i}]`)),
  };
}

/** The file at `path`; fails if it's a link, wherever it leads, or anything else that isn't a file. */
export function readOwnFile(path: string): Buffer {
  // Without O_NONBLOCK, opening a pipe that nobody writes to would never return.
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(file).isFile()) throw new Error(`${path} isn't a file`);
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

/** The files in `directory` that `record` doesn't list. */
export function unlistedFiles(directory: string, record: ExportRecord): ReadonlyArray<string> {
  const known = new Set([RECORD, ...record.pages.map(({ file }) => file)]);
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    // macOS leaves .DS_Store in the directories it shows.
    .filter((entry) => !entry.isDirectory() && !(entry.isFile() && entry.name === ".DS_Store"))
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .filter((file) => !known.has(file));
}

function page(value: unknown, where: string): Page {
  const fields = object(value, where, ["file", "address"]);
  const file = string(fields["file"], `${where}: file`);
  if (file.split("/").some((part) => ["", ".", ".."].includes(part))) throw new Error(`${where}: file must be a path inside the export, like guide/setup.md; got '${file}'`);
  return { file, ...("address" in fields ? { address: address(fields["address"], `${where}: address`) } : {}) };
}

function skippedPage(value: unknown, where: string): SkippedPage {
  const fields = object(value, where, ["page", "reason"]);
  return { page: string(fields["page"], `${where}: page`), reason: string(fields["reason"], `${where}: reason`) };
}

function address(value: unknown, where: string): string {
  const url = URL.parse(string(value, where));
  if (url?.protocol !== "https:" || url.username !== "" || url.password !== "") throw new Error(`${where} must be an https address without credentials`);
  // What URL leaves as is, and Markdown could take as a link of its own.
  return url.origin + url.href.slice(url.origin.length).replace(/[()[\]]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function date(value: unknown, where: string): string {
  const text = string(value, where);
  if (!/^\d{4}-\d\d-\d\d(T[\d:.]+(Z|[+-]\d\d:\d\d))?$/.test(text) || Number.isNaN(Date.parse(text))) throw new Error(`${where} must be a date like 2026-12-25 or 2026-12-25T10:00:00Z; got '${text}'`);
  return text;
}

function commit(value: unknown, where: string): string {
  const text = string(value, where);
  if (!/^[\da-f]{7,64}$/i.test(text)) throw new Error(`${where} must be a commit's hash; got '${text}'`);
  return text;
}
