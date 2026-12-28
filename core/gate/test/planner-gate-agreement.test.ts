/**
 * What secure-it plans, the gate has to accept, and what the docs promise, both have to do. Every combination below gets
 * its expected result from the rules in reference.md, then the move goes through the gate as a PR would.
 */
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import type { GateEnvironment } from "../src/gate.ts";
import { runCompare } from "../src/gate.ts";
import type { GradleInventory } from "../src/gradle.ts";
import { securityCandidates } from "../src/security-candidates.ts";
import type { Tree } from "../src/tree.ts";
import { type FakeResponse, fakeFetch } from "./fake-fetch.ts";

const NOW = new Date("2026-10-07T12:00:00Z");
const AGES = { old: "2026-01-01T00:00:00Z", young: "2026-10-06T00:00:00Z" };

// The version in use, one with an advisory of its own, and one without any.
const USED = "1.0.0";
const FLAWED = "1.0.1";
const CLEAN = "1.0.2";
const NEW_ADVISORY = "GHSA-new2-new2-new2";
const VULNERABILITY = "GHSA-used-used-used";
const MALWARE = "MAL-2026-1";

type Age = keyof typeof AGES;

interface Case {
  /** In the last one, the flawed version keeps the vulnerability and the clean one fixes it. */
  readonly problem: "vulnerability" | "malware" | "malware and a vulnerability";
  readonly flawed: Age;
  readonly clean: Age | undefined;
  /** The `vulnerabilities` exception for the flawed version's advisory, or the used one's. */
  readonly exception: "none" | "valid" | "expired" | "one of its paths" | "another version" | "the used version";
  readonly releaseAge: boolean;
  readonly trusted: boolean;
}

interface Expected {
  readonly version: string;
  readonly aged: boolean;
  readonly needsAgeException: boolean;
}

/** What reference.md promises for `it`: "What secure-it picks", and the wait of a version picked through an exception. */
function promised(it: Case): Expected | undefined {
  if (it.problem !== "vulnerability") {
    // "The nearest clean version that is old enough, trusted or not", then the same choice accepting excepted versions.
    if (it.clean === "old") return { version: CLEAN, aged: true, needsAgeException: false };
    return it.exception === "valid" && it.flawed === "old" ? { version: FLAWED, aged: true, needsAgeException: false } : undefined;
  }
  // The young-fix rule takes the only clean fix however young; trusted packages skip the wait.
  if (it.clean !== undefined) return { version: CLEAN, aged: it.trusted || it.clean === "old", needsAgeException: false };
  if (it.exception !== "valid") return undefined;
  const aged = it.trusted || it.flawed === "old";
  return { version: FLAWED, aged, needsAgeException: !aged && !it.releaseAge };
}

interface Ecosystem {
  readonly package: string;
  /** The two places that use the package. */
  readonly paths: readonly [string, string];
  readonly trust: object;
  /** The repository's files with the package at `version`. */
  files(version: string): Record<string, string>;
  gradle?(version: string): GradleInventory;
  routes(published: Readonly<Record<string, string>>): Record<string, FakeResponse>;
  /** `version` as the ecosystem writes it. */
  written(version: string): string;
}

const npm: Ecosystem = {
  package: "@acme/lib",
  paths: ["node_modules/@acme/lib", "node_modules/app/node_modules/@acme/lib"],
  trust: { npm: { scopes: ["@acme"] } },
  files: (version) => ({
    "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: {
      "": { name: "root", dependencies: { "@acme/lib": "^1.0.0" } },
      ...Object.fromEntries(npm.paths.map((path) => [path, { version, resolved: `https://registry.npmjs.org/@acme/lib/-/lib-${version}.tgz`, integrity: "sha512-AAAA" }])),
    } }),
  }),
  routes: (published) => ({
    "https://registry.npmjs.org/%40acme%2Flib": { body: { time: published, versions: Object.fromEntries(Object.keys(published).map((version) => [version, { _npmUser: { name: "maintainer" }, dist: {} }])) } },
    ...Object.fromEntries(Object.keys(published).map((version) => [`https://registry.npmjs.org/%40acme%2Flib/${version}`, { body: {} }])),
  }),
  written: (version) => version,
};

const maven: Ecosystem = {
  package: "g:lib",
  paths: [":runtimeClasspath", ":testRuntimeClasspath"],
  trust: { Maven: { groups: ["g"] } },
  files: () => ({ "settings.gradle": "" }),
  gradle: (version) => ({ schemaVersion: 1, tree: "worktree", builds: [{ build: ".", configurations: maven.paths.map((id) => (
    { id, kind: "project", resolved: [{ group: "g", name: "lib", version }], unresolved: [], declared: [], error: undefined }
  )) }] }),
  routes: (published) => ({
    "https://repo1.maven.org/maven2/g/lib/maven-metadata.xml": { text: `<metadata><versioning><versions>${Object.keys(published).map((version) => `<version>${version}</version>`).join("")}</versions></versioning></metadata>` },
    ...Object.fromEntries(Object.entries(published).map(([version, at]) => [
      `https://repo1.maven.org/maven2/g/lib/${version}/lib-${version}.pom`, { text: "<project/>", headers: { "last-modified": new Date(at).toUTCString() } },
    ])),
  }),
  written: (version) => version,
};

const sha = (version: string) => version.replaceAll(".", "").padEnd(40, "0");
const actions: Ecosystem = {
  package: "acme/tool",
  paths: [".github/workflows/ci.yml", ".github/workflows/release.yml"],
  trust: { "GitHub Actions": { owners: ["acme"] } },
  files: (version) => Object.fromEntries(actions.paths.map((path) => [path, `jobs:\n  test:\n    steps:\n      - uses: acme/tool@${sha(version)} # v${version}\n`])),
  routes: (published) => ({
    ...Object.fromEntries(Object.keys(published).map((version) => [`https://api.github.com/repos/acme/tool/git/ref/tags/v${version}`, { body: { object: { type: "commit", sha: sha(version) } } }])),
    "https://api.github.com/repos/acme/tool/releases?per_page=100&page=1": {
      body: Object.entries(published).map(([version, published_at]) => ({ tag_name: `v${version}`, published_at, draft: false, immutable: true })),
    },
    ...Object.fromEntries(Object.entries(published).map(([version, published_at]) => [
      `https://api.github.com/repos/acme/tool/releases/tags/v${version}`, { body: { tag_name: `v${version}`, published_at, draft: false, immutable: true } },
    ])),
    "https://api.github.com/repos/acme/tool/security-advisories?state=published&per_page=100": { body: [] },
  }),
  written: (version) => `v${version}`,
};

function environment(ecosystem: Ecosystem, it: Case): GateEnvironment {
  const affected: Record<string, ReadonlyArray<string>> = {
    [USED]: { vulnerability: [VULNERABILITY], malware: [MALWARE], "malware and a vulnerability": [MALWARE, VULNERABILITY] }[it.problem],
    [FLAWED]: it.problem === "malware and a vulnerability" ? [NEW_ADVISORY, VULNERABILITY] : [NEW_ADVISORY],
  };
  const published = { [USED]: AGES.old, [FLAWED]: AGES[it.flawed], ...(it.clean === undefined ? {} : { [CLEAN]: AGES[it.clean] }) };
  const routed = fakeFetch(ecosystem.routes(published));
  return {
    osvScanner: "osv-scanner",
    githubToken: undefined,
    now: () => NOW,
    fetch: async (url, init) => {
      const asked = new URL(url);
      if (asked.host !== "api.github.com" || asked.pathname !== "/advisories") return routed(url, init);
      // GitHub answers for Actions what the scanner does for the others.
      const type = asked.searchParams.get("type");
      const body = asked.searchParams.getAll("affects").flatMap((entry) => entry.split(",")).flatMap((entry) => {
        const version = entry.split("@")[1]!.replace(/^v/, "");
        return (affected[version] ?? []).filter((id) => (id === MALWARE) === (type === "malware")).map((id) => ({ ghsa_id: id === MALWARE ? "GHSA-evil-evil-evil" : id, type, summary: "", severity: "high", identifiers: [], vulnerabilities: [{ package: { ecosystem: "actions", name: "acme/tool" }, vulnerable_version_range: `= ${version}` }] }));
      });
      return fakeFetch({ [url]: { body } })(url, init);
    },
    run: async (command, args) => {
      if (command !== "osv-scanner") throw new Error(`unexpected command ${command}`);
      if (args[0] === "--version") return { code: 0, stdout: "osv-scanner version: 2.6.0\n", stderr: "" };
      const inventory = JSON.parse(await readFile(args[args.indexOf("--lockfile") + 1]!.replace(/^osv-scanner:/, ""), "utf8")) as { results: Array<{ packages: Array<{ package: { version: string } }> }> };
      const packages = inventory.results[0]!.packages.map(({ package: pkg }) => ({ package: pkg, vulnerabilities: (affected[pkg.version] ?? []).map((id) => ({ id })) }));
      return { code: 1, stdout: JSON.stringify({ results: [{ packages }] }), stderr: "" };
    },
  };
}

function treeAt(ecosystem: Ecosystem, it: Case, version: string, id: string): Tree {
  const { written, paths } = ecosystem;
  const covered = { id: NEW_ADVISORY, package: ecosystem.package, version: written(FLAWED), paths, reason: "not reachable", expires: "2026-10-07" };
  const vulnerabilities = {
    none: [],
    valid: [covered],
    expired: [{ ...covered, expires: "2026-10-06" }],
    "one of its paths": [{ ...covered, paths: paths.slice(0, 1) }],
    "another version": [{ ...covered, version: written("1.0.9") }],
    "the used version": [{ ...covered, id: VULNERABILITY, version: written(USED) }],
  }[it.exception];
  const releaseAge = it.releaseAge ? [{ package: ecosystem.package, version: written(FLAWED), advisory: VULNERABILITY, reason: "exploited", expires: "2026-10-07" }] : [];
  const files: Record<string, string> = {
    ...ecosystem.files(version),
    ".github/supply-chain.json": JSON.stringify(it.trusted ? { trustedPackages: ecosystem.trust } : {}),
    ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities, releaseAge }),
  };
  return { id, read: async (file) => files[file], list: async (directory) => Object.keys(files).filter((file) => directory === "." || file.startsWith(`${directory}/`)) };
}

const cases: Case[] = [];
for (const problem of ["vulnerability", "malware", "malware and a vulnerability"] as const)
  for (const flawed of ["old", "young"] as const)
    for (const clean of [undefined, "old", "young"] as const)
      for (const exception of ["none", "valid", "expired", "one of its paths", "another version", "the used version"] as const)
        for (const releaseAge of [false, true])
          for (const trusted of [false, true]) cases.push({ problem, flawed, clean, exception, releaseAge, trusted });

describe.each([["npm", npm], ["Maven", maven], ["GitHub Actions", actions]] as const)("the plan and the gate for %s", (_name, ecosystem) => {
  it.each(cases)("$problem; flawed fix $flawed, clean one $clean; exception $exception, release-age $releaseAge, trusted $trusted", async (it) => {
    const env = environment(ecosystem, it);
    const base = treeAt(ecosystem, it, USED, "base");
    const gate = async (version: string) => {
      const { failures, cooldown } = await runCompare(base, treeAt(ecosystem, it, version, "head"), env, { base: ecosystem.gradle?.(USED), head: ecosystem.gradle?.(version) });
      return { passes: failures.length === 0, failures, held: cooldown.evaluated ? cooldown.held.length > 0 : undefined };
    };
    const { fixes, incomplete } = await securityCandidates(base, env, { head: ecosystem.gradle?.(USED) });
    expect(incomplete).toEqual([]);
    expect(fixes).toHaveLength(1);
    const { to, problem } = fixes[0]!;

    const expected = promised(it);
    if (expected === undefined) {
      expect(to).toBeUndefined();
      expect(problem).toBeTruthy();
      // Without a plan, taking the flawed version by hand has to fail too, unless an exception covers it.
      if (it.exception !== "valid") expect((await gate(FLAWED)).passes).toBe(false);
      return;
    }
    expect({ version: to?.version, aged: to?.aged, needsAgeException: to?.needsAgeException ?? false }).toEqual({ ...expected, version: ecosystem.written(expected.version) });
    const judged = await gate(expected.version);
    if (expected.needsAgeException) expect(judged.failures).toEqual([expect.stringContaining("days ago, under 7), and it isn't the security fix the version rule would take")]);
    else expect(judged.failures).toEqual([]);
    if (judged.passes) expect(judged.held).toBe(!expected.aged);
  });
});
