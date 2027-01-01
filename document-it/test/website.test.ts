import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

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
async function copy(answers: Readonly<Record<string, Answer>>, { url = `${SITE}/docs/`, onRequest, ...limits }: Partial<Limits> & { url?: string; onRequest?: (to: URL) => void } = {}) {
  const requests: Array<{ path: string; headers: object }> = [];
  const listener: RequestListener = (req, res) => {
    requests.push({ path: req.url!, headers: req.headers });
    const { status = 200, headers, body, delayMs = 0 } = answers[req.url!] ?? { status: 404, headers: {}, body: "" };
    setTimeout(() => res.writeHead(status, headers).end(body), delayMs);
  };
  const server = createServer(listener).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  onTestFinished(() => void server.close());
  const request = ((to: URL, { headers, signal }: { headers: object; signal: AbortSignal }, answer: () => void) => {
    onRequest?.(to);
    return httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: to.pathname + to.search, headers: { ...headers }, signal }, answer);
  }) as unknown as Limits["request"];
  const directory = join(tempDir(), "site");
  const record = await writeExport(url, directory, gatherWebsite({ request, ...limits }));
  const files = Object.fromEntries(filesIn(directory).filter((file) => file !== "document-it.json").map((file) => [file, readFileSync(join(directory, file), "utf8")]));
  return { record, files, pages: record.pages.map(({ file }) => file), skipped: record.skipped.map(({ page: skipped, reason }) => `${skipped}: ${reason}`), requests };
}

describe("gatherWebsite", () => {
  it("copies every page that links lead to under the url, each once", async () => {
    const { record, pages, skipped, files, requests } = await copy({
      "/docs/": page('<nav><a href="setup.html#a">Setup</a><a href="/docs/setup.html?theme=dark">Setup</a></nav><main><h1>Widget</h1></main><a href="api/">API</a>'),
      "/docs/setup.html": page('<h1>Setup</h1><a href="./">Home</a>'),
      "/docs/api/": page("<h1>API</h1>"),
    });
    expect(files).toEqual({ "index.txt": "# Widget", "setup.html.txt": "# Setup\n\n[Home](./)", "api/index.txt": "# API" });
    expect(pages).toEqual(["index.txt", "setup.html.txt", "api/index.txt"]);
    expect(record.source).toBe(`${SITE}/docs/`);
    expect(record.pages[2]).toEqual({ file: "api/index.txt", address: `${SITE}/docs/api/` });
    expect(skipped).toEqual([]);
    expect(requests.map(({ path }) => path)).toEqual(["/docs/", "/docs/setup.html", "/docs/api/"]);
  });

  it("sends nothing about the user, and no cookies back", async () => {
    const { requests } = await copy({ "/docs/": { ...page('Hi <a href="a">a</a>'), headers: { "content-type": "text/html", "set-cookie": "id=1" } }, "/docs/a": page("A") });
    expect(Object.keys(requests[1]!.headers).toSorted()).toEqual(["accept", "accept-encoding", "connection", "host", "user-agent"]);
    expect(requests[1]!.headers).toMatchObject({ "accept-encoding": "identity", "user-agent": "document-it" });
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
      `${SITE}/docs/login: it redirects to ${SITE}/login, outside the site's url`,
      `${SITE}/docs/away: it redirects to https://169.254.169.254/latest/, outside the site's url`,
      `${SITE}/docs/loop: more than 5 redirects`,
    ]);
    expect(requests.map(({ path }) => path)).not.toContain("/login");
  });

  it("leaves out the credentials of a link or a redirect, and goes on", async () => {
    const asked: string[] = [];
    const { record, files, pages, skipped } = await copy({
      "/docs/": page('<main>Hi <a href="https://user:hunter2@widget.example/docs/a">a</a> <a href="//user:hunter2@widget.example/docs/gone">g</a> <a href="r">r</a> <a href="out">o</a> <a href="bad">b</a><img src="https://user:hunter2@widget.example/i.png"></main>'),
      "/docs/a": page("A"),
      "/docs/r": redirect("https://user:hunter2@widget.example/docs/b"),
      "/docs/b": page("B"),
      "/docs/out": redirect("https://user:hunter2@other.example/"),
      "/docs/bad": redirect("https://user:hunter2@["),
    }, { onRequest: (to) => asked.push(to.href) });
    expect(pages).toEqual(["index.txt", "a.txt", "b.txt"]);
    expect(files["index.txt"]).toContain(`[a](${SITE}/docs/a)`);
    expect(skipped).toEqual([
      `${SITE}/docs/gone: HTTP 404`,
      `${SITE}/docs/out: it redirects to https://other.example/, outside the site's url`,
      `${SITE}/docs/bad: it redirects to an address that can't be read`,
    ]);
    expect(JSON.stringify([asked, record, files])).not.toMatch(/user|hunter2/);
  });

  it("copies a page once when a link leaves out its last slash or adds index", async () => {
    const home = page('<nav><a href="/docs">a</a><a href="index">b</a><a href="index.html">c</a></nav>Hi');
    const { pages, skipped } = await copy({ "/docs/": home, "/docs": home, "/docs/index": page("Other"), "/docs/index.html": home });
    expect(pages).toEqual(["index.txt"]);
    expect(skipped).toEqual([`${SITE}/docs/index: its name clashes with another page's on this disk`]);
  });

  it("follows a redirect to the site's index.html", async () => {
    const { record } = await copy({ "/docs/": redirect("/docs/index.html"), "/docs/index.html": page("Hi") });
    expect(record.pages).toEqual([{ file: "index.txt", address: `${SITE}/docs/index.html` }]);
  });

  it("keeps a redirect's query, which can be what ends it, but not in the page's address", async () => {
    const { record, skipped, requests } = await copy({ "/docs/": redirect("?lang=en"), "/docs/?lang=en": page('Hi <a href="login">l</a>'), "/docs/login": redirect("/login?token=secret") });
    expect(record.pages).toEqual([{ file: "index.txt", address: `${SITE}/docs/` }]);
    expect(requests.map(({ path }) => path)).toEqual(["/docs/", "/docs/?lang=en", "/docs/login"]);
    expect(skipped).toEqual([`${SITE}/docs/login: it redirects to ${SITE}/login, outside the site's url`]);
  });

  it("copies every page that redirects give the same address but another query, each at its own link", async () => {
    const { record, skipped } = await copy({
      "/docs/": page('Hi <a href="stable">s</a><a href="next">n</a><a href="view">v</a>'),
      "/docs/stable": redirect("view?version=1"),
      "/docs/next": redirect("view?version=2"),
      "/docs/view?version=1": page('One <a href="more">m</a>'),
      "/docs/view?version=2": page("Two"),
      "/docs/view": page("Latest"),
      "/docs/more": page("More"),
    });
    expect(record.pages).toEqual(["index", "stable", "next", "view", "more"].map((name) => ({ file: `${name}.txt`, address: `${SITE}/docs/${name === "index" ? "" : name}` })));
    expect(skipped).toEqual([]);
  });

  it("asks for a page once when a redirect got there first", async () => {
    const { pages, skipped, requests } = await copy({ "/docs/": page('Hi <a href="old">o</a><a href="new">n</a><a href="older">o</a>'), "/docs/old": redirect("new"), "/docs/older": redirect("new"), "/docs/new": page("New") });
    expect(pages).toEqual(["index.txt", "new.txt"]);
    expect(skipped).toEqual([]);
    expect(requests.map(({ path }) => path)).toEqual(["/docs/", "/docs/old", "/docs/new", "/docs/older", "/docs/new"]);
  });

  it("doesn't ask for a path that a server could take for one outside the url", async () => {
    const { skipped, requests } = await copy({ "/docs/": page('Hi <a href="..%2Fadmin">a</a><a href="..%5cadmin">b</a><a href="%252e%252e/admin">c</a><a href="d">d</a>'), "/docs/d": redirect("/docs/..%2fadmin") });
    expect(requests.map(({ path }) => path)).toEqual(["/docs/", "/docs/d"]);
    expect(skipped).toEqual(["..%2Fadmin", "..%5cadmin", "%252e%252e/admin", "d"].map((path) => `${SITE}/docs/${path}: its path has an encoded /, \\ or %, which could lead outside the site's url`));
  });

  it("counts the links that are too many or too long to follow", async () => {
    const links = Array.from({ length: 5001 }, (_, i) => `<a href="${i}">x</a>`).join("");
    const { skipped } = await copy({ "/docs/": page(`<a href="${"a".repeat(3000)}">x</a>${links}`) }, { siteTimeoutMs: 300 });
    expect(skipped.at(-1)).toBe(`2 link occurrences under ${SITE}/docs/: too many or too long to follow`);
  });

  it("doesn't resolve links from a base that is too long", async () => {
    const { skipped } = await copy({ "/docs/": page('Hi <a href="a">a</a>'), "/docs/a": page(`<base href="/docs/${"b".repeat(3000)}/">A<a href="c">c</a>`) });
    expect(skipped).toEqual([`${SITE}/docs/a: its base address is too long`]);
  });

  it("says why a page couldn't be read", async () => {
    const { pages, skipped } = await copy({
      "/docs/": page('Hi <a href="gone">g</a><a href="app">a</a><a href="big">b</a><a href="latin">l</a><a href="logo.png">p</a><a href="long">t</a><a href="zip">z</a><a href="plain">i</a>'),
      "/docs/app": page('<div id="app"></div><script>render()</script>'),
      "/docs/big": page("a".repeat(5 * 1024 * 1024 + 1)),
      "/docs/long": page("a".repeat(1024 * 1024 + 1)),
      "/docs/latin": { headers: { "content-type": "text/html" }, body: Buffer.from("caf\xe9", "latin1") },
      "/docs/logo.png": { headers: { "content-type": "image/png" }, body: "x" },
      "/docs/zip": { headers: { "content-type": "text/html", "content-encoding": "gzip" }, body: gzipSync("Zip") },
      "/docs/plain": { headers: { "content-type": "text/html", "content-encoding": "identity" }, body: "Plain" },
    });
    expect(pages).toEqual(["index.txt", "plain.txt"]);
    expect(skipped).toEqual([
      `${SITE}/docs/gone: HTTP 404`,
      `${SITE}/docs/app: it has no text; it may need JavaScript to show it`,
      `${SITE}/docs/big: larger than 5 MiB`,
      expect.stringMatching(/^https:\/\/widget\.example\/docs\/latin: .*utf-8/),
      `${SITE}/docs/logo.png: not an HTML page (image/png)`,
      `${SITE}/docs/long: larger than 1 MiB`,
      `${SITE}/docs/zip: it comes compressed (gzip), though it was asked not to`,
    ]);
  });

  it("skips a page whose tabs it can't tell apart, and still follows its links", async () => {
    const { files, skipped } = await copy({
      "/docs/": page('<main><div role="tabpanel">npm install widget <a href="setup">Setup</a></div><div role="tabpanel">yarn add widget</div></main>'),
      "/docs/setup": page("Setup"),
    });
    expect(files).toEqual({ "setup.txt": "Setup" });
    expect(skipped).toEqual([`${SITE}/docs/: it has tabs, and which label is whose can't be told`]);
  });

  it("says how many links it left when it runs out of time", async () => {
    const { skipped } = await copy({ "/docs/": page('Hi <a href="a">a</a><a href="b">b</a>'), "/docs/a": { ...page("A"), delayMs: 900 } }, { siteTimeoutMs: 600 });
    expect(skipped).toEqual([`2 more links under ${SITE}/docs/: not reached in 0.01 minutes`]);
  });

  it.each([
    ["page", 'Hi <a href="a">a</a>', `1 more links under ${SITE}/docs/: not reached in 5 minutes`],
    ["redirect", undefined, "no pages that can be read"],
  ])("starts no %s after its time, even if the timer couldn't fire", async (_, html, message) => {
    let late = false;
    vi.spyOn(performance, "now").mockImplementation(() => (late ? 1e9 : 0));
    onTestFinished(() => void vi.restoreAllMocks());
    const paths: string[] = [];
    const answers = {
      get "/docs/"() {
        late = true;
        return html === undefined ? redirect("a") : page(html);
      },
      get "/docs/a"() {
        paths.push("/docs/a");
        return page("A");
      },
    };
    const said = await copy(answers).then(({ skipped }) => skipped.join(), (err: Error) => err.message);
    expect(said).toContain(message);
    expect(paths).toEqual([]);
  });

  it("goes on when a page answers with another protocol", async () => {
    const { skipped } = await copy({ "/docs/": page('Hi <a href="a">a</a>'), "/docs/a": { status: 101, headers: { connection: "upgrade", upgrade: "websocket" }, body: "" } });
    expect(skipped).toEqual([`${SITE}/docs/a: HTTP 101`]);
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

  it.each(["http://widget.example/", "https://me:token@widget.example/", "https://widget.example/?v=1", "https://widget.example/#a", "https://widget.example/a%2Fb/", "https://127.0.0.1/", "https://0x7f.1/", "https://[::1]/", "widget.example"])("doesn't take %s as a site, nor repeats it", async (url) => {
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

it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "192.88.99.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "2001:2::1", "3fff::1"])("doesn't take %s as public", (address) => {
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
    ["with line numbers in it", '<pre><span class="linenos">1</span><span class="hljs">if a:</span>\n<span class="ln">2</span>    b()</pre>'],
    ["with line numbers in a table", "<table><tr><td><pre>1\n2</pre></td><td><pre>if a:\n    b()</pre></td></tr></table>"],
  ])("keeps a code block %s", (_, html) => {
    expect(read(html).text).toContain("```text\nif a:\n    b()\n```");
  });

  it("leaves out line numbers that are marked as such", () => {
    expect(read('<table><tr><td class="rouge-gutter gl"><pre class="lineno">1\n2</pre></td><td><pre>a</pre></td></tr></table>').text).toBe("```text\na\n```");
  });

  it.each([
    ["main", '<main hidden>Old</main><div hidden><main>Older</main></div><main>Current</main>'],
    ["role=main", '<div role="main" hidden>Old</div><div role="main">Current</div>'],
    ["both", '<main hidden>Old</main><div role="main">Current</div>'],
  ])("reads the main content that shows, not one the page hides (%s)", (_, html) => {
    expect(read(html).text).toBe("Current");
  });

  it("reads the whole page when its only main content is hidden", () => {
    expect(read("<main hidden>Later</main><p>Now</p>").text).toMatch(/Later\s+Now/);
  });

  it("keeps only the text of a link or an image whose address doesn't parse, since it can have credentials", () => {
    expect(read('<p><a href="https://user:hunter2@widget.example:port/">Guide</a> <img alt="Logo" src="https://user:hunter2@["> <a href="b">B</a></p>').text).toBe("Guide Logo [B](b)");
  });

  it("resolves links from the page's base", () => {
    expect([...read('<base href="/docs/v2/"><a href="a">a</a><a href="http://[">bad</a>').links].map(String)).toEqual([`${SITE}/docs/v2/a`]);
  });

  it("reads a page with more code marks than a call can take arguments", () => {
    expect(read(`<pre>${"` ".repeat(200_000)}</pre>`).text).toContain("```text");
  });
});
