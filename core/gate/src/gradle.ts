/**
 * Gradle inventories: what each configured build really resolves, exported
 * by `gradle/supply-chain-inventory.init.gradle` and read back as data.
 *
 * Running Gradle runs the build's own code, so in CI the inventory is made in
 * a job of its own and the comparator only reads the JSON it wrote (and
 * checks it names the commit being compared). Locally, `scan --head worktree`
 * runs it inline.
 *
 * A configuration that didn't resolve fails the run: an inventory with holes
 * would read as clean.
 */
import { mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { Located } from "./findings.ts";
import { escaped } from "./gradle-sources.ts";
import { isObject } from "./json.ts";
import { versionKey } from "./package-version.ts";
import { type RunProcess, withoutCredentials } from "./process.ts";

export const GRADLE_INVENTORY_SCHEMA_VERSION = 3;
const INIT_SCRIPT = fileURLToPath(new URL("../gradle/supply-chain-inventory.init.gradle", import.meta.url));

export interface Coordinates {
  readonly group: string;
  readonly name: string;
  readonly version: string;
}

/** Gradle's complete VersionConstraint, normalized on read: absent facets become empty strings/lists or a null branch. */
export interface GradleVersionConstraint {
  readonly strictVersion: string;
  readonly requiredVersion: string;
  readonly preferredVersion: string;
  readonly rejectedVersions: ReadonlyArray<string>;
  readonly branch: string | null;
}

export interface DeclaredConstraint {
  readonly group: string;
  readonly name: string;
  readonly version: string | undefined;
  /** Absent for plain required/versionless declarations and in older inventories; `version` covers the plain case. */
  readonly versionConstraint?: GradleVersionConstraint;
}

export interface DeclaredDependency extends DeclaredConstraint {
  /** Gradle's `because(...)`. */
  readonly reason: string | undefined;
  /** Its version is strict (`strictly(...)`): the owner's pin, which the tools never move. */
  readonly strict?: true;
  /** In a reference's inventory only: the reference script moved this declaration (`supply-chain-reference.init.gradle`). */
  readonly moved?: true;
}

export interface GradleConfiguration {
  /** Project-qualified: `:runtimeClasspath`, `:sub:testRuntimeClasspath`, `:buildscript.classpath`, `settings.classpath`. */
  readonly id: string;
  readonly kind: "project" | "buildscript" | "settings";
  readonly resolved: ReadonlyArray<Coordinates>;
  /** `rateLimited`: a repository answered 429 (too many requests), so it may well resolve later. */
  readonly unresolved: ReadonlyArray<{ readonly requested: string; readonly failure: string; readonly rateLimited?: true }>;
  readonly declared: ReadonlyArray<DeclaredDependency>;
  /** Declared/inherited constraints with nonempty group and name, including grouped projects; absent in older inventories. */
  readonly constraints?: ReadonlyArray<DeclaredConstraint>;
  /** Legacy projection of strict constraints; use `constraints` for the full rich versions when available. */
  readonly strictConstraints?: ReadonlyArray<Coordinates>;
  /**
   * The resolved graph's edges: who brought what, as `group:name:version` for modules and Gradle's display name for
   * anything else (`project :app`, the configuration's own root). A constraint edge only raised a version. Every
   * inventory read from Gradle has them; absent (a configuration built by hand), the graph is unknown, never empty.
   */
  readonly edges?: ReadonlyArray<GradleEdge>;
  readonly error: string | undefined;
}

export interface GradleEdge {
  readonly from: string;
  readonly to: string;
  readonly constraint: boolean;
}

export interface GradleBuild {
  /** The build's directory, relative to the repository root (`.` for the root build). */
  readonly build: string;
  readonly configurations: ReadonlyArray<GradleConfiguration>;
}

export interface GradleInventory {
  readonly schemaVersion: number;
  /** The commit (or `worktree`) the inventory was made from. */
  readonly tree: string;
  readonly builds: ReadonlyArray<GradleBuild>;
}

export interface GradleInventoryOptions {
  /** Applied before the inventory script so their Gradle lifecycle hooks run first. */
  readonly additionalInitScripts?: ReadonlyArray<string>;
  /** Extra Gradle system properties, passed as individual arguments (never through a shell). */
  readonly systemProperties?: Readonly<Record<string, string>>;
}

/**
 * Runs the init script in every listed build and collects what it wrote,
 * nested builds included (buildSrc, included builds, plugin builds Gradle
 * configured in the run). Each build's manifest, from Gradle's own model,
 * must be matched: every project exported, and every nested build exported
 * (one the run didn't configure has to be listed in `gradle.builds` itself).
 * Resolution failures name the repository root as `<repository>` (`withoutRepositoryRoot`).
 */
export async function runGradleInventory(
  repoDir: string,
  builds: ReadonlyArray<string>,
  tree: string,
  run: RunProcess,
  options: GradleInventoryOptions = {},
): Promise<GradleInventory> {
  // Absolute: the wrapper runs with the repository as its working directory, so a relative path would resolve twice.
  const repoRoot = resolve(repoDir);
  if (!(await exists(join(repoRoot, "gradlew")))) throw new Error("supply-chain.json lists Gradle builds, but the repository has no ./gradlew");
  // Gradle prints the real path (macOS's /var/folders is /private/var/folders); a caller may name it through a symlink.
  const withoutRoot = withoutRepositoryRoot([repoRoot, await realpath(repoRoot)]);
  const collected = new Map<string, GradleConfiguration[]>();
  const nested = new Set<string>();
  for (const build of builds) {
    if (!(await exists(join(repoRoot, build)))) throw new Error(`supply-chain.json lists Gradle build ${build}, which doesn't exist`);
    if (collected.has(normalize(build))) continue;
    const out = await mkdtemp(join(tmpdir(), "supply-chain-gradle-"));
    try {
      // A reused daemon keeps the sandbox it started in. Any daemon needed here must be single-use, CI included.
      const extraInitScripts = (options.additionalInitScripts ?? []).flatMap((script) => ["--init-script", script]);
      const systemProperties = Object.entries(options.systemProperties ?? {}).map(([key, value]) => `-D${key}=${value}`);
      const args = [
        "-p",
        build,
        ...extraInitScripts,
        "--init-script",
        INIT_SCRIPT,
        `-DsupplyChain.out=${out}`,
        ...systemProperties,
        "--no-daemon",
        "--no-configuration-cache",
        "--quiet",
        "supplyChainInventory",
      ];
      // The build is the repository's own code: it gets no credentials.
      const result = await run(join(repoRoot, "gradlew"), args, { cwd: repoRoot, env: withoutCredentials(process.env) });
      if (result.code !== 0) {
        throw new Error(`Gradle inventory of build ${build} failed with exit code ${result.code}: ${gradleFailureDetails(result.stderr)}`);
      }
      const written = await readRun(out, build);
      if (!written.has(normalize(build))) throw new Error(`Gradle inventory of build ${build} wrote no output for it`);
      for (const [label, output] of written) {
        for (const child of output.nestedBuilds) nested.add(child);
        if (!collected.has(label)) collected.set(label, output.configurations);
      }
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }
  const missing = [...nested].filter((build) => !collected.has(build)).sort();
  if (missing.length > 0) {
    throw new Error(`Gradle builds that weren't inventoried (list them in supply-chain.json gradle.builds): ${missing.join(", ")}`);
  }
  return {
    schemaVersion: GRADLE_INVENTORY_SCHEMA_VERSION,
    tree,
    builds: [...collected].map(([build, configurations]) => ({ build, configurations: configurations.map((configuration) => failuresWithoutRoot(configuration, withoutRoot)) })),
  };
}

/** What a repository root becomes in resolution failures. */
const REPOSITORY_ROOT = "<repository>";

/**
 * A configuration with the repository root replaced in its `error` and each `unresolved[].failure`, and nothing else:
 * builds of one repository run from different directories (the tools' reference and their edit are separate exports),
 * and a failure naming a file under the repository, such as a local Maven repository, must compare equal across them.
 */
function failuresWithoutRoot(configuration: GradleConfiguration, withoutRoot: (text: string) => string): GradleConfiguration {
  return {
    ...configuration,
    unresolved: configuration.unresolved.map((entry) => ({ ...entry, failure: withoutRoot(entry.failure) })),
    error: configuration.error === undefined ? undefined : withoutRoot(configuration.error),
  };
}

/**
 * Replaces each of `roots` (absolute paths) in a text with `<repository>`, as a path or as a `file:` URI's path:
 * `/r/lib` -> `<repository>/lib`, `file:///r/lib` -> `file://<repository>/lib`, `file:/r/lib` -> `file:<repository>/lib`.
 * Outside a file: URI, only literal roots match. After `file:` or `file://`, only each root's `pathToFileURL` pathname
 * matches (percent-encoded as Gradle prints a space, `#` or `%`), never its literal form unless byte-identical.
 * Only a whole root counts. Before it: the start of the text, whitespace, `"`, `'`, `(` or `[`, optionally followed by
 * `file:` or `file://`. After it: the end of the text, `"`, `'`, `)` or `]`, or `/`.
 * The following path, up to whitespace, a quote, `)`, `]` or the end of the text, must contain no `..` segment anywhere.
 * In file: URIs, percent-encoded dots count too (`%2E%2E`, case-insensitive, including mixed forms); `..cache` and `...`
 * are ordinary segment names. An immediate `..` before a comma or colon is also left untouched, where ambiguous.
 * Anything else (`/r backup/lib`, `/r,`, `/r: cause`, `/r/lib/../../shared`, `/r-other`, `/r.y`, `/other/r`, an https URL, a
 * root ending a sentence with `.`) stays as it is, so a failure that still differs fails closed. Longer roots are
 * tried first, so a root that ends inside another can't cut it short.
 */
export function withoutRepositoryRoot(roots: ReadonlyArray<string>): (text: string) => string {
  for (const root of roots) {
    if (!isAbsolute(root)) throw new Error(`repository root ${root} isn't an absolute path`);
  }
  const alternatives = (forms: ReadonlyArray<string>) => [...new Set(forms)]
    .sort((left, right) => right.length - left.length)
    .map(escaped).join("|");
  const paths = alternatives(roots);
  const uris = alternatives(roots.map((root) => pathToFileURL(root).pathname));
  const pattern = new RegExp(`(?<=^|[\\s"'(\\[])(?:(file:(?://)?)(?:${uris})|(?:${paths}))(?=$|["')\\]]|/(?!\\.\\.(?:$|[/\\s"')\\],:])))`, "g");
  return (text) => {
    const path = /[^\s"')\]]*/y;
    let pathEnd = -1;
    let lastParent = -1;
    let lastUriParent = -1;
    return text.replace(pattern, (match, scheme: string | undefined, offset: number) => {
      const end = offset + match.length;
      if (end > pathEnd) {
        // Scan each path suffix once, even if it contains several root occurrences.
        path.lastIndex = end;
        const suffix = path.exec(text)![0];
        pathEnd = path.lastIndex;
        lastParent = -1;
        lastUriParent = -1;
        for (const parent of suffix.matchAll(/\/(?:\.|%2e){2}(?=\/|$)/gi)) {
          lastUriParent = end + parent.index;
          if (parent[0] === "/..") lastParent = lastUriParent;
        }
      }
      if ((scheme === undefined ? lastParent : lastUriParent) >= end) return match;
      return `${scheme ?? ""}${REPOSITORY_ROOT}`;
    });
  };
}

/** Keep Gradle's problem description through both the wrapper and the sandboxed CLI's error report. */
export function gradleFailureDetails(stderr: string): string {
  const lines = stderr.trim().split(/\r?\n/);
  const problem = lines.findIndex((line) => line.includes("* What went wrong:"));
  if (problem !== -1) {
    const following = lines.slice(problem + 1);
    const nextSection = following.findIndex((line) => /^\s*(?:\* (?:Try:|Exception is:|Get more help)|BUILD FAILED|[Uu]sage:)/.test(line));
    const block = lines.slice(problem, nextSection === -1 ? undefined : problem + 1 + nextSection);
    return block.map((line) => line.trim()).filter((line) => line !== "").join(" / ");
  }
  const caused = lines.find((line) => line.includes("Caused by:"));
  if (caused !== undefined) {
    return caused.trim();
  }
  const reported = lines.find((line) => line.includes("Gradle inventory of build ") && line.includes("failed"));
  if (reported !== undefined) {
    return reported.trim();
  }
  return lines.slice(-5).join(" / ");
}

interface BuildOutput {
  readonly configurations: GradleConfiguration[];
  readonly nestedBuilds: ReadonlyArray<string>;
}

/** The files one Gradle run wrote, grouped by build (relative to the repository), each checked against its manifest. */
async function readRun(out: string, requested: string): Promise<Map<string, BuildOutput>> {
  const configurations = new Map<string, GradleConfiguration[]>();
  const projects = new Map<string, Set<string>>();
  const settings = new Set<string>();
  const manifests = new Map<string, { projects: string[]; nestedBuilds: string[] }>();
  for (const file of (await readdir(out)).filter((name) => name.endsWith(".json")).sort()) {
    const content: unknown = JSON.parse(await readFile(join(out, file), "utf8"));
    if (!isObject(content) || typeof content["build"] !== "string" || typeof content["project"] !== "string") {
      throw new Error(`Gradle inventory of build ${requested}: ${file} is malformed`);
    }
    // An older script's output would read as having no strict pins.
    if (content["schemaVersion"] !== GRADLE_INVENTORY_SCHEMA_VERSION) {
      throw new Error(`Gradle inventory of build ${requested}: ${file} has schemaVersion ${String(content["schemaVersion"])}, not ${GRADLE_INVENTORY_SCHEMA_VERSION}`);
    }
    const label = normalize(join(requested, content["build"]));
    if (content["project"] === "manifest") {
      const manifest = content["manifest"];
      const listed = isObject(manifest) ? manifest["projects"] : undefined;
      const children = isObject(manifest) ? manifest["nestedBuilds"] : undefined;
      if (!isStrings(listed) || !isStrings(children)) throw new Error(`Gradle inventory of build ${requested}: ${file} has a malformed manifest`);
      manifests.set(label, { projects: listed, nestedBuilds: children.map((child) => normalize(join(requested, child))) });
      continue;
    }
    if (!Array.isArray(content["configurations"])) throw new Error(`Gradle inventory of build ${requested}: ${file} has no configurations`);
    configurations.set(label, [...(configurations.get(label) ?? []), ...content["configurations"].map((config) => parseConfiguration(config, `${requested}/${file}`))]);
    if (content["project"] === "settings") settings.add(label);
    else projects.set(label, (projects.get(label) ?? new Set()).add(content["project"]));
  }
  const builds = new Map<string, BuildOutput>();
  for (const [label, configs] of configurations) {
    const manifest = manifests.get(label);
    if (manifest === undefined) throw new Error(`Gradle inventory of build ${label} wrote no manifest`);
    // The settings classpath (settings plugins) comes in its own file, even when empty.
    if (!settings.has(label)) throw new Error(`Gradle inventory of build ${label} wrote no settings output`);
    const missing = manifest.projects.filter((project) => !projects.get(label)?.has(project));
    if (missing.length > 0) throw new Error(`Gradle inventory of build ${label} has no output for project(s) ${missing.join(", ")}`);
    rejectDuplicateConfigurations(label, configs);
    builds.set(label, { configurations: configs, nestedBuilds: manifest.nestedBuilds });
  }
  return builds;
}

/** Two configurations of a build with one id (a project configuration named `buildscript.classpath`, say) would hide one another. */
function rejectDuplicateConfigurations(build: string, configurations: ReadonlyArray<GradleConfiguration>): void {
  const ids = configurations.map((configuration) => configuration.id);
  const twice = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (twice.length > 0) throw new Error(`Gradle inventory of build ${build} has more than one configuration at ${[...new Set(twice)].sort().join(", ")}`);
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function normalize(path: string): string {
  // join() collapses slash runs, so at most one trailing slash is left to strip.
  const joined = join(path);
  const cleaned = joined.endsWith("/") ? joined.slice(0, -1) : joined;
  return cleaned === "" ? "." : cleaned;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Reads an inventory written by `gradle-inventory`, checking its shape, its
 * commit, and that it covers every build the tree's sources list (it may
 * cover more: the nested builds the run exported).
 */
export function parseGradleInventory(raw: unknown, tree: string, builds: ReadonlyArray<string>): GradleInventory {
  if (!isObject(raw) || raw["schemaVersion"] !== GRADLE_INVENTORY_SCHEMA_VERSION) {
    throw new Error(`Gradle inventory: schemaVersion must be ${GRADLE_INVENTORY_SCHEMA_VERSION}`);
  }
  if (raw["tree"] !== tree) throw new Error(`Gradle inventory was made from ${String(raw["tree"])}, not ${tree}`);
  const listed = raw["builds"];
  if (!Array.isArray(listed)) throw new Error("Gradle inventory has no builds");
  const parsed = listed.map((entry: unknown): GradleBuild => {
    if (!isObject(entry) || typeof entry["build"] !== "string" || !Array.isArray(entry["configurations"])) {
      throw new Error("Gradle inventory has a malformed build");
    }
    const build = entry["build"];
    const configurations = entry["configurations"].map((config) => parseConfiguration(config, build));
    rejectDuplicateConfigurations(build, configurations);
    return { build, configurations };
  });
  const names = parsed.map((build) => build.build);
  const missing = builds.filter((build) => !names.includes(build));
  if (missing.length > 0) {
    throw new Error(`Gradle inventory covers builds ${names.join(", ") || "none"}, missing ${missing.join(", ")} from supply-chain.json`);
  }
  if (new Set(names).size !== names.length) throw new Error("Gradle inventory lists a build twice");
  return { schemaVersion: GRADLE_INVENTORY_SCHEMA_VERSION, tree, builds: parsed };
}

function parseConfiguration(raw: unknown, where: string): GradleConfiguration {
  if (!isObject(raw) || typeof raw["id"] !== "string" || !["project", "buildscript", "settings"].includes(raw["kind"] as string)) {
    throw new Error(`Gradle inventory (${where}): malformed configuration`);
  }
  const id = raw["id"];
  const list = (field: string): unknown[] => {
    const value = raw[field];
    if (!Array.isArray(value)) throw new Error(`Gradle inventory (${where}): ${id}.${field} must be a list`);
    return value;
  };
  const text = (value: unknown, field: string): string => {
    if (typeof value !== "string" || value === "") throw new Error(`Gradle inventory (${where}): ${id} has a malformed ${field}`);
    return value;
  };
  const optional = (value: unknown, field: string): string | undefined => (value === null || value === undefined ? undefined : text(value, field));
  return {
    id,
    kind: raw["kind"] as GradleConfiguration["kind"],
    resolved: list("resolved").map((entry) => {
      const item = isObject(entry) ? entry : {};
      return { group: text(item["group"], "group"), name: text(item["name"], "name"), version: text(item["version"], "version") };
    }),
    unresolved: list("unresolved").map((entry) => {
      const item = isObject(entry) ? entry : {};
      return { requested: text(item["requested"], "requested"), failure: optional(item["failure"], "failure") ?? "unknown failure", ...flag(item["rateLimited"], "rateLimited") };
    }),
    declared: list("declared").map((entry) => {
      const item = isObject(entry) ? entry : {};
      return {
        group: text(item["group"], "group"),
        name: text(item["name"], "name"),
        version: optional(item["version"], "version"),
        reason: optional(item["reason"], "reason"),
        ...parseVersionConstraint(item["versionConstraint"]),
        ...flag(item["strict"], "strict"),
        ...flag(item["moved"], "moved"),
      };
    }),
    ...(raw["constraints"] === undefined ? {} : {
      constraints: list("constraints").map((entry) => {
        const item = isObject(entry) ? entry : {};
        return { group: text(item["group"], "group"), name: text(item["name"], "name"), version: optional(item["version"], "version"),
          ...parseVersionConstraint(item["versionConstraint"]) };
      }),
    }),
    ...(raw["strictConstraints"] === undefined ? {} : {
      strictConstraints: list("strictConstraints").map((entry) => {
        const item = isObject(entry) ? entry : {};
        return { group: text(item["group"], "group"), name: text(item["name"], "name"), version: text(item["version"], "version") };
      }),
    }),
    edges: list("edges").map((entry) => {
      const item = isObject(entry) ? entry : {};
      if (typeof item["constraint"] !== "boolean") throw new Error(`Gradle inventory (${where}): ${id} has a malformed edge`);
      return { from: text(item["from"], "edge"), to: text(item["to"], "edge"), constraint: item["constraint"] };
    }),
    error: optional(raw["error"], "error"),
  };
}

function parseVersionConstraint(raw: unknown): { readonly versionConstraint?: GradleVersionConstraint } {
  if (raw === undefined) return {};
  if (!isObject(raw)) throw new Error("Gradle inventory: malformed versionConstraint");
  const { strictVersion = "", requiredVersion = "", preferredVersion = "", rejectedVersions = [], branch = null } = raw;
  if (typeof strictVersion !== "string" || typeof requiredVersion !== "string" || typeof preferredVersion !== "string" ||
    !isStrings(rejectedVersions) || !(branch === null || typeof branch === "string")) {
    throw new Error("Gradle inventory: malformed versionConstraint");
  }
  return { versionConstraint: { strictVersion, requiredVersion, preferredVersion, rejectedVersions, branch } };
}

function flag<Name extends "strict" | "moved" | "rateLimited">(value: unknown, name: Name): { [key in Name]?: true } {
  if (value === undefined) return {};
  if (value !== true) throw new Error(`Gradle inventory: a ${name} flag must be true when present`);
  return { [name]: true } as { [key in Name]?: true };
}

/**
 * Every coordinate (`group:name`) a configuration pins with a strict version, declared or as a constraint, with the
 * locations that pin it. The tools never move such a pin, nor plan a change that would need it moved: it's the owner's.
 * Only the configurations a change touches count (`pinnedAmong`): Gradle itself pins its embedded Kotlin strictly on
 * every buildscript and settings classpath, which says nothing about the project's own classpaths.
 */
export function strictPins(gradle: GradleInventory | undefined): Map<string, string[]> {
  const pins = new Map<string, Set<string>>();
  for (const build of gradle?.builds ?? []) {
    for (const configuration of build.configurations) {
      const strict = [...configuration.declared.filter((declared) => declared.strict === true), ...(configuration.constraints?.filter((constraint) => constraint.versionConstraint?.strictVersion) ?? configuration.strictConstraints ?? [])];
      for (const pin of strict) {
        const name = `${pin.group}:${pin.name}`;
        pins.set(name, (pins.get(name) ?? new Set()).add(gradleLocation(build.build, configuration.id)));
      }
    }
  }
  return new Map([...pins].map(([name, locations]) => [name, [...locations].sort()]));
}

/** The locations among `locations` (where a move or fix would act) that pin `name` strictly; empty when none does. */
export function pinnedAmong(pins: ReadonlyMap<string, ReadonlyArray<string>>, name: string, locations: Iterable<string>): string[] {
  const pinned = pins.get(name) ?? [];
  return [...new Set(locations)].filter((location) => pinned.includes(location)).sort();
}

/** Why a strictly pinned coordinate is left alone, for notes and blocked fixes. */
export const strictPinNote = (name: string, locations: ReadonlyArray<string>) =>
  `${name} is pinned with strictly(...) at ${locations.join(", ")}: the owner's pin, which the tools never move`;

/** `:runtimeClasspath` for the root build, `buildSrc/:runtimeClasspath` for another. */
export function gradleLocation(build: string, configuration: string): string {
  return build === "." ? configuration : `${build}/${configuration}`;
}

/** Every resolved module version, with the configurations that resolve it. */
export function gradleLocated(inventory: GradleInventory): Located[] {
  const byVersion = new Map<string, { name: string; version: string; locations: string[] }>();
  for (const build of inventory.builds) {
    for (const configuration of build.configurations) {
      for (const component of configuration.resolved) {
        const name = `${component.group}:${component.name}`;
        const key = versionKey({ ecosystem: "Maven", name, version: component.version });
        const entry = byVersion.get(key) ?? { name, version: component.version, locations: [] };
        entry.locations.push(gradleLocation(build.build, configuration.id));
        byVersion.set(key, entry);
      }
    }
  }
  return [...byVersion.values()].map((entry) => ({ ecosystem: "Maven", ...entry }));
}

/** Whether `gradle.ignoreConfigurations` (`ignored`) names the configuration at `location`, a `gradleLocation`. */
export function ignoresResolution(ignored: ReadonlyArray<string>, location: string): boolean {
  return ignored.includes(location);
}

/** Configurations that didn't fully resolve, unless config ignores them. What a repository's rate limit left out is one problem. */
export function gradleResolutionProblems(inventory: GradleInventory, ignored: ReadonlyArray<string>): string[] {
  const problems: string[] = [];
  const rateLimited = new Set<string>();
  for (const build of inventory.builds) {
    for (const configuration of build.configurations) {
      const location = gradleLocation(build.build, configuration.id);
      if (ignoresResolution(ignored, location)) continue;
      if (configuration.error !== undefined) problems.push(`Gradle ${location} didn't resolve: ${configuration.error}`);
      for (const missing of configuration.unresolved) {
        if (missing.rateLimited) rateLimited.add(missing.requested);
        else problems.push(`Gradle ${location} couldn't resolve ${missing.requested}: ${missing.failure}`);
      }
    }
  }
  if (rateLimited.size > 0) {
    const others = rateLimited.size > 1 ? ` and ${rateLimited.size - 1} more` : "";
    problems.push(`Gradle couldn't resolve ${[...rateLimited][0]}${others}, because a repository answered 429 (too many requests). `
      + "Run it again later. In GitHub Actions, run the whole workflow, because its failed jobs alone would reuse this result");
  }
  return problems;
}
