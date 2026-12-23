/**
 * What the gate asks GitHub about actions: which commit a tag points at,
 * when its release was published, which releases a repository has, and
 * GitHub's global advisory database (OSV holds GitHub Actions advisories but
 * doesn't match versions against them; GitHub's `affects=` filter does).
 * Every call fails closed: an error other than a 404 throws, and so does a
 * 404 for the advisories, whose list GitHub gives even when it's empty.
 */
import { type Fetch, githubRefusal } from "./http.ts";
import { isObject, optionalString } from "./json.ts";
import { actionAdvisoryNames, actionRepository } from "./package-version.ts";
import { nextLink } from "./repository-advisories.ts";
import { type Advisory, isMalware } from "./snapshot.ts";

const GITHUB_API = "https://api.github.com";
/** Releases past this many pages make the listing incomplete: the young-fix proof can't use it. */
const RELEASE_PAGES = 20;

export class ActionsGitHub {
  private readonly fetch: Fetch;
  private readonly token: string | undefined;
  private readonly tagCommits = new Map<string, Promise<string | undefined>>();
  private readonly releases = new Map<string, Promise<Releases>>();
  private readonly spellings = new Map<string, Promise<string>>();

  constructor(fetch: Fetch, token: string | undefined) {
    this.fetch = fetch;
    this.token = token;
  }

  /** The commit `tag` points at in the action's repository; undefined when there's no such tag. */
  tagCommit(action: string, tag: string): Promise<string | undefined> {
    const repo = actionRepository(action);
    const key = `${repo}@${tag}`;
    let cached = this.tagCommits.get(key);
    if (cached === undefined) {
      cached = this.resolveTag(repo, tag);
      this.tagCommits.set(key, cached);
    }
    return cached;
  }

  private async resolveTag(repo: string, tag: string): Promise<string | undefined> {
    const ref = await this.get(`/repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`);
    if (ref === undefined) return undefined;
    let target = isObject(ref) ? ref["object"] : undefined;
    for (let depth = 0; depth < 5; depth++) {
      if (!isObject(target) || typeof target["sha"] !== "string" || typeof target["type"] !== "string") {
        throw new Error(`GitHub tag ${tag} of ${repo} came back malformed`);
      }
      if (target["type"] === "commit") return target["sha"];
      if (target["type"] !== "tag") return undefined;
      const annotated = await this.get(`/repos/${repo}/git/tags/${target["sha"]}`);
      target = isObject(annotated) ? annotated["object"] : undefined;
    }
    throw new Error(`GitHub tag ${tag} of ${repo} nests too many tag objects`);
  }

  /** Published releases of the action's repository, with dates and immutable tags; `complete` false past the page cap. */
  releasesOf(action: string): Promise<Releases> {
    const repo = actionRepository(action);
    let cached = this.releases.get(repo);
    if (cached === undefined) {
      cached = this.listReleases(repo);
      this.releases.set(repo, cached);
    }
    return cached;
  }

  private async listReleases(repo: string): Promise<Releases> {
    const found = new Map<string, Date>();
    const immutable = new Set<string>();
    for (let page = 1; page <= RELEASE_PAGES; page++) {
      const body = await this.get(`/repos/${repo}/releases?per_page=100&page=${page}`);
      if (body === undefined) return { byTag: found, immutable, complete: true };
      if (!Array.isArray(body)) throw new Error(`GitHub releases of ${repo} aren't a list`);
      for (const release of body) {
        if (!isObject(release) || release["draft"] === true) continue;
        const tag = release["tag_name"];
        const published = typeof release["published_at"] === "string" ? new Date(release["published_at"]) : undefined;
        if (typeof tag === "string" && published !== undefined && !Number.isNaN(published.getTime())) {
          found.set(tag, published);
          if (release["immutable"] === true) immutable.add(tag);
        }
      }
      if (body.length < 100) return { byTag: found, immutable, complete: true };
    }
    return { byTag: found, immutable, complete: false };
  }

  /**
   * When the release of `tag` was published; undefined when the action's repository has no published release for it, or only a mutable
   * one: its tag can be moved to newer code, which would then inherit the release's age.
   */
  async releasePublished(action: string, tag: string): Promise<Date | undefined> {
    const repo = actionRepository(action);
    const releases = await this.releasesOf(repo);
    if (releases.byTag.has(tag)) return releases.immutable.has(tag) ? releases.byTag.get(tag) : undefined;
    const release = await this.get(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
    if (!isObject(release) || release["draft"] === true || release["immutable"] !== true || typeof release["published_at"] !== "string") return undefined;
    const published = new Date(release["published_at"]);
    return Number.isNaN(published.getTime()) ? undefined : published;
  }

  /** `repo` as GitHub spells it (`Owner/Repo`); as given when it's gone or was renamed. */
  private spelling(repo: string): Promise<string> {
    let cached = this.spellings.get(repo);
    if (cached === undefined) {
      cached = this.readSpelling(repo);
      this.spellings.set(repo, cached);
    }
    return cached;
  }

  private async readSpelling(repo: string): Promise<string> {
    const body = await this.get(`/repos/${repo}`);
    if (body === undefined) return repo;
    if (!isObject(body) || typeof body["full_name"] !== "string") throw new Error(`GitHub repository ${repo} came back malformed`);
    return body["full_name"].toLowerCase() === repo.toLowerCase() ? body["full_name"] : repo;
  }

  /**
   * Global advisories (reviewed and malware) affecting the action version under either of its package names, each asked
   * in lower case and as GitHub spells the repository: the `affects` filter distinguishes case.
   */
  async advisories(action: string, version: string): Promise<Advisory[]> {
    const lowerCase = actionAdvisoryNames(action);
    const repo = lowerCase[0]!;
    const spelled = await this.spelling(repo);
    const names = [...new Set([...lowerCase, ...lowerCase.map((name) => spelled + name.slice(repo.length))])];
    // The API also accepts a comma-delimited string. Array entries keep any comma in the path literal.
    const param = names.length === 1 ? "affects" : "affects%5B%5D";
    const affects = names.map((name) => `${param}=${encodeURIComponent(`${name}@${version}`)}`).join("&");
    const found: Advisory[] = [];
    for (const type of ["reviewed", "malware"] as const) {
      let path: string | undefined = `/advisories?ecosystem=actions&${affects}&type=${type}&per_page=100`;
      while (path !== undefined) {
        const { body, next } = await this.getPage(path);
        if (body === undefined) throw new Error(`GitHub's advisories for ${action}@${version} couldn't be listed (HTTP 404)`);
        if (!Array.isArray(body)) throw new Error(`GitHub advisories for ${action}@${version} aren't a list`);
        for (const entry of body) {
          const advisory = globalAdvisory(entry, type === "malware");
          if (advisory !== undefined) found.push(advisory);
        }
        path = next;
      }
    }
    return found;
  }

  private async get(path: string): Promise<unknown> {
    return (await this.getPage(path)).body;
  }

  /** One response, and the path of the next page when its Link header names one. */
  private async getPage(path: string): Promise<{ body: unknown; next: string | undefined }> {
    const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
    if (this.token !== undefined) headers["authorization"] = `Bearer ${this.token}`;
    const response = await this.fetch(`${GITHUB_API}${path}`, { headers });
    if (response.status === 404) return { body: undefined, next: undefined };
    if (!response.ok) {
      const hint = githubRefusal(response, this.token !== undefined);
      throw new Error(`GitHub API ${path} failed with HTTP ${response.status}${hint}`);
    }
    const link = nextLink(response.headers.get("link"));
    return { body: await response.json(), next: link === undefined ? undefined : link.slice(GITHUB_API.length) };
  }
}

export interface Releases {
  readonly byTag: ReadonlyMap<string, Date>;
  /** The tags whose release is immutable: GitHub keeps their tag on the released commit. */
  readonly immutable: ReadonlySet<string>;
  /** False when the repository has more releases than the gate reads. */
  readonly complete: boolean;
}

function globalAdvisory(entry: unknown, fromMalwareQuery: boolean): Advisory | undefined {
  if (!isObject(entry) || typeof entry["ghsa_id"] !== "string" || entry["ghsa_id"] === "") {
    throw new Error("GitHub global advisories: an entry has no ghsa_id");
  }
  const id = entry["ghsa_id"];
  const where = `GitHub advisory ${id}`;
  if (optionalString(entry, "withdrawn_at", where) !== undefined) return undefined;
  // The query asks for reviewed (or malware) advisories only, and a reviewed one may trigger a fix: checked, not trusted.
  if (entry["type"] !== "reviewed" && entry["type"] !== "malware") throw new Error(`${where} isn't reviewed (type ${String(entry["type"])})`);
  const cve = optionalString(entry, "cve_id", where);
  const identifiers = Array.isArray(entry["identifiers"])
    ? entry["identifiers"].flatMap((identifier: unknown) =>
        isObject(identifier) && typeof identifier["value"] === "string" ? [identifier["value"]] : [],
      )
    : [];
  const cwes = Array.isArray(entry["cwes"])
    ? entry["cwes"].flatMap((cwe: unknown) => (isObject(cwe) && typeof cwe["cwe_id"] === "string" ? [cwe["cwe_id"]] : []))
    : [];
  const ids = [...new Set([id, ...(cve === undefined ? [] : [cve]), ...identifiers])];
  return {
    id,
    ids,
    source: "github",
    malicious: fromMalwareQuery || entry["type"] === "malware" || isMalware(ids, cwes),
    summary: optionalString(entry, "summary", where),
    severity: optionalString(entry, "severity", where)?.toUpperCase(),
  };
}
