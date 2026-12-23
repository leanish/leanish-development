import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function newestReleasedVersion(changelog) {
  const heading = changelog.split("\n").find((line) => line.startsWith("## ") && line !== "## Unreleased");
  const release = /^## (\d+\.\d+\.\d+) - \d{4}-\d{2}-\d{2}$/.exec(heading ?? "");
  assert.ok(release, `not a release heading: ${heading}`);
  return release[1];
}

test("the README's current release is the newest one in the changelog", () => {
  const versions = [...read("README.md").matchAll(/current release is \*\*v([^*]*)\*\*/g)].map((match) => match[1]);
  assert.deepEqual(versions, [newestReleasedVersion(read("CHANGELOG.md"))]);
});
