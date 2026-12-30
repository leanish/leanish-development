/**
 * The only way document-it reads a file from an export, which can change meanwhile. A check on a path says nothing about what
 * opening it finds later, so the check is part of opening. The README says what this can't protect.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs";

/** macOS: fails if any part of the path is a link, not only the last. Node has no name for it. */
const O_NOFOLLOW_ANY = 0x2000_0000;

/** The file at `path`, or its first `limit` bytes. The path is written as the disk has it (`realPath`); fails if any part of it is a link by now, or it isn't a file. */
export function readOwnFile(path: string, limit = Infinity): Buffer {
  // Without O_NONBLOCK, opening a pipe that nobody writes to would never return.
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (process.platform === "darwin" ? O_NOFOLLOW_ANY : constants.O_NOFOLLOW));
  try {
    // Linux has no such flag that Node can use, but says where what was opened is.
    if (process.platform !== "darwin" && openedAt(file) !== path) throw new Error(`${path} is in a directory that is a link`);
    if (!fstatSync(file).isFile()) throw new Error(`${path} isn't a file`);
    return limit === Infinity ? readFileSync(file) : readUpTo(file, limit);
  } finally {
    closeSync(file);
  }
}

/** The file can have grown since its size was read, without an end. */
function readUpTo(file: number, limit: number): Buffer {
  const content = Buffer.alloc(limit);
  let length = 0;
  while (length < limit) {
    const read = readSync(file, content, length, limit - length, null);
    if (read === 0) break;
    length += read;
  }
  return content.subarray(0, length);
}

function openedAt(file: number): string {
  try {
    return readlinkSync(`/proc/self/fd/${file}`);
  } catch (err) {
    throw new Error(`an export can only be read when /proc/self/fd is accessible: ${(err as Error).message}`, { cause: err });
  }
}

/** The path as the disk has it, without links and also in its capitals, so that two ways to write it compare equal. */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}
