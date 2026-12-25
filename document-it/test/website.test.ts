import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { PageWriter } from "../src/pages.ts";
import { gatherWebsite, isPublic, type Limits, lookupPublic, readHtml } from "../src/website.ts";
import { writeExport } from "../src/write-export.ts";
import { filesIn, tempDir } from "./fixtures.ts";

const SITE = "https://widget.example";
const page = (body: string) => ({ headers: { "content-type": "text/html; charset=utf-8" }, body });
const redirect = (location: string) => ({ status: 302, headers: { location }, body: "" });

interface Answer { readonly status?: number; readonly headers: Record<string, string>; readonly body: string | Buffer; readonly delayMs?: number }

/** Serves `answers` as if they were at SITE, and exports the site. */
async function copy(answers: Readonly<Record<string, Answer>>, { url = `${SITE}/docs/`, ...limits }: Partial<Limits> & { url?: string } = {}) {
  const requests: Array<{ path: string; headers: object }> = [];
  const listener: RequestListener = (req, res) => {
    requests.push({ path: req.url!, headers: req.headers });
    const { status = 200, headers, body, delayMs = 0 } = answers[req.url!] ?? { status: 404, headers: {}, body: "" };
    setTimeout(() => res.writeHead(status, headers).end(body), delayMs);
  };
  const server = createServer(listener).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  onTestFinished(() => void server.close());
  const request = ((to: URL, { headers, signal }: { headers: object; signal: AbortSignal }, answer: () => void) =>
    httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: to.pathname + to.search, headers: { ...headers }, signal }, answer)) as unknown as Limits["request"];
  const directory = join(tempDir(), "site");
  const record = await writeExport(url, directory, gatherWebsite({ request, ...limits }));
  const files = Object.fromEntries(filesIn(directory).filter((file) => file !== "document-it.json").map((file) => [file, readFileSync(join(directory, file), "utf8")]));
  return { record, files, pages: record.pages.map(({ file }) => file), skipped: record.skipped.map(({ page: skipped, reason }) => `${skipped}: ${reason}`), requests };
}

describe("gatherWebsite", () => {
  it("copies every page that links lead to under the url, each once", async () => {
    const { record, pages, skipped, files, requests } = await copy({
      "/docs/": page('<nav><a href="setup.html#a">Setup</a><a href="/docs/setup.html?theme=dark">Setup</a></nav><main><h1>Widget</h1></main><a href="api/">API</a>'),
      "/docs/setup.html": page('<h1>Setup</h1><a href="index.html">Home</a>'),
      "/docs/api/": page("<h1>API</h1>"),
    });
    expect(files).toEqual({ "index.txt": "# Widget", "setup.html.txt": "# Setup\n\n[Home](index.html)", "api/index.txt": "# API" });
    expect(pages).toEqual(["index.txt", "setup.html.txt", "api/index.txt"]);
    expect(record.source).toBe(`${SITE}/docs/`);
    expect(record.pages[2]).toEqual({ file: "api/index.txt", address: `${SITE}/docs/api/` });
    expect(skipped).toEqual([]);
    expect(requests.map(({ path }) => path)).toEqual(["/docs/", "/docs/setup.html", "/docs/api/"]);
  });

  it("sends nothing about the user, and no cookies back", async () => {
    const { requests } = await copy({ "/docs/": { ...page('Hi <a href="a">a</a>'), headers: { "content-type": "text/html", "set-cookie": "id=1" } }, "/docs/a": page("A") });
    expect(Object.keys(requests[1]!.headers).toSorted()).toEqual(["accept", "connection", "host", "user-agent"]);
    expect(requests[1]!.headers).toMatchObject({ "user-agent": "document-it" });
  });

  it("doesn't follow links out of the url", async () => {
    const { requests } = await copy({ "/docs/": page('Hi <a href="/blog/">b</a><a href="/docs-old/">o</a><a href="../x">x</a><a href="%2e%2e/x">x</a><a href="http://widget.example/docs/a">h</a><a href="https://other.example/docs/">e</a><a href="mailto:a@example.com">m</a>') });
    expect(requests.map(({ path }) => path)).toEqual(["/docs/"]);
  });

  it("follows a redirect only to somewhere under the url", async () => {
    const { pages, skipped, requests } = await copy({
      "/docs/": page('Hi <a href="old">old</a><a href="login">login</a><a href="away">away</a><a href="loop">loop</a>'),
      "/docs/old": redirect("/docs/new"),
      "/docs/new": page("New"),
      "/docs/login": redirect("/login"),
      "/docs/away": redirect("https://169.254.169.254/latest/"),
      "/docs/loop": redirect("loop"),
    });
    expect(pages).toEqual(["index.txt", "new.txt"]);
    expect(skipped).toEqual([
      `${SITE}/docs/login: it redirects to /login, outside the site's url`,
      `${SITE}/docs/away: it redirects to https://169.254.169.254/latest/, outside the site's url`,
      `${SITE}/docs/loop: more than 5 redirects`,
    ]);
    expect(requests.map(({ path }) => path)).not.toContain("/login");
  });

  it("copies a page once when a link leaves out its last slash or adds index", async () => {
    const { pages, skipped } = await copy({ "/docs/": page('Hi <a href="/docs">a</a><a href="index">b</a>'), "/docs": page("Hi"), "/docs/index": page("Hi") });
    expect(pages).toEqual(["index.txt"]);
    expect(skipped).toEqual([]);
  });

  it("says why a page couldn't be read", async () => {
    const { pages, skipped } = await copy({
      "/docs/": page('Hi <a href="gone">g</a><a href="app">a</a><a href="big">b</a><a href="latin">l</a><a href="logo.png">p</a><a href="long">t</a>'),
      "/docs/app": page('<div id="app"></div><script>render()</script>'),
      "/docs/big": page("a".repeat(5 * 1024 * 1024 + 1)),
      "/docs/long": page("a".repeat(1024 * 1024 + 1)),
      "/docs/latin": { headers: { "content-type": "text/html" }, body: Buffer.from("caf\xe9", "latin1") },
      "/docs/logo.png": { headers: { "content-type": "image/png" }, body: "x" },
    });
    expect(pages).toEqual(["index.txt"]);
    expect(skipped).toEqual([
      `${SITE}/docs/gone: HTTP 404`,
      `${SITE}/docs/app: it has no text; it may need JavaScript to show it`,
      `${SITE}/docs/big: larger than 5 MiB`,
      expect.stringMatching(/^https:\/\/widget\.example\/docs\/latin: .*utf-8/),
      `${SITE}/docs/logo.png: not an HTML page (image/png)`,
      `${SITE}/docs/long: larger than 1 MiB`,
    ]);
  });

  it("says how many links it left when it runs out of time", async () => {
    const { skipped } = await copy({ "/docs/": { ...page('Hi <a href="a">a</a><a href="b">b</a>'), delayMs: 700 } }, { siteTimeoutMs: 600 });
    expect(skipped).toEqual([`2 more links under ${SITE}/docs/: not reached in 0.01 minutes`]);
  });

  it("stops asking at the most pages an export can have, and says how many links it left", async () => {
    const links = Array.from({ length: 502 }, (_, i) => String(i));
    const answers = Object.fromEntries(links.map((link) => [`/docs/${link}`, page("x")]));
    const { pages, skipped, requests } = await copy({ ...answers, "/docs/": page(links.map((link) => `<a href="${link}">x</a>`).join("")) });
    expect(pages).toHaveLength(500);
    expect(requests).toHaveLength(500);
    expect(skipped).toEqual([`3 more links under ${SITE}/docs/: beyond the first 500 pages`]);
  });

  it("gives a page a path inside the export whatever slashes its address has", async () => {
    const { pages } = await copy({ "/docs/": page('Hi <a href="/docs//a//b/">b</a>'), "/docs//a//b/": page("B") });
    expect(pages).toEqual(["index.txt", "a/b/index.txt"]);
  });

  it.each(["http://widget.example/", "https://me:token@widget.example/", "https://widget.example/?v=1", "https://widget.example/#a", "https://127.0.0.1/", "https://0x7f.1/", "https://[::1]/", "widget.example"])("doesn't take %s as a site, nor repeats it", async (url) => {
    const failure = await copy({}, { url }).then(() => "", (err: Error) => err.message);
    expect(failure).toContain("must be like https://docs.example.com/guide/");
    expect(failure).not.toContain("token");
  });

  it.each([
    ["isn't there", {}, "HTTP 404"],
    ["is elsewhere", { "/docs/": redirect("https://www.widget.example/docs/") }, "it redirects to https://www.widget.example/docs/, outside the site's url"],
    ["isn't HTML", { "/docs/": { headers: { "content-type": "application/pdf" }, body: "x" } }, "not an HTML page"],
  ])("fails when the site %s", async (_, answers, error) => {
    await expect(copy(answers)).rejects.toThrow(error);
  });

  it("fails, and doesn't take a page as skipped, when the export can't be written", async () => {
    vi.spyOn(PageWriter.prototype, "add").mockRejectedValue(new Error("ENOSPC"));
    onTestFinished(() => void vi.restoreAllMocks());
    await expect(copy({ "/docs/": page("Hi") })).rejects.toThrow(/^ENOSPC$/);
  });

  it("doesn't connect to an address that isn't public", async () => {
    await expect(writeExport("https://localhost/", join(tempDir(), "site"), gatherWebsite())).rejects.toThrow("localhost isn't at a public address");
  });
});

it.each(["8.8.8.8", "172.15.0.1", "172.32.0.1", "2606:4700::1111"])("takes %s as public", (address) => {
  expect(isPublic({ address, family: address.includes(":") ? 6 : 4 })).toBe(true);
});

it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1"])("doesn't take %s as public", (address) => {
  expect(isPublic({ address, family: address.includes(":") ? 6 : 4 })).toBe(false);
});

it("refuses a private address whether it's asked for one or for all", async () => {
  for (const all of [true, false]) {
    const err = await new Promise((done) => lookupPublic("localhost", { all }, done));
    expect(err).toMatchObject({ message: "localhost isn't at a public address" });
  }
});

describe("readHtml", () => {
  const read = (html: string) => readHtml(html, new URL(`${SITE}/docs/`));

  it("keeps the words, headings, lists and tables as they are, without the page's menus", () => {
    const html = "<body><nav>Menu</nav><main><h2>Options <button>Copy</button></h2><p>Set <code>MAX_SIZE</code> to *.log</p><ul><li>a_b</li></ul><table><tr><th>Name</th><th>Default</th></tr><tr><td><code>port</code></td><td>80\n80</td></tr></table><script>x()</script></main><footer>Bye</footer></body>";
    const { text } = read(html);
    expect(text).toContain("## Options");
    expect(text).toContain("Set `MAX_SIZE` to *.log");
    expect(text).toContain("a_b");
    expect(text).toMatch(/^Name \| Default \|$/m);
    expect(text).toMatch(/^`port` \| 80 80 \|$/m);
    expect(text).not.toMatch(/Menu|Copy|x\(\)|Bye/);
  });

  it.each([
    ["with highlighting", '<div class="highlight"><pre><span>if</span> a:\n    b()\n</pre></div>'],
    ["with a line break per line", "<pre><code><span>if a:<br></span><span>    b()<br></span></code></pre>"],
    ["with line numbers in a table", "<table><tr><td><pre>1\n2</pre></td><td><pre>if a:\n    b()</pre></td></tr></table>"],
  ])("keeps a code block %s", (_, html) => {
    expect(read(html).text).toContain("```text\nif a:\n    b()\n```");
  });

  it("resolves links from the page's base", () => {
    expect(read('<base href="/docs/v2/"><a href="a">a</a><a href="http://[">bad</a>').links.map(String)).toEqual([`${SITE}/docs/v2/a`]);
  });
});
