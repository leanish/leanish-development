/** Brings the pages of a public website, as text. */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import type { IncomingMessage } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { MIMEType } from "node:util";

import { createDocument } from "@mixmark-io/domino";
import TurndownService from "turndown";

import type { Page } from "./pages.ts";
import { fenced } from "./report.ts";
import type { Gather } from "./write-export.ts";

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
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
    if (!isSiteAddress(source)) throw new Error("the site's address must be like https://docs.example.com/guide/, with a name and not a number, and without credentials, ? or #");
    const start = new URL(source);
    const scope = start.pathname.replace(/\/$/, "");
    const inScope = (link: URL): boolean => link.origin === start.origin && (link.pathname === scope || link.pathname.startsWith(`${scope}/`));
    const agent = new Agent({ keepAlive: true });
    const deadline = Date.now() + siteTimeoutMs;
    const files = new Set<string>();
    const seen = new Set([start.href]);
    const queue = [start];
    try {
      while (queue.length > 0 && !pages.full && Date.now() < deadline) {
        const link = queue.shift()!;
        let ready: { page: Page; content: Buffer };
        try {
          const page = await fetchPage(link, { inScope, agent, request });
          const file = fileOf(page.url.pathname.slice(scope.length));
          // Two addresses can lead to one page.
          if ((page.url.href !== link.href && seen.has(page.url.href)) || files.has(file)) continue;
          seen.add(page.url.href);
          files.add(file);
          const { text, links } = readHtml(page.html, page.url);
          for (const next of links) {
            if (!inScope(next) || seen.has(next.href)) continue;
            seen.add(next.href);
            queue.push(next);
          }
          if (text === "") throw new Error("it has no text; it may need JavaScript to show it");
          ready = { page: { file, address: page.url.href }, content: Buffer.from(text) };
        } catch (err) {
          pages.skip(link.href, (err as Error).message);
          continue;
        }
        // Not in the `try`: a full disk isn't a page's problem, and has to stop the export.
        await pages.add(ready.page, ready.content.length, () => ready.content);
      }
    } finally {
      agent.destroy();
    }
    if (queue.length > 0) pages.skip(`${queue.length} more links under ${source}`, pages.full ? `beyond the first ${pages.written.length} pages` : `not reached in ${siteTimeoutMs / 60_000} minutes`);
    return {};
  };
}

function isSiteAddress(text: string): boolean {
  const url = URL.parse(text);
  // An address in place of a name wouldn't go through the check that it's public.
  return url?.protocol === "https:" && url.username === "" && url.password === "" && !/[?#]/.test(text) && isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0;
}

/** A text file for the page at `path`, which starts with `/` unless it's empty. */
function fileOf(path: string): string {
  return `${path.replace(/\/+/g, "/").slice(1).replace(/(^|\/)$/, "$1index")}.txt`;
}

interface FetchOptions extends Pick<Limits, "request"> {
  readonly inScope: (url: URL) => boolean;
  readonly agent: Agent;
}

/** The page at `url`, or where its redirects lead. */
async function fetchPage(url: URL, options: FetchOptions): Promise<{ url: URL; html: string }> {
  let current = url;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await get(current, options);
    try {
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location !== undefined) {
        const target = address(headers.location, current);
        if (target === undefined || !options.inScope(target)) throw new Error(`it redirects to ${headers.location}, outside the site's url`);
        current = target;
        continue;
      }
      if (statusCode !== 200) throw new Error(`HTTP ${statusCode}`);
      const { essence, params } = new MIMEType(headers["content-type"] ?? "application/octet-stream");
      if (!["text/html", "application/xhtml+xml"].includes(essence)) throw new Error(`not an HTML page (${essence})`);
      return { url: current, html: new TextDecoder(params.get("charset") ?? "utf-8", { fatal: true }).decode(await body(response)) };
    } finally {
      response.destroy();
    }
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}

function get(url: URL, { agent, request }: FetchOptions): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    request(url, { agent, lookup: lookupPublic, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { "user-agent": "document-it", accept: "text/html" } }, resolve)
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

const NOT_PUBLIC_IPV4 = blockList("ipv4", ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"]);
const GLOBAL_IPV6 = blockList("ipv6", ["2000::/3"]);
// Within it: documentation, and two ways to reach an IPv4 address.
const NOT_PUBLIC_IPV6 = blockList("ipv6", ["2001:db8::/32", "2001::/32", "2002::/16"]);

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

/** Where `href` leads from `from`, without what doesn't change the page. */
function address(href: string, from: URL): URL | undefined {
  if (!URL.canParse(href, from.href)) return undefined;
  const url = new URL(href, from.href);
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/index\.html?$/, "/");
  return url;
}

export function readHtml(html: string, url: URL): { text: string; links: ReadonlyArray<URL> } {
  const document = createDocument(html);
  const base = address(document.querySelector("base[href]")?.getAttribute("href") ?? "", url) ?? url;
  const links = [...document.querySelectorAll("a[href]")].flatMap((link) => address(link.getAttribute("href")!, base) ?? []);
  const content = document.querySelector("main") ?? document.querySelector("[role=main]") ?? document.body;
  for (const element of content.querySelectorAll("script, style, template, nav, svg, button")) element.remove();
  for (const lineBreak of content.querySelectorAll("pre br")) lineBreak.replaceWith("\n");
  return { text: toMarkdown().turndown(content).trim(), links };
}

function toMarkdown(): TurndownService {
  const service = new TurndownService({ headingStyle: "atx" });
  // The agent quotes the page, so the text has to be the page's.
  service.escape = (text) => text;
  service.addRule("code block", { filter: "pre", replacement: (_, node) => `\n\n${fenced(node.textContent!.replace(/\n$/, ""))}\n\n` });
  // Some themes lay out code blocks in tables.
  service.addRule("table cell", { filter: (node) => ["TD", "TH"].includes(node.nodeName) && node.querySelector("pre") === null, replacement: (text) => `${text.trim().replace(/\s+/g, " ")} | ` });
  service.addRule("table row", { filter: (node) => node.nodeName === "TR" && node.querySelector("pre") === null, replacement: (text) => `\n${text.trim()}\n` });
  return service;
}
