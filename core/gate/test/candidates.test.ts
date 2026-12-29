import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bumpCandidates, untrustedActionReleases } from "../src/bump-candidates.ts";
import { IdentityCheck } from "../src/identity-check.ts";
import { type SecurityFix, securityCandidates } from "../src/security-candidates.ts";
import { parseConfig } from "../src/config.ts";
import { NO_EXCEPTIONS } from "../src/exceptions.ts";
import type { GradleInventory } from "../src/gradle.ts";
import type { GateEnvironment } from "../src/gate.ts";
import { NPM_REGISTRY } from "../src/npm-lock.ts";
import type { NpmRegistry } from "../src/npm-registry.ts";
import { runProcess, type RunProcess } from "../src/process.ts";
import { workingTree } from "../src/tree.ts";
import { fakeFetch } from "./fake-fetch.ts";
import { archive, manifest, serving } from "./tarballs.ts";

const NOW = new Date("2026-10-07T12:00:00Z");
const OLD = "2026-01-01T00:00:00Z";
const YESTERDAY = "2026-10-06T00:00:00Z";

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "supply-chain-candidates-"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

async function tree(locked: Record<string, string>, files: Record<string, string> = {}, root: object = { name: "app" }, extra: Record<string, object> = {}) {
  const packages: Record<string, object> = { "": root, ...extra };
  for (const [name, version] of Object.entries(locked)) {
    packages[`node_modules/${name}`] = { version, resolved: `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`, integrity: "sha512-AAAA" };
  }
  await writeFile(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  return workingTree(repo);
}

/** Every version of `name` the registry lists, with its publish time. */
type Registry = Record<string, Record<string, string>>;

/** Fake osv-scanner answering from `affected` (`name@version` → ids), fake npm registry from `registry`; records scans. */
function environment(affected: Record<string, string[]>, registry: Registry, scans: string[][] = [], manifests: Record<string, object> = {}): GateEnvironment {
  const run: RunProcess = async (command, args, options) => {
    if (command !== "osv-scanner") return runProcess(command, args, options);
    if (args[0] === "--version") return { code: 0, stdout: "osv-scanner version: 2.6.0\n", stderr: "" };
    const inventory = JSON.parse(await readFile(args[args.indexOf("--lockfile") + 1]!.replace(/^osv-scanner:/, ""), "utf8")) as {
      results: Array<{ packages: Array<{ package: { name: string; version: string; ecosystem: string } }> }>;
    };
    const requested = inventory.results[0]!.packages.map(({ package: pkg }) => pkg);
    scans.push(requested.map((pkg) => `${pkg.name}@${pkg.version}`).sort());
    const packages = requested.map((pkg) => ({
      package: pkg,
      // An entry is an id, optionally `!SEVERITY`, optionally `=ALIAS,ALIAS`.
      vulnerabilities: (affected[`${pkg.name}@${pkg.version}`] ?? []).map((entry) => {
        const [named, aliases] = entry.split("=");
        const [id, severity] = named!.split("!");
        return {
          id,
          summary: `${id} summary`,
          ...(aliases === undefined ? {} : { aliases: aliases.split(",") }),
          ...(severity === undefined ? {} : { database_specific: { severity } }),
        };
      }),
    }));
    return { code: 1, stdout: JSON.stringify({ results: [{ packages }] }), stderr: "" };
  };
  const manifest = { _npmUser: { name: "maintainer" }, dist: {} };
  const routes = Object.fromEntries(
    Object.entries(registry).flatMap(([name, versions]) => [
      [
        `https://registry.npmjs.org/${encodeURIComponent(name)}`,
        { body: { time: versions, versions: Object.fromEntries(Object.keys(versions).map((version) => [version, { ...manifest, ...manifests[`${name}@${version}`] }])) } },
      ],
      // Each version's manifest, for its source repository (none here).
      ...Object.keys(versions).map((version) => [`https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, { body: {} }]),
    ]),
  );
  return { run, fetch: fakeFetch(routes), now: () => NOW, osvScanner: "osv-scanner", githubToken: undefined };
}

function moves(fixes: ReadonlyArray<SecurityFix>): Array<[string, string | undefined, string | undefined]> {
  return fixes.map((fix) => [`${fix.name}@${fix.from}`, fix.to?.version, fix.problem]);
}

const ATTESTATIONS = "https://registry.npmjs.org/-/npm/v1/attestations/";
const SLSA = "https://slsa.dev/provenance/v1";

/** A manifest with SLSA provenance at the registry's attestation URL for `key` (`name@version`), its tarball's `integrity`. */
function attested(key: string, integrity: string): object {
  return { _npmUser: { name: "maintainer" }, dist: { integrity, attestations: { url: `${ATTESTATIONS}${key}`, provenance: { predicateType: SLSA } } } };
}

/** A manifest whose attestations the registry lists malformed: reading its provenance fails. */
const MALFORMED = { _npmUser: { name: "maintainer" }, dist: { attestations: { url: "https://example.com/x", provenance: { predicateType: SLSA } } } };

/**
 * `env` serving the provenance statement of each `name@version` in `statements` (→ its tarball's integrity), all
 * built by one repository and workflow; any other attestation lookup fails with HTTP 503.
 */
function withStatements(env: GateEnvironment, statements: Record<string, string>): GateEnvironment {
  return {
    ...env,
    fetch: async (url, init) => {
      if (!url.startsWith(ATTESTATIONS)) return env.fetch(url, init);
      const key = url.slice(ATTESTATIONS.length);
      const integrity = statements[key];
      const respond = (status: number, body: unknown) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
      if (integrity === undefined) return respond(503, {});
      const subject = [{ name: `pkg:npm/${key}`, digest: { sha512: Buffer.from(integrity.slice("sha512-".length), "base64").toString("hex") } }];
      const predicate = { buildDefinition: { externalParameters: { workflow: { repository: "https://github.com/acme/lib", path: ".github/workflows/release.yml" } } } };
      const payload = Buffer.from(JSON.stringify({ subject, predicateType: SLSA, predicate })).toString("base64");
      return respond(200, { attestations: [{ predicateType: SLSA, bundle: { dsseEnvelope: { payload } } }] });
    },
  };
}

/** The fixes whose move an identity check that failed took, as `name@from`, sorted. */
function undecided(fixes: ReadonlyArray<SecurityFix>): string[] {
  return fixes.filter((fix) => fix.undecided === true).map((fix) => `${fix.name}@${fix.from}`).sort();
}

/** `moves`, sorted by package and version. */
function sortedMoves(fixes: ReadonlyArray<SecurityFix>): Array<[string, string | undefined, string | undefined]> {
  return moves(fixes).sort(([a], [b]) => a.localeCompare(b));
}

describe("securityCandidates", () => {
  it("judges coupled directs (vitest with its UI and coverage) on the security batch's snapshot, reading each registry document once", async () => {
    const names = ["vitest", "@vitest/ui", "@vitest/coverage-v8"];
    const versions = ["4.1.7", "4.1.11", "4.1.12"];
    const manifests = Object.fromEntries(names.flatMap((name) => versions.map((version) => [
      `${name}@${version}`, name === "vitest" ? {} : { peerDependencies: { vitest: version } },
    ])));
    const lock = { lockfileVersion: 3, packages: {
      "": { devDependencies: Object.fromEntries(names.map((name) => [name, "^4.1.7"])) },
      ...Object.fromEntries(names.map((name) => [`node_modules/${name}`, {
        version: "4.1.7", resolved: `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-4.1.7.tgz`, integrity: "sha512-AAAA", ...manifests[`${name}@4.1.7`],
      }])),
    } };
    const head = await tree({}, { "package-lock.json": JSON.stringify(lock) });
    const scans: string[][] = [];
    const registry = Object.fromEntries(names.map((name) => [name, Object.fromEntries(versions.map((version) => [version, OLD]))]));
    const env = environment({ "vitest@4.1.7": ["GHSA-a"] }, registry, scans, manifests);
    const fetched: string[] = [];
    const found = await securityCandidates(head, { ...env, fetch: async (url, init) => {
      fetched.push(String(url));
      return env.fetch(url, init);
    } });
    const resolved = await found.npmPeers!.resolve(found.fixes.map((fix) => ({ ...fix, to: fix.to!.version })));
    expect(resolved.additions.map((move) => [move.name, move.to])).toEqual([["@vitest/coverage-v8", "4.1.11"], ["@vitest/ui", "4.1.11"]]);
    expect(scans).toHaveLength(2);
    expect(scans[1]).toContain("@vitest/coverage-v8@4.1.11");
    expect(scans[1]).toContain("vitest@4.1.11");
    for (const name of names) expect(fetched.filter((url) => url === `https://registry.npmjs.org/${encodeURIComponent(name)}`)).toHaveLength(1);
    const bumps = await bumpCandidates(head, environment({}, registry, [], manifests));
    const major = bumps.bumps.find((bump) => bump.name === "vitest")!;
    const coupled = await bumps.npmPeers!.resolve([{ name: major.name, from: major.from, to: major.minor!.version, locations: ["node_modules/vitest"] }]);
    expect(coupled.additions.map((move) => move.to)).toEqual(["4.1.12", "4.1.12"]);
  });

  it("picks the lowest aged fix in the version's own line, scanning every candidate with it in one snapshot", async () => {
    const scans: string[][] = [];
    const affected = { "lib@1.0.0": ["GHSA-a"], "lib@1.0.1": ["GHSA-a"] };
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD, "1.1.0": OLD, "2.0.0": OLD } };
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), environment(affected, registry, scans));
    expect(found.fixes).toEqual([
      {
        ecosystem: "npm",
        name: "lib",
        from: "1.0.0",
        locations: ["node_modules/lib"],
        targets: ["GHSA-a"],
        unfixable: [],
        malicious: false,
        severity: undefined,
        to: { version: "1.0.2", line: "1", aged: true, major: false, blockers: [] },
        problem: undefined,
      },
    ]);
    expect(scans).toEqual([["lib@1.0.0"], ["lib@1.0.0", "lib@1.0.1", "lib@1.0.2", "lib@1.1.0", "lib@2.0.0"]]);
  });

  it("takes a young fix when no fix in the line is old enough, and prefers a young backport to an aged major", async () => {
    const affected = { "lib@1.9.4": ["GHSA-a"] };
    const registry = { lib: { "1.9.4": OLD, "1.9.5": YESTERDAY, "2.0.0": OLD } };
    const found = await securityCandidates(await tree({ lib: "1.9.4" }), environment(affected, registry));
    expect(found.fixes[0]?.to).toEqual({ version: "1.9.5", line: "1", aged: false, major: false, blockers: [] });
  });

  it("moves to the lowest fixing major when only a major fixes, flagged for the agent", async () => {
    const affected = { "lib@1.0.0": ["GHSA-a"], "lib@1.5.0": ["GHSA-a"] };
    const registry = { lib: { "1.0.0": OLD, "1.5.0": OLD, "2.0.0": YESTERDAY, "2.1.0": OLD, "3.0.0": OLD } };
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), environment(affected, registry));
    expect(found.fixes[0]?.to).toEqual({ version: "2.1.0", line: "2", aged: true, major: true, blockers: [] });
  });

  it("fixes A and leaves B when nothing fixes B, never adding an advisory", async () => {
    const affected = { "lib@1.0.0": ["GHSA-a", "GHSA-b"], "lib@1.0.1": ["GHSA-b", "GHSA-new"], "lib@1.0.2": ["GHSA-b"], "lib@1.0.3": [] };
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD } };
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), environment(affected, registry));
    expect(found.fixes[0]).toMatchObject({ targets: ["GHSA-a", "GHSA-b"], unfixable: ["GHSA-b"], to: { version: "1.0.2" } });
  });

  it("leaves a malicious version for the nearest clean aged one: newer in its line, else older, else a newer line", async () => {
    const affected = { "evil@1.0.1": ["MAL-2026-1"], "evil@1.0.2": ["MAL-2026-1"] };
    const newer = await securityCandidates(
      await tree({ evil: "1.0.1" }),
      environment(affected, { evil: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD, "1.0.3": YESTERDAY, "1.0.4": OLD } }),
    );
    expect(newer.fixes[0]).toMatchObject({ malicious: true, to: { version: "1.0.4", aged: true, major: false } });
    const older = await securityCandidates(
      await tree({ evil: "1.0.1" }),
      environment(affected, { evil: { "0.9.0": OLD, "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD, "2.0.0": OLD } }),
    );
    expect(older.fixes[0]?.to?.version).toBe("1.0.0");
    const none = await securityCandidates(await tree({ evil: "1.0.1" }), environment(affected, { evil: { "1.0.1": OLD, "1.0.3": YESTERDAY } }));
    expect(moves(none.fixes)).toEqual([["evil@1.0.1", undefined, "no clean version of evil at least 7 days old to leave the malicious 1.0.1 for"]]);
  });

  it("leaves malware for the aged version that fixes the most, though a young one fixes more and none fixes all", async () => {
    const affected = { "evil@1.0.0": ["MAL-2026-1", "GHSA-a", "GHSA-b", "GHSA-c"], "evil@1.0.1": ["GHSA-a", "GHSA-b"], "evil@1.0.2": ["GHSA-c"], "evil@1.0.3": ["GHSA-new"] };
    const found = await securityCandidates(await tree({ evil: "1.0.0" }), environment(affected, { evil: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD, "1.0.3": OLD, "1.0.4": YESTERDAY } }));
    expect(found.fixes[0]).toMatchObject({ malicious: true, unfixable: ["GHSA-c"], to: { version: "1.0.2", aged: true } });
  });

  it.each([
    { name: "malware", advisory: "MAL-2026-1", excepted: false },
    { name: "an ordinary fix", advisory: "GHSA-a", excepted: false },
    { name: "a fix only an exception allows", advisory: "GHSA-a", excepted: true },
  ])("stops when a publish time can't be read, unless only the search through exceptions needs it: $name", async ({ advisory, excepted }) => {
    const pom = (version: string) => `https://repo1.maven.org/maven2/g/lib/${version}/lib-${version}.pom`;
    const env = environment({ "g:lib@1.0": [advisory], "g:lib@1.1": excepted ? ["GHSA-new"] : [], "other@1.0.0": ["GHSA-x"] }, { other: { "1.0.0": OLD, "1.0.1": OLD } });
    const maven = fakeFetch({
      "https://repo1.maven.org/maven2/g/lib/maven-metadata.xml": { text: "<metadata><versioning><versions><version>1.0</version><version>1.1</version></versions></versioning></metadata>" },
      [pom("1.0")]: { text: "<project/>", headers: { "last-modified": new Date(OLD).toUTCString() } },
      [pom("1.1")]: { status: 429 },
    });
    const fetch: GateEnvironment["fetch"] = (url, init) => (String(url).startsWith("https://repo1.maven.org/") ? maven : env.fetch)(url, init);
    const gradle: GradleInventory = { schemaVersion: 1, tree: "worktree", builds: [{ build: ".", configurations: [{ id: ":runtimeClasspath", kind: "project", resolved: [{ group: "g", name: "lib", version: "1.0" }], unresolved: [], declared: [], error: undefined }] }] };
    const exceptions = { vulnerabilities: [{ id: "GHSA-new", package: "g:lib", version: "1.1", paths: [":runtimeClasspath"], reason: "not reachable", expires: "2026-12-31" }] };
    const candidates = securityCandidates(await tree({ other: "1.0.0" }, { "settings.gradle": "", ".github/supply-chain-exceptions.json": JSON.stringify(exceptions) }), { ...env, fetch }, { head: gradle });
    if (!excepted) return expect(candidates).rejects.toThrow(/POM lookup .* failed with HTTP 429/);
    const { fixes } = await candidates;
    expect(fixes.find((fix) => fix.name === "g:lib")).toMatchObject({ to: undefined, undecided: true, problem: expect.stringMatching(/^g:lib@1\.0's fix can't be decided: POM lookup .* failed with HTTP 429/) });
    expect(fixes.find((fix) => fix.name === "other")?.to?.version).toBe("1.0.1");
  });

  it("lets trusted packages skip the wait, and plans for excepted findings too", async () => {
    const affected = { "@acme/lib@1.0.0": ["GHSA-a"], "other@1.0.0": ["GHSA-x"] };
    const registry = { "@acme/lib": { "1.0.0": OLD, "1.0.1": YESTERDAY, "1.0.2": OLD }, other: { "1.0.0": OLD, "1.0.1": OLD } };
    const exceptions = {
      vulnerabilities: [{ id: "GHSA-x", package: "other", version: "1.0.0", paths: ["node_modules/other"], reason: "dev only", expires: "2026-12-31" }],
    };
    const head = await tree(
      { "@acme/lib": "1.0.0", other: "1.0.0" },
      {
        ".github/supply-chain.json": JSON.stringify({ trustedPackages: { npm: { scopes: ["@acme"] } } }),
        ".github/supply-chain-exceptions.json": JSON.stringify(exceptions),
      },
    );
    const found = await securityCandidates(head, environment(affected, registry));
    // An exception only lets the gate pass `other@1.0.0`: its fix is still planned.
    expect(moves(found.fixes)).toEqual([["@acme/lib@1.0.0", "1.0.1", undefined], ["other@1.0.0", "1.0.1", undefined]]);
    // 1.0.1 is a day old, but a trusted package never waits: nothing holds it.
    expect(found.fixes.find((fix) => fix.name === "@acme/lib")?.to?.aged).toBe(true);
  });

  it("fixes an excepted advisory with the package's others, even when that takes a major", async () => {
    // GHSA-a has an in-line fix (1.0.1); the excepted GHSA-b only a major (2.0.0): one move fixes both.
    const affected = { "lib@1.0.0": ["GHSA-a", "GHSA-b"], "lib@1.0.1": ["GHSA-b"] };
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "2.0.0": OLD } };
    const exceptions = {
      vulnerabilities: [{ id: "GHSA-b", package: "lib", version: "1.0.0", paths: ["node_modules/lib"], reason: "dev only", expires: "2026-12-31" }],
    };
    const head = await tree({ lib: "1.0.0" }, { ".github/supply-chain-exceptions.json": JSON.stringify(exceptions) });
    const found = await securityCandidates(head, environment(affected, registry));
    expect(found.fixes[0]?.to).toEqual({ version: "2.0.0", line: "2", aged: true, major: true, blockers: [] });
  });

  describe("when every fix brings an advisory of its own", () => {
    const affected = { "lib@1.0.0": ["GHSA-a"], "lib@1.0.1": ["GHSA-new"] };
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD } };
    const exception = { id: "GHSA-new", package: "lib", version: "1.0.1", paths: ["node_modules/lib"], reason: "not reachable", expires: "2026-10-07" };
    const excepting = (entry: object) => tree({ lib: "1.0.0" }, { ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities: [entry] }) });

    it("takes the one an unexpired exception covers, and says so", async () => {
      const found = await securityCandidates(await excepting(exception), environment(affected, registry));
      expect(found.fixes[0]).toMatchObject({
        targets: ["GHSA-a"], to: { version: "1.0.1", aged: true, major: false },
        notes: ["lib@1.0.1 was chosen with GHSA-new, which the repository's exceptions cover"],
      });
    });

    it.each([
      ["expired", { expires: "2026-10-06" }],
      ["for another version", { version: "1.0.2" }],
      ["for another advisory", { id: "GHSA-other" }],
      ["for another path", { paths: ["node_modules/x/node_modules/lib"] }],
    ])("takes none when the exception is %s", async (_why, change) => {
      const found = await securityCandidates(await excepting({ ...exception, ...change }), environment(affected, registry));
      expect(moves(found.fixes)).toEqual([["lib@1.0.0", undefined, "no version above 1.0.0 fixes GHSA-a"]]);
    });

    it("waits for one that's still too new, and says so", async () => {
      const young = { lib: { "1.0.0": OLD, "1.0.1": YESTERDAY } };
      const releaseAge = [{ package: "lib", version: "1.0.1", advisory: "GHSA-a", reason: "exploited", expires: "2026-10-07" }];
      for (const ages of [[], releaseAge]) {
        const head = await tree({ lib: "1.0.0" }, { ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities: [exception], releaseAge: ages }) });
        expect(moves((await securityCandidates(head, environment(affected, young))).fixes)).toEqual([
          ["lib@1.0.0", undefined, "no version above 1.0.0 fixes GHSA-a; exceptions cover 1.0.1, but a version taken through them has to be at least 7 days old"],
        ]);
      }
      // The rule's own young fix needs no exception, so it's still chosen.
      expect((await securityCandidates(await excepting(exception), environment({ "lib@1.0.0": ["GHSA-a"] }, young))).fixes[0]?.to).toEqual({ version: "1.0.1", line: "1", aged: false, major: false, blockers: [] });
    });

    it("isn't held by a too-new one from taking one of a later line", async () => {
      const covering = (version: string) => ({ ...exception, version });
      const head = await tree({ lib: "1.0.0" }, { ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities: [covering("1.0.1"), covering("2.0.0")] }) });
      const found = await securityCandidates(head, environment({ ...affected, "lib@2.0.0": ["GHSA-new"] }, { lib: { "1.0.0": OLD, "1.0.1": YESTERDAY, "2.0.0": OLD } }));
      expect(found.fixes[0]?.to).toMatchObject({ version: "2.0.0", aged: true, major: true });
    });

    it("says when an excepted one's publish date is unknown, instead of telling to wait", async () => {
      const env = environment(affected, registry);
      const undated: GateEnvironment = { ...env, fetch: async (url, init) => {
        const response = await env.fetch(url, init);
        if (url !== "https://registry.npmjs.org/lib") return response;
        const { time, ...rest } = await response.json() as { time: Record<string, string> };
        const body = { ...rest, time: Object.fromEntries(Object.entries(time).filter(([version]) => version !== "1.0.1")) };
        return { ...response, json: async () => body, text: async () => JSON.stringify(body) };
      } };
      expect(moves((await securityCandidates(await excepting(exception), undated)).fixes)).toEqual([
        ["lib@1.0.0", undefined, "no version above 1.0.0 fixes GHSA-a; exceptions cover 1.0.1, but without a publish date the gate can trust it can't prove its age"],
      ]);
    });

    it("takes a clean partial fix when the ones that fix more are too new, without a note", async () => {
      const partial = { "lib@1.0.0": ["GHSA-a", "GHSA-b"], "lib@1.0.1": ["GHSA-b"], "lib@1.0.2": ["GHSA-a"], "lib@1.0.3": ["GHSA-new"] };
      const versions = { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": YESTERDAY, "1.0.3": YESTERDAY } };
      const without = await securityCandidates(await tree({ lib: "1.0.0" }), environment(partial, versions));
      expect(without.fixes[0]?.to).toBeUndefined();
      const found = await securityCandidates(await excepting({ ...exception, version: "1.0.3" }), environment(partial, versions));
      expect(found.fixes[0]).toMatchObject({ to: { version: "1.0.1", aged: true }, unfixable: ["GHSA-b"] });
      expect(found.fixes[0]).not.toHaveProperty("notes");
      // An exception that changes nothing about what can be taken changes no choice either.
      const inherited = { ...partial, "lib@1.0.0": ["GHSA-a", "GHSA-b", "GHSA-new"], "lib@1.0.1": ["GHSA-b", "GHSA-new"], "lib@1.0.3": ["GHSA-a", "GHSA-b"] };
      const unchanged = (await securityCandidates(await excepting(exception), environment(inherited, versions))).fixes[0];
      expect(unchanged?.to).toBeUndefined();
      expect(unchanged).not.toHaveProperty("notes");
    });

    it("isn't used to leave malware", async () => {
      const found = await securityCandidates(await excepting(exception), environment({ "lib@1.0.0": ["MAL-2026-1"], "lib@1.0.1": ["GHSA-new"] }, registry));
      expect(moves(found.fixes)).toEqual([["lib@1.0.0", undefined, "no clean version of lib at least 7 days old to leave the malicious 1.0.0 for"]]);
    });

    it("names every advisory the version has that exceptions cover", async () => {
      const inherited = { "lib@1.0.0": ["GHSA-a", "GHSA-old"], "lib@1.0.1": ["GHSA-new", "GHSA-old"] };
      const head = await tree({ lib: "1.0.0" }, { ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities: [exception, { ...exception, id: "GHSA-old" }] }) });
      const found = await securityCandidates(head, environment(inherited, registry));
      expect(found.fixes[0]).toMatchObject({ to: { version: "1.0.1" }, notes: [expect.stringMatching(/^lib@1\.0\.1 was chosen with GHSA-new, GHSA-old, which/)] });
    });

    it("needs every advisory the version brings covered", async () => {
      const found = await securityCandidates(await excepting(exception), environment({ ...affected, "lib@1.0.1": ["GHSA-new", "GHSA-more"] }, registry));
      expect(found.fixes[0]?.to).toBeUndefined();
    });

    it("doesn't take a version that keeps the advisory to fix, even an excepted one", async () => {
      const found = await securityCandidates(await excepting({ ...exception, id: "GHSA-a" }), environment({ ...affected, "lib@1.0.1": ["GHSA-a"] }, registry));
      expect(found.fixes[0]?.to).toBeUndefined();
    });

    it("never takes malware", async () => {
      const found = await securityCandidates(await excepting(exception), environment({ ...affected, "lib@1.0.1": ["GHSA-new", "MAL-2026-1"] }, registry));
      expect(found.fixes[0]?.to).toBeUndefined();
    });

    it("keeps a higher version that needs no exception, whatever its line", async () => {
      const found = await securityCandidates(await excepting(exception), environment(affected, { lib: { ...registry.lib, "2.0.0": OLD } }));
      expect(found.fixes[0]).toMatchObject({ to: { version: "2.0.0", major: true } });
      expect(found.fixes[0]?.notes).toBeUndefined();
    });

    it("keeps the partial fix the rule finds without exceptions", async () => {
      // 1.0.2 fixes GHSA-a and leaves GHSA-b; only the excepted 1.0.1 fixes GHSA-b, but not GHSA-a.
      const partial = { "lib@1.0.0": ["GHSA-a", "GHSA-b"], "lib@1.0.1": ["GHSA-a", "GHSA-new"], "lib@1.0.2": ["GHSA-b"] };
      const found = await securityCandidates(await excepting(exception), environment(partial, { lib: { ...registry.lib, "1.0.2": OLD } }));
      expect(found.fixes[0]).toMatchObject({ unfixable: ["GHSA-b"], to: { version: "1.0.2" } });
    });

    it("lets the peer set take the excepted target too", async () => {
      const lock = { lockfileVersion: 3, packages: {
        "": { name: "app", dependencies: { lib: "^1.0.0", plugin: "^1.0.0" } },
        "node_modules/lib": { version: "1.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-1.0.0.tgz", integrity: "sha512-AAAA" },
        "node_modules/plugin": { version: "1.0.0", resolved: "https://registry.npmjs.org/plugin/-/plugin-1.0.0.tgz", integrity: "sha512-AAAA", peerDependencies: { lib: "^1.0.0" } },
      } };
      const env = environment(affected, { ...registry, plugin: { "1.0.0": OLD } }, [], { "plugin@1.0.0": { peerDependencies: { lib: "^1.0.0" } } });
      const blockedWith = async (vulnerabilities: object[]) => {
        const head = await tree({}, { "package-lock.json": JSON.stringify(lock), ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities }) });
        const found = await securityCandidates(head, env);
        return (await found.npmPeers!.resolve([{ name: "lib", from: "1.0.0", to: "1.0.1", locations: ["node_modules/lib"] }])).blocked;
      };
      expect(await blockedWith([exception])).toEqual([]);
      expect(await blockedWith([])).toHaveLength(1);
    });

    it("judges the peer set's excepted target only where it lands", async () => {
      const lock = { lockfileVersion: 3, packages: {
        "": { name: "app", dependencies: { lib: "^1.0.0", plugin: "^1.0.0" } },
        "node_modules/lib": { version: "1.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-1.0.0.tgz", integrity: "sha512-AAAA" },
        "node_modules/plugin": { version: "1.0.0", resolved: "https://registry.npmjs.org/plugin/-/plugin-1.0.0.tgz", integrity: "sha512-AAAA", peerDependencies: { lib: "^1.0.0" } },
      } };
      const env = environment(affected, { lib: { ...registry.lib, "1.0.2": OLD }, plugin: { "1.0.0": OLD } }, [], { "plugin@1.0.0": { peerDependencies: { lib: "^1.0.0" } } });
      const head = await tree({}, { "package-lock.json": JSON.stringify(lock), ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities: [exception] }) });
      const found = await securityCandidates(head, env);
      const elsewhere = (to: string) => found.npmPeers!.resolve([
        { name: "lib", from: "1.0.0", to: "1.0.1", locations: ["node_modules/lib"] },
        { name: "lib", from: "0.9.0", to, locations: ["other/node_modules/lib"] },
      ]);
      expect((await elsewhere("1.0.2")).blocked).toEqual([]);
      expect((await elsewhere("1.0.1")).blocked).toHaveLength(1);
    });

    it("doesn't let the peer set bring an excepted companion", async () => {
      const peers = { "plugin@1.0.0": { peerDependencies: { lib: "1.0.0" } }, "plugin@1.0.1": { peerDependencies: { lib: "1.0.1" } } };
      const lock = { lockfileVersion: 3, packages: {
        "": { name: "app", dependencies: { lib: "^1.0.0", plugin: "^1.0.0" } },
        "node_modules/lib": { version: "1.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-1.0.0.tgz", integrity: "sha512-AAAA" },
        "node_modules/plugin": { version: "1.0.0", resolved: "https://registry.npmjs.org/plugin/-/plugin-1.0.0.tgz", integrity: "sha512-AAAA", ...peers["plugin@1.0.0"] },
      } };
      const vulnerabilities = [{ ...exception, package: "plugin", paths: ["node_modules/plugin"] }];
      const head = await tree({}, { "package-lock.json": JSON.stringify(lock), ".github/supply-chain-exceptions.json": JSON.stringify({ vulnerabilities }) });
      const resolved = async (plugin: string[]) => {
        const env = environment({ "lib@1.0.0": ["GHSA-a"], "plugin@1.0.1": plugin }, { ...registry, plugin: { "1.0.0": OLD, "1.0.1": OLD } }, [], peers);
        return (await securityCandidates(head, env)).npmPeers!.resolve([{ name: "lib", from: "1.0.0", to: "1.0.1", locations: ["node_modules/lib"] }]);
      };
      expect((await resolved([])).additions).toEqual([expect.objectContaining({ name: "plugin", to: "1.0.1" })]);
      expect((await resolved(["GHSA-new"])).blocked).toHaveLength(1);
    });
  });

  it("says why when nothing fixes, or an older fix's publish time is unknown", async () => {
    const affected = { "lib@1.0.0": ["GHSA-a"], "lib@1.1.0": ["GHSA-a"], "odd@1.0.0": ["GHSA-o"] };
    const registry = { lib: { "1.0.0": OLD, "1.1.0": OLD }, odd: { "1.0.0": OLD, "1.0.2": OLD } };
    const head = await tree({ lib: "1.0.0", odd: "1.0.0" });
    const env = environment(affected, registry);
    const withUndated: GateEnvironment = {
      ...env,
      fetch: async (url, init) => {
        if (url === "https://registry.npmjs.org/odd") {
          const manifest = { _npmUser: { name: "maintainer" }, dist: {} };
          const body = { time: { "1.0.0": OLD, "1.0.2": OLD }, versions: { "1.0.0": manifest, "1.0.1": manifest, "1.0.2": manifest } };
          return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
        }
        return env.fetch(url, init);
      },
    };
    const found = await securityCandidates(head, withUndated);
    expect(moves(found.fixes)).toEqual([
      ["lib@1.0.0", undefined, "no version above 1.0.0 fixes GHSA-a"],
      ["odd@1.0.0", undefined, "the publish time of 1.0.1 (fixing, line 1) is unknown, so the rule can't tell which fix is old enough"],
    ]);
  });
});

/** `environment` plus `lib`'s own repository (acme/lib) publishing `advisories`, which OSV doesn't have. */
function withRepositoryAdvisories(env: GateEnvironment, advisories: object[]): GateEnvironment {
  return { ...env, fetch: async (url, init) => {
    if (/^https:\/\/registry\.npmjs\.org\/lib\/[^/]+$/.test(String(url))) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ repository: "github:acme/lib" }), text: async () => "" };
    if (String(url) === "https://api.github.com/repos/acme/lib/security-advisories?state=published&per_page=100") {
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => advisories, text: async () => "" };
    }
    return env.fetch(url, init);
  } };
}
const repositoryAdvisory = (id: string, range: string) => ({ ghsa_id: id, state: "published", vulnerabilities: [{ package: { ecosystem: "npm", name: "lib" }, vulnerable_version_range: range }] });

describe("securityCandidates and repository-only advisories", () => {
  it("proposes no fix for an advisory only the project's repository publishes, and says so", async () => {
    const env = withRepositoryAdvisories(environment({}, { lib: { "1.0.0": OLD, "1.0.1": OLD } }), [repositoryAdvisory("GHSA-repo", "< 1.0.1")]);
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), env);
    expect(moves(found.fixes)).toEqual([[
      "lib@1.0.0", undefined,
      "lib@1.0.0 is affected by GHSA-repo, only in the project's repository advisories (not corroborated by the sources this decision used): no fix is proposed until a reviewed source lists it",
    ]]);
    expect(found.fixes[0]?.unreviewedOnly).toBe(true);
  });

  it("notes another version's unreviewed advisory on the package's reviewed fix, without blocking it", async () => {
    const lock = { lockfileVersion: 3, packages: { "": { name: "app" },
      "node_modules/lib": { version: "1.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-1.0.0.tgz", integrity: "sha512-AAAA" },
      "node_modules/other/node_modules/lib": { version: "2.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-2.0.0.tgz", integrity: "sha512-AAAA" },
      "node_modules/other": { version: "1.0.0", resolved: "https://registry.npmjs.org/other/-/other-1.0.0.tgz", integrity: "sha512-AAAA" } } };
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "2.0.0": OLD, "2.0.1": OLD }, other: { "1.0.0": OLD } };
    const env = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, registry), [repositoryAdvisory("GHSA-repo", ">= 2.0.0, < 2.0.1")]);
    const fixes = (await securityCandidates(await tree({}, { "package-lock.json": JSON.stringify(lock) }), env)).fixes;
    expect(moves(fixes)).toEqual([["lib@1.0.0", "1.0.1", undefined]]);
    expect(fixes[0]?.notes).toEqual([expect.stringContaining("lib@2.0.0 is affected by GHSA-repo, only in the project's repository advisories")]);
  });

  it("notes an unreviewed advisory on the very version a reviewed fix moves, whether the move leaves it or not", async () => {
    const note = "lib@1.0.0 is affected by GHSA-repo, only in the project's repository advisories (not corroborated by the sources this decision used): these advisories alone don't trigger an update";
    for (const range of ["< 1.0.1", "< 2.0.0"]) {
      const env = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: { "1.0.0": OLD, "1.0.1": OLD } }), [repositoryAdvisory("GHSA-repo", range)]);
      const fixes = (await securityCandidates(await tree({ lib: "1.0.0" }), env)).fixes;
      expect(moves(fixes)).toEqual([["lib@1.0.0", "1.0.1", undefined]]);
      expect(fixes[0]?.notes).toEqual([note]);
    }
    // With the reviewed fix blocked, it's reported like the rest.
    const blocked = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: { "1.0.0": OLD } }), [repositoryAdvisory("GHSA-repo", "< 2.0.0")]);
    const reported = (await securityCandidates(await tree({ lib: "1.0.0" }), blocked)).fixes;
    expect(reported.map((fix) => fix.problem)).toEqual([
      expect.stringContaining("no version above 1.0.0 fixes"),
      "lib@1.0.0 is affected by GHSA-repo, only in the project's repository advisories (not corroborated by the sources this decision used): no fix is proposed until a reviewed source lists it",
    ]);
    expect(reported.map((fix) => fix.unreviewedOnly)).toEqual([undefined, true]);
  });

  it("lets one rule a candidate out, records the veto, and may steer to a young version", async () => {
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": YESTERDAY } };
    const env = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, registry), [repositoryAdvisory("GHSA-b", ">= 1.0.1, < 1.0.2")]);
    const [fix] = (await securityCandidates(await tree({ lib: "1.0.0" }), env)).fixes;
    expect(fix).toMatchObject({ targets: ["GHSA-a"], to: { version: "1.0.2", aged: false }, vetoed: [{ version: "1.0.1", advisories: ["GHSA-b"] }] });
  });

  it("names the vetoes when they rule out every fix, and counts what it doesn't show", async () => {
    const env = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD } }), [repositoryAdvisory("GHSA-b", ">= 1.0.1")]);
    const [fix] = (await securityCandidates(await tree({ lib: "1.0.0" }), env)).fixes;
    expect(fix?.problem).toBe("no version above 1.0.0 fixes GHSA-a; advisories no reviewed source corroborates ruled out 1.0.1 (GHSA-b), 1.0.2 (GHSA-b)");
    const versions = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`1.0.${i}`, OLD]));
    const many = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: versions }), [repositoryAdvisory("GHSA-b", ">= 1.0.1")]);
    const [counted] = (await securityCandidates(await tree({ lib: "1.0.0" }), many)).fixes;
    expect(counted?.problem).toBe(`no version above 1.0.0 fixes GHSA-a; advisories no reviewed source corroborates ruled out ${Array.from({ length: 10 }, (_, i) => `1.0.${i + 1} (GHSA-b)`).join(", ")} and 2 more`);
  });

  it("names, when no single version fixes every fixable target, the vetoes against those targets only", async () => {
    // GHSA-c has no fix anywhere; 1.0.3 alone fixes GHSA-a and GHSA-b, but a repository advisory rules it out.
    const affected = { "lib@1.0.0": ["GHSA-a", "GHSA-b", "GHSA-c"], "lib@1.0.1": ["GHSA-b", "GHSA-c"], "lib@1.0.2": ["GHSA-a", "GHSA-c"], "lib@1.0.3": ["GHSA-c"] };
    const env = withRepositoryAdvisories(environment(affected, { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD, "1.0.3": OLD } }), [repositoryAdvisory("GHSA-u", ">= 1.0.3")]);
    const [fix] = (await securityCandidates(await tree({ lib: "1.0.0" }), env)).fixes;
    expect(fix?.problem).toBe("no single version above 1.0.0 fixes all of GHSA-a, GHSA-b, though each has a fix; advisories no reviewed source corroborates ruled out 1.0.3 (GHSA-u)");
  });

  it("records the vetoes nearest the choice, on either side, and counts the rest", async () => {
    // One open-ended repository advisory over 24 candidates below the aged fix 1.0.25.
    const versions = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`1.0.${i}`, OLD]));
    const below = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: versions }), [repositoryAdvisory("GHSA-b", ">= 1.0.1, < 1.0.25")]);
    const [fix] = (await securityCandidates(await tree({ lib: "1.0.0" }), below)).fixes;
    expect(fix?.to?.version).toBe("1.0.25");
    expect(fix?.vetoed?.map((veto) => veto.version)).toEqual(Array.from({ length: 10 }, (_, i) => `1.0.${i + 15}`));
    expect(fix?.vetoesLeftOut).toBe(14);
    // Above an aged fix too: the nearest ten of 29, the rest counted.
    const above = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: versions }), [repositoryAdvisory("GHSA-b", ">= 1.0.2")]);
    const [aged] = (await securityCandidates(await tree({ lib: "1.0.0" }), above)).fixes;
    expect(aged).toMatchObject({ to: { version: "1.0.1" }, vetoesLeftOut: 19 });
    expect(aged?.vetoed?.map((veto) => veto.version)).toEqual(Array.from({ length: 10 }, (_, i) => `1.0.${i + 2}`));
  });

  it("records the veto that took the aged fix and left a young one", async () => {
    const env = withRepositoryAdvisories(environment({ "lib@1.0.0": ["GHSA-a"] }, { lib: { "1.0.0": OLD, "1.0.1": YESTERDAY, "1.1.0": OLD } }), [repositoryAdvisory("GHSA-b", ">= 1.1.0")]);
    const [fix] = (await securityCandidates(await tree({ lib: "1.0.0" }), env)).fixes;
    expect(fix).toMatchObject({ to: { version: "1.0.1", aged: false }, vetoed: [{ version: "1.1.0", advisories: ["GHSA-b"] }] });
  });

  it("records the vetoes nearest a choice leaving malware, a newer one before a downgrade and an older one after it", async () => {
    const registry = { lib: { "1.0.1": OLD, "1.0.3": OLD, "1.0.5": OLD, "1.0.6": OLD } };
    const env = withRepositoryAdvisories(environment({ "lib@1.0.5": ["MAL-2026-1"] }, registry), [repositoryAdvisory("GHSA-b", ">= 1.0.6"), repositoryAdvisory("GHSA-c", "< 1.0.2")]);
    const [fix] = (await securityCandidates(await tree({ lib: "1.0.5" }), env)).fixes;
    expect(fix).toMatchObject({ malicious: true, to: { version: "1.0.3" }, vetoed: [{ version: "1.0.6", advisories: ["GHSA-b"] }, { version: "1.0.1", advisories: ["GHSA-c"] }] });
    expect(fix?.vetoesLeftOut).toBeUndefined();
  });

  it("records the veto on a trusted package's move too", async () => {
    // An aged 1.0.3 too: the rule would take it for anyone else; a trusted package takes the lowest fix, 1.0.2.
    const registry = { "@leanish/lib": { "1.0.0": OLD, "1.0.1": YESTERDAY, "1.0.2": YESTERDAY, "1.0.3": OLD } };
    const env = environment({ "@leanish/lib@1.0.0": ["GHSA-a"] }, registry);
    const advisories = [{ ghsa_id: "GHSA-b", state: "published", vulnerabilities: [{ package: { ecosystem: "npm", name: "@leanish/lib" }, vulnerable_version_range: ">= 1.0.1, < 1.0.2" }] }];
    const trusted = { ...env, fetch: async (url: string, init?: Parameters<typeof env.fetch>[1]) => {
      if (/^https:\/\/registry\.npmjs\.org\/%40leanish%2Flib\/[^/]+$/.test(url)) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ repository: "github:leanish/lib" }), text: async () => "" };
      if (url === "https://api.github.com/repos/leanish/lib/security-advisories?state=published&per_page=100") return { ok: true, status: 200, headers: { get: () => null }, json: async () => advisories, text: async () => "" };
      return env.fetch(url, init);
    } };
    const head = await tree({ "@leanish/lib": "1.0.0" }, { ".github/supply-chain.json": JSON.stringify({ trustedPackages: { npm: { scopes: ["@leanish"] } } }) });
    const [fix] = (await securityCandidates(head, trusted)).fixes;
    expect(fix).toMatchObject({ to: { version: "1.0.2" }, vetoed: [{ version: "1.0.1", advisories: ["GHSA-b"] }] });
  });
});

describe("securityCandidates, regressions", () => {
  it("regroups targets on the second snapshot, where a candidate can link an alias into another canonical id", async () => {
    const affected = { "lib@1.0.0": ["CVE-2026-1"], "lib@1.0.1": ["GHSA-a=CVE-2026-1"] };
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": OLD } };
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), environment(affected, registry));
    expect(found.fixes[0]).toMatchObject({ targets: ["GHSA-a"], to: { version: "1.0.2" } });
  });

  it("reports the highest severity among a version's failing advisories", async () => {
    const affected = { "lib@1.0.0": ["GHSA-a!MODERATE", "GHSA-b!CRITICAL", "GHSA-c"] };
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), environment(affected, { lib: { "1.0.0": OLD, "1.0.1": OLD } }));
    expect(found.fixes[0]?.severity).toBe("CRITICAL");
  });

  it("makes a trusted package wait too when it leaves malware", async () => {
    const affected = { "@acme/lib@1.0.1": ["MAL-2026-2"] };
    const head = await tree({ "@acme/lib": "1.0.1" }, { ".github/supply-chain.json": JSON.stringify({ trustedPackages: { npm: { scopes: ["@acme"] } } }) });
    // A package that shipped malware can't vouch for its next release: the young 1.0.2 isn't taken, and nothing else is clean.
    const young = { "@acme/lib": { "1.0.1": OLD, "1.0.2": YESTERDAY } };
    const [blocked] = (await securityCandidates(head, environment(affected, young))).fixes;
    expect(blocked).toMatchObject({ malicious: true, to: undefined });
    expect(blocked?.problem).toContain("days old to leave the malicious 1.0.1");
    // An older clean version that waited is taken instead: a downgrade in its line.
    const withOlder = { "@acme/lib": { "1.0.0": OLD, "1.0.1": OLD, "1.0.2": YESTERDAY } };
    const [fix] = (await securityCandidates(head, environment(affected, withOlder))).fixes;
    expect(fix).toMatchObject({ malicious: true, to: { version: "1.0.0", aged: true } });
    // A clean version without a publish date can't prove its age, however long one waits: the refusal says so.
    const undated = { "@acme/lib": { "1.0.1": OLD, "1.0.2": "not a date" } };
    const [refused] = (await securityCandidates(head, environment(affected, undated))).fixes;
    expect(refused).toMatchObject({ malicious: true, to: undefined });
    expect(refused?.problem).toContain("without a publish date the gate can trust");
  });

  it("keeps a publisher identity break the gate would reject as a blocker on the move", async () => {
    const affected = { "lib@1.0.0": ["GHSA-a"] };
    const env = environment(affected, { lib: { "1.0.0": OLD, "1.0.1": OLD } });
    const manifest = (publisher: string) => ({ _npmUser: { name: publisher }, dist: { tarball: "https://registry.npmjs.org/lib/-/lib.tgz", integrity: "sha512-BBBB" } });
    const withPublishers: GateEnvironment = {
      ...env,
      fetch: async (url, init) => {
        if (url !== "https://registry.npmjs.org/lib") return env.fetch(url, init);
        const body = { time: { "1.0.0": OLD, "1.0.1": "2026-02-01T00:00:00Z" }, versions: { "1.0.0": manifest("maintainer"), "1.0.1": manifest("stranger") } };
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
      },
    };
    const found = await securityCandidates(await tree({ lib: "1.0.0" }), withPublishers);
    expect(found.fixes[0]?.to?.version).toBe("1.0.1");
    expect(found.fixes[0]?.to?.blockers).toEqual([expect.stringContaining("stranger")]);
  });

  it("keeps judging a move with its package's other copies when the direct-peer closure rechecks it", async () => {
    // As below: alice's lib 1.0.0 and bob's nested 2.0.0 both move; lib also has a satisfied peer, so it's a peer anchor.
    const registry = { lib: { "1.0.0": OLD, "2.0.0": "2026-06-01T00:00:00Z", "1.0.1": "2026-07-01T00:00:00Z", "2.0.1": "2026-07-01T00:00:00Z" }, host: { "1.0.0": OLD } };
    const publishers = { "lib@1.0.0": "alice", "lib@2.0.0": "bob", "lib@1.0.1": "bob", "lib@2.0.1": "bob" };
    const manifests = Object.fromEntries(Object.entries(publishers).map(([key, name]) => [key, { _npmUser: { name }, peerDependencies: { host: "^1.0.0" } }]));
    const head = await tree({ host: "1.0.0" }, {}, { name: "app", devDependencies: { lib: "^1.0.0", host: "^1.0.0" } }, {
      "node_modules/lib": { version: "1.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-1.0.0.tgz", integrity: "sha512-AAAA", peerDependencies: { host: "^1.0.0" } },
      "node_modules/x/node_modules/lib": { version: "2.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-2.0.0.tgz", integrity: "sha512-AAAA" },
    });
    const found = await securityCandidates(head, environment({ "lib@1.0.0": ["GHSA-a"], "lib@2.0.0": ["GHSA-a"] }, registry, [], manifests));
    expect(found.fixes.map((fix) => fix.to?.blockers)).toEqual([[], []]);
    const resolved = await found.npmPeers!.resolve(found.fixes.map((fix) => ({ name: fix.name, from: fix.from, to: fix.to!.version, locations: fix.locations })));
    expect(resolved.blocked).toEqual([]);
    expect(resolved.sets).toEqual([["host", "lib"]]);
  });

  it("judges each move's publisher against every copy of the package moving with it, as verification will", async () => {
    // alice published 1.0.0; bob 2.0.0 and both fixes. Alone, 1.0.0's fix has a publisher with no history up to it.
    const registry = { lib: { "1.0.0": OLD, "2.0.0": "2026-06-01T00:00:00Z", "1.0.1": "2026-07-01T00:00:00Z", "2.0.1": "2026-07-01T00:00:00Z" } };
    const publishers = { "lib@1.0.0": "alice", "lib@2.0.0": "bob", "lib@1.0.1": "bob", "lib@2.0.1": "bob" };
    const manifests = Object.fromEntries(Object.entries(publishers).map(([key, name]) => [key, { _npmUser: { name } }]));
    const nested = { "node_modules/x/node_modules/lib": { version: "2.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-2.0.0.tgz", integrity: "sha512-AAAA" } };
    const head = await tree({ lib: "1.0.0" }, {}, { name: "app" }, nested);
    const blockers = (found: { fixes: ReadonlyArray<SecurityFix> }) => found.fixes.map((fix) => [`${fix.name}@${fix.from}`, fix.to?.version, fix.to?.blockers])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    const refused = [expect.stringContaining("its publisher bob hadn't published any version up to the one it replaces")];

    // Both copies fail and move in one unit: bob's own 2.0.0 is history for both moves.
    const both = await securityCandidates(head, environment({ "lib@1.0.0": ["GHSA-a"], "lib@2.0.0": ["GHSA-a"] }, registry, [], manifests));
    expect(blockers(both)).toEqual([["lib@1.0.0", "1.0.1", []], ["lib@2.0.0", "2.0.1", []]]);
    // Only 1.0.0 fails: 2.0.0 is retained, so it lends no history.
    const alone = await securityCandidates(head, environment({ "lib@1.0.0": ["GHSA-a"] }, registry, [], manifests));
    expect(blockers(alone)).toEqual([["lib@1.0.0", "1.0.1", refused]]);
    // A malicious 1.0.0 leaves in the malware unit, without 2.0.0's ordinary fix: it borrows none of its history.
    const malware = await securityCandidates(head, environment({ "lib@1.0.0": ["MAL-2026-1"], "lib@2.0.0": ["GHSA-a"] }, registry, [], manifests));
    expect(blockers(malware)).toEqual([["lib@1.0.0", "1.0.1", refused], ["lib@2.0.0", "2.0.1", []]]);
    // A sibling without a move lends nothing, and blocks the package anyway (secure-it's `selectWork`).
    const stuck = await securityCandidates(head, environment({ "lib@1.0.0": ["GHSA-a"], "lib@2.0.0": ["GHSA-b"], "lib@2.0.1": ["GHSA-b"] }, registry, [], manifests));
    expect(blockers(stuck)).toEqual([["lib@1.0.0", "1.0.1", refused], ["lib@2.0.0", undefined, undefined]]);
    // A refusal is the rules' answer, not a check that failed: nothing is marked undecided.
    for (const found of [both, alone, malware, stuck]) expect(found.fixes.filter((fix) => fix.undecided !== undefined)).toEqual([]);
  });

  it("blocks an ordinary copy whose baseline provenance can't be read, alone, and fixes the rest", async () => {
    // lib@1.0.0's baseline statement fails with HTTP 503; the malicious nested 2.0.0 leaves in a unit of its own.
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "2.0.0": OLD, "2.0.1": OLD }, other: { "1.0.0": OLD, "1.0.1": OLD } };
    const candidate = "sha512-BBBB";
    const manifests = { "lib@1.0.0": attested("lib@1.0.0", "sha512-AAAA"), "lib@1.0.1": attested("lib@1.0.1", candidate) };
    const nested = { "node_modules/x/node_modules/lib": { version: "2.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-2.0.0.tgz", integrity: "sha512-AAAA" } };
    const head = await tree({ lib: "1.0.0", other: "1.0.0" }, {}, { name: "app" }, nested);
    const affected = { "lib@1.0.0": ["GHSA-a"], "lib@2.0.0": ["MAL-2026-1"], "other@1.0.0": ["GHSA-o"] };
    const found = await securityCandidates(head, withStatements(environment(affected, registry, [], manifests), { "lib@1.0.1": candidate }));
    expect(sortedMoves(found.fixes)).toEqual([
      ["lib@1.0.0", undefined, `lib@1.0.0's publisher identity can't be decided: attestation lookup ${ATTESTATIONS}lib@1.0.0 failed with HTTP 503`],
      ["lib@2.0.0", "2.0.1", undefined],
      ["other@1.0.0", "1.0.1", undefined],
    ]);
    expect(found.fixes.find((fix) => fix.name === "lib" && fix.from === "1.0.0")).toMatchObject({ targets: ["GHSA-a"], unfixable: [] });
    expect(undecided(found.fixes)).toEqual(["lib@1.0.0"]);
  });

  it("takes the move of every copy in a unit whose identity can't be decided, the ones judged before the failure too", async () => {
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "2.0.0": OLD, "2.0.1": OLD }, other: { "1.0.0": OLD, "1.0.1": OLD } };
    const nested = { "node_modules/x/node_modules/lib": { version: "2.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-2.0.0.tgz", integrity: "sha512-AAAA" } };
    const head = await tree({ lib: "1.0.0", other: "1.0.0" }, {}, { name: "app" }, nested);
    const affected = { "lib@1.0.0": ["GHSA-a"], "lib@2.0.0": ["GHSA-a"], "other@1.0.0": ["GHSA-o"] };
    const why = (version: string) => `publisher identity can't be decided: registry has malformed attestations for lib@${version}`;
    // Either copy's fix can be the one whose provenance can't be read: the other passes alone, before or after it.
    for (const broken of ["1.0.1", "2.0.1"]) {
      const found = await securityCandidates(head, environment(affected, registry, [], { [`lib@${broken}`]: MALFORMED }));
      expect(sortedMoves(found.fixes)).toEqual([
        ["lib@1.0.0", undefined, `lib@1.0.0's ${why(broken)}`],
        ["lib@2.0.0", undefined, `lib@2.0.0's ${why(broken)}`],
        ["other@1.0.0", "1.0.1", undefined],
      ]);
      expect(undecided(found.fixes)).toEqual(["lib@1.0.0", "lib@2.0.0"]);
    }
  });

  it("blocks only the malware unit whose identity can't be decided, leaving its package's ordinary copy and the rest", async () => {
    // secure-it's `selectWork` then takes no work at all: malware goes first and whole (its own tests).
    const registry = { lib: { "1.0.0": OLD, "1.0.1": OLD, "2.0.0": OLD, "2.0.1": OLD }, other: { "1.0.0": OLD, "1.0.1": OLD } };
    const nested = { "node_modules/x/node_modules/lib": { version: "2.0.0", resolved: "https://registry.npmjs.org/lib/-/lib-2.0.0.tgz", integrity: "sha512-AAAA" } };
    const head = await tree({ lib: "1.0.0", other: "1.0.0" }, {}, { name: "app" }, nested);
    const affected = { "lib@1.0.0": ["MAL-2026-1"], "lib@2.0.0": ["GHSA-a"], "other@1.0.0": ["GHSA-o"] };
    const found = await securityCandidates(head, environment(affected, registry, [], { "lib@1.0.1": MALFORMED }));
    expect(sortedMoves(found.fixes)).toEqual([
      ["lib@1.0.0", undefined, "lib@1.0.0's publisher identity can't be decided: registry has malformed attestations for lib@1.0.1"],
      ["lib@2.0.0", "2.0.1", undefined],
      ["other@1.0.0", "1.0.1", undefined],
    ]);
    expect(found.fixes.find((fix) => fix.from === "1.0.0" && fix.name === "lib")?.malicious).toBe(true);
    expect(undecided(found.fixes)).toEqual(["lib@1.0.0"]);
  });

  it("says when the inventory is incomplete, so an empty list can't read as clean", async () => {
    const head = await tree({}, { "settings.gradle": "" });
    const gradle = {
      head: {
        tree: "worktree",
        builds: [
          {
            build: ".",
            configurations: [
              {
                id: ":runtimeClasspath",
                kind: "project" as const,
                resolved: [],
                unresolved: [{ requested: "com.acme:gone:1.0", failure: "Could not resolve com.acme:gone:1.0" }],
                declared: [],
                error: undefined,
              },
            ],
          },
        ],
      },
    };
    const found = await securityCandidates(head, environment({}, {}), gradle as never);
    expect(found.fixes).toEqual([]);
    expect(found.incomplete).toEqual([expect.stringContaining("Could not resolve com.acme:gone:1.0")]);
  });
});

describe("bumpCandidates", () => {
  it("moves only Gradle dependencies the repository's sources name, in every build, noting the rest", async () => {
    const head = await tree({}, {
      "settings.gradle.kts": 'includeBuild("included")',
      "build.gradle.kts": 'plugins { `kotlin-dsl` }\ndependencies { implementation("com.acme:shared:1.0") }',
      "included/build.gradle.kts": "plugins { java }",
    });
    const configuration = (id: string, declared: Array<[string, string, string]>) => ({ id, kind: "project" as const, resolved: [], unresolved: [], error: undefined,
      declared: declared.map(([group, name, version]) => ({ group, name, version, reason: undefined })) });
    const gradle = { head: { tree: "worktree", builds: [
      // The Kotlin DSL plugin adds kotlin-stdlib; the build never names it.
      { build: ".", configurations: [configuration(":compileClasspath", [["com.acme", "shared", "1.0"], ["org.jetbrains.kotlin", "kotlin-stdlib", "2.4.10"]])] },
      // The evidence is repository-wide: the included build counts as declaring com.acme:shared too.
      { build: "included", configurations: [configuration(":compileClasspath", [["com.acme", "shared", "1.0"]])] },
    ] } };
    const found = await bumpCandidates(head, environment({}, {}), gradle as never);
    expect(found.bumps.map((bump) => [bump.name, bump.locations])).toEqual([["com.acme:shared", [":compileClasspath", "included/:compileClasspath"]]]);
    expect(found.notes).toEqual([
      "org.jetbrains.kotlin:kotlin-stdlib@2.4.10: not named in the repository's Gradle sources (:compileClasspath), so it isn't moved automatically; a plugin may add it, or it uses notation bump-it doesn't read",
    ]);
  });

  it("never moves a coordinate pinned with strictly(...) anywhere, declared or as a constraint, noting the pins", async () => {
    const head = await tree({}, {
      "build.gradle.kts": 'dependencies { implementation("com.acme:shared:1.0"); implementation("com.acme:pinned:1.0"); implementation("com.acme:free:1.0") }',
    });
    const declared = (name: string, strict = false) => ({ group: "com.acme", name, version: "1.0", reason: undefined, ...(strict ? { strict: true as const } : {}) });
    const gradle = { head: { tree: "worktree", builds: [{ build: ".", configurations: [
      // Strict in one configuration only: its plain declaration elsewhere doesn't move either.
      { id: ":compileClasspath", kind: "project" as const, resolved: [], unresolved: [], error: undefined, declared: [declared("pinned", true), declared("shared"), declared("free")] },
      { id: ":testCompileClasspath", kind: "project" as const, resolved: [], unresolved: [], error: undefined, declared: [declared("pinned"), declared("shared"), declared("free")],
        strictConstraints: [{ group: "com.acme", name: "shared", version: "1.0" }] },
      // As Gradle pins its embedded Kotlin on every buildscript classpath: no declaration of it there, so free moves.
      { id: ":buildscript.classpath", kind: "buildscript" as const, resolved: [], unresolved: [], error: undefined, declared: [],
        strictConstraints: [{ group: "com.acme", name: "free", version: "1.0" }] },
    ] }] } };
    const found = await bumpCandidates(head, environment({}, {}), gradle as never);
    expect(found.bumps.map((bump) => bump.name)).toEqual(["com.acme:free"]);
    expect(found.notes).toEqual([
      "com.acme:pinned is pinned with strictly(...) at :compileClasspath: the owner's pin, which the tools never move",
      "com.acme:shared is pinned with strictly(...) at :testCompileClasspath: the owner's pin, which the tools never move",
    ]);
  });

  it.each(["24.19.0", "22.0.0"])("caps Node types from %s at the runtime minimum before choosing routine and major targets", async (from) => {
    const versions = ["22.0.0", "22.1.0", "24.19.0", "24.20.0", "26.6.3"];
    const root = { engines: { node: ">=24" }, devDependencies: { "@types/node": `^${from}` } };
    const head = await tree({ "@types/node": from }, { "package.json": JSON.stringify(root) }, root);
    const scans: string[][] = [];
    const found = await bumpCandidates(head, environment({}, { "@types/node": Object.fromEntries(versions.map((version) => [version, OLD])) }, scans));
    expect(found.bumps[0]?.minor?.version).toBe(from === "24.19.0" ? "24.20.0" : "22.1.0");
    expect(found.bumps[0]?.major?.version).toBe(from === "24.19.0" ? undefined : "24.20.0");
    expect(found.bumps[0]?.problems).toContainEqual(expect.stringContaining("lowest supported Node major (24"));
    expect(scans.flat()).not.toContain("@types/node@26.6.3");
  });

  it("caps an aliased Node types declaration using the repository's pinned runtime", async () => {
    const root = { devDependencies: { "node-types": "npm:@types/node@^22.0.0" } };
    const lock = { lockfileVersion: 3, packages: {
      "": root,
      "node_modules/node-types": { name: "@types/node", version: "22.0.0", resolved: "https://registry.npmjs.org/@types/node/-/node-22.0.0.tgz", integrity: "sha512-AAAA" },
    } };
    const head = await tree({}, { ".node-version": "24.10.0", "package-lock.json": JSON.stringify(lock) });
    const found = await bumpCandidates(head, environment({}, { "@types/node": { "22.0.0": OLD, "24.19.0": OLD, "26.6.3": OLD } }));
    expect(found.bumps[0]).toMatchObject({ name: "@types/node", major: { version: "24.19.0" }, declarations: [{ declaredAs: "node-types" }] });
  });

  it("keeps the current type major and reports unreadable runtime metadata", async () => {
    const root = { devDependencies: { "@types/node": "^24.19.0" } };
    const head = await tree({ "@types/node": "24.19.0" }, { ".nvmrc": "lts/*" }, root);
    const registry = { "@types/node": { "24.19.0": OLD, "24.20.0": OLD, "26.6.3": OLD } };
    const found = await bumpCandidates(head, environment({}, registry));
    expect(found.bumps[0]).toMatchObject({ minor: { version: "24.20.0" }, major: undefined });
    expect(found.bumps[0]?.problems).toContainEqual(expect.stringContaining("cannot read a supported Node major"));
  });

  it("does not make a routine move above the runtime even when the existing type major is already too new", async () => {
    const root = { engines: { node: ">=24 <25" }, devDependencies: { "@types/node": "^26.0.0" } };
    const head = await tree({ "@types/node": "26.0.0" }, { "package.json": JSON.stringify(root) }, root);
    const found = await bumpCandidates(head, environment({}, { "@types/node": { "26.0.0": OLD, "26.1.0": OLD } }));
    expect(found.bumps[0]).toMatchObject({ minor: undefined, major: undefined });
    expect(found.bumps[0]?.problems).toContainEqual(expect.stringContaining("lowest supported Node major (24"));
  });

  it("skips deprecated routine and major releases, including aws-cdk's accidental major", async () => {
    const registry = { "aws-cdk": { "2.1000.0": OLD, "2.1143.0": OLD, "2.1144.0": OLD, "3.0.0": OLD } };
    const head = await tree({ "aws-cdk": "2.1000.0" }, {}, { dependencies: { "aws-cdk": "^2.1000.0" } });
    const found = await bumpCandidates(head, environment({}, registry, [], {
      "aws-cdk@2.1144.0": { deprecated: "Bad release" },
      "aws-cdk@3.0.0": { deprecated: "This version was published accidentally. Please use 2.x.x instead." },
    }));
    expect(found.bumps[0]).toMatchObject({ minor: { version: "2.1143.0" }, major: undefined });
  });

  it("moves each direct dependency to its line's highest aged version and its highest newer line's, leaving transitives alone", async () => {
    const scans: string[][] = [];
    const registry = {
      lib: { "1.0.0": OLD, "1.2.0": OLD, "1.3.0": YESTERDAY, "2.0.0": OLD, "3.0.0": OLD, "3.1.0": OLD },
      dev: { "0.5.0": OLD, "0.5.1": OLD, "0.6.0": OLD },
      transitive: { "1.0.0": OLD, "1.5.0": OLD },
    };
    const head = await tree({ lib: "1.0.0", dev: "0.5.0", transitive: "1.0.0" }, {}, { name: "app", dependencies: { lib: "^1.0.0" }, devDependencies: { dev: "~0.5.0" } });
    const found = await bumpCandidates(head, environment({}, registry, scans));
    expect(found.bumps).toEqual([
      // npm's caret line for 0.x is the minor: 0.6.0 is a "major" move.
      {
        ecosystem: "npm",
        name: "dev",
        from: "0.5.0",
        locations: ["package-lock.json#."],
        declarations: [{ lockfile: "package-lock.json", workspace: ".", declaredAs: "dev", spec: "~0.5.0" }],
        minor: { version: "0.5.1", line: "0.5" },
        major: { version: "0.6.0", line: "0.6" },
        problems: [],
      },
      {
        ecosystem: "npm",
        name: "lib",
        from: "1.0.0",
        locations: ["package-lock.json#."],
        declarations: [{ lockfile: "package-lock.json", workspace: ".", declaredAs: "lib", spec: "^1.0.0" }],
        minor: { version: "1.2.0", line: "1" },
        major: { version: "3.1.0", line: "3" },
        problems: [],
      },
    ]);
    expect(scans[1]).toEqual(["dev@0.5.0", "dev@0.5.1", "dev@0.6.0", "lib@1.0.0", "lib@1.2.0", "lib@3.0.0", "lib@3.1.0"]);
  });

  it("skips versions that add an advisory or malware, and says so when a whole line does", async () => {
    const affected = { "lib@1.2.0": ["GHSA-new"], "lib@2.0.0": ["MAL-2026-9"], "lib@1.0.0": ["GHSA-old"], "lib@1.1.0": ["GHSA-old"] };
    const registry = { lib: { "1.0.0": OLD, "1.1.0": OLD, "1.2.0": OLD, "2.0.0": OLD } };
    const head = await tree({ lib: "1.0.0" }, {}, { name: "app", dependencies: { lib: "^1.0.0" } });
    const found = await bumpCandidates(head, environment(affected, registry));
    expect(found.bumps).toEqual([
      {
        ecosystem: "npm",
        name: "lib",
        from: "1.0.0",
        locations: ["package-lock.json#."],
        declarations: [{ lockfile: "package-lock.json", workspace: ".", declaredAs: "lib", spec: "^1.0.0" }],
        minor: { version: "1.1.0", line: "1" },
        major: undefined,
        problems: ["each of the 1 newest versions of line 2 old enough adds an advisory, is malicious or breaks identity"],
      },
    ]);
  });

  it("gives a dependency whose publisher identity can't be decided no move in any line, and still moves the others", async () => {
    const registry = { lib: { "1.0.0": OLD, "1.1.0": OLD, "2.0.0": OLD }, dev: { "1.0.0": OLD, "1.0.1": OLD } };
    const head = await tree({ lib: "1.0.0", dev: "1.0.0" }, {}, { name: "app", dependencies: { lib: "^1.0.0", dev: "^1.0.0" } });
    // The own line's choice fails, or the newer line's after the own line's was accepted: neither move is proposed.
    for (const broken of ["1.1.0", "2.0.0"]) {
      const found = await bumpCandidates(head, environment({}, registry, [], { [`lib@${broken}`]: MALFORMED }));
      const problem = `lib@${broken}'s publisher identity can't be decided, so no move is proposed: registry has malformed attestations for lib@${broken}`;
      expect(found.bumps.map((bump) => [bump.name, bump.minor?.version, bump.major?.version, bump.problems, bump.undecided])).toEqual([
        ["dev", "1.0.1", undefined, [], undefined],
        ["lib", undefined, undefined, [problem], problem],
      ]);
    }
  });

  it("reads workspaces' own copies, lets trusted packages skip the wait, and ignores non-registry specs", async () => {
    const registry = { "@acme/kit": { "1.0.0": OLD, "1.0.1": YESTERDAY }, shared: { "2.0.0": OLD, "2.1.0": OLD } };
    const head = await tree(
      { "@acme/kit": "1.0.0", shared: "2.1.0" },
      { ".github/supply-chain.json": JSON.stringify({ trustedPackages: { npm: { scopes: ["@acme"] } } }) },
      { name: "app", workspaces: ["tools/x"], dependencies: { "@acme/kit": "^1.0.0", local: "file:../local" } },
      {
        "tools/x": { name: "x", dependencies: { shared: "^2.0.0", gh: "github:owner/repo" } },
        "tools/x/node_modules/shared": { version: "2.0.0", resolved: "https://registry.npmjs.org/shared/-/shared-2.0.0.tgz", integrity: "sha512-AAAA" },
        "node_modules/x": { resolved: "tools/x", link: true },
      },
    );
    const found = await bumpCandidates(head, environment({}, registry));
    expect(found.bumps.map((bump) => [bump.name, bump.from, bump.locations, bump.minor?.version])).toEqual([
      ["@acme/kit", "1.0.0", ["package-lock.json#."], "1.0.1"],
      ["shared", "2.0.0", ["package-lock.json#tools/x"], "2.1.0"],
    ]);
  });

  it("tries newer lines from the highest down until one has an acceptable version", async () => {
    const affected = { "lib@3.0.0": ["GHSA-three"] };
    const registry = { lib: { "1.0.0": OLD, "2.0.0": OLD, "3.0.0": OLD, "4.0.0": YESTERDAY } };
    const head = await tree({ lib: "1.0.0" }, {}, { name: "app", dependencies: { lib: "^1.0.0" } });
    const found = await bumpCandidates(head, environment(affected, registry));
    expect(found.bumps[0]).toMatchObject({ minor: undefined, major: { version: "2.0.0", line: "2" } });
  });

  it("reads a nested workspace's copy from its parent workspace, and keeps npm aliases under their target's name", async () => {
    const registry = { lib: { "1.0.0": OLD, "1.1.0": OLD, "2.0.0": OLD } };
    const tarball = (version: string) => ({ resolved: `https://registry.npmjs.org/lib/-/lib-${version}.tgz`, integrity: "sha512-AAAA" });
    const head = await tree(
      {},
      {},
      { name: "app", workspaces: ["apps/a", "apps/a/b"], dependencies: { compat: "npm:lib@^1.0.0" }, devDependencies: { any: "npm:lib", scoped: "npm:@acme/kit" } },
      {
        "node_modules/lib": { version: "2.0.0", ...tarball("2.0.0") },
        "node_modules/compat": { name: "lib", version: "1.0.0", ...tarball("1.0.0") },
        "node_modules/any": { name: "lib", version: "1.0.0", ...tarball("1.0.0") },
        "node_modules/scoped": { name: "@acme/kit", version: "1.0.0", resolved: "https://registry.npmjs.org/@acme/kit/-/kit-1.0.0.tgz", integrity: "sha512-AAAA" },
        "apps/a": { name: "a", dependencies: { lib: "^1.0.0" } },
        "apps/a/node_modules/lib": { version: "1.0.0", ...tarball("1.0.0") },
        "apps/a/b": { name: "b", dependencies: { lib: "^1.0.0" } },
      },
    );
    const found = await bumpCandidates(head, environment({}, { ...registry, "@acme/kit": { "1.0.0": OLD, "1.1.0": OLD } }));
    expect(found.bumps.map((bump) => [bump.name, bump.from, bump.declarations.map((d) => `${d.workspace}:${d.declaredAs}=${d.spec}`), bump.minor?.version])).toEqual([
      ["@acme/kit", "1.0.0", [".:scoped=npm:@acme/kit"], "1.1.0"],
      ["lib", "1.0.0", [".:any=npm:lib", ".:compat=npm:lib@^1.0.0", "apps/a:lib=^1.0.0", "apps/a/b:lib=^1.0.0"], "1.1.0"],
    ]);
  });
});

describe("securityCandidates, bundled copies", () => {
  const carrierTarball = (version: string) => `https://registry.npmjs.org/carrier/-/carrier-${version}.tgz`;
  const archives = {
    "1.0.0": archive([{ path: "package/package.json", body: manifest("carrier", "1.0.0") }, { path: "package/node_modules/brace/package.json", body: manifest("brace", "5.0.9") }]),
    "1.1.0": archive([{ path: "package/package.json", body: manifest("carrier", "1.1.0") }, { path: "package/node_modules/brace/package.json", body: manifest("brace", "5.0.12") }]),
  };
  const carrierManifests = Object.fromEntries(Object.entries(archives).map(([version, { integrity }]) => [`carrier@${version}`, { dist: { integrity } }]));
  const head = (braceAtRoot = false) => tree(braceAtRoot ? { brace: "5.0.9" } : {}, {}, { name: "app", dependencies: { carrier: "^1.0.0" } }, {
    "node_modules/carrier": { version: "1.0.0", resolved: carrierTarball("1.0.0"), integrity: archives["1.0.0"].integrity },
    "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
  });
  const registry: Registry = { carrier: { "1.0.0": OLD, "1.1.0": OLD }, brace: { "5.0.9": OLD, "5.0.12": OLD } };
  const withArchives = (env: GateEnvironment): GateEnvironment => ({ ...env, fetchArchive: serving({ [carrierTarball("1.0.0")]: archives["1.0.0"].bytes, [carrierTarball("1.1.0")]: archives["1.1.0"].bytes }) });

  it("propagates reconciliation notes for a dependency discovered only in a candidate carrier archive", async () => {
    const candidate = archive([
      { path: "package/package.json", body: manifest("carrier", "1.1.0", { bundleDependencies: ["brace", "surprise"] }) },
      { path: "package/node_modules/brace/package.json", body: manifest("brace", "5.0.12") },
      { path: "package/node_modules/surprise/package.json", body: manifest("surprise", "1.0.0") },
    ]);
    const scans: string[][] = [];
    const env = environment({ "brace@5.0.9": ["GHSA-brace"] }, registry, scans, {
      ...carrierManifests, "carrier@1.1.0": { dist: { integrity: candidate.integrity } },
    });
    const id = "GHSA-surprise-reconciled";
    const routes = {
      "https://registry.npmjs.org/surprise/1.0.0": { body: { repository: "github:acme/surprise" } },
      "https://api.github.com/repos/acme/surprise/security-advisories?state=published&per_page=100": { body: [
        { ghsa_id: id, state: "published", vulnerabilities: [{ package: { ecosystem: "npm", name: "surprise" }, vulnerable_version_range: "<2.0.0" }] },
      ] },
      [`https://api.osv.dev/v1/vulns/${id}`]: { body: { id, affected: [{ package: { ecosystem: "npm", name: "surprise" }, versions: ["0.9.0"] }] } },
    };
    const fetch = fakeFetch(routes);
    const found = await securityCandidates(await head(), { ...env,
      fetch: (url, init) => url in routes ? fetch(url, init) : env.fetch(url, init),
      fetchArchive: serving({ [carrierTarball("1.0.0")]: archives["1.0.0"].bytes, [carrierTarball("1.1.0")]: candidate.bytes }),
    });
    expect(moves(found.fixes)).toEqual([["carrier@1.0.0", "1.1.0", undefined]]);
    expect(scans[0]).not.toContain("surprise@1.0.0");
    expect(scans.some((scan) => scan.includes("surprise@1.0.0"))).toBe(true);
    expect(scans.at(-1)).not.toContain("surprise@1.0.0");
    expect(found.notes?.filter((note) => note.includes(id))).toEqual([
      `${id} (acme/surprise) for surprise@1.0.0: its reviewed ranges clear this version; the reviewed ranges apply`,
    ]);
  });

  it("moves the carrier for a bundled copy, and fixes the same package's own copy apart", async () => {
    const found = await securityCandidates(await head(true), withArchives(environment({ "brace@5.0.9": ["GHSA-brace"] }, registry, [], carrierManifests)));
    expect(moves(found.fixes)).toEqual([["brace@5.0.9", "5.0.12", undefined], ["carrier@1.0.0", "1.1.0", undefined]]);
    expect(found.fixes.find((fix) => fix.name === "carrier")).toMatchObject({
      locations: ["node_modules/carrier"], targets: [], unfixable: [],
      carries: [{ name: "brace", from: ["5.0.9"], to: ["5.0.12"], locations: ["node_modules/carrier/node_modules/brace"], advisories: ["GHSA-brace"] }],
    });
  });

  it("keeps a carrier a carrier when its bundle's only advisory is unreviewed, so its own fix still checks the bundle", async () => {
    const env = withArchives(environment({ "carrier@1.0.0": ["GHSA-own"] }, registry, [], carrierManifests));
    const advisories = [{ ghsa_id: "GHSA-brace-repo", state: "published", vulnerabilities: [{ package: { ecosystem: "npm", name: "brace" }, vulnerable_version_range: "< 5.0.12" }] }];
    const fetch: GateEnvironment["fetch"] = async (url, init) => {
      if (url === "https://registry.npmjs.org/brace/5.0.9") return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ repository: "github:acme/brace" }), text: async () => "" };
      if (url === "https://api.github.com/repos/acme/brace/security-advisories?state=published&per_page=100") return { ok: true, status: 200, headers: { get: () => null }, json: async () => advisories, text: async () => "" };
      return env.fetch(url, init);
    };
    const found = await securityCandidates(await head(), { ...env, fetch });
    // The carrier's own reviewed advisory is the target, decided as a carrier (`carries`), the bundled one reported.
    expect(found.fixes.find((fix) => fix.name === "carrier")).toMatchObject({ targets: ["GHSA-own"], carries: [], to: { version: "1.1.0" } });
    expect(found.fixes.find((fix) => fix.name === "brace")).toMatchObject({ to: undefined, problem: expect.stringContaining("only in the project's repository advisories") });
    // An own advisory no version fixes, and nothing reviewed in the bundle: no move that fixes nothing.
    const stuck = withArchives(environment({ "carrier@1.0.0": ["GHSA-own"], "carrier@1.1.0": ["GHSA-own"] }, registry, [], carrierManifests));
    const unfixed = await securityCandidates(await head(), { ...stuck, fetch: async (url, init) => (url.includes("brace") ? fetch(url, init) : stuck.fetch(url, init)) });
    expect(unfixed.fixes.find((fix) => fix.name === "carrier")).toMatchObject({ to: undefined, unfixable: ["GHSA-own"], problem: "no version of carrier fixes GHSA-own" });
  });

  it("notes a bundled copy's unreviewed advisory on the carrier move its reviewed one triggers, never as a report", async () => {
    const env = withArchives(environment({ "brace@5.0.9": ["GHSA-brace"] }, registry, [], carrierManifests));
    const advisories = [{ ghsa_id: "GHSA-brace-repo", state: "published", vulnerabilities: [{ package: { ecosystem: "npm", name: "brace" }, vulnerable_version_range: "< 5.0.12" }] }];
    const fetch: GateEnvironment["fetch"] = async (url, init) => {
      if (url === "https://registry.npmjs.org/brace/5.0.9") return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ repository: "github:acme/brace" }), text: async () => "" };
      if (url === "https://api.github.com/repos/acme/brace/security-advisories?state=published&per_page=100") return { ok: true, status: 200, headers: { get: () => null }, json: async () => advisories, text: async () => "" };
      return env.fetch(url, init);
    };
    const found = await securityCandidates(await head(), { ...env, fetch });
    expect(moves(found.fixes)).toEqual([["carrier@1.0.0", "1.1.0", undefined]]);
    expect(found.fixes[0]?.notes).toEqual([expect.stringContaining("brace@5.0.9 is affected by GHSA-brace-repo, only in the project's repository advisories")]);
  });

  it("leaves the carrier's own advisory no version fixes, without holding back the bundled fix", async () => {
    const affected = { "brace@5.0.9": ["GHSA-brace"], "carrier@1.0.0": ["GHSA-forever"], "carrier@1.1.0": ["GHSA-forever"] };
    const found = await securityCandidates(await head(), withArchives(environment(affected, registry, [], carrierManifests)));
    expect(found.fixes).toEqual([expect.objectContaining({ name: "carrier", targets: ["GHSA-forever"], unfixable: ["GHSA-forever"], to: expect.objectContaining({ version: "1.1.0" }) })]);
  });

  it("brings a carrier's choice into the peer closure, so a peer it needs moves with it", async () => {
    const peerRegistry: Registry = { ...registry, host: { "1.0.0": OLD, "1.5.0": OLD } };
    const manifests = { ...carrierManifests, "carrier@1.0.0": { ...carrierManifests["carrier@1.0.0"], peerDependencies: { host: "^1.0.0" } }, "carrier@1.1.0": { ...carrierManifests["carrier@1.1.0"], peerDependencies: { host: "^1.5.0" } } };
    const root = { name: "app", dependencies: { carrier: "^1.0.0", host: "^1.0.0" } };
    const withHost = await tree({ host: "1.0.0" }, {}, root, {
      "node_modules/carrier": { version: "1.0.0", resolved: carrierTarball("1.0.0"), integrity: archives["1.0.0"].integrity, peerDependencies: { host: "^1.0.0" } },
      "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
    });
    const found = await securityCandidates(withHost, withArchives(environment({ "brace@5.0.9": ["GHSA-brace"] }, peerRegistry, [], manifests)));
    const carrier = found.fixes.find((fix) => fix.name === "carrier")!;
    const peers = await found.npmPeers!.resolve([{ ...carrier, to: carrier.to!.version }]);
    expect(peers.additions).toEqual([expect.objectContaining({ name: "host", to: "1.5.0" })]);
  });

  it("reports a carrier it can't decide on, without failing the rest", async () => {
    const env = withArchives(environment({ "brace@5.0.9": ["GHSA-brace"] }, registry, [], carrierManifests));
    // The carrier search's own advisory scans fail; the batch's don't include the carrier's candidates once it fails.
    const failing: GateEnvironment = { ...env, run: async (command, args, options) => {
      if (command === "osv-scanner" && args[0] !== "--version" && (await readFile(args[args.indexOf("--lockfile") + 1]!.replace(/^osv-scanner:/, ""), "utf8")).includes('"version":"1.1.0"')) throw new Error("scanner crashed");
      return env.run(command, args, options);
    } };
    const found = await securityCandidates(await head(true), failing);
    expect(moves(found.fixes)).toEqual([["brace@5.0.9", "5.0.12", undefined], ["carrier@1.0.0", undefined, expect.stringContaining("carrier move can't be decided")]]);
  });

  it("marks a carrier whose reads fail as undecided, while the rest still moves", async () => {
    const env = environment({ "brace@5.0.9": ["GHSA-brace"] }, registry, [], carrierManifests);
    const serve = (versions: ReadonlyArray<"1.0.0" | "1.1.0">): GateEnvironment => ({
      ...env, fetchArchive: serving(Object.fromEntries(versions.map((version) => [carrierTarball(version), archives[version].bytes]))),
    });
    const unlisted: GateEnvironment = { ...serve(["1.0.0", "1.1.0"]), fetch: async (url, init) => (url === "https://registry.npmjs.org/carrier"
      ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({}), text: async () => "" }
      : env.fetch(url, init)) };
    const cases: Array<[GateEnvironment, string]> = [
      // Its locked archive, a candidate's archive, its version listing.
      [serve(["1.1.0"]), `carrier@1.0.0's bundle can't be read: carrier@1.0.0: GET ${carrierTarball("1.0.0")} answered HTTP 404`],
      [serve(["1.0.0"]), `carrier@1.1.0's bundle can't be read: carrier@1.1.0: GET ${carrierTarball("1.1.0")} answered HTTP 404`],
      [unlisted, "carrier@1.0.0's carrier move can't be decided: registry lookup of carrier failed with HTTP 503"],
    ];
    for (const [broken, problem] of cases) {
      const found = await securityCandidates(await head(true), broken);
      expect(moves(found.fixes)).toEqual([["brace@5.0.9", "5.0.12", undefined], ["carrier@1.0.0", undefined, problem]]);
      expect(undecided(found.fixes)).toEqual(["carrier@1.0.0"]);
    }
  });

  it("leaves a carrier move the rule refuses a refusal, not undecided", async () => {
    // 1.1.0 still bundles an affected brace: the rule judged it and found no fix.
    const found = await securityCandidates(await head(), withArchives(environment({ "brace@5.0.9": ["GHSA-brace"], "brace@5.0.12": ["GHSA-brace"] }, registry, [], carrierManifests)));
    expect(moves(found.fixes)).toEqual([["carrier@1.0.0", undefined, "no carrier version above 1.0.0 ships a bundle without brace GHSA-brace"]]);
    expect(undecided(found.fixes)).toEqual([]);
  });

  it("takes a carrier whose bundle brings an advisory only when an exception covers it where the bundle puts it", async () => {
    const bundled = "node_modules/carrier/node_modules/brace";
    const env = withArchives(environment({ "brace@5.0.9": ["GHSA-brace"], "brace@5.0.12": ["GHSA-new"] }, registry, [], carrierManifests));
    const fixWith = async (paths: string[]) => {
      const exceptions = { vulnerabilities: [{ id: "GHSA-new", package: "brace", version: "5.0.12", paths, reason: "not reachable", expires: "2026-12-31" }] };
      const withExceptions = await tree({}, { ".github/supply-chain-exceptions.json": JSON.stringify(exceptions) }, { name: "app", dependencies: { carrier: "^1.0.0" } }, {
        "node_modules/carrier": { version: "1.0.0", resolved: carrierTarball("1.0.0"), integrity: archives["1.0.0"].integrity },
        [bundled]: { version: "5.0.9", inBundle: true },
      });
      return (await securityCandidates(withExceptions, env)).fixes[0];
    };
    expect(await fixWith([bundled])).toMatchObject({
      name: "carrier", to: { version: "1.1.0" }, carries: [{ name: "brace", to: ["5.0.12"] }],
      notes: ["carrier@1.1.0 was chosen with brace@5.0.12 GHSA-new, which the repository's exceptions cover"],
    });
    expect(await fixWith(["node_modules/brace"])).toMatchObject({ to: undefined, problem: "no carrier version above 1.0.0 ships a bundle without brace GHSA-brace" });
  });

  it("waits for a too-new carrier that only an exception lets through, and says so", async () => {
    const env = withArchives(environment({ "brace@5.0.9": ["GHSA-brace"], "brace@5.0.12": ["GHSA-new"] }, { ...registry, carrier: { ...registry.carrier, "1.1.0": YESTERDAY } }, [], carrierManifests));
    const exceptions = {
      vulnerabilities: [{ id: "GHSA-new", package: "brace", version: "5.0.12", paths: ["node_modules/carrier/node_modules/brace"], reason: "not reachable", expires: "2026-12-31" }],
      releaseAge: [{ package: "carrier", version: "1.1.0", advisory: "GHSA-brace", reason: "exploited", expires: "2026-12-31" }],
    };
    const withExceptions = await tree({}, { ".github/supply-chain-exceptions.json": JSON.stringify(exceptions) }, { name: "app", dependencies: { carrier: "^1.0.0" } }, {
      "node_modules/carrier": { version: "1.0.0", resolved: carrierTarball("1.0.0"), integrity: archives["1.0.0"].integrity },
      "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
    });
    const waits = "exceptions cover 1.1.0, but a version taken through them has to be at least 7 days old";
    expect((await securityCandidates(withExceptions, env)).fixes[0]).toMatchObject({ name: "carrier", to: undefined, problem: `no carrier version above 1.0.0 ships a bundle without brace GHSA-brace; ${waits}` });
  });

  it("makes a carrier move whose identity can't be read that fix's problem, not the run's", async () => {
    const malformed = { ...carrierManifests, "carrier@1.1.0": { dist: { integrity: archives["1.1.0"].integrity,
      attestations: { url: "https://example.com/x", provenance: { predicateType: "https://slsa.dev/provenance/v1" } } } } };
    const found = await securityCandidates(await head(true), withArchives(environment({ "brace@5.0.9": ["GHSA-brace"] }, registry, [], malformed)));
    expect(moves(found.fixes)).toEqual([
      ["brace@5.0.9", "5.0.12", undefined],
      ["carrier@1.0.0", undefined, expect.stringContaining("carrier move can't be decided: registry has malformed attestations")],
    ]);
  });

  it("blocks a carrier and the ordinary copy moving with it when the carrier's baseline provenance can't be read, fixing the rest", async () => {
    // carrier 1.0.0's statement fails with HTTP 503, and the nested 1.2.0's fix is judged with it: its unit replaces both.
    const times = { "1.0.0": OLD, "1.1.0": OLD, "1.2.0": OLD, "1.2.1": OLD };
    const fixed = "sha512-CCCC";
    const manifests = {
      ...carrierManifests,
      "carrier@1.0.0": attested("carrier@1.0.0", archives["1.0.0"].integrity),
      "carrier@1.1.0": attested("carrier@1.1.0", archives["1.1.0"].integrity),
      "carrier@1.2.1": attested("carrier@1.2.1", fixed),
    };
    const carrierTree = await tree({ other: "1.0.0" }, {}, { name: "app", dependencies: { carrier: "^1.0.0" } }, {
      "node_modules/carrier": { version: "1.0.0", resolved: carrierTarball("1.0.0"), integrity: archives["1.0.0"].integrity },
      "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
      "node_modules/x/node_modules/carrier": { version: "1.2.0", resolved: carrierTarball("1.2.0"), integrity: "sha512-AAAA" },
    });
    const affected = { "brace@5.0.9": ["GHSA-brace"], "carrier@1.2.0": ["GHSA-c"], "other@1.0.0": ["GHSA-o"] };
    const env = withStatements(withArchives(environment(affected, { ...registry, carrier: times, other: { "1.0.0": OLD, "1.0.1": OLD } }, [], manifests)), {
      "carrier@1.1.0": archives["1.1.0"].integrity, "carrier@1.2.1": fixed,
    });
    const found = await securityCandidates(carrierTree, env);
    const unavailable = `attestation lookup ${ATTESTATIONS}carrier@1.0.0 failed with HTTP 503`;
    expect(sortedMoves(found.fixes)).toEqual([
      ["carrier@1.0.0", undefined, `carrier@1.0.0's carrier move can't be decided: ${unavailable}`],
      ["carrier@1.2.0", undefined, `carrier@1.2.0's publisher identity can't be decided: ${unavailable}`],
      ["other@1.0.0", "1.0.1", undefined],
    ]);
    // What was decided before the identity check stays for people: what the carrier move would have carried.
    expect(found.fixes.find((fix) => fix.from === "1.0.0" && fix.name === "carrier")).toMatchObject({ carries: [expect.objectContaining({ name: "brace", to: ["5.0.12"] })] });
    expect(undecided(found.fixes)).toEqual(["carrier@1.0.0", "carrier@1.2.0"]);
  });

  it("judges a carrier move's publisher with the package's other copies its unit moves", async () => {
    // alice published carrier 1.0.0; bob 1.2.0, then the carrier fix 1.1.0 and 1.2.0's own fix 1.2.1.
    const times = { "1.0.0": OLD, "1.2.0": "2026-06-01T00:00:00Z", "1.1.0": "2026-07-01T00:00:00Z", "1.2.1": "2026-07-01T00:00:00Z" };
    const publishers = Object.fromEntries(Object.keys(times).map((version) => [`carrier@${version}`, { _npmUser: { name: version === "1.0.0" ? "alice" : "bob" } }]));
    const manifests = Object.fromEntries(Object.entries(publishers).map(([key, value]) => [key, { ...carrierManifests[key], ...value }]));
    const carrierTree = await tree({}, {}, { name: "app", dependencies: { carrier: "^1.0.0" } }, {
      "node_modules/carrier": { version: "1.0.0", resolved: carrierTarball("1.0.0"), integrity: archives["1.0.0"].integrity },
      "node_modules/carrier/node_modules/brace": { version: "5.0.9", inBundle: true },
      "node_modules/x/node_modules/carrier": { version: "1.2.0", resolved: carrierTarball("1.2.0"), integrity: "sha512-AAAA" },
    });
    const env = (affected: Record<string, string[]>) => withArchives(environment(affected, { ...registry, carrier: times }, [], manifests));
    const carrierMove = (found: { fixes: ReadonlyArray<SecurityFix> }) => found.fixes.find((fix) => fix.name === "carrier" && fix.from === "1.0.0")?.to;
    // 1.2.0 fails too and moves in the same unit: bob's 1.2.0 is history for the carrier move.
    const joint = await securityCandidates(carrierTree, env({ "brace@5.0.9": ["GHSA-brace"], "carrier@1.2.0": ["GHSA-c"] }));
    expect(carrierMove(joint)).toMatchObject({ version: "1.1.0", blockers: [] });
    // 1.2.0 retained: alice's 1.0.0 alone is the baseline, and bob hadn't published up to it.
    const alone = await securityCandidates(carrierTree, env({ "brace@5.0.9": ["GHSA-brace"] }));
    expect(carrierMove(alone)).toMatchObject({ version: "1.1.0", blockers: [expect.stringContaining("its publisher bob hadn't published")] });
  });
});

describe("actions without a trusted age", () => {
  const checkout = { ecosystem: "GitHub Actions" as const, name: "actions/checkout", version: "v7.0.1", locations: [], declarations: [] };
  // Only immutable releases are dated; v7.0.2 and v7.1.0 here aren't.
  const catalog = {
    versions: async () => ["v7.0.1", "v7.0.2", "v7.1.0", "v7.2.0"],
    published: async (pkg: { version: string }) => (pkg.version === "v7.2.0" ? new Date("2026-01-01T00:00:00Z") : undefined),
  };

  it("names the newer releases a bump skips because they have no immutable release", async () => {
    expect(await untrustedActionReleases(checkout, ["v7.0.2", "v7.1.0", "v7.2.0"], catalog, parseConfig({}))).toEqual([
      "actions/checkout v7.0.2, v7.1.0: no immutable GitHub release, so the age can't be trusted and the tools don't pick it; update it by hand, or wait for immutable releases",
    ]);
  });

  it("says nothing for npm, trusted actions, or when every newer release is dated", async () => {
    expect(await untrustedActionReleases({ ...checkout, ecosystem: "npm" }, ["v7.0.2"], catalog, parseConfig({}))).toEqual([]);
    const trusted = parseConfig({ trustedPackages: { "GitHub Actions": { owners: ["actions"] } } });
    expect(await untrustedActionReleases(checkout, ["v7.0.2"], catalog, trusted)).toEqual([]);
    expect(await untrustedActionReleases(checkout, ["v7.2.0"], catalog, parseConfig({}))).toEqual([]);
  });
});

describe("action compatible lines", () => {
  it("selects a v-prefixed next major separately from the current line's minor", async () => {
    const sha = "1".repeat(40);
    const head = await tree({}, {
      ".github/workflows/ci.yml": `jobs:\n  test:\n    steps:\n      - uses: acme/tool@${sha} # v1.2.0\n`,
      ".github/supply-chain.json": JSON.stringify({ compatibleLines: { "GitHub Actions:acme/tool": 1 } }),
    });
    const env = environment({}, {});
    const found = await bumpCandidates(head, { ...env, fetch: fakeFetch({
      "https://api.github.com/repos/acme/tool/git/ref/tags/v1.2.0": { body: { object: { type: "commit", sha } } },
      "https://api.github.com/repos/acme/tool/releases?per_page=100&page=1": {
        body: ["v1.2.0", "v1.3.0", "v2.2.0"].map((tag_name) => ({ tag_name, published_at: OLD, draft: false, immutable: true })),
      },
    }) });
    expect(found.incomplete).toEqual([]);
    expect(found.bumps).toEqual([expect.objectContaining({
      name: "acme/tool", from: "v1.2.0", minor: expect.objectContaining({ version: "v1.3.0" }), major: expect.objectContaining({ version: "v2.2.0" }),
    })]);
  });

  it("selects only full release tags, which a pin's comment can name, over a newer partial one", async () => {
    const sha = "1".repeat(40);
    const head = await tree({}, { ".github/workflows/ci.yml": `jobs:\n  test:\n    steps:\n      - uses: acme/tool@${sha} # v1.0.0\n` });
    const env = environment({}, {});
    const found = await bumpCandidates(head, { ...env, fetch: fakeFetch({
      "https://api.github.com/repos/acme/tool/git/ref/tags/v1.0.0": { body: { object: { type: "commit", sha } } },
      "https://api.github.com/repos/acme/tool/releases?per_page=100&page=1": {
        body: ["v1.0.0", "v1.0.1", "v1.1"].map((tag_name) => ({ tag_name, published_at: OLD, draft: false, immutable: true })),
      },
    }) });
    expect(found.bumps).toEqual([expect.objectContaining({ name: "acme/tool", from: "v1.0.0", minor: expect.objectContaining({ version: "v1.0.1" }) })]);
  });
});

describe("IdentityCheck", () => {
  it("checks a replacement in each lockfile shipping it against that lockfile's own registry copies, with their first integrity", async () => {
    const seen: Array<ReadonlyMap<string, string | undefined>> = [];
    const registry = {
      packument: async () => ({ versions: { "1.1.0": { dist: { tarball: `${NPM_REGISTRY}/a/-/a-1.1.0.tgz`, integrity: "sha512-new" } } } }),
      identityProblems: async (_pkg: unknown, shipped: ReadonlyMap<string, string | undefined>) => {
        seen.push(shipped);
        return [];
      },
    } as unknown as NpmRegistry;
    const copy = (path: string, version: string, integrity: string | undefined, resolved = `${NPM_REGISTRY}/a/-/a-${version}.tgz`, bundled = false) =>
      ({ name: "a", version, path, resolved, bundled, integrity });
    const lockfiles = [
      { path: "package-lock.json", bundleProblems: [], packages: [copy("node_modules/a", "1.0.0", undefined), copy("node_modules/x/node_modules/a", "1.0.0", "sha512-first")] },
      { path: "sub/package-lock.json", bundleProblems: [], packages: [
        copy("node_modules/a", "1.0.0", "sha512-later"),
        copy("node_modules/b/node_modules/a", "0.9.0", "sha512-bundled", undefined, true),
        copy("node_modules/c/node_modules/a", "0.8.0", "sha512-git", "git+https://github.com/o/a.git"),
      ] },
    ];
    const check = new IdentityCheck(registry, lockfiles, NO_EXCEPTIONS, "2026-10-16");
    for (const from of ["1.0.0", "0.9.0", "0.8.0"]) await check.problems({ ecosystem: "npm", name: "a", version: from }, "1.1.0");
    // 1.0.0 once per lockfile, neither lending the other its integrity. A bundled or git copy has no baseline: the
    // call with an empty one reports no break, but still reads and validates the candidate's own provenance.
    expect(seen.map((shipped) => [...shipped])).toEqual([[["1.0.0", "sha512-first"]], [["1.0.0", "sha512-later"]], [], []]);
    expect(await check.problems({ ecosystem: "Maven", name: "a", version: "1.0.0" }, "1.1.0")).toEqual([]);
    expect(seen).toHaveLength(4);
  });

  it("takes the copies a unit replaces together by location, only where the replaced version is", async () => {
    const seen: Array<ReadonlyMap<string, string | undefined>> = [];
    const registry = {
      packument: async () => ({ versions: { "3.0.0": { dist: { tarball: `${NPM_REGISTRY}/a/-/a-3.0.0.tgz`, integrity: "sha512-new" } } } }),
      identityProblems: async (_pkg: unknown, shipped: ReadonlyMap<string, string | undefined>) => {
        seen.push(shipped);
        return shipped.size === 1 ? ["no history"] : [];
      },
    } as unknown as NpmRegistry;
    const copy = (path: string, version: string) => ({ name: "a", version, path, resolved: `${NPM_REGISTRY}/a/-/a-${version}.tgz`, bundled: false, integrity: `sha512-${version}` });
    const lockfiles = [
      { path: "package-lock.json", bundleProblems: [], packages: [copy("node_modules/a", "1.0.0"), copy("node_modules/x/node_modules/a", "2.0.0"), copy("node_modules/y/node_modules/a", "2.5.0")] },
      { path: "sub/package-lock.json", bundleProblems: [], packages: [copy("node_modules/a", "2.0.0")] },
    ];
    const check = new IdentityCheck(registry, lockfiles, NO_EXCEPTIONS, "2026-10-16");
    const from = { ecosystem: "npm" as const, name: "a", version: "1.0.0" };
    // The unit's copies in the root lockfile join; 2.5.0 is retained there, and sub's copy has no 1.0.0 to judge.
    expect(await check.problems(from, "3.0.0", ["node_modules/a", "node_modules/x/node_modules/a", "sub/node_modules/a"])).toEqual([]);
    expect(seen.map((shipped) => [...shipped])).toEqual([[["1.0.0", "sha512-1.0.0"], ["2.0.0", "sha512-2.0.0"]]]);
    // Problems from several lockfiles are reported once each.
    lockfiles[1]!.packages.push(copy("node_modules/z/node_modules/a", "1.0.0"));
    expect(await check.problems(from, "3.0.0", ["node_modules/a", "sub/node_modules/z/node_modules/a"])).toEqual(["no history"]);
  });
});
