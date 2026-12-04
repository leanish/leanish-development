/**
 * Security advisories a package's own GitHub repository publishes
 * (`GET /repos/{owner}/{repo}/security-advisories`). They can name a fix
 * days before GitHub reviews them into its global database and OSV imports
 * them (snappy-java's CVE-2026-90559 was one), so the gate reads them too.
 *
 * Each repository is read once per snapshot. Local tools may reuse a complete
 * response through their opt-in cache; the CI CLI always fetches fresh.
 * A 404 (renamed, deleted or private repository) is a coverage gap;
 * any other failure, rate limits included,
 * fails the run. Withdrawn advisories are left out; an advisory whose range
 * doesn't parse is a gap, never a pass.
 */
import { githubRefusal, mapLimited, type Fetch } from "./http.ts";
import { isObject, optionalString, stringList } from "./json.ts";
import { label, matchesPackageName, type PackageName, type PackageVersion, versionKey } from "./package-version.ts";
import { mavenCoordinates } from "./source-repos.ts";
import { inAdvisoryRange, parseAdvisoryRange, type VersionScheme, versionScheme } from "./versions.ts";

const GITHUB_API = "https://api.github.com";

/** How GitHub's advisories name each ecosystem. */
const GITHUB_ECOSYSTEMS: Readonly<Record<PackageVersion["ecosystem"], string>> = { npm: "npm", Maven: "maven", "GitHub Actions": "actions" };

export interface RepositoryAdvisory {
  readonly ghsaId: string;
  readonly cveId: string | undefined;
  readonly summary: string | undefined;
  readonly severity: string | undefined;
  readonly cweIds: ReadonlyArray<string>;
  readonly vulnerabilities: ReadonlyArray<{
    readonly ecosystem: string;
    readonly name: string;
    readonly range: string | undefined;
    /** `patched_versions`: the fixed version, when the maintainer names one. */
    readonly patched: string | undefined;
  }>;
}

export interface RepositoryAdvisoryMatch {
  /** `versionKey` → the repository advisories affecting it. */
  readonly affecting: Map<string, RepositoryAdvisory[]>;
  /** `versionKey` → its source repository and whether its advisories were read; quiet versions are left out. */
  readonly sources: Map<string, RepositorySource>;
  readonly gaps: ReadonlyArray<string>;
}

/** A package version's source repository (undefined when none was found) and whether its advisory list was read. */
export interface RepositorySource {
  readonly repo: string | undefined;
  readonly readable: boolean;
}

export interface RepositoryAdvisoryOptions {
  readonly fetch: Fetch;
  /** A token for the GitHub API; unauthenticated requests get 60 an hour. */
  readonly token: string | undefined;
  /** Opt-in for local tools; absent on the CI verdict path. Stores raw responses for the same parser. */
  readonly cache?: RepositoryAdvisoryCache;
}

export interface RepositoryAdvisoryCache {
  read(repo: string): Promise<ReadonlyArray<unknown> | undefined>;
  write(repo: string, advisories: ReadonlyArray<unknown>): Promise<void>;
}

/**
 * Matches each package version against its source repository's published
 * advisories. `repos` maps `versionKey` to `owner/repo`, undefined for a
 * package without one (a gap).
 */
export async function matchRepositoryAdvisories(
  packages: ReadonlyArray<PackageVersion>,
  repos: ReadonlyMap<string, string | undefined>,
  options: RepositoryAdvisoryOptions,
  /** `versionKey`s whose gaps aren't reported (young-fix candidates: their package is reported already). */
  quiet: ReadonlySet<string> = new Set(),
): Promise<RepositoryAdvisoryMatch> {
  const gaps: string[] = [];
  const wanted = [...new Set(packages.flatMap((pkg) => repos.get(versionKey(pkg)) ?? []))].sort();
  const fetched = await mapLimited(wanted, 8, (repo) => fetchRepositoryAdvisories(repo, options));
  const byRepo = new Map(wanted.map((repo, i) => [repo, fetched[i]]));
  const affecting = new Map<string, RepositoryAdvisory[]>();
  const sources = new Map<string, RepositorySource>();
  for (const pkg of packages) {
    const repo = repos.get(versionKey(pkg));
    const report = (gap: string) => {
      if (!quiet.has(versionKey(pkg))) gaps.push(gap);
    };
    if (!quiet.has(versionKey(pkg))) sources.set(versionKey(pkg), { repo, readable: repo !== undefined && byRepo.get(repo) !== undefined });
    if (repo === undefined) {
      report(`${pkg.ecosystem} ${label(pkg)}: no GitHub source repository found, so its repository advisories aren't read`);
      continue;
    }
    const advisories = byRepo.get(repo);
    if (advisories === undefined) {
      report(`${pkg.ecosystem} ${label(pkg)}: source repository ${repo} isn't readable (renamed, deleted or private)`);
      continue;
    }
    const hits: RepositoryAdvisory[] = [];
    for (const advisory of advisories) {
      const verdict = affects(advisory, pkg);
      if (verdict === undefined) report(`${advisory.ghsaId} (${repo}) has a range the gate can't read for ${label(pkg)}`);
      else if (verdict) hits.push(advisory);
    }
    affecting.set(versionKey(pkg), hits);
  }
  return { affecting, sources, gaps };
}

/**
 * Whether any of the advisory's vulnerable ranges for this package contains
 * its version; undefined if a range doesn't parse. A range without an upper
 * bound stops at its single patched version, if it names one: maintainers
 * often write `>=5.0.0-beta.1` with `5.0.0-rc.2` as the fix.
 */
export function affects(advisory: Pick<RepositoryAdvisory, "vulnerabilities">, pkg: PackageVersion): boolean | undefined {
  const scheme = versionScheme(pkg.ecosystem);
  let unreadable = false;
  for (const vulnerability of advisory.vulnerabilities) {
    if (!namesPackage(vulnerability, pkg)) continue;
    const verdict = vulnerability.range === undefined ? undefined : inAdvisoryRange(scheme, vulnerability.range, pkg.version);
    if (verdict === undefined) {
      unreadable = true;
      continue;
    }
    if (verdict && !fixedByPatch(vulnerability.range!, vulnerability.patched, pkg.version, scheme)) return true;
  }
  return unreadable ? undefined : false;
}

function fixedByPatch(range: string, patched: string | undefined, version: string, scheme: VersionScheme): boolean {
  const intervals = parseAdvisoryRange(range, scheme === versionScheme("npm"));
  if (patched === undefined || intervals === undefined || intervals.some((interval) => interval.upper !== undefined)) return false;
  const fix = patched.trim().replace(/^v/, "");
  if (!/^\d[0-9A-Za-z.+_-]*$/.test(fix)) return false;
  try {
    return scheme.compare(version, fix) >= 0;
  } catch {
    return false;
  }
}

/** Same ecosystem and a matching package name; Maven repository advisories may also name a bare artifactId. */
export function namesPackage(vulnerability: { ecosystem: string; name: string }, pkg: PackageName): boolean {
  if (vulnerability.ecosystem.toLowerCase() !== GITHUB_ECOSYSTEMS[pkg.ecosystem]) return false;
  if (matchesPackageName(vulnerability.name, pkg)) return true;
  return pkg.ecosystem === "Maven" && vulnerability.name === mavenCoordinates(pkg.name)[1];
}

/** Published, non-withdrawn advisories of `owner/repo`; undefined when the repository isn't there. */
export async function fetchRepositoryAdvisories(
  repo: string,
  options: RepositoryAdvisoryOptions,
): Promise<RepositoryAdvisory[] | undefined> {
  const cached = await options.cache?.read(repo);
  if (cached !== undefined) {
    try {
      return cached.flatMap((entry) => parseRepositoryAdvisory(entry, repo) ?? []);
    } catch {
      // A corrupt entry is a miss, never a clean verdict or a failed command.
    }
  }
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (options.token !== undefined) headers["authorization"] = `Bearer ${options.token}`;
  const advisories: RepositoryAdvisory[] = [];
  const entries: unknown[] = [];
  let url: string | undefined = `${GITHUB_API}/repos/${repo}/security-advisories?state=published&per_page=100`;
  let pages = 0;
  while (url !== undefined) {
    const response = await options.fetch(url, { headers });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const hint = githubRefusal(response, options.token !== undefined);
      throw new Error(`GitHub repository advisories of ${repo} failed with HTTP ${response.status}${hint}`);
    }
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error(`GitHub repository advisories of ${repo} aren't a list`);
    for (const entry of page) {
      const advisory = parseRepositoryAdvisory(entry, repo);
      if (advisory !== undefined) advisories.push(advisory);
      if (options.cache !== undefined) entries.push(entry);
    }
    url = nextLink(response.headers.get("link"));
    if (url !== undefined && ++pages >= MAX_ADVISORY_PAGES) throw new Error(`GitHub repository advisories of ${repo} run past ${MAX_ADVISORY_PAGES} pages`);
  }
  // Cache only after every page was fetched and parsed. A later refusal must not preserve a partial list.
  await options.cache?.write(repo, entries);
  return advisories;
}

function parseRepositoryAdvisory(entry: unknown, repo: string): RepositoryAdvisory | undefined {
  const { record, ghsaId, where, state } = entryHeader(entry, repo);
  // Anything not published (a draft, say) is skipped before its optional fields are read, so a malformed one can't fail the gate.
  if (state !== "published" || isWithdrawn(record, state, where)) return undefined;
  return advisoryOf(record, ghsaId, where);
}

/**
 * A published or withdrawn entry of a repository's advisory list, for the evidence reader, which keeps withdrawn ones;
 * any other (a draft, say) is skipped before its optional fields are read.
 */
export function parseRepositoryEntry(entry: unknown, repo: string): { readonly advisory: RepositoryAdvisory; readonly withdrawn: boolean } | undefined {
  const { record, ghsaId, where, state } = entryHeader(entry, repo);
  if (state !== "published" && state !== "withdrawn") return undefined;
  return { advisory: advisoryOf(record, ghsaId, where), withdrawn: isWithdrawn(record, state, where) };
}

function entryHeader(entry: unknown, repo: string) {
  if (!isObject(entry) || typeof entry["ghsa_id"] !== "string" || entry["ghsa_id"] === "") {
    throw new Error(`GitHub repository advisories of ${repo}: an entry has no ghsa_id`);
  }
  const ghsaId = entry["ghsa_id"];
  const state = typeof entry["state"] === "string" ? entry["state"] : undefined;
  return { record: entry, ghsaId, where: `repository advisory ${ghsaId} (${repo})`, state };
}

const isWithdrawn = (entry: Record<string, unknown>, state: string | undefined, where: string) =>
  state === "withdrawn" || optionalString(entry, "withdrawn_at", where) !== undefined;

function advisoryOf(entry: Record<string, unknown>, ghsaId: string, where: string): RepositoryAdvisory {
  const vulnerabilities = entry["vulnerabilities"] ?? [];
  if (!Array.isArray(vulnerabilities)) throw new Error(`${where}: \`vulnerabilities\` must be a list`);
  return {
    ghsaId,
    cveId: optionalString(entry, "cve_id", where),
    summary: optionalString(entry, "summary", where),
    severity: optionalString(entry, "severity", where)?.toUpperCase(),
    cweIds: stringList(entry, "cwe_ids", where),
    vulnerabilities: vulnerabilities.map((vulnerability: unknown) => {
      const pkg = isObject(vulnerability) ? vulnerability["package"] : undefined;
      if (!isObject(pkg) || typeof pkg["ecosystem"] !== "string" || typeof pkg["name"] !== "string") {
        throw new Error(`${where}: a vulnerability has no package`);
      }
      return {
        ecosystem: pkg["ecosystem"],
        name: pkg["name"],
        range: optionalString(vulnerability as Record<string, unknown>, "vulnerable_version_range", where),
        patched: optionalString(vulnerability as Record<string, unknown>, "patched_versions", where),
      };
    }),
  };
}

/** The next page GitHub's `Link` header names; one off GitHub's API host is refused, never followed: the request carries the token. */
export function nextLink(header: string | null): string | undefined {
  if (header === null || !header.includes('rel="next"')) return undefined;
  // A link starts the header or follows a comma, and its URL holds no `<` (nor a run of them rescanned from each one).
  // A `rel="next"` read any other way would stop paging early or follow a part of a URL: refused instead.
  const next = /(?:^|,)\s*<([^<>]+)>;\s*rel="next"/.exec(header)?.[1];
  if (next === undefined) throw new Error(`GitHub's Link header names a next page that can't be read: ${header.slice(0, 200)}`);
  if (!next.startsWith(`${GITHUB_API}/`)) throw new Error(`a next page off GitHub's API host: ${next}`);
  return next;
}

/** Pages of one repository's advisories read at most: 100 each, far above any repository's count. */
export const MAX_ADVISORY_PAGES = 20;
