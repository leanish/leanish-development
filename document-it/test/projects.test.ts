import { expect, it } from "vitest";

import { projectNames } from "../src/projects.ts";

it.each([
  [["/dev/widget", "/dev/widget-server"], ["widget", "widget-server"]],
  [["/dev/api/widget", "/dev/ui/widget", "/dev/other"], ["api/widget", "ui/widget", "other"]],
  [["/a/x/widget", "/b/x/widget"], ["a/x/widget", "b/x/widget"]],
  [["/widget", "/dev/widget"], ["widget", "dev/widget"]],
])("names %j by what tells them apart", (paths, names) => {
  expect(projectNames(paths)).toEqual(names);
});

it("refuses the same checkout twice", () => {
  expect(() => projectNames(["/dev/widget", "/dev/widget"])).toThrow("twice");
});
