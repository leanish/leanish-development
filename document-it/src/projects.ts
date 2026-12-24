import { sep } from "node:path";

/** A name for each checkout, in order: its directory's, with as many of its parents' as it takes to tell it from the others. */
export function projectNames(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  if (new Set(paths).size < paths.length) throw new Error("the same checkout is listed twice");
  const ending = (path: string, length: number) => path.split(sep).filter((part) => part !== "").slice(-length).join("/");
  return paths.map((path) => {
    let length = 1;
    while (paths.some((other) => other !== path && ending(other, length) === ending(path, length))) length++;
    return ending(path, length);
  });
}
