import { describe, expect, it } from "vitest";

import { namesRepositoryOf } from "../src/package-version.ts";

const action = (name: string) => ({ ecosystem: "GitHub Actions", name });

describe("namesRepositoryOf", () => {
  it.each([
    ["an action in a subfolder of it", action("acme/tools"), action("acme/tools/setup"), true],
    ["one in a deeper subfolder", action("acme/tools"), action("acme/tools/.github/workflows/ci.yml"), true],
    ["one whose repository has another casing", action("Acme/Tools"), action("acme/tools/setup"), true],
    ["the repository's own action", action("acme/tools"), action("acme/tools"), false],
    ["a repository whose name starts the same", action("acme/tools"), action("acme/toolset/setup"), false],
    ["the repository, recorded by its subfolder", action("acme/tools/setup"), action("acme/tools"), false],
    ["another action of the same repository", action("acme/tools/setup"), action("acme/tools/cache"), false],
    ["another ecosystem's package", { ecosystem: "npm", name: "acme/tools" }, action("acme/tools/setup"), false],
  ])("tells %s", (_label, recorded, current, expected) => {
    expect(namesRepositoryOf(recorded, current)).toBe(expected);
  });
});
