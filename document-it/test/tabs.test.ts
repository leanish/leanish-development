// The markup of each generator is a page of its own site, cut down to its structure.
import { describe, expect, it } from "vitest";

import { readHtml } from "../src/website.ts";

const read = (html: string) => readHtml(`<main>${html}</main>`, new URL("https://widget.example/docs/"));
/** What each tab's panel should become: a quote under its label. */
const quoted = (...tabs: ReadonlyArray<readonly [label: string, text: string]>) =>
  tabs.map(([label, text]) => `**${label}**\n\n${text}`.replace(/^/gm, "> ")).join("\n\n");
const LABELLED = quoted(["npm", "npm install widget"], ["Yarn", "yarn add widget"]);

const NESTED = `<div class="tabs-container"><ul role="tablist"><li role="tab">macOS</li><li role="tab">Linux</li></ul><div>
  <div role="tabpanel"><div class="tabs-container"><ul role="tablist"><li role="tab">Intel</li><li role="tab">ARM</li></ul><div><div role="tabpanel">a</div><div role="tabpanel">b</div></div></div></div>
  <div role="tabpanel">c</div></div></div>`;

describe("a website's tabs", () => {
  it.each([
    ["Docusaurus", '<div class="theme-tabs-container tabList_Qoir"><ul role="tablist" class="tabs"><li role="tab" aria-selected="true">npm</li><li role="tab" aria-selected="false">Yarn</li></ul><div><div role="tabpanel">npm install widget</div><div role="tabpanel" hidden>yarn add widget</div></div></div>'],
    ["Docusaurus, its older class", '<div class="tabs-container"><ul role="tablist"><li role="tab">npm</li><li role="tab">Yarn</li></ul><div><div role="tabpanel">npm install widget</div><div role="tabpanel" hidden>yarn add widget</div></div></div>'],
    ["Starlight", '<starlight-tabs><div><ul role="tablist"><li role="presentation"><a role="tab" href="#p0" id="t0">npm</a></li><li role="presentation"><a role="tab" href="#p1" id="t1">Yarn</a></li></ul></div><div id="p0" aria-labelledby="t0" role="tabpanel">npm install widget</div><div id="p1" aria-labelledby="t1" role="tabpanel" hidden>yarn add widget</div></starlight-tabs>'],
    ["Sphinx Tabs", '<div><div role="tablist"><button role="tab" id="t0" aria-controls="p0">npm</button><button role="tab" id="t1" aria-controls="p1">Yarn</button></div><div role="tabpanel" id="p0">npm install widget</div><div role="tabpanel" id="p1">yarn add widget</div></div>'],
    ["Material for MkDocs", '<div class="tabbed-set tabbed-alternate"><input id="a" type="radio"><input id="b" type="radio"><div class="tabbed-labels"><label for="a">npm</label><label for="b">Yarn</label></div><div class="tabbed-content"><div class="tabbed-block">npm install widget</div><div class="tabbed-block">yarn add widget</div></div></div>'],
    ["roles that name panels in other containers", '<div><div><div role="tablist"><button role="tab" aria-controls="p0" id="t0">npm</button><button role="tab" aria-controls="p1" id="t1">Yarn</button></div><div role="tabpanel" id="p0">npm install widget</div></div><div role="tabpanel" id="p1">yarn add widget</div></div>'],
    ["Bootstrap", '<div><nav><div role="tablist"><button role="tab" id="t0" aria-controls="p0">npm</button><button role="tab" id="t1" aria-controls="p1">Yarn</button></div></nav><div><div role="tabpanel" id="p0">npm install widget</div><div role="tabpanel" id="p1">yarn add widget</div></div></div>'],
    ["VitePress", '<div class="vp-code-group"><div class="tabs"><input type="radio" id="a"><label for="a">npm</label><input type="radio" id="b"><label for="b">Yarn</label></div><div class="blocks"><div class="language-sh active">npm install widget</div><div class="language-sh">yarn add widget</div></div></div>'],
  ])("start with their label: %s", (_, html) => {
    expect(read(html)).toMatchObject({ text: LABELLED });
    expect(read(html)).not.toHaveProperty("problem");
  });

  it("start with their label above a code block, never in it", () => {
    const html = '<div><div role="tablist"><button role="tab" id="n">npm</button><button role="tab" id="y">Yarn</button></div><pre role="tabpanel" aria-labelledby="n">npm install widget</pre><pre role="tabpanel" aria-labelledby="y">yarn add widget</pre></div>';
    const { text, problem } = read(html);
    expect(problem).toBeUndefined();
    expect(text).toBe(quoted(["npm", "```text\nnpm install widget\n```"], ["Yarn", "```text\nyarn add widget\n```"]));
    expect(read(html.replaceAll("<pre role", "<code role").replaceAll("</pre>", "</code>").replace("<code", "<pre><code").replace(/<\/div>$/, "</pre></div>")).problem).toBeDefined();
  });

  it("take the name a screen reader says, when two look the same", () => {
    const html = '<div role="tablist"><button role="tab" aria-controls="p0" aria-label="Install on Linux">Install</button><button role="tab" aria-controls="p1" aria-label="Install on macOS">Install</button></div><div role="tabpanel" id="p0">a</div><div role="tabpanel" id="p1">b</div>';
    expect(read(html)).toMatchObject({ text: quoted(["Install on Linux", "a"], ["Install on macOS", "b"]) });
  });

  it.each([
    ["an icon's title", "<svg><title>Computer</title></svg>", "<svg><title>Cloud</title></svg>"],
    ["an icon that is text", '<i aria-hidden="true">computer</i>', '<i aria-hidden="true">cloud</i>'],
    ["text that the page hides", "<span hidden>Linux</span>", "<span hidden>macOS</span>"],
  ])("don't take %s for part of their label", (_, first, second) => {
    const html = (a: string, b: string) => `<div role="tablist"><button role="tab" aria-controls="p0">${first}${a}</button><button role="tab" aria-controls="p1">${second}${b}</button></div><div role="tabpanel" id="p0">npm install widget</div><div role="tabpanel" id="p1">yarn add widget</div>`;
    expect(read(html("npm", "Yarn")).text).toBe(LABELLED);
    expect(read(html("Install", "Install")).problem).toBeDefined();
  });

  it("go by the label the page names for each, whatever their order", () => {
    const html = '<div><div role="tablist"><button role="tab" id="y" aria-controls="py">Yarn</button><button role="tab" id="n" aria-controls="pn">npm</button></div><div role="tabpanel" id="pn">npm install widget</div><div role="tabpanel" id="py">yarn add widget</div></div>';
    expect(read(html).text).toBe(LABELLED);
  });

  it.each([
    ["first", ["n", "y"]],
    ["last", ["y", "n"]],
  ])("can't be told apart when two name the same panel, with the wrong one %s", (_, order) => {
    const tabs = { n: '<button role="tab" id="n" aria-controls="p">npm</button>', y: '<button role="tab" id="y">Yarn</button>' };
    const { text, problem } = read(`<div><div role="tablist">${order.map((id) => tabs[id as "n" | "y"]).join("")}</div><div role="tabpanel">npm install widget</div><div role="tabpanel" id="p" aria-labelledby="y">yarn add widget</div></div>`);
    expect(problem).toBeDefined();
    expect(text).not.toContain("**");
  });

  it.each([
    ["Material for MkDocs", '<div class="tabbed-set"><input id="a" type="radio"><input id="b" type="radio"><div class="tabbed-labels"><label for="a">Windows</label><label for="b">Linux</label></div></div><div class="tabbed-set"><div class="tabbed-content"><div class="tabbed-block">a</div><div class="tabbed-block">b</div></div></div>'],
    ["roles", '<div><h2>Systems</h2><div role="tablist"><span role="tab">Windows</span><span role="tab">Linux</span></div><p>Pick one.</p><div><div role="tabpanel">a</div><div role="tabpanel">b</div></div></div>'],
    ["roles, straight in the page", '<div><div role="tablist"><span role="tab">Windows</span><span role="tab">Linux</span></div></div><div><div role="tabpanel">a</div><div role="tabpanel">b</div></div>'],
  ])("never take another set's labels: %s", (_, html) => {
    const { text, problem } = read(html);
    expect(problem).toBeDefined();
    expect(text).not.toContain("**");
  });

  it("keep their content when it's inside the list of labels", () => {
    const html = '<div role="tablist"><button role="tab" id="n">npm</button><button role="tab" id="y">Yarn</button><div role="tabpanel" aria-labelledby="n">npm install widget</div><div role="tabpanel" aria-labelledby="y">yarn add widget</div></div>';
    expect(read(html).text).toBe(LABELLED);
  });

  it("don't count in the navigation, which the export leaves out", () => {
    const { text, problem } = read('<nav><div role="tabpanel">a</div><div role="tabpanel">b</div></nav><p>Install widget.</p>');
    expect({ text, problem }).toEqual({ text: "Install widget.", problem: undefined });
  });

  it("keep each set's labels apart when one is inside another's panel", () => {
    const { text, problem } = read(NESTED);
    expect(problem).toBeUndefined();
    expect(text).toBe(quoted(["macOS", quoted(["Intel", "a"], ["ARM", "b"])], ["Linux", "c"]));
  });

  it("end where their panel does, inside another's too", () => {
    const shared = "<p>configure-widget</p>";
    const last = '<div role="tabpanel">b</div></div></div>';
    expect(NESTED).toContain(last);
    expect(read(NESTED + shared).text).toBe(`${quoted(["macOS", quoted(["Intel", "a"], ["ARM", "b"])], ["Linux", "c"])}\n\nconfigure-widget`);
    expect(read(NESTED.replace(last, last + shared)).text).toBe(quoted(["macOS", `${quoted(["Intel", "a"], ["ARM", "b"])}\n\nconfigure-widget`], ["Linux", "c"]));
    expect(read(NESTED.replace(last, last.replace("b<", `b${shared}<`))).text).toBe(quoted(["macOS", quoted(["Intel", "a"], ["ARM", "b\n\nconfigure-widget"])], ["Linux", "c"]));
  });

  it("can't be told apart in a table's cell, which is written in one line", () => {
    const cells = '<div role="tablist"><span role="tab" id="n">npm</span><span role="tab" id="y">Yarn</span></div><table><tr><td role="tabpanel" aria-labelledby="n">a</td><td role="tabpanel" aria-labelledby="y">b</td></tr></table>';
    for (const html of [`<table><tr><td>${NESTED}</td></tr></table>`, cells]) {
      const { text, problem } = read(html);
      expect(problem).toBeDefined();
      expect(text).not.toContain("**");
    }
  });

  it("keep their code as it is, with separators that only JavaScript takes for the end of a line", () => {
    const code = '{\n  "text": "a\u2028b\u2029c"\n}';
    const html = `<div><div role="tablist"><button role="tab" id="j">JSON</button></div><div role="tabpanel" aria-labelledby="j"><pre>${code}</pre></div></div>`;
    const lines = read(html).text.split("\n");
    expect(lines.every((line) => line.startsWith("> "))).toBe(true);
    expect(lines.map((line) => line.slice(2)).join("\n")).toBe(`**JSON**\n\n\`\`\`text\n${code}\n\`\`\``);
  });

  it.each([
    ["there are fewer labels than panels", '<div><div role="tablist"><button role="tab">npm</button></div><div role="tabpanel">a</div><div role="tabpanel">b</div></div>'],
    ["the page names one of them out of its place, and not the others", '<div><div role="tablist"><button role="tab" id="n">npm</button><button role="tab">Yarn</button><button role="tab">pnpm</button></div><div role="tabpanel">a</div><div role="tabpanel" aria-labelledby="n">b</div><div role="tabpanel">c</div></div>'],
    ["two lists could be theirs", '<div><div role="tablist"><button role="tab">npm</button><button role="tab">Yarn</button></div><div role="tablist"><button role="tab">macOS</button><button role="tab">Linux</button></div><div role="tabpanel">a</div><div role="tabpanel">b</div></div>'],
    ["their labels have no text", '<div><div role="tablist"><button role="tab"><svg></svg></button><button role="tab"><svg></svg></button></div><div role="tabpanel">a</div><div role="tabpanel">b</div></div>'],
    ["one of them has none, though the other does", '<div><div role="tablist"><button role="tab" id="n">npm</button><button role="tab">Yarn</button></div><div role="tabpanel">a</div><div role="tabpanel" aria-labelledby="n">b</div></div>'],
    ["each is in its own container, with fewer labels", '<div><div role="tablist"><b role="tab">npm</b></div><section><div role="tabpanel">a</div></section><section><div role="tabpanel">b</div></section></div>'],
    ["they're in a section, each in its own container", '<section><div role="tablist"><b role="tab">npm</b><b role="tab">Yarn</b></div><div><div role="tabpanel">a</div></div><div><div role="tabpanel">b</div></div></section>'],
    ["only an image has one", '<div><div role="tablist"><button role="tab" id="n">npm</button><button role="tab">Yarn</button></div><div role="tabpanel">b</div><div role="tabpanel" aria-labelledby="n"><img src="a.png" alt="a"></div></div>'],
    ["roles name no panel, so they may be in another order", '<div><div role="tablist"><button role="tab" data-bs-target="#n">npm</button><button role="tab" data-bs-target="#y">Yarn</button></div><div><div role="tabpanel" id="y">yarn add widget</div><div role="tabpanel" id="n">npm install widget</div></div></div>'],
    ["one is in another container and nothing names it", '<div><div><div role="tablist"><button role="tab" aria-controls="p0" id="t0">npm</button><button role="tab" id="t1">Yarn</button></div><div role="tabpanel" id="p0">a</div></div><div role="tabpanel">b</div></div>'],
    ["two lists name the same panels", '<div><div role="tablist"><button role="tab" aria-controls="p0" id="t0">npm</button></div><div role="tabpanel" id="p0">a</div></div><div><div role="tablist"><button role="tab" aria-controls="p0" id="t0">Yarn</button></div><div role="tabpanel" id="p0">b</div></div>'],
    ["each panel names the other's tab", '<div role="tablist"><button role="tab" id="t0" aria-controls="p0">npm</button><button role="tab" id="t1" aria-controls="p1">Yarn</button></div><div role="tabpanel" id="p0" aria-labelledby="t1">a</div><div role="tabpanel" id="p1" aria-labelledby="t0">b</div>'],
    ["a generator's tab names a panel outside its set", '<div class="tabs-container"><ul role="tablist"><li role="tab" aria-controls="p">npm</li></ul><div><div role="tabpanel">a</div></div></div><div role="tabpanel" id="p">b</div>'],
    ["a panel outside its set names a generator's tab", '<div class="tabs-container"><ul role="tablist"><li role="tab" id="t">npm</li></ul><div><div role="tabpanel">a</div></div></div><div role="tabpanel" aria-labelledby="t">b</div>'],
    ["another kind's tab names one of a generator's panels", '<div role="tablist"><button role="tab" aria-controls="y">Yarn</button></div><div class="tabbed-set"><input id="a" type="radio"><input id="b" type="radio"><div class="tabbed-labels"><label for="a">npm</label><label for="b">Yarn</label></div><div class="tabbed-content"><div class="tabbed-block" id="y">yarn add widget</div><div class="tabbed-block">npm install widget</div></div></div>'],
    ["two of them have the same label", '<div role="tablist"><button role="tab" aria-controls="p0">Install</button><button role="tab" aria-controls="p1">Install</button></div><div role="tabpanel" id="p0">a</div><div role="tabpanel" id="p1">b</div>'],
    ["two of them have the same label, though one panel is empty", '<div role="tablist"><button role="tab" aria-controls="p0">Install</button><button role="tab" aria-controls="p1">Install</button></div><div role="tabpanel" id="p0">a</div><div role="tabpanel" id="p1"></div>'],
    ["their names are in other elements", '<b id="l">Linux</b><b id="m">macOS</b><div role="tablist"><button role="tab" aria-controls="p0" aria-labelledby="l" aria-label="macOS">Install</button><button role="tab" aria-controls="p1" aria-labelledby="m" aria-label="Linux">Install</button></div><div role="tabpanel" id="p0">a</div><div role="tabpanel" id="p1">b</div>'],
    ["one of another kind has no label", '<div class="vp-code-group"><div class="tabs"><input type="radio" id="a"><label for="a">npm</label></div><div class="blocks"><div>npm install widget</div></div></div><div role="tabpanel">yarn add widget</div>'],
    ["VitePress's labels aren't in the order of their buttons", '<div class="vp-code-group"><div class="tabs"><input type="radio" id="a"><input type="radio" id="b"><label for="b">Yarn</label><label for="a">npm</label></div><div class="blocks"><div>npm install widget</div><div>yarn add widget</div></div></div>'],
    ["Material's labels aren't in the order of their buttons", '<div class="tabbed-set"><input id="a" type="radio"><input id="b" type="radio"><div class="tabbed-labels"><label for="b">Yarn</label><label for="a">npm</label></div><div class="tabbed-content"><div class="tabbed-block">npm install widget</div><div class="tabbed-block">yarn add widget</div></div></div>'],
    ["labels name no button", '<div class="vp-code-group"><div class="tabs"><input type="radio"><label>npm</label><input type="radio"><label>Yarn</label></div><div class="blocks"><div>npm install widget</div><div>yarn add widget</div></div></div>'],
    ["another kind's are in a container with Docusaurus's class", '<div class="tabs-container"><ul role="tablist"><li><button role="tab" data-bs-target="#n">npm</button></li><li><button role="tab" data-bs-target="#y">Yarn</button></li></ul><div><div role="tabpanel" id="y">yarn add widget</div><div role="tabpanel" id="n">npm install widget</div></div></div>'],
    ["an id they name is repeated", '<div role="tablist"><button role="tab" aria-controls="n">npm</button><button role="tab" aria-controls="y">Yarn</button></div><div role="tabpanel" id="n">npm install widget</div><div role="tabpanel" id="y">yarn add widget</div><section hidden><div role="tabpanel" id="y">npm install old-widget</div><div role="tabpanel" id="n">yarn add old-widget</div></section>'],
    ["only one of several is in the page", '<div class="tabs-container"><ul role="tablist"><li role="tab">npm</li><li role="tab">Yarn</li></ul><div><div role="tabpanel">npm install widget</div></div></div>'],
    ["one is inside its own label", '<div role="tablist"><div role="tab" aria-controls="p0">npm <div role="tabpanel" id="p0">a</div></div><div role="tab" aria-controls="p1">Yarn <div role="tabpanel" id="p1">b</div></div></div>'],
    ["one is inside another's label", '<div role="tablist"><div role="tab" aria-controls="p0">npm <div role="tabpanel" id="p1">b</div></div><div role="tab" aria-controls="p1">Yarn</div></div><div role="tabpanel" id="p0">a</div>'],
    ["an empty id is all they have", '<div role="tablist"><button role="tab">npm</button></div><div role="tabpanel" id="">a</div><div role="tabpanel">b</div>'],
    ["there is no list", '<div role="tabpanel">a</div><div role="tabpanel">b</div>'],
  ])("can't be told apart when %s", (_, html) => {
    expect(read(html).problem).toBe("it has tabs, and which label is whose can't be told");
  });

  it("are no problem when nothing says there are others, or they are empty", () => {
    expect(read('<div role="tabpanel">a</div>').problem).toBeUndefined();
    expect(read('<div role="tabpanel">a</div><div role="tabpanel"></div>').problem).toBeUndefined();
    expect(read('<div role="tablist"><button role="tab">Browse</button><button role="tab">Browse</button></div><p>Setup</p>')).toMatchObject({ text: "Setup" });
  });

  it("aren't affected by empty ids elsewhere", () => {
    expect(read(`<h2 id="">Setup</h2><div class="tabs-container"><ul role="tablist"><li role="tab">npm</li></ul><div><div role="tabpanel" id="">a</div></div></div>`).text).toBe(`## Setup\n\n${quoted(["npm", "a"])}`);
  });

  it("leave the other text of their list", () => {
    const html = '<div role="tablist"><button role="tab" id="n">npm</button><button role="tab" id="y">Yarn</button><p>Use a test project.</p></div><div role="tabpanel" aria-labelledby="n">npm install widget</div><div role="tabpanel" aria-labelledby="y">yarn add widget</div>';
    expect(read(html).text).toBe(`Use a test project.\n\n${LABELLED}`);
  });

  it("don't change how another quote starts and ends", () => {
    expect(read("<blockquote>\u00a0<p>Note</p>\u00a0</blockquote>").text).toMatch(/^> \u00a0/);
  });

  it("don't get in the way when a page has an empty list outside any set", () => {
    expect(read('<div class="tabbed-labels"></div><p>Setup</p>')).toMatchObject({ text: "Setup" });
  });

  it("leave a list of links that has no panels as it was", () => {
    expect(read('<ul role="tablist"><li><a role="tab" href="v1">v1</a></li></ul><p>Text</p>').text).toContain("[v1](v1)");
  });
});
