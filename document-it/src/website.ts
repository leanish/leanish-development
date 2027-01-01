/** Brings the pages of a public website, as text. */
import { hash } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import type { IncomingMessage } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { MIMEType } from "node:util";

import { createDocument } from "@mixmark-io/domino";
import TurndownService from "turndown";

import type { Page } from "./pages.ts";
import { fenced } from "./report.ts";
import { labelTabs } from "./tabs.ts";
import type { Gather } from "./write-export.ts";

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_LINKS = 5000;
const MAX_ADDRESS_LENGTH = 2048;
// A server may decode these before it looks for the page: `..%2f` would lead out of the site's url.
const AMBIGUOUS_PATH = /%(2f|5c|25)/i;
const AMBIGUOUS = "its path has an encoded /, \\ or %, which could lead outside the site's url";
const REQUEST_TIMEOUT_MS = 30 * 1000;
const SITE_TIMEOUT_MS = 5 * 60 * 1000;

export interface Limits {
  /** How a request is made; tests replace it to reach a server of their own. */
  readonly request: typeof httpsRequest;
  readonly siteTimeoutMs: number;
}

/**
 * Brings the pages at or under the site's address that can be reached by following links from it. Links and not the sitemap,
 * because many documentation sites don't have one, or list only their versions in it.
 */
export function gatherWebsite({ request = httpsRequest, siteTimeoutMs = SITE_TIMEOUT_MS }: Partial<Limits> = {}): Gather {
  return async (source, pages) => {
    if (!isSiteAddress(source)) throw new Error("the site's address must be like https://docs.example.com/guide/, with a name and not a number, and without credentials, ?, # or an encoded /, \\ or %");
    const start = new URL(source);
    const scope = start.pathname.replace(/\/$/, "");
    const inScope = (link: URL): boolean => link.origin === start.origin && (link.pathname === scope || link.pathname.startsWith(`${scope}/`));
    const agent = new Agent({ keepAlive: true });
    const deadline = AbortSignal.timeout(siteTimeoutMs);
    const cutoff = performance.now() + siteTimeoutMs;
    // Both: converting a page can keep the signal's timer from firing.
    const outOfTime = (): boolean => deadline.aborted || performance.now() >= cutoff;
    const seen = new Set([start.href]);
    const queue = [start];
    let dropped = 0;
    const follow = (link: URL): void => {
      if (!inScope(link) || seen.has(link.href)) return;
      if (seen.size > MAX_LINKS || link.href.length > MAX_ADDRESS_LENGTH) {
        dropped++;
        return;
      }
      seen.add(link.href);
      if (AMBIGUOUS_PATH.test(link.pathname)) pages.skip(link.href, AMBIGUOUS);
      else queue.push(link);
    };
    const addresses = new Set<string>();
    const digests = new Map<string, string>();
    try {
      while (queue.length > 0 && !pages.full && !outOfTime()) {
        const link = queue.shift()!;
        if (addresses.has(link.href)) continue;
        let ready: { page: Page & { address: string }; content: Buffer };
        try {
          const { url: reached, html } = await fetchPage(link, { inScope, agent, request, deadline, outOfTime });
          // Its query can tell it from the other pages at that address, and may not be for the report: it goes by the link that leads to it.
          const url = reached.search === "" ? reached : link;
          if (addresses.has(url.href)) continue;
          const { text, links, problem } = readHtml(html, reached);
          for (const next of links) follow(next);
          if (problem !== undefined) throw new Error(problem);
          if (text === "") throw new Error("it has no text; it may need JavaScript to show it");
          ready = { page: { file: fileOf(url.pathname.slice(scope.length)), address: url.href }, content: Buffer.from(text) };
        } catch (err) {
          if (outOfTime()) queue.unshift(link);
          else pages.skip(link.href, (err as Error).message);
          continue;
        }
        const { page, content } = ready;
        // The same page at another address, such as /docs/ and /docs/index.html. A different one is for `add` to refuse.
        const digest = hash("sha256", content);
        if (digests.get(page.file) === digest) continue;
        // Not in the `try`: a full disk isn't a page's problem, and has to stop the export.
        if (!await pages.add(page, content.length, () => content)) continue;
        addresses.add(page.address);
        digests.set(page.file, digest);
      }
    } finally {
      agent.destroy();
    }
    if (queue.length > 0) pages.skip(`${queue.length} more links under ${source}`, pages.full ? `beyond the first ${pages.written.length} pages` : `not reached in ${siteTimeoutMs / 60_000} minutes`);
    if (dropped > 0) pages.skip(`${dropped} link occurrences under ${source}`, "too many or too long to follow");
    return {};
  };
}

function isSiteAddress(text: string): boolean {
  const url = URL.parse(text);
  // An address in place of a name wouldn't go through the check that it's public.
  return url?.protocol === "https:" && url.username === "" && url.password === "" && !/[?#]/.test(text) && !AMBIGUOUS_PATH.test(url.pathname) && isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0;
}

/** A text file for the page at `path`, which starts with `/` unless it's empty. `/a/` and `/a/index.html` are one page. */
function fileOf(path: string): string {
  return `${path.replace(/\/+/g, "/").replace(/\/index\.html?$/, "/").slice(1).replace(/(^|\/)$/, "$1index")}.txt`;
}

interface FetchOptions extends Pick<Limits, "request"> {
  readonly inScope: (url: URL) => boolean;
  readonly agent: Agent;
  /** When the whole export runs out of time. */
  readonly deadline: AbortSignal;
  readonly outOfTime: () => boolean;
}

/** The page at `url`, or where its redirects lead. */
async function fetchPage(url: URL, options: FetchOptions): Promise<{ url: URL; html: string }> {
  let current = url;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (options.outOfTime()) throw new Error("out of time");
    const response = await get(current, options);
    try {
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location !== undefined) {
        const target = destination(headers.location, current);
        if (target === undefined) throw new Error("it redirects to an address that can't be read");
        if (!options.inScope(target)) throw new Error(`it redirects to ${withoutQuery(target).href}, outside the site's url`);
        if (AMBIGUOUS_PATH.test(target.pathname)) throw new Error(AMBIGUOUS);
        current = target;
        continue;
      }
      if (statusCode !== 200) throw new Error(`HTTP ${statusCode}`);
      const encoding = headers["content-encoding"] ?? "identity";
      if (encoding.toLowerCase() !== "identity") throw new Error(`it comes compressed (${encoding}), though it was asked not to`);
      const { essence, params } = new MIMEType(headers["content-type"] ?? "application/octet-stream");
      if (!["text/html", "application/xhtml+xml"].includes(essence)) throw new Error(`not an HTML page (${essence})`);
      return { url: current, html: new TextDecoder(params.get("charset") ?? "utf-8", { fatal: true }).decode(await body(response)) };
    } finally {
      response.destroy();
    }
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}

function get(url: URL, { agent, request, deadline }: FetchOptions): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    request(url, { agent, lookup: lookupPublic, signal: AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]), headers: { "user-agent": "document-it", accept: "text/html", "accept-encoding": "identity" } }, resolve)
      // Without this, an answer that changes the protocol would never settle the promise.
      .on("upgrade", ({ statusCode }, socket) => {
        socket.destroy();
        reject(new Error(`HTTP ${statusCode}`));
      })
      .on("close", () => reject(new Error("the connection closed without an answer")))
      .on("error", (err) => reject(err.name === "AbortError" ? new Error(`no answer in ${REQUEST_TIMEOUT_MS / 1000} seconds`) : err))
      .end();
  });
}

async function body(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_HTML_BYTES) throw new Error(`larger than ${MAX_HTML_BYTES / 1024 / 1024} MiB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const NOT_PUBLIC_IPV4 = blockList("ipv4", ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"]);
const GLOBAL_IPV6 = blockList("ipv6", ["2000::/3"]);
// Within it: protocols and benchmarks, documentation, and a way to reach an IPv4 address.
const NOT_PUBLIC_IPV6 = blockList("ipv6", ["2001::/23", "2001:db8::/32", "3fff::/20", "2002::/16"]);

function blockList(family: "ipv4" | "ipv6", subnets: ReadonlyArray<string>): BlockList {
  const blocked = new BlockList();
  for (const subnet of subnets) {
    const [net, prefix] = subnet.split("/") as [string, string];
    blocked.addSubnet(net, Number(prefix), family);
  }
  return blocked;
}

export function isPublic({ address: ip, family }: LookupAddress): boolean {
  return family === 4 ? !NOT_PUBLIC_IPV4.check(ip, "ipv4") : GLOBAL_IPV6.check(ip, "ipv6") && !NOT_PUBLIC_IPV6.check(ip, "ipv6");
}

type LookupCallback = (err: Error | null, addresses: LookupAddress[] | string, family?: number) => void;

/** Resolves a name for each connection, so what's checked is what's connected to, whatever the name resolved to before. */
export function lookupPublic(hostname: string, options: LookupOptions, callback: LookupCallback): void {
  dnsLookup(hostname, { ...options, all: true }, (err, found) => {
    const [first, ...others] = err === null ? found.filter(isPublic) : [];
    if (err !== null) callback(err, []);
    else if (first === undefined) callback(new Error(`${hostname} isn't at a public address`), []);
    else if (options.all === true) callback(null, [first, ...others]);
    else callback(null, first.address, first.family);
  });
}

/** Where `href` leads from `from`, without what rarely changes the page. */
function address(href: string, from: URL): URL | undefined {
  const url = destination(href, from);
  return url === undefined ? undefined : withoutQuery(url);
}

/** Where `href` leads from `from`, without credentials: a request would send them. A redirect can need its query. */
function destination(href: string, from: URL): URL | undefined {
  if (!URL.canParse(href, from.href)) return undefined;
  const url = withoutCredentials(new URL(href, from.href));
  url.hash = "";
  return url;
}

function withoutQuery(url: URL): URL {
  const clean = new URL(url);
  clean.search = "";
  return clean;
}

function withoutCredentials(url: URL): URL {
  const clean = new URL(url);
  clean.username = "";
  clean.password = "";
  return clean;
}

/** Where highlighters put them: Pygments, Rouge, Chroma and highlight.js. */
const LINE_NUMBERS = "pre .linenos, pre .lineno, pre .ln, pre .lnt, td.linenos, td.gutter, td.rouge-gutter, .hljs-ln-numbers";

const SHOWN = ":not([hidden]):not([hidden] *)";

/** `problem`: why its text can't be relied on, though its links can be followed. */
export function readHtml(html: string, url: URL): { text: string; links: Iterable<URL>; problem?: string } {
  const document = createDocument(html);
  const base = address(document.querySelector("base[href]")?.getAttribute("href") ?? "", url) ?? url;
  if (base.href.length > MAX_ADDRESS_LENGTH) throw new Error("its base address is too long");
  const hrefs = [...document.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")!);
  // A page can have several, such as one for each version, and hide all but one.
  const content = document.querySelector<HTMLElement>(`main${SHOWN}`) ?? document.querySelector<HTMLElement>(`[role=main]${SHOWN}`) ?? document.body;
  for (const element of content.querySelectorAll("script, style, template, svg, " + LINE_NUMBERS)) element.remove();
  // One with the labels of tabs outside it is needed until they're moved. Any other goes first, with its own tabs.
  for (const nav of Array.from(content.querySelectorAll("nav"))) {
    if (nav.querySelector("[role=tabpanel]") !== null || (!nav.matches("[role=tablist]") && nav.querySelector("[role=tablist]") === null)) nav.remove();
  }
  const told = labelTabs(content);
  for (const element of content.querySelectorAll("nav, button")) element.remove();
  removeCredentials(content, base);
  for (const lineBreak of content.querySelectorAll("pre br")) lineBreak.replaceWith("\n");
  return { text: toMarkdown().turndown(content).trim(), links: resolved(hrefs, base), ...(told ? {} : { problem: "it has tabs, and which label is whose can't be told" }) };
}

/** From the addresses that the page's Markdown would keep. */
function removeCredentials(content: Element, base: URL): void {
  for (const [selector, attribute] of [["a[href]", "href"], ["img[src]", "src"]] as const) {
    for (const element of content.querySelectorAll(selector)) {
      const url = URL.parse(element.getAttribute(attribute)!, base.href);
      // An address that doesn't parse, such as one with a bad port, can still have credentials: only its text stays.
      if (url === null) element.replaceWith(attribute === "src" ? element.getAttribute("alt") ?? "" : element.textContent ?? "");
      else if (url.username !== "" || url.password !== "") element.setAttribute(attribute, withoutCredentials(url).href);
    }
  }
}

// One at a time: all of them at once could be far larger than the page.
function* resolved(hrefs: ReadonlyArray<string>, base: URL): Iterable<URL> {
  for (const href of hrefs) {
    const url = address(href, base);
    if (url !== undefined) yield url;
  }
}

function toMarkdown(): TurndownService {
  const service = new TurndownService({ headingStyle: "atx" });
  // The agent quotes the page, so the text has to be the page's.
  service.escape = (text) => text;
  service.addRule("code block", { filter: "pre", replacement: (_, node) => `\n\n${fenced(node.textContent!.replace(/\n$/, ""))}\n\n` });
  // The default rule also starts a line after U+2028 and U+2029, which Markdown doesn't: its mark would be part of the text.
  service.addRule("quote", { filter: "blockquote", replacement: (text) => `\n\n> ${text.replace(/^\n+/, "").replace(/(?<!\n)\n+$/, "").replaceAll("\n", "\n> ")}\n\n` });
  // Some themes lay out code blocks in tables.
  service.addRule("table cell", { filter: (node) => ["TD", "TH"].includes(node.nodeName) && node.querySelector("pre") === null, replacement: (text) => `${text.trim().replace(/\s+/g, " ")} | ` });
  service.addRule("table row", { filter: (node) => node.nodeName === "TR" && node.querySelector("pre") === null, replacement: (text) => `\n${text.trim()}\n` });
  return service;
}
