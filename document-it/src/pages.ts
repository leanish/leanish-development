/** What a page has to be to reach the agent, wherever it comes from. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { RECORD } from "./export-record.ts";

const AGENT_INSTRUCTIONS = /^(claude(\.local)?|agents(\.override)?)\.md$/i;
const MAX_PAGES = 500;
export const MAX_PAGE_BYTES = 1024 * 1024;

export interface Page {
  /** Its path in the directory that has the pages, with `/`. */
  readonly file: string;
  /** Where it's published, when its path doesn't say so. */
  readonly address?: string;
}

export interface SkippedPage {
  readonly page: string;
  readonly reason: string;
}

/** Writes pages to `directory`, and accounts for those it doesn't. */
export class PageWriter {
  readonly #directory: string;
  readonly #written: Page[] = [];
  readonly #skipped: SkippedPage[] = [];

  constructor(directory: string) {
    this.#directory = directory;
  }

  get written(): ReadonlyArray<Page> {
    return [...this.#written];
  }

  get full(): boolean {
    return this.#written.length === MAX_PAGES;
  }

  get skipped(): ReadonlyArray<SkippedPage> {
    return [...this.#skipped];
  }

  /** Whether it wrote the page. `read` is only called when the page's path and size are fine. */
  async add(page: Page, size: number, read: () => Buffer | Promise<Buffer>): Promise<boolean> {
    const reason = this.full
      ? `beyond the first ${MAX_PAGES} pages`
      : whyNot(page.file, size) ?? write(await read(), join(this.#directory, page.file));
    if (reason === undefined) this.#written.push(page);
    else this.skip(page.address ?? page.file, reason);
    return reason === undefined;
  }

  skip(page: string, reason: string): void {
    this.#skipped.push({ page, reason });
  }
}

const TOO_LARGE = "larger than 1 MiB";

function whyNot(file: string, size: number): string | undefined {
  const parts = file.split("/");
  // Also keeps out `..`.
  if (parts.some((part) => part.startsWith("."))) return "a hidden file";
  // In any case: some disks don't tell them apart.
  if (parts[0]!.toLowerCase() === RECORD) return `in the place of the export's own ${RECORD}`;
  if (AGENT_INSTRUCTIONS.test(parts.at(-1)!)) return "instructions for coding agents";
  // Names can be bytes, decoded by now: two different ones could look the same.
  if (file.includes("\uFFFD")) return "its name isn't UTF-8";
  if (size > MAX_PAGE_BYTES) return TOO_LARGE;
  return undefined;
}

// Synchronous, so that no write is under way when a signal has the directory removed.
function write(content: Buffer, target: string): string | undefined {
  // Again: it can have grown since its size was read.
  if (content.length > MAX_PAGE_BYTES) return TOO_LARGE;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return "not UTF-8 text";
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: "wx" });
  } catch (err) {
    // Where the pages come from can tell apart names that this disk can't, such as two that differ only in case.
    const { code = "" } = err as NodeJS.ErrnoException;
    if (["EEXIST", "ENOTDIR"].includes(code)) return "its name clashes with another page's on this disk";
    if (code === "ENAMETOOLONG") return "its name is too long for this disk";
    throw err;
  }
  return undefined;
}
